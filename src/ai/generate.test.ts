import { describe, expect, it, vi } from 'vitest'
import { FOODS } from '@/data/foods'
import { AGE_BANDS } from '@/domain/ages'
import type { GenerationRequest } from '@/domain/planner'
import type { ValidationContext } from '@/domain/validate'
import { AiError, BUDGET_MESSAGE, createAiClient, type AiClient } from './client'
import {
  GenerationFailedError,
  RecipeDraft,
  buildRecipePrompt,
  foodsForBand,
  generateRecipe,
  budgetFor,
  makeBudget,
  makeGenerator,
  DEFAULT_GENERATION_BUDGET,
} from './generate'
import { composeWeek, GENERATION_CONCURRENCY } from '@/domain/planner'

type Draft = ReturnType<typeof RecipeDraft.parse>

const base: Omit<ValidationContext, 'allowFrozen'> = { band: '6-8', month: 1, foods: FOODS }
const ctx: ValidationContext = { ...base, allowFrozen: false }
const req = (over: Partial<GenerationRequest> = {}): GenerationRequest => ({
  band: '6-8',
  month: 1,
  slot: 'midi',
  avoidTitles: [],
  allowFrozen: false,
  ...over,
})

const goodDraft = (over: Partial<Draft> = {}): Draft => ({
  title: 'Purée de carotte et poulet',
  mealSlot: 'midi',
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients: [
    { foodId: 'carotte', gramsPerPortion: 90 },
    { foodId: 'pomme-de-terre', gramsPerPortion: 40 },
    { foodId: 'poulet', gramsPerPortion: 5 },
  ],
  portions: 6,
  textures: { '6-8': 'lisse' },
  freezable: true,
  steps: [
    { op: 'vapeur', foodIds: ['carotte', 'pomme-de-terre'], minutes: 20, note: 'Cuire les légumes à la vapeur.' },
    { op: 'mixer', foodIds: ['carotte', 'pomme-de-terre', 'poulet'], minutes: 3, note: 'Mixer finement.' },
  ],
  ...over,
})

// Honey (12 mois), salt (neverAdded), courgette (out of season in January, frozen-available), concombre (out of season, not frozen)
const badDraft = (): Draft => goodDraft({ ingredients: [{ foodId: 'inconnu', gramsPerPortion: 50 }] })

const fakeAi = (drafts: Draft[]): AiClient & { calls: { system: string; user: string; toolName: string; jsonSchema: object }[] } => {
  const calls: { system: string; user: string; toolName: string; jsonSchema: object }[] = []
  let i = 0
  return {
    calls,
    callTool: (async (args: { system: string; user: string; toolName: string; jsonSchema: object }) => {
      calls.push({ system: args.system, user: args.user, toolName: args.toolName, jsonSchema: args.jsonSchema })
      return drafts[Math.min(i++, drafts.length - 1)]
    }) as AiClient['callTool'],
  }
}

const listedIds = (prompt: string): string[] =>
  prompt.split('\n').flatMap((l) => {
    const m = /^([a-z0-9-]+) \| /.exec(l)
    return m ? [m[1]] : []
  })

