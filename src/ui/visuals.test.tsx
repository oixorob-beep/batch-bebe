import { render, screen } from '@testing-library/react'
import {
  Blend,
  CookingPot,
  Flame,
  Hammer,
  Snowflake,
  UtensilsCrossed,
} from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { FOODS } from '../data/foods'
import type { Food, Operation, Recipe, Texture } from '../domain/types'
import { FALLBACK_ICON, ICONS, iconFor } from './icons'
import { PICTOGRAMS, Pictogram, RecipeThumb, TextureChip, THUMB_TINTS } from './visuals'

function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Rapport de contraste WCAG entre deux couleurs #rrggbb. */
function contrastRatio(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}

const OPERATIONS: Operation[] = [
  'preparer',
  'vapeur',
  'four',
  'casserole',
  'poele',
  'mixer',
  'ecraser',
  'refroidir',
  'portionner',
  'congeler',
]

const food = (id: string, category: Food['category'], icon: string): Food => ({
  id,
  name: id,
  category,
  seasonMonths: 'all',
  minAgeMonths: 6,
  allergens: [],
  flavorFamily: 'x',
  aisle: 'epicerie',
  icon,
})

const FOODS_FIXTURE: Food[] = [
  food('carotte', 'legume', 'Carrot'),
  food('courgette', 'legume', 'LeafyGreen'),
  food('poulet', 'viande', 'Drumstick'),
  food('riz', 'feculent', 'Wheat'),
  food('pomme', 'fruit', 'Apple'),
  food('lait', 'laitier', 'Milk'),
  food('sel', 'autre', 'Sparkles'),
  food('carotte-bis', 'legume', 'Carrot'),
]

const recipe = (
  ingredients: Recipe['ingredients'],
  image?: Recipe['image'],
): Recipe => ({
  id: 'r1',
  title: 'Purée du dimanche',
  origin: 'generee',
  mealSlot: 'midi',
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients,
  portions: 4,
  textures: {},
  freezable: true,
  steps: [],
  ...(image && { image }),
})

describe('icons', () => {
  it('every Food.icon of FOODS is a key of ICONS', () => {
    const missing = [...new Set(FOODS.map((f) => f.icon))].filter((n) => !(n in ICONS))
    expect(missing).toEqual([])
  })

  it('iconFor falls back for an unknown name', () => {
    expect(iconFor('does-not-exist')).toBe(FALLBACK_ICON)
    expect(iconFor('Carrot')).toBe(ICONS.Carrot)
    expect(iconFor('Carrot')).not.toBe(FALLBACK_ICON)
  })
})

