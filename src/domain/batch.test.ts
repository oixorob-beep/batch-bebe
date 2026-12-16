import { describe, expect, it } from 'vitest'
import { OPERATION_ORDER, OPERATION_TITLES, buildBatchSequence } from './batch'
import type { Day, Meal, Operation, Recipe, RecipeStep, Slot, Week } from './types'

const step = (
  op: Operation,
  minutes: number,
  foodIds: string[] = [],
  note = '',
): RecipeStep => ({ op, foodIds, minutes, note })

const recipe = (
  id: string,
  slot: Recipe['mealSlot'],
  ingredients: Recipe['ingredients'],
  steps: RecipeStep[],
): Recipe => ({
  id,
  title: id,
  origin: 'generee',
  mealSlot: slot,
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients,
  portions: 4,
  textures: {},
  freezable: true,
  steps,
})

const days: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const slots: Slot[] = ['midi', 'soir']

const makeWeek = (
  mainFor: (i: number) => Recipe,
  fruitFor: (i: number) => Recipe,
  storageFor: (i: number) => Meal['storage'] = () => 'frigo',
): Week => ({
  mondayISO: '2026-12-14',
  band: '9-12',
  meals: days.flatMap((day, d) =>
    slots.map((slot, s) => ({
      day,
      slot,
      main: mainFor(d * 2 + s),
      fruit: fruitFor(d * 2 + s),
      storage: storageFor(d * 2 + s),
    })),
  ),
  checked: [],
})

const emptyFruit = recipe('fruit-nu', 'fruit', [], [])

