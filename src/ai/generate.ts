import { z } from 'zod'
import { PAIRINGS } from '@/data/pairings'
import { PORTION_RANGES, PROTEIN_DAILY_CAP_G } from '@/data/portions'
import { AGE_BANDS } from '@/domain/ages'
import type { GenerationRequest, RecipeGenerator } from '@/domain/planner'
import { isFrozenSubstitute, isInSeason } from '@/domain/season'
import type { AgeBandId, Food, Operation, Recipe, Texture } from '@/domain/types'
import { validateRecipe, type ValidationContext, type Violation } from '@/domain/validate'
import { AiError, BUDGET_MESSAGE, type AiClient } from './client'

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

/** Violation de contrôle ; `NOT_FREEZABLE` et `UNREADABLE` s'ajoutent aux codes de `validateRecipe`. */
export type GenerationIssue = Omit<Violation, 'code'> & { code: Violation['code'] | 'NOT_FREEZABLE' | 'UNREADABLE' }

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

/**
 * Aliments compatibles avec la tranche d'âge et les allergènes exclus du contexte (la saison n'est pas
 * considérée ; les aliments `neverAdded` sont conservés, à l'appelant de les écarter). Quand la tranche n'autorise
 * ni « lisse » ni « écrasé » (24-36 mois : « morceaux » seulement), les aliments ronds ou secs sont écartés : ils
 * ne peuvent jamais être acceptés en morceaux et feraient perdre des appels.
 */
export const foodsForBand = (ctx: ValidationContext): Food[] => {
  const excluded = new Set(ctx.excludedAllergens ?? [])
  const textures = AGE_BANDS[ctx.band].textures
  const canMash = textures.includes('lisse') || textures.includes('ecrase')
  return ctx.foods.filter(
    (food) =>
      food.minAgeMonths <= AGE_BANDS[ctx.band].minMonths &&
      !food.allergens.some((a) => excluded.has(a)) &&
      (canMash || (food.chokingRisk !== 'rond' && food.chokingRisk !== 'sec')),
  )
}

/** Aliments permis : mêmes critères que `validateRecipe` (tranche, mois, surgelé et allergènes du contexte). */
const allowedFoods = (ctx: ValidationContext, allowFrozen: boolean): { food: Food; frozen: boolean }[] =>
  foodsForBand(ctx).flatMap((food): { food: Food; frozen: boolean }[] => {
    if (food.neverAdded) return []
    if (isInSeason(food, ctx.month)) return [{ food, frozen: false }]
    if (allowFrozen && isFrozenSubstitute(food, ctx.month)) return [{ food, frozen: true }]
    return []
  })

/** Règles de texture et d'étouffement (contrôlées par validateRecipe : TEXTURE_STEP, CHOKING), communes à la génération et à l'import. */
export const TEXTURE_AND_CHOKING_RULES: string[] = [
  "- Texture « lisse » : la recette doit comporter une étape « mixer ». Texture « écrasé » (clé ecrase) : une étape « mixer » ou « ecraser ». La texture annoncée doit être réellement produite par les étapes.",
  "- Aliments ronds ou secs (étouffement : raisin, cerise, myrtille, mirabelle, maïs doux, pois chiche, haricots secs, grenade, radis, dattes, pruneaux, abricots secs, châtaigne) : jamais en morceaux. Chacun doit être listé dans les foodIds de l'étape « mixer » (texture lisse) ou de l'étape « mixer » ou « ecraser » (texture écrasé) qui le réduit en purée ; une étape de mixage ou d'écrasement qui ne le cite pas ne compte pas.",
  "- Aliments durs à l'état cru (pomme, poire, carotte, céleri branche, concombre, chou, fenouil, brocoli) : ils doivent être CUITS, c'est-à-dire listés dans les foodIds d'une étape vapeur, four, casserole ou poele ; en texture lisse ou écrasé, ils peuvent aussi être listés dans les foodIds d'une étape « mixer » (les écraser à la fourchette sans les cuire ne suffit pas).",
]

/** Règles sur le texte libre (titre, notes des étapes), contrôlées par validateRecipe (TEXT). */
export const TEXT_RULES: string[] = [
  "- N'écris jamais, dans le titre ni dans les notes, les mots sel, saler, salé, sucre, sucré, miel, sirop, cassonade, agave, bouillon, poivre, piment, entier (aliment entier), noix, amande, noisette, pistache, cajou, cacahuète, arachide, ni l'expression « sauce soja ». Seules les tournures « sans sel », « sans sucre », « lait entier », « blé entier » sont admises.",
]

