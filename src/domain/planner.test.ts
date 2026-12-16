import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import { PROTEIN_DAILY_CAP_G } from '../data/portions'
import { seasonMonthOf } from './season'
import {
  composeWeek,
  GENERATION_CONCURRENCY,
  PROTEIN_MIN_DISTINCT,
  proteinCategory,
  replaceMeal,
  WeekIncompleteError,
  type ComposeInput,
  type GenerationRequest,
  type RecipeGenerator,
} from './planner'
import { validateRecipe } from './validate'
import type { FoodCategory, Meal, Recipe, Slot, Texture, Week } from './types'

// Band 12-24 (textures ecrase / morceaux), a December Monday (2026-12-14, the 13th is a Sunday).
const BAND = '12-24' as const
const MONDAY = '2026-12-14'
const FOOD_BY_ID = new Map(FOODS.map((f) => [f.id, f]))

/** Seeded rng (mulberry32) so every test is deterministic. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const mkRecipe = (
  id: string,
  slot: Slot | 'fruit',
  ings: [string, number][],
  texture: Texture = 'morceaux',
): Recipe => ({
  id,
  title: `Recette ${id}`,
  origin: 'generee',
  mealSlot: slot,
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients: ings.map(([foodId, gramsPerPortion]) => ({ foodId, gramsPerPortion })),
  portions: 4,
  textures: { [BAND]: texture },
  freezable: true,
  steps: [],
})

// Protein foods and amounts that sit inside the 12-24 ranges (viande/poisson/oeuf 5-10 g, legumineuse 20-70 g).
const PROTEIN_FOOD: Record<string, [string, number]> = {
  viande: ['poulet', 8],
  poisson: ['cabillaud', 8],
  oeuf: ['oeuf', 8],
  legumineuse: ['lentille-corail', 40],
}
const VEGS = ['carotte', 'poireau', 'butternut', 'potiron', 'chou-fleur', 'navet', 'panais', 'brocoli']
const FRUITS: [string, string][] = [
  ['pomme', 'poire'],
  ['banane', 'pomme'],
  ['clementine', 'banane'],
  ['kiwi', 'banane'],
  ['mandarine', 'pomme'],
  ['orange', 'banane'],
  ['coing', 'pomme'],
  ['kaki', 'banane'],
  ['poire', 'banane'],
  ['pomme', 'kiwi'],
]

const mainRecipe = (
  id: string,
  slot: Slot,
  veg: string,
  protein: keyof typeof PROTEIN_FOOD | 'none',
  texture: Texture = 'morceaux',
  vegGrams = 80,
): Recipe =>
  mkRecipe(
    id,
    slot,
    [[veg, vegGrams], ['pomme-de-terre', 70], ...(protein === 'none' ? [] : [PROTEIN_FOOD[protein]])],
    texture,
  )

const fruitRecipe = (id: string, n: number): Recipe => {
  const [a, b] = FRUITS[n % FRUITS.length]
  return mkRecipe(id, 'fruit', [[a, 60], [b, 60]], 'ecrase')
}

/** Faux generator: valid recipes built from real foods; honours preferTexture/preferProtein. */
interface FakeOpts {
  vegs?: string[]
  fruits?: [string, string][]
  delayMs?: number
  calls?: GenerationRequest[]
  stats?: { maxInFlight: number }
}
const fakeGenerator = (opts: FakeOpts = {}): RecipeGenerator => {
  let n = 0
  let inFlight = 0
  const vegs = opts.vegs ?? VEGS
  const fruits = opts.fruits ?? FRUITS
  return async (req) => {
    opts.calls?.push(req)
    const my = ++n
    inFlight++
    if (opts.stats) opts.stats.maxInFlight = Math.max(opts.stats.maxInFlight, inFlight)
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      const id = `gen-${my}`
      if (req.slot === 'fruit') {
        const [a, b] = fruits[my % fruits.length]
        return mkRecipe(id, 'fruit', [[a, 60], [b, 60]], 'ecrase')
      }
      const protein = (req.preferProtein ?? 'viande') as keyof typeof PROTEIN_FOOD
      return mainRecipe(id, req.slot, vegs[my % vegs.length], protein, req.preferTexture ?? 'morceaux')
    } finally {
      inFlight--
    }
  }
}

const baseInput = (over: Partial<ComposeInput> = {}): ComposeInput => ({
  mondayISO: MONDAY,
  band: BAND,
  library: [],
  history: [],
  foods: FOODS,
  generator: fakeGenerator(),
  rng: seeded(1),
  ...over,
})

