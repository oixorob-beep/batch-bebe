import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiClient } from '../../ai/client'
import { FOODS } from '../../data/foods'
import { openDb } from '../../db/db'
import { makeRecipe, uniqueDbName } from '../../db/fixtures'
import { buildBatchSequence } from '../../domain/batch'
import { assignStorage, defrostPlan } from '../../domain/storage'
import type { Day, RecipeStep, Slot, Week } from '../../domain/types'
import { AppStateProvider, ServicesProvider, useAppState, type Services } from '../services'
import { BatchScreen, formatDuration } from './BatchScreen'

const MONDAY = '2026-12-14'
const STORAGE_KEY = `batch-bebe:batch-step:${MONDAY}`
const SIG = 'preparer|vapeur|mixer'
const DAYS: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']

/**
 * 12 meals; every main = preparer (10 min, carotte) + vapeur (15 min, carotte) + mixer (5 min) [+ congeler
 * (10 min) with `freezer`]; fruits have no steps. Without freezer meals: 3 steps, 30 min.
 */
function sessionWeek(opts: { freezer?: boolean } = {}): Week {
  const slots: Slot[] = ['midi', 'soir']
  const steps: RecipeStep[] = [
    { op: 'preparer', foodIds: ['carotte'], minutes: 10, note: 'Laver et éplucher les carottes.' },
    { op: 'vapeur', foodIds: ['carotte'], minutes: 15, note: "Cuire jusqu'à ce qu'elles soient tendres." },
    { op: 'mixer', foodIds: [], minutes: 5, note: 'Mixer finement.' },
    ...(opts.freezer
      ? [{ op: 'congeler' as const, foodIds: [], minutes: 10, note: 'Mettre en portions au congélateur.' }]
      : []),
  ]
  const meals = DAYS.flatMap((day) =>
    slots.map((slot) => ({
      day,
      slot,
      main: makeRecipe(`main-${day}-${slot}`, slot, { steps }),
      fruit: makeRecipe(`fruit-${day}-${slot}`, 'fruit', { steps: [] }),
      storage: opts.freezer ? assignStorage(day, slot) : ('frigo' as const),
    })),
  )
  return { mondayISO: MONDAY, band: '9-12', meals, checked: [] }
}

const noAi: AiClient = { callTool: vi.fn() as unknown as AiClient['callTool'] }

function ReloadButton() {
  const { reload } = useAppState()
  return (
    <button type="button" onClick={() => void reload()}>
      Recharger la semaine
    </button>
  )
}

async function setup(opts: { week?: Week | null; onGoToWeek?: () => void } = {}) {
  const db = await openDb(uniqueDbName())
  const week = opts.week === undefined ? sessionWeek() : opts.week
  if (week) await db.weeks.put(week)
  const clock = { date: new Date(2026, 11, 13, 10) }
  const services: Services = {
    db,
    now: () => clock.date,
    foods: FOODS,
    aiFactory: () => noAi,
    fetchImpl: vi.fn() as unknown as typeof fetch,
  }
  const user = userEvent.setup()
  const ui = (
    <ServicesProvider services={services}>
      <AppStateProvider>
        <BatchScreen onGoToWeek={opts.onGoToWeek} />
        <ReloadButton />
      </AppStateProvider>
    </ServicesProvider>
  )
  const view = render(ui)
  await waitFor(() => expect(screen.queryByText('Chargement…')).not.toBeInTheDocument())
  return { db, user, view, ui, clock }
}

const expected = (week: Week = sessionWeek()) => buildBatchSequence(week)
const next = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Étape suivante' }))

interface FakeSentinel {
  released: boolean
  release: ReturnType<typeof vi.fn>
}

function mockWakeLock(request?: () => Promise<FakeSentinel>) {
  const sentinels: FakeSentinel[] = []
  const requestFn = vi.fn(
    request ??
      (async () => {
        const s: FakeSentinel = { released: false, release: vi.fn() }
        s.release.mockImplementation(async () => {
          s.released = true
        })
        sentinels.push(s)
        return s
      }),
  )
  Object.defineProperty(navigator, 'wakeLock', { value: { request: requestFn }, configurable: true })
  return { request: requestFn, sentinels }
}

function removeWakeLock() {
  Object.defineProperty(navigator, 'wakeLock', { value: undefined, configurable: true })
}

