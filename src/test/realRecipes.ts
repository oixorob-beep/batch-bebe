import type { AgeBandId, Recipe, RecipeStep, Slot, Texture } from '@/domain/types'
import { validSteps } from './steps'

export interface RealRecipeOptions {
  band?: AgeBandId
  texture?: Texture
  steps?: RecipeStep[]
  slot?: Slot | 'fruit'
  title?: string
  id?: string
  freezable?: boolean
}

/** Recette de test sur des aliments réels : étapes valides par défaut (cuisson + mixer/écraser selon la texture). */
export function realRecipe(ids: [string, number][], opts: RealRecipeOptions = {}): Recipe {
  const band = opts.band ?? '12-24'
  const texture = opts.texture ?? 'morceaux'
  return {
    id: opts.id ?? 'r',
    title: opts.title ?? 'Test',
    origin: 'generee',
    mealSlot: opts.slot ?? 'midi',
    minAgeMonths: 6,
    maxAgeMonths: 36,
    ingredients: ids.map(([foodId, gramsPerPortion]) => ({ foodId, gramsPerPortion })),
    portions: 4,
    textures: { [band]: texture },
    freezable: opts.freezable ?? true,
    steps: opts.steps ?? validSteps(ids.map(([foodId]) => foodId), texture),
  }
}
