import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiClient } from '../../ai/client'
import { openDb, type Db } from '../../db/db'
import { makeRecipe, uniqueDbName } from '../../db/fixtures'
import { buildShoppingList, shoppingToText } from '../../domain/shopping'
import type { Aisle, Day, Food, Slot, Week } from '../../domain/types'
import { AppStateProvider, ServicesProvider, type Services } from '../services'
import { ShoppingScreen } from './ShoppingScreen'

const MONDAY = '2026-12-14'

const food = (id: string, name: string, aisle: Aisle, extra: Partial<Food> = {}): Food => ({
  id,
  name,
  category: 'legume',
  seasonMonths: 'all',
  minAgeMonths: 6,
  allergens: [],
  flavorFamily: 'x',
  aisle,
  icon: 'Carrot',
  ...extra,
})

// Same data as shopping.test.ts: in December the green bean is out of season but sold frozen.
const FOODS: Food[] = [
  food('carotte', 'Carotte', 'fruits-legumes', { pieceGrams: 80 }),
  food('poire', 'Poire', 'fruits-legumes', { category: 'fruit', pieceGrams: 180 }),
  food('poulet', 'Poulet', 'viandes-poissons', { category: 'viande' }),
  food('yaourt', 'Yaourt nature', 'cremerie', { category: 'laitier' }),
  food('riz', 'Riz', 'epicerie', { category: 'feculent' }),
  food('haricot-vert', 'Haricot vert', 'fruits-legumes', { seasonMonths: [6, 7, 8, 9], frozenAvailable: true }),
]

const DAYS: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']

/** 12 meals; every main = carotte 40 + poulet 30 + yaourt 10 + riz 20 + haricot vert 50, every fruit = poire 60. */
function shoppingWeek(checked: string[] = []): Week {
  const slots: Slot[] = ['midi', 'soir']
  const meals = DAYS.flatMap((day) =>
    slots.map((slot) => ({
      day,
      slot,
      main: makeRecipe(`main-${day}-${slot}`, slot, {
        ingredients: [
          { foodId: 'carotte', gramsPerPortion: 40 },
          { foodId: 'poulet', gramsPerPortion: 30 },
          { foodId: 'yaourt', gramsPerPortion: 10 },
          { foodId: 'riz', gramsPerPortion: 20 },
          { foodId: 'haricot-vert', gramsPerPortion: 50 },
        ],
      }),
      fruit: makeRecipe(`fruit-${day}-${slot}`, 'fruit', { ingredients: [{ foodId: 'poire', gramsPerPortion: 60 }] }),
      storage: 'frigo' as const,
    })),
  )
  return { mondayISO: MONDAY, band: '9-12', meals, checked }
}

const noAi: AiClient = { callTool: vi.fn() as unknown as AiClient['callTool'] }