beforeEach(() => {
  localStorage.clear()
  removeWakeLock()
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  // Retire les propriétés posées sur les objets globaux : les prototypes reprennent la main.
  delete (document as { visibilityState?: unknown }).visibilityState
  delete (navigator as { wakeLock?: unknown }).wakeLock
})

describe('formatDuration', () => {
  it.each([
    [45, '45 min'],
    [60, '1 h'],
    [70, '1 h 10'],
    [65, '1 h 05'],
    [0, '0 min'],
    [120, '2 h'],
    [14.2, '15 min'],
    [59.5, '1 h'],
    [-5, '0 min'],
  ])('%s minutes -> %s', (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text)
  })
})

describe('BatchScreen', () => {
  it('shows "Étape 1 sur N" and the step title', async () => {
    await setup()
    const { steps } = expected()
    expect(steps).toHaveLength(3)
    expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: steps[0].title })).toBeInTheDocument()
    expect(screen.getByText('30 min en tout')).toBeInTheDocument()
  })

  it('next and previous move between steps', async () => {
    const { user } = await setup()
    const { steps } = expected()

    await next(user)
    expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: steps[1].title })).toBeInTheDocument()

    await next(user)
    expect(screen.getByRole('heading', { level: 1, name: 'Étape 3 sur 3' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Retour' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: steps[1].title })).toBeInTheDocument()
  })

  it('"Retour" is disabled on the first step and does nothing', async () => {
    const { user } = await setup()
    const back = screen.getByRole('button', { name: 'Retour' })
    expect(back).toBeDisabled()
    await user.click(back)
    expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
  })

  it('shows minutes, items and the meals served', async () => {
    const { user } = await setup()
    const { steps } = expected()
    expect(screen.getByText('10 min')).toBeInTheDocument()
    // the shared note, then once more in each of the 12 dishes (« Par plat »)
    expect(screen.getAllByText('Laver et éplucher les carottes.')).toHaveLength(1 + 12)

    const items = screen.getByRole('list', { name: 'Total à préparer' })
    expect(within(items).getByText('Carotte')).toBeInTheDocument()
    expect(within(items).getByText('600 g')).toBeInTheDocument()
    expect(steps[0].items).toEqual([{ foodId: 'carotte', grams: 600 }])

    const served = screen.getByRole('list', { name: 'Servira pour' })
    expect(within(served).getAllByRole('listitem')).toHaveLength(12)
    expect(within(served).getByText('Lun. midi')).toBeInTheDocument()
    expect(within(served).getByText('Mar. soir')).toBeInTheDocument()
    expect(within(served).getByText('Sam. soir')).toBeInTheDocument()
    expect(screen.getByText('Servira pour :')).toBeInTheDocument()

    await next(user)
    expect(screen.getByText('15 min')).toBeInTheDocument()
    expect(screen.getAllByText("Cuire jusqu'à ce qu'elles soient tendres.").length).toBeGreaterThan(0)

    await next(user)
    expect(screen.getAllByText('Mixer finement.').length).toBeGreaterThan(0)
    expect(screen.queryByText('Total à préparer')).not.toBeInTheDocument()
  })

  it('falls back to the food id when the food is unknown', async () => {
    const week = sessionWeek()
    week.meals = week.meals.map((m) => ({
      ...m,
      main: {
        ...m.main,
        ingredients: [{ foodId: 'inconnu', gramsPerPortion: 10 }],
        steps: [{ op: 'preparer', foodIds: ['inconnu'], minutes: 5, note: '' }],
      },
    }))
    await setup({ week })
    const total = within(screen.getByRole('list', { name: 'Total à préparer' }))
    expect(total.getByText('inconnu')).toBeInTheDocument()
    expect(total.getByText('120 g')).toBeInTheDocument()
  })

  it('the segmented progress bar has N segments', async () => {
    const { user } = await setup()
    const bar = screen.getByRole('progressbar', { name: 'Progression de la session' })
    const segments = () => Array.from(bar.querySelectorAll('[data-segment]'))
    expect(segments()).toHaveLength(3)
    expect(bar).toHaveAttribute('aria-valuemin', '1')
    expect(bar).toHaveAttribute('aria-valuemax', '3')
    expect(bar).toHaveAttribute('aria-valuenow', '1')
    expect(segments().map((s) => s.getAttribute('data-filled'))).toEqual(['true', 'false', 'false'])

    await next(user)
    expect(bar).toHaveAttribute('aria-valuenow', '2')
    expect(segments().map((s) => s.getAttribute('data-filled'))).toEqual(['true', 'true', 'false'])
  })

  describe('wake lock', () => {
    it('requests a screen wake lock on mount and releases it on unmount', async () => {
      const lock = mockWakeLock()
      const { view } = await setup()
      await waitFor(() => expect(lock.request).toHaveBeenCalledWith('screen'))
      await waitFor(() => expect(lock.sentinels).toHaveLength(1))
      expect(screen.queryByText("L'écran peut s'éteindre pendant la cuisine.")).not.toBeInTheDocument()

      view.unmount()
      expect(lock.sentinels[0].release).toHaveBeenCalled()
    })

    it('requests it again when the page becomes visible and the lock was released', async () => {
      const lock = mockWakeLock()
      await setup()
      await waitFor(() => expect(lock.sentinels).toHaveLength(1))

      // Still held: becoming visible does not request a second lock.
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(lock.request).toHaveBeenCalledTimes(1)

      // The browser released it while hidden.
      lock.sentinels[0].released = true
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await waitFor(() => expect(lock.request).toHaveBeenCalledTimes(2))
    })

    it('does not request a second lock when the page becomes visible while the first request is pending', async () => {
      let resolve!: (s: FakeSentinel) => void
      const sentinel: FakeSentinel = { released: false, release: vi.fn(async () => undefined) }
      const lock = mockWakeLock(() => new Promise<FakeSentinel>((r) => (resolve = r)))
      const { view } = await setup()
      await waitFor(() => expect(lock.request).toHaveBeenCalledTimes(1))

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(lock.request).toHaveBeenCalledTimes(1)

      await act(async () => {
        resolve(sentinel)
      })
      // The late lock is kept, then released on unmount.
      expect(sentinel.release).not.toHaveBeenCalled()
      view.unmount()
      expect(sentinel.release).toHaveBeenCalled()
    })

    it('does not request it while the page is hidden', async () => {
      const lock = mockWakeLock()
      await setup()
      await waitFor(() => expect(lock.sentinels).toHaveLength(1))
      lock.sentinels[0].released = true
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(lock.request).toHaveBeenCalledTimes(1)
    })

    it('still works when navigator.wakeLock is missing', async () => {
      const { user } = await setup()
      expect(screen.getByText("L'écran peut s'éteindre pendant la cuisine.")).toBeInTheDocument()
      await next(user)
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    })

    it('stays silent when the request is rejected', async () => {
      const lock = mockWakeLock(() => Promise.reject(new DOMException('denied', 'NotAllowedError')))
      const { user } = await setup()
      await waitFor(() => expect(lock.request).toHaveBeenCalled())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText("L'écran peut s'éteindre pendant la cuisine.")).not.toBeInTheDocument()
      await next(user)
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    })

    it('releases a lock obtained after the screen was unmounted', async () => {
      let resolve!: (s: FakeSentinel) => void
      const sentinel: FakeSentinel = { released: false, release: vi.fn(async () => undefined) }
      mockWakeLock(() => new Promise<FakeSentinel>((r) => (resolve = r)))
      const { view } = await setup()
      view.unmount()
      await act(async () => {
        resolve(sentinel)
      })
      expect(sentinel.release).toHaveBeenCalled()
    })
  })

  describe('persistence', () => {
    it('saves the step in localStorage and restores it after a remount', async () => {
      const { user, view, ui } = await setup()
      await next(user)
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ index: 1, length: 3, sig: SIG })

      view.unmount()
      render(ui)
      expect(await screen.findByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    })

    it('writes on every step change, backwards too', async () => {
      const { user } = await setup()
      await next(user)
      await next(user)
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ index: 2, length: 3, sig: SIG })
      await user.click(screen.getByRole('button', { name: 'Retour' }))
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ index: 1, length: 3, sig: SIG })
    })

    it('discards the stored step when the sequence length changed', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ index: 2, length: 5 }))
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    })

    it('discards the stored step when the steps differ but the length is the same', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ index: 2, length: 3, sig: 'preparer|four|mixer' }))
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    })

    it('discards an old entry written without a signature', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ index: 2, length: 3 }))
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    })

    it('removes the stored positions of other weeks when writing, and leaves unrelated keys alone', async () => {
      localStorage.setItem('batch-bebe:batch-step:2026-12-07', JSON.stringify({ index: 1, length: 3, sig: SIG }))
      localStorage.setItem('batch-bebe:batch-step:2026-11-30', JSON.stringify({ index: 0, length: 3, sig: SIG }))
      localStorage.setItem('batch-bebe:settings-cache', 'garde')
      const { user } = await setup()
      await next(user)
      expect(localStorage.getItem('batch-bebe:batch-step:2026-12-07')).toBeNull()
      expect(localStorage.getItem('batch-bebe:batch-step:2026-11-30')).toBeNull()
      expect(localStorage.getItem('batch-bebe:settings-cache')).toBe('garde')
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ index: 1, length: 3, sig: SIG })
    })

    it('re-reads the position when the week changes while the screen is mounted', async () => {
      const { db, user, clock } = await setup()
      await next(user)
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()

      const nextMonday = '2026-12-21'
      await db.weeks.put({ ...sessionWeek(), mondayISO: nextMonday })
      localStorage.setItem(`batch-bebe:batch-step:${nextMonday}`, JSON.stringify({ index: 2, length: 3, sig: SIG }))
      clock.date = new Date(2026, 11, 20, 10)
      await user.click(screen.getByRole('button', { name: 'Recharger la semaine' }))

      expect(await screen.findByRole('heading', { level: 1, name: 'Étape 3 sur 3' })).toBeInTheDocument()
    })

    it('clamps a stored index that is out of range', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ index: 99, length: 3, sig: SIG }))
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 3 sur 3' })).toBeInTheDocument()
    })

    it.each([
      ['not json', 'oups'],
      ['a bare number', '2'],
      ['a non-numeric index', JSON.stringify({ index: 'deux', length: 3, sig: SIG })],
      ['null', 'null'],
      ['an array', '[1,3]'],
      ['a missing length', JSON.stringify({ index: 2, sig: SIG })],
    ])('ignores a garbage stored value (%s)', async (_label, raw) => {
      localStorage.setItem(STORAGE_KEY, raw)
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    })

    it('keeps one position per week', async () => {
      localStorage.setItem('batch-bebe:batch-step:2026-12-07', JSON.stringify({ index: 2, length: 3, sig: SIG }))
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
    })

    it('tolerates a storage that throws', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota')
      })
      const { user } = await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
      await next(user)
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toBeInTheDocument()
    })
  })

  describe('done view', () => {
    async function goToLastStep(user: ReturnType<typeof userEvent.setup>, count: number) {
      for (let i = 1; i < count; i += 1) await next(user)
    }

    it('last step offers the defrost reminders', async () => {
      const week = sessionWeek({ freezer: true })
      const onGoToWeek = vi.fn()
      const { user } = await setup({ week, onGoToWeek })
      const count = expected(week).steps.length
      expect(count).toBe(4)
      await goToLastStep(user, count)

      expect(screen.queryByRole('button', { name: 'Étape suivante' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Terminer la session' }))

      expect(screen.getByRole('heading', { level: 1, name: 'Session terminée' })).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Pensez à sortir du congélateur' })).toBeInTheDocument()
      const plan = defrostPlan(week.meals)
      expect(plan.length).toBeGreaterThan(1)
      for (const group of plan) {
        const heading = screen.getByRole('heading', { name: `À sortir ${group.day}` })
        const list = heading.nextElementSibling as HTMLElement
        for (const line of group.items) expect(within(list).getByText(line)).toBeInTheDocument()
        expect(within(list).getAllByRole('listitem')).toHaveLength(group.items.length)
      }
      expect(screen.queryByText('Rien à décongeler cette semaine.')).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Retour à la semaine' }))
      expect(onGoToWeek).toHaveBeenCalledTimes(1)
    })

    it('says there is nothing to defrost when no meal is frozen', async () => {
      const { user } = await setup()
      await goToLastStep(user, 3)
      await user.click(screen.getByRole('button', { name: 'Terminer la session' }))
      expect(screen.getByRole('heading', { level: 1, name: 'Session terminée' })).toBeInTheDocument()
      expect(screen.getByText('Rien à décongeler cette semaine.')).toBeInTheDocument()
    })

    it('"Revoir les étapes" goes back to step 1', async () => {
      const { user } = await setup()
      await goToLastStep(user, 3)
      await user.click(screen.getByRole('button', { name: 'Terminer la session' }))
      await user.click(screen.getByRole('button', { name: 'Revoir les étapes' }))
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).toBeInTheDocument()
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ index: 0, length: 3, sig: SIG })
    })

    it('the primary button reads "Étape suivante" before the last step', async () => {
      await setup()
      expect(screen.getByRole('button', { name: 'Étape suivante' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Terminer la session' })).not.toBeInTheDocument()
    })
  })

  describe('empty state', () => {
    it('shows an empty state when there is no week', async () => {
      const onGoToWeek = vi.fn()
      const { user } = await setup({ week: null, onGoToWeek })
      expect(screen.getByRole('heading', { name: "Composez d'abord votre semaine" })).toBeInTheDocument()
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Aller à la semaine' }))
      expect(onGoToWeek).toHaveBeenCalledTimes(1)
    })

    it('shows the same empty state when the sequence has no steps', async () => {
      const week = sessionWeek()
      week.meals = week.meals.map((m) => ({ ...m, main: { ...m.main, steps: [] } }))
      await setup({ week })
      expect(screen.getByRole('heading', { name: "Composez d'abord votre semaine" })).toBeInTheDocument()
    })

    it('does not request a wake lock in the empty state', async () => {
      const lock = mockWakeLock()
      await setup({ week: null })
      expect(lock.request).not.toHaveBeenCalled()
    })
  })

  describe('accessibility', () => {
    it('moves focus to the step heading and announces the step when it changes', async () => {
      const { user } = await setup()
      const { steps } = expected()
      const live = screen.getByRole('status')
      expect(live).toHaveTextContent('')

      await next(user)

      expect(screen.getByRole('heading', { level: 1, name: 'Étape 2 sur 3' })).toHaveFocus()
      expect(live).toHaveAttribute('aria-live', 'polite')
      expect(live).toHaveTextContent(`Étape 2 sur 3 : ${steps[1].title}`)
    })

    it('moves focus to the heading of the done view', async () => {
      const { user } = await setup()
      await next(user)
      await next(user)
      await user.click(screen.getByRole('button', { name: 'Terminer la session' }))
      expect(screen.getByRole('heading', { level: 1, name: 'Session terminée' })).toHaveFocus()
    })

    it('does not steal focus on mount', async () => {
      await setup()
      expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 3' })).not.toHaveFocus()
    })

    it('names the picture and the meal chips', async () => {
      await setup()
      expect(screen.getByRole('img', { name: 'Préparer' })).toBeInTheDocument()
      const served = screen.getByRole('list', { name: 'Servira pour' })
      expect(within(served).getByLabelText('Lundi midi')).toBeInTheDocument()
    })

    it('pins the action bar above the tab bar so it stays visible with a long list', async () => {
      await setup()
      const bar = screen.getByRole('button', { name: 'Étape suivante' }).parentElement as HTMLElement
      expect(bar).toBe(screen.getByRole('button', { name: 'Retour' }).parentElement)
      expect(bar.className).toContain('sticky')
      expect(bar.className).toContain('bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))]')
      expect(bar.className).toContain('bg-fond')
      expect(bar.className).toContain('border-t')
    })

    it('uses 16 px text for the meal chips and the wake-lock hint', async () => {
      await setup()
      const served = screen.getByRole('list', { name: 'Servira pour' })
      for (const chip of within(served).getAllByRole('listitem')) {
        expect(chip.className).toContain('text-base')
        expect(chip.className).not.toContain('text-sm')
      }
      const hint = screen.getByText("L'écran peut s'éteindre pendant la cuisine.")
      expect(hint.className).toContain('text-base')
    })

    it('uses controls of at least 44 px', async () => {
      await setup()
      for (const name of ['Retour', 'Étape suivante']) {
        expect(screen.getByRole('button', { name }).className).toMatch(/\bh-1[1-9]\b|\bh-12\b|\bmin-h-1[1-9]\b/)
      }
    })
  })
})

/** Two dishes shared by several meals: A on the first 4 meals, B on the others; the fruit has no steps. */
function sharedWeek(): Week {
  const slots: Slot[] = ['midi', 'soir']
  const a = makeRecipe('plat-a', 'midi', {
    title: 'Soupe A',
    steps: [
      { op: 'vapeur', foodIds: ['carotte'], minutes: 15, note: 'Cuire A.' },
      { op: 'portionner', foodIds: [], minutes: 5, note: 'Mettre A en boîtes.' },
      { op: 'congeler', foodIds: [], minutes: 10, note: 'Étiqueter A.' },
    ],
  })
  const b = makeRecipe('plat-b', 'soir', {
    title: 'Purée B',
    ingredients: [{ foodId: 'carotte', gramsPerPortion: 30 }],
    steps: [
      { op: 'vapeur', foodIds: ['carotte'], minutes: 10, note: 'Cuire B.' },
      { op: 'portionner', foodIds: [], minutes: 5, note: '' },
      { op: 'congeler', foodIds: [], minutes: 10, note: '' },
    ],
  })
  const meals = DAYS.flatMap((day, d) =>
    slots.map((slot, s) => ({
      day,
      slot,
      main: d * 2 + s < 4 ? a : b,
      fruit: makeRecipe(`fruit-${day}-${slot}`, 'fruit', { steps: [] }),
      storage: assignStorage(day, slot),
    })),
  )
  return { mondayISO: MONDAY, band: '9-12', meals, checked: [] }
}

describe('BatchScreen: « Par plat »', () => {
  const dish = (title: string) => screen.getByText(title).closest('li') as HTMLElement

  it('lists each dish of the step with its portions, quantities and notes, under the total list', async () => {
    await setup({ week: sharedWeek() })
    expect(screen.getByRole('heading', { level: 3, name: 'Total à préparer' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Par plat' })).toBeInTheDocument()
    const groups = within(screen.getByRole('list', { name: 'Par plat' }))
    const a = within(dish('Soupe A'))
    expect(a.getByText('4 portions')).toBeInTheDocument()
    expect(a.getByText('Carotte')).toBeInTheDocument()
    expect(a.getByText('200 g')).toBeInTheDocument() // 50 g (makeRecipe) x 4 meals
    expect(a.getByText('Cuire A.')).toBeInTheDocument()
    const b = within(dish('Purée B'))
    expect(b.getByText('8 portions')).toBeInTheDocument()
    expect(b.getByText('240 g')).toBeInTheDocument() // 30 g x 8 meals
    expect(b.getByText('Cuire B.')).toBeInTheDocument()
    // the fruit has no step here: only the two dishes
    expect(groups.getAllByRole('listitem').filter((li) => li.matches('li[class*="rounded-"]'))).toHaveLength(2)
    // the total list still holds the sum
    expect(within(screen.getByRole('list', { name: 'Total à préparer' })).getByText('440 g')).toBeInTheDocument()
  })

  it('portionner shows how many portions go to the fridge and to the freezer', async () => {
    const { user } = await setup({ week: sharedWeek() })
    await next(user)
    expect(screen.getByRole('heading', { level: 2, name: 'Portionner' })).toBeInTheDocument()
    expect(within(dish('Soupe A')).getByText('4 portions : 3 au frigo, 1 au congélateur')).toBeInTheDocument()
    expect(within(dish('Purée B')).getByText('8 portions : 0 au frigo, 8 au congélateur')).toBeInTheDocument()
  })

  it('congeler only counts the freezer meals', async () => {
    const { user } = await setup({ week: sharedWeek() })
    await next(user)
    await next(user)
    expect(screen.getByRole('heading', { level: 2, name: 'Congeler' })).toBeInTheDocument()
    expect(within(dish('Soupe A')).getByText('1 portion : 1 au congélateur')).toBeInTheDocument()
    expect(within(dish('Purée B')).getByText('8 portions : 8 au congélateur')).toBeInTheDocument()
    expect(screen.queryByText(/au frigo/)).not.toBeInTheDocument()
    expect(within(dish('Soupe A')).getByText('Étiqueter A.')).toBeInTheDocument()
  })

  it('keeps the text at 16 px or more (no text-xs / text-sm in the dish section)', async () => {
    await setup({ week: sharedWeek() })
    const section = screen.getByRole('list', { name: 'Par plat' })
    for (const el of [section, ...section.querySelectorAll('*')]) {
      expect(el.className, el.tagName).not.toMatch(/(^|\s)text-(xs|sm)(\s|$)/)
    }
  })

  it('a dish title opens the recipe sheet, which closes with Fermer and gives the focus back', async () => {
    const { user } = await setup({ week: sharedWeek() })
    const trigger = screen.getByRole('button', { name: 'Voir la recette : Soupe A' })
    expect(trigger.className).toMatch(/min-h-11/)
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Soupe A' })).toBeInTheDocument()
    expect(within(dialog).getByText('Congélation : oui')).toBeInTheDocument()
    expect(within(dialog).getByText('Cuire A.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Fermer' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(trigger).toHaveFocus()
  })

  it('keeps the sticky action bar and the stored position behaviour', async () => {
    const { user } = await setup({ week: sharedWeek() })
    expect(screen.getByTestId('batch-actions').className).toMatch(/sticky/)
    await next(user)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).index).toBe(1)
  })
})

