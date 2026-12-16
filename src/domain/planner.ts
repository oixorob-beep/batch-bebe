import { PROTEIN_DAILY_CAP_G } from '../data/portions'
import { AGE_BANDS } from './ages'
import { seasonMonthOf } from './season'
import { assignStorage, DAYS, SLOTS } from './storage'
import { validateRecipe } from './validate'
import type { AgeBandId, Day, Food, FoodCategory, Meal, Recipe, Slot, Texture, Week } from './types'

/**
 * Nombre minimum de catégories de protéines différentes parmi les 6 repas du midi.
 * Constante PROVISOIRE fixée par le plan (provisional: true, voir DATA_STATUS.tables.protein).
 */
export const PROTEIN_MIN_DISTINCT = 3

/** Nombre maximal d'appels simultanés au générateur. */
export const GENERATION_CONCURRENCY = 4

/** Nombre d'essais du générateur par plat et par passe. */
const MAX_ATTEMPTS = 2

/** Une même recette (même id) n'est jamais servie plus de deux fois dans la semaine. */
const MAX_USES = 2

/**
 * Erreur fatale d'un générateur (pas de clé, hors connexion, clé refusée, trop de demandes) : détectée
 * structurellement (`fatal === true`) pour ne pas dépendre du module IA. Elle interrompt toute la composition.
 */
const isFatalError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { fatal?: unknown }).fatal === true

/** Nombre maximal de raisons conservées dans l'erreur (les plus anciennes, sans doublon). */
const MAX_REASONS = 12

export interface GenerationRequest {
  band: AgeBandId
  month: number
  slot: Slot | 'fruit'
  preferTexture?: Texture
  preferProtein?: FoodCategory
  avoidTitles: string[]
  allowFrozen: boolean
  /** Présent (true) seulement pour un repas du congélateur : la recette doit être congelable. */
  mustBeFreezable?: boolean
}

export type RecipeGenerator = (req: GenerationRequest) => Promise<Recipe>

export interface ComposeInput {
  mondayISO: string
  band: AgeBandId
  library: Recipe[]
  /** Ids des recettes des 4 dernières semaines. */
  history: string[]
  foods: Food[]
  generator: RecipeGenerator
  /** Hasard injectable (tests) ; `Math.random` par défaut. */
  rng?: () => number
  /** Titres à ne pas reprendre (semaines récentes, semaine remplacée) : transmis au générateur, sans doublon. */
  avoidTitles?: string[]
  /** Allergènes exclus (réglage) : appliqués à la validation des recettes de la bibliothèque et générées. */
  excludedAllergens?: string[]
}

export class WeekIncompleteError extends Error {
  missing: number
  reasons: string[]
  constructor(missing: number, reasons: string[]) {
    super(`Semaine incomplète : ${missing} repas manquant${missing > 1 ? 's' : ''}.`)
    this.name = 'WeekIncompleteError'
    this.missing = missing
    this.reasons = reasons
  }
}

// --- Protéines ---------------------------------------------------------------------------------

/** Catégories comptées pour la variété des protéines, dans l'ordre de départage des égalités. */
const PROTEIN_CATEGORIES: FoodCategory[] = ['viande', 'poisson', 'oeuf', 'legumineuse']
/** Catégories comptées dans le plafond journalier de protéines animales. */
const ANIMAL_CATEGORIES: FoodCategory[] = ['viande', 'poisson', 'oeuf']

const proteinCategoryWith = (recipe: Recipe, byId: Map<string, Food>): FoodCategory | 'none' => {
  const grams = new Map<FoodCategory, number>()
  for (const ing of recipe.ingredients) {
    const category = byId.get(ing.foodId)?.category
    if (category && PROTEIN_CATEGORIES.includes(category)) {
      grams.set(category, (grams.get(category) ?? 0) + ing.gramsPerPortion)
    }
  }
  let best: FoodCategory | 'none' = 'none'
  let bestGrams = 0
  for (const category of PROTEIN_CATEGORIES) {
    const g = grams.get(category) ?? 0
    if (g > bestGrams) {
      best = category
      bestGrams = g
    }
  }
  return best
}

/**
 * Catégorie de protéine d'une recette : parmi viande, poisson, oeuf et légumineuse, celle dont le total de
 * grammes par portion est le plus élevé (égalité : l'ordre viande, poisson, oeuf, légumineuse) ;
 * 'none' si la recette n'en contient aucune.
 */
export function proteinCategory(recipe: Recipe, foods: Food[]): FoodCategory | 'none' {
  return proteinCategoryWith(recipe, new Map(foods.map((f) => [f.id, f])))
}

