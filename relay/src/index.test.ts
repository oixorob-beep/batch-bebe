import { describe, expect, it, vi } from 'vitest'
import worker, { handleRequest } from './index'

const ORIGIN = 'https://app.example.com'
const env = { ALLOWED_ORIGIN: ORIGIN }
const MB = 1024 * 1024

type Fetch = typeof fetch

function request(
  target: string | null,
  opts: { origin?: string | null; method?: string; mode?: string; token?: string } = {},
): Request {
  const u = new URL('https://relay.example.workers.dev/')
  if (target !== null) u.searchParams.set('url', target)
  if (opts.mode !== undefined) u.searchParams.set('mode', opts.mode)
  const headers = new Headers()
  const origin = opts.origin === undefined ? ORIGIN : opts.origin
  if (origin !== null) headers.set('Origin', origin)
  if (opts.token !== undefined) headers.set('X-Relay-Token', opts.token)
  return new Request(u, { method: opts.method ?? 'GET', headers })
}

function htmlResponse(body = '<html><body>Bonjour</body></html>', ct = 'text/html; charset=utf-8'): Response {
  return new Response(body, { status: 200, headers: { 'Content-Type': ct } })
}

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    impl(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init),
  )
}

async function errorOf(res: Response): Promise<{ error: string; message: string }> {
  expect(res.headers.get('Content-Type')).toContain('application/json')
  return (await res.json()) as { error: string; message: string }
}

describe('origin and method', () => {
  it('rejects a request whose Origin is not ALLOWED_ORIGIN (403)', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request('https://example.com/', { origin: 'https://evil.example' }), env, f as Fetch)
    expect(res.status).toBe(403)
    expect((await errorOf(res)).error).toBe('forbidden-origin')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects a request without Origin (403)', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request('https://example.com/', { origin: null }), env, f as Fetch)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toMatchObject({ error: 'forbidden-origin' })
    expect(res.headers.has('Access-Control-Allow-Origin')).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })

  it('accepts any entry of a comma-separated ALLOWED_ORIGIN, matching exactly', async () => {
    const multi = { ALLOWED_ORIGIN: ' https://app.example.com , http://localhost:5173 ' }
    const f = mockFetch(() => htmlResponse())
    const a = await handleRequest(request('https://example.com/', { origin: 'http://localhost:5173' }), multi, f as Fetch)
    expect(a.status).toBe(200)
    expect(a.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173')
    expect(a.headers.get('Vary')).toContain('Origin')
    const b = await handleRequest(request('https://example.com/', { origin: ORIGIN }), multi, f as Fetch)
    expect(b.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    for (const bad of ['http://localhost:5174', 'https://app.example.com.evil.example', 'https://app.example.com/', 'null']) {
      const r = await handleRequest(request('https://example.com/', { origin: bad }), multi, f as Fetch)
      expect(r.status).toBe(403)
    }
  })

  it('answers OPTIONS preflight', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request(null, { method: 'OPTIONS' }), env, f as Fetch)
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, X-Relay-Token')
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400')
    expect(res.headers.get('Vary')).toContain('Origin')
    expect(f).not.toHaveBeenCalled()
  })

  it('refuses the OPTIONS preflight of a disallowed origin (403)', async () => {
    const res = await handleRequest(request(null, { method: 'OPTIONS', origin: 'https://evil.example' }), env, mockFetch(() => htmlResponse()) as Fetch)
    expect(res.status).toBe(403)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('rejects methods other than GET and OPTIONS (405)', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const u = new URL('https://relay.example.workers.dev/?url=https%3A%2F%2Fexample.com%2F')
      const req = new Request(u, { method, headers: { Origin: ORIGIN }, body: '{}' })
      const res = await handleRequest(req, env, mockFetch(() => htmlResponse()) as Fetch)
      expect(res.status).toBe(405)
      expect((await errorOf(res)).error).toBe('method-not-allowed')
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    }
  })
})

