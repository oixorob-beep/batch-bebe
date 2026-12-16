/** Message affiché quand l'adresse du relais n'est pas acceptable. */
export const RELAY_ADDRESS_ERROR =
  "L'adresse du relais doit commencer par https:// (ou http://localhost pour un essai sur cet ordinateur)."

/**
 * Règle unique pour l'adresse du relais (Réglages ET import d'une sauvegarde) : https, ou http seulement vers
 * localhost / 127.0.0.1 (développement) ; ni identifiant ni mot de passe dans l'adresse.
 */
export function isAllowedRelayUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return url.hostname !== ''
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
}