/** Grammes par portion de viande + poisson + oeuf d'une recette (budget PROTEIN_DAILY_CAP_G). */
const animalProteinGrams = (recipe: Recipe, byId: Map<string, Food>): number =>
  recipe.ingredients.reduce((sum, ing) => {
    const category = byId.get(ing.foodId)?.category
    return category && ANIMAL_CATEGORIES.includes(category) ? sum + ing.gramsPerPortion : sum
  }, 0)

// --- Pool de concurrence -----------------------------------------------------------------------

/** Exécute `worker` sur chaque élément, au plus `limit` à la fois. Le worker ne doit pas lever d'erreur. */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const runner = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++]
      await worker(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner))
}

// --- Remplissage de la semaine -----------------------------------------------------------------

interface Position {
  day: Day
  slot: Slot
  storage: 'frigo' | 'congelateur'
}

const POSITIONS: Position[] = DAYS.flatMap((day) =>
  SLOTS.map((slot) => ({ day, slot, storage: assignStorage(day, slot) })),
)

interface FillParams {
  positions: Position[]
  /** Plats déjà en place (null = à trouver). */
  mains: (Recipe | null)[]
  fruits: (Recipe | null)[]
  band: AgeBandId
  month: number
  foods: Food[]
  library: Recipe[]
  /** Ids de recettes interdites (historique, recettes remplacées). */
  excludedIds: Set<string>
  /** Titres à éviter côté générateur (historique, recettes remplacées). */
  excludedTitles: string[]
  excludedAllergens: string[]
  generator: RecipeGenerator
  rng: () => number
}

interface FillResult {
  mains: (Recipe | null)[]
  fruits: (Recipe | null)[]
  missing: number
  reasons: string[]
}

const normTitle = (t: string): string => t.trim().toLowerCase()

/**
 * Complète les plats et fruits manquants. Deux passes : d'abord avec les seuls produits de saison, puis,
 * si la semaine n'est pas complète, en autorisant les légumes et fruits surgelés nature (allowFrozen).
 * Chaque passe pioche d'abord dans la bibliothèque, puis appelle le générateur pour le reste.
 *
 * Règles tenues à chaque ajout (bibliothèque ou génération) : recette valide, bon créneau, hors exclusions,
 * au plus 2 utilisations, plafond journalier de protéines animales (somme des deux plats du jour), et
 * variété encore atteignable (2 textures différentes si la tranche en a plusieurs, PROTEIN_MIN_DISTINCT
 * catégories de protéines au midi, ramenées au nombre de catégories atteignables avec `foods` pour la
 * tranche), et recette congelable pour un repas au congélateur (plat ET fruit). Une recette générée qui enfreint une de ces règles est un échec
 * de génération (nouvel essai, puis échec du repas).
 */