/** A library able to fill a whole week by itself (7 midi, 7 soir, 7 fruit), proteins and textures mixed. */
const richLibrary = (prefix = 'lib'): Recipe[] => {
  const cats = ['viande', 'poisson', 'oeuf', 'legumineuse', 'viande', 'poisson', 'oeuf'] as const
  const out: Recipe[] = []
  for (let i = 0; i < 7; i++) {
    out.push(mainRecipe(`${prefix}-midi-${i}`, 'midi', VEGS[i], cats[i], i % 2 ? 'ecrase' : 'morceaux'))
    out.push(mainRecipe(`${prefix}-soir-${i}`, 'soir', VEGS[(i + 3) % VEGS.length], cats[(i + 2) % 7], i % 2 ? 'morceaux' : 'ecrase'))
    out.push(fruitRecipe(`${prefix}-fruit-${i}`, i))
  }
  return out
}

const allRecipes = (week: Week): Recipe[] => week.meals.flatMap((m) => [m.main, m.fruit])
const countBy = (items: string[]): Map<string, number> => {
  const m = new Map<string, number>()
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1)
  return m
}
const animalGrams = (r: Recipe): number =>
  r.ingredients.reduce((sum, i) => {
    const cat = FOOD_BY_ID.get(i.foodId)?.category
    return cat === 'viande' || cat === 'poisson' || cat === 'oeuf' ? sum + i.gramsPerPortion : sum
  }, 0)

describe('proteinCategory', () => {
  it('returns the animal/legume protein category with the largest amount, none otherwise', () => {
    expect(proteinCategory(mainRecipe('a', 'midi', 'carotte', 'poisson'), FOODS)).toBe('poisson')
    expect(proteinCategory(mainRecipe('b', 'midi', 'carotte', 'legumineuse'), FOODS)).toBe('legumineuse')
    expect(proteinCategory(mainRecipe('c', 'midi', 'carotte', 'none'), FOODS)).toBe('none')
    expect(proteinCategory(fruitRecipe('d', 0), FOODS)).toBe('none')
    // 10 g poulet + 5 g oeuf -> viande
    expect(proteinCategory(mkRecipe('e', 'midi', [['poulet', 10], ['oeuf', 5]]), FOODS)).toBe('viande')
  })
})

