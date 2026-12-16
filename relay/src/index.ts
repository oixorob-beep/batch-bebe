/**
 * Relais d'import (Cloudflare Worker).
 *
 * Récupère une page web (mode html) ou une image (mode image) pour le compte de
 * l'application, afin de contourner les restrictions CORS du navigateur.
 * Ne stocke rien, ne transmet aucun cookie ni en-tête du client.
 *
 * Paquet indépendant : aucun import depuis l'application.
 */

export interface Env {
  /** Origine(s) autorisée(s), séparées par des virgules. */
  ALLOWED_ORIGIN: string
  /**
   * Jeton partagé optionnel (secret Wrangler). S'il est défini et non vide, toute
   * requête autre que OPTIONS doit porter l'en-tête X-Relay-Token égal à ce jeton.
   */
  RELAY_TOKEN?: string
}

const MAX_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 10_000
const MAX_URL_LENGTH = 2048
const USER_AGENT = 'batch-bebe-relay/1.0'
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

type Mode = 'html' | 'image'
type ErrorCode =
  | 'forbidden-origin'
  | 'forbidden-token'
  | 'method-not-allowed'
  | 'invalid-request'
  | 'too-large'
  | 'unsupported-type'
  | 'upstream-error'
  | 'timeout'

// ---------------------------------------------------------------------------
// Réponses

function corsHeaders(origin: string | null): Headers {
  const h = new Headers({ Vary: 'Origin' })
  if (origin !== null) h.set('Access-Control-Allow-Origin', origin)
  return h
}

function errorResponse(status: number, error: ErrorCode, message: string, origin: string | null): Response {
  const h = corsHeaders(origin)
  h.set('Content-Type', 'application/json; charset=utf-8')
  h.set('Cache-Control', 'no-store')
  return new Response(JSON.stringify({ error, message }), { status, headers: h })
}

/** Erreur interne : transporte le statut et le message français à renvoyer. */
class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
  }
}

// ---------------------------------------------------------------------------
// Origine

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** Comparaison à temps constant : on compare les condensats SHA-256 des deux valeurs. */
async function tokenMatches(provided: string | null, expected: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided ?? '')),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ])
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  let diff = provided === null ? 1 : 0
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!
  return diff === 0
}

// ---------------------------------------------------------------------------
// Contrôle des adresses (anti-SSRF)

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home.arpa']

function isBlockedIPv4(a: number, b: number, c: number): boolean {
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64/10 (CGNAT)
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // lien local, métadonnées cloud
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16/12
  if (a === 192 && b === 168) return true // 192.168/16
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18/15
  if (a >= 224) return true // multicast, réservé, broadcast
  return false
}

