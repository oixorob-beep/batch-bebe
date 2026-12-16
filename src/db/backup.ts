import { z } from 'zod'
import type { Recipe, Week } from '@/domain/types'
import { isAllowedRelayUrl, RELAY_ADDRESS_ERROR } from '../import/relayUrl'
import type { Db, PortableSettings } from './db'

export class BackupError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'BackupError'
  }
}

const BACKUP_VERSION = 1

const ageBand = z.enum(['6-8', '9-12', '12-24', '24-36'])
const texture = z.enum(['lisse', 'ecrase', 'morceaux'])
const slot = z.enum(['midi', 'soir'])
const day = z.enum(['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'])
const operation = z.enum([
  'preparer',
  'vapeur',
  'four',
  'casserole',
  'poele',
  'mixer',
  'ecraser',
  'refroidir',
  'portionner',
  'congeler',
])

const nonNegative = z.number().finite().nonnegative()

const recipeStep = z.object({
  op: operation,
  foodIds: z.array(z.string()),
  minutes: nonNegative,
  note: z.string(),
})

const recipeSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  origin: z.enum(['importee', 'generee']),
  sourceUrl: z.string().optional(),
  mealSlot: z.enum(['midi', 'soir', 'fruit']),
  minAgeMonths: nonNegative,
  maxAgeMonths: nonNegative,
  ingredients: z.array(z.object({ foodId: z.string(), gramsPerPortion: nonNegative })),
  portions: z.number().finite().positive(),
  textures: z.partialRecord(ageBand, texture),
  freezable: z.boolean(),
  steps: z.array(recipeStep),
  image: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('photo'), imageId: z.string() }),
      z.object({ kind: z.literal('icons') }),
    ])
    .optional(),
})

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const weekSchema = z.object({
  mondayISO: isoDate,
  band: ageBand,
  meals: z.array(
    z.object({
      day,
      slot,
      main: recipeSchema,
      fruit: recipeSchema,
      storage: z.enum(['frigo', 'congelateur']),
    }),
  ),
  checked: z.array(z.string()),
})

const settingsSchema = z.object({
  band: ageBand,
  // Même règle que Réglages : https, ou http vers localhost.
  relayUrl: z.string().refine(isAllowedRelayUrl, RELAY_ADDRESS_ERROR).nullable(),
  model: z.string().min(1),
  /** Absent des fichiers anciens : la valeur locale est alors conservée. */
  excludedAllergens: z.array(z.string()).optional(),
})

const backupSchema = z.object({
  version: z.literal(BACKUP_VERSION),
  exportedAt: z.string(),
  recipes: z.array(recipeSchema),
  weeks: z.array(weekSchema),
  images: z.record(z.string(), z.string()),
  settings: settingsSchema,
})

// Les schémas doivent rester compatibles avec les types du domaine.
const _recipeCheck: z.ZodType<Recipe> = recipeSchema
const _weekCheck: z.ZodType<Week> = weekSchema
void _recipeCheck
void _weekCheck

/** Seules les images sont acceptées ; les paramètres du type (charset…) sont ignorés. */
const DATA_URL = /^data:(image\/[^;,]+)(?:;[^;,=]+=[^;,]*)*(;base64)?,(.*)$/s

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buffer =
    typeof blob.arrayBuffer === 'function'
      ? await blob.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as ArrayBuffer)
          reader.onerror = () => reject(reader.error)
          reader.readAsArrayBuffer(blob)
        })
  // Type MIME nu (sans paramètres), pour que l'export se relise toujours.
  const bare = blob.type.split(';')[0].trim()
  const type = bare.startsWith('image/') ? bare : 'image/png'
  return `data:${type};base64,${bytesToBase64(new Uint8Array(buffer))}`
}

function dataUrlToBlob(id: string, url: string): Blob {
  const match = DATA_URL.exec(url)
  if (!match) throw new BackupError(`Fichier de sauvegarde invalide : image « ${id} » illisible`)
  const [, type, isBase64, payload] = match
  try {
    if (isBase64) {
      const binary = atob(payload)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      return new Blob([bytes], { type })
    }
    return new Blob([decodeURIComponent(payload)], { type })
  } catch {
    throw new BackupError(`Fichier de sauvegarde invalide : image « ${id} » illisible`)
  }
}

/** Exporte recettes, semaines, images et réglages. Ni la clé d'accès ni le jeton du relais n'y figurent jamais. */
export async function exportData(db: Db): Promise<string> {
  const [recipes, weeks, images, settings] = await Promise.all([
    db.recipes.all(),
    db.weeks.all(),
    db.images.all(),
    db.settings.get(),
  ])
  const imageUrls: Record<string, string> = {}
  for (const [id, blob] of Object.entries(images)) imageUrls[id] = await blobToDataUrl(blob)
  const portable: PortableSettings = {
    band: settings.band,
    relayUrl: settings.relayUrl,
    model: settings.model,
    excludedAllergens: settings.excludedAllergens,
  }
  return JSON.stringify({
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    recipes,
    weeks,
    images: imageUrls,
    settings: portable,
  })
}

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0]
  const path = issue.path.length > 0 ? issue.path.join('.') : 'racine'
  return `${path} (${issue.message})`
}

/**
 * Remplace toutes les données locales par celles du fichier. Le fichier est
 * entièrement validé et les images converties AVANT toute écriture ; un échec
 * lève une BackupError et laisse les données existantes intactes. La clé
 * d'accès locale est conservée.
 */
export async function importData(db: Db, json: string): Promise<void> {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new BackupError('Fichier de sauvegarde invalide : ce n’est pas du JSON valide (fichier tronqué ?)')
  }
  const parsed = backupSchema.safeParse(raw)
  if (!parsed.success) {
    throw new BackupError(`Fichier de sauvegarde invalide : ${describeIssue(parsed.error)}`)
  }
  const data = parsed.data
  const images: Record<string, Blob> = {}
  for (const [id, url] of Object.entries(data.images)) images[id] = dataUrlToBlob(id, url)
  try {
    await db.replaceAll({ recipes: data.recipes, weeks: data.weeks, images, settings: data.settings })
  } catch (error) {
    throw new BackupError('Import impossible : l’écriture a échoué, vos données n’ont pas été modifiées', {
      cause: error,
    })
  }
}