async function setup(opts: { week?: Week | null; onGoToWeek?: () => void; wrapDb?: (db: Db) => Db } = {}) {
  const db = await openDb(uniqueDbName())
  const week = opts.week === undefined ? shoppingWeek() : opts.week
  if (week) await db.weeks.put(week)
  const services: Services = {
    db: opts.wrapDb ? opts.wrapDb(db) : db,
    now: () => new Date(2026, 11, 13, 10),
    foods: FOODS,
    aiFactory: () => noAi,
    fetchImpl: vi.fn() as unknown as typeof fetch,
  }
  const user = userEvent.setup()
  render(
    <ServicesProvider services={services}>
      <AppStateProvider>
        <ShoppingScreen onGoToWeek={opts.onGoToWeek} />
      </AppStateProvider>
    </ServicesProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Chargement…')).not.toBeInTheDocument())
  return { db, user }
}

const savedChecked = async (db: Awaited<ReturnType<typeof setup>>['db']) => (await db.weeks.get(MONDAY))?.checked

const expectedGroups = () => buildShoppingList(shoppingWeek(), FOODS)

function mockClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ShoppingScreen', () => {
  it('groups items by aisle in the right order with French labels', async () => {
    await setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Liste de courses' })).toBeInTheDocument()
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings).toEqual(['Fruits et légumes', 'Viandes et poissons', 'Crémerie', 'Épicerie', 'Surgelés'])

    const fruits = screen.getByRole('heading', { name: 'Fruits et légumes' }).closest('section')!
    expect(within(fruits).getAllByRole('checkbox').map((c) => c.getAttribute('aria-labelledby'))).toHaveLength(2)
    expect(within(fruits).getByRole('checkbox', { name: 'Carotte' })).toBeInTheDocument()
    expect(within(fruits).getByRole('checkbox', { name: 'Poire' })).toBeInTheDocument()
    const surgeles = screen.getByRole('heading', { name: 'Surgelés' }).closest('section')!
    expect(within(surgeles).getByRole('checkbox', { name: 'Haricot vert' })).toBeInTheDocument()
  })

  it('shows the meal count and the number of ingredients in the subtitle', async () => {
    await setup()
    expect(screen.getByText('12 repas, 6 ingrédients')).toBeInTheDocument()
  })

  it('shows quantities, with pieces when the food has a piece weight', async () => {
    await setup()
    const row = (name: string) => screen.getByRole('checkbox', { name }).closest('label')!
    expect(within(row('Poire')).getByText('4 (≈ 720 g)')).toBeInTheDocument()
    expect(within(row('Carotte')).getByText('6 (≈ 480 g)')).toBeInTheDocument()
    expect(within(row('Poulet')).getByText('360 g')).toBeInTheDocument()
  })

  it('frozen items show a surgelé label', async () => {
    await setup()
    const frozen = screen.getByRole('checkbox', { name: 'Haricot vert' }).closest('label')!
    expect(within(frozen).getByText('surgelé')).toBeInTheDocument()
    expect(within(frozen).getByText('600 g')).toBeInTheDocument()
    const fresh = screen.getByRole('checkbox', { name: 'Poulet' }).closest('label')!
    expect(within(fresh).queryByText('surgelé')).not.toBeInTheDocument()
  })

  it('describes a frozen item with its quantity and « surgelé », and a fresh one with its quantity only', async () => {
    await setup()
    expect(screen.getByRole('checkbox', { name: 'Haricot vert' })).toHaveAccessibleDescription('600 g surgelé')
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).toHaveAccessibleDescription('360 g')
  })

  it('keeps a checked quantity readable (no opacity) but quieter than an unchecked one', async () => {
    await setup({ week: shoppingWeek(['poulet']) })
    const qty = (name: string) => within(screen.getByRole('checkbox', { name }).closest('label')!).getByText(/ g$/)
    expect(qty('Poulet').className).not.toMatch(/opacity/)
    expect(qty('Poulet').className).toMatch(/text-texte-secondaire/)
    expect(qty('Riz').className).toMatch(/text-encre/)
  })

  it('progress shows N sur M', async () => {
    await setup({ week: shoppingWeek(['poulet', 'riz']) })
    expect(screen.getByText('2 sur 6')).toBeInTheDocument()
    const bar = screen.getByRole('progressbar', { name: 'Avancement des courses' })
    expect(bar).toHaveAttribute('aria-valuenow', '2')
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '6')
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Carotte' })).not.toBeChecked()
  })

  it('shows struck-through names for checked items', async () => {
    await setup({ week: shoppingWeek(['poulet']) })
    expect(screen.getByText('Poulet').className).toMatch(/line-through/)
    expect(screen.getByText('Carotte').className).not.toMatch(/line-through/)
  })

  it('checking an item persists it in week.checked, and unchecking removes it', async () => {
    const { db, user } = await setup()
    await user.click(screen.getByText('Poulet'))

    await waitFor(async () => expect(await savedChecked(db)).toEqual(['poulet']))
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).toBeChecked()
    expect(screen.getByText('1 sur 6')).toBeInTheDocument()

    await user.click(screen.getByText('Poulet'))

    await waitFor(async () => expect(await savedChecked(db)).toEqual([]))
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).not.toBeChecked()
    expect(screen.getByText('0 sur 6')).toBeInTheDocument()
  })

  it('keeps every quick toggle when several items are checked one after the other', async () => {
    const { db, user } = await setup()
    await user.click(screen.getByText('Poulet'))
    await user.click(screen.getByText('Riz'))
    await user.click(screen.getByText('Carotte'))
    await waitFor(async () => expect(await savedChecked(db)).toEqual(['poulet', 'riz', 'carotte']))
  })

  it('ignores stale checked ids in the progress and does not re-save them on load', async () => {
    const { db } = await setup({ week: shoppingWeek(['poulet', 'ancien-id']) })
    expect(screen.getByText('1 sur 6')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1')
    expect(await savedChecked(db)).toEqual(['poulet', 'ancien-id'])
  })

  it('drops stale ids when a toggle is saved', async () => {
    const { db, user } = await setup({ week: shoppingWeek(['poulet', 'ancien-id']) })
    await user.click(screen.getByText('Riz'))
    await waitFor(async () => expect(await savedChecked(db)).toEqual(['poulet', 'riz']))
  })

  it('keeps both taps when the first save is still pending (two quick taps on different items)', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { db, user } = await setup({
      wrapDb: (real) => ({
        ...real,
        weeks: {
          ...real.weeks,
          // The write is issued at once (so writes stay in order); only its completion is slow.
          put: async (w) => {
            await real.weeks.put(w)
            await gate
          },
        },
      }),
    })

    await user.click(screen.getByText('Poulet'))
    await user.click(screen.getByText('Riz'))
    // Nothing is shown before the first save resolves, yet the second tap started from the first one.
    expect(await savedChecked(db)).toEqual(['poulet', 'riz'])
    release()

    await waitFor(() => expect(screen.getByText('2 sur 6')).toBeInTheDocument())
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Riz' })).toBeChecked()
    expect(await savedChecked(db)).toEqual(['poulet', 'riz'])
  })

  it('shows an alert and leaves the display unchanged when the save is rejected', async () => {
    const { db, user } = await setup({
      wrapDb: (real) => ({ ...real, weeks: { ...real.weeks, put: () => Promise.reject(new Error('quota')) } }),
    })

    await user.click(screen.getByText('Poulet'))

    expect(await screen.findByRole('alert')).toHaveTextContent("Impossible d'enregistrer cette case.")
    expect(screen.getByRole('checkbox', { name: 'Poulet' })).not.toBeChecked()
    expect(screen.getByText('0 sur 6')).toBeInTheDocument()
    expect(await savedChecked(db)).toEqual([])
  })

  it('toggles a row with the keyboard (Tab then Space)', async () => {
    const { db, user } = await setup()
    await user.tab()
    expect(screen.getByRole('checkbox', { name: 'Carotte' })).toHaveFocus()
    await user.keyboard(' ')
    await waitFor(async () => expect(await savedChecked(db)).toEqual(['carotte']))
  })

  it('makes the whole row one label at least 44 px tall', async () => {
    await setup()
    for (const checkbox of screen.getAllByRole('checkbox')) {
      const label = checkbox.closest('label')!
      expect(label).not.toBeNull()
      expect(label.className).toMatch(/(^|\s)(min-h-11|min-h-12|h-11|h-12)(\s|$)/)
      expect(checkbox.className).not.toMatch(/after:/)
    }
    const copy = screen.getByRole('button', { name: 'Copier la liste' })
    expect(copy.className).toMatch(/(^|\s)(h-11|h-12|min-h-11|min-h-12)(\s|$)/)
  })

  it('copy button writes shoppingToText to the clipboard', async () => {
    const { user } = await setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    mockClipboard({ writeText })

    await user.click(screen.getByRole('button', { name: 'Copier la liste' }))

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(shoppingToText(expectedGroups()))
    expect(await screen.findByRole('status')).toHaveTextContent('Liste copiée')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('shows a selectable text fallback when the clipboard is unavailable', async () => {
    const { user } = await setup()
    mockClipboard(undefined)

    await user.click(screen.getByRole('button', { name: 'Copier la liste' }))

    const text = shoppingToText(expectedGroups())
    const box = await screen.findByRole<HTMLTextAreaElement>('textbox')
    expect(box).toHaveValue(text)
    expect(box).toHaveAttribute('readonly')
    expect(box).toHaveFocus()
    expect(box.selectionStart).toBe(0)
    expect(box.selectionEnd).toBe(text.length)
    expect(
      screen.getByText('Copie automatique impossible : sélectionnez le texte pour le copier.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Liste copiée')).not.toBeInTheDocument()
  })

  it('shows the same fallback when the clipboard rejects', async () => {
    const { user } = await setup()
    mockClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })

    await user.click(screen.getByRole('button', { name: 'Copier la liste' }))

    expect(await screen.findByRole('textbox')).toHaveValue(shoppingToText(expectedGroups()))
    expect(screen.queryByText('Liste copiée')).not.toBeInTheDocument()
  })

  describe('copy confirmation', () => {
    // userEvent and Testing Library wait on setTimeout: with fake timers, drive the page with fireEvent.
    async function copyWithFakeTimers() {
      await setup()
      mockClipboard({ writeText: vi.fn().mockResolvedValue(undefined) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      fireEvent.click(screen.getByRole('button', { name: 'Copier la liste' }))
      await act(async () => {})
    }

    it('keeps the status region rendered but visually hidden while nothing was copied', async () => {
      await setup()
      const region = screen.getByRole('status')
      expect(region).toBeEmptyDOMElement()
      expect(region.className).toMatch(/\bsr-only\b/)
      expect(region.className).not.toMatch(/hidden/)
    })

    it('announces « Liste copiée » in the same region, shown on screen', async () => {
      const { user } = await setup()
      const region = screen.getByRole('status')
      mockClipboard({ writeText: vi.fn().mockResolvedValue(undefined) })
      await user.click(screen.getByRole('button', { name: 'Copier la liste' }))
      expect(await screen.findByText('Liste copiée')).toBe(region)
      expect(region.className).not.toMatch(/sr-only/)
    })

    it('clears after 4 seconds', async () => {
      await copyWithFakeTimers()
      expect(screen.getByRole('status')).toHaveTextContent('Liste copiée')
      act(() => {
        vi.advanceTimersByTime(3999)
      })
      expect(screen.getByRole('status')).toHaveTextContent('Liste copiée')
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    })

    it('clears on the next toggle', async () => {
      await copyWithFakeTimers()
      expect(screen.getByRole('status')).toHaveTextContent('Liste copiée')
      fireEvent.click(screen.getByRole('checkbox', { name: 'Poulet' }))
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    })

    it('cleans its timer up on unmount', async () => {
      await copyWithFakeTimers()
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      cleanup()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('says there is nothing to buy when the week has no ingredient', async () => {
    const week = shoppingWeek()
    week.meals = week.meals.map((m) => ({
      ...m,
      main: { ...m.main, ingredients: [] },
      fruit: { ...m.fruit, ingredients: [] },
    }))
    await setup({ week })
    expect(screen.getByText('Aucun ingrédient à acheter cette semaine.')).toBeInTheDocument()
    expect(screen.getByText('12 repas, 0 ingrédient')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copier la liste' })).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('uses the singular for a single ingredient', async () => {
    const week = shoppingWeek()
    week.meals = week.meals.map((m) => ({
      ...m,
      main: { ...m.main, ingredients: [{ foodId: 'riz', gramsPerPortion: 20 }] },
      fruit: { ...m.fruit, ingredients: [] },
    }))
    await setup({ week })
    expect(screen.getByText('12 repas, 1 ingrédient')).toBeInTheDocument()
    expect(screen.queryByText('12 repas, 1 ingrédients')).not.toBeInTheDocument()
  })

  it('shows an empty state inviting to generate a week when none exists', async () => {
    const onGoToWeek = vi.fn()
    const { user } = await setup({ week: null, onGoToWeek })
    expect(screen.getByRole('heading', { level: 1, name: 'Liste de courses' })).toBeInTheDocument()
    expect(screen.getByText("Composez d'abord votre semaine")).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copier la liste' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Aller à la semaine' }))

    expect(onGoToWeek).toHaveBeenCalledTimes(1)
  })
})
