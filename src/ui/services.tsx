import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { createAiClient, type AiClient } from '../ai/client'
import { FOODS } from '../data/foods'
import { DEFAULT_SETTINGS, openDb, type Db, type Settings } from '../db/db'
import { planningMonday } from '../domain/season'
import type { Food, Recipe, Week } from '../domain/types'
import { DB_UNAVAILABLE_MESSAGE } from './errors'

/** Tout ce que les écrans reçoivent de l'extérieur : les tests y glissent des doublures. */
export interface Services {
  db: Db
  now: () => Date
  foods: Food[]
  /** Construit le client IA des réglages courants (clé et modèle). */
  aiFactory: (s: Settings) => AiClient
  fetchImpl: typeof fetch
}

/**
 * Base ouverte à la première utilisation : `createDefaultServices` reste synchrone. Une ouverture refusée
 * n'est pas mise en cache : l'accès suivant retente.
 */
export function lazyDb(open: () => Promise<Db>): Db {
  let opened: Promise<Db> | undefined
  const db = (): Promise<Db> =>
    (opened ??= open().catch((error: unknown) => {
      opened = undefined
      throw error
    }))
  return {
    recipes: {
      all: async () => (await db()).recipes.all(),
      put: async (r) => (await db()).recipes.put(r),
      remove: async (id) => (await db()).recipes.remove(id),
    },
    weeks: {
      all: async () => (await db()).weeks.all(),
      put: async (w) => (await db()).weeks.put(w),
      get: async (mondayISO) => (await db()).weeks.get(mondayISO),
      recentRecipeIds: async (beforeISO, weeks) => (await db()).weeks.recentRecipeIds(beforeISO, weeks),
    },
    settings: {
      get: async () => (await db()).settings.get(),
      set: async (patch) => (await db()).settings.set(patch),
    },
    images: {
      all: async () => (await db()).images.all(),
      put: async (id, blob) => (await db()).images.put(id, blob),
      get: async (id) => (await db()).images.get(id),
    },
    replaceAll: async (data) => (await db()).replaceAll(data),
  }
}

/** Services de production : vraie base IndexedDB, horloge système, vrai client IA, `fetch` du navigateur. */
export function createDefaultServices(): Services {
  return {
    db: lazyDb(() => openDb()),
    now: () => new Date(),
    foods: FOODS,
    aiFactory: (s) => createAiClient({ apiKey: s.apiKey, model: s.model }),
    fetchImpl: fetch.bind(globalThis),
  }
}

const ServicesContext = createContext<Services | null>(null)

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>
}

export function useServices(): Services {
  const services = useContext(ServicesContext)
  if (!services) throw new Error('useServices doit être utilisé dans un ServicesProvider.')
  return services
}

// --- État partagé des écrans -------------------------------------------------------------------

export interface AppState {
  /** Semaine du lundi de planification (null tant qu'aucune n'est composée). */
  week: Week | null
  settings: Settings
  foods: Food[]
  loading: boolean
  /** Message français si la base n'a pas pu être ouverte au démarrage, sinon null. */
  dbError: string | null
  saveWeek(w: Week): Promise<void>
  updateSettings(patch: Partial<Settings>): Promise<void>
  /** Relit les réglages et la semaine à planifier dans la base (après un import de sauvegarde, par exemple). */
  reload(): Promise<void>
}

const AppStateContext = createContext<AppState | null>(null)

/**
 * Charge les réglages et la semaine à planifier au démarrage, puis les tient à jour : un changement d'onglet
 * (qui démonte l'écran) ne montre jamais une semaine périmée.
 */
export function AppStateProvider({ children }: { children: ReactNode }) {
  const { db, now, foods } = useServices()
  const [week, setWeek] = useState<Week | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [dbError, setDbError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setDbError(null)
    ;(async () => {
      try {
        const [loadedSettings, loadedWeek] = await Promise.all([
          db.settings.get(),
          db.weeks.get(planningMonday(now())),
        ])
        if (cancelled) return
        setSettings(loadedSettings)
        setWeek(loadedWeek ?? null)
      } catch {
        // Base illisible : l'application démarre avec les réglages par défaut et sans semaine, et le dit.
        if (!cancelled) setDbError(DB_UNAVAILABLE_MESSAGE)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [db, now])

  const saveWeek = useCallback(
    async (w: Week) => {
      await db.weeks.put(w)
      setWeek(w)
    },
    [db],
  )

  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      await db.settings.set(patch)
      setSettings((current) => ({ ...current, ...patch }))
    },
    [db],
  )

  const reload = useCallback(async () => {
    const [loadedSettings, loadedWeek] = await Promise.all([
      db.settings.get(),
      db.weeks.get(planningMonday(now())),
    ])
    setSettings(loadedSettings)
    setWeek(loadedWeek ?? null)
    setDbError(null)
  }, [db, now])

  const value = useMemo<AppState>(
    () => ({ week, settings, foods, loading, dbError, saveWeek, updateSettings, reload }),
    [week, settings, foods, loading, dbError, saveWeek, updateSettings, reload],
  )
  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
}

export function useAppState(): AppState {
  const state = useContext(AppStateContext)
  if (!state) throw new Error('useAppState doit être utilisé dans un AppStateProvider.')
  return state
}

// --- Photos ------------------------------------------------------------------------------------

/**
 * URL objet de la photo d'une recette (undefined sans photo ou tant qu'elle se charge). L'URL est révoquée
 * quand la recette change ou que le composant disparaît.
 */
export function usePhotoUrl(recipe: Recipe): string | undefined {
  const { db } = useServices()
  const imageId = recipe.image?.kind === 'photo' ? recipe.image.imageId : undefined
  const [url, setUrl] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!imageId) return
    let cancelled = false
    let created: string | undefined
    db.images
      .get(imageId)
      .then((blob) => {
        if (cancelled || !blob) return
        created = URL.createObjectURL(blob)
        setUrl(created)
      })
      .catch(() => {
        // Photo illisible : la vignette d'icônes sert de repli.
      })
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
      setUrl(undefined)
    }
  }, [db, imageId])

  return imageId ? url : undefined
}