/** Découpe une adresse IPv6 (sans crochets) en 8 groupes de 16 bits ; null si illisible. */
function parseIPv6(input: string): number[] | null {
  let s = input.toLowerCase()
  if (s.includes('%')) return null // identifiant de zone
  // IPv4 incorporée en fin d'adresse (a.b.c.d) -> deux groupes hexadécimaux
  const lastColon = s.lastIndexOf(':')
  const tail = s.slice(lastColon + 1)
  if (tail.includes('.')) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail)
    if (!m) return null
    const o = m.slice(1).map(Number)
    if (o.some((n) => n > 255)) return null
    s = `${s.slice(0, lastColon + 1)}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const toGroups = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    for (const g of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null
      out.push(parseInt(g, 16))
    }
    return out
  }
  const head = toGroups(halves[0]!)
  if (head === null) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const rest = toGroups(halves[1]!)
  if (rest === null) return null
  const missing = 8 - head.length - rest.length
  if (missing < 1) return null
  return [...head, ...new Array<number>(missing).fill(0), ...rest]
}

function isBlockedIPv6(literal: string): boolean {
  const g = parseIPv6(literal)
  if (g === null) return true // non classable : bloqué
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number]
  const high = (x: number): [number, number] => [x >> 8, x & 0xff]
  const lowGroupsZero = g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (g0 === 0 && lowGroupsZero) {
    if (g5 === 0xffff) {
      // IPv4 mappée ::ffff:a.b.c.d -> mêmes règles que l'IPv4
      const [a, b] = high(g6)
      const [c] = high(g7)
      return isBlockedIPv4(a, b, c)
    }
    return true // ::, ::1, ::a.b.c.d (compatible IPv4, obsolète)
  }
  if (g0 === 0x2002) {
    // 6to4 : l'IPv4 est incorporée dans g1:g2
    const [a, b] = high(g1)
    const [c] = high(g2)
    return isBlockedIPv4(a, b, c)
  }
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return true // Teredo, documentation
  // Seules les adresses unicast globales (2000::/3) sont acceptées ; le reste
  // (fc00::/7, fe80::/10, ff00::/8, 64:ff9b::/96, ...) est bloqué.
  return (g0 & 0xe000) !== 0x2000
}

/** Retourne un message d'erreur si l'adresse ne doit pas être récupérée, sinon null. */
function checkUrl(url: URL): string | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'Seules les adresses http et https sont acceptées.'
  }
  if (url.username !== '' || url.password !== '') {
    return "Les adresses contenant un identifiant ou un mot de passe sont refusées."
  }
  if (url.port !== '' && url.port !== '80' && url.port !== '443') {
    return 'Seuls les ports par défaut (80 et 443) sont acceptés.'
  }
  const refused = 'Cette adresse n’est pas autorisée.'
  let host = url.hostname.toLowerCase()
  if (host === '') return refused
  if (host.startsWith('[') && host.endsWith(']')) {
    return isBlockedIPv6(host.slice(1, -1)) ? refused : null
  }
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (host === '' || host === 'localhost' || host === 'home.arpa') return refused
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return refused
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) {
    return isBlockedIPv4(Number(v4[1]), Number(v4[2]), Number(v4[3])) ? refused : null
  }
  if (!host.includes('.')) return refused // nom sans point (réseau interne)
  if (/^\d+$/.test(host.slice(host.lastIndexOf('.') + 1))) return refused // IPv4 mal formée
  return null
}

function parseTarget(raw: string): { url: URL } | { message: string } {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return { message: "L’adresse à récupérer est absente ou trop longue." }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { message: "L’adresse à récupérer n’est pas valide." }
  }
  const problem = checkUrl(url)
  return problem === null ? { url } : { message: problem }
}

// ---------------------------------------------------------------------------
// Récupération

function isAbort(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'name' in e && (e.name === 'TimeoutError' || e.name === 'AbortError')
}

function upstreamFailure(e: unknown): RelayError {
  if (isAbort(e)) return new RelayError(504, 'timeout', 'Le site a mis trop de temps à répondre.')
  return new RelayError(502, 'upstream-error', 'Impossible de joindre le site demandé.')
}

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel()
  } catch {
    // sans importance
  }
}

/** Suit au plus MAX_REDIRECTS redirections, en revalidant chaque adresse. */
async function fetchFollowing(start: URL, mode: Mode, fetchImpl: typeof fetch): Promise<{ res: Response; finalUrl: URL; signal: AbortSignal }> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const headers = {
    Accept: mode === 'html' ? 'text/html,application/xhtml+xml' : 'image/*',
    'User-Agent': USER_AGENT,
  }
  let current = start
  for (let hop = 0; ; hop++) {
    let res: Response
    try {
      res = await fetchImpl(current.href, { method: 'GET', redirect: 'manual', headers, signal })
    } catch (e) {
      throw upstreamFailure(e)
    }
    if (!REDIRECT_STATUSES.has(res.status)) return { res, finalUrl: current, signal }

    await discard(res)
    const location = res.headers.get('Location')
    if (location === null || location === '') {
      throw new RelayError(502, 'upstream-error', 'Le site a répondu par une redirection invalide.')
    }
    if (hop >= MAX_REDIRECTS) {
      throw new RelayError(502, 'upstream-error', 'Le site redirige trop de fois.')
    }
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      throw new RelayError(502, 'upstream-error', 'Le site a répondu par une redirection invalide.')
    }
    const problem = checkUrl(next)
    if (problem !== null) {
      throw new RelayError(400, 'invalid-request', `Une redirection mène vers une adresse refusée. ${problem}`)
    }
    current = next
  }
}

const TOO_LARGE = new RelayError(413, 'too-large', 'La page ou l’image dépasse la taille maximale de 2 Mo.')

/** Lit le corps en flux et s'arrête dès que la limite est franchie. */
async function readLimited(res: Response): Promise<Uint8Array<ArrayBuffer>> {
  const declared = res.headers.get('Content-Length')
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > MAX_BYTES) {
    await discard(res)
    throw TOO_LARGE
  }
  if (res.body === null) return new Uint8Array(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw TOO_LARGE
      }
      chunks.push(value)
    }
  } catch (e) {
    if (e === TOO_LARGE) throw e
    throw upstreamFailure(e)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

function mediaType(contentType: string | null): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase()
}

const RASTER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])

/** Type d'image normalisé, ou null s'il n'est pas dans la liste (SVG et valeurs ambiguës refusés). */
function rasterType(contentType: string | null): string | null {
  const bare = (contentType ?? '').split(';')[0]!
  if (bare.includes(',')) return null // plusieurs types déclarés : ambigu
  const type = bare.trim().toLowerCase()
  return RASTER_TYPES.has(type) ? type : null
}

function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const m = /charset\s*=\s*"?([^;"\s]+)/i.exec(contentType ?? '')
  const charset = (m?.[1] ?? 'utf-8').toLowerCase()
  const label = ['iso-8859-1', 'latin1', 'latin-1', 'windows-1252', 'cp1252'].includes(charset) ? 'windows-1252' : 'utf-8'
  return new TextDecoder(label).decode(bytes)
}

// ---------------------------------------------------------------------------
// Point d'entrée

export async function handleRequest(req: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const requestOrigin = req.headers.get('Origin')
  if (requestOrigin === null || !allowedOrigins(env).includes(requestOrigin)) {
    return errorResponse(403, 'forbidden-origin', 'Ce site n’est pas autorisé à utiliser le relais.', null)
  }
  const origin = requestOrigin

  if (req.method === 'OPTIONS') {
    const h = corsHeaders(origin)
    h.set('Access-Control-Allow-Methods', 'GET, OPTIONS')
    h.set('Access-Control-Allow-Headers', 'Content-Type, X-Relay-Token')
    h.set('Access-Control-Max-Age', '86400')
    return new Response(null, { status: 204, headers: h })
  }
  const expectedToken = env.RELAY_TOKEN ?? ''
  if (expectedToken !== '' && !(await tokenMatches(req.headers.get('X-Relay-Token'), expectedToken))) {
    return errorResponse(403, 'forbidden-token', 'Le jeton du relais est absent ou incorrect.', origin)
  }
  if (req.method !== 'GET') {
    return errorResponse(405, 'method-not-allowed', 'Seules les requêtes GET sont acceptées.', origin)
  }

  try {
    const params = new URL(req.url).searchParams
    const mode = params.get('mode') ?? 'html'
    if (mode !== 'html' && mode !== 'image') {
      return errorResponse(400, 'invalid-request', 'Le mode demandé doit être « html » ou « image ».', origin)
    }
    const target = parseTarget(params.get('url') ?? '')
    if (!('url' in target)) return errorResponse(400, 'invalid-request', target.message, origin)

    const { res, finalUrl } = await fetchFollowing(target.url, mode, fetchImpl)
    if (res.status < 200 || res.status >= 300) {
      await discard(res)
      return errorResponse(502, 'upstream-error', `Le site a répondu avec une erreur (${res.status}).`, origin)
    }

    const contentType = res.headers.get('Content-Type')
    const type = mediaType(contentType)
    if (mode === 'html') {
      if (type !== 'text/html' && type !== 'application/xhtml+xml') {
        await discard(res)
        return errorResponse(415, 'unsupported-type', 'Le site n’a pas renvoyé une page web.', origin)
      }
      const html = decodeBody(await readLimited(res), contentType)
      const h = corsHeaders(origin)
      h.set('Content-Type', 'application/json; charset=utf-8')
      h.set('Cache-Control', 'no-store')
      return new Response(JSON.stringify({ html, finalUrl: finalUrl.href }), { status: 200, headers: h })
    }

    const imageType = rasterType(contentType)
    if (imageType === null) {
      await discard(res)
      return errorResponse(415, 'unsupported-type', 'Le site n’a pas renvoyé une image acceptée (JPEG, PNG, WebP, GIF ou AVIF).', origin)
    }
    const bytes = await readLimited(res)
    const h = corsHeaders(origin)
    h.set('Content-Type', imageType)
    h.set('Cache-Control', 'no-store')
    h.set('Content-Security-Policy', "default-src 'none'; sandbox")
    h.set('X-Content-Type-Options', 'nosniff')
    return new Response(bytes, { status: 200, headers: h })
  } catch (e) {
    if (e instanceof RelayError) return errorResponse(e.status, e.code, e.message, origin)
    return errorResponse(502, 'upstream-error', 'Une erreur est survenue en contactant le site.', origin)
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env)
  },
}
