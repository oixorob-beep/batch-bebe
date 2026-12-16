import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import type { Food, Recipe } from './types'
import { validateRecipe } from './validate'

// Plausibility on the REAL reference data: ordinary baby recipes must pass (band 12-24 so that
// minimum ages do not interfere; amounts inside the real ranges; each case in a month where all its foods are in season).
const BAND = '12-24' as const

const recipe = (ids: [string, number][]): Recipe => ({
  id: 'r',
  title: 'Test',
  origin: 'generee',
  mealSlot: 'midi',
  minAgeMonths: 12,
  maxAgeMonths: 24,
  ingredients: ids.map(([foodId, gramsPerPortion]) => ({ foodId, gramsPerPortion })),
  portions: 4,
  textures: { [BAND]: 'morceaux' },
  freezable: true,
  steps: [],
})

const check = (ids: [string, number][], month: number, foods: Food[] = FOODS) =>
  validateRecipe(recipe(ids), { band: BAND, month, foods, allowFrozen: false })

describe('validateRecipe on real data: plausible recipes are accepted', () => {
  const cases: [string, [string, number][], number][] = [
    ['carotte + pomme de terre + poulet + huile d\'olive', [['carotte', 80], ['pomme-de-terre', 70], ['poulet', 8], ['huile-olive', 5]], 10],
    ['poireau + pomme de terre + oeuf', [['poireau', 80], ['pomme-de-terre', 70], ['oeuf', 8]], 10],
    ['butternut + cabillaud + riz', [['butternut', 80], ['cabillaud', 8], ['riz', 70]], 10],
    ['lentille corail + carotte', [['lentille-corail', 40], ['carotte', 80]], 10],
    ['epinard + boeuf + riz', [['epinard', 80], ['boeuf', 8], ['riz', 70]], 10],
    ['brocoli + poulet', [['brocoli', 80], ['poulet', 8]], 10],
    ['tomate + mozzarella + pates', [['tomate', 80], ['mozzarella', 70], ['pates', 70]], 7],
    ['pomme + poire', [['pomme', 60], ['poire', 60]], 10],
    ['carotte + pomme', [['carotte', 70], ['pomme', 60]], 10],
    ['legumes + huile + herbes', [['courgette', 80], ['huile-olive', 5], ['basilic', 1], ['cannelle', 1]], 7],
    ['pomme + yaourt', [['pomme', 60], ['yaourt-nature', 80]], 10],
  ]
  for (const [name, ids, month] of cases) {
    it(name, () => {
      expect(check(ids, month)).toEqual([])
    })
  }
})

describe('validateRecipe on real data: implausible combinations are refused', () => {
  const chocolate: Food = {
    id: 'chocolat', name: 'Chocolat', category: 'autre', seasonMonths: 'all', minAgeMonths: 6,
    allergens: [], flavorFamily: 'dessert', aisle: 'epicerie', icon: 'Candy',
  }
  const foods = [...FOODS, chocolate]
  it('carotte + chocolate-type food', () => {
    expect(check([['carotte', 80], ['chocolat', 10]], 10, foods).map((v) => v.code)).toContain('PAIRING')
  })
  it('miel + poisson', () => {
    expect(check([['miel', 5], ['cabillaud', 8]], 10).map((v) => v.code)).toContain('PAIRING')
  })
  it('fruit + viande, fruit + poisson', () => {
    expect(check([['pomme', 60], ['poulet', 8]], 10).map((v) => v.code)).toContain('PAIRING')
    expect(check([['pomme', 60], ['cabillaud', 8]], 10).map((v) => v.code)).toContain('PAIRING')
  })
  it('two animal proteins, chou + saumon', () => {
    expect(check([['poulet', 5], ['boeuf', 5]], 10).map((v) => v.code)).toContain('PAIRING')
    expect(check([['brocoli', 80], ['saumon', 8]], 10).map((v) => v.code)).toContain('PAIRING')
  })
})
