import { describe, expect, it } from 'vitest'
import type { Food, Recipe } from './types'
import { validateRecipe, type ValidationContext } from './validate'

const mk = (over: Partial<Food> & Pick<Food, 'id'>): Food => ({
  name: over.id,
  category: 'legume',
  seasonMonths: 'all',
  minAgeMonths: 6,
  allergens: [],
  flavorFamily: 'legume-doux',
  aisle: 'fruits-legumes',
  icon: 'Carrot',
  ...over,
})

const carrot = mk({ id: 'carrot', flavorFamily: 'racine' })
const potato = mk({ id: 'potato', category: 'feculent', flavorFamily: 'feculent-neutre' })
const chicken = mk({ id: 'chicken', category: 'viande', flavorFamily: 'volaille', aisle: 'viandes-poissons' })
const beef = mk({ id: 'beef', category: 'viande', flavorFamily: 'viande-rouge', aisle: 'viandes-poissons' })
const chocolate = mk({ id: 'chocolate', category: 'autre', flavorFamily: 'chocolat', aisle: 'epicerie' })
const honey = mk({ id: 'honey', category: 'autre', flavorFamily: 'sucrant', minAgeMonths: 12, aisle: 'epicerie' })
const salt = mk({ id: 'salt', category: 'autre', flavorFamily: 'assaisonnement', neverAdded: true, aisle: 'epicerie' })
const summerZucchini = mk({ id: 'zucchini', seasonMonths: [6, 7, 8, 9], frozenAvailable: true })
const summerPepper = mk({ id: 'pepper', seasonMonths: [6, 7, 8, 9], flavorFamily: 'solanacee' })
const peanutOil = mk({ id: 'peanut-oil', category: 'matiere-grasse', flavorFamily: 'matiere-grasse', allergens: ['arachide'] })
const apple = mk({ id: 'apple', category: 'fruit', flavorFamily: 'fruit-doux' })
const pear = mk({ id: 'pear', category: 'fruit', flavorFamily: 'fruit-doux' })
const lemon = mk({ id: 'lemon', category: 'fruit', flavorFamily: 'fruit-acide' })
const cabbage = mk({ id: 'cabbage', flavorFamily: 'chou' })

const FOODS = [
  carrot, potato, chicken, beef, chocolate, honey, salt, summerZucchini,
  summerPepper, peanutOil, apple, pear, lemon, cabbage,
]

const recipe = (
  ingredients: Recipe['ingredients'],
  over: Partial<Recipe> = {},
): Recipe => ({
  id: 'r1',
  title: 'Test',
  origin: 'generee',
  mealSlot: 'midi',
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients,
  portions: 4,
  textures: { '6-8': 'lisse', '9-12': 'ecrase', '12-24': 'morceaux', '24-36': 'morceaux' },
  freezable: true,
  steps: [],
  ...over,
})

const ctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  band: '6-8',
  month: 12,
  foods: FOODS,
  allowFrozen: false,
  ...over,
})

const codes = (r: Recipe, c: ValidationContext = ctx()) => validateRecipe(r, c).map((v) => v.code)