describe('shared token (RELAY_TOKEN)', () => {
  const secret = 's3cret-token-0123456789-abcdefghijklmnop'
  const withToken = { ALLOWED_ORIGIN: ORIGIN, RELAY_TOKEN: secret }

  it('rejects a request without the token (403) when RELAY_TOKEN is set', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request('https://example.com/'), withToken, f as Fetch)
    expect(res.status).toBe(403)
    expect((await errorOf(res)).error).toBe('forbidden-token')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects a wrong token (403), including a forged-Origin curl-like request', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const token of ['wrong', secret + 'x', secret.slice(0, -1), secret.toUpperCase()]) {
      const res = await handleRequest(request('https://example.com/', { token }), withToken, f as Fetch)
      expect(res.status, token).toBe(403)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('accepts the right token', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request('https://example.com/', { token: secret }), withToken, f as Fetch)
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
  })

  it('still checks the Origin first (disallowed origin with the right token: 403, no CORS header)', async () => {
    const res = await handleRequest(request('https://example.com/', { token: secret, origin: 'https://evil.example' }), withToken, mockFetch(() => htmlResponse()) as Fetch)
    expect(res.status).toBe(403)
    expect(res.headers.has('Access-Control-Allow-Origin')).toBe(false)
  })

  it('does not require the token on the OPTIONS preflight', async () => {
    const res = await handleRequest(request(null, { method: 'OPTIONS' }), withToken, mockFetch(() => htmlResponse()) as Fetch)
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, X-Relay-Token')
  })

  it('applies to image mode and to other methods too', async () => {
    const f = mockFetch(() => new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }))
    expect((await handleRequest(request('https://example.com/a.png', { mode: 'image' }), withToken, f as Fetch)).status).toBe(403)
    expect((await handleRequest(request('https://example.com/a.png', { mode: 'image', token: secret }), withToken, f as Fetch)).status).toBe(200)
    const post = new Request('https://relay.example.workers.dev/?url=https%3A%2F%2Fexample.com%2F', { method: 'POST', headers: { Origin: ORIGIN }, body: '{}' })
    expect((await handleRequest(post, withToken, f as Fetch)).status).toBe(403)
  })

  it('treats an empty-string or undefined secret as unset (Origin-only)', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const e of [{ ALLOWED_ORIGIN: ORIGIN, RELAY_TOKEN: '' }, { ALLOWED_ORIGIN: ORIGIN, RELAY_TOKEN: undefined }, { ALLOWED_ORIGIN: ORIGIN }]) {
      const res = await handleRequest(request('https://example.com/'), e, f as Fetch)
      expect(res.status).toBe(200)
    }
  })

  it('an unset secret ignores any token sent', async () => {
    const f = mockFetch(() => htmlResponse())
    const res = await handleRequest(request('https://example.com/', { token: 'whatever' }), env, f as Fetch)
    expect(res.status).toBe(200)
  })
})