describe('PICTOGRAMS', () => {
  const labels: Record<Operation, string> = {
    preparer: 'Préparer',
    four: 'Four',
    vapeur: 'Vapeur',
    casserole: 'Casserole',
    poele: 'Poêle',
    mixer: 'Mixer',
    ecraser: 'Écraser',
    refroidir: 'Refroidir',
    portionner: 'Portionner',
    congeler: 'Congeler',
  }

  it('every operation has a pictogram with a French label and an icon', () => {
    expect(Object.keys(PICTOGRAMS).sort()).toEqual([...OPERATIONS].sort())
    for (const op of OPERATIONS) {
      expect(PICTOGRAMS[op].label).toBe(labels[op])
      expect(PICTOGRAMS[op].icon).toBeDefined()
    }
  })

  it('uses lucide icons that exist in the installed package', () => {
    expect(PICTOGRAMS.four.icon).toBe(Flame)
    expect(PICTOGRAMS.casserole.icon).toBe(CookingPot)
    expect(PICTOGRAMS.poele.icon).toBe(UtensilsCrossed)
    expect(PICTOGRAMS.mixer.icon).toBe(Blend)
    expect(PICTOGRAMS.ecraser.icon).toBe(Hammer)
    expect(PICTOGRAMS.congeler.icon).toBe(Snowflake)
  })

  it('has distinct colour pairs', () => {
    const pairs = OPERATIONS.map((op) => `${PICTOGRAMS[op].bg}/${PICTOGRAMS[op].fg}`)
    expect(new Set(pairs).size).toBe(OPERATIONS.length)
  })

  it('every pictogram pair has a contrast of at least 4.5:1', () => {
    for (const op of OPERATIONS) {
      expect(contrastRatio(PICTOGRAMS[op].fg, PICTOGRAMS[op].bg)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('Pictogram sm shows an accessible label, lg shows a 76 px disc with a 42 px icon', () => {
    const { container, rerender } = render(<Pictogram op="four" />)
    expect(screen.getByRole('img', { name: 'Four' })).toBeInTheDocument()
    rerender(<Pictogram op="four" size="lg" />)
    const img = screen.getByRole('img', { name: 'Four' })
    expect(img).toHaveStyle({ backgroundColor: PICTOGRAMS.four.bg })
    const disc = container.querySelector('[data-disc]') as HTMLElement
    expect(disc).toHaveStyle({ width: '76px', height: '76px' })
    expect(container.querySelector('svg')).toHaveAttribute('width', '42')
  })
})

describe('RecipeThumb', () => {
  it('RecipeThumb shows an img when the recipe has a photo', () => {
    const r = recipe([{ foodId: 'carotte', gramsPerPortion: 50 }], {
      kind: 'photo',
      imageId: 'i1',
    })
    render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} photoUrl="blob:http://localhost/abc" />)
    const img = screen.getByRole('img', { name: 'Purée du dimanche' })
    expect(img.tagName).toBe('IMG')
    expect(img).toHaveAttribute('src', 'blob:http://localhost/abc')
    expect(img).toHaveAttribute('loading', 'lazy')
  })

  it('does not render an img when photoUrl is missing even if the image kind is photo', () => {
    const r = recipe([{ foodId: 'carotte', gramsPerPortion: 50 }], {
      kind: 'photo',
      imageId: 'i1',
    })
    const { container } = render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} />)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('img', { name: 'Purée du dimanche' })).toBeInTheDocument()
  })

  it('rejects a photoUrl that is not a blob or a raster data URL and falls back to the icon disc', () => {
    const r = recipe([{ foodId: 'carotte', gramsPerPortion: 50 }], { kind: 'photo', imageId: 'i1' })
    for (const bad of [
      'http://example.com/a.png',
      'https://example.com/a.png',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,AAAA',
      'data:text/html;base64,AAAA',
      '//example.com/a.png',
    ]) {
      const { container, unmount } = render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} photoUrl={bad} />)
      expect(container.querySelector('img')).toBeNull()
      expect(screen.getByRole('img', { name: 'Purée du dimanche' }).tagName).toBe('SPAN')
      unmount()
    }
  })

  it('accepts raster data URLs', () => {
    const r = recipe([{ foodId: 'carotte', gramsPerPortion: 50 }], { kind: 'photo', imageId: 'i1' })
    for (const ok of ['data:image/png;base64,AAAA', 'data:image/jpeg;base64,AAAA', 'data:image/webp;base64,AAAA']) {
      const { container, unmount } = render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} photoUrl={ok} />)
      expect(container.querySelector('img')).toHaveAttribute('src', ok)
      unmount()
    }
  })

  it('RecipeThumb shows at most 3 ingredient icons otherwise', () => {
    const r = recipe([
      { foodId: 'carotte', gramsPerPortion: 10 },
      { foodId: 'courgette', gramsPerPortion: 20 },
      { foodId: 'poulet', gramsPerPortion: 30 },
      { foodId: 'riz', gramsPerPortion: 40 },
      { foodId: 'pomme', gramsPerPortion: 50 },
    ])
    const { container } = render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} />)
    const disc = screen.getByRole('img', { name: 'Purée du dimanche' })
    const svgs = disc.querySelectorAll('svg')
    expect(svgs).toHaveLength(3)
    for (const svg of svgs) expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('img')).toBeNull()
  })

  it('orders icons by grams and de-duplicates by icon', () => {
    const r = recipe([
      { foodId: 'carotte', gramsPerPortion: 10 },
      { foodId: 'poulet', gramsPerPortion: 100 },
      { foodId: 'carotte-bis', gramsPerPortion: 90 },
      { foodId: 'riz', gramsPerPortion: 50 },
    ])
    render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} />)
    const names = [...screen.getByRole('img').querySelectorAll('svg')].map((s) =>
      [...s.classList].find((c) => c.startsWith('lucide-') && c !== 'lucide'),
    )
    expect(names).toEqual(['lucide-drumstick', 'lucide-carrot', 'lucide-wheat'])
  })

  it('defaults to 40 px and honours size', () => {
    const r = recipe([{ foodId: 'carotte', gramsPerPortion: 50 }])
    const { rerender } = render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} />)
    expect(screen.getByRole('img')).toHaveStyle({ width: '40px', height: '40px' })
    rerender(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} size={64} />)
    expect(screen.getByRole('img')).toHaveStyle({ width: '64px', height: '64px' })
  })

  it('tints the disc from the category of the heaviest ingredient', () => {
    const cases: [string, keyof typeof THUMB_TINTS][] = [
      ['carotte', 'legume'],
      ['pomme', 'fruit'],
      ['poulet', 'viande'],
      ['riz', 'feculent'],
      ['lait', 'laitier'],
      ['sel', 'autre'],
    ]
    for (const [foodId, tint] of cases) {
      const { unmount } = render(
        <RecipeThumb recipe={recipe([{ foodId, gramsPerPortion: 100 }])} foods={FOODS_FIXTURE} />,
      )
      expect(screen.getByRole('img')).toHaveStyle({ backgroundColor: THUMB_TINTS[tint].bg })
      unmount()
    }
  })

  it('renders a neutral disc for unknown ingredients', () => {
    const r = recipe([{ foodId: 'inconnu', gramsPerPortion: 100 }])
    render(<RecipeThumb recipe={r} foods={FOODS_FIXTURE} />)
    expect(screen.getByRole('img').querySelectorAll('svg')).toHaveLength(1)
  })

  it('every thumbnail tint pair has a contrast of at least 4.5:1', () => {
    for (const tint of Object.values(THUMB_TINTS)) {
      expect(contrastRatio(tint.fg, tint.bg)).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('TextureChip', () => {
  it('TextureChip renders the French label for each texture', () => {
    const labels: Record<Texture, string> = {
      lisse: 'lisse',
      ecrase: 'écrasé',
      morceaux: 'morceaux',
    }
    for (const texture of Object.keys(labels) as Texture[]) {
      const { unmount } = render(<TextureChip texture={texture} />)
      expect(screen.getByText(labels[texture])).toBeInTheDocument()
      unmount()
    }
  })

  it('uses the palette colour classes of each texture', () => {
    const { unmount } = render(<TextureChip texture="lisse" />)
    expect(screen.getByText('lisse')).toHaveClass('bg-lisse-fond', 'text-lisse-texte')
    unmount()
    const e = render(<TextureChip texture="ecrase" />)
    expect(screen.getByText('écrasé')).toHaveClass('bg-ecrase-fond', 'text-ecrase-texte')
    e.unmount()
    render(<TextureChip texture="morceaux" />)
    expect(screen.getByText('morceaux')).toHaveClass('bg-morceaux-fond', 'text-morceaux-texte')
  })

  it('is a pill with text of at least 11 px', () => {
    render(<TextureChip texture="lisse" />)
    const chip = screen.getByText('lisse')
    expect(chip).toHaveClass('rounded-full')
    expect(chip.className).toMatch(/text-\[(1[1-9]|[2-9]\d)px\]|text-xs|text-sm/)
  })

  it('texture colour pairs have a contrast of at least 4.5:1', () => {
    for (const [fg, bg] of [
      ['#2F6B45', '#E3F0E6'],
      ['#8A5314', '#FCEBD2'],
      ['#8F3F26', '#F9DDD3'],
    ]) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5)
    }
  })
})
