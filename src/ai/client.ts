import Anthropic from '@anthropic-ai/sdk'
import type { ZodType } from 'zod'

export type AiErrorKind = 'no-key' | 'offline' | 'api'

/** Statuts HTTP pour lesquels réessayer est inutile : clé refusée (401, 403) ou trop de demandes (429). */
const FATAL_STATUSES = [401, 403, 429]

/**
 * Erreur du client IA. Les messages sont en français et ne contiennent jamais la clé d'accès.
 * `fatal` : inutile de relancer un appel (pas de clé, hors connexion, clé refusée, limite atteinte).
 * `reason: 'budget'` : le nombre d'appels autorisés pour une action est épuisé (fatal). `reason: 'format'` : réponse du modèle illisible (pas de résultat d'outil, schéma non respecté) ; un nouvel
 * essai est utile, ce n'est pas fatal.
 */
export class AiError extends Error {
  kind: AiErrorKind
  fatal: boolean
  status?: number
  reason?: 'format' | 'budget'
  constructor(
    kind: AiErrorKind,
    message: string,
    options?: { cause?: unknown; status?: number; reason?: 'format' | 'budget'; fatal?: boolean },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'AiError'
    this.kind = kind
    if (options?.status !== undefined) this.status = options.status
    if (options?.reason) this.reason = options.reason
    this.fatal =
      options?.fatal ??
      (kind === 'no-key' || kind === 'offline' || (options?.status !== undefined && FATAL_STATUSES.includes(options.status)))
  }
}

/** Message affiché quand le budget d'appels d'une action est épuisé. */
export const BUDGET_MESSAGE = "Trop d'essais : la génération a été arrêtée pour limiter les coûts. Réessayez ou ajustez vos réglages."

export interface AiClient {
  /** Appelle le modèle en forçant l'outil `toolName` et renvoie son entrée validée par `schema`. */
  callTool<T>(args: {
    system: string
    user: string
    toolName: string
    jsonSchema: object
    schema: ZodType<T>
  }): Promise<T>
}

/** Délai maximal d'un appel (les tentatives sont gérées par la boucle de génération, pas par le SDK). */
const TIMEOUT_MS = 60_000
const MAX_TOKENS = 4096

const noKey = (): AiError =>
  new AiError('no-key', "Aucune clé d'accès à l'IA n'est enregistrée. Ajoutez-la dans Réglages.")

function toAiError(error: unknown): AiError {
  if (error instanceof AiError) return error
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new AiError('api', "L'IA n'a pas répondu à temps. Réessayez dans un instant.", { cause: error })
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new AiError('offline', "Impossible de joindre l'IA : vérifiez votre connexion Internet.", { cause: error })
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status
    if (status === 401 || status === 403) {
      return new AiError('api', `L'IA a refusé la demande (erreur ${status}) : la clé d'accès semble invalide.`, { cause: error, status })
    }
    if (status === 429) {
      return new AiError('api', "Trop de demandes envoyées à l'IA (erreur 429). Réessayez dans un instant.", { cause: error, status })
    }
    return new AiError('api', `L'IA a renvoyé une erreur${status ? ` (erreur ${status})` : ''}.`, {
      cause: error,
      ...(status !== undefined && { status }),
    })
  }
  if (error instanceof TypeError) {
    return new AiError('offline', "Impossible de joindre l'IA : vérifiez votre connexion Internet.", { cause: error })
  }
  return new AiError('api', "Erreur inattendue lors de l'appel à l'IA.", { cause: error })
}

export function createAiClient(opts: { apiKey: string | null; model: string; fetchImpl?: typeof fetch }): AiClient {
  const { apiKey, model, fetchImpl } = opts
  // Le SDK n'est construit que si une clé existe : sans clé, aucun appel réseau n'est possible.
  const sdk = apiKey
    ? new Anthropic({
        apiKey,
        // Le SDK 1.x enverrait la clé en `Authorization: Bearer` ; l'API Messages attend `x-api-key`.
        defaultHeaders: { 'x-api-key': apiKey, authorization: null },
        dangerouslyAllowBrowser: true,
        maxRetries: 0,
        timeout: TIMEOUT_MS,
        ...(fetchImpl && { fetch: fetchImpl }),
      })
    : null

  return {
    async callTool({ system, user, toolName, jsonSchema, schema }) {
      if (!sdk) throw noKey()

      let message: Anthropic.Message
      try {
        message = await sdk.messages.create({
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: 'user', content: user }],
          tools: [
            {
              name: toolName,
              description: 'Renvoie le résultat demandé, strictement au format du schéma.',
              input_schema: jsonSchema as Anthropic.Tool.InputSchema,
            },
          ],
          tool_choice: { type: 'tool', name: toolName },
        })
      } catch (error) {
        throw toAiError(error)
      }

      const block = message.content.find((b) => b.type === 'tool_use' && b.name === toolName)
      if (!block || block.type !== 'tool_use') {
        throw new AiError('api', "La réponse de l'IA ne contient pas le résultat attendu.", { reason: 'format' })
      }
      const parsed = schema.safeParse(block.input)
      if (!parsed.success) {
        throw new AiError('api', "La réponse de l'IA n'a pas le format attendu.", { cause: parsed.error, reason: 'format' })
      }
      return parsed.data
    },
  }
}
