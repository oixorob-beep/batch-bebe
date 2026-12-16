import type { Day, Meal, Operation, Recipe, RecipeStep, Slot, Week } from './types'

export interface MealRef {
  day: Day
  slot: Slot
}

/** Part d'une recette dans une étape du déroulé (« Par plat »). */
export interface BatchGroup {
  recipeId: string
  title: string
  /** Aliments de cette recette cités par l'étape, quantités mises à l'échelle (grammes × repas qui la consomment). */
  items: { foodId: string; grams: number }[]
  /** Nombre de repas qui consomment la recette (pour `congeler` : seulement ceux du congélateur). */
  meals: number
  serves: MealRef[]
  /** Notes distinctes et non vides des étapes de cette recette pour l'opération. */
  notes: string[]
  /** Portions de la recette rangées au frigo ou au congélateur (étapes `portionner` et `congeler` seulement). */
  storageCounts?: { frigo: number; congelateur: number }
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
  /** Une entrée par recette qui a une étape pour cette opération, dans l'ordre de la semaine. */
  groups: BatchGroup[]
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
    const mealCount = new Map<
      string,
      { recipe: Recipe; meals: number; serves: MealRef[]; frigo: number; congelateur: number }
    >()

    for (const meal of meals) {
      if (!countsFor(op, meal)) continue
      for (const recipe of recipesOf(meal)) {
        if (!(recipe.steps ?? []).some((s) => s.op === op)) continue
        served.add(meal)
        let entry = mealCount.get(recipe.id)
        if (!entry) {
          entry = { recipe, meals: 0, serves: [], frigo: 0, congelateur: 0 }
          mealCount.set(recipe.id, entry)
        }
        entry.meals += 1
        if (!entry.serves.some((r) => r.day === meal.day && r.slot === meal.slot)) {
          entry.serves.push({ day: meal.day, slot: meal.slot })
        }
        if (meal.storage === 'congelateur') entry.congelateur += 1
        else entry.frigo += 1
      }
    }
    if (served.size === 0) continue

    const members: Member[] = []
    for (const { recipe, meals: count } of mealCount.values()) {
      for (const step of recipe.steps) {
        if (step.op === op) members.push({ recipe, step, meals: count })
      }
    }

    const toItems = (grams: Map<string, number>): { foodId: string; grams: number }[] =>
      [...grams.entries()]
        .map(([foodId, g]) => ({ foodId, grams: Math.ceil(g - 1e-6) }))
        .filter((i) => i.grams > 0)
        .sort((a, b) => (a.foodId < b.foodId ? -1 : a.foodId > b.foodId ? 1 : 0))
    const addGrams = (target: Map<string, number>, recipe: Recipe, step: RecipeStep, count: number): void => {
      for (const foodId of step.foodIds ?? []) {
        const perPortion = (recipe.ingredients ?? [])
          .filter((i) => i.foodId === foodId)
          .reduce((sum, i) => sum + i.gramsPerPortion, 0)
        target.set(foodId, (target.get(foodId) ?? 0) + perPortion * count)
      }
    }

    const grams = new Map<string, number>()
    for (const { recipe, step, meals: count } of members) addGrams(grams, recipe, step, count)
    const items = toItems(grams)

    const groups: BatchGroup[] = [...mealCount.values()].map((entry) => {
      const own = members.filter((m) => m.recipe.id === entry.recipe.id)
      const groupGrams = new Map<string, number>()
      const groupNotes: string[] = []
      for (const { step, recipe, meals: count } of own) {
        addGrams(groupGrams, recipe, step, count)
        if (step.note && !groupNotes.includes(step.note)) groupNotes.push(step.note)
      }
      return {
        recipeId: entry.recipe.id,
        title: entry.recipe.title,
        items: toItems(groupGrams),
        meals: entry.meals,
        serves: entry.serves,
        notes: groupNotes,
        ...((op === 'portionner' || op === 'congeler') && {
          storageCounts: { frigo: entry.frigo, congelateur: entry.congelateur },
        }),
      }
    })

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
      groups,
    })
  }

  return { steps, totalMinutes: steps.reduce((sum, s) => sum + s.minutes, 0) }
}