async function fill(p: FillParams): Promise<FillResult> {
  const byId = new Map(p.foods.map((f) => [f.id, f]))
  const bandInfo = AGE_BANDS[p.band]
  const cap = PROTEIN_DAILY_CAP_G[p.band]
  const mains = [...p.mains]
  const fruits = [...p.fruits]
  const reasons: string[] = []
  const addReason = (r: string): void => {
    if (reasons.length < MAX_REASONS && !reasons.includes(r)) reasons.push(r)
  }

  const label = (idx: number, kind: 'main' | 'fruit'): string =>
    `${p.positions[idx].day} ${p.positions[idx].slot}${kind === 'fruit' ? ' (fruit)' : ''}`
  /** Autre plat du même jour. */
  const partner = p.positions.map((pos, i) => p.positions.findIndex((q, j) => j !== i && q.day === pos.day))
  const midi = p.positions.flatMap((pos, i) => (pos.slot === 'midi' ? [i] : []))
  const textureNeed = Math.min(2, bandInfo.textures.length)
  // Catégories de protéines atteignables : au moins un aliment du référentiel adapté à la tranche (âge min.).
  const reachableProteins = PROTEIN_CATEGORIES.filter((c) =>
    p.foods.some((f) => f.category === c && f.minAgeMonths <= bandInfo.minMonths),
  )
  const proteinNeed = Math.min(PROTEIN_MIN_DISTINCT, midi.length, reachableProteins.length)

  // Réservations des générations en cours (indice du plat -> préférence demandée).
  const reservedTexture = new Map<number, Texture>()
  const reservedProtein = new Map<number, FoodCategory>()

  const usage = (id: string): number =>
    [...mains, ...fruits].filter((r) => r !== null && r.id === id).length
  const textureOf = (r: Recipe): Texture | undefined => r.textures[p.band]
  const catOf = (r: Recipe): FoodCategory | 'none' => proteinCategoryWith(r, byId)
  const mainTextures = (skip: number): Set<Texture> => {
    const set = new Set<Texture>()
    mains.forEach((m, i) => {
      const t = m && i !== skip ? textureOf(m) : undefined
      if (t) set.add(t)
    })
    return set
  }
  const midiProteins = (skip: number): Set<FoodCategory> => {
    const set = new Set<FoodCategory>()
    for (const i of midi) {
      const m = mains[i]
      if (!m || i === skip) continue
      const c = catOf(m)
      if (c !== 'none') set.add(c)
    }
    return set
  }

  /** Plafond journalier de protéines animales, avec l'autre plat du jour. */
  const capOk = (idx: number, r: Recipe): boolean => {
    const other = partner[idx] >= 0 ? mains[partner[idx]] : null
    return animalProteinGrams(r, byId) + (other ? animalProteinGrams(other, byId) : 0) <= cap
  }

  /**
   * La variété reste-t-elle atteignable si `r` est posée à l'indice `idx` ? Chaque plat encore vide peut
   * ajouter au plus une valeur nouvelle. Si l'objectif était déjà hors d'atteinte sans cette recette
   * (semaine existante, remplacement d'un repas du soir...), il ne contraint pas le choix.
   */
  const varietyOk = (idx: number, r: Recipe): boolean => {
    const textures = mainTextures(idx)
    const unfilled = mains.filter((m, i) => m === null && i !== idx).length
    if (textures.size + unfilled + 1 >= textureNeed) {
      const t = textureOf(r)
      if (t) textures.add(t)
      if (textures.size + unfilled < textureNeed) return false
    }
    const isMidi = midi.includes(idx)
    const proteins = midiProteins(idx)
    const unfilledMidi = midi.filter((i) => mains[i] === null && i !== idx).length
    if (proteins.size + unfilledMidi + (isMidi ? 1 : 0) >= proteinNeed) {
      const c = catOf(r)
      if (isMidi && c !== 'none') proteins.add(c)
      if (proteins.size + unfilledMidi < proteinNeed) return false
    }
    return true
  }

  const usedTitles = (): Set<string> =>
    new Set([...p.excludedTitles, ...[...mains, ...fruits].flatMap((r) => (r ? [r.title] : []))].map(normTitle))

  /** Raisons pour lesquelles `r` ne peut pas être posée (liste vide = acceptable). Hors validateRecipe. */
  const placementProblems = (kind: 'main' | 'fruit', idx: number, r: Recipe): string[] => {
    const problems: string[] = []
    const expectedSlot = kind === 'main' ? p.positions[idx].slot : 'fruit'
    if (r.mealSlot !== expectedSlot) problems.push(`la recette est prévue pour « ${r.mealSlot} », pas « ${expectedSlot} ».`)
    if (p.positions[idx].storage === 'congelateur' && !r.freezable) {
      problems.push('recette non congelable pour un repas au congélateur.')
    }
    if (p.excludedIds.has(r.id) || usage(r.id) >= MAX_USES) problems.push('recette déjà utilisée (historique ou 2 fois cette semaine).')
    if (kind === 'main') {
      if (!capOk(idx, r)) problems.push(`plafond journalier de protéines animales dépassé (${cap} g avec l'autre repas du jour).`)
      if (!varietyOk(idx, r)) problems.push('la variété des textures ou des protéines ne serait plus atteignable.')
    }
    return problems
  }

  const complete = (): boolean => mains.every((m) => m !== null) && fruits.every((f) => f !== null)

  const libraryFill = (allowFrozen: boolean): void => {
    const ctx = { band: p.band, month: p.month, foods: p.foods, allowFrozen, excludedAllergens: p.excludedAllergens }
    const valid = p.library.filter((r) => validateRecipe(r, ctx).length === 0)

    p.positions.forEach((pos, idx) => {
      if (mains[idx] !== null) return
      const textures = mainTextures(idx)
      const proteins = midiProteins(idx)
      let best: { recipe: Recipe; score: number } | null = null
      for (const r of valid) {
        if (placementProblems('main', idx, r).length > 0) continue
        const t = textureOf(r)
        const c = catOf(r)
        const score =
          (usage(r.id) === 0 ? 4 : 0) +
          (pos.slot === 'midi' && c !== 'none' && !proteins.has(c) ? 2 : 0) +
          (t && !textures.has(t) ? 1 : 0) +
          p.rng() * 0.9
        if (!best || score > best.score) best = { recipe: r, score }
      }
      if (best) mains[idx] = best.recipe
    })

    p.positions.forEach((_, idx) => {
      if (fruits[idx] !== null) return
      let best: { recipe: Recipe; score: number } | null = null
      for (const r of valid) {
        if (placementProblems('fruit', idx, r).length > 0) continue
        const score = (usage(r.id) === 0 ? 4 : 0) + p.rng() * 0.9
        if (!best || score > best.score) best = { recipe: r, score }
      }
      if (best) fruits[idx] = best.recipe
    })
  }

  interface Task {
    kind: 'main' | 'fruit'
    idx: number
  }

  const generate = async (allowFrozen: boolean): Promise<void> => {
    const ctx = { band: p.band, month: p.month, foods: p.foods, allowFrozen, excludedAllergens: p.excludedAllergens }
    const tasks: Task[] = [
      ...mains.flatMap((m, idx) => (m === null ? [{ kind: 'main' as const, idx }] : [])),
      ...fruits.flatMap((f, idx) => (f === null ? [{ kind: 'fruit' as const, idx }] : [])),
    ]

    let fatal: { error: unknown } | null = null

    await runPool(tasks, GENERATION_CONCURRENCY, async ({ kind, idx }) => {
      if (fatal) return
      const failedTitles: string[] = []
      const slot = kind === 'main' ? p.positions[idx].slot : 'fruit'
      try {
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !fatal; attempt++) {
          // Ce qui manque, vu au moment de l'appel (plats posés + générations en cours).
          let preferTexture: Texture | undefined
          let preferProtein: FoodCategory | undefined
          if (kind === 'main') {
            const textures = mainTextures(idx)
            for (const [i, t] of reservedTexture) if (i !== idx) textures.add(t)
            preferTexture = textures.size < textureNeed ? bandInfo.textures.find((t) => !textures.has(t)) : undefined
            if (midi.includes(idx)) {
              const proteins = midiProteins(idx)
              for (const [i, c] of reservedProtein) if (i !== idx) proteins.add(c)
              preferProtein = reachableProteins.find((c) => !proteins.has(c))
            }
            if (preferTexture) reservedTexture.set(idx, preferTexture)
            else reservedTexture.delete(idx)
            if (preferProtein) reservedProtein.set(idx, preferProtein)
            else reservedProtein.delete(idx)
          }
          const sameKindTitles = (kind === 'main' ? mains : fruits).flatMap((r) => (r ? [r.title] : []))
          const request: GenerationRequest = {
            band: p.band,
            month: p.month,
            slot,
            ...(preferTexture && { preferTexture }),
            ...(preferProtein && { preferProtein }),
            avoidTitles: [...new Set([...p.excludedTitles, ...sameKindTitles, ...failedTitles])],
            allowFrozen,
            ...(p.positions[idx].storage === 'congelateur' && { mustBeFreezable: true }),
          }

          let recipe: Recipe
          try {
            recipe = await p.generator(request)
            if (fatal) return
          } catch (error) {
            if (isFatalError(error)) {
              // Le premier échec fatal arrête tout : les autres tâches ne lancent plus d'appel.
              fatal ??= { error }
              return
            }
            addReason(`${label(idx, kind)} : génération impossible (${error instanceof Error ? error.message : String(error)}).`)
            continue
          }

          // Une recette mal formée (champ manquant, valeur nulle...) est un échec de génération comme un autre.
          let problems: string[]
          try {
            if (!recipe || !Array.isArray(recipe.ingredients) || typeof recipe.title !== 'string') {
              problems = ['recette générée illisible.']
            } else {
              problems = validateRecipe(recipe, ctx).map((v) => v.message)
              problems.push(...placementProblems(kind, idx, recipe))
              if (usedTitles().has(normTitle(recipe.title))) problems.push('titre déjà utilisé.')
            }
          } catch (error) {
            problems = [`recette générée illisible (${error instanceof Error ? error.message : String(error)}).`]
          }
          if (problems.length === 0) {
            if (kind === 'main') mains[idx] = recipe
            else fruits[idx] = recipe
            return
          }
          if (typeof recipe?.title === 'string') failedTitles.push(recipe.title)
          addReason(`${label(idx, kind)} : ${problems.join(' ')}`)
        }
      } finally {
        reservedTexture.delete(idx)
        reservedProtein.delete(idx)
      }
    })

    // Tous les workers sont terminés (aucun ne modifie plus l'état) : l'erreur fatale remonte telle quelle.
    if (fatal) throw (fatal as { error: unknown }).error
  }

  for (const allowFrozen of [false, true]) {
    libraryFill(allowFrozen)
    if (complete()) break
    await generate(allowFrozen)
    if (complete()) break
  }

  const missing = p.positions.filter((_, i) => mains[i] === null || fruits[i] === null).length
  return { mains, fruits, missing, reasons }
}

