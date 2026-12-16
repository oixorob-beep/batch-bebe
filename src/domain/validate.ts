import { AGE_BANDS } from './ages'
import { PAIRINGS } from '../data/pairings'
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

/**
 * Deux aliments s'associent si leurs familles de saveurs sont identiques ou si l'une des deux
 * liste l'autre dans PAIRINGS.compatible (relation symétrique par définition). Une paire de
 * PAIRINGS.forbidden (familles, dans un sens ou dans l'autre) est toujours refusée. Une famille
 * absente de la table n'est compatible avec aucune autre : lecture la plus prudente.
 */
function isPairingOk(a: string, b: string): boolean {
  if (PAIRINGS.forbidden.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return false
  if (a === b) return true
  return (PAIRINGS.compatible[a] ?? []).includes(b) || (PAIRINGS.compatible[b] ?? []).includes(a)
}

/** Contrôle déterministe d'une recette : toutes les violations sont collectées ; [] = acceptée. */
export function validateRecipe(recipe: Recipe, ctx: ValidationContext): Violation[] {
  const violations: Violation[] = []
  const byId = new Map(ctx.foods.map((f) => [f.id, f]))
  const bandInfo = AGE_BANDS[ctx.band]
  const ranges = PORTION_RANGES[ctx.band]
  const excluded = new Set(ctx.excludedAllergens ?? [])
  const known: Food[] = []

  for (const ing of recipe.ingredients) {
    const food = byId.get(ing.foodId)
    if (!food) {
      violations.push({
        code: 'UNKNOWN_FOOD',
        foodId: ing.foodId,
        message: `Aliment inconnu : ${ing.foodId}.`,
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

    const range = ranges[food.category]
    if (range && (ing.gramsPerPortion < range.minG || ing.gramsPerPortion > range.maxG)) {
      violations.push({
        code: 'QUANTITY',
        foodId: food.id,
        message: `${food.name} : ${ing.gramsPerPortion} g par portion, attendu de ${range.minG} à ${range.maxG} g.`,
      })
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
      if (!isPairingOk(a.flavorFamily, b.flavorFamily)) {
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
