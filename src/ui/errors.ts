import { AiError, BUDGET_MESSAGE } from '../ai/client'
import { WeekIncompleteError } from '../domain/planner'

export const NO_KEY_MESSAGE = "Ajoutez votre clé d'accès à l'IA dans Réglages."
/** La base IndexedDB n'a pas pu être ouverte au démarrage (navigation privée, stockage bloqué...). */
export const DB_UNAVAILABLE_MESSAGE = "Impossible d'ouvrir les données de l'application (navigation privée ?)."
/** La semaine composée n'a pas pu être écrite dans la base : elle n'est pas affichée. */
export const SAVE_WEEK_MESSAGE = "Impossible d'enregistrer la semaine sur cet appareil."
const INVALID_KEY_MESSAGE = "La clé d'accès à l'IA semble invalide. Vérifiez-la dans Réglages."
const RATE_LIMIT_MESSAGE = "L'IA reçoit trop de requêtes. Réessayez dans quelques minutes."
const OFFLINE_MESSAGE = 'Pas de connexion Internet : la génération a besoin du réseau.'
const GENERIC_MESSAGE = 'Une erreur est survenue pendant la génération.'

/** Nombre maximal de raisons détaillées d'une semaine incomplète. */
const MAX_REASONS = 3

/** Retire toute chaîne ressemblant à une clé d'accès (garde-fou : les messages du client n'en contiennent pas). */
const redact = (text: string): string => text.replace(/sk-[A-Za-z0-9_-]{6,}/g, '…')

/**
 * Message français, sans jargon, d'une erreur de génération de la semaine (ou d'un repas).
 * Ne contient jamais de clé d'accès.
 */
export function describeGenerationError(e: unknown): string {
  if (e instanceof WeekIncompleteError) {
    const head = `Impossible de compléter la semaine : ${e.missing} repas manquant${e.missing > 1 ? 's' : ''}.`
    const reasons = e.reasons.slice(0, MAX_REASONS).map((r) => `• ${redact(r)}`)
    return [head, ...reasons].join('\n')
  }
  if (e instanceof AiError) {
    if (e.reason === 'budget') return BUDGET_MESSAGE
    if (e.kind === 'no-key') return NO_KEY_MESSAGE
    if (e.kind === 'offline') return OFFLINE_MESSAGE
    if (e.status === 401 || e.status === 403) return INVALID_KEY_MESSAGE
    if (e.status === 429) return RATE_LIMIT_MESSAGE
    const detail = redact(e.message).trim().replace(/\.$/, '')
    return `L'IA n'a pas pu répondre (${detail}).`
  }
  return GENERIC_MESSAGE
}