/** Garde-fou : un repas du congélateur n'a jamais de recette non congelable (déjà garanti par fill). */
function assertFreezerInvariant(meals: Meal[]): void {
  for (const m of meals) {
    if (m.storage === 'congelateur' && !(m.main.freezable && m.fruit.freezable)) {
      throw new Error(`Repas ${m.day} ${m.slot} : recette non congelable placée au congélateur.`)
    }
  }
}

const uniqueById = (recipes: Recipe[]): Recipe[] => [...new Map(recipes.map((r) => [r.id, r])).values()]

const titlesOf = (library: Recipe[], ids: Iterable<string>): string[] => {
  const wanted = new Set(ids)
  return library.filter((r) => wanted.has(r.id)).map((r) => r.title)
}

const dedupe = (titles: string[]): string[] => [...new Set(titles)]

/**
 * Compose les 12 repas (lundi à samedi, midi et soir ; plat + fruit). La saison est celle du mois du LUNDI
 * (seasonMonthOf). Lève WeekIncompleteError (avec le nombre de repas manquants) si la semaine ne peut pas
 * être complétée, même avec les surgelés nature ; rien n'est alors renvoyé.
 */
export async function composeWeek(input: ComposeInput): Promise<Week> {
  const month = seasonMonthOf(input.mondayISO)
  const result = await fill({
    positions: POSITIONS,
    mains: POSITIONS.map(() => null),
    fruits: POSITIONS.map(() => null),
    band: input.band,
    month,
    foods: input.foods,
    library: uniqueById(input.library),
    excludedIds: new Set(input.history),
    excludedTitles: dedupe([...titlesOf(input.library, input.history), ...(input.avoidTitles ?? [])]),
    excludedAllergens: input.excludedAllergens ?? [],
    generator: input.generator,
    rng: input.rng ?? Math.random,
  })
  if (result.missing > 0) throw new WeekIncompleteError(result.missing, result.reasons)

  const meals: Meal[] = POSITIONS.map(({ day, slot, storage }, i) => ({
    day,
    slot,
    main: result.mains[i]!,
    fruit: result.fruits[i]!,
    storage,
  }))
  assertFreezerInvariant(meals)
  return { mondayISO: input.mondayISO, band: input.band, meals, checked: [] }
}

