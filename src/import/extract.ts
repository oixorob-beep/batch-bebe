/**
 * Extraction d'une recette depuis le JSON-LD `schema.org/Recipe` d'une page web. Aucune requête réseau :
 * la page est analysée dans un document inerte (`DOMParser`, aucun script exécuté, aucune image chargée).
 */

export interface RawRecipe {
  title: string
  ingredients: string[]
  steps: string[]
  imageUrl?: string
  yield?: number
}

type Json = unknown
type JsonObject = Record<string, Json>

const isObject = (v: Json): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Profondeur maximale de parcours (graphes, sections d'instructions) : protège contre les structures absurdes. */
const MAX_DEPTH = 6

/** Plafonds (troncature silencieuse, jamais d'échec) : l'invite envoyée à l'IA reste de taille raisonnable. */
export const MAX_INGREDIENTS = 60
export const MAX_STEPS = 40
export const MAX_INGREDIENT_CHARS = 300
export const MAX_STEP_CHARS = 600
const truncate = (s: string, max: number): string => (s.length > max ? s.slice(0, max) : s)

// --- Texte -----------------------------------------------------------------------------------

/** Lignes de texte brut : balises retirées, entités décodées, espaces normalisés, lignes vides ignorées. */
function toLines(value: string): string[] {
  const withBreaks = value.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div|h[1-6])>/gi, '\n')
  const text = new DOMParser().parseFromString(`<!doctype html><body>${withBreaks}`, 'text/html').body.textContent ?? ''
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[\s\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0)
}

/** Texte sur une seule ligne. */
const toText = (value: string): string => toLines(value).join(' ')

// --- JSON-LD ---------------------------------------------------------------------------------

function parseBlock(source: string): Json | undefined {
  const cleaned = source
    .trim()
    .replace(/^(?:<!--|\/\*\s*<!\[CDATA\[\s*\*\/|<!\[CDATA\[)/, '')
    .replace(/(?:-->|\/\*\s*\]\]>\s*\*\/|\]\]>)$/, '')
    .trim()
  if (!cleaned) return undefined
  try {
    return JSON.parse(cleaned) as Json
  } catch {
    return undefined
  }
}

const hasRecipeType = (node: JsonObject): boolean => {
  const type = node['@type']
  const types = Array.isArray(type) ? type : [type]
  return types.some((t) => typeof t === 'string' && /(^|[/:#])Recipe$/i.test(t.trim()))
}

/** Tous les noeuds `Recipe` d'une racine JSON-LD : objet, tableau ou `@graph`, dans l'ordre du document. */
function collectRecipes(node: Json, out: JsonObject[], depth = 0): void {
  if (depth > MAX_DEPTH) return
  if (Array.isArray(node)) {
    for (const item of node) collectRecipes(item, out, depth + 1)
    return
  }
  if (!isObject(node)) return
  if (hasRecipeType(node)) out.push(node)
  if (node['@graph'] !== undefined) collectRecipes(node['@graph'], out, depth + 1)
}

// --- Champs ----------------------------------------------------------------------------------

function readIngredients(value: Json): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  return items.flatMap((item) => (typeof item === 'string' ? [toText(item)] : [])).filter((s) => s.length > 0)
}

function readSteps(value: Json, depth = 0): string[] {
  if (depth > MAX_DEPTH) return []
  if (typeof value === 'string') return toLines(value)
  if (Array.isArray(value)) return value.flatMap((item) => readSteps(item, depth + 1))
  if (!isObject(value)) return []
  // HowToSection : les étapes sont dans itemListElement ; HowToStep : `text`, à défaut `name`.
  if (value.itemListElement !== undefined) return readSteps(value.itemListElement, depth + 1)
  for (const key of ['text', 'name']) {
    const field = value[key]
    if (typeof field === 'string') {
      const text = toText(field)
      if (text) return [text]
    }
  }
  return []
}

function readImage(value: Json, depth = 0): string | undefined {
  if (depth > 3) return undefined
  if (typeof value === 'string') {
    const url = value.trim()
    return url || undefined
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = readImage(item, depth + 1)
      if (url) return url
    }
    return undefined
  }
  if (isObject(value)) return readImage(value.url ?? value.contentUrl, depth + 1)
  return undefined
}

function readYield(value: Json): number | undefined {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : undefined
  if (typeof value === 'string') {
    const match = /\d+/.exec(value)
    const n = match ? Number(match[0]) : 0
    return n > 0 ? n : undefined
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const n = readYield(item)
      if (n !== undefined) return n
    }
  }
  return undefined
}

function toRawRecipe(node: JsonObject): RawRecipe | null {
  const title = typeof node.name === 'string' ? toText(node.name) : ''
  const ingredients = readIngredients(node.recipeIngredient)
  if (!title || ingredients.length === 0) return null
  const raw: RawRecipe = {
    title,
    ingredients: ingredients.slice(0, MAX_INGREDIENTS).map((i) => truncate(i, MAX_INGREDIENT_CHARS)),
    steps: readSteps(node.recipeInstructions)
      .slice(0, MAX_STEPS)
      .map((s) => truncate(s, MAX_STEP_CHARS)),
  }
  const imageUrl = readImage(node.image)
  if (imageUrl) raw.imageUrl = imageUrl
  const servings = readYield(node.recipeYield)
  if (servings !== undefined) raw.yield = servings
  return raw
}

/**
 * Lit la première recette exploitable (titre et au moins un ingrédient) des blocs JSON-LD de la page.
 * Un bloc illisible est ignoré ; `null` si la page ne contient aucune recette exploitable.
 */
export function extractRecipeFromHtml(html: string): RawRecipe | null {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    if ((script.getAttribute('type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/ld+json') continue
    const root = parseBlock(script.textContent ?? '')
    if (root === undefined) continue
    const recipes: JsonObject[] = []
    collectRecipes(root, recipes)
    for (const node of recipes) {
      const raw = toRawRecipe(node)
      if (raw) return raw
    }
  }
  return null
}
