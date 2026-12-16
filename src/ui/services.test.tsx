import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiClient } from '../ai/client'
import { FOODS } from '../data/foods'
import { openDb, type Db } from '../db/db'
import { makeRecipe, makeWeek, uniqueDbName } from '../db/fixtures'
import {
  AppStateProvider,
  createDefaultServices,
  GENERATED_POOL_CAP,
  lazyDb,
  mergeIntoPool,
  requestPersistentStorage,
  ServicesProvider,
  useAppState,
  usePhotoUrl,
  type Services,
} from './services'

async function makeServices(now = new Date(2026, 11, 13, 10)): Promise<Services> {
  const db = await openDb(uniqueDbName())
  const ai: AiClient = { callTool: vi.fn(async () => Promise.reject(new Error('no network in tests'))) }
  return { db, now: () => now, foods: FOODS, aiFactory: () => ai, fetchImpl: vi.fn() as unknown as typeof fetch }
}

const wrapperFor = (services: Services) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServicesProvider services={services}>
        <AppStateProvider>{children}</AppStateProvider>
      </ServicesProvider>
    )
  }

describe('usePhotoUrl', () => {
  let created: string[]
  let revoked: string[]

  beforeEach(() => {
    created = []
    revoked = []
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:test/${created.length}`
      created.push(url)
      return url
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns an object URL for a photo recipe and revokes it on unmount', async () => {
    const services = await makeServices()
    await services.db.images.put('img-1', new Blob(['abc'], { type: 'image/png' }))
    const recipe = makeRecipe('r1', 'midi', { image: { kind: 'photo', imageId: 'img-1' } })

    const { result, unmount } = renderHook(() => usePhotoUrl(recipe), { wrapper: wrapperFor(services) })
    await waitFor(() => expect(result.current).toBe('blob:test/0'))
    expect(revoked).toEqual([])

    unmount()
    expect(revoked).toEqual(['blob:test/0'])
  })

  it('returns undefined and creates nothing for a recipe without photo', async () => {
    const services = await makeServices()
    const { result } = renderHook(() => usePhotoUrl(makeRecipe('r2')), { wrapper: wrapperFor(services) })
    await act(async () => {})
    expect(result.current).toBeUndefined()
    expect(created).toEqual([])
  })

  it('revokes the previous URL when the image changes', async () => {
    const services = await makeServices()
    await services.db.images.put('a', new Blob(['a'], { type: 'image/png' }))
    await services.db.images.put('b', new Blob(['b'], { type: 'image/jpeg' }))
    const photo = (id: string) => makeRecipe('r', 'midi', { image: { kind: 'photo', imageId: id } })

    const { result, rerender } = renderHook(({ id }) => usePhotoUrl(photo(id)), {
      wrapper: wrapperFor(services),
      initialProps: { id: 'a' },
    })
    await waitFor(() => expect(result.current).toBe('blob:test/0'))
    rerender({ id: 'b' })
    await waitFor(() => expect(result.current).toBe('blob:test/1'))
    expect(revoked).toEqual(['blob:test/0'])
  })

  it('does not leak a URL when the recipe unmounts before the image is read', async () => {
    const services = await makeServices()
    await services.db.images.put('img-1', new Blob(['abc'], { type: 'image/png' }))
    const recipe = makeRecipe('r1', 'midi', { image: { kind: 'photo', imageId: 'img-1' } })
    const { unmount } = renderHook(() => usePhotoUrl(recipe), { wrapper: wrapperFor(services) })
    unmount()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(created).toEqual([])
  })
})

describe('AppStateProvider', () => {
  function Probe() {
    const { week, settings, loading, saveWeek, updateSettings } = useAppState()
    return (
      <div>
        <p data-testid="loading">{String(loading)}</p>
        <p data-testid="monday">{week?.mondayISO ?? 'none'}</p>
        <p data-testid="band">{settings.band}</p>
        <button onClick={() => void saveWeek(makeWeek('2026-12-14', 'x'))}>save</button>
        <button onClick={() => void updateSettings({ band: '6-8' })}>band</button>
      </div>
    )
  }

  it('loads the settings and the week of the planning Monday', async () => {
    const services = await makeServices(new Date(2026, 11, 13, 10)) // Sunday -> Monday 14
    await services.db.weeks.put(makeWeek('2026-12-14', 'w'))
    await services.db.weeks.put(makeWeek('2026-12-21', 'other'))
    await services.db.settings.set({ band: '24-36' })
    render(<Probe />, { wrapper: wrapperFor(services) })
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('monday')).toHaveTextContent('2026-12-14')
    expect(screen.getByTestId('band')).toHaveTextContent('24-36')
  })

  it('persists saveWeek and updateSettings and updates the state', async () => {
    const services = await makeServices()
    render(<Probe />, { wrapper: wrapperFor(services) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('monday')).toHaveTextContent('none')

    await act(async () => screen.getByText('save').click())
    await waitFor(() => expect(screen.getByTestId('monday')).toHaveTextContent('2026-12-14'))
    expect(await services.db.weeks.get('2026-12-14')).toBeDefined()

    await act(async () => screen.getByText('band').click())
    await waitFor(() => expect(screen.getByTestId('band')).toHaveTextContent('6-8'))
    expect((await services.db.settings.get()).band).toBe('6-8')
  })
  it('reload re-reads the settings and the planning week from the db', async () => {
    const services = await makeServices(new Date(2026, 11, 13, 10))
    function ReloadProbe() {
      const { week, settings, loading, reload } = useAppState()
      return (
        <div>
          <p data-testid="loading">{String(loading)}</p>
          <p data-testid="monday">{week?.mondayISO ?? 'none'}</p>
          <p data-testid="band">{settings.band}</p>
          <button onClick={() => void reload()}>reload</button>
        </div>
      )
    }
    render(<ReloadProbe />, { wrapper: wrapperFor(services) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('monday')).toHaveTextContent('none')

    // Écriture directe dans la base (comme le fait un import de sauvegarde) : l'état ne bouge pas avant reload().
    await services.db.settings.set({ band: '24-36' })
    await services.db.weeks.put(makeWeek('2026-12-14', 'w'))
    expect(screen.getByTestId('band')).toHaveTextContent('9-12')

    await act(async () => screen.getByText('reload').click())
    await waitFor(() => expect(screen.getByTestId('band')).toHaveTextContent('24-36'))
    expect(screen.getByTestId('monday')).toHaveTextContent('2026-12-14')
  })
})

describe('lazyDb', () => {
  it('does not cache a rejected open: the next access retries', async () => {
    const real = await openDb(uniqueDbName())
    const open = vi.fn<() => Promise<Db>>().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(real)
    const db = lazyDb(open)

    await expect(db.settings.get()).rejects.toThrow('blocked')
    await expect(db.settings.get()).resolves.toEqual(await real.settings.get())
    await db.weeks.all()
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('opens once and shares the same promise between concurrent accesses', async () => {
    const real = await openDb(uniqueDbName())
    const open = vi.fn(async () => real)
    const db = lazyDb(open)
    await Promise.all([db.settings.get(), db.weeks.all(), db.recipes.all()])
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('AppStateProvider dbError', () => {
  function ErrorProbe() {
    const { dbError, loading, reload } = useAppState()
    return (
      <div>
        <p data-testid="loading">{String(loading)}</p>
        <p data-testid="error">{dbError ?? 'none'}</p>
        <button onClick={() => void reload()}>reload</button>
      </div>
    )
  }

  it('exposes a French message when the database cannot be read at startup, and clears it after a successful reload', async () => {
    const services = await makeServices()
    const get = vi
      .fn<Db['settings']['get']>()
      .mockRejectedValueOnce(new Error('blocked'))
      .mockImplementation(() => services.db.settings.get())
    const broken: Services = { ...services, db: { ...services.db, settings: { ...services.db.settings, get } } }
    render(<ErrorProbe />, { wrapper: wrapperFor(broken) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('error')).toHaveTextContent(
      "Impossible d'ouvrir les données de l'application (navigation privée ?).",
    )

    await act(async () => screen.getByText('reload').click())
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('none'))
  })

  it('has no error when the database opens', async () => {
    render(<ErrorProbe />, { wrapper: wrapperFor(await makeServices()) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('error')).toHaveTextContent('none')
  })
})

describe('AppStateProvider: current week, date rollover and generation', () => {
  function WeeksProbe() {
    const { planningWeek, week, currentWeek, loading } = useAppState()
    return (
      <div>
        <p data-testid="loading">{String(loading)}</p>
        <p data-testid="planning">{planningWeek?.mondayISO ?? 'none'}</p>
        <p data-testid="alias">{week?.mondayISO ?? 'none'}</p>
        <p data-testid="current">{currentWeek?.mondayISO ?? 'none'}</p>
      </div>
    )
  }

  const clockServices = async (clock: { date: Date }): Promise<Services> => {
    const services = await makeServices()
    return { ...services, now: () => clock.date }
  }

  it('loads the planning week AND the week being eaten (Monday to Saturday)', async () => {
    const clock = { date: new Date(2026, 11, 16, 10) } // Wednesday: eating Monday 14, planning Monday 21
    const services = await clockServices(clock)
    await services.db.weeks.put(makeWeek('2026-12-14', 'cur'))
    await services.db.weeks.put(makeWeek('2026-12-21', 'next'))
    render(<WeeksProbe />, { wrapper: wrapperFor(services) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('current')).toHaveTextContent('2026-12-14')
    expect(screen.getByTestId('planning')).toHaveTextContent('2026-12-21')
    expect(screen.getByTestId('alias')).toHaveTextContent('2026-12-21')
  })

  it('has no current week on Sunday, and none when nothing is stored for it', async () => {
    const sunday = await clockServices({ date: new Date(2026, 11, 13, 10) })
    await sunday.db.weeks.put(makeWeek('2026-12-14', 'next'))
    const first = render(<WeeksProbe />, { wrapper: wrapperFor(sunday) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('current')).toHaveTextContent('none')
    expect(screen.getByTestId('planning')).toHaveTextContent('2026-12-14')
    first.unmount()

    const tuesday = await clockServices({ date: new Date(2026, 11, 15, 10) })
    render(<WeeksProbe />, { wrapper: wrapperFor(tuesday) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('current')).toHaveTextContent('none')
  })

  it('reloads both weeks when the app becomes visible on another day, and not otherwise', async () => {
    const clock = { date: new Date(2026, 11, 19, 21) } // Saturday evening: eating 14, planning 21
    const services = await clockServices(clock)
    await services.db.weeks.put(makeWeek('2026-12-14', 'cur'))
    await services.db.weeks.put(makeWeek('2026-12-21', 'next'))
    await services.db.weeks.put(makeWeek('2026-12-28', 'later'))
    const get = vi.spyOn(services.db.weeks, 'get')
    render(<WeeksProbe />, { wrapper: wrapperFor(services) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('current')).toHaveTextContent('2026-12-14')
    const callsBefore = get.mock.calls.length

    // Same day: no reload.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(get.mock.calls.length).toBe(callsBefore)

    // Monday morning: the planned week becomes the current one.
    clock.date = new Date(2026, 11, 21, 8)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(screen.getByTestId('current')).toHaveTextContent('2026-12-21'))
    expect(screen.getByTestId('planning')).toHaveTextContent('2026-12-28')
  })

  it('runGeneration refuses to start while a job runs, exposes generating and the target, and clears them', async () => {
    const services = await makeServices()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { result } = renderHook(() => useAppState(), { wrapper: wrapperFor(services) })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.generating).toBe(false)

    let first!: Promise<boolean>
    act(() => {
      first = result.current.runGeneration(() => gate, { kind: 'meal', index: 3 })
    })
    expect(result.current.generating).toBe(true)
    expect(result.current.generationTarget).toEqual({ kind: 'meal', index: 3 })

    const second = vi.fn(async () => {})
    let started: boolean | undefined
    await act(async () => {
      started = await result.current.runGeneration(second)
    })
    expect(started).toBe(false)
    expect(second).not.toHaveBeenCalled()

    await act(async () => {
      release()
      expect(await first).toBe(true)
    })
    expect(result.current.generating).toBe(false)
    expect(result.current.generationTarget).toBeNull()
  })

  it('clears generating even when the job throws, and clears the previous error when a new job starts', async () => {
    const services = await makeServices()
    const { result } = renderHook(() => useAppState(), { wrapper: wrapperFor(services) })
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.setGenerationError('ancienne erreur'))
    expect(result.current.generationError).toBe('ancienne erreur')
    await act(async () => {
      await result.current.runGeneration(async () => {
        throw new Error('boom')
      }).catch(() => undefined)
    })
    expect(result.current.generating).toBe(false)
    expect(result.current.generationError).toBeNull()
  })
})

describe('requestPersistentStorage', () => {
  it('asks the browser once, without waiting, and swallows a rejection', async () => {
    const persist = vi.fn(async () => {
      throw new Error('refusé')
    })
    expect(() => requestPersistentStorage({ persist } as unknown as StorageManager)).not.toThrow()
    expect(persist).toHaveBeenCalledTimes(1)
    await Promise.resolve()
  })

  it('tolerates a missing storage API or a synchronous throw', () => {
    expect(() => requestPersistentStorage(undefined)).not.toThrow()
    expect(() => requestPersistentStorage({} as StorageManager)).not.toThrow()
    const persist = vi.fn(() => {
      throw new Error('sync')
    })
    expect(() => requestPersistentStorage({ persist } as unknown as StorageManager)).not.toThrow()
  })

  it('createDefaultServices requests persistent storage at startup', () => {
    const persist = vi.fn(async () => true)
    vi.stubGlobal('navigator', { ...globalThis.navigator, storage: { persist } })
    try {
      createDefaultServices()
      expect(persist).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('generated recipe pool', () => {
  const recipes = (n: number, from = 0) => Array.from({ length: n }, (_, i) => makeRecipe(`g${from + i}`))

  it('mergeIntoPool de-duplicates by id (the first wins) and caps at 100, dropping the oldest', () => {
    expect(GENERATED_POOL_CAP).toBe(100)
    const first = makeRecipe('a', 'midi', { title: 'Premier' })
    const merged = mergeIntoPool([first], [makeRecipe('a', 'midi', { title: 'Doublon' }), makeRecipe('b')])
    expect(merged.map((r) => [r.id, r.title])).toEqual([['a', 'Premier'], ['b', 'Recette b']])
    expect(mergeIntoPool([], [makeRecipe('x'), makeRecipe('x')])).toHaveLength(1)

    const full = mergeIntoPool([], recipes(100))
    expect(full).toHaveLength(100)
    const over = mergeIntoPool(full, recipes(5, 100))
    expect(over).toHaveLength(100)
    expect(over[0].id).toBe('g5')
    expect(over[99].id).toBe('g104')
    expect(mergeIntoPool([], recipes(250))).toHaveLength(100)
  })

  function PoolProbe() {
    const { generatedPool, addToGeneratedPool, clearGeneratedPool, updateSettings, reload, loading } = useAppState()
    return (
      <div>
        <p data-testid="loading">{String(loading)}</p>
        <p data-testid="pool">{generatedPool.map((r) => r.id).join(',') || 'empty'}</p>
        <button onClick={() => addToGeneratedPool([makeRecipe('p1'), makeRecipe('p2'), makeRecipe('p1')])}>add</button>
        <button onClick={() => clearGeneratedPool()}>clear</button>
        <button onClick={() => void updateSettings({ band: '6-8' })}>band6</button>
        <button onClick={() => void updateSettings({ band: '9-12' })}>band9</button>
        <button onClick={() => void updateSettings({ excludedAllergens: ['poisson'] })}>allergen</button>
        <button onClick={() => void updateSettings({ apiKey: 'sk-ant-x' })}>key</button>
        <button onClick={() => void reload()}>reload</button>
      </div>
    )
  }

  async function mount() {
    const services = await makeServices()
    await services.db.settings.set({ band: '9-12' })
    render(<PoolProbe />, { wrapper: wrapperFor(services) })
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    return services
  }
  const click = (name: string) => act(async () => screen.getByText(name).click())
  const pool = () => screen.getByTestId('pool')

  it('starts empty, collects without duplicates and clears on demand', async () => {
    await mount()
    expect(pool()).toHaveTextContent('empty')
    await click('add')
    expect(pool()).toHaveTextContent('p1,p2')
    await click('clear')
    expect(pool()).toHaveTextContent('empty')
  })

  it('is cleared when the age band changes, not when the band is unchanged or another setting changes', async () => {
    const services = await mount()
    await click('add')
    await click('band9') // same band as stored
    await click('key')
    await waitFor(async () => expect((await services.db.settings.get()).apiKey).toBe('sk-ant-x'))
    expect(pool()).toHaveTextContent('p1,p2')
    await click('band6')
    await waitFor(() => expect(pool()).toHaveTextContent('empty'))
  })

  it('is cleared when the excluded allergens change', async () => {
    const services = await mount()
    await click('add')
    await click('allergen')
    await waitFor(() => expect(pool()).toHaveTextContent('empty'))
    await waitFor(async () => expect((await services.db.settings.get()).excludedAllergens).toEqual(['poisson']))
    await click('add')
    await click('allergen') // same list again: unchanged
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(pool()).toHaveTextContent('p1,p2')
  })

  it('is cleared by a reload (backup import)', async () => {
    await mount()
    await click('add')
    await click('reload')
    await waitFor(() => expect(pool()).toHaveTextContent('empty'))
  })
})
