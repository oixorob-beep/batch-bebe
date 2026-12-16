import { AGE_BANDS } from './ages'
import { PAIRINGS, type Pairings } from '../data/pairings'
import { PORTION_RANGES } from '../data/portions'
import { isFrozenSubstitute, isInSeason } from './season'
import type { AgeBandId, Food, Recipe } from './types'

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

/** Contrôle déterministe d'une recette : toutes les violations sont collectées ; [] = acceptée. */
export function validateRecipe(recipe: Recipe, ctx: ValidationContext): Violation[] {
  const violations: Violation[] = []
  const byId = new Map(ctx.foods.map((f) => [f.id, f]))
  const bandInfo = AGE_BANDS[ctx.band]
  const ranges = PORTION_RANGES[ctx.band]
  const excluded = new Set(ctx.excludedAllergens ?? [])
  const known: Food[] = []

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
      const range = ranges[food.category]
      if (range && !(grams >= range.minG && grams <= range.maxG)) {
        violations.push({
          code: 'QUANTITY',
          foodId: food.id,
          message: `${food.name} : ${grams} g par portion, attendu de ${range.minG} à ${range.maxG} g.`,
        })
      }
    }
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
