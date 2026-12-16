import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiError, type AiClient } from '../../ai/client'
import { ALLERGENS } from '../../data/allergens'
import { FOODS } from '../../data/foods'
import { exportData } from '../../db/backup'
import { openDb, type Settings } from '../../db/db'
import { makeRecipe, makeWeek, snapshot, uniqueDbName } from '../../db/fixtures'
import { AGE_BANDS } from '../../domain/ages'
import { importRecipe, type ImportRecipeDraft } from '../../import/importRecipe'
import { NO_KEY_MESSAGE } from '../errors'
import { AppStateProvider, ServicesProvider, type Services } from '../services'
import { SettingsScreen } from './SettingsScreen'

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

const fixtures = import.meta.glob('../../import/fixtures/*.html', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>
const SIMPLE_HTML = fixtures['../../import/fixtures/jsonld-simple.html']
const NO_RECIPE_HTML = fixtures['../../import/fixtures/no-recipe.html']

const RELAY = 'https://relais.exemple.workers.dev'
const TOKEN = 'jeton-relais-secret-4242'
const API_KEY = 'sk-ant-secret-key-1234567890'
const PAGE_URL = 'https://exemple.fr/puree-carottes'
const IMAGE_URL = 'https://exemple.fr/img/puree.jpg'
const CTX = { band: '9-12', month: 12, foods: FOODS, allowFrozen: true } as const

// --- Doublures ---------------------------------------------------------------------------------

type Draft = ReturnType<typeof ImportRecipeDraft.parse>

const draft = (over: Partial<Draft> = {}): Draft => ({
  isRecipe: true,
  title: 'Purée de carottes et pommes de terre',
  mealSlot: 'midi',
  minAgeMonths: 6,
  maxAgeMonths: 36,
  portions: 4,
  textures: { '9-12': 'ecrase' },
  freezable: true,
  steps: [
    { op: 'vapeur', foodIds: ['carotte', 'pomme-de-terre'], minutes: 20, note: 'Cuire les légumes à la vapeur.' },
    { op: 'ecraser', foodIds: ['carotte', 'pomme-de-terre'], minutes: 3, note: 'Écraser à la fourchette.' },
  ],
  sourceIngredients: [
    { text: '300 g de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 90, isSeasoning: false },
    { text: '100 g de pommes de terre', foodId: 'pomme-de-terre', closestFoodId: null, gramsPerPortion: 40, isSeasoning: false },
  ],
  ...over,
})

const MANIOC_DRAFT = draft({
  sourceIngredients: [
    { text: '300 g de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 90, isSeasoning: false },
    { text: '100 g de manioc', foodId: null, closestFoodId: 'pomme-de-terre', gramsPerPortion: 40, isSeasoning: false },
  ],
})

const UNMAPPED_DRAFT = draft({
  sourceIngredients: [
    { text: '300 g de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 90, isSeasoning: false },
    { text: 'lait de coco', foodId: null, closestFoodId: null, gramsPerPortion: 30, isSeasoning: false },
    { text: 'fruit du dragon', foodId: null, closestFoodId: null, gramsPerPortion: 30, isSeasoning: false },
  ],
})

const VIOLATION_DRAFT = draft({
  sourceIngredients: [
    { text: '1 kg de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 900, isSeasoning: false },
    { text: 'crevettes', foodId: 'crevette', closestFoodId: null, gramsPerPortion: 5, isSeasoning: false },
  ],
})

type Call = { system: string; user: string; toolName: string; jsonSchema: object }
type FakeAi = AiClient & { calls: Call[] }

const fakeAi = (answer: Draft | { isRecipe: false } | Error): FakeAi => {
  const calls: Call[] = []
  return {
    calls,
    callTool: (async (args: Call) => {
      calls.push(args)
      if (answer instanceof Error) throw answer
      return answer
    }) as AiClient['callTool'],
  }
}

interface RelayOptions {
  html?: string
  finalUrl?: string
  pageStatus?: number
  imageStatus?: number
  delayMs?: number
}

/** Faux relais : la page en JSON, ou l'image (trois octets « IMG ») selon `mode`. */
function fakeRelay(opts: RelayOptions = {}) {
  return vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
    const mode = new URL(String(input)).searchParams.get('mode')
    if (mode === 'image') {
      if (opts.imageStatus && opts.imageStatus !== 200) {
        return new Response(JSON.stringify({ error: 'upstream', message: 'Image introuvable.' }), { status: opts.imageStatus })
      }
      return new Response(new Uint8Array([73, 77, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } })
    }
    if (opts.pageStatus && opts.pageStatus !== 200) {
      return new Response(JSON.stringify({ error: 'forbidden-token', message: 'Jeton du relais refusé.' }), {
        status: opts.pageStatus,
      })
    }
    return new Response(JSON.stringify({ html: opts.html ?? SIMPLE_HTML, finalUrl: opts.finalUrl ?? PAGE_URL }), { status: 200 })
  }) as unknown as ReturnType<typeof vi.fn<typeof fetch>>
}

interface Options {
  settings?: Partial<Settings>
  ai?: FakeAi
  fetchImpl?: ReturnType<typeof fakeRelay>
  now?: Date
  seed?: (db: Services['db']) => Promise<void>
}

async function setup(opts: Options = {}) {
  const db = await openDb(uniqueDbName())
  if (opts.settings) await db.settings.set(opts.settings)
  await opts.seed?.(db)
  const ai = opts.ai ?? fakeAi(draft())
  const aiFactory = vi.fn(() => ai as AiClient)
  const fetchImpl = opts.fetchImpl ?? fakeRelay()
  const now = opts.now ?? new Date(2026, 11, 13, 10)
  const services: Services = { db, now: () => now, foods: FOODS, aiFactory, fetchImpl: fetchImpl as unknown as typeof fetch }
  const user = userEvent.setup()
  const view = render(
    <ServicesProvider services={services}>
      <AppStateProvider>
        <SettingsScreen />
      </AppStateProvider>
    </ServicesProvider>,
  )
  await screen.findByRole('heading', { level: 1, name: 'Réglages' })
  const band = opts.settings?.band ?? '9-12'
  await waitFor(() => expect(screen.getByRole('combobox', { name: "Tranche d'âge" })).toHaveTextContent(AGE_BANDS[band].label))
  return { db, ai, aiFactory, fetchImpl, user, view }
}

const section = (name: string) => screen.getByRole('region', { name })
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement

/** Aucune trace de `secret` dans le texte ni dans un attribut quelconque du document. */
function expectNoSecretInDom(secret: string) {
  expect(document.body.textContent).not.toContain(secret)
  for (const el of document.body.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      expect(attr.value, `attribut ${attr.name} de <${el.tagName.toLowerCase()}>`).not.toContain(secret)
    }
  }
}

/** Aucun attribut d'aucun élément ne contient `needle` (jamais d'image ni de lien venant d'une page importée). */
function expectNoAttributeContaining(needle: string) {
  for (const el of document.body.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) expect(attr.value).not.toContain(needle)
  }
}

// --- Tranche d'âge -----------------------------------------------------------------------------

describe('SettingsScreen: tranche d\'âge', () => {
  it('saves the age band', async () => {
    const { db, user } = await setup()
    await user.click(screen.getByRole('combobox', { name: "Tranche d'âge" }))
    await user.click(await screen.findByRole('option', { name: '24 à 36 mois' }))

    await waitFor(async () => expect((await db.settings.get()).band).toBe('24-36'))
    expect(within(section("Tranche d'âge")).getByRole('status')).toHaveTextContent('Enregistré')
    expect(screen.getByRole('combobox', { name: "Tranche d'âge" })).toHaveTextContent('24 à 36 mois')
  })

  it('lists the four age bands', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('combobox', { name: "Tranche d'âge" }))
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(Object.values(AGE_BANDS).map((b) => b.label))
  })
})

