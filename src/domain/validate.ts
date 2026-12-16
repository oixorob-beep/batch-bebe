import { AGE_BANDS } from './ages'
import { PAIRINGS, type Pairings } from '../data/pairings'
import { PORTION_RANGES } from '../data/portions'
import { isFrozenSubstitute, isInSeason } from './season'
import type { AgeBandId, Food, FoodCategory, Recipe } from './types'

export interface Violation {
  code:
    | 'AGE_MIN'
    | 'ALLERGEN'
    | 'OUT_OF_SEASON'
    | 'SALT_SUGAR'
    | 'TEXTURE'
    | 'PAIRING'
    | 'QUANTITY'
    | 'UNKNOWN_FOOD'
    | 'NO_INGREDIENTS'
    | 'CHOKING'
    | 'TEXTURE_STEP'
    | 'TEXT'
  foodId?: string
  message: string
}

export interface ValidationContext {
  band: AgeBandId
  month: number
  foods: Food[]
  allowFrozen: boolean
  excludedAllergens?: string[]
}

const sameUnordered = (p: [string, string], a: string, b: string): boolean =>
  (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a)

/** Paire de familles déclarée dans `forbidden` (dans un sens ou dans l'autre). */
export function areFamiliesForbidden(a: string, b: string, pairings: Pairings = PAIRINGS): boolean {
  return pairings.forbidden.some((p) => sameUnordered(p, a, b))
}

/**
 * Compatibilité de deux familles de saveurs, symétrique par définition : une paire interdite est toujours
 * refusée ; sinon deux familles sont compatibles si elles sont identiques, si elles appartiennent au même
 * groupe, ou si l'une des deux liste l'autre dans `compatible`. Une famille absente de la table n'est
 * compatible avec aucune autre (lecture la plus prudente).
 */
export function areFamiliesCompatible(a: string, b: string, pairings: Pairings = PAIRINGS): boolean {
  if (areFamiliesForbidden(a, b, pairings)) return false
  if (a === b) return true
  if ((pairings.groups ?? []).some((g) => g.includes(a) && g.includes(b))) return true
  return (pairings.compatible[a] ?? []).includes(b) || (pairings.compatible[b] ?? []).includes(a)
}

/** Matières grasses et herbes/épices : exemptées du contrôle de compatibilité (pas des paires interdites). */
const isCompatibilityExempt = (f: Food): boolean =>
  f.category === 'matiere-grasse' || f.category === 'herbe-epice'

const CATEGORY_LABELS: Record<FoodCategory, string> = {
  legume: 'légumes',
  fruit: 'fruits',
  feculent: 'féculents',
  viande: 'viandes',
  poisson: 'poissons',
  oeuf: 'oeufs',
  legumineuse: 'légumineuses',
  laitier: 'produits laitiers',
  'matiere-grasse': 'matières grasses',
  'herbe-epice': 'herbes et épices',
  autre: 'autres aliments',
}

const COOKING_OPS: ReadonlySet<string> = new Set(['vapeur', 'four', 'casserole', 'poele'])

/** Minuscules, sans accents, tout ce qui n'est pas lettre ou chiffre devient une espace ; entouré d'espaces. */
const normalizeText = (text: string): string =>
  ` ${text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `

/** Mots interdits dans le texte libre (titre, notes d'étapes) : sel, sucre, miel, poivre, piment, aliments entiers, noix. */
const FORBIDDEN_LIST = [
  'sel', 'sels', 'saler', 'salé', 'salée', 'salés', 'salées', 'sucre', 'sucrer', 'sucré', 'sucrée', 'sucrés', 'sucrées',
  'miel', 'miels', 'poivre', 'poivres', 'poivrer', 'poivré', 'poivrée', 'piment', 'piments',
  'sirop', 'cassonade', 'agave', 'bouillon',
  'entier', 'entière', 'entiers', 'entières', 'noix', 'cacahuète', 'cacahuètes',
  'amande', 'amandes', 'noisette', 'noisettes', 'pistache', 'pistaches', 'cajou', 'arachide', 'arachides',
]
/** Expressions interdites (le mot seul est admis : « lait de soja », « pousses de soja »). */
const FORBIDDEN_PHRASE_LIST = ['sauce soja', 'sauce de soja']
const FORBIDDEN_PHRASES: ReadonlyMap<string, string> = new Map(FORBIDDEN_PHRASE_LIST.map((p) => [normalizeText(p), p]))
/** Forme normalisée → forme affichée (avec accents). */
const FORBIDDEN_WORDS: ReadonlyMap<string, string> = new Map(FORBIDDEN_LIST.map((w) => [normalizeText(w).trim(), w]))

