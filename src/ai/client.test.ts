import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AiError, createAiClient } from './client'

const KEY = 'sk-ant-test-SECRET-123'

const schema = z.object({ title: z.string(), n: z.number() })
const jsonSchema = { type: 'object', properties: { title: { type: 'string' }, n: { type: 'number' } }, required: ['title', 'n'] }

const args = {
  system: 'Tu es un assistant.',
  user: 'Donne une recette.',
  toolName: 'submit_recipe',
  jsonSchema,
  schema,
}

const messageResponse = (content: unknown[], status = 200): Response =>
  new Response(
    JSON.stringify({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content,
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  )

const toolUse = (input: unknown) => ({ type: 'tool_use', id: 'toolu_1', name: 'submit_recipe', input })

const errorResponse = (status: number): Response =>
  new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const headersOf = (init: RequestInit | undefined, input?: RequestInfo | URL): Headers => {
  const h = new Headers(input instanceof Request ? input.headers : undefined)
  new Headers(init?.headers).forEach((v, k) => h.set(k, v))
  return h
}

describe('createAiClient', () => {
  it.each([null, ''])('throws AiError no-key without a key (%j)', async (apiKey) => {
    const fetchImpl = vi.fn()
    const ai = createAiClient({ apiKey, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = await ai.callTool(args).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect((err as AiError).kind).toBe('no-key')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('throws AiError offline when fetch rejects', async () => {
    const original = new TypeError('Failed to fetch')
    const fetchImpl = vi.fn().mockRejectedValue(original)
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = await ai.callTool(args).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect((err as AiError).kind).toBe('offline')
    expect((err as AiError).cause).toBeDefined()
    expect((err as AiError).message).not.toContain(KEY)
    expect(fetchImpl).toHaveBeenCalledTimes(1) // maxRetries: 0
  })

  it('sends the anthropic-dangerous-direct-browser-access header, x-api-key and a forced tool_choice', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(messageResponse([toolUse({ title: 'a', n: 1 })]))
    const ai = createAiClient({ apiKey: KEY, model: 'claude-sonnet-5-5', fetchImpl: fetchImpl as unknown as typeof fetch })
    await ai.callTool(args)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [input, init] = fetchImpl.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined]
    const headers = headersOf(init, input)
    expect(headers.get('x-api-key')).toBe(KEY)
    expect(headers.get('authorization')).toBeNull()
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe('true')
    const body = JSON.parse(String(init?.body))
    expect(body.model).toBe('claude-sonnet-5-5')
    expect(body.system).toBe(args.system)
    expect(body.messages).toEqual([{ role: 'user', content: args.user }])
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'submit_recipe' })
    expect(body.tools).toHaveLength(1)
    expect(body.tools[0].name).toBe('submit_recipe')
    expect(body.tools[0].input_schema).toEqual(jsonSchema)
  })

  it('returns the tool input parsed by the zod schema', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(messageResponse([{ type: 'text', text: 'ok' }, toolUse({ title: 'Purée', n: 3 })]))
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    await expect(ai.callTool(args)).resolves.toEqual({ title: 'Purée', n: 3 })
  })

  it('throws AiError api when the tool input does not match the schema', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(messageResponse([toolUse({ title: 1 })]))
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = await ai.callTool(args).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect((err as AiError).kind).toBe('api')
  })

  it('throws AiError api when there is no tool_use block', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(messageResponse([{ type: 'text', text: 'bonjour' }]))
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = await ai.callTool(args).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect((err as AiError).kind).toBe('api')
  })

  it.each([401, 403])('throws AiError api telling the key looks invalid on HTTP %i', async (status) => {
    const fetchImpl = vi.fn().mockImplementation(async () => errorResponse(status))
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = (await ai.callTool(args).catch((e: unknown) => e)) as AiError
    expect(err).toBeInstanceOf(AiError)
    expect(err.kind).toBe('api')
    expect(err.message).toContain('clé')
    expect(err.message).not.toContain(KEY)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it.each([429, 500, 529])('throws AiError api with the status on HTTP %i, without retrying', async (status) => {
    const fetchImpl = vi.fn().mockImplementation(async () => errorResponse(status))
    const ai = createAiClient({ apiKey: KEY, model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const err = (await ai.callTool(args).catch((e: unknown) => e)) as AiError
    expect(err).toBeInstanceOf(AiError)
    expect(err.kind).toBe('api')
    expect(err.message).toContain(String(status))
    expect(err.message).not.toContain(KEY)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