// --- Bibliothèque ------------------------------------------------------------------------------

describe('SettingsScreen: bibliothèque', () => {
  const lib = () => within(section('Bibliothèque'))
  const seed = async (db: Services['db']) => {
    await db.recipes.put(makeRecipe('r-gen', 'midi', { title: 'Soupe de courge', origin: 'generee' }))
    await db.recipes.put(makeRecipe('r-imp', 'midi', { title: 'Purée maison', origin: 'importee' }))
  }

  it('shows an empty state when nothing has been kept', async () => {
    await setup()
    expect(await lib().findByText("Aucune recette gardée pour l'instant.")).toBeInTheDocument()
    expect(lib().queryByRole('list')).not.toBeInTheDocument()
  })

  it('lists the saved recipes with their origin and a delete button of at least 44 px', async () => {
    await setup({ seed })
    const list = await lib().findByRole('list', { name: 'Recettes de la bibliothèque' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Purée maison')
    expect(items[0]).toHaveTextContent('importée')
    expect(items[1]).toHaveTextContent('Soupe de courge')
    expect(items[1]).toHaveTextContent('générée')
    for (const button of lib().getAllByRole('button', { name: /^Supprimer/ })) expect(button).toHaveClass('min-h-11')
    expect(lib().queryByText("Aucune recette gardée pour l'instant.")).not.toBeInTheDocument()
  })

  it('asks for confirmation and deletes nothing before it is given', async () => {
    const { db, user } = await setup({ seed })
    await user.click(await lib().findByRole('button', { name: 'Supprimer « Soupe de courge »' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Supprimer « Soupe de courge » de la bibliothèque ?')).toBeInTheDocument()
    expect((await db.recipes.all()).map((r) => r.id).sort()).toEqual(['r-gen', 'r-imp'])

    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect((await db.recipes.all()).map((r) => r.id).sort()).toEqual(['r-gen', 'r-imp'])
    expect(lib().getByText('Soupe de courge')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Supprimer « Soupe de courge »' })).toHaveFocus()
  })

  it('deletes the recipe once confirmed and leaves the weeks untouched', async () => {
    const week = makeWeek('2026-12-14', 'w')
    week.meals[0] = { ...week.meals[0], main: makeRecipe('r-gen', 'midi', { title: 'Soupe de courge' }) }
    const { db, user } = await setup({
      seed: async (d) => {
        await seed(d)
        await d.weeks.put(week)
      },
    })
    await user.click(await lib().findByRole('button', { name: 'Supprimer « Soupe de courge »' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }))

    await waitFor(async () => expect((await db.recipes.all()).map((r) => r.id)).toEqual(['r-imp']))
    expect(lib().queryByText('Soupe de courge')).not.toBeInTheDocument()
    expect(lib().getByRole('status')).toHaveTextContent('Recette supprimée.')
    expect(await db.weeks.get('2026-12-14')).toEqual(week) // the week keeps its full recipe
  })

  it('shows an error and keeps the recipe when the deletion fails', async () => {
    const { db, user } = await setup({ seed })
    vi.spyOn(db.recipes, 'remove').mockRejectedValueOnce(new Error('quota'))
    await user.click(await lib().findByRole('button', { name: 'Supprimer « Purée maison »' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }))
    expect(await lib().findByRole('alert')).toHaveTextContent('Impossible de supprimer la recette.')
    expect(lib().getByText('Purée maison')).toBeInTheDocument()
    expect(await db.recipes.all()).toHaveLength(2)
  })

  it('shows a recipe saved by the import without reloading the screen', async () => {
    const { user } = await setup({ settings: { band: '9-12', apiKey: API_KEY, relayUrl: RELAY, relayToken: TOKEN } })
    expect(await lib().findByText("Aucune recette gardée pour l'instant.")).toBeInTheDocument()
    await user.type(screen.getByLabelText('Adresse de la recette'), PAGE_URL)
    await user.click(within(section('Importer une recette')).getByRole('button', { name: 'Importer' }))
    await user.click(await within(section('Importer une recette')).findByRole('button', { name: 'Enregistrer dans la bibliothèque' }))
    expect(await lib().findByText('Purée de carottes et pommes de terre')).toBeInTheDocument()
    expect(lib().getByText('importée')).toBeInTheDocument()
  })
})

// --- Allergènes à exclure ----------------------------------------------------------------------

describe('SettingsScreen: allergènes à exclure', () => {
  const chips = () => within(section('Allergènes à exclure'))

  it('shows one toggle chip per allergen of the vocabulary, none pressed by default, each at least 44 px tall', async () => {
    await setup()
    const group = chips().getByRole('group', { name: 'Allergènes à exclure' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(ALLERGENS.map((a) => a.label))
    for (const button of buttons) {
      expect(button).toHaveAttribute('aria-pressed', 'false')
      expect(button).toHaveClass('min-h-11')
    }
    expect(chips().getByText("S'applique aux prochaines compositions et aux imports.")).toBeInTheDocument()
  })

  it('toggling a chip saves immediately with « Enregistré », and toggling again removes it', async () => {
    const { db, user } = await setup()
    await user.click(chips().getByRole('button', { name: 'Gluten' }))
    await waitFor(async () => expect((await db.settings.get()).excludedAllergens).toEqual(['gluten']))
    expect(chips().getByRole('button', { name: 'Gluten' })).toHaveAttribute('aria-pressed', 'true')
    expect(chips().getByRole('status')).toHaveTextContent('Enregistré')

    await user.click(chips().getByRole('button', { name: 'Poisson' }))
    await waitFor(async () => expect((await db.settings.get()).excludedAllergens).toEqual(['gluten', 'poisson']))

    await user.click(chips().getByRole('button', { name: 'Gluten' }))
    await waitFor(async () => expect((await db.settings.get()).excludedAllergens).toEqual(['poisson']))
    expect(chips().getByRole('button', { name: 'Gluten' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('restores the saved selection on load', async () => {
    await setup({ settings: { excludedAllergens: ['lait', 'sesame'] } })
    await waitFor(() => expect(chips().getByRole('button', { name: 'Lait' })).toHaveAttribute('aria-pressed', 'true'))
    expect(chips().getByRole('button', { name: 'Sésame' })).toHaveAttribute('aria-pressed', 'true')
    expect(chips().getByRole('button', { name: 'Soja' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('shows an error and keeps the previous selection when saving fails', async () => {
    const { db, user } = await setup()
    vi.spyOn(db.settings, 'set').mockRejectedValueOnce(new Error('quota'))
    await user.click(chips().getByRole('button', { name: 'Œuf' }))
    expect(await chips().findByRole('alert')).toHaveTextContent("Impossible d'enregistrer ce réglage.")
    expect(chips().getByRole('button', { name: 'Œuf' })).toHaveAttribute('aria-pressed', 'false')
    expect((await db.settings.get()).excludedAllergens).toEqual([])
  })

  it('two quick taps are both kept', async () => {
    const { db, user } = await setup()
    await user.click(chips().getByRole('button', { name: 'Lupin' }))
    await user.click(chips().getByRole('button', { name: 'Soja' }))
    await waitFor(async () => expect((await db.settings.get()).excludedAllergens).toEqual(['soja', 'lupin']))
  })
})

// --- Clé d'accès à l'IA ------------------------------------------------------------------------

describe('SettingsScreen: intelligence artificielle', () => {
  it('the api key field is a password field and is saved', async () => {
    const { db, user } = await setup()
    const input = field("Clé d'accès à l'IA")
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveAttribute('autocomplete', 'new-password')

    await user.type(input, API_KEY)
    await user.tab() // vers le bouton d'affichage : pas encore enregistré, la saisie reste
    expect(input).toHaveValue(API_KEY)
    expect((await db.settings.get()).apiKey).toBeNull()
    await user.tab()

    await waitFor(async () => expect((await db.settings.get()).apiKey).toBe(API_KEY))
    expect(within(section('Intelligence artificielle')).getByRole('status')).toHaveTextContent('Enregistré')
    expect(await screen.findByText('Clé enregistrée')).toBeInTheDocument()
    expect(field("Clé d'accès à l'IA")).toHaveValue('')
  })

  it('saves the api key with Enter', async () => {
    const { db, user } = await setup()
    await user.type(field("Clé d'accès à l'IA"), `${API_KEY}{Enter}`)
    await waitFor(async () => expect((await db.settings.get()).apiKey).toBe(API_KEY))
  })

  it('trims the api key', async () => {
    const { db, user } = await setup()
    await user.type(field("Clé d'accès à l'IA"), `  ${API_KEY}  {Enter}`)
    await waitFor(async () => expect((await db.settings.get()).apiKey).toBe(API_KEY))
  })

  it('the api key never appears as text or in any attribute of the DOM', async () => {
    const { user } = await setup({ settings: { apiKey: API_KEY } })
    expect(await screen.findByText('Clé enregistrée')).toBeInTheDocument()
    expectNoSecretInDom(API_KEY)

    // Même après avoir saisi puis enregistré une autre clé.
    const other = 'sk-ant-another-secret-999'
    await user.type(field("Clé d'accès à l'IA"), `${other}{Enter}`)
    await waitFor(() => expect(field("Clé d'accès à l'IA")).toHaveValue(''))
    expectNoSecretInDom(other)
    expectNoSecretInDom(API_KEY)
  })

  it('the show/hide toggle only changes the input type', async () => {
    const { db, user } = await setup()
    const input = field("Clé d'accès à l'IA")
    await user.type(input, 'sk-ant-typing')
    const toggle = screen.getByRole('button', { name: "Afficher la clé d'accès" })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    await user.click(toggle)
    expect(input).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    // Basculer l'affichage n'enregistre rien et ne fait pas perdre la saisie.
    expect(input).toHaveValue('sk-ant-typing')
    expect((await db.settings.get()).apiKey).toBeNull()

    await user.click(toggle)
    expect(input).toHaveAttribute('type', 'password')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveAccessibleName("Afficher la clé d'accès")
  })

  it('removes the api key with the delete button', async () => {
    const { db, user } = await setup({ settings: { apiKey: API_KEY } })
    await screen.findByText('Clé enregistrée')

    await user.click(screen.getByRole('button', { name: 'Supprimer la clé' }))

    await waitFor(async () => expect((await db.settings.get()).apiKey).toBeNull())
    expect(screen.queryByText('Clé enregistrée')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Supprimer la clé' })).not.toBeInTheDocument()
  })

  it('keeps the api key when the field is emptied or whitespace-only (only Supprimer removes it)', async () => {
    const { db, user } = await setup({ settings: { apiKey: API_KEY } })
    await screen.findByText('Clé enregistrée')
    const input = field("Clé d'accès à l'IA")

    await user.type(input, 'x')
    await user.clear(input)
    await user.tab()
    await user.tab()
    expect((await db.settings.get()).apiKey).toBe(API_KEY)
    expect(input).toHaveValue('')
    expect(within(section('Intelligence artificielle')).getByRole('status')).toBeEmptyDOMElement()

    await user.type(input, '   {Enter}')
    expect((await db.settings.get()).apiKey).toBe(API_KEY)
    expect(within(section('Intelligence artificielle')).getByRole('status')).toBeEmptyDOMElement()
    expect(screen.getByText('Clé enregistrée')).toBeInTheDocument()
  })

  it('keeps the saved api key when the field is only focused and left', async () => {
    const { db, user } = await setup({ settings: { apiKey: API_KEY } })
    await screen.findByText('Clé enregistrée')
    await user.click(field("Clé d'accès à l'IA"))
    await user.tab()
    await user.tab()
    expect((await db.settings.get()).apiKey).toBe(API_KEY)
  })

  it('shows the default model and saves a new one', async () => {
    const { db, user } = await setup()
    const input = field("Nom du modèle d'IA")
    expect(input).toHaveValue('claude-sonnet-5-5')

    await user.clear(input)
    await user.type(input, '  claude-autre-modele  ')
    await user.tab()

    await waitFor(async () => expect((await db.settings.get()).model).toBe('claude-autre-modele'))
    expect(within(section('Intelligence artificielle')).getByRole('status')).toHaveTextContent('Enregistré')
  })

  it('falls back to the default model when the field is emptied', async () => {
    const { db, user } = await setup({ settings: { model: 'claude-autre-modele' } })
    await waitFor(() => expect(field("Nom du modèle d'IA")).toHaveValue('claude-autre-modele'))
    await user.clear(field("Nom du modèle d'IA"))
    await user.tab()
    await waitFor(async () => expect((await db.settings.get()).model).toBe('claude-sonnet-5-5'))
    expect(field("Nom du modèle d'IA")).toHaveValue('claude-sonnet-5-5')
  })

  it('explains that the key stays on the device', async () => {
    await setup()
    expect(
      within(section('Intelligence artificielle')).getByText(
        "La clé reste sur cet appareil et n'est jamais incluse dans la sauvegarde.",
      ),
    ).toBeInTheDocument()
  })
})

// --- Relais ------------------------------------------------------------------------------------

describe('SettingsScreen: relais d\'import', () => {
  const urlField = () => field("Adresse du relais")

  it('rejects a relay url that is not https (or local http) and saves nothing', async () => {
    const { db, user } = await setup()
    await user.type(urlField(), 'http://example.com{Enter}')

    const alert = await within(section("Relais d'import")).findByRole('alert')
    expect(alert).toHaveTextContent(/https/)
    expect(urlField()).toHaveAttribute('aria-invalid', 'true')
    expect((await db.settings.get()).relayUrl).toBeNull()
  })

  it.each(['http://localhost.evil.com', 'javascript:alert(1)', 'https://', 'ftp://relais.exemple.fr', 'relais.exemple.fr'])(
    'rejects %s',
    async (bad) => {
      const { db, user } = await setup()
      await user.type(urlField(), `${bad}{Enter}`)
      await within(section("Relais d'import")).findByRole('alert')
      expect((await db.settings.get()).relayUrl).toBeNull()
    },
  )

  it.each(['https://x.workers.dev', 'http://localhost:8787', 'http://127.0.0.1:8787'])('accepts %s', async (good) => {
    const { db, user } = await setup()
    await user.type(urlField(), `${good}{Enter}`)
    await waitFor(async () => expect((await db.settings.get()).relayUrl).toBe(good))
    expect(within(section("Relais d'import")).getByRole('status')).toHaveTextContent('Enregistré')
    expect(urlField()).not.toHaveAttribute('aria-invalid', 'true')
    expect(within(section("Relais d'import")).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('trims the url, and clears it when the field is emptied', async () => {
    const { db, user } = await setup()
    await user.type(urlField(), '  https://x.workers.dev  ')
    await user.tab()
    await waitFor(async () => expect((await db.settings.get()).relayUrl).toBe('https://x.workers.dev'))
    await waitFor(() => expect(urlField()).toHaveValue('https://x.workers.dev'))

    await user.clear(urlField())
    await user.tab()
    await waitFor(async () => expect((await db.settings.get()).relayUrl).toBeNull())
  })

  it('clears the error once a valid url is saved', async () => {
    const { db, user } = await setup()
    await user.type(urlField(), 'http://example.com{Enter}')
    await within(section("Relais d'import")).findByRole('alert')
    await user.clear(urlField())
    await user.type(urlField(), 'https://x.workers.dev{Enter}')
    await waitFor(async () => expect((await db.settings.get()).relayUrl).toBe('https://x.workers.dev'))
    expect(within(section("Relais d'import")).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the relay token is a password field, is saved and never rendered as text', async () => {
    const { db, user } = await setup()
    const input = field('Jeton du relais')
    expect(input).toHaveAttribute('type', 'password')

    expect(input).toHaveAttribute('autocomplete', 'new-password')
    await user.type(input, TOKEN)
    const toggle = screen.getByRole('button', { name: 'Afficher le jeton du relais' })
    await user.click(toggle)
    expect(input).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await user.click(toggle)
    expect(input).toHaveAttribute('type', 'password')
    await user.tab() // vers le bouton d'affichage
    expect((await db.settings.get()).relayToken).toBeNull()
    expect(input).toHaveValue(TOKEN)
    await user.tab()

    await waitFor(async () => expect((await db.settings.get()).relayToken).toBe(TOKEN))
    expect(await within(section("Relais d'import")).findByText('Jeton enregistré')).toBeInTheDocument()
    expectNoSecretInDom(TOKEN)
  })

  it('does not echo a saved token and can remove it', async () => {
    const { db, user } = await setup({ settings: { relayToken: TOKEN } })
    await screen.findByText('Jeton enregistré')
    expectNoSecretInDom(TOKEN)
    await user.click(screen.getByRole('button', { name: 'Supprimer le jeton' }))
    await waitFor(async () => expect((await db.settings.get()).relayToken).toBeNull())
  })

  it('keeps the relay token when the field is emptied or whitespace-only', async () => {
    const { db, user } = await setup({ settings: { relayToken: TOKEN } })
    await screen.findByText('Jeton enregistré')
    const input = field('Jeton du relais')
    await user.type(input, 'x')
    await user.clear(input)
    await user.tab()
    await user.tab()
    await user.type(input, '   {Enter}')
    expect((await db.settings.get()).relayToken).toBe(TOKEN)
    expect(screen.getByText('Jeton enregistré')).toBeInTheDocument()
    expect(within(section("Relais d'import")).getByRole('status')).toBeEmptyDOMElement()
  })

  it('shows the help texts', async () => {
    await setup()
    const relay = within(section("Relais d'import"))
    expect(relay.getByText("Le jeton reste sur cet appareil et n'est jamais inclus dans la sauvegarde.")).toBeInTheDocument()
    expect(relay.getByText("Voir relay/README.md pour l'installer.")).toBeInTheDocument()
  })
})

// --- À propos ----------------------------------------------------------------------------------

describe('SettingsScreen: à propos', () => {
  it('shows the medical disclaimer', async () => {
    await setup()
    expect(
      within(section('À propos')).getByText(
        "Cette application est une aide, pas un avis médical. Les tables d'aliments, d'âges et de portions sont provisoires : faites-les relire par votre pédiatre.",
      ),
    ).toBeInTheDocument()
  })

  it('lists the tables that are still provisional', async () => {
    await setup()
    const about = within(section('À propos'))
    expect(about.getByText(/encore provisoires/i)).toHaveTextContent(/aliments/)
    expect(about.getByText(/encore provisoires/i)).toHaveTextContent(/portions/)
  })
})

// --- Sauvegarde --------------------------------------------------------------------------------

describe('SettingsScreen: sauvegarde', () => {
  let created: Blob[]
  let revoked: string[]
  let downloads: { download: string; href: string }[]

  beforeEach(() => {
    created = []
    revoked = []
    downloads = []
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      created.push(blob as Blob)
      return `blob:test/${created.length - 1}`
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url)
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ download: this.download, href: this.href })
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const seedLibrary = async (db: Services['db']) => {
    await db.recipes.put(makeRecipe('r1'))
    await db.weeks.put(makeWeek('2026-12-14', 'w'))
    await db.images.put('img-1', new Blob(['PIXELS'], { type: 'image/png' }))
  }

  const backupFile = async (settings: Partial<Settings> = {}) => {
    const other = await openDb(uniqueDbName())
    await other.recipes.put(makeRecipe('from-backup'))
    await other.settings.set({ band: '24-36', model: 'claude-test-9', ...settings })
    return new File([await exportData(other)], 'sauvegarde.json', { type: 'application/json' })
  }

  const pickFile = async (user: ReturnType<typeof userEvent.setup>, file: File) => {
    await user.upload(screen.getByLabelText('Fichier de sauvegarde'), file)
  }

  it('export downloads a file without the api key and without the relay token', async () => {
    const { user } = await setup({
      settings: { apiKey: API_KEY, relayToken: TOKEN, relayUrl: RELAY },
      seed: seedLibrary,
      now: new Date(2026, 11, 13, 10),
    })

    await user.click(screen.getByRole('button', { name: 'Exporter mes données' }))

    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]).toEqual({ download: 'batch-bebe-sauvegarde-2026-12-13.json', href: 'blob:test/0' })
    const blob = created[0]
    expect(blob.type).toBe('application/json')
    const text = await blob.text()
    const parsed = JSON.parse(text) as { recipes: unknown[]; settings: Record<string, unknown> }
    expect(parsed.recipes).toHaveLength(1)
    expect(parsed.settings).not.toHaveProperty('apiKey')
    expect(parsed.settings).not.toHaveProperty('relayToken')
    expect(text).not.toContain('apiKey')
    expect(text).not.toContain('relayToken')
    expect(text).not.toContain(API_KEY)
    expect(text).not.toContain(TOKEN)
    // L'adresse temporaire est révoquée une fois le téléchargement lancé.
    await waitFor(() => expect(revoked).toEqual(['blob:test/0']), { timeout: 3000 })
    expect(within(section('Sauvegarde')).getByRole('status')).toHaveTextContent('Sauvegarde exportée.')
  })

  it('the file input accepts json only', async () => {
    await setup()
    expect(screen.getByLabelText('Fichier de sauvegarde')).toHaveAttribute('accept', 'application/json,.json')
  })

  it('refuses a backup file larger than 20 MB before reading it', async () => {
    const { db, user } = await setup({ seed: seedLibrary })
    const before = await snapshot(db)
    const big = new File(['{}'], 'enorme.json', { type: 'application/json' })
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 })
    const read = vi.spyOn(big, 'text')

    await pickFile(user, big)

    expect(await within(section('Sauvegarde')).findByRole('alert')).toHaveTextContent(
      'Ce fichier est trop volumineux pour être une sauvegarde.',
    )
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await snapshot(db)).toEqual(before)
    expect(screen.getByLabelText('Fichier de sauvegarde')).toHaveValue('')
  })

  it('importing an invalid backup shows an error and keeps data', async () => {
    const { db, user } = await setup({ settings: { apiKey: API_KEY, relayToken: TOKEN }, seed: seedLibrary })
    const before = await snapshot(db)

    await pickFile(user, new File(['{"version":1,"exportedAt":"2026'], 'casse.json', { type: 'application/json' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remplacer' }))

    const alert = await within(section('Sauvegarde')).findByRole('alert')
    expect(alert).toHaveTextContent(/Fichier de sauvegarde invalide/)
    expect(await snapshot(db)).toEqual(before)
    expect(within(section('Sauvegarde')).getByRole('status')).not.toHaveTextContent('Sauvegarde importée.')
  })

  it('importing a backup with an unsafe relay address shows a French error and keeps data', async () => {
    const { db, user } = await setup({ seed: seedLibrary })
    const before = await snapshot(db)
    const file = JSON.parse(await (await backupFile()).text())
    file.settings.relayUrl = 'http://relais.exemple.fr'
    await pickFile(user, new File([JSON.stringify(file)], 'sauvegarde.json', { type: 'application/json' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remplacer' }))
    expect(await within(section('Sauvegarde')).findByRole('alert')).toHaveTextContent(/adresse du relais doit commencer par https/)
    expect(await snapshot(db)).toEqual(before)
  })

  it('importing a backup applies its excluded allergens to the chips', async () => {
    const { user } = await setup({ seed: seedLibrary })
    await pickFile(user, await backupFile({ excludedAllergens: ['arachide'] }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remplacer' }))
    await waitFor(() =>
      expect(within(section('Allergènes à exclure')).getByRole('button', { name: 'Arachide' })).toHaveAttribute('aria-pressed', 'true'),
    )
  })

  it('asks for confirmation and imports nothing when the dialog is cancelled', async () => {
    const { db, user } = await setup({ seed: seedLibrary })
    const before = await snapshot(db)

    await pickFile(user, await backupFile())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Remplacer toutes vos données actuelles par cette sauvegarde ?')).toBeInTheDocument()
    expect(within(dialog).getByText('Cette action est irréversible.')).toBeInTheDocument()
    expect(await snapshot(db)).toEqual(before)

    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await snapshot(db)).toEqual(before)
    expect(within(section('Sauvegarde')).getByRole('status')).not.toHaveTextContent('Sauvegarde importée.')
  })

  it('a successful backup import replaces the data, keeps the keys, reloads and updates the displayed settings', async () => {
    const { db, user } = await setup({ settings: { apiKey: API_KEY, relayToken: TOKEN }, seed: seedLibrary })

    await pickFile(user, await backupFile())
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remplacer' }))

    await waitFor(() => expect(within(section('Sauvegarde')).getByRole('status')).toHaveTextContent('Sauvegarde importée.'))
    expect((await db.recipes.all()).map((r) => r.id)).toEqual(['from-backup'])
    expect(await db.weeks.all()).toHaveLength(0)
    const settings = await db.settings.get()
    expect(settings).toMatchObject({ band: '24-36', model: 'claude-test-9', apiKey: API_KEY, relayToken: TOKEN })
    // reload() : l'écran affiche les réglages importés, sans rechargement de la page.
    await waitFor(() => expect(screen.getByRole('combobox', { name: "Tranche d'âge" })).toHaveTextContent('24 à 36 mois'))
    expect(field("Nom du modèle d'IA")).toHaveValue('claude-test-9')
    expect(screen.getByText('Clé enregistrée')).toBeInTheDocument()
    expectNoSecretInDom(API_KEY)
  })
})

// --- Import de recette -------------------------------------------------------------------------

describe('SettingsScreen: importer une recette', () => {
  const READY = { band: '9-12' as const, apiKey: API_KEY, relayUrl: RELAY, relayToken: TOKEN }
  const importSection = () => within(section('Importer une recette'))

  const startImport = async (user: ReturnType<typeof userEvent.setup>, url = PAGE_URL) => {
    await user.type(screen.getByLabelText('Adresse de la recette'), url)
    await user.click(importSection().getByRole('button', { name: 'Importer' }))
  }

  const recipesIn = (db: Services['db']) => db.recipes.all()

  it('refuses a recipe that contains an excluded allergen, naming it, and saves nothing', async () => {
    const withPasta = draft({
      sourceIngredients: [
        { text: '300 g de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 90, isSeasoning: false },
        { text: 'pâtes', foodId: 'pates', closestFoodId: null, gramsPerPortion: 40, isSeasoning: false },
      ],
    })
    const { db, user } = await setup({ settings: { ...READY, excludedAllergens: ['gluten'] }, ai: fakeAi(withPasta) })
    await startImport(user)
    const alert = await importSection().findByRole('alert')
    expect(alert).toHaveTextContent('Pâtes contient un allergène exclu : gluten.')
    expect(importSection().queryByRole('button', { name: 'Enregistrer dans la bibliothèque' })).not.toBeInTheDocument()
    expect(await recipesIn(db)).toEqual([])
  })

  it('accepts the same recipe when the allergen is not excluded', async () => {
    const withPasta = draft({
      sourceIngredients: [
        { text: '300 g de carottes', foodId: 'carotte', closestFoodId: null, gramsPerPortion: 90, isSeasoning: false },
        { text: 'pâtes', foodId: 'pates', closestFoodId: null, gramsPerPortion: 40, isSeasoning: false },
      ],
    })
    const { user } = await setup({ settings: READY, ai: fakeAi(withPasta) })
    await startImport(user)
    expect(await importSection().findByRole('button', { name: 'Enregistrer dans la bibliothèque' })).toBeInTheDocument()
  })

  it('importing a recipe by url shows its adaptations and asks for confirmation before saving', async () => {
    const ai = fakeAi(MANIOC_DRAFT)
    const { db, user, fetchImpl, aiFactory } = await setup({ settings: READY, ai })

    await startImport(user)

    expect(await importSection().findByRole('heading', { name: 'Adaptations proposées' })).toBeInTheDocument()
    expect(importSection().getByRole('heading', { name: 'Purée de carottes et pommes de terre' })).toBeInTheDocument()
    expect(importSection().getByText(/manioc/)).toBeInTheDocument()
    expect(importSection().getByText('Carotte')).toBeInTheDocument()
    expect(importSection().getByText(/90 g/)).toBeInTheDocument()
    expect(importSection().getByRole('button', { name: 'Annuler' })).toBeInTheDocument()
    // Rien n'est enregistré avant la confirmation.
    expect(await recipesIn(db)).toEqual([])

    // Le relais reçoit l'adresse, le jeton dans l'en-tête ; l'IA reçoit la page.
    const [calledUrl, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(new URL(String(calledUrl)).searchParams.get('url')).toBe(PAGE_URL)
    expect(new Headers(init.headers).get('X-Relay-Token')).toBe(TOKEN)
    expect(aiFactory).toHaveBeenCalledWith(expect.objectContaining({ apiKey: API_KEY, band: '9-12' }))
    expect(ai.calls).toHaveLength(1)

    await user.click(importSection().getByRole('button', { name: 'Enregistrer dans la bibliothèque' }))

    await waitFor(() => expect(importSection().getByRole('status')).toHaveTextContent('Recette enregistrée dans la bibliothèque.'))
    const saved = await recipesIn(db)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ title: 'Purée de carottes et pommes de terre', origin: 'importee', sourceUrl: PAGE_URL })
    expect(importSection().queryByRole('button', { name: 'Enregistrer dans la bibliothèque' })).not.toBeInTheDocument()
  })

  it('uses the final url of the page as the source of the recipe', async () => {
    const finalUrl = 'https://exemple.fr/redirige/puree'
    const { db, user } = await setup({ settings: READY, fetchImpl: fakeRelay({ finalUrl }) })
    await startImport(user)
    await user.click(await importSection().findByRole('button', { name: 'Enregistrer dans la bibliothèque' }))
    await waitFor(async () => expect((await recipesIn(db))[0]?.sourceUrl).toBe(finalUrl))
  })

  it('says when no adaptation is needed', async () => {
    const { user } = await setup({ settings: READY })
    await startImport(user)
    expect(await importSection().findByText('Aucune adaptation nécessaire.')).toBeInTheDocument()
  })

  it('cancelling the preview saves nothing', async () => {
    const { db, user } = await setup({ settings: READY })
    await startImport(user)
    await user.click(await importSection().findByRole('button', { name: 'Annuler' }))

    expect(importSection().queryByRole('button', { name: 'Enregistrer dans la bibliothèque' })).not.toBeInTheDocument()
    expect(importSection().queryByRole('heading', { name: 'Adaptations proposées' })).not.toBeInTheDocument()
    expect(await recipesIn(db)).toEqual([])
    expect(await db.images.all()).toEqual({})
  })

  it('no-recipe-data offers the paste-text fallback', async () => {
    const ai = fakeAi(draft())
    const { db, user } = await setup({ settings: READY, ai, fetchImpl: fakeRelay({ html: NO_RECIPE_HTML }) })
    await startImport(user)

    expect(await importSection().findByText("Aucune recette n'a été trouvée sur cette page.")).toBeInTheDocument()
    expect(ai.calls).toHaveLength(0)
    const textarea = importSection().getByLabelText('Collez ici le texte de la recette')

    await user.type(textarea, 'Purée : 300 g de carottes, 100 g de pommes de terre. Cuire à la vapeur, écraser.')
    await user.click(importSection().getByRole('button', { name: 'Importer le texte' }))

    expect(await importSection().findByRole('heading', { name: 'Adaptations proposées' })).toBeInTheDocument()
    expect(ai.calls).toHaveLength(1)
    expect(ai.calls[0].user).toContain('300 g de carottes')
    expect(await recipesIn(db)).toEqual([])

    await user.click(importSection().getByRole('button', { name: 'Enregistrer dans la bibliothèque' }))
    await waitFor(async () => expect(await recipesIn(db)).toHaveLength(1))
    const [recipe] = await recipesIn(db)
    expect(recipe.sourceUrl).toBeUndefined()
    expect(recipe.image).toEqual({ kind: 'icons' })
  })

  it('keeps the paste fallback when the pasted text is not a recipe either', async () => {
    const { db, user } = await setup({ settings: READY, ai: fakeAi({ isRecipe: false }) })
    await user.type(screen.getByLabelText('Adresse de la recette'), PAGE_URL)
    await user.click(importSection().getByRole('button', { name: 'Importer' }))
    // Le faux relais renvoie une page de recette : l'IA répond « pas une recette ».
    expect(await importSection().findByText("Aucune recette n'a été trouvée sur cette page.")).toBeInTheDocument()
    await user.type(importSection().getByLabelText('Collez ici le texte de la recette'), 'bonjour')
    await user.click(importSection().getByRole('button', { name: 'Importer le texte' }))
    await waitFor(() =>
      expect(importSection().getAllByText("Aucune recette n'a été trouvée sur cette page.").length).toBeGreaterThan(0),
    )
    expect(importSection().getByLabelText('Collez ici le texte de la recette')).toBeInTheDocument()
    expect(await recipesIn(db)).toEqual([])
  })

  it('unmapped-ingredient shows the ingredient name and does not save', async () => {
    const { db, user } = await setup({ settings: READY, ai: fakeAi(UNMAPPED_DRAFT) })
    await startImport(user)

    const alert = await importSection().findByRole('alert')
    expect(alert).toHaveTextContent('Ingrédients non reconnus : lait de coco, fruit du dragon')
    expect(importSection().queryByRole('button', { name: 'Enregistrer dans la bibliothèque' })).not.toBeInTheDocument()
    expect(await recipesIn(db)).toEqual([])
  })

  it('violations are listed and nothing is saved', async () => {
    const expected = await importRecipe(fakeAi(VIOLATION_DRAFT), { kind: 'html', html: SIMPLE_HTML, url: PAGE_URL }, CTX)
    if (expected.ok || expected.reason !== 'violations' || !expected.violations) throw new Error('violations attendues')
    const { db, user } = await setup({ settings: READY, ai: fakeAi(VIOLATION_DRAFT) })
    await startImport(user)

    const alert = await importSection().findByRole('alert')
    const items = within(alert).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual(expected.violations.map((v) => v.message))
    expect(items.length).toBeGreaterThan(1)
    expect(importSection().queryByRole('button', { name: 'Enregistrer dans la bibliothèque' })).not.toBeInTheDocument()
    expect(await recipesIn(db)).toEqual([])
  })

  it('a confirmed import saves the recipe and its photo', async () => {
    const { db, user, fetchImpl } = await setup({ settings: READY })
    await startImport(user)
    await user.click(await importSection().findByRole('button', { name: 'Enregistrer dans la bibliothèque' }))

    await waitFor(() => expect(importSection().getByRole('status')).toHaveTextContent('Recette enregistrée dans la bibliothèque.'))
    const [recipe] = await recipesIn(db)
    expect(recipe.image?.kind).toBe('photo')
    const imageId = recipe.image?.kind === 'photo' ? recipe.image.imageId : ''
    expect(imageId).toMatch(/^[0-9a-f-]{36}$/)
    const blob = await db.images.get(imageId)
    expect(blob?.type).toBe('image/png')
    expect(await blob?.text()).toBe('IMG')
    expect(importSection().queryByText("La photo n'a pas pu être récupérée.")).not.toBeInTheDocument()

    // L'image est demandée au relais (jamais directement) avec le jeton.
    const imageCall = fetchImpl.mock.calls.find(([u]) => new URL(String(u)).searchParams.get('mode') === 'image') as [string, RequestInit]
    expect(new URL(String(imageCall[0])).searchParams.get('url')).toBe(IMAGE_URL)
    expect(new Headers(imageCall[1].headers).get('X-Relay-Token')).toBe(TOKEN)
  })

  it('an image failure keeps the icons and shows a note next to the success message', async () => {
    const { db, user } = await setup({ settings: READY, fetchImpl: fakeRelay({ imageStatus: 502 }) })
    await startImport(user)
    await user.click(await importSection().findByRole('button', { name: 'Enregistrer dans la bibliothèque' }))

    await waitFor(() => expect(importSection().getByRole('status')).toHaveTextContent('Recette enregistrée dans la bibliothèque.'))
    expect(importSection().getByText("La photo n'a pas pu être récupérée.")).toBeInTheDocument()
    const [recipe] = await recipesIn(db)
    expect(recipe.image).toEqual({ kind: 'icons' })
    expect(await db.images.all()).toEqual({})
  })

  it('never uses the page image url in the DOM', async () => {
    const { user } = await setup({ settings: READY })
    await startImport(user)
    await importSection().findByRole('button', { name: 'Enregistrer dans la bibliothèque' })
    expect(document.body.textContent).not.toContain('puree.jpg')
    expectNoAttributeContaining(IMAGE_URL)
    expectNoAttributeContaining('puree.jpg')
    expect(document.querySelectorAll('img')).toHaveLength(0)

    await user.click(importSection().getByRole('button', { name: 'Enregistrer dans la bibliothèque' }))
    await waitFor(() => expect(importSection().getByRole('status')).toHaveTextContent('Recette enregistrée'))
    expectNoAttributeContaining(IMAGE_URL)
    expectNoAttributeContaining('puree.jpg')
    for (const a of document.querySelectorAll('a')) expect(a.getAttribute('href') ?? '').not.toContain('exemple.fr')
  })

  it('shows the French message of a relay error and saves nothing', async () => {
    const ai = fakeAi(draft())
    const { db, user } = await setup({ settings: READY, ai, fetchImpl: fakeRelay({ pageStatus: 403 }) })
    await startImport(user)

    expect(await importSection().findByRole('alert')).toHaveTextContent('Jeton du relais refusé.')
    expect(ai.calls).toHaveLength(0)
    expect(await recipesIn(db)).toEqual([])
    expectNoSecretInDom(TOKEN)
  })

  it('describes an AI error', async () => {
    const { db, user } = await setup({
      settings: READY,
      ai: fakeAi(new AiError('api', 'trop', { status: 429 })),
    })
    await startImport(user)
    expect(await importSection().findByRole('alert')).toHaveTextContent(
      "L'IA reçoit trop de requêtes. Réessayez dans quelques minutes.",
    )
    expect(await recipesIn(db)).toEqual([])
  })

  it('says "L\'import a échoué." for any other error', async () => {
    const { user } = await setup({ settings: READY, ai: fakeAi(new Error('boom sk-ant-leaky-0000000000')) })
    await startImport(user)
    const alert = await importSection().findByRole('alert')
    expect(alert).toHaveTextContent("L'import a échoué.")
    expect(alert).not.toHaveTextContent('boom')
  })

  it('asks for the relay address when none is saved, without any request', async () => {
    const { user, fetchImpl, ai } = await setup({ settings: { band: '9-12', apiKey: API_KEY } })
    await startImport(user)
    expect(await importSection().findByRole('alert')).toHaveTextContent("Ajoutez l'adresse du relais ci-dessus.")
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(ai.calls).toHaveLength(0)
  })

  it('asks for the api key when none is saved, without any request', async () => {
    const { user, fetchImpl } = await setup({ settings: { band: '9-12', relayUrl: RELAY } })
    await startImport(user)
    expect(await importSection().findByRole('alert')).toHaveTextContent(NO_KEY_MESSAGE)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('asks for an address when the field is empty', async () => {
    const { user, fetchImpl } = await setup({ settings: READY })
    await user.click(importSection().getByRole('button', { name: 'Importer' }))
    expect(await importSection().findByRole('alert')).toHaveTextContent("Saisissez l'adresse de la recette.")
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('shows progress and ignores a double click', async () => {
    const ai = fakeAi(draft())
    const { user, fetchImpl } = await setup({ settings: READY, ai, fetchImpl: fakeRelay({ delayMs: 60 }) })
    await user.type(screen.getByLabelText('Adresse de la recette'), PAGE_URL)

    await user.dblClick(importSection().getByRole('button', { name: 'Importer' }))

    expect(importSection().getByRole('status')).toHaveTextContent('Import en cours…')
    await importSection().findByRole('heading', { name: 'Adaptations proposées' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(ai.calls).toHaveLength(1)
    expect(importSection().getByRole('status')).not.toHaveTextContent('Import en cours…')
  })

  it('uses the key typed just before clicking Importer', async () => {
    const { user, aiFactory } = await setup({ settings: { band: '9-12', relayUrl: RELAY } })
    await user.type(field("Clé d'accès à l'IA"), API_KEY)
    await user.type(screen.getByLabelText('Adresse de la recette'), PAGE_URL)
    await user.click(importSection().getByRole('button', { name: 'Importer' }))
    await importSection().findByRole('heading', { name: 'Adaptations proposées' })
    expect(aiFactory).toHaveBeenCalledWith(expect.objectContaining({ apiKey: API_KEY }))
  })
})
