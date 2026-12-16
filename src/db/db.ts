import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { AgeBandId, Recipe, Week } from '@/domain/types'

export interface Settings {
  band: AgeBandId
  apiKey: string | null
  relayUrl: string | null
  /** Jeton partagé avec le relais (en-tête X-Relay-Token) ; local, jamais exporté. */
  relayToken: string | null
  model: string
  /** Allergènes à exclure des compositions et des imports (vocabulaire de `Food.allergens`) ; exporté (non secret). */
  excludedAllergens: string[]
}

export const DEFAULT_SETTINGS: Settings = {
  band: '9-12',
  apiKey: null,
  relayUrl: null,
  relayToken: null,
  model: 'claude-sonnet-5-5',
  excludedAllergens: [],
}

/** Réglages exportables : tout sauf la clé d'accès et le jeton du relais. */
export type PortableSettings = Omit<Settings, 'apiKey' | 'relayToken'>

export interface ReplaceAllData {
  recipes: Recipe[]
  weeks: Week[]
  images: Record<string, Blob>
  /** `excludedAllergens` absent (fichier ancien) : la valeur locale est conservée. */
  settings: Omit<PortableSettings, 'excludedAllergens'> & { excludedAllergens?: string[] }
}

export interface Db {
  recipes: {
    all(): Promise<Recipe[]>
    put(r: Recipe): Promise<void>
    remove(id: string): Promise<void>
  }
  weeks: {
    all(): Promise<Week[]>
    put(w: Week): Promise<void>
    get(mondayISO: string): Promise<Week | undefined>
    /** Ids des plats et fruits des semaines dont le lundi est dans [beforeISO - 7*weeks jours, beforeISO). */
    recentRecipeIds(beforeISO: string, weeks: number): Promise<string[]>
    /** Titres (sans doublon) des plats et fruits des mêmes semaines que `recentRecipeIds`. */
    recentTitles(beforeISO: string, weeks: number): Promise<string[]>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<void>
  }
  images: {
    all(): Promise<Record<string, Blob>>
    put(id: string, blob: Blob): Promise<void>
    get(id: string): Promise<Blob | undefined>
  }
  /**
   * Remplace tout le contenu en UNE transaction (tout ou rien). Les réglages
   * fournis sont fusionnés ; la clé d'accès et le jeton du relais locaux sont conservés.
   */
  replaceAll(data: ReplaceAllData): Promise<void>
}

/** Un Blob est stocké sous forme sérialisable, pour ne dépendre d'aucun moteur. */
interface StoredImage {
  type: string
  data: ArrayBuffer
}

interface BatchDb extends DBSchema {
  recipes: { key: string; value: Recipe }
  weeks: { key: string; value: Week }
  settings: { key: string; value: Partial<Settings> }
  images: { key: string; value: StoredImage }
}

const SETTINGS_KEY = 'settings'

async function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function toStored(blob: Blob): Promise<StoredImage> {
  return { type: blob.type, data: await readBlob(blob) }
}

function toBlob(stored: StoredImage): Blob {
  return new Blob([stored.data], { type: stored.type })
}

/** Jours depuis l'epoch pour une date AAAA-MM-JJ, sans décalage de fuseau. */
function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000)
}

function isoFromDayNumber(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10)
}

