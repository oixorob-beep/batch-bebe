import { describe, expect, it, vi } from 'vitest'
import { FOODS } from '@/data/foods'
import { AGE_BANDS } from '@/domain/ages'
import type { GenerationRequest } from '@/domain/planner'
import type { ValidationContext } from '@/domain/validate'
import { AiError, type AiClient } from './client'
import {
  GenerationFailedError,
  RecipeDraft,
  buildRecipePrompt,
  generateRecipe,
  makeGenerator,
} from './generate'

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

  it('follows the age band: honey is listed from 12 months', () => {
    const prompt = buildRecipePrompt(req({ band: '12-24' }), { ...ctx, band: '12-24' })
    expect(listedIds(prompt)).toContain('miel')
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
