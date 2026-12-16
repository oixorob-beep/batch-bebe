import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import { PORTION_RANGES, PROTEIN_DAILY_CAP_G } from '../data/portions'
import { validSteps } from '../test/steps'
import { AGE_BANDS } from './ages'
import { buildBatchSequence } from './batch'
import { composeWeek, type GenerationRequest, type RecipeGenerator } from './planner'
import { isInSeason, seasonMonthOf } from './season'
import { buildShoppingList } from './shopping'
import { defrostPlan } from './storage'
import type { AgeBandId, Food, FoodCategory, Recipe, Texture, Week } from './types'
import { validateRecipe } from './validate'

// End to end on the REAL reference data: a deterministic fake generator builds recipes that satisfy every rule
// (ages, season, quantities per category, pairings, choking, texture steps, free text), then the whole
// pipeline (planner, shopping list, batch sequence, defrost plan) is checked against them.

const FOOD_BY_ID = new Map(FOODS.map((f) => [f.id, f]))

const rangeMiddle = (band: AgeBandId, category: FoodCategory): number => {
  const range = PORTION_RANGES[band][category]!
  return Math.round(((range.minG + range.maxG) / 2) * 2) / 2
}

/** Aliments de la catégorie permis pour la tranche et le mois, sans risque d'étouffement « rond » ou « sec ». */
const usable = (category: FoodCategory, band: AgeBandId, month: number): Food[] =>
  FOODS.filter(
    (f) =>
      f.category === category &&
      !f.neverAdded &&
      f.minAgeMonths <= AGE_BANDS[band].minMonths &&
      isInSeason(f, month) &&
      f.chokingRisk !== 'rond' &&
      f.chokingRisk !== 'sec',
  )

const PROTEIN_FOOD: Partial<Record<FoodCategory, string>> = {
  viande: 'poulet',
  poisson: 'cabillaud',
  oeuf: 'oeuf',
  legumineuse: 'lentille-corail',
}
const STARCHES = ['pomme-de-terre', 'riz', 'quinoa', 'millet']

function fakeGenerator(band: AgeBandId, month: number): RecipeGenerator {
  const vegetables = usable('legume', band, month)
  const fruits = usable('fruit', band, month)
  expect(vegetables.length, 'legumes de saison').toBeGreaterThan(2)
  expect(fruits.length, 'fruits de saison').toBeGreaterThan(0)
  let n = 0
  return async (req: GenerationRequest) => {
    n += 1
    const textures = AGE_BANDS[band].textures
    const texture: Texture = req.preferTexture ?? textures[n % textures.length]
    const steps = (ids: string[], tex: Texture) => [
      { op: 'preparer' as const, foodIds: ids, minutes: 10, note: 'Laver et couper les aliments.' },
      ...validSteps(ids, tex),
      { op: 'portionner' as const, foodIds: [], minutes: 5, note: 'Répartir en portions.' },
      { op: 'congeler' as const, foodIds: [], minutes: 5, note: 'Étiqueter et congeler.' },
    ]
    if (req.slot === 'fruit') {
      const fruit = fruits[n % fruits.length]
      const ingredients = [{ foodId: fruit.id, gramsPerPortion: rangeMiddle(band, 'fruit') }]
      return {
        id: `gen-${n}`,
        title: `Compote ${fruit.name} n°${n}`,
        origin: 'generee',
        mealSlot: 'fruit',
        minAgeMonths: AGE_BANDS[band].minMonths,
        maxAgeMonths: AGE_BANDS[band].maxMonths,
        ingredients,
        portions: 4,
        textures: { [band]: 'ecrase' },
        freezable: true,
        steps: steps([fruit.id], 'ecrase'),
        image: { kind: 'icons' },
      }
    }
    const vegetable = vegetables[n % vegetables.length]
    const starch = STARCHES[n % STARCHES.length]
    const protein = PROTEIN_FOOD[req.preferProtein ?? 'viande']!
    const ingredients = [
      { foodId: vegetable.id, gramsPerPortion: rangeMiddle(band, 'legume') },
      { foodId: starch, gramsPerPortion: rangeMiddle(band, 'feculent') },
      { foodId: protein, gramsPerPortion: rangeMiddle(band, FOOD_BY_ID.get(protein)!.category) },
    ]
    return {
      id: `gen-${n}`,
      title: `${req.slot === 'midi' ? 'Plat' : 'Dîner'} ${vegetable.name} ${FOOD_BY_ID.get(protein)!.name} n°${n}`,
      origin: 'generee',
      mealSlot: req.slot,
      minAgeMonths: AGE_BANDS[band].minMonths,
      maxAgeMonths: AGE_BANDS[band].maxMonths,
      ingredients,
      portions: 6,
      textures: { [band]: texture },
      freezable: true,
      steps: steps(ingredients.map((i) => i.foodId), texture),
      image: { kind: 'icons' },
    }
  }
}

const CASES: { band: AgeBandId; monday: string; label: string }[] = [
  { band: '6-8', monday: '2026-12-14', label: 'décembre' },
  { band: '6-8', monday: '2027-06-14', label: 'juin' },
  { band: '9-12', monday: '2026-12-14', label: 'décembre' },
  { band: '9-12', monday: '2027-06-14', label: 'juin' },
  { band: '12-24', monday: '2026-12-14', label: 'décembre' },
  { band: '12-24', monday: '2027-06-14', label: 'juin' },
]

