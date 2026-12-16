import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiClient } from '../ai/client'
import { FOODS } from '../data/foods'
import { openDb, type Db } from '../db/db'
import { makeRecipe, makeWeek, uniqueDbName } from '../db/fixtures'
import {
  AppStateProvider,
  lazyDb,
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
