import {
  Blend,
  ChefHat,
  Cloud,
  CookingPot,
  Flame,
  Hammer,
  type LucideIcon,
  Scale,
  Snowflake,
  UtensilsCrossed,
  Wind,
} from 'lucide-react'
import type { CSSProperties } from 'react'
import type { Food, FoodCategory, Operation, Recipe, Texture } from '../domain/types'
import { FALLBACK_ICON, iconFor } from './icons'

/** Pictogrammes des étapes : libellé français, icône lucide, paire pastel fond / texte (contraste >= 4,5:1). */
export const PICTOGRAMS: Record<
  Operation,
  { label: string; icon: LucideIcon; bg: string; fg: string }
> = {
  preparer: { label: 'Préparer', icon: ChefHat, bg: '#E3F0E6', fg: '#2F6B45' },
  four: { label: 'Four', icon: Flame, bg: '#FCEBD2', fg: '#8A5314' },
  vapeur: { label: 'Vapeur', icon: Cloud, bg: '#E1EEF5', fg: '#2D5A78' },
  casserole: { label: 'Casserole', icon: CookingPot, bg: '#F9DDD3', fg: '#8F3F26' },
  poele: { label: 'Poêle', icon: UtensilsCrossed, bg: '#F6E3C5', fg: '#7A4A0E' },
  mixer: { label: 'Mixer', icon: Blend, bg: '#EADFF3', fg: '#5B3A7A' },
  ecraser: { label: 'Écraser', icon: Hammer, bg: '#F3E7D3', fg: '#6B4F1D' },
  refroidir: { label: 'Refroidir', icon: Wind, bg: '#DDEFF0', fg: '#1F5F66' },
  portionner: { label: 'Portionner', icon: Scale, bg: '#F2E1EA', fg: '#7A3B58' },
  congeler: { label: 'Congeler', icon: Snowflake, bg: '#E0E8F7', fg: '#2F4A85' },
}

/** Pictogramme d'une opération : petit (pastille) ou grand (carte illustrée d'une étape). */
export function Pictogram({ op, size = 'sm' }: { op: Operation; size?: 'sm' | 'lg' }) {
  const { label, icon: Icon, bg, fg } = PICTOGRAMS[op]
  if (size === 'lg') {
    return (
      <div
        role="img"
        aria-label={label}
        className="flex items-center justify-center rounded-[16px] p-4"
        style={{ backgroundColor: bg, color: fg }}
      >
        <div
          data-disc
          className="flex items-center justify-center rounded-full bg-white"
          style={{ width: 76, height: 76 }}
        >
          <Icon width={42} height={42} aria-hidden="true" />
        </div>
      </div>
    )
  }
  return (
    <span
      role="img"
      aria-label={label}
      className="inline-flex size-9 items-center justify-center rounded-full"
      style={{ backgroundColor: bg, color: fg }}
    >
      <Icon width={20} height={20} aria-hidden="true" />
    </span>
  )
}

type Tint = { bg: string; fg: string }

/** Teintes pastel des vignettes selon la catégorie de l'ingrédient principal (contraste >= 4,5:1). */
export const THUMB_TINTS = {
  legume: { bg: '#E3F0E6', fg: '#2F6B45' },
  fruit: { bg: '#FCEBD2', fg: '#8A5314' },
  viande: { bg: '#F9DDD3', fg: '#8F3F26' },
  feculent: { bg: '#F3E7D3', fg: '#6B4F1D' },
  laitier: { bg: '#E2E9F0', fg: '#3A4F66' },
  autre: { bg: '#FBF6EE', fg: '#5F6F63' },
} as const satisfies Record<string, Tint>

const TINT_BY_CATEGORY: Record<FoodCategory, keyof typeof THUMB_TINTS> = {
  legume: 'legume',
  fruit: 'fruit',
  viande: 'viande',
  poisson: 'viande',
  oeuf: 'viande',
  feculent: 'feculent',
  legumineuse: 'feculent',
  laitier: 'laitier',
  'matiere-grasse': 'autre',
  'herbe-epice': 'autre',
  autre: 'autre',
}

/** Seules les URL objet et les images raster en data: sont affichées (jamais d'URL distante : pas de pistage). */
const SAFE_PHOTO_URL = /^(blob:|data:image\/(png|jpe?g|webp|gif);)/

/**
 * Vignette ronde d'une recette : la photo si elle existe (`photoUrl` est une URL objet ou data fournie par
 * l'application, jamais une URL venue d'une page : toute autre URL est ignorée), sinon au plus trois icônes
 * d'ingrédients sur fond pastel.
 */
export function RecipeThumb({
  recipe,
  foods,
  size = 40,
  photoUrl,
}: {
  recipe: Recipe
  foods: Food[]
  size?: number
  photoUrl?: string
}) {
  const box: CSSProperties = { width: size, height: size }
  if (recipe.image?.kind === 'photo' && photoUrl && SAFE_PHOTO_URL.test(photoUrl)) {
    return (
      <img
        src={photoUrl}
        alt={recipe.title}
        loading="lazy"
        className="shrink-0 rounded-full object-cover"
        style={box}
      />
    )
  }

  const byId = new Map(foods.map((f) => [f.id, f]))
  const sorted = [...recipe.ingredients].sort((a, b) => b.gramsPerPortion - a.gramsPerPortion)
  const names: string[] = []
  for (const ing of sorted) {
    const name = byId.get(ing.foodId)?.icon ?? ''
    const resolved = iconFor(name) === FALLBACK_ICON ? 'Utensils' : name
    if (!names.includes(resolved)) names.push(resolved)
    if (names.length === 3) break
  }
  if (names.length === 0) names.push('Utensils')

  const mainCategory = byId.get(sorted[0]?.foodId ?? '')?.category
  const tint = THUMB_TINTS[mainCategory ? TINT_BY_CATEGORY[mainCategory] : 'autre']
  const iconSize = Math.max(10, Math.round(size * (names.length === 1 ? 0.5 : names.length === 2 ? 0.4 : 0.32)))

  return (
    <span
      role="img"
      aria-label={recipe.title}
      className="inline-flex shrink-0 flex-wrap content-center items-center justify-center gap-px overflow-hidden rounded-full p-1"
      style={{ ...box, backgroundColor: tint.bg, color: tint.fg }}
    >
      {names.map((name) => {
        const Icon = iconFor(name)
        return <Icon key={name} width={iconSize} height={iconSize} aria-hidden="true" />
      })}
    </span>
  )
}

const TEXTURE_CHIPS: Record<Texture, { label: string; className: string }> = {
  lisse: { label: 'lisse', className: 'bg-lisse-fond text-lisse-texte' },
  ecrase: { label: 'écrasé', className: 'bg-ecrase-fond text-ecrase-texte' },
  morceaux: { label: 'morceaux', className: 'bg-morceaux-fond text-morceaux-texte' },
}

/** Pastille de texture aux couleurs de la palette (theme.css). */
export function TextureChip({ texture }: { texture: Texture }) {
  const { label, className } = TEXTURE_CHIPS[texture]
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${className}`}
    >
      {label}
    </span>
  )
}
