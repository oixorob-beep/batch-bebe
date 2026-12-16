import { describe, expect, it } from 'vitest'
import { buildShoppingList, shoppingToText } from './shopping'
import type { Aisle, Day, Food, Meal, Recipe, Slot, Week } from './types'

const food = (id: string, name: string, aisle: Aisle, extra: Partial<Food> = {}): Food => ({
  id,
  name,
  category: 'legume',
  seasonMonths: 'all',
  minAgeMonths: 6,
  allergens: [],
  flavorFamily: 'x',
  aisle,
  icon: 'Carrot',
  ...extra,
})

const foods: Food[] = [
  food('carotte', 'Carotte', 'fruits-legumes', { pieceGrams: 80 }),
  food('poire', 'Poire', 'fruits-legumes', { category: 'fruit', pieceGrams: 180 }),
  food('navet', 'Navet', 'fruits-legumes', { pieceGrams: 85 }),
  food('courgette', 'Courgette', 'fruits-legumes', {
    seasonMonths: [6, 7, 8, 9],
    pieceGrams: 250,
    frozenAvailable: true,
  }),
  food('poulet', 'Poulet', 'viandes-poissons', { category: 'viande' }),
  food('yaourt', 'Yaourt nature', 'cremerie', { category: 'laitier' }),
  food('riz', 'Riz', 'epicerie', { category: 'feculent' }),
  food('haricot-vert', 'Haricot vert', 'fruits-legumes', {
    seasonMonths: [6, 7, 8, 9],
    frozenAvailable: true,
  }),
]

const recipe = (
  id: string,
  slot: Recipe['mealSlot'],
  ingredients: Recipe['ingredients'],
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
  steps: [],
})

const days: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const slots: Slot[] = ['midi', 'soir']

/** 12 repas ; `mainFor(i)` et `fruitFor(i)` donnent les recettes du repas i. */
const makeWeek = (
  mainFor: (i: number) => Recipe,
  fruitFor: (i: number) => Recipe,
  mondayISO = '2026-12-14',
): Week => {
  const meals: Meal[] = days.flatMap((day, d) =>
    slots.map((slot, s) => ({
      day,
      slot,
      main: mainFor(d * 2 + s),
      fruit: fruitFor(d * 2 + s),
      storage: 'frigo' as const,
    })),
  )
  return { mondayISO, band: '9-12', meals, checked: [] }
}

const find = (groups: ReturnType<typeof buildShoppingList>, foodId: string) =>
  groups.flatMap((g) => g.items).find((i) => i.foodId === foodId)

