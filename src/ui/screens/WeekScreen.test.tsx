import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AiError, type AiClient } from '../../ai/client'
import { FOODS } from '../../data/foods'
import { openDb, type Db, type Settings } from '../../db/db'
import { makeWeek, uniqueDbName } from '../../db/fixtures'
import { validSteps } from '../../test/steps'
import { composeWeek } from '../../domain/planner'
import { defrostPlan } from '../../domain/storage'
import { seasonalHighlights } from '../../domain/season'
import type { Recipe, Slot, Texture, Week } from '../../domain/types'
import { AppStateProvider, ServicesProvider, useAppState, type Services } from '../services'
import { WeekScreen } from './WeekScreen'

beforeAll(() => {
  // Radix Select / Dialog need a few browser APIs that jsdom lacks.
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

// Band 12-24 and the Monday 2026-12-14 (13 December is a Sunday).
const BAND = '12-24' as const
const MONDAY = '2026-12-14'

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const mk = (id: string, slot: Slot | 'fruit', ings: [string, number][], texture: Texture): Recipe => ({
  id,
  title: `Recette ${id}`,
  origin: 'generee',
  mealSlot: slot,
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients: ings.map(([foodId, gramsPerPortion]) => ({ foodId, gramsPerPortion })),
  portions: 4,
  textures: { [BAND]: texture },
  freezable: true,
  steps: validSteps(ings.map(([foodId]) => foodId), texture),
})

const PROTEIN = {
  viande: ['poulet', 8],
  poisson: ['cabillaud', 8],
  oeuf: ['oeuf', 8],
  legumineuse: ['lentille-corail', 40],
} as const
const VEGS = ['carotte', 'poireau', 'butternut', 'potiron', 'chou-fleur', 'navet', 'panais', 'brocoli']
const FRUIT_PAIRS: [string, string][] = [
  ['pomme', 'poire'],
  ['banane', 'pomme'],
  ['clementine', 'banane'],
  ['kiwi', 'banane'],
  ['mandarine', 'pomme'],
  ['orange', 'banane'],
  ['coing', 'pomme'],
]

/** A library able to fill a whole week by itself (valid for 12-24 months in December). */
function richLibrary(prefix: string): Recipe[] {
  const cats = ['viande', 'poisson', 'oeuf', 'legumineuse', 'viande', 'poisson', 'oeuf'] as const
  const out: Recipe[] = []
  for (let i = 0; i < 7; i++) {
    const main = (slot: Slot, veg: string, cat: (typeof cats)[number], texture: Texture) =>
      mk(`${prefix}-${slot}-${i}`, slot, [[veg, 80], ['pomme-de-terre', 70], [PROTEIN[cat][0], PROTEIN[cat][1]]], texture)
    out.push(main('midi', VEGS[i], cats[i], i % 2 ? 'ecrase' : 'morceaux'))
    out.push(main('soir', VEGS[(i + 3) % VEGS.length], cats[(i + 2) % 7], i % 2 ? 'morceaux' : 'ecrase'))
    const [a, b] = FRUIT_PAIRS[i]
    out.push(mk(`${prefix}-fruit-${i}`, 'fruit', [[a, 40], [b, 40]], 'ecrase'))
  }
  return out
}

const neverCalled = (): AiClient => ({
  callTool: vi.fn(async () => {
    throw new Error('the AI must not be called')
  }) as unknown as AiClient['callTool'],
})

const failing = (error: Error): AiClient => ({
  callTool: vi.fn(async () => {
    throw error
  }) as unknown as AiClient['callTool'],
})

async function composeFrom(library: Recipe[]): Promise<Week> {
  return composeWeek({
    mondayISO: MONDAY,
    band: BAND,
    library,
    history: [],
    foods: FOODS,
    generator: async () => {
      throw new Error('no generation expected')
    },
    rng: seeded(1),
  })
}

/** Écran Semaine démontable : simule un changement d'onglet sans perdre l'état partagé (AppState). */
function Host({ onStartSession }: { onStartSession: () => void }) {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown((v) => !v)}>
        Basculer l&apos;écran
      </button>
      {shown && <WeekScreen onStartSession={onStartSession} />}
    </>
  )
}

/** Expose la taille du réservoir de recettes générées (AppState) pour les tests. */
function PoolProbe() {
  const { generatedPool } = useAppState()
  return <p data-testid="pool-size">{generatedPool.length}</p>
}

/**
 * IA scriptée : renvoie une recette valide (tirée d'un modèle de la bibliothèque riche, titre unique) pour le
 * créneau demandé dans l'invite, tant que `limit` n'est pas atteint ; ensuite `failure` est levée (hors connexion).
 */
function scriptedAi(limit: number, failure: Error = new AiError('offline', 'hors ligne')) {
  const state = { limit, calls: 0, produced: 0 }
  const templates = richLibrary('tpl')
  const perSlot = new Map<string, number>()
  const callTool = vi.fn(async (args: { user: string }) => {
    state.calls += 1
    if (state.calls > state.limit) throw failure
    const slot = /mealSlot : « (\w+) »/.exec(args.user)![1] as Slot | 'fruit'
    const n = perSlot.get(slot) ?? 0
    perSlot.set(slot, n + 1)
    const pool = templates.filter((r) => r.mealSlot === slot)
    const t = pool[n % pool.length]
    state.produced += 1
    return {
      title: `Génération ${state.produced}`,
      mealSlot: slot,
      minAgeMonths: t.minAgeMonths,
      maxAgeMonths: t.maxAgeMonths,
      ingredients: t.ingredients,
      portions: t.portions,
      textures: t.textures,
      freezable: true,
      steps: t.steps,
    }
  })
  return { ai: { callTool: callTool as unknown as AiClient['callTool'] } as AiClient, state, callTool }
}

afterEach(() => {
  localStorage.clear()
})

interface Options {
  settings?: Partial<Settings>
  library?: Recipe[]
  weeks?: Week[]
  now?: Date
  ai?: AiClient
  /** Wraps the seeded db with failing methods (the seed itself is written first, through the real db). */
  wrapDb?: (db: Db) => Db
}