const recipesOf = (week: Week): Recipe[] => week.meals.flatMap((m) => [m.main, m.fruit])

describe.each(CASES)('end to end on real data: tranche $band, $label', ({ band, monday }) => {
  const month = seasonMonthOf(monday)
  const compose = () =>
    composeWeek({
      mondayISO: monday,
      band,
      library: [],
      history: [],
      foods: FOODS,
      generator: fakeGenerator(band, month),
      rng: () => 0.5,
    })

  it('composes 12 meals Monday to Saturday, and every recipe passes validateRecipe for the band and month', async () => {
    const week = await compose()
    expect(week.meals).toHaveLength(12)
    expect(week.meals.map((m) => `${m.day} ${m.slot}`)).toEqual(
      ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'].flatMap((d) => [`${d} midi`, `${d} soir`]),
    )
    const ctx = { band, month, foods: FOODS, allowFrozen: true }
    for (const recipe of recipesOf(week)) {
      expect(validateRecipe(recipe, ctx), recipe.title).toEqual([])
    }
  })

  it('keeps the daily animal protein within the cap', async () => {
    const week = await compose()
    const animal = (r: Recipe) =>
      r.ingredients.reduce((sum, i) => {
        const category = FOOD_BY_ID.get(i.foodId)!.category
        return category === 'viande' || category === 'poisson' || category === 'oeuf' ? sum + i.gramsPerPortion : sum
      }, 0)
    for (const day of new Set(week.meals.map((m) => m.day))) {
      const total = week.meals.filter((m) => m.day === day).reduce((sum, m) => sum + animal(m.main), 0)
      expect(total, day).toBeLessThanOrEqual(PROTEIN_DAILY_CAP_G[band])
    }
  })

  it('the shopping list holds every ingredient: grams x uses, rounded up to 10 g per food', async () => {
    const week = await compose()
    const expected = new Map<string, number>()
    for (const recipe of recipesOf(week)) {
      for (const ing of recipe.ingredients) expected.set(ing.foodId, (expected.get(ing.foodId) ?? 0) + ing.gramsPerPortion)
    }
    const listed = new Map(buildShoppingList(week, FOODS).flatMap((g) => g.items.map((i) => [i.foodId, i.grams] as const)))
    expect([...listed.keys()].sort()).toEqual([...expected.keys()].sort())
    for (const [foodId, grams] of expected) {
      expect(listed.get(foodId), foodId).toBe(Math.ceil(Math.round(grams * 1e6) / 1e6 / 10) * 10)
    }
  })

  it('the batch sequence cites every food of every recipe, and the groups add up to the step items', async () => {
    const week = await compose()
    const { steps } = buildBatchSequence(week)
    expect(steps.length).toBeGreaterThan(3)
    const cited = new Set(steps.flatMap((s) => s.items.map((i) => i.foodId)))
    for (const recipe of recipesOf(week)) {
      for (const ing of recipe.ingredients) expect(cited.has(ing.foodId), `${recipe.title} : ${ing.foodId}`).toBe(true)
    }
    for (const step of steps) {
      const sums = new Map<string, number>()
      for (const group of step.groups) {
        for (const item of group.items) sums.set(item.foodId, (sums.get(item.foodId) ?? 0) + item.grams)
      }
      for (const item of step.items) {
        const sum = sums.get(item.foodId) ?? 0
        // each group rounds up on its own: never less than the total, and less than one gram per group more
        expect(sum, `${step.id} ${item.foodId}`).toBeGreaterThanOrEqual(item.grams)
        expect(sum, `${step.id} ${item.foodId}`).toBeLessThan(item.grams + step.groups.length)
      }
      expect([...sums.keys()].sort()).toEqual(step.items.map((i) => i.foodId).sort())
      expect(step.groups.map((g) => g.recipeId).length).toBe(new Set(step.groups.map((g) => g.recipeId)).size)
    }
  })

  it('congeler serves exactly the freezer meals, and defrostPlan covers exactly them', async () => {
    const week = await compose()
    const freezer = week.meals.filter((m) => m.storage === 'congelateur')
    expect(freezer.length).toBeGreaterThan(0)
    expect(freezer.length).toBeLessThan(12)
    const key = (m: { day: string; slot: string }) => `${m.day} ${m.slot}`
    const freeze = buildBatchSequence(week).steps.find((s) => s.op === 'congeler')!
    expect(freeze.serves.map(key)).toEqual(freezer.map(key))
    for (const group of freeze.groups) {
      expect(group.storageCounts).toEqual({ frigo: 0, congelateur: group.meals })
    }
    expect(freeze.groups.reduce((sum, g) => sum + g.meals, 0)).toBeGreaterThanOrEqual(freezer.length)

    const plan = defrostPlan(week.meals)
    const planned = plan.flatMap((g) => g.items.map((line) => line.split(' : ')[0].toLowerCase()))
    expect(planned.sort()).toEqual(freezer.map(key).sort())
    for (const group of plan) expect(['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']).toContain(group.day)
  })

  it('portionner groups split every dish between the fridge and the freezer', async () => {
    const week = await compose()
    const portion = buildBatchSequence(week).steps.find((s) => s.op === 'portionner')!
    const total = portion.groups.reduce((sum, g) => sum + g.meals, 0)
    expect(total).toBe(24) // 12 meals x (dish + fruit)
    for (const g of portion.groups) {
      expect(g.storageCounts!.frigo + g.storageCounts!.congelateur).toBe(g.meals)
    }
  })
})
