import type { Db } from './db'
import type { Day, Recipe, Slot, Week } from '@/domain/types'

let counter = 0

/** Base de test unique par appel : les tests ne partagent jamais d'état. */
export function uniqueDbName(): string {
  counter += 1
  return `test-db-${counter}-${Math.random().toString(36).slice(2)}`
}

export function makeRecipe(id: string, mealSlot: Recipe['mealSlot'] = 'midi', extra: Partial<Recipe> = {}): Recipe {
  return {
    id,
    title: `Recette ${id}`,
    origin: 'generee',
    mealSlot,
    minAgeMonths: 6,
    maxAgeMonths: 36,
    ingredients: [{ foodId: 'carotte', gramsPerPortion: 50 }],
    portions: 4,
    textures: { '9-12': 'ecrase' },
    freezable: true,
    steps: [{ op: 'vapeur', foodIds: ['carotte'], minutes: 15, note: '' }],
    ...extra,
  }
}

const DAYS: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']

export function makeWeek(mondayISO: string, tag: string, checked: string[] = []): Week {
  const slots: Slot[] = ['midi', 'soir']
  const meals = DAYS.flatMap((day) =>
    slots.map((slot) => ({
      day,
      slot,
      main: makeRecipe(`${tag}-main-${day}-${slot}`, slot),
      fruit: makeRecipe(`${tag}-fruit-${day}-${slot}`, 'fruit'),
      storage: 'frigo' as const,
    })),
  )
  return { mondayISO, band: '9-12', meals, checked }
}

/** Contenu complet de la base, pour comparer avant/après. */
export async function snapshot(db: Db) {
  const images = await db.images.all()
  const imageSummary: Record<string, { type: string; size: number; text: string }> = {}
  for (const [id, blob] of Object.entries(images)) {
    imageSummary[id] = { type: blob.type, size: blob.size, text: await blob.text() }
  }
  return {
    recipes: (await db.recipes.all()).sort((a, b) => a.id.localeCompare(b.id)),
    weeks: (await db.weeks.all()).sort((a, b) => a.mondayISO.localeCompare(b.mondayISO)),
    images: imageSummary,
    settings: await db.settings.get(),
  }
}