async function setup(opts: Options = {}) {
  const db = await openDb(uniqueDbName())
  await db.settings.set({ band: BAND, apiKey: 'sk-ant-test-key', ...opts.settings })
  for (const r of opts.library ?? []) await db.recipes.put(r)
  for (const w of opts.weeks ?? []) await db.weeks.put(w)
  const ai = opts.ai ?? neverCalled()
  const aiFactory = vi.fn(() => ai)
  const now = opts.now ?? new Date(2026, 11, 13, 10)
  const services: Services = {
    db: opts.wrapDb ? opts.wrapDb(db) : db,
    now: () => now,
    foods: FOODS,
    aiFactory,
    fetchImpl: vi.fn() as unknown as typeof fetch,
  }
  const onStartSession = vi.fn()
  const user = userEvent.setup()
  render(
    <ServicesProvider services={services}>
      <AppStateProvider>
        <Host onStartSession={onStartSession} />
        <PoolProbe />
      </AppStateProvider>
    </ServicesProvider>,
  )
  await screen.findByRole('heading', { name: 'Vos 12 repas' })
  await waitFor(() => expect(screen.queryByText('Chargement…')).not.toBeInTheDocument())
  return { db, ai, aiFactory, onStartSession, user }
}

const savedWeek = (db: Awaited<ReturnType<typeof setup>>['db']) => db.weeks.get(MONDAY)

type User = Awaited<ReturnType<typeof setup>>['user']

/** « Autre proposition » ouvre une confirmation : on la valide. */
async function proposeAnother(user: User) {
  await user.click(screen.getByRole('button', { name: 'Autre proposition' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: 'Remplacer' }))
}