/** Tournures étroites qui neutralisent un mot interdit (comparées après normalisation). */
const ALLOWED_PHRASES: readonly string[] = [
  'sans sel ni sucre',
  'sans sucre ni sel',
  'sans sel ni poivre',
  'sans sel',
  'sans sucre',
  'sans miel',
  'sans poivre',
  'lait entier',
  'blé entier',
  'noix de saint-jacques',
  'noix de beurre',
  'noix de coco',
  'pas de sel',
  'pas de sucre',
  'naturellement sucré',
  'naturellement sucrée',
  'naturellement sucrés',
  'naturellement sucrées',
  'sans sel ajouté',
  'noisette de beurre',
  'poudre d\'amande',
  'amande en poudre',
  'poudre de noisette',
  'noisette en poudre',
  'bouillon de cuisson',
  'eau de cuisson',
].map((p) => normalizeText(p))

/** Mots interdits trouvés dans un texte libre, après retrait des tournures autorisées. */
export function forbiddenWordsIn(text: string): string[] {
  let t = normalizeText(text)
  for (const phrase of ALLOWED_PHRASES) t = t.split(phrase).join(' ')
  const phrases = [...FORBIDDEN_PHRASES].flatMap(([normalized, shown]) => (t.includes(normalized) ? [shown] : []))
  return [...new Set([...t.split(' ').flatMap((w) => FORBIDDEN_WORDS.get(w) ?? []), ...phrases])]
}

