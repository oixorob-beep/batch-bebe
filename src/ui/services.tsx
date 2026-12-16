import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createAiClient, type AiClient } from '../ai/client'
import { FOODS } from '../data/foods'
import { DEFAULT_SETTINGS, openDb, type Db, type Settings } from '../db/db'
import { eatingMonday, planningMonday } from '../domain/season'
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
      recentTitles: async (beforeISO, weeks) => (await db()).weeks.recentTitles(beforeISO, weeks),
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

/**
 * Demande au navigateur de ne pas effacer les données de l'application sous pression de stockage (appel sans
 * attente, jamais bloquant : toute erreur ou absence de l'API est ignorée).
 */
export function requestPersistentStorage(storage: StorageManager | undefined = globalThis.navigator?.storage): void {
  try {
    void Promise.resolve(storage?.persist?.()).catch(() => undefined)
  } catch {
    // API absente ou refusée : sans effet sur le fonctionnement.
  }
}

/** Services de production : vraie base IndexedDB, horloge système, vrai client IA, `fetch` du navigateur. */
export function createDefaultServices(): Services {
  requestPersistentStorage()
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

/** Ce que la génération en cours est en train de faire (pour l'indicateur de l'écran Semaine). */
export type GenerationTarget = { kind: 'week' } | { kind: 'meal'; index: number }

/** Nombre maximal de recettes générées conservées en mémoire entre deux tentatives de composition. */
export const GENERATED_POOL_CAP = 100

/** Ajoute des recettes au réservoir : sans doublon d'id (la première gagne), les plus anciennes écartées au-delà du plafond. */
export function mergeIntoPool(pool: readonly Recipe[], added: readonly Recipe[], cap = GENERATED_POOL_CAP): Recipe[] {
  const seen = new Set(pool.map((r) => r.id))
  const merged = [...pool]
  for (const recipe of added) {
    if (seen.has(recipe.id)) continue
    seen.add(recipe.id)
    merged.push(recipe)
  }
  return merged.length > cap ? merged.slice(merged.length - cap) : merged
}

const sameAllergens = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  [...new Set(a ?? [])].sort().join('|') === [...new Set(b ?? [])].sort().join('|')

export interface AppState {
  /** Semaine à planifier (celle du prochain lundi), null tant qu'aucune n'est composée. Courses et Batch la lisent. */
  planningWeek: Week | null
  /** Alias de `planningWeek` (compatibilité avec les écrans Courses, Batch et Réglages). */
  week: Week | null
  /** Semaine en cours (lundi au samedi : celle dont on mange les repas), null le dimanche ou si aucune n'est enregistrée. */
  currentWeek: Week | null
  settings: Settings
  foods: Food[]
  loading: boolean
  /** Message français si la base n'a pas pu être ouverte au démarrage, sinon null. */
  dbError: string | null
  /** Une génération (semaine ou repas) est en cours : l'état survit au changement d'onglet. */
  generating: boolean
  generationTarget: GenerationTarget | null
  /** Dernière erreur de génération (message français), conservée si l'écran Semaine était démonté. */
  generationError: string | null
  /**
   * Lance `job` seulement si aucune génération n'est en cours (renvoie false sinon). `generating` reste vrai
   * jusqu'à la fin du travail, même si l'écran qui l'a lancé est démonté entre-temps.
   */
  runGeneration(job: () => Promise<void>, target?: GenerationTarget): Promise<boolean>
  setGenerationError(message: string | null): void
  /**
   * Recettes générées et validées lors de tentatives de composition qui ont échoué (budget, erreur fatale,
   * semaine incomplète) : en mémoire seulement, jamais enregistrées, au plus 100, sans doublon d'id. Les
   * compositions suivantes les ajoutent à la bibliothèque (le planificateur les recontrôle comme les autres).
   * Vidées après l'enregistrement d'une semaine composée, et quand la tranche d'âge ou les allergènes exclus changent.
   */
  generatedPool: Recipe[]
  addToGeneratedPool(recipes: Recipe[]): void
  clearGeneratedPool(): void
  saveWeek(w: Week): Promise<void>
  updateSettings(patch: Partial<Settings>): Promise<void>
  /** Relit les réglages et les semaines (à planifier et en cours) dans la base (après un import de sauvegarde, par exemple). */
  reload(): Promise<void>
}

const AppStateContext = createContext<AppState | null>(null)

const mondaysAt = (date: Date): { planning: string; eating: string | null } => ({
  planning: planningMonday(date),
  eating: eatingMonday(date),
})

/**
 * Charge les réglages, la semaine à planifier et la semaine en cours au démarrage, puis les tient à jour : un
 * changement d'onglet (qui démonte l'écran) ne montre jamais une semaine périmée, et quand l'application
 * redevient visible après un changement de date (minuit passé), les deux lundis sont recalculés.
 */
export function AppStateProvider({ children }: { children: ReactNode }) {
  const { db, now, foods } = useServices()
  const [planningWeek, setPlanningWeek] = useState<Week | null>(null)
  const [currentWeek, setCurrentWeek] = useState<Week | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [dbError, setDbError] = useState<string | null>(null)
  const [generationTarget, setGenerationTarget] = useState<GenerationTarget | null>(null)
  const [generating, setGenerating] = useState(false)
  const [generationError, setGenerationError] = useState<string | null>(null)
  const generatingRef = useRef(false)
  const [generatedPool, setGeneratedPool] = useState<Recipe[]>([])
  const poolRef = useRef<Recipe[]>([])
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS)
  settingsRef.current = settings

  const addToGeneratedPool = useCallback((recipes: Recipe[]) => {
    if (recipes.length === 0) return
    poolRef.current = mergeIntoPool(poolRef.current, recipes)
    setGeneratedPool(poolRef.current)
  }, [])

  const clearGeneratedPool = useCallback(() => {
    if (poolRef.current.length === 0) return
    poolRef.current = []
    setGeneratedPool([])
  }, [])
  /** Lundis avec lesquels l'état a été chargé (pour détecter un changement de date). */
  const mondays = useRef<{ planning: string; eating: string | null } | null>(null)

  const loadAll = useCallback(async () => {
    const at = mondaysAt(now())
    const [loadedSettings, loadedPlanning, loadedCurrent] = await Promise.all([
      db.settings.get(),
      db.weeks.get(at.planning),
      at.eating ? db.weeks.get(at.eating) : Promise.resolve(undefined),
    ])
    mondays.current = at
    return { loadedSettings, loadedPlanning, loadedCurrent }
  }, [db, now])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setDbError(null)
    ;(async () => {
      try {
        const { loadedSettings, loadedPlanning, loadedCurrent } = await loadAll()
        if (cancelled) return
        setSettings(loadedSettings)
        setPlanningWeek(loadedPlanning ?? null)
        setCurrentWeek(loadedCurrent ?? null)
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
  }, [loadAll])

  const reload = useCallback(async () => {
    const { loadedSettings, loadedPlanning, loadedCurrent } = await loadAll()
    setSettings(loadedSettings)
    setPlanningWeek(loadedPlanning ?? null)
    setCurrentWeek(loadedCurrent ?? null)
    setDbError(null)
    // Les réglages ont pu changer (import de sauvegarde) : les recettes en attente ne sont plus fiables.
    clearGeneratedPool()
  }, [loadAll, clearGeneratedPool])

  // L'application revient au premier plan : si la date a changé (lundi atteint, dimanche...), on recharge.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !mondays.current) return
      let at: { planning: string; eating: string | null }
      try {
        at = mondaysAt(now())
      } catch {
        return
      }
      if (at.planning === mondays.current.planning && at.eating === mondays.current.eating) return
      void reload().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [now, reload])

  const saveWeek = useCallback(
    async (w: Week) => {
      await db.weeks.put(w)
      if (mondays.current?.eating === w.mondayISO) setCurrentWeek(w)
      else setPlanningWeek(w)
    },
    [db],
  )

  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      await db.settings.set(patch)
      const before = settingsRef.current
      if (
        (patch.band !== undefined && patch.band !== before.band) ||
        (patch.excludedAllergens !== undefined && !sameAllergens(patch.excludedAllergens, before.excludedAllergens))
      ) {
        clearGeneratedPool()
      }
      setSettings((current) => ({ ...current, ...patch }))
    },
    [db, clearGeneratedPool],
  )

  const runGeneration = useCallback(async (job: () => Promise<void>, target: GenerationTarget = { kind: 'week' }) => {
    if (generatingRef.current) return false
    generatingRef.current = true
    setGenerationError(null)
    setGenerationTarget(target)
    setGenerating(true)
    try {
      await job()
    } finally {
      generatingRef.current = false
      setGenerating(false)
      setGenerationTarget(null)
    }
    return true
  }, [])

  const value = useMemo<AppState>(
    () => ({
      planningWeek,
      week: planningWeek,
      currentWeek,
      settings,
      foods,
      loading,
      dbError,
      generating,
      generationTarget,
      generationError,
      runGeneration,
      setGenerationError,
      generatedPool,
      addToGeneratedPool,
      clearGeneratedPool,
      saveWeek,
      updateSettings,
      reload,
    }),
    [
      planningWeek,
      currentWeek,
      settings,
      foods,
      loading,
      dbError,
      generating,
      generationTarget,
      generationError,
      runGeneration,
      generatedPool,
      addToGeneratedPool,
      clearGeneratedPool,
      saveWeek,
      updateSettings,
      reload,
    ],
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