describe('WeekScreen', () => {
  it('shows the saved week for the planning Monday', async () => {
    const sunday = await setup({
      settings: { band: '9-12' },
      weeks: [makeWeek('2026-12-14', 'monday14'), makeWeek('2026-12-21', 'monday21')],
      now: new Date(2026, 11, 13, 10), // Sunday -> Monday 14
    })
    expect(await screen.findByText('Recette monday14-main-lundi-midi')).toBeInTheDocument()
    expect(screen.queryByText('Recette monday21-main-lundi-midi')).not.toBeInTheDocument()
    expect(screen.getByText('Semaine du 14 déc.')).toBeInTheDocument()
    expect(sunday.db).toBeDefined()
  })

  it('shows the week being eaten by default during the week, and the next one on request', async () => {
    const { user } = await setup({
      settings: { band: '9-12' },
      weeks: [makeWeek('2026-12-14', 'monday14'), makeWeek('2026-12-21', 'monday21')],
      now: new Date(2026, 11, 15, 10), // Tuesday: eating Monday 14, planning Monday 21
    })
    expect(await screen.findByText('Recette monday14-main-lundi-midi')).toBeInTheDocument()
    expect(screen.queryByText('Recette monday21-main-lundi-midi')).not.toBeInTheDocument()
    expect(screen.getByText('Semaine du 14 déc.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Semaine prochaine' }))
    expect(await screen.findByText('Recette monday21-main-lundi-midi')).toBeInTheDocument()
    expect(screen.queryByText('Recette monday14-main-lundi-midi')).not.toBeInTheDocument()
    expect(screen.getByText('Semaine du 21 déc.')).toBeInTheDocument()
  })

  it('shows one card per day with midi and soir, the fruit and the texture of the week band', async () => {
    await setup({ settings: { band: '9-12' }, weeks: [makeWeek(MONDAY, 'w')] })
    await screen.findByText('Recette w-main-lundi-midi')
    for (const day of ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi']) {
      expect(screen.getByRole('heading', { name: day })).toBeInTheDocument()
    }
    const lundi = screen.getByRole('heading', { name: 'Lundi' }).closest('article')!
    expect(within(lundi).getByText('Midi')).toBeInTheDocument()
    expect(within(lundi).getByText('Soir')).toBeInTheDocument()
    expect(within(lundi).getByText('+ Recette w-fruit-lundi-midi')).toBeInTheDocument()
    expect(within(lundi).getAllByText('écrasé')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /^Remplacer/ })).toHaveLength(12)
  })

  it('shows seasonal highlights', async () => {
    await setup({ weeks: [] })
    const list = screen.getByRole('list', { name: 'De saison ce mois-ci' })
    const expected = seasonalHighlights(12, FOODS, 4).map((f) => f.name)
    expect(expected).toHaveLength(4)
    for (const name of expected) expect(within(list).getByText(name)).toBeInTheDocument()
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  })

  it('shows an invitation and composes the first week from the empty state', async () => {
    const { db, user, aiFactory } = await setup({ library: richLibrary('lib') })
    expect(screen.getByRole('heading', { name: 'Composez votre première semaine' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Lancer la session du dimanche' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))

    expect(await screen.findByRole('button', { name: 'Lancer la session du dimanche' })).toBeInTheDocument()
    const week = await savedWeek(db)
    expect(week?.meals).toHaveLength(12)
    expect(week?.band).toBe(BAND)
    expect(screen.getAllByRole('button', { name: /^Remplacer/ })).toHaveLength(12)
    expect(aiFactory).toHaveBeenCalledTimes(1)
  })

  it('changing the age band asks to regenerate the week', async () => {
    const library = richLibrary('lib')
    const week = await composeFrom(library)
    const { db, user } = await setup({ library, weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await user.click(screen.getByRole('combobox', { name: /^Tranche d'âge/ }))
    await user.click(await screen.findByRole('option', { name: '24 à 36 mois' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Régénérer la semaine pour 24 à 36 mois ?')).toBeInTheDocument()
    await waitFor(async () => expect((await db.settings.get()).band).toBe('24-36'))
  })

  it('keeps the week and notes its age band when the regeneration is declined', async () => {
    const library = richLibrary('lib')
    const week = await composeFrom(library)
    const { db, user, ai } = await setup({ library, weeks: [week] })
    await screen.findByText(week.meals[0].main.title)
    expect(screen.queryByText(/Cette semaine a été composée pour/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: /^Tranche d'âge/ }))
    await user.click(await screen.findByRole('option', { name: '24 à 36 mois' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Garder la semaine actuelle' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByText('Cette semaine a été composée pour 12 à 24 mois')).toBeInTheDocument()
    expect(screen.getByText(week.meals[0].main.title)).toBeInTheDocument()
    expect(await savedWeek(db)).toEqual(week)
    expect((await db.settings.get()).band).toBe('24-36')
    expect(ai.callTool).not.toHaveBeenCalled()
  })

  it('regenerates for the new age band when the dialog is confirmed', async () => {
    const library = richLibrary('lib')
    const week = await composeFrom(library)
    const ai = failing(new AiError('offline', 'hors ligne'))
    const { db, user } = await setup({ library, weeks: [week], ai })
    await screen.findByText(week.meals[0].main.title)

    await user.click(screen.getByRole('combobox', { name: /^Tranche d'âge/ }))
    await user.click(await screen.findByRole('option', { name: '24 à 36 mois' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Régénérer' }))

    // The 12-24 library cannot serve the 24-36 band: the AI is asked, and fails offline here.
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion Internet')
    expect(ai.callTool).toHaveBeenCalled()
    expect(await savedWeek(db)).toEqual(week)
  })

  it('saves the week for the new age band when the dialog is confirmed and the library can serve it', async () => {
    const library = richLibrary('lib').map((r) => ({ ...r, textures: { ...r.textures, '24-36': 'morceaux' as const } }))
    const week = await composeFrom(library)
    const { db, user } = await setup({ library, weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await user.click(screen.getByRole('combobox', { name: /^Tranche d'âge/ }))
    await user.click(await screen.findByRole('option', { name: '24 à 36 mois' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Régénérer' }))

    await waitFor(async () => expect((await savedWeek(db))?.band).toBe('24-36'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect((await db.settings.get()).band).toBe('24-36')
  })

  it('Autre proposition regenerates and saves the week', async () => {
    const library = richLibrary('lib')
    const week = await composeFrom(library.slice(0, 21)) // first 7 midi / soir / fruit
    const { db, user, ai } = await setup({ library: [...library, ...richLibrary('alt')], weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await proposeAnother(user)

    await waitFor(async () => expect(await savedWeek(db)).not.toEqual(week))
    const saved = (await savedWeek(db))!
    expect(saved.meals).toHaveLength(12)
    expect(saved.mondayISO).toBe(MONDAY)
    expect(await screen.findByText(saved.meals[0].main.title)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(ai.callTool).not.toHaveBeenCalled()
  })

  it('Remplacer on a meal replaces only that meal', async () => {
    const base = richLibrary('lib')
    const week = await composeFrom(base)
    const { db, user } = await setup({ library: [...base, ...richLibrary('alt')], weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await user.click(screen.getByRole('button', { name: 'Remplacer le repas du lundi midi' }))

    await waitFor(async () => expect((await savedWeek(db))?.meals[0].main.id).not.toBe(week.meals[0].main.id))
    const saved = (await savedWeek(db))!
    expect(saved.meals.slice(1)).toEqual(week.meals.slice(1))
    expect(saved.meals[0].day).toBe('lundi')
    expect(saved.meals[0].slot).toBe('midi')
    expect(saved.meals[0].fruit.id).not.toBe(week.meals[0].fruit.id)
    expect(await screen.findByText(saved.meals[0].main.title)).toBeInTheDocument()
  })

  it('shows "Ajoutez votre clé dans Réglages" and saves nothing when no api key', async () => {
    const { db, user, ai, aiFactory } = await setup({ settings: { apiKey: null }, library: richLibrary('lib') })

    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))

    expect(await screen.findByRole('alert')).toHaveTextContent("Ajoutez votre clé d'accès à l'IA dans Réglages.")
    expect(aiFactory).not.toHaveBeenCalled()
    expect(ai.callTool).not.toHaveBeenCalled()
    expect(await db.weeks.all()).toEqual([])
  })

  it('treats an empty api key like a missing one', async () => {
    const { user, aiFactory } = await setup({ settings: { apiKey: '' } })
    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Ajoutez votre clé d'accès à l'IA dans Réglages.")
    expect(aiFactory).not.toHaveBeenCalled()
  })

  it('shows an offline message and saves nothing when the ai call fails offline', async () => {
    const ai = failing(new AiError('offline', 'hors ligne'))
    const { db, user } = await setup({ ai })

    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pas de connexion Internet : la génération a besoin du réseau.',
    )
    expect(await db.weeks.all()).toEqual([])
    expect(screen.getByRole('button', { name: 'Composer la semaine' })).toBeEnabled()
  })

  it('explains an invalid key (401) and saves nothing', async () => {
    const ai = failing(new AiError('api', 'refus', { status: 401 }))
    const { db, user } = await setup({ ai })
    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "La clé d'accès à l'IA semble invalide. Vérifiez-la dans Réglages.",
    )
    expect(await db.weeks.all()).toEqual([])
  })

  it('shows the missing meal count and saves nothing on WeekIncompleteError, keeping the previous week', async () => {
    const week = makeWeek(MONDAY, 'prev')
    // A non-fatal API error: every generation fails, so the replacement cannot be composed.
    const ai = failing(new AiError('api', 'panne', { status: 500 }))
    const { db, user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
    await screen.findByText('Recette prev-main-lundi-midi')

    await user.click(screen.getByRole('button', { name: 'Remplacer le repas du lundi midi' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Impossible de compléter la semaine : 1 repas manquant.')
    expect(screen.getByText('Recette prev-main-lundi-midi')).toBeInTheDocument()
    expect(await savedWeek(db)).toEqual(week)
  })

  it('shows a visible progress state while generating and keeps the previous week', async () => {
    const week = makeWeek(MONDAY, 'prev')
    let rejectGate!: (e: Error) => void
    const gate = new Promise<never>((_, reject) => {
      rejectGate = reject
    })
    const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
    const { user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
    await screen.findByText('Recette prev-main-lundi-midi')

    await proposeAnother(user)

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Je compose votre semaine…')
    expect(screen.getByText('Recette prev-main-lundi-midi')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Autre proposition' })).toBeDisabled()

    rejectGate(new AiError('offline', 'hors ligne'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })


  it("names the age pill with its visible text: « Tranche d'âge : <label> »", async () => {
    await setup({ settings: { band: '9-12' }, weeks: [makeWeek(MONDAY, 'w')] })
    const pill = screen.getByRole('combobox', { name: "Tranche d'âge : 9 à 12 mois" })
    expect(pill).toHaveTextContent('9 à 12 mois')
  })

  it('disables the age select while a generation runs', async () => {
    const week = makeWeek(MONDAY, 'prev')
    let rejectGate!: (e: Error) => void
    const gate = new Promise<never>((_, reject) => {
      rejectGate = reject
    })
    const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
    const { user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
    await screen.findByText('Recette prev-main-lundi-midi')
    expect(screen.getByRole('combobox', { name: /^Tranche d'âge/ })).toBeEnabled()

    await proposeAnother(user)
    await screen.findByRole('status')
    expect(screen.getByRole('combobox', { name: /^Tranche d'âge/ })).toBeDisabled()

    rejectGate(new AiError('offline', 'hors ligne'))
    await screen.findByRole('alert')
    expect(screen.getByRole('combobox', { name: /^Tranche d'âge/ })).toBeEnabled()
  })

  describe('database unavailable at startup', () => {
    const broken = (db: Db): Db => ({
      ...db,
      settings: { ...db.settings, get: () => Promise.reject(new Error('blocked')) },
    })

    it('shows an alert, keeps the actions visible but disabled, and explains why', async () => {
      const { aiFactory } = await setup({ wrapDb: broken, library: richLibrary('lib') })
      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent("Impossible d'ouvrir les données de l'application (navigation privée ?).")
      const compose = screen.getByRole('button', { name: 'Composer la semaine' })
      expect(compose).toBeDisabled()
      expect(compose).toHaveAccessibleDescription(/Impossible d'ouvrir les données/)
      expect(screen.getByRole('combobox', { name: /^Tranche d'âge/ })).toBeDisabled()
      expect(aiFactory).not.toHaveBeenCalled()
    })

    it('does not show the banner when the database opens', async () => {
      await setup()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('shows a dedicated message when the composed week cannot be saved, and keeps the previous display', async () => {
    const library = richLibrary('lib')
    const { user } = await setup({
      library,
      wrapDb: (db) => ({ ...db, weeks: { ...db.weeks, put: () => Promise.reject(new Error('quota')) } }),
    })

    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))

    expect(await screen.findByRole('alert')).toHaveTextContent("Impossible d'enregistrer la semaine sur cet appareil.")
    expect(screen.queryByText('Une erreur est survenue pendant la génération.')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Composez votre première semaine' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Composer la semaine' })).toBeEnabled()
  })

  it('does not start a second generation on a double click', async () => {
    let rejectGate!: (e: Error) => void
    const gate = new Promise<never>((_, reject) => {
      rejectGate = reject
    })
    const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
    const { user, aiFactory } = await setup({ ai })

    await user.dblClick(screen.getByRole('button', { name: 'Composer la semaine' }))
    await screen.findByRole('status')
    expect(aiFactory).toHaveBeenCalledTimes(1)

    rejectGate(new AiError('offline', 'hors ligne'))
    await screen.findByRole('alert')
    expect(aiFactory).toHaveBeenCalledTimes(1)
  })

  it('shows the missing count and the (at most three) reasons of a WeekIncompleteError', async () => {
    // Fruits come from the library, so only the 12 main dishes need the (failing) AI: 48 calls, well inside the 96-call budget of a whole week.
    const fruits = richLibrary('lib').filter((r) => r.mealSlot === 'fruit')
    const { user } = await setup({ library: fruits, ai: failing(new AiError('api', 'panne', { status: 500 })) })
    await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
    const alert = await screen.findByRole('alert')
    const lines = alert.textContent!.split('\n')
    expect(lines[0]).toBe('Impossible de compléter la semaine : 12 repas manquants.')
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.length).toBeLessThanOrEqual(4)
    for (const line of lines.slice(1)) expect(line).toMatch(/^• .*génération impossible/)
  })

  it('clears an earlier "Garder" error once a later action succeeds', async () => {
    const week = makeWeek(MONDAY, 'g')
    let calls = 0
    const { user } = await setup({
      settings: { band: '9-12' },
      weeks: [week],
      wrapDb: (db) => ({
        ...db,
        recipes: {
          ...db.recipes,
          put: (r) => (++calls === 1 ? Promise.reject(new Error('quota')) : db.recipes.put(r)),
        },
      }),
    })
    await screen.findByText('Recette g-main-lundi-midi')

    await user.click(screen.getAllByRole('button', { name: /^Garder/ })[0])
    expect(await screen.findByRole('alert')).toHaveTextContent("Impossible d'enregistrer la recette.")

    await user.click(screen.getAllByRole('button', { name: /^Garder/ })[0])
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await screen.findByText('Gardée')).toBeInTheDocument()
  })

  it('Autre proposition does not give the same week back when the library allows another one', async () => {
    const lib = richLibrary('lib')
    const week = await composeFrom(lib)
    const { db, user } = await setup({ library: [...lib, ...richLibrary('alt')], weeks: [week] })
    await screen.findByText(week.meals[0].main.title)
    const before = new Set(week.meals.flatMap((m) => [m.main.id, m.fruit.id]))

    await proposeAnother(user)

    await waitFor(async () => expect(await savedWeek(db)).not.toEqual(week))
    const saved = (await savedWeek(db))!
    expect(saved.meals.flatMap((m) => [m.main.id, m.fruit.id]).filter((id) => before.has(id))).toEqual([])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Autre proposition still succeeds when the library is too small to avoid the current week', async () => {
    const lib = richLibrary('lib')
    const week = await composeFrom(lib)
    // Alternatives exist for the evenings and fruits only: the midi meals cannot avoid the current week, so the
    // first pass ends incomplete (a few failing AI calls, well inside the budget) and the retry reuses the library.
    const alt = richLibrary('alt').filter((r) => r.mealSlot !== 'midi')
    const { db, user, ai } = await setup({ library: [...lib, ...alt], weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await proposeAnother(user)

    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const saved = (await savedWeek(db))!
    expect(saved.meals).toHaveLength(12)
    expect(saved.mondayISO).toBe(MONDAY)
    expect((ai.callTool as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThan(60)
  })

  it('Lancer la session du dimanche calls onStartSession', async () => {
    const { user, onStartSession } = await setup({ settings: { band: '9-12' }, weeks: [makeWeek(MONDAY, 'w')] })
    await user.click(await screen.findByRole('button', { name: 'Lancer la session du dimanche' }))
    expect(onStartSession).toHaveBeenCalledTimes(1)
  })

  it('Garder saves a generated recipe in the library and flips to Gardée', async () => {
    const week = makeWeek(MONDAY, 'g')
    const { db, user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
    await screen.findByText('Recette g-main-lundi-midi')
    expect(screen.getAllByRole('button', { name: /^Garder/ })).toHaveLength(12)
    expect(screen.queryByText('Gardée')).not.toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /^Garder/ })[0])

    expect(await screen.findByText('Gardée')).toBeInTheDocument()
    const ids = (await db.recipes.all()).map((r) => r.id).sort()
    expect(ids).toEqual([week.meals[0].fruit.id, week.meals[0].main.id].sort())
    expect(screen.getAllByRole('button', { name: /^Garder/ })).toHaveLength(11)
  })

  it('shows Gardée at once for recipes already in the library', async () => {
    const library = richLibrary('lib')
    const week = await composeFrom(library)
    await setup({ library, weeks: [week] })
    await screen.findByText(week.meals[0].main.title)
    await waitFor(() => expect(screen.getAllByText('Gardée')).toHaveLength(12))
    expect(screen.queryByRole('button', { name: /^Garder/ })).not.toBeInTheDocument()
  })

  it('does not offer to keep an imported recipe', async () => {
    const week = makeWeek(MONDAY, 'imp')
    week.meals = week.meals.map((m) => ({
      ...m,
      main: { ...m.main, origin: 'importee' as const },
      fruit: { ...m.fruit, origin: 'importee' as const },
    }))
    await setup({ settings: { band: '9-12' }, weeks: [week] })
    await screen.findByText('Recette imp-main-lundi-midi')
    expect(screen.queryByRole('button', { name: /^Garder/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Gardée')).not.toBeInTheDocument()
  })

  it('keeps every action at least 44 px tall', async () => {
    await setup({ settings: { band: '9-12' }, weeks: [makeWeek(MONDAY, 'w')] })
    await screen.findByText('Recette w-main-lundi-midi')
    const big = /(^|\s)(size-11|size-12|h-11|h-12|min-h-11|min-h-12)(\s|$)/
    const buttons = [
      ...screen.getAllByRole('button', { name: /^Remplacer/ }),
      ...screen.getAllByRole('button', { name: /^Garder/ }),
      screen.getByRole('button', { name: 'Lancer la session du dimanche' }),
      screen.getByRole('button', { name: 'Autre proposition' }),
      screen.getByRole('combobox', { name: /^Tranche d'âge/ }),
    ]
    for (const b of buttons) expect(b.className).toMatch(big)
  })

  describe('current week and next week', () => {
    const TUESDAY = new Date(2026, 11, 15, 10) // eating Monday 14, planning Monday 21
    const stored = async (now: Date) => {
      const current = await composeFrom(richLibrary('cur'))
      const next = { ...(await composeFrom(richLibrary('nxt'))), mondayISO: '2026-12-21' }
      return { current, next, now }
    }

    it('defaults to « Cette semaine » when a current week exists, and to « Semaine prochaine » otherwise', async () => {
      const { current, next } = await stored(TUESDAY)
      await setup({ library: [], weeks: [current, next], now: TUESDAY })
      expect(screen.getByRole('button', { name: 'Cette semaine' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Semaine prochaine' })).toHaveAttribute('aria-pressed', 'false')
      expect(await screen.findByText(current.meals[0].main.title)).toBeInTheDocument()
    })

    it('defaults to the next week on Sunday (no current week), with the switch still offered', async () => {
      const { next } = await stored(TUESDAY)
      await setup({ weeks: [{ ...next, mondayISO: '2026-12-14' }], now: new Date(2026, 11, 13, 10) })
      expect(screen.getByRole('button', { name: 'Semaine prochaine' })).toHaveAttribute('aria-pressed', 'true')
      expect(await screen.findByRole('button', { name: 'Autre proposition' })).toBeInTheDocument()
    })

    it('defaults to the next week when no week is stored for the current Monday', async () => {
      const { next } = await stored(TUESDAY)
      const { user } = await setup({ weeks: [next], now: TUESDAY })
      expect(screen.getByRole('button', { name: 'Semaine prochaine' })).toHaveAttribute('aria-pressed', 'true')
      expect(await screen.findByText(next.meals[0].main.title)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Cette semaine' }))
      expect(screen.getByRole('heading', { name: 'Pas de semaine en cours' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Composer la semaine' })).not.toBeInTheDocument()
    })

    it('the switch buttons are at least 44 px tall', async () => {
      const { current } = await stored(TUESDAY)
      await setup({ weeks: [current], now: TUESDAY })
      for (const name of ['Cette semaine', 'Semaine prochaine']) {
        expect(screen.getByRole('button', { name })).toHaveClass('min-h-11')
      }
    })

    it('the current week is read-only: no Remplacer, Garder, session, proposal or compose button', async () => {
      const { current } = await stored(TUESDAY)
      await setup({ weeks: [current], now: TUESDAY })
      await screen.findByText(current.meals[0].main.title)
      expect(screen.queryByRole('button', { name: /^Remplacer/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^Garder/ })).not.toBeInTheDocument()
      expect(screen.queryByText('Gardée')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Autre proposition' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Composer la semaine' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Lancer la session du dimanche' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    })

    it('the next week keeps every action, even when a current week exists', async () => {
      const { current, next } = await stored(TUESDAY)
      const { user } = await setup({ weeks: [current, next], now: TUESDAY })
      await user.click(screen.getByRole('button', { name: 'Semaine prochaine' }))
      await screen.findByText(next.meals[0].main.title)
      expect(screen.getAllByRole('button', { name: /^Remplacer/ })).toHaveLength(12)
      expect(screen.getByRole('button', { name: 'Autre proposition' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Lancer la session du dimanche' })).toBeInTheDocument()
    })

    it("highlights today on a Monday clock (card with an « Aujourd'hui » pill, aria-current)", async () => {
      const MONDAY_CLOCK = new Date(2026, 11, 14, 9)
      const { current } = await stored(MONDAY_CLOCK)
      await setup({ weeks: [current], now: MONDAY_CLOCK })
      const lundi = (await screen.findByRole('heading', { name: /^Lundi/ })).closest('article')!
      expect(within(lundi).getByText("Aujourd'hui")).toBeInTheDocument()
      expect(lundi).toHaveAttribute('aria-current', 'date')
      expect(screen.getAllByText("Aujourd'hui")).toHaveLength(1)
      expect(screen.getByRole('heading', { name: 'Mardi' }).closest('article')).not.toHaveAttribute('aria-current')
    })

    it('highlights Saturday on a Saturday clock', async () => {
      const SATURDAY = new Date(2026, 11, 19, 23, 30)
      const { current } = await stored(SATURDAY)
      await setup({ weeks: [current], now: SATURDAY })
      const samedi = (await screen.findByRole('heading', { name: /^Samedi/ })).closest('article')!
      expect(within(samedi).getByText("Aujourd'hui")).toBeInTheDocument()
      expect(screen.getAllByText("Aujourd'hui")).toHaveLength(1)
    })

    it('does not highlight any day on the next-week view', async () => {
      const { current, next } = await stored(TUESDAY)
      const { user } = await setup({ weeks: [current, next], now: TUESDAY })
      await user.click(screen.getByRole('button', { name: 'Semaine prochaine' }))
      await screen.findByText(next.meals[0].main.title)
      expect(screen.queryByText("Aujourd'hui")).not.toBeInTheDocument()
    })

    it('shows the freezer meals to take out today, built from defrostPlan for today (Wednesday)', async () => {
      const WEDNESDAY = new Date(2026, 11, 16, 8)
      const { current } = await stored(WEDNESDAY)
      await setup({ weeks: [current], now: WEDNESDAY })
      const card = (await screen.findByRole('heading', { name: "À sortir du congélateur aujourd'hui" })).closest('section')!
      const expected = defrostPlan(current.meals).find((g) => g.day === 'mercredi')!.items
      expect(expected.length).toBeGreaterThan(0)
      const items = within(card).getAllByRole('listitem').map((li) => li.textContent)
      expect(items).toEqual(expected)
      expect(items.every((t) => t!.startsWith('Jeudi'))).toBe(true)
    })

    it('shows the Tuesday evening meal on Monday, and no card when nothing is due today', async () => {
      const MONDAY_CLOCK = new Date(2026, 11, 14, 9)
      const { current } = await stored(MONDAY_CLOCK)
      const first = await setup({ weeks: [current], now: MONDAY_CLOCK })
      const card = (await screen.findByRole('heading', { name: "À sortir du congélateur aujourd'hui" })).closest('section')!
      expect(within(card).getAllByRole('listitem')[0].textContent).toMatch(/^Mardi soir : /)
      expect(first.db).toBeDefined()
      cleanup()

      // Saturday: nothing is due (reminders are for the day before a freezer meal; none after Saturday)
      const SATURDAY = new Date(2026, 11, 19, 9)
      await setup({ weeks: [current], now: SATURDAY })
      await screen.findByText(current.meals[0].main.title)
      expect(screen.queryByRole('heading', { name: "À sortir du congélateur aujourd'hui" })).not.toBeInTheDocument()
    })

    it('does not show the defrost card on the next-week view', async () => {
      const WEDNESDAY = new Date(2026, 11, 16, 8)
      const { current, next } = await stored(WEDNESDAY)
      const { user } = await setup({ weeks: [current, next], now: WEDNESDAY })
      await user.click(screen.getByRole('button', { name: 'Semaine prochaine' }))
      await screen.findByText(next.meals[0].main.title)
      expect(screen.queryByRole('heading', { name: "À sortir du congélateur aujourd'hui" })).not.toBeInTheDocument()
    })
  })

  describe('generation state lives in AppState', () => {
    it('keeps the spinner and the guards after the screen is unmounted and mounted again', async () => {
      const week = makeWeek(MONDAY, 'prev')
      let rejectGate!: (e: Error) => void
      const gate = new Promise<never>((_, reject) => {
        rejectGate = reject
      })
      const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
      const { user, aiFactory } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
      await screen.findByText('Recette prev-main-lundi-midi')
      await proposeAnother(user)
      expect(await screen.findByRole('status')).toHaveTextContent('Je compose votre semaine…')

      // Tab switch: the screen disappears, then comes back.
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))
      expect(screen.queryByRole('heading', { name: 'Vos 12 repas' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))

      expect(await screen.findByRole('status')).toHaveTextContent('Je compose votre semaine…')
      expect(screen.getByRole('button', { name: 'Autre proposition' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Remplacer le repas du lundi midi' })).toBeDisabled()
      expect(screen.getByRole('combobox', { name: /^Tranche d'âge/ })).toBeDisabled()
      expect(aiFactory).toHaveBeenCalledTimes(1)

      rejectGate(new AiError('offline', 'hors ligne'))
      // The failure happened while the screen may have been away: the message is kept in AppState.
      expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion Internet')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Autre proposition' })).toBeEnabled()
    })

    it('shows the failure message after a remount even when the generation ended while the screen was away', async () => {
      const week = makeWeek(MONDAY, 'prev')
      let rejectGate!: (e: Error) => void
      const gate = new Promise<never>((_, reject) => {
        rejectGate = reject
      })
      const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
      await screen.findByText('Recette prev-main-lundi-midi')
      await proposeAnother(user)
      await screen.findByRole('status')
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))
      rejectGate(new AiError('offline', 'hors ligne'))
      await new Promise((r) => setTimeout(r, 30))
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion Internet')
    })

    it('a second screen instance cannot start another generation while one runs', async () => {
      let rejectGate!: (e: Error) => void
      const gate = new Promise<never>((_, reject) => {
        rejectGate = reject
      })
      const ai: AiClient = { callTool: vi.fn(() => gate) as unknown as AiClient['callTool'] }
      const { user, aiFactory } = await setup({ ai })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      await screen.findByRole('status')
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))
      await user.click(screen.getByRole('button', { name: "Basculer l'écran" }))
      expect(await screen.findByRole('button', { name: 'Composer la semaine' })).toBeDisabled()
      expect(aiFactory).toHaveBeenCalledTimes(1)
      rejectGate(new AiError('offline', 'hors ligne'))
      await screen.findByRole('alert')
    })
  })

  describe('« Autre proposition » confirmation', () => {
    const batchKey = (monday: string) => `batch-bebe:batch-step:${monday}`

    it('asks for confirmation, and keeps the week when declined', async () => {
      const library = [...richLibrary('lib'), ...richLibrary('alt')]
      const week = await composeFrom(library.slice(0, 21))
      const { db, user } = await setup({ library, weeks: [week] })
      await screen.findByText(week.meals[0].main.title)
      await user.click(screen.getByRole('button', { name: 'Autre proposition' }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText('Remplacer cette semaine par une nouvelle proposition ?')).toBeInTheDocument()
      expect(within(dialog).queryByText(/Vos cases cochées/)).not.toBeInTheDocument()
      await user.click(within(dialog).getByRole('button', { name: 'Garder cette semaine' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(await savedWeek(db)).toEqual(week)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Autre proposition' })).toHaveFocus())
    })

    it('warns about ticked items and a stored batch step, and resets both on confirmation', async () => {
      const library = [...richLibrary('lib'), ...richLibrary('alt')]
      const week = { ...(await composeFrom(library.slice(0, 21))), checked: ['carotte', 'pomme'] }
      localStorage.setItem(batchKey(MONDAY), JSON.stringify({ index: 2, length: 3, sig: 'a|b|c' }))
      localStorage.setItem(batchKey('2026-12-07'), 'old')
      const { db, user } = await setup({ library, weeks: [week] })
      await screen.findByText(week.meals[0].main.title)

      await user.click(screen.getByRole('button', { name: 'Autre proposition' }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText(/Vos cases cochées et votre avancement dans la session seront réinitialisés\./)).toBeInTheDocument()
      await user.click(within(dialog).getByRole('button', { name: 'Remplacer' }))

      await waitFor(async () => expect((await savedWeek(db))?.meals[0].main.id).not.toBe(week.meals[0].main.id))
      expect((await savedWeek(db))!.checked).toEqual([])
      expect(localStorage.getItem(batchKey(MONDAY))).toBeNull()
      expect(localStorage.getItem(batchKey('2026-12-07'))).toBe('old') // only this week's progress is cleared
    })

    it('warns when only a stored batch step exists (nothing ticked)', async () => {
      const library = [...richLibrary('lib'), ...richLibrary('alt')]
      const week = await composeFrom(library.slice(0, 21))
      localStorage.setItem(batchKey(MONDAY), JSON.stringify({ index: 1, length: 3, sig: 'a|b|c' }))
      const { user } = await setup({ library, weeks: [week] })
      await screen.findByText(week.meals[0].main.title)
      await user.click(screen.getByRole('button', { name: 'Autre proposition' }))
      expect(within(await screen.findByRole('dialog')).getByText(/Vos cases cochées/)).toBeInTheDocument()
    })

    it('keeps the stored progress when the replacement fails', async () => {
      const week = { ...makeWeek(MONDAY, 'prev'), checked: ['carotte'] }
      localStorage.setItem(batchKey(MONDAY), JSON.stringify({ index: 1, length: 3, sig: 'a|b|c' }))
      const { db, user } = await setup({
        settings: { band: '9-12' },
        weeks: [week],
        ai: failing(new AiError('offline', 'hors ligne')),
      })
      await screen.findByText('Recette prev-main-lundi-midi')
      await proposeAnother(user)
      await screen.findByRole('alert')
      expect(localStorage.getItem(batchKey(MONDAY))).not.toBeNull()
      expect((await savedWeek(db))?.checked).toEqual(['carotte'])
    })

    it('needs no confirmation to compose the first week from the empty state', async () => {
      const { user } = await setup({ library: richLibrary('lib') })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Autre proposition' })).toBeInTheDocument()
    })
  })

  describe('planner inputs from the screen', () => {
    it('passes the titles of the recent weeks to the generator (cross-week title avoidance)', async () => {
      const previous = makeWeek('2026-12-07', 'ancien')
      const ai = failing(new AiError('offline', 'hors ligne'))
      const { user } = await setup({ weeks: [previous], ai })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      await screen.findByRole('alert')
      const prompts = (ai.callTool as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { user: string }).user)
      expect(prompts.length).toBeGreaterThan(0)
      for (const prompt of prompts) {
        expect(prompt).toContain('Titres à éviter')
        expect(prompt).toContain('- Recette ancien-main-lundi-midi')
        expect(prompt).toContain('- Recette ancien-fruit-lundi-midi')
      }
    })

    it('« Autre proposition » also avoids the titles of the displayed week', async () => {
      const week = makeWeek(MONDAY, 'prev')
      const ai = failing(new AiError('offline', 'hors ligne'))
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
      await screen.findByText('Recette prev-main-lundi-midi')
      await proposeAnother(user)
      await screen.findByRole('alert')
      const prompts = (ai.callTool as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { user: string }).user)
      expect(prompts.length).toBeGreaterThan(0)
      for (const prompt of prompts) expect(prompt).toContain('- Recette prev-main-lundi-midi')
    })

    it('applies the excluded allergens: library recipes with the allergen stay out and the prompt omits the foods', async () => {
      const library = [...richLibrary('lib'), ...richLibrary('alt')]
      const ai = failing(new AiError('offline', 'hors ligne'))
      const { db, user } = await setup({ library, settings: { excludedAllergens: ['poisson'] }, ai })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      await waitFor(async () => expect((await savedWeek(db))?.meals).toHaveLength(12))
      const saved = (await savedWeek(db))!
      for (const m of saved.meals) {
        for (const r of [m.main, m.fruit]) expect(r.ingredients.map((i) => i.foodId)).not.toContain('cabillaud')
      }
    })

    it('the generation prompt omits foods carrying an excluded allergen', async () => {
      const ai = failing(new AiError('offline', 'hors ligne'))
      const { user } = await setup({ settings: { excludedAllergens: ['poisson', 'gluten'] }, ai })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      await screen.findByRole('alert')
      const prompt = (ai.callTool as ReturnType<typeof vi.fn>).mock.calls[0][0].user as string
      expect(prompt).toContain('poulet |')
      expect(prompt).not.toContain('cabillaud |')
      expect(prompt).not.toContain('pates |')
    })
  })

  describe('generation budget', () => {
    it('stops a hopeless generation after 96 AI calls (24 recipes to generate) with the French budget message, and saves nothing', async () => {
      // Every draft is refused (unknown food): 2 planner attempts x 3 drafts per recipe exhaust the budget.
      const ai: AiClient = {
        callTool: vi.fn(async () => ({
          title: 'Plat',
          mealSlot: 'midi',
          minAgeMonths: 6,
          maxAgeMonths: 36,
          ingredients: [{ foodId: 'inconnu', gramsPerPortion: 50 }],
          portions: 4,
          textures: { [BAND]: 'morceaux' },
          freezable: true,
          steps: [],
        })) as unknown as AiClient['callTool'],
      }
      const { db, user } = await setup({ ai })
      await user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Trop d'essais : la génération a été arrêtée pour limiter les coûts. Réessayez ou ajustez vos réglages.",
      )
      expect((ai.callTool as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(96)
      expect(await db.weeks.all()).toEqual([])
      expect(screen.getByRole('button', { name: 'Composer la semaine' })).toBeEnabled()
    })

    it('shares one budget between « Autre proposition » and its fallback retry', async () => {
      const week = makeWeek(MONDAY, 'prev')
      const ai = failing(new AiError('api', 'panne', { status: 500 }))
      const { db, user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
      await screen.findByText('Recette prev-main-lundi-midi')
      await proposeAnother(user)
      // The empty library leaves 24 recipes to generate (96 calls in the first pass); the fallback retry gets no new budget.
      expect(await screen.findByRole('alert')).toHaveTextContent("Trop d'essais")
      expect((ai.callTool as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(96)
      expect(await savedWeek(db)).toEqual(week)
    })
  })

  describe('validated work survives a failed composition', () => {
    const compose = (user: User) => user.click(screen.getByRole('button', { name: 'Composer la semaine' }))
    const poolSize = () => Number(screen.getByTestId('pool-size').textContent)

    it('keeps the validated recipes of a failed attempt and reuses them: fewer calls the second time, pool emptied once saved', async () => {
      const { ai, state, callTool } = scriptedAi(12)
      const { db, user } = await setup({ ai })

      await compose(user)
      expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion Internet')
      expect(await db.weeks.all()).toEqual([])
      expect(state.produced).toBe(12)
      expect(poolSize()).toBe(12)

      // Second attempt: the connection is back. A fresh composition would need 24 recipes.
      state.limit = Number.POSITIVE_INFINITY
      const before = callTool.mock.calls.length
      await compose(user)
      await waitFor(async () => expect((await savedWeek(db))?.meals).toHaveLength(12))
      const secondCalls = callTool.mock.calls.length - before
      expect(secondCalls).toBeGreaterThan(0)
      expect(secondCalls).toBeLessThanOrEqual(12)
      expect(poolSize()).toBe(0)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      // The pooled recipes were placed in the week and are still « generee » (so « Garder » works).
      const saved = (await savedWeek(db))!
      const generated = saved.meals.flatMap((m) => [m.main, m.fruit]).filter((r) => /^Génération \d+$/.test(r.title))
      expect(generated.length).toBe(24)
      expect(generated.every((r) => r.origin === 'generee')).toBe(true)
      expect(new Set(generated.map((r) => r.title)).size).toBeGreaterThan(12)
    })

    it('the pool is emptied when the age band changes', async () => {
      const { ai } = scriptedAi(8)
      const { user } = await setup({ ai })
      await compose(user)
      await screen.findByRole('alert')
      expect(poolSize()).toBe(8)

      await user.click(screen.getByRole('combobox', { name: /^Tranche d'âge/ }))
      await user.click(await screen.findByRole('option', { name: '9 à 12 mois' }))
      await waitFor(() => expect(poolSize()).toBe(0))
    })

    it('a failed composition with nothing validated leaves the pool empty', async () => {
      const { user } = await setup({ ai: failing(new AiError('offline', 'hors ligne')) })
      await compose(user)
      await screen.findByRole('alert')
      expect(poolSize()).toBe(0)
    })
  })

  describe('recipe sheet (« Voir la recette »)', () => {
    it('opens a dialog with the title, texture, freezing, ingredients and steps in order', async () => {
      const library = richLibrary('lib')
      const week = await composeFrom(library)
      const { user } = await setup({ library, weeks: [week] })
      const meal = week.meals[0]
      await screen.findByText(meal.main.title)

      await user.click(screen.getByRole('button', { name: `Voir la recette : ${meal.main.title}` }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByRole('heading', { name: meal.main.title })).toBeInTheDocument()
      expect(within(dialog).getByText(meal.main.textures[BAND] === 'ecrase' ? 'écrasé' : 'morceaux')).toBeInTheDocument()
      expect(within(dialog).getByText('Congélation : oui')).toBeInTheDocument()

      const ingredients = within(within(dialog).getByRole('region', { name: 'Ingrédients' }))
      expect(ingredients.getAllByRole('listitem')).toHaveLength(meal.main.ingredients.length)
      expect(ingredients.getByText('80 g par portion')).toBeInTheDocument()
      expect(ingredients.getByText('Pomme de terre')).toBeInTheDocument()

      const steps = within(within(dialog).getByRole('region', { name: 'Étapes' })).getAllByRole('listitem')
      expect(steps).toHaveLength(meal.main.steps.length)
      expect(steps[0]).toHaveTextContent('Cuire à la casserole')
      expect(steps[0]).toHaveTextContent('15 min')
      expect(steps[0]).toHaveTextContent('Cuire doucement.')
      expect(within(steps[0]).getByRole('img', { name: 'Casserole' })).toBeInTheDocument()
    })

    it('lists an ingredient that appears twice as two rows, without a duplicate-key warning', async () => {
      const week = makeWeek(MONDAY, 'w')
      const main = week.meals[0].main
      week.meals[0] = {
        ...week.meals[0],
        main: { ...main, ingredients: [{ foodId: 'carotte', gramsPerPortion: 30 }, { foodId: 'carotte', gramsPerPortion: 20 }] },
      }
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const { user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
        await user.click(await screen.findByRole('button', { name: `Voir la recette : ${main.title}` }))
        const dialog = await screen.findByRole('dialog')
        const rows = within(within(dialog).getByRole('region', { name: 'Ingrédients' })).getAllByRole('listitem')
        expect(rows).toHaveLength(2)
        expect(rows[0]).toHaveTextContent('30 g par portion')
        expect(rows[1]).toHaveTextContent('20 g par portion')
        expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key|unique "key"/)
      } finally {
        errors.mockRestore()
      }
    })

    it('shows « Congélation : non » for a recipe that cannot be frozen', async () => {
      const week = makeWeek(MONDAY, 'w')
      week.meals[0] = { ...week.meals[0], main: { ...week.meals[0].main, freezable: false } }
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
      await user.click(await screen.findByRole('button', { name: `Voir la recette : ${week.meals[0].main.title}` }))
      expect(within(await screen.findByRole('dialog')).getByText('Congélation : non')).toBeInTheDocument()
    })

    it('closes with Fermer and gives the focus back to the button', async () => {
      const week = makeWeek(MONDAY, 'w')
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
      const button = await screen.findByRole('button', { name: `Voir la recette : ${week.meals[0].main.title}` })
      await user.click(button)
      const dialog = await screen.findByRole('dialog')
      await user.click(within(dialog).getByRole('button', { name: 'Fermer' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(button).toHaveFocus()
    })

    it('closes with the Escape key and gives the focus back', async () => {
      const week = makeWeek(MONDAY, 'w')
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
      const button = await screen.findByRole('button', { name: `Voir la recette : ${week.meals[1].main.title}` })
      await user.click(button)
      await screen.findByRole('dialog')
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(button).toHaveFocus()
    })

    it('opens from the keyboard (Enter on the focused button)', async () => {
      const week = makeWeek(MONDAY, 'w')
      const { user } = await setup({ settings: { band: '9-12' }, weeks: [week] })
      const button = await screen.findByRole('button', { name: `Voir la recette : ${week.meals[0].main.title}` })
      button.focus()
      await user.keyboard('{Enter}')
      expect(await screen.findByRole('dialog')).toBeInTheDocument()
    })

    it('is offered on every meal card in both views, for the dish and for the fruit', async () => {
      const TUESDAY = new Date(2026, 11, 15, 10)
      const current = await composeFrom(richLibrary('cur'))
      const next = { ...(await composeFrom(richLibrary('nxt'))), mondayISO: '2026-12-21' }
      const { user } = await setup({ weeks: [current, next], now: TUESDAY })
      await screen.findByText(current.meals[0].main.title)
      // current (read-only) view
      expect(screen.getAllByRole('button', { name: /^Voir la recette : / })).toHaveLength(24)
      await user.click(screen.getByRole('button', { name: `Voir la recette : ${current.meals[3].fruit.title}` }))
      expect(within(await screen.findByRole('dialog')).getByRole('heading', { name: current.meals[3].fruit.title })).toBeInTheDocument()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      // next-week view
      await user.click(screen.getByRole('button', { name: 'Semaine prochaine' }))
      await screen.findByText(next.meals[0].main.title)
      expect(screen.getAllByRole('button', { name: /^Voir la recette : / })).toHaveLength(24)
    })

    it('the buttons are at least 44 px tall', async () => {
      await setup({ settings: { band: '9-12' }, weeks: [makeWeek(MONDAY, 'w')] })
      await screen.findByText('Recette w-main-lundi-midi')
      for (const b of screen.getAllByRole('button', { name: /^Voir la recette : / })) expect(b).toHaveClass('min-h-11')
    })
  })
})