/**
 * Remplace le repas `index` (0 = lundi midi ... 11 = samedi soir) par un nouveau plat et un nouveau fruit,
 * les 11 autres repas restant identiques. Mêmes règles que composeWeek, vérifiées avec les 11 autres repas :
 * au plus 2 utilisations, plafond journalier avec l'autre repas du jour, historique, et recettes remplacées
 * exclues. La semaine (lundi, tranche d'âge) est celle de `week` ; `input.mondayISO` et `input.band` sont ignorés.
 * Lève RangeError si l'indice est hors de la semaine et WeekIncompleteError (missing: 1) sans remplaçant.
 */
export async function replaceMeal(week: Week, index: number, input: ComposeInput): Promise<Week> {
  if (!Number.isInteger(index) || index < 0 || index >= week.meals.length) {
    throw new RangeError(`Repas inexistant : ${index}.`)
  }
  const old = week.meals[index]
  const month = seasonMonthOf(week.mondayISO)
  const result = await fill({
    positions: week.meals.map(({ day, slot, storage }) => ({ day, slot, storage })),
    mains: week.meals.map((m, i) => (i === index ? null : m.main)),
    fruits: week.meals.map((m, i) => (i === index ? null : m.fruit)),
    band: week.band,
    month,
    foods: input.foods,
    library: uniqueById(input.library),
    excludedIds: new Set([...input.history, old.main.id, old.fruit.id]),
    excludedTitles: dedupe([
      ...titlesOf(input.library, input.history),
      ...(input.avoidTitles ?? []),
      old.main.title,
      old.fruit.title,
    ]),
    excludedAllergens: input.excludedAllergens ?? [],
    generator: input.generator,
    rng: input.rng ?? Math.random,
  })
  if (result.missing > 0) throw new WeekIncompleteError(result.missing, result.reasons)

  const meals = week.meals.map((m, i) =>
    i === index ? { ...m, main: result.mains[i]!, fruit: result.fruits[i]! } : m,
  )
  assertFreezerInvariant([meals[index]])
  return { ...week, meals }
}
