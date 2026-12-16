import type { Day, Meal, Operation, Recipe, RecipeStep, Slot, Week } from './types'

export interface MealRef {
  day: Day
  slot: Slot
}

export interface BatchStep {
  /** Nom de l'opération : stable et unique, une seule étape par opération. */
  id: string
  op: Operation
  title: string
  minutes: number
  items: { foodId: string; grams: number }[]
  serves: MealRef[]
  notes: string[]
}

export const OPERATION_ORDER: Operation[] = [
  'preparer',
  'four',
  'vapeur',
  'casserole',
  'poele',
  'mixer',
  'ecraser',
  'refroidir',
  'portionner',
  'congeler',
]

export const OPERATION_TITLES: Record<Operation, string> = {
  preparer: 'Préparer les aliments',
  four: 'Cuire au four',
  vapeur: 'Cuire à la vapeur',
  casserole: 'Cuire à la casserole',
  poele: 'Cuire à la poêle',
  mixer: 'Mixer',
  ecraser: 'Écraser',
  refroidir: 'Refroidir',
  portionner: 'Portionner',
  congeler: 'Congeler',
}

const DAY_ORDER: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const SLOT_ORDER: Slot[] = ['midi', 'soir']

const mealRank = (meal: Meal): number =>
  DAY_ORDER.indexOf(meal.day) * SLOT_ORDER.length + SLOT_ORDER.indexOf(meal.slot)

/** L'étape `congeler` d'une recette ne compte que pour les repas au congélateur. */
const countsFor = (op: Operation, meal: Meal): boolean =>
  op !== 'congeler' || meal.storage === 'congelateur'

interface Member {
  recipe: Recipe
  step: RecipeStep
  /** Nombre de repas de la semaine qui consomment cette recette (pour cette opération). */
  meals: number
}

const recipesOf = (meal: Meal): Recipe[] => [meal.main, meal.fruit].filter(Boolean)

export function buildBatchSequence(week: Week): { steps: BatchStep[]; totalMinutes: number } {
  const meals = [...(week?.meals ?? [])].sort((a, b) => mealRank(a) - mealRank(b))
  const steps: BatchStep[] = []

  for (const op of OPERATION_ORDER) {
    const served = new Set<Meal>()
    // recette (par id) -> nombre de repas concernés, dans l'ordre de première apparition
    const mealCount = new Map<string, { recipe: Recipe; meals: number }>()

    for (const meal of meals) {
      if (!countsFor(op, meal)) continue
      for (const recipe of recipesOf(meal)) {
        if (!(recipe.steps ?? []).some((s) => s.op === op)) continue
        served.add(meal)
        const entry = mealCount.get(recipe.id)
        if (entry) entry.meals += 1
        else mealCount.set(recipe.id, { recipe, meals: 1 })
      }
    }
    if (served.size === 0) continue

    const members: Member[] = []
    for (const { recipe, meals: count } of mealCount.values()) {
      for (const step of recipe.steps) {
        if (step.op === op) members.push({ recipe, step, meals: count })
      }
    }

    const grams = new Map<string, number>()
    for (const { recipe, step, meals: count } of members) {
      for (const foodId of step.foodIds ?? []) {
        const perPortion = (recipe.ingredients ?? [])
          .filter((i) => i.foodId === foodId)
          .reduce((sum, i) => sum + i.gramsPerPortion, 0)
        grams.set(foodId, (grams.get(foodId) ?? 0) + perPortion * count)
      }
    }
    const items = [...grams.entries()]
      .map(([foodId, g]) => ({ foodId, grams: Math.ceil(g - 1e-6) }))
      .filter((i) => i.grams > 0)
      .sort((a, b) => (a.foodId < b.foodId ? -1 : a.foodId > b.foodId ? 1 : 0))

    const notes: string[] = []
    for (const { step } of members) {
      if (step.note && !notes.includes(step.note)) notes.push(step.note)
    }

    steps.push({
      id: op,
      op,
      title: OPERATION_TITLES[op],
      minutes: Math.ceil(Math.max(0, ...members.map((m) => m.step.minutes)) - 1e-6),
      items,
      serves: [...served].map((m) => ({ day: m.day, slot: m.slot })),
      notes,
    })
  }

  return { steps, totalMinutes: steps.reduce((sum, s) => sum + s.minutes, 0) }
}
