import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import { realRecipe } from '../test/realRecipes'
import type { Food, RecipeStep } from './types'
import { validateRecipe } from './validate'

// Plausibility on the REAL reference data: ordinary baby recipes must pass (band 12-24 so that
// minimum ages do not interfere; amounts inside the real ranges; each case in a month where all its foods are in season).
const BAND = '12-24' as const

const check = (ids: [string, number][], month: number, foods: Food[] = FOODS) =>
  validateRecipe(realRecipe(ids), { band: BAND, month, foods, allowFrozen: false })

describe('validateRecipe on real data: plausible recipes are accepted', () => {
  const cases: [string, [string, number][], number][] = [
    ['carotte + pomme de terre + poulet + huile d\'olive', [['carotte', 80], ['pomme-de-terre', 70], ['poulet', 8], ['huile-olive', 5]], 10],
    ['poireau + pomme de terre + oeuf', [['poireau', 80], ['pomme-de-terre', 70], ['oeuf', 8]], 10],
    ['butternut + cabillaud + riz', [['butternut', 80], ['cabillaud', 8], ['riz', 70]], 10],
    ['lentille corail + carotte', [['lentille-corail', 40], ['carotte', 80]], 10],
    ['epinard + boeuf + riz', [['epinard', 80], ['boeuf', 8], ['riz', 70]], 10],
    ['brocoli + poulet', [['brocoli', 80], ['poulet', 8]], 10],
    ['tomate + mozzarella + pates', [['tomate', 80], ['mozzarella', 70], ['pates', 70]], 7],
    ['pomme + poire', [['pomme', 40], ['poire', 40]], 10],
    ['carotte + pomme', [['carotte', 70], ['pomme', 60]], 10],
    ['legumes + huile + herbes', [['courgette', 80], ['huile-olive', 5], ['basilic', 1], ['cannelle', 1]], 7],
    ['pomme + yaourt', [['pomme', 50], ['yaourt-nature', 80]], 10],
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
  it('miel (sucre ajouté) + poisson', () => {
    expect(check([['miel', 5], ['cabillaud', 8]], 10).map((v) => v.code)).toContain('SALT_SUGAR')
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

describe('validateRecipe on real data: choking, textures and quantities', () => {
  const run = (
    ids: [string, number][],
    opts: Parameters<typeof realRecipe>[1] = {},
    month = 9,
    band: '6-8' | '9-12' | '12-24' | '24-36' = opts.band ?? BAND,
  ) => validateRecipe(realRecipe(ids, { band, ...opts }), { band, month, foods: FOODS, allowFrozen: false }).map((v) => v.code)

  it('refuses whole blueberries in pieces at 9-12 months', () => {
    expect(run([['myrtille', 50]], { band: '9-12', slot: 'fruit', steps: [{ op: 'preparer', foodIds: ['myrtille'], minutes: 5, note: 'Laver.' }] }, 7)).toContain('CHOKING')
  })

  it('refuses raw apple pieces without a cooking step, accepts the same apple cooked', () => {
    const raw: RecipeStep[] = [{ op: 'preparer', foodIds: ['pomme'], minutes: 5, note: 'Couper en dés.' }]
    expect(run([['pomme', 60]], { band: '9-12', slot: 'fruit', steps: [...raw] }, 10)).toContain('CHOKING')
    expect(run([['pomme', 60]], { band: '9-12', slot: 'fruit' }, 10)).toEqual([])
    expect(run([['pomme', 60]], { band: '9-12', slot: 'fruit', steps: [...raw, { op: 'vapeur', foodIds: ['pomme'], minutes: 10, note: 'Cuire à la vapeur.' }] }, 10)).toEqual([])
  })

  it('accepts raisin when mashed with a mixer or ecraser step, refuses it in pieces', () => {
    expect(run([['raisin', 60]], { slot: 'fruit', texture: 'ecrase' }, 9)).toEqual([])
    expect(run([['raisin', 60]], { slot: 'fruit', texture: 'morceaux' }, 9)).toContain('CHOKING')
  })

  it('refuses a smooth texture without a mixer step', () => {
    const steps: RecipeStep[] = [{ op: 'vapeur', foodIds: ['carotte'], minutes: 15, note: 'Cuire.' }]
    expect(run([['carotte', 80]], { band: '6-8', texture: 'lisse', steps: [...steps] }, 10)).toContain('TEXTURE_STEP')
    expect(run([['carotte', 80]], { band: '6-8', texture: 'lisse' }, 10)).toEqual([])
  })

  it('refuses 3 vegetables of 150 g at 6-8 months (quantities are summed per category)', () => {
    expect(run([['carotte', 150], ['courgette', 150], ['brocoli', 150]], { band: '6-8', texture: 'lisse' }, 9)).toContain('QUANTITY')
  })

  it('refuses 150 g of garlic (herbe-epice has a small range) but accepts a clove', () => {
    expect(run([['carotte', 80], ['ail', 150]], { texture: 'morceaux' }, 10)).toContain('QUANTITY')
    expect(run([['carotte', 80], ['ail', 2]], { texture: 'morceaux' }, 10)).toEqual([])
  })

  it('treats honey as added sugar at every age', () => {
    expect(run([['pomme', 50], ['miel', 5]], { band: '12-24', slot: 'fruit' }, 10)).toContain('SALT_SUGAR')
    expect(run([['pomme', 50], ['miel', 5]], { band: '24-36', slot: 'fruit' }, 10)).toContain('SALT_SUGAR')
  })

  it('excludes round and dry foods in the 24-36 band (pieces only)', () => {
    expect(run([['raisin', 60]], { band: '24-36', slot: 'fruit' }, 9)).toContain('CHOKING')
  })

  it('catches forbidden free text in the title or notes', () => {
    expect(run([['carotte', 80]], { title: 'Carottes sucrées' }, 10)).toContain('TEXT')
    expect(run([['carotte', 80]], { title: 'Carottes sans sel' }, 10)).not.toContain('TEXT')
  })
})
