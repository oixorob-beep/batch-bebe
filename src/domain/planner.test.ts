import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import { PROTEIN_DAILY_CAP_G } from '../data/portions'
import { validSteps } from '../test/steps'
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
  steps: validSteps(ings.map(([foodId]) => foodId), texture),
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
  return mkRecipe(id, 'fruit', [[a, 40], [b, 40]], 'ecrase')
}

/** Faux generator: valid recipes built from real foods; honours preferTexture/preferProtein. */
interface FakeOpts {
  vegs?: string[]
  fruits?: [string, string][]
  delayMs?: number
  calls?: GenerationRequest[]
  stats?: { maxInFlight: number }
  freezable?: boolean
  idPrefix?: string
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
      const id = `${opts.idPrefix ?? 'gen'}-${my}`
      const freezable = opts.freezable ?? true
      if (req.slot === 'fruit') {
        const [a, b] = fruits[my % fruits.length]
        return { ...mkRecipe(id, 'fruit', [[a, 40], [b, 40]], 'ecrase'), freezable }
      }
      const protein = (req.preferProtein ?? 'viande') as keyof typeof PROTEIN_FOOD
      return { ...mainRecipe(id, req.slot, vegs[my % vegs.length], protein, req.preferTexture ?? 'morceaux'), freezable }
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

const nonFreezable = (r: Recipe): Recipe => ({ ...r, freezable: false })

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
      const calls: GenerationRequest[] = []
      const week = await composeWeek(baseInput({ library: lib, rng: seeded(seed), generator: fakeGenerator({ calls }) }))
      // The library alone can satisfy the week: the cap is enforced by picking, not by generating around it.
      expect(calls, `seed ${seed}`).toHaveLength(0)
      for (const day of ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']) {
        const total = week.meals.filter((m) => m.day === day).reduce((s, m) => s + animalGrams(m.main), 0)
        expect(total, `${day} seed ${seed}`).toBeLessThanOrEqual(cap)
      }
    }
  })

  it('respects the daily protein cap at band 6-8 (10 g: one 5 g viande + 5 g oeuf recipe fills the day)', async () => {
    const B = '6-8' as const
    const mk = (id: string, slot: Slot | 'fruit', ings: [string, number][], texture: Texture): Recipe => ({
      ...mkRecipe(id, slot, ings),
      textures: { [B]: texture },
      steps: validSteps(ings.map(([foodId]) => foodId), texture),
    })
    const lib: Recipe[] = []
    for (let i = 0; i < 6; i++) {
      for (const slot of ['midi', 'soir'] as const) {
        const tex: Texture = i % 2 ? 'lisse' : 'ecrase'
        const base: [string, number][] = [[VEGS[i], 80], ['pomme-de-terre', 50]]
        // heavy: 10 g (5 viande + 5 oeuf) or 10 g (5 poisson + 5 oeuf); medium: 5 g; none: legume only.
        lib.push(mk(`h-${slot}-${i}`, slot, [...base, i % 2 ? ['poulet', 5] : ['cabillaud', 5], ['oeuf', 5]], tex))
        lib.push(mk(`k-${slot}-${i}`, slot, [...base, ['poulet', 5]], tex))
        lib.push(mk(`m-${slot}-${i}`, slot, [...base, ['lentille-corail', 30]], tex))
        lib.push(mk(`l-${slot}-${i}`, slot, [[VEGS[(i + 1) % 8], 80], ['pomme-de-terre', 50]], tex))
      }
      const [a, b] = FRUITS[i]
      lib.push(mk(`fr-${i}`, 'fruit', [[a, 50], [b, 40]], 'ecrase'))
    }
    const cap = PROTEIN_DAILY_CAP_G[B]
    expect(cap).toBe(10)
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const calls: GenerationRequest[] = []
      const week = await composeWeek(
        baseInput({ band: B, library: lib, rng: seeded(seed), generator: fakeGenerator({ calls }) }),
      )
      expect(calls, `seed ${seed}`).toHaveLength(0)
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

describe('composeWeek: freezer meals need freezable recipes', () => {
  it('an all-non-freezable library can only serve the fridge meals; the freezer meals are generated', async () => {
    const calls: GenerationRequest[] = []
    const library = richLibrary().map(nonFreezable)
    const week = await composeWeek(baseInput({ library, generator: fakeGenerator({ calls }) }))
    expect(week.meals.map((m) => m.storage)).toEqual(
      week.meals.map((_, i) => (i < 3 ? 'frigo' : 'congelateur')),
    )
    for (const m of week.meals) {
      if (m.storage === 'congelateur') {
        expect(m.main.freezable, `${m.day} ${m.slot}`).toBe(true)
        expect(m.fruit.freezable, `${m.day} ${m.slot}`).toBe(true)
        expect(m.main.id.startsWith('gen-')).toBe(true)
        expect(m.fruit.id.startsWith('gen-')).toBe(true)
      }
    }
    // The library is still used where it is allowed.
    expect(week.meals.slice(0, 3).some((m) => m.main.id.startsWith('lib-') || m.fruit.id.startsWith('lib-'))).toBe(true)
    expect(calls.length).toBeGreaterThan(0)
  })

  it('throws WeekIncompleteError for the freezer meals when nothing freezable can be produced', async () => {
    const library = richLibrary().map(nonFreezable)
    const generator: RecipeGenerator = async () => {
      throw new Error('hors ligne')
    }
    const err = await composeWeek(baseInput({ library, generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).missing).toBe(9) // everything after Tuesday midi
  })

  it('treats a generated non-freezable recipe at a freezer position as a failed generation', async () => {
    const generator = fakeGenerator({ freezable: false })
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    const e = err as WeekIncompleteError
    expect(e.missing).toBe(9)
    expect(e.reasons.join(' ')).toMatch(/non congelable/i)
  })

  it('sets mustBeFreezable on generator requests for freezer positions only', async () => {
    const calls: GenerationRequest[] = []
    await composeWeek(baseInput({ generator: fakeGenerator({ calls }) }))
    // 12 mains + 12 fruits: 3 fridge meals (6 requests), 9 freezer meals (18 requests).
    expect(calls).toHaveLength(24)
    expect(calls.filter((c) => c.mustBeFreezable === true)).toHaveLength(18)
    expect(calls.filter((c) => c.mustBeFreezable !== true)).toHaveLength(6)
    expect(calls.every((c) => c.mustBeFreezable === undefined || c.mustBeFreezable === true)).toBe(true)
  })
})

describe('composeWeek: robustness and reachable variety', () => {
  it('turns malformed generated recipes into failed generations instead of rejecting', async () => {
    const malformed: Recipe[] = [
      { ...mainRecipe('m1', 'midi', 'carotte', 'viande'), textures: undefined as unknown as Recipe['textures'] },
      { ...mainRecipe('m2', 'midi', 'carotte', 'viande'), ingredients: [null as unknown as Recipe['ingredients'][0]] },
      { ...mainRecipe('m3', 'midi', 'carotte', 'viande'), title: undefined as unknown as string },
      null as unknown as Recipe,
    ]
    let n = 0
    const generator: RecipeGenerator = async () => malformed[n++ % malformed.length]
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).missing).toBe(12)
    expect((err as WeekIncompleteError).reasons.join(' ')).toMatch(/illisible/)
  })

  it('does not hard-fail when fewer than 3 protein categories are reachable for the band', async () => {
    // Only viande and oeuf exist in the reference list: at most 2 categories can be reached.
    const foods = FOODS.filter((f) => f.category !== 'poisson' && f.category !== 'legumineuse')
    const calls: GenerationRequest[] = []
    const week = await composeWeek(baseInput({ foods, generator: fakeGenerator({ calls }) }))
    expect(week.meals).toHaveLength(12)
    const cats = new Set(week.meals.filter((m) => m.slot === 'midi').map((m) => proteinCategory(m.main, foods)))
    cats.delete('none')
    expect([...cats].every((c) => c === 'viande' || c === 'oeuf')).toBe(true)
    expect(cats.size).toBe(2) // still as varied as the data allows
    // The generator is never asked for an unreachable category.
    expect(calls.every((c) => c.preferProtein === undefined || c.preferProtein === 'viande' || c.preferProtein === 'oeuf')).toBe(true)
  })

  it('ignores categories whose foods are too old for the band (6-8 months)', async () => {
    // Keep only one poisson food, but one that is not allowed before 12 months: poisson is unreachable at 6-8.
    const foods = FOODS.filter((f) => f.category !== 'poisson' || f.id === 'crevette')
    const recipe = (id: string, slot: Slot | 'fruit', ings: [string, number][], t: Texture): Recipe => ({
      ...mkRecipe(id, slot, ings),
      textures: { '6-8': t },
      steps: validSteps(ings.map(([foodId]) => foodId), t),
    })
    const calls: GenerationRequest[] = []
    const generator: RecipeGenerator = async (req) => {
      calls.push(req)
      const id = `g-${calls.length}`
      if (req.slot === 'fruit') return recipe(id, 'fruit', [['pomme', 60]], 'ecrase')
      const food = { viande: ['poulet', 4], oeuf: ['oeuf', 4], legumineuse: ['lentille-corail', 30] }[
        (req.preferProtein ?? 'viande') as 'viande' | 'oeuf' | 'legumineuse'
      ] as [string, number]
      return recipe(id, req.slot, [['carotte', 80], ['pomme-de-terre', 50], food], req.preferTexture ?? 'ecrase')
    }
    const week = await composeWeek(baseInput({ band: '6-8', foods, generator }))
    expect(week.meals).toHaveLength(12)
    expect(calls.every((c) => c.preferProtein !== 'poisson')).toBe(true)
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

  it('replaceMeal on a freezer meal never introduces a non-freezable main or fruit', async () => {
    const week = await composeWeek(baseInput())
    const index = 5 // mercredi soir: freezer
    expect(week.meals[index].storage).toBe('congelateur')
    const calls: GenerationRequest[] = []
    // The library only offers non-freezable recipes, the generator freezable ones.
    const library = richLibrary('nf').map(nonFreezable)
    const next = await replaceMeal(week, index, baseInput({ library, generator: fakeGenerator({ calls, idPrefix: 'rep' }) }))
    expect(next.meals[index].main.freezable).toBe(true)
    expect(next.meals[index].fruit.freezable).toBe(true)
    expect(next.meals[index].main.id.startsWith('rep-')).toBe(true)
    expect(next.meals[index].fruit.id.startsWith('rep-')).toBe(true)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => c.mustBeFreezable === true)).toBe(true)
  })

  it('replaceMeal on a fridge meal may use non-freezable library recipes', async () => {
    const week = await composeWeek(baseInput())
    const calls: GenerationRequest[] = []
    const library = richLibrary('nf').map(nonFreezable)
    const next = await replaceMeal(week, 0, baseInput({ library, generator: fakeGenerator({ calls }) }))
    expect(next.meals[0].storage).toBe('frigo')
    expect(next.meals[0].main.id.startsWith('nf-')).toBe(true)
    expect(calls.every((c) => c.mustBeFreezable === undefined)).toBe(true)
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

describe('fatal generator errors', () => {
  class FatalError extends Error {
    fatal = true
  }

  it('composeWeek rejects with the very fatal error after at most GENERATION_CONCURRENCY calls, without a second pass', async () => {
    const fatal = new FatalError('clé refusée')
    let calls = 0
    const generator: RecipeGenerator = async () => {
      calls++
      await new Promise((r) => setTimeout(r, 2))
      throw fatal
    }
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBe(fatal)
    expect(calls).toBeLessThanOrEqual(GENERATION_CONCURRENCY)
    const after = calls
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toBe(after) // no worker keeps calling the generator
  })

  it('replaceMeal rejects with the very fatal error and stops quickly', async () => {
    const library = [...richLibrary(), ...richLibrary('alt')]
    const input = baseInput({ library, rng: seeded(7) })
    const week = await composeWeek(input)
    const fatal = new FatalError('hors connexion')
    let calls = 0
    const generator: RecipeGenerator = async () => {
      calls++
      throw fatal
    }
    // History excludes the whole library: the generator is needed for the replacement.
    const history = [...library.map((r) => r.id)]
    const err = await replaceMeal(week, 3, { ...input, history, generator }).catch((e: unknown) => e)
    expect(err).toBe(fatal)
    expect(calls).toBeLessThanOrEqual(GENERATION_CONCURRENCY)
  })

  it('a non-fatal error is still retried and recorded', async () => {
    let calls = 0
    const generator: RecipeGenerator = async () => {
      calls++
      throw Object.assign(new Error('erreur serveur'), { fatal: false })
    }
    const err = await composeWeek(baseInput({ generator })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect(calls).toBeGreaterThan(GENERATION_CONCURRENCY)
  })
})

describe('ComposeInput.avoidTitles and excludedAllergens', () => {
  it('merges avoidTitles into every generator request, de-duplicated with the history titles', async () => {
    const calls: GenerationRequest[] = []
    const library = richLibrary()
    const history = [library[0].id]
    await composeWeek(
      baseInput({ generator: fakeGenerator({ calls }), history, library: [library[0]], avoidTitles: ['Vieux plat', 'Vieux plat', library[0].title] }),
    )
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(call.avoidTitles).toContain('Vieux plat')
      expect(call.avoidTitles.filter((t) => t === 'Vieux plat')).toHaveLength(1)
      expect(call.avoidTitles.filter((t) => t === library[0].title)).toHaveLength(1)
    }
  })

  it('treats a generated recipe whose title is in avoidTitles as a failed generation', async () => {
    const inner = fakeGenerator()
    let n = 0
    // the first call reuses a forbidden title; its retry (fresh title) succeeds
    const generator: RecipeGenerator = async (req) => {
      const recipe = await inner(req)
      return ++n === 1 ? { ...recipe, title: 'Titre interdit' } : recipe
    }
    const week = await composeWeek(baseInput({ generator, avoidTitles: ['Titre interdit'] }))
    expect(allRecipes(week).some((r) => r.title === 'Titre interdit')).toBe(false)
  })

  it('replaceMeal also honours avoidTitles', async () => {
    const library = [...richLibrary(), ...richLibrary('alt')]
    const input = baseInput({ library, rng: seeded(7) })
    const week = await composeWeek(input)
    const calls: GenerationRequest[] = []
    const next = await replaceMeal(week, 2, {
      ...input,
      library: [],
      generator: fakeGenerator({ calls, idPrefix: 'rep' }),
      avoidTitles: ['Titre récent'],
    })
    expect(next.meals).toHaveLength(12)
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call.avoidTitles).toContain('Titre récent')
  })

  it('keeps a library recipe containing an excluded allergen out of the week', async () => {
    const poisson = FOOD_BY_ID.get('cabillaud')!
    expect(poisson.allergens).toContain('poisson')
    const library = richLibrary()
    const withFish = library.filter((r) => r.ingredients.some((i) => i.foodId === 'cabillaud'))
    expect(withFish.length).toBeGreaterThan(0)
    const calls: GenerationRequest[] = []
    const week = await composeWeek(
      baseInput({ library, excludedAllergens: ['poisson'], generator: fakeGenerator({ calls }) }),
    )
    const foodsOf = (r: Recipe) => r.ingredients.map((i) => i.foodId)
    for (const r of allRecipes(week)) {
      expect(foodsOf(r), r.title).not.toContain('cabillaud')
      expect(withFish.map((f) => f.id)).not.toContain(r.id)
    }
  })

  it('rejects a generated recipe with an excluded allergen (failed generation), then reports the week incomplete', async () => {
    const generator: RecipeGenerator = async (req) =>
      req.slot === 'fruit' ? fruitRecipe(`f${Math.random()}`, 1) : mainRecipe(`m${Math.random()}`, req.slot, 'carotte', 'poisson')
    const err = await composeWeek(baseInput({ generator, excludedAllergens: ['poisson'] })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WeekIncompleteError)
    expect((err as WeekIncompleteError).reasons.join(' ')).toMatch(/allergène exclu/)
  })
})