describe('buildBatchSequence', () => {
  it('creates one step per operation present, in OPERATION_ORDER', () => {
    const r = recipe(
      'r',
      'midi',
      [{ foodId: 'carotte', gramsPerPortion: 50 }],
      [
        step('congeler', 5),
        step('mixer', 3, ['carotte']),
        step('preparer', 10, ['carotte']),
        step('vapeur', 20, ['carotte']),
        step('portionner', 5),
      ],
    )
    const { steps } = buildBatchSequence(makeWeek(() => r, () => emptyFruit, () => 'congelateur'))
    expect(steps.map((s) => s.op)).toEqual(['preparer', 'vapeur', 'mixer', 'portionner', 'congeler'])
    expect(steps.map((s) => s.id)).toEqual(steps.map((s) => s.op))
    expect(steps.map((s) => s.title)).toEqual(steps.map((s) => OPERATION_TITLES[s.op]))
    expect(OPERATION_ORDER).toEqual([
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
    ])
    expect(OPERATION_TITLES.vapeur).toBe('Cuire à la vapeur')
    expect(OPERATION_TITLES.mixer).toBe('Mixer')
    expect(OPERATION_TITLES.ecraser).toBe('Écraser')
  })

  it('merges all steam steps of the week into one step', () => {
    const a = recipe('a', 'midi', [{ foodId: 'carotte', gramsPerPortion: 40 }], [step('vapeur', 15, ['carotte'])])
    const b = recipe('b', 'soir', [{ foodId: 'navet', gramsPerPortion: 30 }], [step('vapeur', 10, ['navet'])])
    const week = makeWeek((i) => (i % 2 === 0 ? a : b), () => emptyFruit)
    const steams = buildBatchSequence(week).steps.filter((s) => s.op === 'vapeur')
    expect(steams).toHaveLength(1)
    expect(steams[0].items.map((i) => i.foodId)).toEqual(['carotte', 'navet'])
  })

  it('step minutes is the longest member', () => {
    const a = recipe('a', 'midi', [], [step('vapeur', 15)])
    const b = recipe('b', 'soir', [], [step('vapeur', 25)])
    const fruit = recipe('f', 'fruit', [], [step('vapeur', 5)])
    const week = makeWeek((i) => (i % 2 === 0 ? a : b), () => fruit)
    expect(buildBatchSequence(week).steps[0].minutes).toBe(25)
  })

  it('rounds fractional minutes up to integers (and the total is the sum of the rounded steps)', () => {
    const a = recipe('a', 'midi', [], [step('preparer', 10.2), step('vapeur', 14.0000000001), step('mixer', 4.5)])
    const week = makeWeek(() => a, () => emptyFruit)
    const result = buildBatchSequence(week)
    expect(result.steps.map((s) => s.minutes)).toEqual([11, 14, 5])
    expect(result.totalMinutes).toBe(30)
    expect(Number.isInteger(result.totalMinutes)).toBe(true)
  })

  it('totalMinutes is the sum of step minutes', () => {
    const a = recipe('a', 'midi', [], [step('preparer', 10), step('vapeur', 20), step('mixer', 5)])
    const b = recipe('b', 'soir', [], [step('vapeur', 30), step('portionner', 7)])
    const week = makeWeek((i) => (i % 2 === 0 ? a : b), () => emptyFruit)
    const result = buildBatchSequence(week)
    expect(result.steps.map((s) => s.minutes)).toEqual([10, 30, 5, 7])
    expect(result.totalMinutes).toBe(52)
  })

  it('serves lists every meal whose recipes use the step', () => {
    const a = recipe('a', 'midi', [], [step('four', 30)])
    const b = recipe('b', 'soir', [], [step('vapeur', 10)])
    const fruitFour = recipe('f', 'fruit', [], [step('four', 20)])
    // repas 0 : a (four) ; repas 1 : b ; repas 4 (mercredi midi) : fruit au four ; reste : b
    const week = makeWeek(
      (i) => (i === 0 ? a : b),
      (i) => (i === 4 ? fruitFour : emptyFruit),
    )
    const steps = buildBatchSequence(week).steps
    const four = steps.find((s) => s.op === 'four')!
    expect(four.serves).toEqual([
      { day: 'lundi', slot: 'midi' },
      { day: 'mercredi', slot: 'midi' },
    ])
    const vapeur = steps.find((s) => s.op === 'vapeur')!
    expect(vapeur.serves).toHaveLength(11)
    expect(vapeur.serves[0]).toEqual({ day: 'lundi', slot: 'soir' })
    expect(vapeur.serves[10]).toEqual({ day: 'samedi', slot: 'soir' })
  })

  it('items add up grams across meals', () => {
    const a = recipe(
      'a',
      'midi',
      [
        { foodId: 'carotte', gramsPerPortion: 40 },
        { foodId: 'poulet', gramsPerPortion: 30 },
      ],
      [step('vapeur', 15, ['carotte'])],
    )
    const b = recipe('b', 'soir', [{ foodId: 'carotte', gramsPerPortion: 25.2 }], [step('vapeur', 10, ['carotte', 'navet'])])
    // a sur 3 repas, b sur 3 repas, le reste en recette sans étape
    const none = recipe('n', 'midi', [], [])
    const week = makeWeek((i) => (i < 3 ? a : i < 6 ? b : none), () => emptyFruit)
    const vapeur = buildBatchSequence(week).steps[0]
    // carotte : 40 x 3 + 25.2 x 3 = 195.6 -> 196 ; navet absent des ingrédients -> 0 -> écarté
    expect(vapeur.items).toEqual([{ foodId: 'carotte', grams: 196 }])
  })

  it('counts a recipe used by several meals once for minutes and notes, and scales items by meals', () => {
    const a = recipe('a', 'midi', [{ foodId: 'carotte', gramsPerPortion: 10 }], [step('vapeur', 12, ['carotte'], 'Sans sel')])
    const week = makeWeek(() => a, () => emptyFruit)
    const vapeur = buildBatchSequence(week).steps[0]
    expect(vapeur.minutes).toBe(12)
    expect(vapeur.notes).toEqual(['Sans sel'])
    expect(vapeur.items).toEqual([{ foodId: 'carotte', grams: 120 }])
    expect(buildBatchSequence(week).totalMinutes).toBe(12)
  })

  it('collects distinct non-empty notes in first-seen order', () => {
    const a = recipe('a', 'midi', [], [step('four', 20, [], 'Préchauffer à 180')])
    const b = recipe('b', 'soir', [], [step('four', 25, [], ''), step('four', 10, [], 'Retourner')])
    const c = recipe('c', 'soir', [], [step('four', 15, [], 'Préchauffer à 180')])
    const week = makeWeek((i) => [a, b, c][i % 3], () => emptyFruit)
    expect(buildBatchSequence(week).steps[0].notes).toEqual(['Préchauffer à 180', 'Retourner'])
  })

  it('gives no items for steps without foodIds', () => {
    const a = recipe('a', 'midi', [{ foodId: 'carotte', gramsPerPortion: 10 }], [step('portionner', 5)])
    expect(buildBatchSequence(makeWeek(() => a, () => emptyFruit)).steps[0].items).toEqual([])
  })

  it('sorts items by foodId', () => {
    const a = recipe(
      'a',
      'midi',
      [
        { foodId: 'riz', gramsPerPortion: 10 },
        { foodId: 'carotte', gramsPerPortion: 10 },
      ],
      [step('casserole', 10, ['riz', 'carotte'])],
    )
    const items = buildBatchSequence(makeWeek(() => a, () => emptyFruit)).steps[0].items
    expect(items.map((i) => i.foodId)).toEqual(['carotte', 'riz'])
  })

  it('step ids are stable between two calls', () => {
    const a = recipe('a', 'midi', [], [step('vapeur', 10), step('mixer', 5)])
    const week = makeWeek(() => a, () => emptyFruit)
    expect(buildBatchSequence(week).steps.map((s) => s.id)).toEqual(
      buildBatchSequence(week).steps.map((s) => s.id),
    )
  })

  it('a week with no oven step has no oven step', () => {
    const a = recipe('a', 'midi', [], [step('vapeur', 10)])
    const { steps } = buildBatchSequence(makeWeek(() => a, () => emptyFruit))
    expect(steps.some((s) => s.op === 'four')).toBe(false)
  })

  it('ignores the freeze step of fridge meals', () => {
    const a = recipe('a', 'midi', [{ foodId: 'carotte', gramsPerPortion: 10 }], [step('vapeur', 10), step('congeler', 8, [], 'Étiqueter')])
    const frigoOnly = buildBatchSequence(makeWeek(() => a, () => emptyFruit))
    expect(frigoOnly.steps.some((s) => s.op === 'congeler')).toBe(false)
    expect(frigoOnly.totalMinutes).toBe(10)

    // seuls les repas 0 et 1 sont au congélateur
    const mixed = buildBatchSequence(
      makeWeek(() => a, () => emptyFruit, (i) => (i < 2 ? 'congelateur' : 'frigo')),
    )
    const freeze = mixed.steps.find((s) => s.op === 'congeler')!
    expect(freeze.serves).toEqual([
      { day: 'lundi', slot: 'midi' },
      { day: 'lundi', slot: 'soir' },
    ])
    expect(freeze.minutes).toBe(8)
    expect(freeze.notes).toEqual(['Étiqueter'])
  })

  it('returns an empty sequence for an empty week', () => {
    const empty: Week = { mondayISO: '2026-12-14', band: '9-12', meals: [], checked: [] }
    expect(buildBatchSequence(empty)).toEqual({ steps: [], totalMinutes: 0 })
  })
})

