import { describe, expect, it } from 'vitest'
import { extractRecipeFromHtml } from './extract'

const fixtures = import.meta.glob('./fixtures/*.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const fixture = (name: string): string => {
  const html = fixtures[`./fixtures/${name}.html`]
  if (html === undefined) throw new Error(`fixture manquante : ${name}`)
  return html
}

/** Page minimale portant un seul bloc JSON-LD. */
const page = (data: unknown): string =>
  `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`

const recipe = (over: Record<string, unknown> = {}) => ({
  '@type': 'Recipe',
  name: 'Test',
  recipeIngredient: ['100 g de carottes'],
  recipeInstructions: ['Cuire.'],
  ...over,
})

describe('extractRecipeFromHtml', () => {
  it('reads a recipe from JSON-LD', () => {
    expect(extractRecipeFromHtml(fixture('jsonld-simple'))).toEqual({
      title: 'Purée de carottes et pommes de terre',
      ingredients: ['300 g de carottes', '100 g de pommes de terre', "1 c. à café d'huile d'olive"],
      steps: ['Éplucher les légumes.', 'Les cuire à la vapeur 20 minutes.', 'Mixer finement.'],
      imageUrl: 'https://exemple.fr/img/puree.jpg',
      yield: 4,
    })
  })

  it('reads a recipe nested in @graph', () => {
    expect(extractRecipeFromHtml(fixture('graph'))).toEqual({
      title: 'Compote de pommes',
      ingredients: ['4 pommes'],
      steps: ['Éplucher les pommes.', 'Cuire 15 minutes.', 'Écraser.'],
      imageUrl: 'https://exemple.fr/compote.jpg',
      yield: 2,
    })
  })

  it('reads HowToStep instructions, including HowToSection', () => {
    const raw = extractRecipeFromHtml(fixture('howto'))
    expect(raw?.steps).toEqual([
      'Couper le poulet en dés.',
      'Cuire les courgettes',
      "Mixer l'ensemble.",
      'Répartir en portions.',
    ])
    expect(raw?.ingredients).toEqual(['50 g de blanc de poulet', '200 g de courgettes'])
    expect(raw).not.toHaveProperty('imageUrl')
    expect(raw).not.toHaveProperty('yield')
  })

  it('finds a Recipe whose @type is an array, in a root array', () => {
    const raw = extractRecipeFromHtml(fixture('array-type'))
    expect(raw?.title).toBe('Purée de potiron')
    expect(raw?.steps).toEqual(['Cuire.', 'Mixer.'])
  })

  it('decodes HTML entities and strips tags', () => {
    expect(extractRecipeFromHtml(fixture('entities'))).toEqual({
      title: "Purée d'épinards & pommes de terre",
      ingredients: ["150 g d'épinards", '100 g de pommes de terre', "1 c. à café d'huile"],
      steps: ['Laver les épinards.', 'Cuire à la vapeur <15 min.'],
    })
  })

  it('skips a block with invalid JSON and keeps reading the others', () => {
    const raw = extractRecipeFromHtml(fixture('malformed'))
    expect(raw?.title).toBe('Soupe de poireaux')
    expect(raw?.steps).toEqual(['Cuire les légumes. Mixer.'])
  })

  it('returns null when the page has no recipe data', () => {
    expect(extractRecipeFromHtml(fixture('no-recipe'))).toBeNull()
    expect(extractRecipeFromHtml('')).toBeNull()
    expect(extractRecipeFromHtml('<html><body>rien</body></html>')).toBeNull()
  })

  it('returns null when the title or the ingredients are missing', () => {
    expect(extractRecipeFromHtml(page(recipe({ name: '  ' })))).toBeNull()
    expect(extractRecipeFromHtml(page(recipe({ name: undefined })))).toBeNull()
    expect(extractRecipeFromHtml(page(recipe({ recipeIngredient: [] })))).toBeNull()
    expect(extractRecipeFromHtml(page(recipe({ recipeIngredient: undefined })))).toBeNull()
  })

  it('prefers the first usable recipe among several blocks', () => {
    const html =
      page(recipe({ name: 'Sans ingrédients', recipeIngredient: [] })) +
      page(recipe({ name: 'Bonne recette' }))
    expect(extractRecipeFromHtml(html)?.title).toBe('Bonne recette')
  })

  it('reads image variants', () => {
    const img = (image: unknown) => extractRecipeFromHtml(page(recipe({ image })))?.imageUrl
    expect(img('https://e.fr/a.jpg')).toBe('https://e.fr/a.jpg')
    expect(img(['https://e.fr/a.jpg', 'https://e.fr/b.jpg'])).toBe('https://e.fr/a.jpg')
    expect(img({ '@type': 'ImageObject', url: 'https://e.fr/c.jpg' })).toBe('https://e.fr/c.jpg')
    expect(img([{ url: 'https://e.fr/d.jpg' }])).toBe('https://e.fr/d.jpg')
    expect(img(undefined)).toBeUndefined()
    expect(img({ width: 3 })).toBeUndefined()
    expect(img('   ')).toBeUndefined()
  })

  it('reads yield variants', () => {
    const yld = (recipeYield: unknown) => extractRecipeFromHtml(page(recipe({ recipeYield })))?.yield
    expect(yld(6)).toBe(6)
    expect(yld('4 portions')).toBe(4)
    expect(yld('Pour 8 personnes')).toBe(8)
    expect(yld(['6', '6 portions'])).toBe(6)
    expect(yld('quelques parts')).toBeUndefined()
    expect(yld(undefined)).toBeUndefined()
    expect(yld(0)).toBeUndefined()
  })

  it('reads instructions given as a single string, one step per line', () => {
    const steps = extractRecipeFromHtml(page(recipe({ recipeInstructions: 'A.\r\n\r\n B. \nC.' })))?.steps
    expect(steps).toEqual(['A.', 'B.', 'C.'])
  })

  it('accepts a recipe without instructions (steps empty)', () => {
    expect(extractRecipeFromHtml(page(recipe({ recipeInstructions: undefined })))?.steps).toEqual([])
  })

  it('drops empty or non-string ingredients', () => {
    const raw = extractRecipeFromHtml(page(recipe({ recipeIngredient: ['200 g de riz', '', '  ', 42, null] })))
    expect(raw?.ingredients).toEqual(['200 g de riz'])
  })

  it('does not execute or fetch anything from the page', () => {
    const html = '<script>window.__pwned = true</script>' + page(recipe())
    extractRecipeFromHtml(html)
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })

  it('truncates oversize input silently', () => {
    const raw = extractRecipeFromHtml(
      page(
        recipe({
          recipeIngredient: Array.from({ length: 100 }, (_, i) => `ing-${i} ` + 'x'.repeat(400)),
          recipeInstructions: Array.from({ length: 80 }, (_, i) => `step-${i} ` + 'y'.repeat(900)),
        }),
      ),
    )
    expect(raw?.ingredients).toHaveLength(60)
    expect(raw?.ingredients.every((i) => i.length <= 300)).toBe(true)
    expect(raw?.steps).toHaveLength(40)
    expect(raw?.steps.every((s) => s.length <= 600)).toBe(true)
    expect(raw?.steps[0].startsWith('step-0 ')).toBe(true)
  })
})
