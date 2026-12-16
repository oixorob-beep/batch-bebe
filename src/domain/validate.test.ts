import { describe, expect, it } from 'vitest'
import type { Food, Recipe } from './types'
import type { Pairings } from '../data/pairings'
import { PORTION_RANGES } from '../data/portions'
import { areFamiliesCompatible, forbiddenWordsIn, validateRecipe, type ValidationContext } from './validate'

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
  // Une étape « mixer » : les textures lisse et écrasé de l'aide l'exigent (TEXTURE_STEP).
  steps: [{ op: 'mixer', foodIds: [], minutes: 5, note: 'Mixer.' }],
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
    expect(codes(recipe([{ foodId: 'apple', gramsPerPortion: 40 }, { foodId: 'pear', gramsPerPortion: 40 }]))).toEqual([])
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
    const ranges = PORTION_RANGES['6-8']
    const saved = ranges.autre
    delete ranges.autre
    try {
      expect(codes(recipe([{ foodId: 'chocolate', gramsPerPortion: 900 }]))).not.toContain('QUANTITY')
    } finally {
      ranges.autre = saved
    }
  })

  it('checks the autre category against its provisional range', () => {
    expect(codes(recipe([{ foodId: 'chocolate', gramsPerPortion: 900 }]))).toContain('QUANTITY')
    expect(codes(recipe([{ foodId: 'chocolate', gramsPerPortion: 5 }]))).not.toContain('QUANTITY')
  })

  it('sums quantities per CATEGORY, not per food', () => {
    const veg = (id: string) => mk({ id, flavorFamily: 'legume-doux' })
    const foods = [...FOODS, veg('v1'), veg('v2'), veg('v3')]
    const r = recipe([
      { foodId: 'v1', gramsPerPortion: 150 },
      { foodId: 'v2', gramsPerPortion: 150 },
      { foodId: 'v3', gramsPerPortion: 150 },
    ])
    const v = validateRecipe(r, ctx({ foods }))
    expect(v.filter((x) => x.code === 'QUANTITY')).toHaveLength(1)
    expect(v.find((x) => x.code === 'QUANTITY')?.message).toContain('450')
    // two small vegetables whose total is in range pass, although each is below the per-food minimum
    expect(codes(recipe([{ foodId: 'v1', gramsPerPortion: 20 }, { foodId: 'v2', gramsPerPortion: 20 }]), ctx({ foods }))).not.toContain('QUANTITY')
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
  it('aggregates a duplicated ingredient before the quantity check', () => {
    const r = recipe([
      { foodId: 'carrot', gramsPerPortion: 100 },
      { foodId: 'carrot', gramsPerPortion: 100 },
    ])
    expect(validateRecipe(r, ctx()).filter((v) => v.code === 'QUANTITY')).toHaveLength(1)
  })

  it('reports AGE_MIN, ALLERGEN and OUT_OF_SEASON once per duplicated food', () => {
    const dup = (id: string) => [
      { foodId: id, gramsPerPortion: 10 },
      { foodId: id, gramsPerPortion: 10 },
    ]
    expect(codes(recipe(dup('honey'))).filter((c) => c === 'AGE_MIN')).toHaveLength(1)
    expect(codes(recipe(dup('zucchini')), ctx({ month: 12 })).filter((c) => c === 'OUT_OF_SEASON')).toHaveLength(1)
    expect(
      codes(recipe(dup('peanut-oil')), ctx({ excludedAllergens: ['arachide'] })).filter((c) => c === 'ALLERGEN'),
    ).toHaveLength(1)
  })

  it('rejects a recipe without ingredients', () => {
    expect(codes(recipe([]))).toContain('NO_INGREDIENTS')
  })

  it('rejects non-finite or non-positive quantities, even without a range', () => {
    for (const g of [NaN, Infinity, 0, -5]) {
      expect(codes(recipe([{ foodId: 'carrot', gramsPerPortion: g }])), String(g)).toContain('QUANTITY')
      expect(codes(recipe([{ foodId: 'chocolate', gramsPerPortion: g }])), String(g)).toContain('QUANTITY')
    }
  })

  it('does not apply the compatibility check to oil and herbs', () => {
    const herb = mk({ id: 'basil', category: 'herbe-epice', flavorFamily: 'herbe-douce' })
    const r = recipe([
      { foodId: 'apple', gramsPerPortion: 60 },
      { foodId: 'peanut-oil', gramsPerPortion: 3 },
      { foodId: 'basil', gramsPerPortion: 1 },
    ])
    expect(codes(r, ctx({ foods: [...FOODS, herb] }))).not.toContain('PAIRING')
  })
})