describe('composeWeek', () => {
  it('faux generator outputs pass validateRecipe on real foods', async () => {
    const calls: GenerationRequest[] = []
    const gen = fakeGenerator({ calls })
    for (const slot of ['midi', 'soir', 'fruit'] as const) {
      for (const pref of ['viande', 'poisson', 'oeuf', 'legumineuse'] as FoodCategory[]) {
        const r = await gen({ band: BAND, month: 12, slot, preferProtein: pref, avoidTitles: [], allowFrozen: false })
        expect(validateRecipe(r, { band: BAND, month: 12, foods: FOODS, allowFrozen: false })).toEqual([])
      }
    }
  })

  it('returns 12 meals Monday to Saturday midi and soir', async () => {
    const week = await composeWeek(baseInput())
    expect(week.mondayISO).toBe(MONDAY)
    expect(week.band).toBe(BAND)
    expect(week.checked).toEqual([])
    expect(week.meals.map((m) => `${m.day} ${m.slot}`)).toEqual([
      'lundi midi', 'lundi soir', 'mardi midi', 'mardi soir', 'mercredi midi', 'mercredi soir',
      'jeudi midi', 'jeudi soir', 'vendredi midi', 'vendredi soir', 'samedi midi', 'samedi soir',
    ])
    expect(week.meals.map((m) => m.storage)).toEqual([
      'frigo', 'frigo', 'frigo', 'congelateur', 'congelateur', 'congelateur',
      'congelateur', 'congelateur', 'congelateur', 'congelateur', 'congelateur', 'congelateur',
    ])
    for (const m of week.meals) {
      expect(m.main.mealSlot).toBe(m.slot)
      expect(validateRecipe(m.main, { band: BAND, month: 12, foods: FOODS, allowFrozen: false })).toEqual([])
      expect(validateRecipe(m.fruit, { band: BAND, month: 12, foods: FOODS, allowFrozen: false })).toEqual([])
    }
  })

  it('prefers library recipes that pass validation', async () => {
    const invalid = [
      mainRecipe('bad-season', 'midi', 'courgette', 'viande'), // out of season in December
      mkRecipe('bad-food', 'soir', [['inconnu', 80]]),
      mainRecipe('bad-texture', 'soir', 'carotte', 'viande', 'lisse'), // lisse not allowed at 12-24
      mkRecipe('bad-quantity', 'midi', [['carotte', 500]]),
    ]
    const library = [...invalid, ...richLibrary()]
    const calls: GenerationRequest[] = []
    const week = await composeWeek(baseInput({ library, generator: fakeGenerator({ calls }) }))
    expect(calls).toHaveLength(0)
    const used = new Set(allRecipes(week).map((r) => r.id))
    for (const r of invalid) expect(used.has(r.id)).toBe(false)
    for (const id of used) expect(id.startsWith('lib-')).toBe(true)
  })

  it('never reuses a recipe id from history', async () => {
    const library = [...richLibrary(), ...richLibrary('old')]
    const history = library.filter((r) => r.id.startsWith('old-')).map((r) => r.id)
    const week = await composeWeek(baseInput({ library, history }))
    const used = new Set(allRecipes(week).map((r) => r.id))
    for (const id of history) expect(used.has(id)).toBe(false)
  })

  it('uses a recipe at most twice', async () => {
    // Only 3 library recipes per kind: each can serve twice at most, the generator completes the rest.
    const library = [
      ...[0, 1, 2].map((i) => mainRecipe(`m-${i}`, 'midi', VEGS[i], (['viande', 'poisson', 'oeuf'] as const)[i])),
      ...[0, 1, 2].map((i) => mainRecipe(`s-${i}`, 'soir', VEGS[i + 3], 'viande', 'ecrase')),
      ...[0, 1, 2].map((i) => fruitRecipe(`f-${i}`, i)),
    ]
    const week = await composeWeek(baseInput({ library }))
    const counts = countBy(allRecipes(week).map((r) => r.id))
    for (const [id, n] of counts) expect(n, id).toBeLessThanOrEqual(2)
    expect([...counts.keys()].some((id) => id.startsWith('m-') || id.startsWith('s-'))).toBe(true)
  })

  it('has at least 2 distinct textures when the band allows it', async () => {
    const week = await composeWeek(baseInput())
    expect(new Set(week.meals.map((m) => m.main.textures[BAND])).size).toBeGreaterThanOrEqual(2)
  })

  it('has at least 2 distinct textures even when the library has only one', async () => {
    const library = richLibrary().map((r) => ({ ...r, textures: { [BAND]: 'morceaux' as Texture } }))
    const week = await composeWeek(baseInput({ library }))
    expect(new Set(week.meals.map((m) => m.main.textures[BAND])).size).toBeGreaterThanOrEqual(2)
  })

  it('does not require 2 textures when the band has only one (24-36)', async () => {
    const recipe = (id: string, slot: Slot | 'fruit', ings: [string, number][]): Recipe => ({
      ...mkRecipe(id, slot, ings),
      textures: { '24-36': 'morceaux' },
    })
    const generator: RecipeGenerator = async (req) => {
      const id = `g-${Math.random()}`
      if (req.slot === 'fruit') return recipe(id, 'fruit', [['pomme', 80]])
      const food = { viande: 'poulet', poisson: 'cabillaud', oeuf: 'oeuf', legumineuse: 'lentille-verte' }[
        (req.preferProtein ?? 'viande') as string
      ] as string
      return recipe(id, req.slot, [['carotte', 90], ['pomme-de-terre', 90], [food, req.preferProtein === 'legumineuse' ? 40 : 8]])
    }
    const week = await composeWeek(baseInput({ band: '24-36', generator }))
    expect(week.meals).toHaveLength(12)
  })

  it('has at least 3 distinct protein categories at midi', async () => {
    expect(PROTEIN_MIN_DISTINCT).toBe(3)
    const week = await composeWeek(baseInput())
    const cats = new Set(week.meals.filter((m) => m.slot === 'midi').map((m) => proteinCategory(m.main, FOODS)))
    cats.delete('none')
    expect(cats.size).toBeGreaterThanOrEqual(3)
  })

  it('has at least 3 distinct protein categories at midi even when the library is all poultry', async () => {
    const library: Recipe[] = []
    for (let i = 0; i < 7; i++) {
      library.push(mainRecipe(`p-midi-${i}`, 'midi', VEGS[i], 'viande', i % 2 ? 'ecrase' : 'morceaux'))
      library.push(mainRecipe(`p-soir-${i}`, 'soir', VEGS[i], 'viande', i % 2 ? 'morceaux' : 'ecrase'))
      library.push(fruitRecipe(`p-fruit-${i}`, i))
    }
    const week = await composeWeek(baseInput({ library }))
    const cats = new Set(week.meals.filter((m) => m.slot === 'midi').map((m) => proteinCategory(m.main, FOODS)))
    cats.delete('none')
    expect(cats.size).toBeGreaterThanOrEqual(3)
    expect(allRecipes(week).some((r) => r.id.startsWith('p-'))).toBe(true)
  })

  it('each meal has a fruit recipe', async () => {
    const week = await composeWeek(baseInput())
    for (const m of week.meals) {
      expect(m.fruit.mealSlot).toBe('fruit')
      expect(m.fruit.ingredients.length).toBeGreaterThan(0)
    }
  })

  it('generator calls never exceed concurrency 4', async () => {
    expect(GENERATION_CONCURRENCY).toBe(4)
    const stats = { maxInFlight: 0 }
    const generator = fakeGenerator({ delayMs: 3, stats })
    const week = await composeWeek(baseInput({ generator }))
    expect(week.meals).toHaveLength(12)
    expect(stats.maxInFlight).toBeLessThanOrEqual(GENERATION_CONCURRENCY)
    expect(stats.maxInFlight).toBe(GENERATION_CONCURRENCY) // and it does run in parallel
  })

  it('retries with allowFrozen true when the first pass cannot fill the week', async () => {
    const calls: GenerationRequest[] = []
    // courgette and fraise are out of season in December but available frozen.
    const generator = fakeGenerator({ vegs: ['courgette'], fruits: [['fraise', 'framboise']], calls })
    const week = await composeWeek(baseInput({ generator }))
    expect(week.meals).toHaveLength(12)
    expect(calls.some((c) => !c.allowFrozen)).toBe(true)
    expect(calls.some((c) => c.allowFrozen)).toBe(true)
    // Strict pass first: no allowFrozen request before the first frozen one is preceded by a non-frozen one.
    expect(calls[0].allowFrozen).toBe(false)
    for (const m of week.meals) {
      expect(m.main.ingredients.some((i) => i.foodId === 'courgette')).toBe(true)
      expect(
        validateRecipe(m.main, { band: BAND, month: 12, foods: FOODS, allowFrozen: true }),
      ).toEqual([])
    }
  })

  it('throws WeekIncompleteError with the missing count when generation keeps failing', async () => {
    const generator: RecipeGenerator = async () => {
      throw new Error('réseau indisponible')
    }
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    const e = err as WeekIncompleteError
    expect(e.missing).toBe(12)
    expect(e.reasons.length).toBeGreaterThan(0)
    expect(e.reasons.join(' ')).toContain('réseau indisponible')
  })

  it('reports only the meals that could not be filled', async () => {
    // Library fills the 6 midi meals (and all fruits); soir has nothing and the generator only returns invalid recipes.
    const library = richLibrary().filter((r) => r.mealSlot !== 'soir')
    const badGenerator: RecipeGenerator = async (req) => mkRecipe('x', req.slot, [['inconnu', 5]])
    const err = await composeWeek(baseInput({ library, generator: badGenerator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).missing).toBe(6)
  })

  it('treats a recipe with the wrong slot as a failed generation', async () => {
    const generator: RecipeGenerator = async () => mainRecipe('same', 'soir', 'carotte', 'viande')
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
  })

  it('uses the month of the Monday for seasonality', async () => {
    // Monday 28 Dec 2026: the week runs into January but the season is December's.
    expect(seasonMonthOf('2026-12-28')).toBe(12)
    const calls: GenerationRequest[] = []
    // potimarron is in season in December only (not January).
    const potimarron = [
      mainRecipe('pm-midi', 'midi', 'potimarron', 'viande'),
      mainRecipe('pm-soir', 'soir', 'potimarron', 'poisson', 'ecrase'),
    ]
    const week = await composeWeek(
      baseInput({ mondayISO: '2026-12-28', library: potimarron, generator: fakeGenerator({ calls }) }),
    )
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => c.month === 12)).toBe(true)
    expect(allRecipes(week).some((r) => r.id === 'pm-midi')).toBe(true)

    // The same library in a January week is rejected (potimarron out of season): all recipes come from the generator.
    const jan = await composeWeek(
      baseInput({ mondayISO: '2027-01-04', library: potimarron, generator: fakeGenerator({ calls: [] }) }),
    )
    expect(allRecipes(jan).some((r) => r.id.startsWith('pm-'))).toBe(false)
  })

  it('respects the daily protein cap', async () => {
    const cap = PROTEIN_DAILY_CAP_G[BAND]
    // Heavy mains carry 15 g of animal protein, light ones 5 g: two heavy ones on the same day break the 20 g cap.
    const cats = ['viande', 'poisson', 'oeuf'] as const
    const lib: Recipe[] = []
    for (let i = 0; i < 6; i++) {
      for (const slot of ['midi', 'soir'] as const) {
        const protein = PROTEIN_FOOD[cats[i % 3]]
        const extra: [string, number] = cats[i % 3] === 'oeuf' ? ['poulet', 5] : ['oeuf', 5]
        lib.push(mkRecipe(`h-${slot}-${i}`, slot, [[VEGS[i], 80], ['pomme-de-terre', 70], [protein[0], 10], extra], i % 2 ? 'ecrase' : 'morceaux'))
        lib.push(mainRecipe(`l-${slot}-${i}`, slot, VEGS[(i + 1) % 8], 'none', i % 2 ? 'morceaux' : 'ecrase'))
        lib.push(mkRecipe(`k-${slot}-${i}`, slot, [[VEGS[(i + 2) % 8], 80], ['pomme-de-terre', 70], ['poulet', 5]], 'morceaux'))
      }
      lib.push(fruitRecipe(`fr-${i}`, i))
    }
    expect(lib.filter((r) => r.id.startsWith('h-')).every((r) => animalGrams(r) === 15)).toBe(true)
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const week = await composeWeek(baseInput({ library: lib, rng: seeded(seed) }))
      for (const day of ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']) {
        const total = week.meals.filter((m) => m.day === day).reduce((s, m) => s + animalGrams(m.main), 0)
        expect(total, `${day} seed ${seed}`).toBeLessThanOrEqual(cap)
      }
    }
  })

  it('treats a generated recipe that breaks the daily protein cap as a failed generation', async () => {
    // 20 g of animal protein per main: one such main fills the 12-24 cap, a second one on the same day breaks it.
    const generator: RecipeGenerator = async (req) =>
      req.slot === 'fruit'
        ? fruitRecipe(`g-${Math.random()}`, 0)
        : mkRecipe(`g-${Math.random()}`, req.slot, [['carotte', 80], ['pomme-de-terre', 70], ['lentille-corail', 40], ['poulet', 10], ['oeuf', 10]])
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).reasons.join(' ')).toMatch(/plafond/i)
  })

  it('is deterministic for a given rng seed', async () => {
    const library = richLibrary()
    const a = await composeWeek(baseInput({ library, rng: seeded(42) }))
    const b = await composeWeek(baseInput({ library, rng: seeded(42) }))
    expect(allRecipes(a).map((r) => r.id)).toEqual(allRecipes(b).map((r) => r.id))
  })
})