describe('validateRecipe', () => {
  it('accepts a valid recipe', () => {
    const r = recipe([
      { foodId: 'carrot', gramsPerPortion: 80 },
      { foodId: 'potato', gramsPerPortion: 40 },
      { foodId: 'chicken', gramsPerPortion: 4 },
    ])
    expect(validateRecipe(r, ctx())).toEqual([])
  })

  it('rejects carrot with chocolate', () => {
    const v = validateRecipe(
      recipe([
        { foodId: 'carrot', gramsPerPortion: 80 },
        { foodId: 'chocolate', gramsPerPortion: 10 },
      ]),
      ctx(),
    )
    expect(v.map((x) => x.code)).toContain('PAIRING')
  })

  it('rejects forbidden pairs in both directions (one animal protein per dish)', () => {
    expect(codes(recipe([{ foodId: 'chicken', gramsPerPortion: 4 }, { foodId: 'beef', gramsPerPortion: 4 }]))).toContain('PAIRING')
    expect(codes(recipe([{ foodId: 'beef', gramsPerPortion: 4 }, { foodId: 'chicken', gramsPerPortion: 4 }]))).toContain('PAIRING')
    expect(codes(recipe([{ foodId: 'cabbage', gramsPerPortion: 80 }, { foodId: 'lemon', gramsPerPortion: 50 }]))).toContain('PAIRING')
  })

  it('accepts same-family pairs and symmetric compatible pairs', () => {
    expect(codes(recipe([{ foodId: 'apple', gramsPerPortion: 60 }, { foodId: 'pear', gramsPerPortion: 60 }]))).toEqual([])
    // carrot (racine) lists potato's family; potato's family lists racine: symmetric either way
    expect(codes(recipe([{ foodId: 'potato', gramsPerPortion: 40 }, { foodId: 'carrot', gramsPerPortion: 80 }]))).toEqual([])
  })

  it('rejects honey at band 6-8', () => {
    const v = validateRecipe(
      recipe([{ foodId: 'honey', gramsPerPortion: 5 }]),
      ctx({ band: '6-8' }),
    )
    expect(v.map((x) => x.code)).toContain('AGE_MIN')
    expect(v.find((x) => x.code === 'AGE_MIN')?.foodId).toBe('honey')
  })

  it('accepts honey at band 12-24', () => {
    expect(codes(recipe([{ foodId: 'honey', gramsPerPortion: 5 }]), ctx({ band: '12-24' }))).not.toContain('AGE_MIN')
  })

  it('rejects added salt (and does not add pairing noise)', () => {
    const c = codes(
      recipe([
        { foodId: 'carrot', gramsPerPortion: 80 },
        { foodId: 'salt', gramsPerPortion: 1 },
      ]),
    )
    expect(c).toContain('SALT_SUGAR')
    expect(c).not.toContain('PAIRING')
  })

  it('rejects an out-of-season vegetable', () => {
    const v = validateRecipe(recipe([{ foodId: 'zucchini', gramsPerPortion: 80 }]), ctx({ month: 12 }))
    expect(v.map((x) => x.code)).toContain('OUT_OF_SEASON')
  })

  it('accepts the same vegetable when allowFrozen and frozenAvailable', () => {
    expect(
      validateRecipe(recipe([{ foodId: 'zucchini', gramsPerPortion: 80 }]), ctx({ month: 12, allowFrozen: true })),
    ).toEqual([])
  })

  it('still rejects out-of-season when allowFrozen but no frozen version', () => {
    expect(codes(recipe([{ foodId: 'pepper', gramsPerPortion: 80 }]), ctx({ month: 12, allowFrozen: true }))).toContain('OUT_OF_SEASON')
  })

  it('accepts an in-season vegetable', () => {
    expect(codes(recipe([{ foodId: 'zucchini', gramsPerPortion: 80 }]), ctx({ month: 7 }))).toEqual([])
  })

  it('rejects 400 g of carrot per portion at 6-8', () => {
    expect(codes(recipe([{ foodId: 'carrot', gramsPerPortion: 400 }]))).toContain('QUANTITY')
  })

  it('rejects too small an amount, and checks fruit compotes', () => {
    expect(codes(recipe([{ foodId: 'carrot', gramsPerPortion: 1 }]))).toContain('QUANTITY')
    expect(codes(recipe([{ foodId: 'apple', gramsPerPortion: 500 }], { mealSlot: 'fruit' }))).toContain('QUANTITY')
  })

  it('skips quantity for categories without a range', () => {
    expect(codes(recipe([{ foodId: 'chocolate', gramsPerPortion: 900 }]))).not.toContain('QUANTITY')
  })

  it('rejects a texture not allowed for the band', () => {
    const r = recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { textures: { '6-8': 'morceaux' } })
    expect(codes(r)).toContain('TEXTURE')
  })

  it('rejects a recipe with no texture entry for the band', () => {
    const r = recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { textures: {} })
    expect(codes(r)).toContain('TEXTURE')
  })

  it('rejects an unknown foodId', () => {
    const v = validateRecipe(recipe([{ foodId: 'ghost', gramsPerPortion: 80 }]), ctx())
    expect(v.map((x) => x.code)).toContain('UNKNOWN_FOOD')
    expect(v.find((x) => x.code === 'UNKNOWN_FOOD')?.foodId).toBe('ghost')
  })

  it('rejects excluded allergens', () => {
    const r = recipe([{ foodId: 'peanut-oil', gramsPerPortion: 3 }])
    expect(codes(r, ctx({ excludedAllergens: ['arachide'] }))).toContain('ALLERGEN')
    expect(codes(r, ctx())).not.toContain('ALLERGEN')
  })

  it('collects every violation, not only the first', () => {
    const r = recipe(
      [
        { foodId: 'honey', gramsPerPortion: 5 },
        { foodId: 'zucchini', gramsPerPortion: 400 },
        { foodId: 'ghost', gramsPerPortion: 1 },
      ],
      { textures: {} },
    )
    const c = codes(r, ctx({ month: 12 }))
    for (const code of ['AGE_MIN', 'OUT_OF_SEASON', 'QUANTITY', 'UNKNOWN_FOOD', 'TEXTURE']) {
      expect(c).toContain(code)
    }
  })
})