describe('generateRecipe', () => {
  it('returns a valid recipe on the first attempt', async () => {
    const ai = fakeAi([goodDraft()])
    const recipe = await generateRecipe(ai, req(), ctx)
    expect(ai.calls).toHaveLength(1)
    expect(recipe.title).toBe('Purée de carotte et poulet')
    expect(recipe.mealSlot).toBe('midi')
    expect(ai.calls[0].toolName).toBeTruthy()
    expect((ai.calls[0].jsonSchema as { type?: string }).type).toBe('object')
  })

  it('feeds the violations back into the second attempt prompt', async () => {
    const ai = fakeAi([badDraft(), goodDraft()])
    const recipe = await generateRecipe(ai, req(), ctx)
    expect(ai.calls).toHaveLength(2)
    expect(ai.calls[0].user).not.toContain('UNKNOWN_FOOD')
    expect(ai.calls[1].user).toContain('UNKNOWN_FOOD')
    expect(ai.calls[1].user).toContain('Aliment inconnu : inconnu.')
    expect(recipe.title).toBe('Purée de carotte et poulet')
  })

  it('renders CHOKING, TEXTURE_STEP and TEXT violations in French in the retry prompt', async () => {
    const lisseNoMixer = goodDraft({
      title: 'Purée salée',
      textures: { '6-8': 'lisse' },
      steps: [{ op: 'vapeur', foodIds: ['carotte'], minutes: 10, note: 'Cuire à la vapeur.' }],
    })
    const ai = fakeAi([lisseNoMixer, goodDraft()])
    await generateRecipe(ai, req(), ctx)
    expect(ai.calls[1].user).toContain('TEXTURE_STEP : Texture « lisse » : la recette doit comporter une étape « mixer ».')
    expect(ai.calls[1].user).toMatch(/TEXT : .*« salée »/)
    const choking = goodDraft({
      ingredients: [{ foodId: 'myrtille', gramsPerPortion: 50 }],
      textures: { '9-12': 'morceaux' },
      steps: [{ op: 'preparer', foodIds: ['myrtille'], minutes: 5, note: 'Laver.' }],
    })
    const ai2 = fakeAi([choking, goodDraft({ textures: { '9-12': 'lisse' } })])
    await generateRecipe(ai2, req({ band: '9-12', month: 7 }), { ...ctx, band: '9-12', month: 7 })
    expect(ai2.calls[1].user).toMatch(/CHOKING : Myrtille .*risque d'étouffement/)
  })

  it('states the texture, choking and free-text rules in the prompt', () => {
    const prompt = buildRecipePrompt(req(), ctx)
    expect(prompt).toMatch(/Texture « lisse » : .*mixer/)
    expect(prompt).toMatch(/jamais en morceaux\. Chacun doit être listé dans les foodIds de l'étape « mixer »/)
    expect(prompt).toMatch(/l'étape « mixer » ou « ecraser » \(texture écrasé\)/)
    expect(prompt).toMatch(/les écraser à la fourchette sans les cuire ne suffit pas/)
    expect(prompt).toMatch(/CUITS/)
    expect(prompt).toMatch(/sans sel/)
    expect(prompt).not.toMatch(/Pas de miel avant 12 mois/)
  })

  it('throws GenerationFailedError after maxAttempts invalid drafts', async () => {
    const ai = fakeAi([badDraft()])
    const err = await generateRecipe(ai, req(), ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GenerationFailedError)
    expect(ai.calls).toHaveLength(3)
    expect((err as GenerationFailedError).violations.map((v) => v.code)).toContain('UNKNOWN_FOOD')
    const ai2 = fakeAi([badDraft()])
    await expect(generateRecipe(ai2, req(), ctx, 2)).rejects.toBeInstanceOf(GenerationFailedError)
    expect(ai2.calls).toHaveLength(2)
  })

  it('generated recipe has origin generee, a fresh id and icons image', async () => {
    const ai = fakeAi([goodDraft({ mealSlot: 'soir' })])
    const a = await generateRecipe(ai, req({ slot: 'midi' }), ctx)
    const b = await generateRecipe(ai, req({ slot: 'midi' }), ctx)
    expect(a.origin).toBe('generee')
    expect(a.image).toEqual({ kind: 'icons' })
    expect(a.id).toBeTruthy()
    expect(a.id).not.toBe(b.id)
    expect(a.mealSlot).toBe('midi') // forced to the requested slot
    expect(a.sourceUrl).toBeUndefined()
  })

  it('does not retry an AiError from the client', async () => {
    const callTool = vi.fn().mockRejectedValue(new AiError('offline', 'Pas de connexion.'))
    const err = await generateRecipe({ callTool } as unknown as AiClient, req(), ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect((err as AiError).kind).toBe('offline')
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('counts a draft without a texture for the band as invalid', async () => {
    const ai = fakeAi([goodDraft({ textures: { '9-12': 'ecrase' } }), goodDraft()])
    await generateRecipe(ai, req(), ctx)
    expect(ai.calls).toHaveLength(2)
    expect(ai.calls[1].user).toContain('TEXTURE')
  })

  it('counts a non-freezable draft as invalid when mustBeFreezable is requested', async () => {
    const ai = fakeAi([goodDraft({ freezable: false }), goodDraft({ freezable: true })])
    const recipe = await generateRecipe(ai, req({ mustBeFreezable: true }), ctx)
    expect(ai.calls).toHaveLength(2)
    expect(ai.calls[1].user).toContain('congelable')
    expect(recipe.freezable).toBe(true)

    const failing = fakeAi([goodDraft({ freezable: false })])
    const err = (await generateRecipe(failing, req({ mustBeFreezable: true }), ctx).catch((e: unknown) => e)) as GenerationFailedError
    expect(err).toBeInstanceOf(GenerationFailedError)
    expect(err.violations.length).toBeGreaterThan(0)

    // not required: a non-freezable draft is fine
    const ok = await generateRecipe(fakeAi([goodDraft({ freezable: false })]), req(), ctx)
    expect(ok.freezable).toBe(false)
  })
})

describe('buildRecipePrompt', () => {
  it('prompt lists only foods allowed for the band and season', () => {
    const prompt = buildRecipePrompt(req(), ctx)
    const ids = listedIds(prompt)
    expect(ids).toContain('carotte') // toute l'année
    expect(ids).toContain('pomme') // de saison en janvier
    expect(ids).not.toContain('miel') // 12 mois minimum
    expect(ids).not.toContain('sel') // jamais ajouté
    expect(ids).not.toContain('sucre')
    expect(ids).not.toContain('poivron') // 9 mois minimum
    expect(ids).not.toContain('tomate') // hors saison, pas surgelé
    expect(ids).not.toContain('courgette') // hors saison (surgelé seulement si autorisé)
    // every listed food obeys the rules
    const byId = new Map(FOODS.map((f) => [f.id, f]))
    for (const id of ids) {
      const f = byId.get(id)!
      expect(f.minAgeMonths).toBeLessThanOrEqual(AGE_BANDS['6-8'].minMonths)
      expect(f.neverAdded).toBeFalsy()
    }
    expect(prompt).toContain('carotte | Carotte | legume | legume-doux')
  })

  it('lists frozen out-of-season foods only when allowFrozen is true', () => {
    expect(listedIds(buildRecipePrompt(req({ allowFrozen: false }), ctx))).not.toContain('courgette')
    const withFrozen = buildRecipePrompt(req({ allowFrozen: true }), { ...ctx, allowFrozen: true })
    expect(listedIds(withFrozen)).toContain('courgette')
    expect(listedIds(withFrozen)).not.toContain('tomate') // hors saison et jamais surgelé
  })

  it('follows the age band: champignon is listed from 12 months, honey never (added sugar)', () => {
    const prompt = buildRecipePrompt(req({ band: '12-24' }), { ...ctx, band: '12-24' })
    expect(listedIds(prompt)).not.toContain('miel')
    expect(listedIds(prompt)).toContain('champignon')
  })

  it('states band, textures, portions, protein cap, slot, rules and French output', () => {
    const prompt = buildRecipePrompt(req({ band: '9-12' }), { ...ctx, band: '9-12' })
    expect(prompt).toContain('9 à 12 mois')
    expect(prompt).toContain('lisse')
    expect(prompt).toContain('morceaux')
    expect(prompt).toMatch(/textures.*9-12/s)
    expect(prompt).toContain('viande : 2 à 5 g')
    expect(prompt).toContain('légume : 50 à 150 g'.replace('légume', 'legume'))
    expect(prompt).toContain('10 g par jour')
    expect(prompt).toContain('plat complet')
    expect(prompt).toMatch(/sel/i)
    expect(prompt).toMatch(/sucre/i)
    expect(prompt).toMatch(/miel/i)
    expect(prompt).toMatch(/français/i)
    expect(prompt).toMatch(/uniquement/i)
  })

  it('describes the slot', () => {
    expect(buildRecipePrompt(req({ slot: 'soir' }), ctx)).toContain('plus léger')
    expect(buildRecipePrompt(req({ slot: 'fruit' }), ctx)).toContain('compote')
  })

  it('includes preferences, freezable requirement and titles to avoid', () => {
    const plain = buildRecipePrompt(req(), ctx)
    expect(plain).not.toContain('Vieux titre')
    expect(plain).not.toMatch(/congelable/i)
    const p = buildRecipePrompt(
      req({ preferTexture: 'ecrase', preferProtein: 'poisson', mustBeFreezable: true, avoidTitles: ['Vieux titre', 'Autre plat'] }),
      ctx,
    )
    expect(p).toContain('Vieux titre')
    expect(p).toContain('Autre plat')
    expect(p).toMatch(/texture.*ecrase/is)
    expect(p).toMatch(/poisson/)
    expect(p).toMatch(/congelable/i)
  })

  it('lists previous violations when given', () => {
    const p = buildRecipePrompt(req(), ctx, [{ code: 'QUANTITY', foodId: 'carotte', message: 'Carotte : 500 g par portion.' }])
    expect(p).toContain('QUANTITY')
    expect(p).toContain('Carotte : 500 g par portion.')
  })
})

describe('makeGenerator', () => {
  it('builds the context from the request allowFrozen flag', async () => {
    const ai = fakeAi([goodDraft({ ingredients: [{ foodId: 'courgette', gramsPerPortion: 90 }, { foodId: 'poulet', gramsPerPortion: 5 }] })])
    const gen = makeGenerator(ai, base)
    // courgette is out of season in January: invalid without frozen, valid with it
    await expect(gen(req({ allowFrozen: false }))).rejects.toBeInstanceOf(GenerationFailedError)
    const recipe = await gen(req({ allowFrozen: true }))
    expect(recipe.origin).toBe('generee')
    expect(listedIds(ai.calls[ai.calls.length - 1].user)).toContain('courgette')
  })
})

const RECIPE_TOOL = 'proposer_recette'

describe('malformed answers', () => {
  const formatError = () => new AiError('api', 'réponse illisible', { reason: 'format' })
  const scripted = (steps: (Draft | AiError)[]) => {
    const calls: { user: string }[] = []
    let i = 0
    const ai = {
      callTool: (async (args: { user: string }) => {
        calls.push({ user: args.user })
        const step = steps[Math.min(i++, steps.length - 1)]
        if (step instanceof AiError) throw step
        return step
      }) as AiClient['callTool'],
    }
    return { ai, calls }
  }

  it('retries inside generateRecipe after a format error and succeeds on the next valid draft', async () => {
    const { ai, calls } = scripted([formatError(), goodDraft()])
    const recipe = await generateRecipe(ai, req(), ctx)
    expect(calls).toHaveLength(2)
    expect(calls[1].user).toContain('réponse illisible (format invalide)')
    expect(recipe.origin).toBe('generee')
  })

  it('throws GenerationFailedError after 3 malformed answers', async () => {
    const { ai, calls } = scripted([formatError()])
    const err = await generateRecipe(ai, req(), ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GenerationFailedError)
    expect(calls).toHaveLength(3)
  })

  it('end to end: no tool_use block, then a zod-invalid input, then a valid draft', async () => {
    const msg = (content: unknown[]) =>
      new Response(
        JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', content, stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    const tool = (input: unknown) => msg([{ type: 'tool_use', id: 't', name: RECIPE_TOOL, input }])
    const answers = [msg([{ type: 'text', text: 'oups' }]), tool({ title: 3 }), tool(goodDraft())]
    const fetchImpl = vi.fn().mockImplementation(async () => answers.shift())
    const ai = createAiClient({ apiKey: 'sk-test', model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const recipe = await generateRecipe(ai, req(), ctx)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(recipe.title).toBe('Purée de carotte et poulet')
  })

  it('a fatal AiError still propagates at once', async () => {
    const { ai, calls } = scripted([new AiError('api', 'clé invalide', { status: 401 })])
    const err = await generateRecipe(ai, req(), ctx).catch((e: unknown) => e)
    expect((err as AiError).fatal).toBe(true)
    expect(calls).toHaveLength(1)
  })
})

describe('AiError flags', () => {
  it.each([
    ['no-key', undefined, true],
    ['offline', undefined, true],
    ['api', 401, true],
    ['api', 403, true],
    ['api', 429, true],
    ['api', 500, false],
    ['api', undefined, false],
  ] as const)('kind %s status %s -> fatal %s', (kind, status, fatal) => {
    expect(new AiError(kind, 'm', { status }).fatal).toBe(fatal)
  })
})

describe('makeGenerator latch', () => {
  it('rethrows the same fatal error on later calls without touching the network', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'x' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const ai = createAiClient({ apiKey: 'sk-test', model: 'm', fetchImpl: fetchImpl as unknown as typeof fetch })
    const gen = makeGenerator(ai, base)
    const first = await gen(req()).catch((e: unknown) => e)
    expect(first).toBeInstanceOf(AiError)
    expect((first as AiError).fatal).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const second = await gen(req({ slot: 'soir' })).catch((e: unknown) => e)
    const third = await gen(req({ slot: 'fruit' })).catch((e: unknown) => e)
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does not latch a non-fatal error', async () => {
    const callTool = vi.fn().mockRejectedValueOnce(new AiError('api', 'boom', { status: 500 })).mockResolvedValue(goodDraft())
    const gen = makeGenerator({ callTool } as unknown as AiClient, base)
    await expect(gen(req())).rejects.toBeInstanceOf(AiError)
    await expect(gen(req())).resolves.toBeDefined()
  })

  it('composeWeek with a dead key stops within the concurrency window', async () => {
    const callTool = vi.fn().mockRejectedValue(new AiError('api', 'clé invalide', { status: 401 }))
    const gen = makeGenerator({ callTool } as unknown as AiClient, { band: '12-24', month: 12, foods: FOODS })
    const err = await composeWeek({ mondayISO: '2026-12-14', band: '12-24', library: [], history: [], foods: FOODS, generator: gen }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    expect(callTool.mock.calls.length).toBeLessThanOrEqual(GENERATION_CONCURRENCY)
  })
})

describe('generation budget', () => {
  const alwaysBad = () => {
    const callTool = vi.fn().mockResolvedValue(badDraft())
    return { callTool, ai: { callTool } as unknown as AiClient }
  }
  const compose = (generator: ReturnType<typeof makeGenerator>) =>
    composeWeek({ mondayISO: '2026-12-14', band: '12-24', library: [], history: [], foods: FOODS, generator })
  const wide = { band: '12-24' as const, month: 12, foods: FOODS }

  it('defaults to 60 AI calls per user action', () => {
    expect(DEFAULT_GENERATION_BUDGET).toBe(60)
    expect(makeBudget()).toEqual({ remaining: 60 })
  })

  it('budgetFor sizes the budget to the work: max(60, 4 x slots to generate), always a fresh object', () => {
    expect(budgetFor(24)).toEqual({ remaining: 96 })
    expect(budgetFor(2)).toEqual({ remaining: 60 })
    expect(budgetFor(0)).toEqual({ remaining: 60 })
    expect(budgetFor(15)).toEqual({ remaining: 60 })
    expect(budgetFor(16)).toEqual({ remaining: 64 })
    expect(budgetFor(100)).toEqual({ remaining: 400 })
    expect(budgetFor(24)).not.toBe(budgetFor(24))
  })

  it('composeWeek rejects with the fatal budget error after exactly `budget` calls', async () => {
    const { callTool, ai } = alwaysBad()
    const budget = makeBudget(7)
    const err = await compose(makeGenerator(ai, wide, { budget })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiError)
    const aiError = err as AiError
    expect(aiError.fatal).toBe(true)
    expect(aiError.kind).toBe('api')
    expect(aiError.reason).toBe('budget')
    expect(aiError.message).toBe(
      "Trop d'essais : la génération a été arrêtée pour limiter les coûts. Réessayez ou ajustez vos réglages.",
    )
    expect(aiError.message).toBe(BUDGET_MESSAGE)
    expect(callTool).toHaveBeenCalledTimes(7)
    expect(budget.remaining).toBe(0)
  })

  it('uses the default budget of 60 calls when none is given', async () => {
    const { callTool, ai } = alwaysBad()
    const err = await compose(makeGenerator(ai, wide)).catch((e: unknown) => e)
    expect((err as AiError).reason).toBe('budget')
    expect(callTool).toHaveBeenCalledTimes(60)
  })

  it('is shared across generators (a retry spends the same budget)', async () => {
    const { callTool, ai } = alwaysBad()
    const budget = makeBudget(4)
    await expect(makeGenerator(ai, wide, { budget })(req({ month: 12 }))).rejects.toBeInstanceOf(GenerationFailedError)
    expect(callTool).toHaveBeenCalledTimes(3)
    const second = await makeGenerator(ai, wide, { budget })(req({ month: 12 })).catch((e: unknown) => e)
    expect((second as AiError).reason).toBe('budget')
    expect(callTool).toHaveBeenCalledTimes(4)
  })

  it('does not count a call that was refused for lack of budget, and keeps rejecting without network', async () => {
    const { callTool, ai } = alwaysBad()
    const gen = makeGenerator(ai, wide, { budget: makeBudget(0) })
    const a = await gen(req()).catch((e: unknown) => e)
    const b = await gen(req({ slot: 'soir' })).catch((e: unknown) => e)
    expect(a).toBe(b)
    expect(callTool).not.toHaveBeenCalled()
  })
})

describe('makeGenerator accepted()', () => {
  it('records every recipe returned (validated), and neither the rejected drafts nor the failures', async () => {
    const ai = fakeAi([badDraft(), goodDraft(), goodDraft({ title: 'Autre plat' })])
    const gen = makeGenerator(ai, base)
    expect(gen.accepted()).toEqual([])
    const first = await gen(req()) // bad draft, then a valid one inside the same generateRecipe call
    expect(gen.accepted()).toEqual([first])
    const second = await gen(req())
    expect(gen.accepted().map((r) => r.id)).toEqual([first.id, second.id])
    // a hopeless request adds nothing
    const hopeless = makeGenerator(fakeAi([badDraft()]), base)
    await expect(hopeless(req())).rejects.toBeInstanceOf(GenerationFailedError)
    expect(hopeless.accepted()).toEqual([])
  })

  it('keeps what was accepted when the budget runs out, and returns a copy', async () => {
    const callTool = vi.fn().mockResolvedValue(goodDraft())
    const budget = makeBudget(2)
    const gen = makeGenerator({ callTool } as unknown as AiClient, base, { budget })
    const a = await gen(req())
    const b = await gen(req())
    const err = await gen(req()).catch((e: unknown) => e)
    expect((err as AiError).reason).toBe('budget')
    const kept = gen.accepted()
    expect(kept.map((r) => r.id)).toEqual([a.id, b.id])
    kept.pop()
    expect(gen.accepted()).toHaveLength(2)
  })
})

describe('foods for the 24-36 band (pieces only)', () => {
  const ctx2436: ValidationContext = { band: '24-36', month: 9, foods: FOODS, allowFrozen: false }
  it('the generation prompt lists no round or dry food at 24-36, but keeps them at 12-24', () => {
    const ids = listedIds(buildRecipePrompt(req({ band: '24-36', month: 9 }), ctx2436))
    for (const id of ['raisin', 'myrtille', 'pois-chiche', 'datte', 'mais-doux', 'radis']) expect(ids, id).not.toContain(id)
    for (const id of ['carotte', 'pomme', 'poulet']) expect(ids, id).toContain(id)
    const younger = listedIds(buildRecipePrompt(req({ band: '12-24', month: 9 }), { ...ctx2436, band: '12-24' }))
    expect(younger).toContain('raisin')
    expect(younger).toContain('myrtille')
  })

  it('foodsForBand keeps rond/sec foods whenever the band allows lisse or ecrase', () => {
    const ids = (band: ValidationContext['band']) => foodsForBand({ ...ctx2436, band }).map((f) => f.id)
    expect(ids('24-36')).not.toContain('pois-chiche')
    expect(ids('12-24')).toContain('pois-chiche')
    expect(ids('9-12')).toContain('pois-chiche')
  })
})

describe('prompt follows the validation context', () => {
  it('uses ctx.band and ctx.month, not req.band / req.month', () => {
    const prompt = buildRecipePrompt(req({ band: '6-8', month: 1 }), { ...ctx, band: '12-24', month: 7 })
    expect(prompt).toContain('12 à 24 mois')
    expect(listedIds(prompt)).toContain('champignon')
    expect(listedIds(prompt)).toContain('tomate') // en saison en juillet
  })

  it('omits foods with an excluded allergen', () => {
    const prompt = buildRecipePrompt(req(), { ...ctx, excludedAllergens: ['poisson', 'gluten'] })
    const ids = listedIds(prompt)
    expect(ids).not.toContain('cabillaud')
    expect(ids).not.toContain('semoule')
    expect(ids).toContain('poulet')
  })

  it('gives pairing info, age bounds and per-food wording', () => {
    const prompt = buildRecipePrompt(req(), ctx)
    expect(prompt).toContain('volaille + viande-rouge')
    expect(prompt).toContain('fruit-doux')
    expect(prompt).toContain('minAgeMonths doit être au plus 6')
    expect(prompt).toContain('maxAgeMonths au moins 8')
    expect(prompt).toContain("par catégorie d'aliments")
    expect(prompt).not.toContain('PAR ALIMENT')
  })

  it('shows the previous draft title and ingredients on retry', async () => {
    const ai = fakeAi([badDraft(), goodDraft()])
    await generateRecipe(ai, req(), ctx)
    expect(ai.calls[1].user).toContain('Purée de carotte et poulet')
    expect(ai.calls[1].user).toContain('inconnu (50 g)')
  })
})