describe('buildShoppingList', () => {
  it('sums quantities of the same food across recipes', () => {
    const a = recipe('a', 'midi', [{ foodId: 'carotte', gramsPerPortion: 40 }])
    const b = recipe('b', 'soir', [
      { foodId: 'carotte', gramsPerPortion: 30 },
      { foodId: 'poulet', gramsPerPortion: 20 },
    ])
    const fruit = recipe('f', 'fruit', [{ foodId: 'riz', gramsPerPortion: 10 }])
    // 6 repas avec a (40 g) + 6 repas avec b (30 g) = 240 + 180 = 420 g de carotte.
    const week = makeWeek((i) => (i % 2 === 0 ? a : b), () => fruit)
    const groups = buildShoppingList(week, foods)
    expect(find(groups, 'carotte')?.grams).toBe(420)
    expect(find(groups, 'poulet')?.grams).toBe(120)
  })

  it('counts the fruit recipes of each meal', () => {
    const main = recipe('m', 'midi', [{ foodId: 'poulet', gramsPerPortion: 50 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const week = makeWeek(() => main, () => fruit)
    const groups = buildShoppingList(week, foods)
    expect(find(groups, 'poire')?.grams).toBe(720) // 12 x 60
    expect(find(groups, 'poulet')?.grams).toBe(600) // 12 x 50
  })

  it('groups by aisle in the order fruits-legumes, viandes-poissons, cremerie, epicerie, surgeles', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'riz', gramsPerPortion: 30 },
      { foodId: 'yaourt', gramsPerPortion: 30 },
      { foodId: 'poulet', gramsPerPortion: 30 },
      { foodId: 'carotte', gramsPerPortion: 30 },
      { foodId: 'haricot-vert', gramsPerPortion: 30 },
    ])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const groups = buildShoppingList(
      makeWeek(() => main, () => fruit),
      foods,
    )
    expect(groups.map((g) => g.aisle)).toEqual([
      'fruits-legumes',
      'viandes-poissons',
      'cremerie',
      'epicerie',
      'surgeles',
    ])
    expect(groups.map((g) => g.label)).toEqual([
      'Fruits et légumes',
      'Viandes et poissons',
      'Crémerie',
      'Épicerie',
      'Surgelés',
    ])
    // Dans un rayon, tri par nom.
    expect(groups[0].items.map((i) => i.name)).toEqual(['Carotte', 'Poire'])
  })

  it('omits aisles that have no item', () => {
    const main = recipe('m', 'midi', [{ foodId: 'poulet', gramsPerPortion: 30 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const groups = buildShoppingList(
      makeWeek(() => main, () => fruit),
      foods,
    )
    expect(groups.map((g) => g.aisle)).toEqual(['fruits-legumes', 'viandes-poissons'])
  })

  it('rounds each quantity up to the next 10 g', () => {
    const main = recipe('m', 'midi', [{ foodId: 'poulet', gramsPerPortion: 12 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'riz', gramsPerPortion: 10 }])
    const week = makeWeek(() => main, () => fruit)
    const groups = buildShoppingList(week, foods)
    expect(find(groups, 'poulet')?.grams).toBe(150) // 12 x 12 = 144 -> 150
    expect(find(groups, 'riz')?.grams).toBe(120) // multiple exact de 10 : inchangé
  })

  it('gives pieces when the food has pieceGrams', () => {
    const main = recipe('m', 'midi', [{ foodId: 'poulet', gramsPerPortion: 30 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const week = makeWeek(() => main, () => fruit)
    const groups = buildShoppingList(week, foods)
    const poire = find(groups, 'poire')
    expect(poire?.grams).toBe(720)
    expect(poire?.pieces).toBe(4) // ceil(720 / 180)
    expect(find(groups, 'poulet')?.pieces).toBeUndefined()
  })

  it('computes pieces from the total before rounding', () => {
    const main = recipe('m', 'midi', [{ foodId: 'navet', gramsPerPortion: 6.75 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'riz', gramsPerPortion: 10 }])
    const week = makeWeek(() => main, () => fruit)
    const navet = find(buildShoppingList(week, foods), 'navet')
    expect(navet?.grams).toBe(90) // 12 x 6.75 = 81 -> 90
    expect(navet?.pieces).toBe(1) // ceil(81 / 85) ; depuis les 90 g arrondis, on aurait 2
  })

  it('does not round the sum twice when float noise leaves a total just above a multiple of 10', () => {
    // 0.3 + 7.9 + 1.8 = 10.000000000000002 en flottant : doit rester 10 g, pas 20 g.
    // (couvre aussi le même aliment présent plusieurs fois dans une recette)
    const main = recipe('m', 'midi', [
      { foodId: 'poulet', gramsPerPortion: 0.3 },
      { foodId: 'poulet', gramsPerPortion: 7.9 },
      { foodId: 'poulet', gramsPerPortion: 1.8 },
    ])
    const week = makeWeek(() => main, () => recipe('f', 'fruit', []))
    const oneMeal: Week = { ...week, meals: week.meals.slice(0, 1) }
    expect(find(buildShoppingList(oneMeal, foods), 'poulet')?.grams).toBe(10)
  })

  it('sums a food that appears twice in a recipe and in both main and fruit recipes', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'poire', gramsPerPortion: 10 },
      { foodId: 'poire', gramsPerPortion: 10 },
    ])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const week = makeWeek(() => main, () => fruit)
    expect(find(buildShoppingList(week, foods), 'poire')?.grams).toBe(960) // 12 x (10 + 10 + 60)
  })

  it('handles a week with fewer than 12 meals', () => {
    const main = recipe('m', 'midi', [{ foodId: 'poulet', gramsPerPortion: 50 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const week = makeWeek(() => main, () => fruit)
    const three: Week = { ...week, meals: week.meals.slice(0, 3) }
    const groups = buildShoppingList(three, foods)
    expect(find(groups, 'poulet')?.grams).toBe(150)
    expect(find(groups, 'poire')?.grams).toBe(180)
  })

  it('skips foods whose total is zero or negative', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'poulet', gramsPerPortion: 0 },
      { foodId: 'riz', gramsPerPortion: -5 },
      { foodId: 'carotte', gramsPerPortion: 10 },
    ])
    const groups = buildShoppingList(
      makeWeek(() => main, () => recipe('f', 'fruit', [])),
      foods,
    )
    expect(groups.flatMap((g) => g.items).map((i) => i.foodId)).toEqual(['carotte'])
  })

  it('never gives pieces for frozen items, even when the food has pieceGrams', () => {
    const main = recipe('m', 'midi', [{ foodId: 'courgette', gramsPerPortion: 20 }])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    // Décembre : la courgette (pieceGrams 250) est hors saison, achetée surgelée au poids.
    const winter = buildShoppingList(
      makeWeek(() => main, () => fruit, '2026-12-14'),
      foods,
    )
    const frozen = find(winter, 'courgette')
    expect(frozen).toEqual({ foodId: 'courgette', name: 'Courgette', grams: 240, frozen: true })
    expect(frozen && 'pieces' in frozen).toBe(false)
    expect(shoppingToText(winter)).toContain('- Courgette : 240 g (surgelé)')

    // Juillet : en saison, fraîche, avec ses pièces.
    const summer = find(buildShoppingList(makeWeek(() => main, () => fruit, '2026-07-06'), foods), 'courgette')
    expect(summer).toEqual({ foodId: 'courgette', name: 'Courgette', grams: 240, pieces: 1, frozen: false })
  })

  it('marks out-of-season frozen substitutes as frozen and files them under surgeles', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'haricot-vert', gramsPerPortion: 50 },
      { foodId: 'carotte', gramsPerPortion: 20 },
    ])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    // Décembre : le haricot vert est hors saison mais disponible surgelé.
    const winter = buildShoppingList(
      makeWeek(() => main, () => fruit, '2026-12-14'),
      foods,
    )
    const surgeles = winter.find((g) => g.aisle === 'surgeles')
    expect(surgeles?.items).toEqual([
      { foodId: 'haricot-vert', name: 'Haricot vert', grams: 600, frozen: true },
    ])
    expect(winter.find((g) => g.aisle === 'fruits-legumes')?.items.some((i) => i.foodId === 'haricot-vert')).toBe(
      false,
    )
    expect(find(winter, 'carotte')?.frozen).toBe(false)

    // Juillet : en saison, donc frais, au rayon fruits et légumes.
    const summer = buildShoppingList(
      makeWeek(() => main, () => fruit, '2026-07-06'),
      foods,
    )
    expect(summer.find((g) => g.aisle === 'surgeles')).toBeUndefined()
    expect(find(summer, 'haricot-vert')?.frozen).toBe(false)
  })

  it('skips unknown food ids without throwing', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'inconnu', gramsPerPortion: 50 },
      { foodId: 'poulet', gramsPerPortion: 10 },
    ])
    const fruit = recipe('f', 'fruit', [])
    const groups = buildShoppingList(
      makeWeek(() => main, () => fruit),
      foods,
    )
    expect(groups.flatMap((g) => g.items).map((i) => i.foodId)).toEqual(['poulet'])
  })

  it('returns no group for an empty week and leaves week.checked untouched', () => {
    const week: Week = { mondayISO: '2026-12-14', band: '9-12', meals: [], checked: ['carotte'] }
    expect(buildShoppingList(week, foods)).toEqual([])
    expect(week.checked).toEqual(['carotte'])
  })
})

describe('shoppingToText', () => {
  it('prints one line per item under its aisle label', () => {
    const main = recipe('m', 'midi', [
      { foodId: 'poulet', gramsPerPortion: 30 },
      { foodId: 'haricot-vert', gramsPerPortion: 50 },
    ])
    const fruit = recipe('f', 'fruit', [{ foodId: 'poire', gramsPerPortion: 60 }])
    const groups = buildShoppingList(
      makeWeek(() => main, () => fruit),
      foods,
    )
    expect(shoppingToText(groups)).toBe(
      [
        'Fruits et légumes',
        '- Poire : 4 (≈ 720 g)',
        '',
        'Viandes et poissons',
        '- Poulet : 360 g',
        '',
        'Surgelés',
        '- Haricot vert : 600 g (surgelé)',
      ].join('\n'),
    )
  })

  it('returns an empty string for no group', () => {
    expect(shoppingToText([])).toBe('')
  })
})
