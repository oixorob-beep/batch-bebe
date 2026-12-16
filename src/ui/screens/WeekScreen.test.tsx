import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AiError, type AiClient } from '../../ai/client'
import { FOODS } from '../../data/foods'
import { openDb, type Db, type Settings } from '../../db/db'
import { makeWeek, uniqueDbName } from '../../db/fixtures'
import { validSteps } from '../../test/steps'
import { composeWeek } from '../../domain/planner'
import { seasonalHighlights } from '../../domain/season'
import type { Recipe, Slot, Texture, Week } from '../../domain/types'
import { AppStateProvider, ServicesProvider, type Services } from '../services'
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
        <WeekScreen onStartSession={onStartSession} />
      </AppStateProvider>
    </ServicesProvider>,
  )
  await screen.findByRole('heading', { name: 'Vos 12 repas' })
  await waitFor(() => expect(screen.queryByText('Chargement…')).not.toBeInTheDocument())
  return { db, ai, aiFactory, onStartSession, user }
}

const savedWeek = (db: Awaited<ReturnType<typeof setup>>['db']) => db.weeks.get(MONDAY)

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

  it('shows the next Monday during the week', async () => {
    await setup({
      settings: { band: '9-12' },
      weeks: [makeWeek('2026-12-14', 'monday14'), makeWeek('2026-12-21', 'monday21')],
      now: new Date(2026, 11, 15, 10), // Tuesday -> Monday 21
    })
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

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))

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
    // A non-fatal API error: every generation fails, so no meal can be composed.
    const ai = failing(new AiError('api', 'panne', { status: 500 }))
    const { db, user } = await setup({ settings: { band: '9-12' }, weeks: [week], ai })
    await screen.findByText('Recette prev-main-lundi-midi')

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Impossible de compléter la semaine : 12 repas manquants.')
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

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))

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

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))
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
    const { user } = await setup({ ai: failing(new AiError('api', 'panne', { status: 500 })) })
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

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))

    await waitFor(async () => expect(await savedWeek(db)).not.toEqual(week))
    const saved = (await savedWeek(db))!
    expect(saved.meals.flatMap((m) => [m.main.id, m.fruit.id]).filter((id) => before.has(id))).toEqual([])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Autre proposition still succeeds when the library is too small to avoid the current week', async () => {
    const lib = richLibrary('lib')
    const week = await composeFrom(lib)
    const { db, user } = await setup({ library: lib, weeks: [week] })
    await screen.findByText(week.meals[0].main.title)

    await user.click(screen.getByRole('button', { name: 'Autre proposition' }))

    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const saved = (await savedWeek(db))!
    expect(saved.meals).toHaveLength(12)
    expect(saved.mondayISO).toBe(MONDAY)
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
})