describe('areFamiliesCompatible (injected data)', () => {
  const data: Pairings = {
    compatible: { a: ['b'], c: [], d: ['e'] },
    forbidden: [['d', 'e']],
    groups: [['g1', 'g2'], ['h1']],
  }
  it('is symmetric for a one-sided listing', () => {
    expect(areFamiliesCompatible('a', 'b', data)).toBe(true)
    expect(areFamiliesCompatible('b', 'a', data)).toBe(true)
    expect(areFamiliesCompatible('a', 'c', data)).toBe(false)
    expect(areFamiliesCompatible('c', 'a', data)).toBe(false)
  })
  it('same family is compatible, unknown families are not', () => {
    expect(areFamiliesCompatible('zzz', 'zzz', data)).toBe(true)
    expect(areFamiliesCompatible('zzz', 'a', data)).toBe(false)
  })
  it('two families of the same group are compatible, across groups they are not', () => {
    expect(areFamiliesCompatible('g1', 'g2', data)).toBe(true)
    expect(areFamiliesCompatible('g2', 'g1', data)).toBe(true)
    expect(areFamiliesCompatible('g1', 'h1', data)).toBe(false)
  })
  it('forbidden wins, in both directions, even when listed or grouped', () => {
    expect(areFamiliesCompatible('d', 'e', data)).toBe(false)
    expect(areFamiliesCompatible('e', 'd', data)).toBe(false)
    const grouped: Pairings = { compatible: {}, forbidden: [['g1', 'g2']], groups: [['g1', 'g2']] }
    expect(areFamiliesCompatible('g2', 'g1', grouped)).toBe(false)
  })
})

