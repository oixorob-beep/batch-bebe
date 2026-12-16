/**
 * Client du relais d'import (voir relay/README.md) : récupère une page web ou une image pour le compte de
 * l'application. Les messages sont en français et ne contiennent jamais le jeton, qui ne voyage que dans
 * l'en-tête `X-Relay-Token` (jamais dans l'adresse).
 */

/** Erreur du relais ou de la liaison avec lui. `status` vaut 0 quand aucune réponse n'a été reçue. */
export class RelayError extends Error {
  code: string
  status: number
  constructor(code: string, status: number, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'RelayError'
    this.code = code
    this.status = status
  }
}

const OFFLINE_MESSAGE = 'Impossible de joindre le relais : vérifiez votre connexion Internet et l’adresse du relais dans Réglages.'
const TIMEOUT_MESSAGE = 'Le relais a mis trop de temps à répondre. Réessayez dans un instant.'
const TIMEOUT_MS = 15_000
const BAD_RESPONSE_MESSAGE = 'Le relais a renvoyé une réponse inattendue. Vérifiez son adresse dans Réglages.'
const FALLBACK_MESSAGE = (status: number): string => `Le relais a répondu par une erreur (${status}).`

const isTimeout = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && ['TimeoutError', 'AbortError'].includes((error as { name?: unknown }).name as string)

const timeoutSignal = (): AbortSignal | undefined =>
  typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(TIMEOUT_MS) : undefined

function relayRequestUrl(relayUrl: string, target: string, mode: 'html' | 'image'): string {
  let url: URL
  try {
    url = new URL(relayUrl.trim())
  } catch {
    throw new RelayError('invalid-relay-url', 0, 'L’adresse du relais est invalide : corrigez-la dans Réglages.')
  }
  // `set` remplace un éventuel paramètre homonyme déjà présent dans l'adresse du relais.
  url.searchParams.set('url', target)
  url.searchParams.set('mode', mode)
  return url.toString()
}

async function call(
  relayUrl: string,
  target: string,
  mode: 'html' | 'image',
  fetchImpl: typeof fetch,
  token: string | null | undefined,
): Promise<Response> {
  const requestUrl = relayRequestUrl(relayUrl, target, mode)
  const headers: Record<string, string> = {}
  const cleanToken = token?.trim()
  if (cleanToken) headers['X-Relay-Token'] = cleanToken
  const signal = timeoutSignal()
  let res: Response
  try {
    res = await fetchImpl(requestUrl, { method: 'GET', headers, ...(signal && { signal }) })
  } catch (cause) {
    // Le message d'origine du navigateur n'est pas repris (il pourrait citer l'adresse ou l'en-tête).
    if (isTimeout(cause)) throw new RelayError('timeout', 0, TIMEOUT_MESSAGE, { cause })
    throw new RelayError('offline', 0, OFFLINE_MESSAGE, { cause })
  }
  if (res.ok) return res

  let code = 'relay-error'
  let message = FALLBACK_MESSAGE(res.status)
  try {
    const body: unknown = await res.json()
    if (body && typeof body === 'object') {
      const { error, message: text } = body as { error?: unknown; message?: unknown }
      if (typeof error === 'string' && error) code = error
      if (typeof text === 'string' && text) message = text
    }
  } catch {
    // corps non JSON : message de repli
  }
  throw new RelayError(code, res.status, message)
}

export async function fetchPage(
  relayUrl: string,
  pageUrl: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  token?: string | null,
): Promise<{ html: string; finalUrl: string }> {
  const res = await call(relayUrl, pageUrl, 'html', fetchImpl, token)
  let body: unknown
  try {
    body = await res.json()
  } catch (cause) {
    if (isTimeout(cause)) throw new RelayError('timeout', 0, TIMEOUT_MESSAGE, { cause })
    throw new RelayError('bad-response', res.status, BAD_RESPONSE_MESSAGE, { cause })
  }
  const { html, finalUrl } = (body ?? {}) as { html?: unknown; finalUrl?: unknown }
  if (typeof html !== 'string' || typeof finalUrl !== 'string') {
    throw new RelayError('bad-response', res.status, BAD_RESPONSE_MESSAGE)
  }
  return { html, finalUrl }
}

export async function fetchImage(
  relayUrl: string,
  imageUrl: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  token?: string | null,
): Promise<Blob> {
  const res = await call(relayUrl, imageUrl, 'image', fetchImpl, token)
  const type = (res.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  if (!type.startsWith('image/')) throw new RelayError('bad-response', res.status, BAD_RESPONSE_MESSAGE)
  try {
    return await res.blob()
  } catch (cause) {
    if (isTimeout(cause)) throw new RelayError('timeout', 0, TIMEOUT_MESSAGE, { cause })
    throw new RelayError('offline', 0, OFFLINE_MESSAGE, { cause })
  }
}