describe('replaceMeal', () => {
  it('replaceMeal changes only the chosen meal', async () => {
    const library = [...richLibrary(), ...richLibrary('alt')]
    const input = baseInput({ library, rng: seeded(7) })
    const week = await composeWeek(input)
    const index = 4
    const next = await replaceMeal(week, index, { ...input, rng: seeded(8) })
    expect(next.meals).toHaveLength(12)
    next.meals.forEach((m: Meal, i: number) => {
      if (i === index) return
      expect(m).toBe(week.meals[i])
    })
    const before = week.meals[index]
    const after = next.meals[index]
    expect(after.day).toBe(before.day)
    expect(after.slot).toBe(before.slot)
    expect(after.storage).toBe(before.storage)
    expect(after.main.id).not.toBe(before.main.id)
    expect(after.fruit.id).not.toBe(before.fruit.id)
    expect(next.mondayISO).toBe(week.mondayISO)
    expect(next.band).toBe(week.band)
    // The new week still honours the rules.
    const counts = countBy(allRecipes(next).map((r) => r.id))
    for (const [id, n] of counts) expect(n, id).toBeLessThanOrEqual(2)
    const day = after.day
    const total = next.meals.filter((m) => m.day === day).reduce((s, m) => s + animalGrams(m.main), 0)
    expect(total).toBeLessThanOrEqual(PROTEIN_DAILY_CAP_G[BAND])
    // The original week is not mutated.
    expect(week.meals[index]).toBe(before)
  })

  it('replaceMeal throws WeekIncompleteError when no replacement can be found', async () => {
    const week = await composeWeek(baseInput())
    const generator: RecipeGenerator = async () => {
      throw new Error('hors ligne')
    }
    const err = await replaceMeal(week, 0, baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).missing).toBe(1)
  })

  it('replaceMeal rejects an index outside the week', async () => {
    const week = await composeWeek(baseInput())
    await expect(replaceMeal(week, 12, baseInput())).rejects.toBeInstanceOf(RangeError)
    await expect(replaceMeal(week, -1, baseInput())).rejects.toBeInstanceOf(RangeError)
  })
})
