import { z } from 'zod'
import { PORTION_RANGES, PROTEIN_DAILY_CAP_G } from '@/data/portions'
import { AGE_BANDS } from '@/domain/ages'
import type { GenerationRequest, RecipeGenerator } from '@/domain/planner'
import { isFrozenSubstitute, isInSeason } from '@/domain/season'
import type { AgeBandId, Food, Operation, Recipe, Texture } from '@/domain/types'
import { validateRecipe, type ValidationContext, type Violation } from '@/domain/validate'
import type { AiClient } from './client'

// --- Schéma du brouillon ----------------------------------------------------------------------

const OPERATIONS = [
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
] as const satisfies readonly Operation[]
const TEXTURES = ['lisse', 'ecrase', 'morceaux'] as const satisfies readonly Texture[]
const BAND_IDS = ['6-8', '9-12', '12-24', '24-36'] as const satisfies readonly AgeBandId[]

const TextureSchema = z.enum(TEXTURES)

/** Recette produite par l'IA : une `Recipe` sans `id`, `origin`, `image` ni `sourceUrl`. */
export const RecipeDraft = z.object({
  title: z.string().min(1).describe('Titre court du plat, en français.'),
  mealSlot: z.enum(['midi', 'soir', 'fruit']),
  minAgeMonths: z.number().int().nonnegative(),
  maxAgeMonths: z.number().int().positive(),
  ingredients: z
    .array(
      z.object({
        foodId: z.string().describe("Identifiant d'un aliment de la liste fournie."),
        gramsPerPortion: z.number().positive().describe('Grammes par portion (un repas pour un enfant).'),
      }),
    )
    .min(1),
  portions: z.number().int().positive().describe('Nombre de portions obtenues avec la recette.'),
  textures: z
    .object({
      '6-8': TextureSchema.optional(),
      '9-12': TextureSchema.optional(),
      '12-24': TextureSchema.optional(),
      '24-36': TextureSchema.optional(),
    })
    .describe('Texture par tranche d’âge ; la tranche demandée est obligatoire.'),
  freezable: z.boolean(),
  steps: z.array(
    z.object({
      op: z.enum(OPERATIONS),
      foodIds: z.array(z.string()),
      minutes: z.number().positive(),
      note: z.string().describe('Une phrase en français.'),
    }),
  ),
})
export type RecipeDraft = z.infer<typeof RecipeDraft>

export const RECIPE_TOOL_NAME = 'proposer_recette'

/** Schéma JSON de l'outil, dérivé du schéma zod (sans la clé `$schema`). */
function recipeJsonSchema(): object {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(RecipeDraft, { target: 'draft-7' }) as Record<string, unknown>
  return schema
}

// --- Erreurs ----------------------------------------------------------------------------------

/** Violation de contrôle ; `NOT_FREEZABLE` s'ajoute aux codes de `validateRecipe`. */
export type GenerationIssue = Omit<Violation, 'code'> & { code: Violation['code'] | 'NOT_FREEZABLE' }

export class GenerationFailedError extends Error {
  violations: GenerationIssue[]
  constructor(violations: GenerationIssue[], attempts: number) {
    super(
      `Aucune recette valide après ${attempts} essai${attempts > 1 ? 's' : ''}. Dernier problème : ${
        violations[0]?.message ?? 'inconnu'
      }`,
    )
    this.name = 'GenerationFailedError'
    this.violations = violations
  }
}

// --- Invite -----------------------------------------------------------------------------------

export const SYSTEM_PROMPT =
  "Tu es un cuisinier spécialisé dans l'alimentation des bébés et des jeunes enfants. " +
  "Tu proposes une seule recette à la fois, en appelant l'outil fourni, rédigée en français. " +
  "Chaque proposition est contrôlée automatiquement ; respecte strictement les règles données."

const SLOT_TEXT: Record<GenerationRequest['slot'], string> = {
  midi: 'repas du midi : un plat complet, avec légume + féculent + protéine.',
  soir: 'repas du soir : un plat plus léger.',
  fruit: 'dessert : une compote ou un fruit seul.',
}

const allowedFoods = (req: GenerationRequest, ctx: ValidationContext): { food: Food; frozen: boolean }[] =>
  ctx.foods.flatMap((food): { food: Food; frozen: boolean }[] => {
    if (food.neverAdded) return []
    if (food.minAgeMonths > AGE_BANDS[req.band].minMonths) return []
    if (isInSeason(food, req.month)) return [{ food, frozen: false }]
    if (req.allowFrozen && isFrozenSubstitute(food, req.month)) return [{ food, frozen: true }]
    return []
  })

/**
 * Invite utilisateur : uniquement les aliments permis pour la tranche d'âge et le mois (jamais un aliment
 * hors saison sauf surgelé nature si `allowFrozen`), les règles de portions et de sécurité, et, à partir du
 * deuxième essai, les violations du brouillon précédent.
 */