describe('validateRecipe: choking, declared texture and free text', () => {
  const grape = mk({ id: 'grape', category: 'fruit', flavorFamily: 'fruit-doux', chokingRisk: 'rond' })
  const date = mk({ id: 'date', category: 'fruit', flavorFamily: 'fruit-doux', chokingRisk: 'sec' })
  const rawApple = mk({ id: 'raw-apple', category: 'fruit', flavorFamily: 'fruit-doux', chokingRisk: 'dur-cru' })
  const foods = [...FOODS, grape, date, rawApple]
  const step = (op: Recipe['steps'][number]['op'], foodIds: string[] = []) => ({ op, foodIds, minutes: 5, note: 'Étape.' })
  const run = (r: Recipe, band: ValidationContext['band'] = '12-24') => validateRecipe(r, ctx({ band, foods })).map((v) => v.code)
  const fruit = (id: string, g: number) => [{ foodId: id, gramsPerPortion: g }]

  it('refuses round and dry foods in pieces, accepts them mashed or smooth', () => {
    const pieces = (id: string) => recipe(fruit(id, 60), { mealSlot: 'fruit', steps: [step('preparer', [id])] })
    expect(run(pieces('grape'))).toContain('CHOKING')
    expect(run(pieces('date'))).toContain('CHOKING')
    const mashed = recipe(fruit('grape', 60), { mealSlot: 'fruit', textures: { '12-24': 'ecrase' }, steps: [step('ecraser', ['grape'])] })
    expect(run(mashed)).toEqual([])
    const smooth = recipe(fruit('date', 60), { mealSlot: 'fruit', textures: { '9-12': 'lisse' }, steps: [step('mixer', ['date'])] })
    expect(run(smooth, '9-12')).toEqual([])
  })

  it('requires a cooking step citing a hard raw food served in pieces', () => {
    const raw = recipe(fruit('raw-apple', 60), { mealSlot: 'fruit', steps: [step('preparer', ['raw-apple'])] })
    expect(run(raw)).toContain('CHOKING')
    for (const op of ['vapeur', 'four', 'casserole', 'poele'] as const) {
      const cooked = recipe(fruit('raw-apple', 60), { mealSlot: 'fruit', steps: [step('preparer', ['raw-apple']), step(op, ['raw-apple'])] })
      expect(run(cooked), op).toEqual([])
    }
    // a cooking step that does not cite the food is not enough
    const other = recipe(fruit('raw-apple', 60), { mealSlot: 'fruit', steps: [step('vapeur', ['carrot'])] })
    expect(run(other)).toContain('CHOKING')
  })

  it('does not require cooking for a hard raw food when the texture is smooth', () => {
    const r = recipe(fruit('raw-apple', 60), { mealSlot: 'fruit', textures: { '6-8': 'lisse' }, steps: [step('mixer', ['raw-apple'])] })
    expect(run(r, '6-8')).not.toContain('CHOKING')
  })

  it('requires a mixer step for lisse and a mixer or ecraser step for ecrase', () => {
    const lisse = (steps: Recipe['steps']) => recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { textures: { '6-8': 'lisse' }, steps })
    expect(run(lisse([step('vapeur', ['carrot'])]), '6-8')).toContain('TEXTURE_STEP')
    expect(run(lisse([step('ecraser', ['carrot'])]), '6-8')).toContain('TEXTURE_STEP')
    expect(run(lisse([step('mixer', ['carrot'])]), '6-8')).toEqual([])
    const ecrase = (steps: Recipe['steps']) => recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { textures: { '9-12': 'ecrase' }, steps })
    expect(run(ecrase([step('vapeur', ['carrot'])]), '9-12')).toContain('TEXTURE_STEP')
    expect(run(ecrase([step('ecraser', ['carrot'])]), '9-12')).toEqual([])
    expect(run(ecrase([step('mixer', ['carrot'])]), '9-12')).toEqual([])
  })

  it('rejects forbidden words in the title and in step notes, with accents and case ignored', () => {
    const withNote = (note: string, title = 'Purée') =>
      recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { title, steps: [{ op: 'mixer', foodIds: [], minutes: 5, note }] })
    expect(run(withNote('Saler légèrement.'), '6-8')).toContain('TEXT')
    expect(run(withNote('Servir les raisins entiers.'), '6-8')).toContain('TEXT')
    expect(run(withNote('Ajouter une cuillère de SUCRE'), '6-8')).toContain('TEXT')
    expect(run(withNote('Un filet de Miel.'), '6-8')).toContain('TEXT')
    expect(run(withNote('Plat salé et épicé au piment'), '6-8')).toContain('TEXT')
    expect(run(withNote('Bien mixer', 'Purée sucrée'), '6-8')).toContain('TEXT')
    expect(run(withNote('Bien mixer', 'Carottes à la NOIX'), '6-8')).toContain('TEXT')
    expect(run(withNote('Poivrer à la fin.'), '6-8')).toContain('TEXT')
  })

  it('accepts the narrow allow-list and ordinary text', () => {
    const withNote = (note: string) =>
      recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { steps: [{ op: 'mixer', foodIds: [], minutes: 5, note }] })
    for (const note of [
      'Cuire sans sel.', 'Sans Sucre ajouté.', 'sans miel', 'sans poivre', 'Avec du lait entier.',
      'Du blé entier cuit.', 'Cuire sans sel ni sucre.',
      'Une noix de beurre.', 'Lait de coco et NOIX DE COCO râpée.', 'Pas de sel, pas de sucre.', 'Fruits naturellement sucrés.',
      'Une compote naturellement sucrée.', 'Légumes naturellement sucrés', 'Cuire sans sel ajouté.', 'Du lait de soja nature.', 'Des pousses de soja.',
      'Mixer les carottes avec de l’eau de cuisson.', 'Le sélecteur est sensé.',
    ]) {
      expect(run(withNote(note), '6-8'), note).not.toContain('TEXT')
    }
    expect(run(withNote('Du pain entier.'), '6-8')).toContain('TEXT')
  })

  it('no longer allows whole grains (grain/grains entier(s)) in any form', () => {
    for (const note of ['Laisser les grains entiers.', 'Un grain entier de riz.', 'GRAINS ENTIERS', 'Des grains entières']) {
      expect(forbiddenWordsIn(note).length, note).toBeGreaterThan(0)
    }
    const withNote = (note: string) =>
      recipe([{ foodId: 'carrot', gramsPerPortion: 80 }], { steps: [{ op: 'mixer', foodIds: ['carrot'], minutes: 5, note }] })
    expect(run(withNote('Laisser les grains entiers.'), '6-8')).toContain('TEXT')
    expect(forbiddenWordsIn('Du blé entier et du lait entier.')).toEqual([])
  })

  it('flags plurals, sweeteners, nuts and soy sauce, accents and case ignored', () => {
    for (const [text, word] of [
      ['Des sels de cuisine', 'sels'], ['Deux PIMENTS', 'piments'], ['Des poivres', 'poivres'], ['Des miels', 'miels'],
      ['Un filet de sirop', 'sirop'], ['De la CASSONADE', 'cassonade'], ['Un peu d’agave', 'agave'], ['Du bouillon cube', 'bouillon'],
      ['Des amandes', 'amandes'], ['Une AMANDE', 'amande'], ['Des noisettes', 'noisettes'], ['Une noisette', 'noisette'],
      ['Des pistaches', 'pistaches'], ['Une pistache', 'pistache'], ['Noix de cajou', 'cajou'], ['De l’arachide', 'arachide'],
      ['Des arachides', 'arachides'], ['Un trait de sauce soja', 'sauce soja'], ['Sauce SOJA', 'sauce soja'],
    ] as const) {
      expect(forbiddenWordsIn(text), text).toContain(word)
    }
  })

  it('does not flag soy outside the phrase « sauce soja »', () => {
    expect(forbiddenWordsIn('Du lait de soja')).toEqual([])
    expect(forbiddenWordsIn('Des pousses de soja')).toEqual([])
    expect(forbiddenWordsIn('Des graines de soja')).toEqual([])
  })

  it('does not flag the benign phrases of the allow-list, but still flags the bare word next to them', () => {
    for (const text of [
      'une noix de beurre', 'Une NOIX DE COCO', 'pas de sel', 'Pas de sucre', 'naturellement sucré', 'Naturellement sucrée', 'naturellement sucrés',
      'sans sel ajouté', 'Sans sel ajouté.',
    ]) {
      expect(forbiddenWordsIn(text), text).toEqual([])
    }
    expect(forbiddenWordsIn('Une noix de beurre et des noix.')).toEqual(['noix'])
    expect(forbiddenWordsIn('Pas de sel mais du sel.')).toEqual(['sel'])
  })

  it('allows « noisette de beurre » and finely ground almond/hazelnut, accents and case ignored', () => {
    for (const text of [
      'Une noisette de beurre.', 'UNE NOISETTE DE BEURRE', 'Ajouter de la poudre d’amande.', "Poudre d'amande", 'POUDRE D’AMANDE',
      'De l’amande en poudre.', 'Amande EN Poudre', 'Une cuillère de poudre de noisette.', 'Noisette en poudre', 'noisette en POUDRE',
    ]) {
      expect(forbiddenWordsIn(text), text).toEqual([])
    }
  })

  it('still flags a bare almond/hazelnut word, alone or next to an allowed phrase', () => {
    expect(forbiddenWordsIn('Une amande entière.')).toEqual(['amande', 'entière'])
    expect(forbiddenWordsIn('Des noisettes entières.')).toEqual(['noisettes', 'entières'])
    expect(forbiddenWordsIn('Des amandes.')).toEqual(['amandes'])
    expect(forbiddenWordsIn('De la poudre d’amande et des amandes.')).toEqual(['amandes'])
    expect(forbiddenWordsIn('Une noisette de beurre et une noisette.')).toEqual(['noisette'])
    expect(forbiddenWordsIn('Amande en poudre et noisettes entières.')).toEqual(['noisettes', 'entières'])
  })

  it('allows « bouillon de cuisson » and « eau de cuisson » only', () => {
    for (const text of ['Garder le bouillon de cuisson.', 'BOUILLON DE CUISSON', 'Mixer avec un peu d’eau de cuisson.', 'Eau de cuisson']) {
      expect(forbiddenWordsIn(text), text).toEqual([])
    }
    expect(forbiddenWordsIn('Du bouillon de légumes maison.')).toEqual(['bouillon'])
    expect(forbiddenWordsIn('Un cube de bouillon.')).toEqual(['bouillon'])
    expect(forbiddenWordsIn('Du bouillon de cuisson et un cube de bouillon.')).toEqual(['bouillon'])
  })

  it('forbiddenWordsIn reports the displayed form of each word once', () => {
    expect(forbiddenWordsIn('SALÉE, salée et sale')).toEqual(['salée', 'salé'])
    expect(forbiddenWordsIn('Entière  ou ENTIERS')).toEqual(['entière', 'entiers'])
    expect(forbiddenWordsIn('')).toEqual([])
  })
})