describe('request validation', () => {
  it('rejects non-http(s) schemes (400)', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['ftp://example.com/a', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'gopher://example.com/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects a missing, relative or malformed url (400)', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of [null, '', '/relative/path', 'not a url', 'http://']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, String(target)).toBe(400)
      expect((await errorOf(res)).error).toBe('invalid-request')
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects localhost, 127.0.0.1, 10.x, 192.168.x, 172.16-31.x, 169.254.x, [::1] and .local/.internal hosts (400)', async () => {
    const f = mockFetch(() => htmlResponse())
    const blocked = [
      'http://localhost/',
      'http://LOCALHOST/',
      'http://localhost./',
      'http://foo.localhost/',
      'http://127.0.0.1/',
      'http://127.1.2.3/',
      'http://10.0.0.1/',
      'http://10.255.255.255/',
      'http://192.168.1.1/',
      'http://172.16.0.1/',
      'http://172.20.5.5/',
      'http://172.31.255.255/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0.0.0.0/',
      'http://100.64.0.1/',
      'http://100.127.255.255/',
      'http://192.0.0.5/',
      'http://198.18.0.1/',
      'http://198.19.255.255/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::1]/',
      'http://[::]/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://printer.local/',
      'http://db.internal/',
      'http://host.localdomain/',
      'http://nas.lan/',
      'http://router.home.arpa/',
      'http://intranet/',
    ]
    for (const target of blocked) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('blocks IPv4 written as decimal, hex or octal (WHATWG normalisation)', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://0x7f000001/', 'http://127.1/', 'http://3232235777/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('blocks IPv4-mapped IPv6 addresses that map to a private IPv4, and unclassifiable literals', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of [
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[::ffff:192.168.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::127.0.0.1]/',
      'http://[64:ff9b::7f00:1]/',
      'http://[2002:7f00:1::]/',
      'http://[ff02::1]/',
    ]) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('allows public IP literals and public hosts', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['http://8.8.8.8/', 'https://example.com/a?b=c', 'http://[2606:4700:4700::1111]/', 'http://[::ffff:8.8.8.8]/', 'http://172.15.0.1/', 'http://172.32.0.1/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(200)
    }
  })

  it('respects the IPv4 range boundaries (100.64/10, 198.18/15, 224/4)', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['http://100.63.255.255/', 'http://100.128.0.1/', 'http://198.17.255.255/', 'http://198.20.0.1/', 'http://223.255.255.254/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(200)
    }
    for (const target of ['http://224.0.0.0/', 'http://100.64.0.0/', 'http://198.18.0.0/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
  })

  it('allows a 6to4 address only when its embedded IPv4 is public', async () => {
    const f = mockFetch(() => htmlResponse())
    const ok = await handleRequest(request('http://[2002:808:808::1]/'), env, f as Fetch) // 8.8.8.8
    expect(ok.status).toBe(200)
    for (const target of ['http://[2002:c0a8:101::1]/', 'http://[2002:a00:1::]/', 'http://[2002:7f00:1::]/', 'http://[2002:a9fe:a9fe::]/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
  })

  it('blocks the IPv4-translated form ::ffff:0:a.b.c.d', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['http://[::ffff:0:7f00:1]/', 'http://[::ffff:0:8.8.8.8]/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('only accepts default ports', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['http://example.com:8080/', 'https://example.com:8443/', 'http://example.com:22/', 'https://example.com:444/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
    for (const target of ['http://example.com:80/', 'https://example.com:443/', 'http://example.com:443/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(200)
    }
  })

  it('rejects userinfo in the url', async () => {
    const f = mockFetch(() => htmlResponse())
    for (const target of ['https://user:pass@example.com/', 'https://user@example.com/', 'https://:pass@example.com/']) {
      const res = await handleRequest(request(target), env, f as Fetch)
      expect(res.status, target).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects an invalid mode (400) and defaults to html', async () => {
    const f = mockFetch(() => htmlResponse())
    const bad = await handleRequest(request('https://example.com/', { mode: 'text' }), env, f as Fetch)
    expect(bad.status).toBe(400)
    expect((await errorOf(bad)).error).toBe('invalid-request')
    expect(f).not.toHaveBeenCalled()
    const ok = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(ok.status).toBe(200)
  })
})

describe('upstream request', () => {
  it('sends a clean GET without cookies or client headers, with a timeout signal', async () => {
    const f = mockFetch(() => htmlResponse())
    const req = new Request('https://relay.example.workers.dev/?url=https%3A%2F%2Fexample.com%2Fr', {
      headers: { Origin: ORIGIN, Cookie: 'sid=secret', Authorization: 'Bearer x', Referer: 'https://app.example.com/', 'X-Forwarded-For': '1.2.3.4' },
    })
    await handleRequest(req, env, f as Fetch)
    expect(f).toHaveBeenCalledTimes(1)
    const [url, init] = f.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://example.com/r')
    expect(init.method).toBe('GET')
    expect(init.redirect).toBe('manual')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const h = new Headers(init.headers)
    expect(h.get('Accept')).toBe('text/html,application/xhtml+xml')
    expect(h.get('User-Agent')).toBe('batch-bebe-relay/1.0')
    expect([...h.keys()].sort()).toEqual(['accept', 'user-agent'])
  })

  it('uses an image Accept header in image mode', async () => {
    const f = mockFetch(() => new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }))
    await handleRequest(request('https://example.com/a.png', { mode: 'image' }), env, f as Fetch)
    const init = f.mock.calls[0]![1] as RequestInit
    expect(new Headers(init.headers).get('Accept')).toBe('image/*')
  })

  it('answers 504 on timeout', async () => {
    const f = mockFetch(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(504)
    expect((await errorOf(res)).error).toBe('timeout')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
  })

  it('answers 504 when the abort happens while reading the body', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new DOMException('The operation timed out.', 'TimeoutError'))
      },
    })
    const f = mockFetch(() => new Response(body, { headers: { 'Content-Type': 'text/html' } }))
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(504)
  })

  it('answers 502 on a network error and on a non-2xx upstream status', async () => {
    const boom = mockFetch(() => {
      throw new TypeError('fetch failed')
    })
    expect((await handleRequest(request('https://example.com/'), env, boom as Fetch)).status).toBe(502)
    for (const status of [404, 500, 304]) {
      const f = mockFetch(() => new Response('nope', { status, headers: { 'Content-Type': 'text/html' } }))
      const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
      expect(res.status, String(status)).toBe(502)
      expect((await errorOf(res)).error).toBe('upstream-error')
    }
  })
})