export function buildRecipePrompt(
  req: GenerationRequest,
  ctx: ValidationContext,
  previousViolations: GenerationIssue[] = [],
): string {
  const band = AGE_BANDS[req.band]
  const ranges = PORTION_RANGES[req.band]
  const lines: string[] = []

  lines.push(`Propose une recette pour un enfant de la tranche d'âge ${band.label} (clé « ${req.band} »).`)
  lines.push(`Créneau : ${SLOT_TEXT[req.slot]} Renseigne mealSlot : « ${req.slot} ».`)
  lines.push(`Mois de la semaine : ${req.month} (légumes et fruits de saison, France métropolitaine).`)
  lines.push('')

  lines.push('Textures :')
  lines.push(`- Textures autorisées pour cette tranche : ${band.textures.join(', ')}.`)
  lines.push(`- Le champ textures doit contenir une entrée pour la tranche « ${req.band} », avec l'une de ces textures.`)
  if (req.preferTexture) {
    lines.push(`- Préférence : texture « ${req.preferTexture} » pour la tranche « ${req.band} » si elle est autorisée.`)
  }
  lines.push('')

  lines.push(
    'Quantités, en grammes par portion et par REPAS (maximum pour UNE portion d\'un repas ; ce sont des plafonds par repas, pas par jour) :',
  )
  for (const [category, range] of Object.entries(ranges)) {
    lines.push(`- ${category} : ${range.minG} à ${range.maxG} g`)
  }
  const cap = PROTEIN_DAILY_CAP_G[req.band]
  lines.push(
    `Protéines animales (viande + poisson + oeuf) : ${cap} g par jour au total, avec deux repas par jour ; la recette ne doit donc pas dépasser la moitié de ce plafond.`,
  )
  if (req.preferProtein) {
    lines.push(`Préférence de protéine : ${req.preferProtein}, si c'est pertinent pour ce plat.`)
  }
  lines.push('')

  lines.push('Règles de sécurité :')
  lines.push('- Aucun sel ni sucre ajouté, jamais.')
  lines.push('- Pas de miel avant 12 mois ; n\'utilise de toute façon que les aliments listés ci-dessous.')
  lines.push(`- Respecte les textures de la tranche ${band.label} (${band.textures.join(', ')}).`)
  lines.push('- Utilise uniquement les identifiants d\'aliments de la liste ci-dessous, dans foodId et dans les étapes (foodIds).')
  lines.push(
    '- Les associations doivent avoir du sens culinaire pour un bébé : pas d\'ingrédient de dessert sucré avec des légumes ou de la viande, une seule protéine par plat.',
  )
  lines.push('- Tout le texte (titre, notes des étapes) est en français.')
  if (req.mustBeFreezable) {
    lines.push('- EXIGENCE : la recette doit être congelable (freezable : true) et se congeler sans perdre en qualité.')
  }
  lines.push('')

  if (req.avoidTitles.length > 0) {
    lines.push('Titres à éviter (déjà utilisés), propose un plat différent :')
    for (const title of req.avoidTitles) lines.push(`- ${title}`)
    lines.push('')
  }

  const foods = allowedFoods(req, ctx)
  lines.push(
    `Aliments autorisés, un par ligne : id | nom | catégorie | famille de goûts${
      foods.some((f) => f.frozen) ? ' (« surgelé nature » : hors saison, à acheter surgelé)' : ''
    }`,
  )
  for (const { food, frozen } of foods) {
    lines.push(`${food.id} | ${food.name} | ${food.category} | ${food.flavorFamily}${frozen ? ' | surgelé nature' : ''}`)
  }

  if (previousViolations.length > 0) {
    lines.push('')
    lines.push('Ta proposition précédente a été refusée pour les raisons suivantes ; corrige-les :')
    for (const v of previousViolations) lines.push(`- ${v.code} : ${v.message}`)
  }

  return lines.join('\n')
}

// --- Génération -------------------------------------------------------------------------------

const toRecipe = (draft: RecipeDraft, req: GenerationRequest): Recipe => ({
  id: crypto.randomUUID(),
  title: draft.title,
  origin: 'generee',
  mealSlot: req.slot,
  minAgeMonths: draft.minAgeMonths,
  maxAgeMonths: draft.maxAgeMonths,
  ingredients: draft.ingredients.map((i) => ({ foodId: i.foodId, gramsPerPortion: i.gramsPerPortion })),
  portions: draft.portions,
  textures: Object.fromEntries(BAND_IDS.flatMap((b) => (draft.textures[b] ? [[b, draft.textures[b]]] : []))),
  freezable: draft.freezable,
  steps: draft.steps.map((s) => ({ op: s.op, foodIds: s.foodIds, minutes: s.minutes, note: s.note })),
  image: { kind: 'icons' },
})

/**
 * Génère une recette : au plus `maxAttempts` brouillons, chacun contrôlé par `validateRecipe` (et congelable
 * si `req.mustBeFreezable`). Les violations d'un essai sont renvoyées à l'IA pour le suivant. Une `AiError`
 * du client (pas de clé, hors connexion, erreur d'API) interrompt tout de suite, sans nouvel essai.
 */
export async function generateRecipe(
  ai: AiClient,
  req: GenerationRequest,
  ctx: ValidationContext,
  maxAttempts = 3,
): Promise<Recipe> {
  const jsonSchema = recipeJsonSchema()
  let violations: GenerationIssue[] = []

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const draft = await ai.callTool({
      system: SYSTEM_PROMPT,
      user: buildRecipePrompt(req, ctx, violations),
      toolName: RECIPE_TOOL_NAME,
      jsonSchema,
      schema: RecipeDraft,
    })
    const recipe = toRecipe(draft, req)
    violations = validateRecipe(recipe, ctx)
    if (req.mustBeFreezable && !recipe.freezable) {
      violations.push({
        code: 'NOT_FREEZABLE',
        message: 'La recette doit être congelable (freezable : true) : propose un plat qui se congèle bien.',
      })
    }
    if (violations.length === 0) return recipe
  }
  throw new GenerationFailedError(violations, maxAttempts)
}

export function makeGenerator(ai: AiClient, base: Omit<ValidationContext, 'allowFrozen'>): RecipeGenerator {
  return (req) => generateRecipe(ai, req, { ...base, allowFrozen: req.allowFrozen })
}