/** Contrôle déterministe d'une recette : toutes les violations sont collectées ; [] = acceptée. */
export function validateRecipe(recipe: Recipe, ctx: ValidationContext): Violation[] {
  const violations: Violation[] = []
  const byId = new Map(ctx.foods.map((f) => [f.id, f]))
  const bandInfo = AGE_BANDS[ctx.band]
  const ranges = PORTION_RANGES[ctx.band]
  const excluded = new Set(ctx.excludedAllergens ?? [])
  const known: Food[] = []
  const byCategory = new Map<FoodCategory, { grams: number; foods: { food: Food; grams: number }[] }>()

  if (recipe.ingredients.length === 0) {
    violations.push({ code: 'NO_INGREDIENTS', message: 'La recette ne contient aucun ingrédient.' })
  }

  // Un aliment présent plusieurs fois est contrôlé une seule fois, quantités cumulées.
  const merged = new Map<string, { grams: number; valid: boolean }>()
  for (const ing of recipe.ingredients) {
    const entry = merged.get(ing.foodId) ?? { grams: 0, valid: true }
    if (!Number.isFinite(ing.gramsPerPortion) || ing.gramsPerPortion <= 0) entry.valid = false
    entry.grams += ing.gramsPerPortion
    merged.set(ing.foodId, entry)
  }

  for (const [foodId, { grams, valid }] of merged) {
    const food = byId.get(foodId)
    if (!food) {
      violations.push({
        code: 'UNKNOWN_FOOD',
        foodId,
        message: `Aliment inconnu : ${foodId}.`,
      })
      continue
    }

    // Sel et sucre : jamais ajoutés ; aucun autre contrôle sur eux.
    if (food.neverAdded) {
      violations.push({
        code: 'SALT_SUGAR',
        foodId: food.id,
        message: `${food.name} ne doit jamais être ajouté.`,
      })
      continue
    }
    known.push(food)

    if (food.minAgeMonths > bandInfo.minMonths) {
      violations.push({
        code: 'AGE_MIN',
        foodId: food.id,
        message: `${food.name} n'est pas adapté avant ${food.minAgeMonths} mois (tranche ${bandInfo.label}).`,
      })
    }

    const hit = food.allergens.filter((a) => excluded.has(a))
    if (hit.length > 0) {
      violations.push({
        code: 'ALLERGEN',
        foodId: food.id,
        message: `${food.name} contient un allergène exclu : ${hit.join(', ')}.`,
      })
    }

    if (!isInSeason(food, ctx.month) && !(ctx.allowFrozen && isFrozenSubstitute(food, ctx.month))) {
      violations.push({
        code: 'OUT_OF_SEASON',
        foodId: food.id,
        message: `${food.name} n'est pas de saison ce mois-ci.`,
      })
    }

    if (!valid) {
      violations.push({
        code: 'QUANTITY',
        foodId: food.id,
        message: `${food.name} : quantité invalide (un nombre de grammes positif est attendu).`,
      })
    } else {
      const entry = byCategory.get(food.category) ?? { grams: 0, foods: [] }
      entry.grams += grams
      entry.foods.push({ food, grams })
      byCategory.set(food.category, entry)
    }
  }

  // Quantités : cumulées PAR CATÉGORIE (trois légumes de 150 g font 450 g de légumes), puis comparées à la fourchette.
  for (const [category, { grams, foods }] of byCategory) {
    const range = ranges[category]
    if (!range || (grams >= range.minG && grams <= range.maxG)) continue
    const biggest = foods.reduce((a, b) => (b.grams > a.grams ? b : a))
    const total = Math.round(grams * 10) / 10
    violations.push({
      code: 'QUANTITY',
      foodId: biggest.food.id,
      message:
        foods.length === 1
          ? `${biggest.food.name} : ${total} g par portion, attendu de ${range.minG} à ${range.maxG} g.`
          : `${CATEGORY_LABELS[category]} (${foods.map((f) => f.food.name).join(', ')}) : ${total} g par portion au total, attendu de ${range.minG} à ${range.maxG} g.`,
    })
  }

  const texture = recipe.textures[ctx.band]
  if (!texture) {
    violations.push({
      code: 'TEXTURE',
      message: `Aucune texture prévue pour la tranche ${bandInfo.label}.`,
    })
  } else if (!bandInfo.textures.includes(texture)) {
    violations.push({
      code: 'TEXTURE',
      message: `Texture « ${texture} » non adaptée à la tranche ${bandInfo.label}.`,
    })
  }

  // Texture déclarée : elle exige une étape qui la produit (et, plus bas, que les aliments à risque y soient cités).
  if (texture === 'lisse' && !recipe.steps.some((s) => s.op === 'mixer')) {
    violations.push({
      code: 'TEXTURE_STEP',
      message: 'Texture « lisse » : la recette doit comporter une étape « mixer ».',
    })
  } else if (texture === 'ecrase' && !recipe.steps.some((s) => s.op === 'mixer' || s.op === 'ecraser')) {
    violations.push({
      code: 'TEXTURE_STEP',
      message: 'Texture « écrasé » : la recette doit comporter une étape « mixer » ou « écraser ».',
    })
  }
  if (texture) {
    const citedBy = (ops: readonly string[]): Set<string> =>
      new Set(recipe.steps.filter((s) => ops.includes(s.op)).flatMap((s) => s.foodIds))
    const cooked = citedBy([...COOKING_OPS])
    const mixed = citedBy(['mixer'])
    const mashed = citedBy(['mixer', 'ecraser'])
    for (const food of known) {
      if (!food.chokingRisk) continue
      if (food.chokingRisk === 'rond' || food.chokingRisk === 'sec') {
        const shape = food.chokingRisk === 'rond' ? 'rond' : 'sec et collant'
        if (texture === 'morceaux') {
          violations.push({
            code: 'CHOKING',
            foodId: food.id,
            message: `${food.name} (${shape}) : risque d'étouffement, uniquement mixé ou écrasé (texture lisse ou écrasé), jamais en morceaux.`,
          })
        } else if (!(texture === 'lisse' ? mixed : mashed).has(food.id)) {
          violations.push({
            code: 'CHOKING',
            foodId: food.id,
            message: `${food.name} (${shape}) : risque d'étouffement, il doit être cité dans les foodIds de l'étape ${
              texture === 'lisse' ? '« mixer »' : '« mixer » ou « écraser »'
            } qui le réduit en purée (texture ${texture === 'lisse' ? 'lisse' : 'écrasé'}).`,
          })
        }
      } else if (food.chokingRisk === 'dur-cru') {
        if (texture === 'morceaux' && !cooked.has(food.id)) {
          violations.push({
            code: 'CHOKING',
            foodId: food.id,
            message: `${food.name} est dur à l'état cru : en morceaux, il doit être cuit (une étape vapeur, four, casserole ou poêle doit le citer dans foodIds).`,
          })
        } else if (texture !== 'morceaux' && !cooked.has(food.id) && !mixed.has(food.id)) {
          violations.push({
            code: 'CHOKING',
            foodId: food.id,
            message: `${food.name} est dur à l'état cru : il doit être cuit (étape vapeur, four, casserole ou poêle) ou mixé (étape « mixer »), et cité dans les foodIds de cette étape ; l'écraser à la fourchette ne suffit pas.`,
          })
        }
      }
    }
  }

  // Texte libre : titre et notes d'étapes ne doivent contenir ni sel, sucre, miel, poivre, piment, ni aliment entier ou noix.
  const texts = [recipe.title, ...recipe.steps.map((s) => s.note)]
  const words = [...new Set(texts.flatMap((t) => forbiddenWordsIn(t ?? '')))]
  if (words.length > 0) {
    violations.push({
      code: 'TEXT',
      message: `Le texte (titre ou notes) contient des mots interdits : ${words.map((w) => `« ${w} »`).join(', ')} (pas de sel, sucre, miel, poivre, piment, aliments entiers ni noix).`,
    })
  }

  // Associations : chaque paire d'aliments distincts du plat (une violation par paire).
  const seen = new Set<string>()
  for (let i = 0; i < known.length; i++) {
    for (let j = i + 1; j < known.length; j++) {
      const a = known[i]
      const b = known[j]
      if (a.id === b.id) continue
      const key = [a.id, b.id].sort().join('|')
      if (seen.has(key)) continue
      seen.add(key)
      const ok =
        isCompatibilityExempt(a) || isCompatibilityExempt(b)
          ? !areFamiliesForbidden(a.flavorFamily, b.flavorFamily)
          : areFamiliesCompatible(a.flavorFamily, b.flavorFamily)
      if (!ok) {
        violations.push({
          code: 'PAIRING',
          foodId: b.id,
          message: `${a.name} et ${b.name} ne s'associent pas dans un même plat.`,
        })
      }
    }
  }

  return violations
}
