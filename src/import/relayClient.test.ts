import { describe, expect, it, vi } from 'vitest'
import { fetchImage, fetchPage, RelayError } from './relayClient'

const RELAY = 'https://relais.exemple.workers.dev'
const PAGE = 'https://exemple.fr/recette?a=1&b=é'

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const okPage = () => jsonResponse({ html: '<p>ok</p>', finalUrl: 'https://exemple.fr/final' })

const fakeFetch = (res: () => Response | Promise<Response>) =>
  vi.fn<typeof fetch>(async () => res())

const calledUrl = (f: ReturnType<typeof fakeFetch>): string => String(f.mock.calls[0][0])
const calledHeaders = (f: ReturnType<typeof fakeFetch>): Headers =>
  new Headers((f.mock.calls[0][1] as RequestInit | undefined)?.headers)

describe('relayClient', () => {
  it('fetchPage calls the relay with the encoded url', async () => {
    const f = fakeFetch(okPage)
    const page = await fetchPage(RELAY, PAGE, f)
    expect(page).toEqual({ html: '<p>ok</p>', finalUrl: 'https://exemple.fr/final' })
    const url = new URL(calledUrl(f))
    expect(url.origin).toBe(RELAY)
    expect(url.searchParams.get('url')).toBe(PAGE)
    expect(url.searchParams.get('mode')).toBe('html')
    expect(calledUrl(f)).toContain(`url=${encodeURIComponent(PAGE)}`)
  })

  it('fetchPage throws on a non-200 answer with the French message of the relay', async () => {
    const f = fakeFetch(() => jsonResponse({ error: 'forbidden-origin', message: 'Origine refusée par le relais.' }, 403))
    const error = await fetchPage(RELAY, PAGE, f).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayError)
    expect(error).toMatchObject({ code: 'forbidden-origin', status: 403, message: 'Origine refusée par le relais.' })
  })

  it('uses a fallback French message when the error body is not JSON', async () => {
    const f = fakeFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }))
    const error = await fetchPage(RELAY, PAGE, f).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayError)
    expect((error as RelayError).status).toBe(502)
    expect((error as RelayError).message).toMatch(/relais/i)
    expect((error as RelayError).message).not.toContain('Bad gateway')
  })

  it('maps a network failure to RelayError offline', async () => {
    const f = fakeFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    const error = await fetchPage(RELAY, PAGE, f).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayError)
    expect(error).toMatchObject({ code: 'offline', status: 0 })
    expect((error as RelayError).message).toMatch(/connexion|relais/i)
  })

  it('rejects a 200 html answer that is not { html, finalUrl }', async () => {
    for (const body of [{ html: 3, finalUrl: 'x' }, { html: 'a' }, 'texte', null, { finalUrl: 'x' }]) {
      const f = fakeFetch(() => jsonResponse(body))
      await expect(fetchPage(RELAY, PAGE, f)).rejects.toMatchObject({ code: 'bad-response' })
    }
    const notJson = fakeFetch(() => new Response('pas du json', { status: 200 }))
    await expect(fetchPage(RELAY, PAGE, notJson)).rejects.toMatchObject({ code: 'bad-response' })
  })

  it('sends X-Relay-Token only when a non-empty token is given, never in the url', async () => {
    const withToken = fakeFetch(okPage)
    await fetchPage(RELAY, PAGE, withToken, 'SECRET-TOKEN')
    expect(calledHeaders(withToken).get('X-Relay-Token')).toBe('SECRET-TOKEN')
    expect(calledUrl(withToken)).not.toContain('SECRET-TOKEN')

    for (const token of [null, undefined, '', '   ']) {
      const f = fakeFetch(okPage)
      await fetchPage(RELAY, PAGE, f, token)
      expect(calledHeaders(f).has('X-Relay-Token')).toBe(false)
    }
  })

  it('trims the token before sending it', async () => {
    const f = fakeFetch(okPage)
    await fetchPage(RELAY, PAGE, f, '  TOK \n')
    expect(calledHeaders(f).get('X-Relay-Token')).toBe('TOK')
  })

  it('passes an abort signal and maps a timeout to RelayError timeout', async () => {
    const f = fakeFetch(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    const error = await fetchPage(RELAY, PAGE, f).catch((e: unknown) => e)
    expect((f.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal)
    expect(error).toBeInstanceOf(RelayError)
    expect(error).toMatchObject({ code: 'timeout', status: 0 })
    expect((error as RelayError).message).toMatch(/trop de temps|délai/i)
    const aborted = fakeFetch(() => {
      throw new DOMException('aborted', 'AbortError')
    })
    await expect(fetchImage(RELAY, 'https://e.fr/a.png', aborted)).rejects.toMatchObject({ code: 'timeout' })
  })

  it('never puts the token in an error message', async () => {
    const echo = fakeFetch(() => jsonResponse({ error: 'forbidden-token', message: 'Jeton refusé.' }, 403))
    const e1 = await fetchPage(RELAY, PAGE, echo, 'SECRET-TOKEN').catch((e: unknown) => e as RelayError)
    const off = fakeFetch(() => {
      throw new TypeError('Failed to fetch SECRET-TOKEN')
    })
    const e2 = await fetchPage(RELAY, PAGE, off, 'SECRET-TOKEN').catch((e: unknown) => e as RelayError)
    const bad = fakeFetch(() => jsonResponse({ nope: true }))
    const e3 = await fetchPage(RELAY, PAGE, bad, 'SECRET-TOKEN').catch((e: unknown) => e as RelayError)
    for (const e of [e1, e2, e3] as RelayError[]) {
      expect(e).toBeInstanceOf(RelayError)
      expect(e.message).not.toContain('SECRET-TOKEN')
      expect(JSON.stringify(e)).not.toContain('SECRET-TOKEN')
    }
  })

  it('tolerates a trailing slash or an existing query on the relay url', async () => {
    for (const relay of [RELAY, `${RELAY}/`, `${RELAY}/?x=1`]) {
      const f = fakeFetch(okPage)
      await fetchPage(relay, PAGE, f)
      const url = new URL(calledUrl(f))
      expect(url.origin).toBe(RELAY)
      expect(url.searchParams.get('url')).toBe(PAGE)
      expect(url.searchParams.get('mode')).toBe('html')
      expect(url.searchParams.getAll('url')).toHaveLength(1)
    }
  })

  it('fetchImage requests mode=image and returns the blob', async () => {
    const f = fakeFetch(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }))
    const blob = await fetchImage(RELAY, 'https://exemple.fr/photo.png', f, 'T')
    const url = new URL(calledUrl(f))
    expect(url.searchParams.get('mode')).toBe('image')
    expect(url.searchParams.get('url')).toBe('https://exemple.fr/photo.png')
    expect(calledHeaders(f).get('X-Relay-Token')).toBe('T')
    expect(blob.type).toBe('image/png')
    expect(blob.size).toBe(3)
  })

  it('fetchImage throws RelayError on an error answer, offline and non-image answers', async () => {
    const err = fakeFetch(() => jsonResponse({ error: 'too-large', message: 'Image trop lourde.' }, 413))
    await expect(fetchImage(RELAY, 'https://e.fr/a.png', err)).rejects.toMatchObject({ code: 'too-large', status: 413, message: 'Image trop lourde.' })
    const off = fakeFetch(() => {
      throw new TypeError('x')
    })
    await expect(fetchImage(RELAY, 'https://e.fr/a.png', off)).rejects.toMatchObject({ code: 'offline' })
    const notImage = fakeFetch(() => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
    await expect(fetchImage(RELAY, 'https://e.fr/a.png', notImage)).rejects.toMatchObject({ code: 'bad-response' })
  })
})
