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