describe('buildBatchSequence: groups per recipe', () => {
  const a = recipe(
    'a',
    'midi',
    [
      { foodId: 'carotte', gramsPerPortion: 40 },
      { foodId: 'poulet', gramsPerPortion: 5 },
    ],
    [step('vapeur', 15, ['carotte'], 'Sans sel'), step('portionner', 5, [], 'Étiqueter')],
  )
  const b = recipe(
    'b',
    'soir',
    [
      { foodId: 'carotte', gramsPerPortion: 25 },
      { foodId: 'navet', gramsPerPortion: 30 },
    ],
    [step('vapeur', 10, ['carotte', 'navet'], 'Couvrir'), step('portionner', 5)],
  )
  const fruit = recipe('f', 'fruit', [{ foodId: 'pomme', gramsPerPortion: 50 }], [step('vapeur', 8, ['pomme']), step('portionner', 3)])

  // a at the first 4 meals, b at the others; the same fruit everywhere
  const week = (storageFor: (i: number) => Meal['storage'] = () => 'frigo') =>
    makeWeek((i) => (i < 4 ? a : b), () => fruit, storageFor)

  it('has one group per recipe with a member step in the operation, in week order', () => {
    const vapeur = buildBatchSequence(week()).steps.find((s) => s.op === 'vapeur')!
    expect(vapeur.groups.map((g) => g.recipeId)).toEqual(['a', 'f', 'b'])
    expect(vapeur.groups.map((g) => g.title)).toEqual(['a', 'f', 'b'])
  })

  it('scales each group by the number of meals using the recipe, for the step foods only', () => {
    const vapeur = buildBatchSequence(week()).steps.find((s) => s.op === 'vapeur')!
    const [ga, gf, gb] = vapeur.groups
    expect(ga.meals).toBe(4)
    expect(ga.items).toEqual([{ foodId: 'carotte', grams: 160 }]) // poulet is not cited by the step
    expect(gf.meals).toBe(12)
    expect(gf.items).toEqual([{ foodId: 'pomme', grams: 600 }])
    expect(gb.meals).toBe(8)
    expect(gb.items).toEqual([{ foodId: 'carotte', grams: 200 }, { foodId: 'navet', grams: 240 }])
  })

  it('groups add up to the items of the step (integer grams)', () => {
    for (const step of buildBatchSequence(week()).steps) {
      const sum = new Map<string, number>()
      for (const g of step.groups) for (const i of g.items) sum.set(i.foodId, (sum.get(i.foodId) ?? 0) + i.grams)
      expect([...sum].sort()).toEqual(step.items.map((i) => [i.foodId, i.grams]).sort())
    }
  })

  it('serves lists the meals of the recipe in week order, and the top-level fields are unchanged', () => {
    const result = buildBatchSequence(week())
    const vapeur = result.steps.find((s) => s.op === 'vapeur')!
    expect(vapeur.groups[0].serves).toEqual([
      { day: 'lundi', slot: 'midi' },
      { day: 'lundi', slot: 'soir' },
      { day: 'mardi', slot: 'midi' },
      { day: 'mardi', slot: 'soir' },
    ])
    expect(vapeur.groups[2].serves[0]).toEqual({ day: 'mercredi', slot: 'midi' })
    expect(vapeur.serves).toHaveLength(12)
    expect(vapeur.minutes).toBe(15)
    expect(vapeur.notes).toEqual(['Sans sel', 'Couvrir'])
    expect(vapeur.items.find((i) => i.foodId === 'carotte')?.grams).toBe(360)
  })

  it('notes are the distinct non-empty notes of the recipe itself', () => {
    const vapeur = buildBatchSequence(week()).steps.find((s) => s.op === 'vapeur')!
    expect(vapeur.groups[0].notes).toEqual(['Sans sel'])
    expect(vapeur.groups[1].notes).toEqual([])
    expect(vapeur.groups[2].notes).toEqual(['Couvrir'])
    const twice = recipe('t', 'midi', [], [step('four', 5, [], 'Retourner'), step('four', 5, [], 'Retourner'), step('four', 5, [], '')])
    const four = buildBatchSequence(makeWeek(() => twice, () => emptyFruit)).steps[0]
    expect(four.groups[0].notes).toEqual(['Retourner'])
  })

  it('portionner groups carry the number of portions going to the fridge and to the freezer', () => {
    // meals 0, 1 and 8 are freezer meals; a is used by meals 0-3, b by the rest
    const result = buildBatchSequence(week((i) => (i === 0 || i === 1 || i === 8 ? 'congelateur' : 'frigo')))
    const portion = result.steps.find((s) => s.op === 'portionner')!
    const byId = Object.fromEntries(portion.groups.map((g) => [g.recipeId, g]))
    expect(byId.a.meals).toBe(4)
    expect(byId.a.storageCounts).toEqual({ frigo: 2, congelateur: 2 })
    expect(byId.b.storageCounts).toEqual({ frigo: 7, congelateur: 1 })
    expect(byId.b.meals).toBe(8)
    expect(byId.f.storageCounts).toEqual({ frigo: 9, congelateur: 3 })
    for (const g of portion.groups) expect(g.storageCounts!.frigo + g.storageCounts!.congelateur).toBe(g.meals)
  })

  it('other operations have no storageCounts', () => {
    const vapeur = buildBatchSequence(week()).steps.find((s) => s.op === 'vapeur')!
    for (const g of vapeur.groups) expect(g.storageCounts).toBeUndefined()
  })

  it('congeler groups only count the freezer meals', () => {
    const c = recipe('c', 'midi', [{ foodId: 'carotte', gramsPerPortion: 10 }], [step('vapeur', 5, ['carotte']), step('congeler', 8, ['carotte'], 'Étiqueter')])
    const result = buildBatchSequence(makeWeek(() => c, () => emptyFruit, (i) => (i < 3 ? 'congelateur' : 'frigo')))
    const freeze = result.steps.find((s) => s.op === 'congeler')!
    expect(freeze.groups).toHaveLength(1)
    expect(freeze.groups[0].meals).toBe(3)
    expect(freeze.groups[0].storageCounts).toEqual({ frigo: 0, congelateur: 3 })
    expect(freeze.groups[0].items).toEqual([{ foodId: 'carotte', grams: 30 }])
    expect(freeze.groups[0].serves).toEqual([
      { day: 'lundi', slot: 'midi' },
      { day: 'lundi', slot: 'soir' },
      { day: 'mardi', slot: 'midi' },
    ])
    // while vapeur counts all 12 meals
    expect(result.steps.find((s) => s.op === 'vapeur')!.groups[0].meals).toBe(12)
  })

  it('a recipe without a step for the operation has no group in it', () => {
    const onlyA = recipe('x', 'midi', [], [step('four', 20)])
    const result = buildBatchSequence(makeWeek((i) => (i === 0 ? onlyA : a), () => emptyFruit))
    const four = result.steps.find((s) => s.op === 'four')!
    expect(four.groups.map((g) => g.recipeId)).toEqual(['x'])
  })
})

