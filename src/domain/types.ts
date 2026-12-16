export type AgeBandId = '6-8' | '9-12' | '12-24' | '24-36'
export type Texture = 'lisse' | 'ecrase' | 'morceaux'
export type Slot = 'midi' | 'soir'
export type Day = 'lundi' | 'mardi' | 'mercredi' | 'jeudi' | 'vendredi' | 'samedi'

export type FoodCategory =
  | 'legume'
  | 'fruit'
  | 'feculent'
  | 'viande'
  | 'poisson'
  | 'oeuf'
  | 'legumineuse'
  | 'laitier'
  | 'matiere-grasse'
  | 'herbe-epice'
  | 'autre'

export type Aisle = 'fruits-legumes' | 'viandes-poissons' | 'cremerie' | 'epicerie' | 'surgeles'

export interface Food {
  id: string
  name: string
  category: FoodCategory
  /** Mois de saison (1-12) en France métropolitaine, ou 'all' toute l'année. */
  seasonMonths: number[] | 'all'
  minAgeMonths: number
  allergens: string[]
  flavorFamily: string
  aisle: Aisle
  /** Nom d'un pictogramme lucide-react. */
  icon: string
  pieceGrams?: number
  neverAdded?: boolean
  frozenAvailable?: boolean
  /** Risque d'étouffement selon la forme : rond (petit fruit/graine), dur-cru (dur à l'état cru), sec (fruit sec collant). */
  chokingRisk?: 'rond' | 'dur-cru' | 'sec'
}

export type Operation =
  | 'preparer'
  | 'vapeur'
  | 'four'
  | 'casserole'
  | 'poele'
  | 'mixer'
  | 'ecraser'
  | 'refroidir'
  | 'portionner'
  | 'congeler'

export interface RecipeStep {
  op: Operation
  foodIds: string[]
  minutes: number
  note: string
}

export interface Recipe {
  id: string
  title: string
  origin: 'importee' | 'generee'
  sourceUrl?: string
  mealSlot: Slot | 'fruit'
  minAgeMonths: number
  maxAgeMonths: number
  ingredients: { foodId: string; gramsPerPortion: number }[]
  portions: number
  textures: Partial<Record<AgeBandId, Texture>>
  freezable: boolean
  steps: RecipeStep[]
  image?: { kind: 'photo'; imageId: string } | { kind: 'icons' }
}

export interface Meal {
  day: Day
  slot: Slot
  main: Recipe
  fruit: Recipe
  storage: 'frigo' | 'congelateur'
}

export interface Week {
  mondayISO: string
  band: AgeBandId
  meals: Meal[]
  checked: string[]
}