describe('redirects', () => {
  it('follows a redirect and reports the final url', async () => {
    const f = mockFetch((url) =>
      url === 'https://example.com/a'
        ? new Response(null, { status: 301, headers: { Location: '/b' } })
        : htmlResponse('<p>fin</p>'),
    )
    const res = await handleRequest(request('https://example.com/a'), env, f as Fetch)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ html: '<p>fin</p>', finalUrl: 'https://example.com/b' })
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('revalidates the host on each redirect and stops after 3 hops', async () => {
    // 3 redirections suivies, la 4e est refusée.
    let n = 0
    const loop = mockFetch(() => new Response(null, { status: 302, headers: { Location: `https://example.com/hop${++n}` } }))
    const tooMany = await handleRequest(request('https://example.com/start'), env, loop as Fetch)
    expect(tooMany.status).toBe(502)
    expect((await errorOf(tooMany)).error).toBe('upstream-error')
    expect(loop).toHaveBeenCalledTimes(4)

    // Exactement 3 redirections : accepté.
    let m = 0
    const three = mockFetch(() =>
      m < 3 ? new Response(null, { status: 307, headers: { Location: `https://example.com/h${++m}` } }) : htmlResponse(),
    )
    const ok = await handleRequest(request('https://example.com/start'), env, three as Fetch)
    expect(ok.status).toBe(200)
    expect(three).toHaveBeenCalledTimes(4)

    // Une redirection vers un hôte privé est bloquée au saut, sans appel réseau.
    const toPrivate = mockFetch((url) =>
      url === 'https://example.com/start'
        ? new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } })
        : htmlResponse(),
    )
    const blocked = await handleRequest(request('https://example.com/start'), env, toPrivate as Fetch)
    expect(blocked.status).toBe(400)
    expect(toPrivate).toHaveBeenCalledTimes(1)
  })

  it('blocks redirects to localhost, other schemes, other ports and userinfo', async () => {
    for (const location of ['http://localhost/admin', 'http://10.0.0.5/', 'ftp://example.com/x', 'https://example.com:8443/', 'https://u:p@example.com/', 'http://[::1]/', 'http://2130706433/']) {
      const f = mockFetch(() => new Response(null, { status: 302, headers: { Location: location } }))
      const res = await handleRequest(request('https://example.com/start'), env, f as Fetch)
      expect(res.status, location).toBe(400)
      expect(f, location).toHaveBeenCalledTimes(1)
    }
  })

  it('answers 502 for a redirect without Location', async () => {
    const f = mockFetch(() => new Response(null, { status: 302 }))
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(502)
  })
})

describe('html mode', () => {
  it('returns html and finalUrl as JSON with the CORS header', async () => {
    const f = mockFetch(() => htmlResponse('<h1>Soupe</h1>'))
    const res = await handleRequest(request('https://example.com/soupe'), env, f as Fetch)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('application/json')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(res.headers.get('Vary')).toContain('Origin')
    expect(await res.json()).toEqual({ html: '<h1>Soupe</h1>', finalUrl: 'https://example.com/soupe' })
  })

  it('accepts application/xhtml+xml', async () => {
    const f = mockFetch(() => htmlResponse('<html/>', 'application/xhtml+xml; charset=utf-8'))
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(200)
  })

  it('decodes utf-8 by default and latin1 when declared', async () => {
    const utf8 = mockFetch(() => new Response(new TextEncoder().encode('crème brûlée'), { headers: { 'Content-Type': 'text/html' } }))
    const a = (await (await handleRequest(request('https://example.com/'), env, utf8 as Fetch)).json()) as { html: string }
    expect(a.html).toBe('crème brûlée')
    const latin = mockFetch(() => new Response(new Uint8Array([0x63, 0x72, 0xe8, 0x6d, 0x65]), { headers: { 'Content-Type': 'text/html; charset=ISO-8859-1' } }))
    const b = (await (await handleRequest(request('https://example.com/'), env, latin as Fetch)).json()) as { html: string }
    expect(b.html).toBe('crème')
  })

  it('rejects non-html responses in html mode', async () => {
    for (const ct of ['application/json', 'image/png', 'application/pdf', 'text/plain', 'application/octet-stream']) {
      const f = mockFetch(() => new Response('x', { headers: { 'Content-Type': ct } }))
      const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
      expect(res.status, ct).toBe(415)
      expect((await errorOf(res)).error).toBe('unsupported-type')
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    }
    const none = mockFetch(() => new Response(new Uint8Array([1, 2, 3])))
    const res = await handleRequest(request('https://example.com/'), env, none as Fetch)
    expect(res.status).toBe(415)
  })

  it('rejects responses over 2 MB', async () => {
    const big = mockFetch(() => new Response('a'.repeat(2 * MB + 1), { headers: { 'Content-Type': 'text/html' } }))
    const res = await handleRequest(request('https://example.com/'), env, big as Fetch)
    expect(res.status).toBe(413)
    expect((await errorOf(res)).error).toBe('too-large')

    const exact = mockFetch(() => new Response('a'.repeat(2 * MB), { headers: { 'Content-Type': 'text/html' } }))
    expect((await handleRequest(request('https://example.com/'), env, exact as Fetch)).status).toBe(200)
  })

  it('rejects early when Content-Length exceeds the cap, without reading the body', async () => {
    let pulled = false
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true
        },
      },
      { highWaterMark: 0 },
    )
    const f = mockFetch(() => new Response(body, { headers: { 'Content-Type': 'text/html', 'Content-Length': String(2 * MB + 1) } }))
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(413)
    expect(pulled).toBe(false)
  })

  it('stops reading a streamed body (no Content-Length) once the cap is crossed', async () => {
    let chunks = 0
    let cancelled = false
    const chunk = new Uint8Array(256 * 1024).fill(97)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks++
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    })
    const f = mockFetch(() => new Response(body, { headers: { 'Content-Type': 'text/html' } }))
    const res = await handleRequest(request('https://example.com/'), env, f as Fetch)
    expect(res.status).toBe(413)
    expect(cancelled).toBe(true)
    expect(chunks).toBeLessThan(20) // l'infini n'est jamais lu
  })
})

