import { isFrozenSubstitute, seasonMonthOf } from './season'
import type { Aisle, Food, Week } from './types'

export interface ShoppingItem {
  foodId: string
  name: string
  /** Total de la semaine, arrondi au multiple de 10 g supérieur. */
  grams: number
  /** Nombre de pièces (arrondi au supérieur) quand l'aliment a un poids de pièce. */
  pieces?: number
  /** Légume ou fruit hors saison acheté surgelé nature. */
  frozen: boolean
}

export interface ShoppingGroup {
  aisle: Aisle
  label: string
  items: ShoppingItem[]
}

/** Ordre fixe des rayons dans la liste. */
const AISLES: { aisle: Aisle; label: string }[] = [
  { aisle: 'fruits-legumes', label: 'Fruits et légumes' },
  { aisle: 'viandes-poissons', label: 'Viandes et poissons' },
  { aisle: 'cremerie', label: 'Crémerie' },
  { aisle: 'epicerie', label: 'Épicerie' },
  { aisle: 'surgeles', label: 'Surgelés' },
]

/** Écarte le bruit de virgule flottante avant d'arrondir (ex. 30.000000000000004). */
const clean = (n: number): number => Math.round(n * 1e6) / 1e6

/**
 * Courses de la semaine. Chaque repas consomme UNE portion de son plat et UNE portion de son fruit :
 * total d'un aliment = somme, sur les 12 repas, des grammes par portion des deux recettes.
 * Le total est arrondi au multiple de 10 g supérieur (après addition, jamais par ligne).
 * Un aliment inconnu de `foods` est ignoré. La saison est celle du lundi de la semaine.
 */
export function buildShoppingList(week: Week, foods: Food[]): ShoppingGroup[] {
  const byId = new Map(foods.map((f) => [f.id, f]))
  const totals = new Map<string, number>()
  for (const meal of week.meals) {
    for (const recipe of [meal.main, meal.fruit]) {
      for (const ing of recipe.ingredients) {
        if (!byId.has(ing.foodId)) continue
        totals.set(ing.foodId, (totals.get(ing.foodId) ?? 0) + ing.gramsPerPortion)
      }
    }
  }
  if (totals.size === 0) return []

  const month = seasonMonthOf(week.mondayISO)
  const byAisle = new Map<Aisle, ShoppingItem[]>()
  for (const [foodId, rawTotal] of totals) {
    const food = byId.get(foodId) as Food
    const total = clean(rawTotal)
    if (total <= 0) continue
    const frozen = isFrozenSubstitute(food, month)
    const item: ShoppingItem = {
      foodId,
      name: food.name,
      grams: Math.ceil(total / 10) * 10,
      frozen,
    }
    if (!frozen && food.pieceGrams !== undefined && food.pieceGrams > 0) {
      item.pieces = Math.ceil(total / food.pieceGrams)
    }
    const aisle: Aisle = frozen ? 'surgeles' : food.aisle
    byAisle.set(aisle, [...(byAisle.get(aisle) ?? []), item])
  }

  return AISLES.filter(({ aisle }) => byAisle.has(aisle)).map(({ aisle, label }) => ({
    aisle,
    label,
    items: (byAisle.get(aisle) as ShoppingItem[]).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  }))
}

/** Texte à copier : libellé du rayon, puis une ligne par article ; rayons séparés par une ligne vide. */
export function shoppingToText(groups: ShoppingGroup[]): string {
  return groups
    .map((group) => {
      const lines = group.items.map((item) => {
        const qty =
          item.pieces !== undefined ? `${item.pieces} (≈ ${item.grams} g)` : `${item.grams} g`
        return `- ${item.name} : ${qty}${item.frozen ? ' (surgelé)' : ''}`
      })
      return [group.label, ...lines].join('\n')
    })
    .join('\n\n')
}