export async function openDb(name = 'batch-bebe'): Promise<Db> {
  const idb: IDBPDatabase<BatchDb> = await openDB<BatchDb>(name, 1, {
    upgrade(database) {
      database.createObjectStore('recipes', { keyPath: 'id' })
      database.createObjectStore('weeks', { keyPath: 'mondayISO' })
      database.createObjectStore('settings')
      database.createObjectStore('images')
    },
  })

  /** Semaines dont le lundi est dans [beforeISO - 7*weeks jours, beforeISO). */
  async function recentWeeks(beforeISO: string, weeks: number): Promise<Week[]> {
    if (weeks <= 0) return []
    const lower = isoFromDayNumber(dayNumber(beforeISO) - 7 * weeks)
    return idb.getAll('weeks', IDBKeyRange.bound(lower, beforeISO, false, true))
  }

  return {
    recipes: {
      all: () => idb.getAll('recipes'),
      async put(r) {
        await idb.put('recipes', r)
      },
      remove: (id) => idb.delete('recipes', id),
    },
    weeks: {
      all: () => idb.getAll('weeks'),
      async put(w) {
        await idb.put('weeks', w)
      },
      get: (mondayISO) => idb.get('weeks', mondayISO),
      async recentRecipeIds(beforeISO, weeks) {
        const ids = new Set<string>()
        for (const week of await recentWeeks(beforeISO, weeks)) {
          for (const meal of week.meals) {
            ids.add(meal.main.id)
            ids.add(meal.fruit.id)
          }
        }
        return [...ids]
      },
      async recentTitles(beforeISO, weeks) {
        const titles = new Set<string>()
        for (const week of await recentWeeks(beforeISO, weeks)) {
          for (const meal of week.meals) {
            titles.add(meal.main.title)
            titles.add(meal.fruit.title)
          }
        }
        return [...titles]
      },
    },
    settings: {
      async get() {
        const stored = await idb.get('settings', SETTINGS_KEY)
        return { ...DEFAULT_SETTINGS, ...stored }
      },
      async set(patch) {
        const stored = await idb.get('settings', SETTINGS_KEY)
        const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
        await idb.put('settings', { ...stored, ...defined }, SETTINGS_KEY)
      },
    },
    images: {
      async all() {
        const keys = await idb.getAllKeys('images')
        const values = await idb.getAll('images')
        return Object.fromEntries(keys.map((key, i) => [key, toBlob(values[i])]))
      },
      async put(id, blob) {
        await idb.put('images', await toStored(blob), id)
      },
      async get(id) {
        const stored = await idb.get('images', id)
        return stored ? toBlob(stored) : undefined
      },
    },
    async replaceAll(data) {
      // Toute lecture asynchrone hors IndexedDB se fait AVANT la transaction.
      const images = await Promise.all(
        Object.entries(data.images).map(async ([id, blob]) => [id, await toStored(blob)] as const),
      )
      const tx = idb.transaction(['recipes', 'weeks', 'settings', 'images'], 'readwrite')
      try {
        const previous = await tx.objectStore('settings').get(SETTINGS_KEY)
        await Promise.all([
          tx.objectStore('recipes').clear(),
          tx.objectStore('weeks').clear(),
          tx.objectStore('settings').clear(),
          tx.objectStore('images').clear(),
        ])
        const writes: Promise<unknown>[] = []
        const track = (p: Promise<unknown>) => {
          // une écriture synchrone invalide laisse les précédentes en attente : on évite les rejets non gérés
          p.catch(() => undefined)
          writes.push(p)
        }
        for (const r of data.recipes) track(tx.objectStore('recipes').put(r))
        for (const w of data.weeks) track(tx.objectStore('weeks').put(w))
        for (const [id, stored] of images) track(tx.objectStore('images').put(stored, id))
        const merged: Partial<Settings> = { ...data.settings }
        if (previous?.apiKey !== undefined) merged.apiKey = previous.apiKey
        if (previous?.relayToken !== undefined) merged.relayToken = previous.relayToken
        if (data.settings.excludedAllergens === undefined && previous?.excludedAllergens !== undefined) {
          merged.excludedAllergens = previous.excludedAllergens
        }
        track(tx.objectStore('settings').put(merged, SETTINGS_KEY))
        await Promise.all(writes)
        await tx.done
      } catch (error) {
        try {
          tx.abort()
        } catch {
          // déjà terminée ou annulée
        }
        await tx.done.catch(() => undefined)
        throw error
      }
    },
  }
}