describe('image mode', () => {
  it('image mode only accepts image content types', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const ok = mockFetch(() => new Response(png, { headers: { 'Content-Type': 'image/png' } }))
    const res = await handleRequest(request('https://example.com/a.png', { mode: 'image' }), env, ok as Fetch)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png)

    for (const ct of ['text/html', 'application/json', 'application/octet-stream', 'text/plain']) {
      const f = mockFetch(() => new Response('x', { headers: { 'Content-Type': ct } }))
      const r = await handleRequest(request('https://example.com/a', { mode: 'image' }), env, f as Fetch)
      expect(r.status, ct).toBe(415)
    }
  })

  it('only serves raster types, normalised, with a restrictive CSP', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    for (const [sent, served] of [['IMAGE/PNG; charset=x', 'image/png'], ['image/jpeg', 'image/jpeg'], ['image/webp', 'image/webp'], ['image/gif', 'image/gif'], ['image/avif', 'image/avif'], [' image/png ;q=1', 'image/png']]) {
      const f = mockFetch(() => new Response(bytes, { headers: { 'Content-Type': sent! } }))
      const res = await handleRequest(request('https://example.com/a', { mode: 'image' }), env, f as Fetch)
      expect(res.status, sent).toBe(200)
      expect(res.headers.get('Content-Type')).toBe(served)
      expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  it('rejects other or ambiguous image types (415)', async () => {
    for (const ct of ['image/png, image/svg+xml', 'image/png,text/html', 'image/x-icon', 'image/tiff', 'image/bmp', 'image/svg+xml', 'image/', 'image/png+xml']) {
      const f = mockFetch(() => new Response('x', { headers: { 'Content-Type': ct } }))
      const res = await handleRequest(request('https://example.com/a', { mode: 'image' }), env, f as Fetch)
      expect(res.status, ct).toBe(415)
    }
  })

  it('rejects SVG images (415)', async () => {
    for (const ct of ['image/svg+xml', 'image/svg+xml; charset=utf-8', 'IMAGE/SVG+XML']) {
      const f = mockFetch(() => new Response('<svg/>', { headers: { 'Content-Type': ct } }))
      const res = await handleRequest(request('https://example.com/a.svg', { mode: 'image' }), env, f as Fetch)
      expect(res.status, ct).toBe(415)
    }
  })

  it('applies the 2 MB cap to images too', async () => {
    const f = mockFetch(() => new Response(new Uint8Array(2 * MB + 1), { headers: { 'Content-Type': 'image/jpeg' } }))
    const res = await handleRequest(request('https://example.com/a.jpg', { mode: 'image' }), env, f as Fetch)
    expect(res.status).toBe(413)
  })
})

describe('worker entry', () => {
  it('exposes a fetch handler that delegates to handleRequest', async () => {
    const res = await worker.fetch(request('https://example.com/', { origin: 'https://evil.example' }), env)
    expect(res.status).toBe(403)
  })
})
