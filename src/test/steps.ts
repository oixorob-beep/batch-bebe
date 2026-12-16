import type { RecipeStep, Texture } from '@/domain/types'

/**
 * Étapes de test qui respectent les règles de texture et d'étouffement de `validateRecipe` : une cuisson
 * (casserole) qui cite tous les aliments, puis « mixer » (lisse) ou « écraser » (écrasé) selon la texture.
 */
export function validSteps(foodIds: string[], texture: Texture): RecipeStep[] {
  const steps: RecipeStep[] = [{ op: 'casserole', foodIds, minutes: 15, note: 'Cuire doucement.' }]
  if (texture === 'lisse') steps.push({ op: 'mixer', foodIds, minutes: 5, note: 'Mixer très finement.' })
  if (texture === 'ecrase') steps.push({ op: 'ecraser', foodIds, minutes: 5, note: 'Écraser à la fourchette.' })
  return steps
}