export const PAIRING_RULES = (): string[] => {
  const [salty, fruits] = PAIRINGS.groups ?? []
  const lines = ['Associations de familles de goûts (dernière colonne de la liste) :']
  if (PAIRINGS.forbidden.length > 0) {
    lines.push(`- Ne jamais mélanger dans un même plat : ${PAIRINGS.forbidden.map(([a, b]) => `${a} + ${b}`).join(' ; ')}.`)
  }
  if (salty) lines.push(`- Plat salé : mélange des familles de ce groupe, hors paires interdites : ${salty.join(', ')}.`)
  if (fruits) lines.push(`- Compote ou fruits : familles de ce groupe seulement : ${fruits.join(', ')} (jamais de fruit avec viande ou poisson).`)
  lines.push('- Matières grasses, herbes et épices : en petite quantité avec le groupe salé ; sucrant : seulement avec laitier ou fruits.')
  return lines
}

/**
 * Invite utilisateur : uniquement les aliments permis pour la tranche d'âge et le mois (jamais un aliment
 * hors saison sauf surgelé nature si `allowFrozen`), les règles de portions et de sécurité, et, à partir du
 * deuxième essai, les violations du brouillon précédent.
 */
export function buildRecipePrompt(
  req: GenerationRequest,
  ctx: ValidationContext,
  previousViolations: GenerationIssue[] = [],
  previousDraft?: Pick<RecipeDraft, 'title' | 'ingredients'>,
): string {
  // Tranche et mois : ceux du contexte de validation, pour que l'invite reflète exactement le contrôle.
  const bandId = ctx.band
  const band = AGE_BANDS[bandId]
  const ranges = PORTION_RANGES[bandId]
  const lines: string[] = []

  lines.push(`Propose une recette pour un enfant de la tranche d'âge ${band.label} (clé « ${bandId} »).`)
  lines.push(`Créneau : ${SLOT_TEXT[req.slot]} Renseigne mealSlot : « ${req.slot} ».`)
  lines.push(`Mois de la semaine : ${ctx.month} (légumes et fruits de saison, France métropolitaine).`)
  lines.push('')

  lines.push('Textures :')
  lines.push(`- Textures autorisées pour cette tranche : ${band.textures.join(', ')}.`)
  lines.push(`- Le champ textures doit contenir une entrée pour la tranche « ${bandId} », avec l'une de ces textures.`)
  if (req.preferTexture) {
    lines.push(`- Préférence : texture « ${req.preferTexture} » pour la tranche « ${bandId} » si elle est autorisée.`)
  }
  lines.push('')

  lines.push(
    "Quantités, en grammes par catégorie d'aliments et par REPAS (pour UNE portion d'un repas ; les grammes de tous les aliments d'une même catégorie sont ADDITIONNÉS et leur total doit rester dans la fourchette ; ce sont des fourchettes par repas, pas par jour) :",
  )
  for (const [category, range] of Object.entries(ranges)) {
    lines.push(`- ${category} : ${range.minG} à ${range.maxG} g`)
  }
  const cap = PROTEIN_DAILY_CAP_G[bandId]
  lines.push(
    `Protéines animales (viande + poisson + oeuf) : ${cap} g par jour au total, avec deux repas par jour ; la recette ne doit donc pas dépasser la moitié de ce plafond.`,
  )
  if (req.preferProtein) {
    lines.push(`Préférence de protéine : ${req.preferProtein}, si c'est pertinent pour ce plat.`)
  }
  lines.push(
    `Âges : minAgeMonths doit être au plus ${band.minMonths} et maxAgeMonths au moins ${band.maxMonths} (la recette convient à toute la tranche).`,
  )
  lines.push('')

  lines.push('Règles de sécurité :')
  lines.push('- Aucun sel ni sucre ajouté, jamais, et pas de miel (le miel compte comme du sucre ajouté). N\'utilise que les aliments listés ci-dessous.')
  lines.push(`- Respecte les textures de la tranche ${band.label} (${band.textures.join(', ')}).`)
  lines.push('- Utilise uniquement les identifiants d\'aliments de la liste ci-dessous, dans foodId et dans les étapes (foodIds).')
  lines.push(
    '- Les associations doivent avoir du sens culinaire pour un bébé : pas d\'ingrédient de dessert sucré avec des légumes ou de la viande, une seule protéine par plat.',
  )
  lines.push(...TEXTURE_AND_CHOKING_RULES)
  lines.push('- Tout le texte (titre, notes des étapes) est en français.')
  lines.push(...TEXT_RULES)
  if (req.mustBeFreezable) {
    lines.push('- EXIGENCE : la recette doit être congelable (freezable : true) et se congeler sans perdre en qualité.')
  }
  lines.push('')

  if (req.avoidTitles.length > 0) {
    lines.push('Titres à éviter (déjà utilisés), propose un plat différent :')
    for (const title of req.avoidTitles) lines.push(`- ${title}`)
    lines.push('')
  }

  lines.push(...PAIRING_RULES())
  lines.push('')

  const foods = allowedFoods(ctx, req.allowFrozen)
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
    if (previousDraft) {
      lines.push(
        `Ta proposition précédente : « ${previousDraft.title} » avec ${previousDraft.ingredients
          .map((i) => `${i.foodId} (${i.gramsPerPortion} g)`)
          .join(', ')}.`,
      )
    }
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
  let previousDraft: RecipeDraft | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let draft: RecipeDraft
    try {
      draft = await ai.callTool({
        system: SYSTEM_PROMPT,
        user: buildRecipePrompt(req, ctx, violations, previousDraft),
        toolName: RECIPE_TOOL_NAME,
        jsonSchema,
        schema: RecipeDraft,
      })
    } catch (error) {
      // Réponse illisible du modèle : un essai perdu, comme un brouillon invalide.
      if (error instanceof AiError && error.reason === 'format') {
        violations = [{ code: 'UNREADABLE', message: 'réponse illisible (format invalide) : utilise l\'outil avec le schéma demandé.' }]
        previousDraft = undefined
        continue
      }
      throw error
    }
    previousDraft = draft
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

/** Nombre minimal d'appels à l'IA pour UNE action de l'utilisateur (composer, régénérer, remplacer un repas). */
export const DEFAULT_GENERATION_BUDGET = 60

/** Appels alloués par recette à générer au-delà du minimum (3 brouillons, plus la marge des essais du planificateur). */
const CALLS_PER_SLOT = 4

/** Budget partagé (mutable) : tous les générateurs d'une même action le décrémentent. */
export interface GenerationBudget {
  remaining: number
}

export const makeBudget = (calls = DEFAULT_GENERATION_BUDGET): GenerationBudget => ({ remaining: calls })

/**
 * Budget neuf dimensionné au travail : `max(60, 4 × recettes à générer)` appels (une semaine vide : 24 recettes,
 * donc 96 appels ; remplacer un repas : 2 recettes, donc 60).
 */
export const budgetFor = (slotsToGenerate: number): GenerationBudget =>
  makeBudget(Math.max(DEFAULT_GENERATION_BUDGET, CALLS_PER_SLOT * Math.max(0, Math.floor(slotsToGenerate))))

/** Client qui décompte chaque appel réel (`callTool`) du budget ; épuisé, il lève une erreur fatale sans appeler l'IA. */
function metered(ai: AiClient, budget: GenerationBudget): AiClient {
  return {
    callTool: (args) => {
      if (budget.remaining <= 0) {
        return Promise.reject(new AiError('api', BUDGET_MESSAGE, { reason: 'budget', fatal: true }))
      }
      budget.remaining -= 1
      return ai.callTool(args)
    },
  }
}

/** Générateur du planificateur, avec la liste des recettes qu'il a rendues (toutes ont passé `validateRecipe`). */
export type TrackedGenerator = RecipeGenerator & {
  /** Recettes valides rendues jusqu'ici, dans l'ordre (copie) : à conserver même si la composition échoue. */
  accepted(): Recipe[]
}

/**
 * Générateur du planificateur. La première erreur fatale du client (pas de clé, hors connexion, clé refusée,
 * limite atteinte, budget d'appels épuisé) est mémorisée et relancée telle quelle à chaque appel suivant, sans
 * aucun appel réseau. `options.budget` : budget d'appels partagé par toute une action de l'utilisateur
 * (60 appels par défaut, propre à ce générateur si aucun n'est fourni).
 */
export function makeGenerator(
  ai: AiClient,
  base: Omit<ValidationContext, 'allowFrozen'>,
  options: { budget?: GenerationBudget } = {},
): TrackedGenerator {
  const client = metered(ai, options.budget ?? makeBudget())
  let latched: AiError | null = null
  const accepted: Recipe[] = []
  const generator: RecipeGenerator = async (req) => {
    if (latched) throw latched
    try {
      const recipe = await generateRecipe(client, req, { ...base, allowFrozen: req.allowFrozen })
      accepted.push(recipe)
      return recipe
    } catch (error) {
      if (error instanceof AiError && error.fatal) latched ??= error
      throw error
    }
  }
  return Object.assign(generator, { accepted: () => [...accepted] })
}
