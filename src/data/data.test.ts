import { describe, expect, it } from 'vitest'
import { ALLERGENS } from './allergens'
import { FOODS } from './foods'
import { PAIRINGS } from './pairings'
import * as lucide from 'lucide-react'
import { PORTION_RANGES, PROTEIN_DAILY_CAP_G } from './portions'
import { DATA_STATUS } from './sources'
import { AGE_BANDS } from '../domain/ages'
import { areFamiliesCompatible, areFamiliesForbidden } from '../domain/validate'
import type { AgeBandId, Aisle } from '../domain/types'

const AISLES: Aisle[] = ['fruits-legumes', 'viandes-poissons', 'cremerie', 'epicerie', 'surgeles']
const BANDS = Object.keys(AGE_BANDS) as AgeBandId[]

describe('reference data', () => {
  it('food ids are unique', () => {
    const ids = FOODS.map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('between 100 and 150 foods', () => {
    expect(FOODS.length).toBeGreaterThanOrEqual(100)
    expect(FOODS.length).toBeLessThanOrEqual(150)
  })

  it('every food icon is an export of lucide-react', () => {
    const exports = lucide as unknown as Record<string, unknown>
    for (const f of FOODS) expect(exports[f.icon], `${f.id}: ${f.icon}`).toBeDefined()
  })

  it('every food flavorFamily has an entry in PAIRINGS.compatible', () => {
    for (const f of FOODS) {
      expect(Object.keys(PAIRINGS.compatible), `${f.id}: ${f.flavorFamily}`).toContain(f.flavorFamily)
    }
  })

  it('no ham or charcuterie in the referential', () => {
    expect(FOODS.find((f) => f.id === 'jambon-blanc')).toBeUndefined()
  })

  it('hard cheeses are named as pasteurised', () => {
    for (const id of ['gruyere', 'emmental']) {
      expect(FOODS.find((f) => f.id === id)?.name, id).toMatch(/pasteuris/i)
    }
  })

  it("every food has a valid aisle and either 'all' or months 1-12", () => {
    for (const f of FOODS) {
      expect(AISLES, f.id).toContain(f.aisle)
      if (f.seasonMonths !== 'all') {
        expect(f.seasonMonths.length, f.id).toBeGreaterThan(0)
        for (const m of f.seasonMonths) {
          expect(Number.isInteger(m) && m >= 1 && m <= 12, `${f.id} month ${m}`).toBe(true)
        }
      }
    }
  })

  it('fruit and vegetable foods have an icon', () => {
    for (const f of FOODS.filter((x) => x.category === 'fruit' || x.category === 'legume')) {
      expect(f.icon, f.id).toBeTruthy()
    }
  })

  it('salt and sugar are flagged neverAdded', () => {
    for (const id of ['sel', 'sucre']) {
      const f = FOODS.find((x) => x.id === id)
      expect(f, id).toBeDefined()
      expect(f?.neverAdded).toBe(true)
    }
  })

  it('honey is not allowed before 12 months', () => {
    expect(FOODS.find((f) => f.id === 'miel')?.minAgeMonths).toBe(12)
  })

  it('every age band has portion ranges for legume, feculent, viande and fruit', () => {
    for (const band of BANDS) {
      for (const cat of ['legume', 'feculent', 'viande', 'fruit'] as const) {
        const r = PORTION_RANGES[band][cat]
        expect(r, `${band}/${cat}`).toBeDefined()
        expect(r!.minG, `${band}/${cat}`).toBeGreaterThan(0)
        expect(r!.maxG, `${band}/${cat}`).toBeGreaterThan(r!.minG)
      }
    }
  })

  it('per-meal protein maxima fit twice into the daily cap', () => {
    for (const band of BANDS) {
      expect(PROTEIN_DAILY_CAP_G[band], band).toBeGreaterThan(0)
      for (const cat of ['viande', 'poisson', 'oeuf'] as const) {
        const r = PORTION_RANGES[band][cat]
        expect(r!.maxG * 2, `${band}/${cat}`).toBeLessThanOrEqual(PROTEIN_DAILY_CAP_G[band])
      }
    }
  })

  it('pairings reference known flavour families', () => {
    const families = new Set(FOODS.map((f) => f.flavorFamily))
    for (const [k, v] of Object.entries(PAIRINGS.compatible)) {
      expect(families, k).toContain(k)
      for (const x of v) expect(families, `${k}->${x}`).toContain(x)
    }
    for (const [a, b] of PAIRINGS.forbidden) {
      expect(families, a).toContain(a)
      expect(families, b).toContain(b)
    }
  })

  it('no forbidden pair is also listed as compatible', () => {
    for (const [a, b] of PAIRINGS.forbidden) {
      expect(PAIRINGS.compatible[a] ?? [], `${a}/${b}`).not.toContain(b)
      expect(PAIRINGS.compatible[b] ?? [], `${b}/${a}`).not.toContain(a)
    }
  })

  it('every table has a non-empty source and provisional true', () => {
    expect(DATA_STATUS.provisional).toBe(true)
    for (const key of ['foods', 'pairings', 'portions', 'ages', 'storage', 'protein']) {
      const t = DATA_STATUS.tables[key]
      expect(t, key).toBeDefined()
      expect(t.source, key).toMatch(/^https:\/\//)
      expect(['official', 'judgement', 'plan'], key).toContain(t.basis)
      expect(t.provisional, key).toBe(true)
    }
  })

  it('savory base families: every pair is either compatible or forbidden, none unlisted', () => {
    const base = [
      'legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'allium', 'solanacee', 'racine',
      'feculent-neutre', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras', 'oeuf', 'laitier', 'legumineuse',
    ]
    for (const a of base) {
      for (const b of base) {
        const ok = areFamiliesCompatible(a, b) || areFamiliesForbidden(a, b)
        expect(ok, `${a}/${b}`).toBe(true)
      }
    }
  })

  it('choking-risk tags: rond / dur-cru / sec on the provisional lists, nothing else', () => {
    const byRisk = (risk: string) => FOODS.filter((f) => f.chokingRisk === risk).map((f) => f.id)
    expect(byRisk('rond')).toEqual(
      expect.arrayContaining(['raisin', 'cerise', 'myrtille', 'mirabelle', 'mais-doux', 'pois-chiche', 'haricot-rouge', 'grenade', 'radis']),
    )
    expect(byRisk('dur-cru')).toEqual(
      expect.arrayContaining(['pomme', 'poire', 'carotte', 'celeri-branche', 'concombre', 'chou-vert', 'fenouil']),
    )
    expect(byRisk('sec')).toEqual(expect.arrayContaining(['datte', 'pruneau', 'abricot-sec', 'chataigne']))
    for (const f of FOODS) expect([undefined, 'rond', 'dur-cru', 'sec'], f.id).toContain(f.chokingRisk)
  })

  it('garlic and shallot are herbe-epice (still allium); honey is never added', () => {
    for (const id of ['ail', 'echalote']) {
      const f = FOODS.find((x) => x.id === id)!
      expect(f.category).toBe('herbe-epice')
      expect(f.flavorFamily).toBe('allium')
    }
    expect(FOODS.find((f) => f.id === 'miel')?.neverAdded).toBe(true)
  })

  it('every food category has a portion range in every band (herbe-epice and autre included)', () => {
    const categories = new Set(FOODS.map((f) => f.category))
    for (const band of BANDS) {
      for (const category of categories) {
        expect(PORTION_RANGES[band][category], `${band}/${category}`).toBeDefined()
      }
      expect(PORTION_RANGES[band]['herbe-epice']).toEqual({ minG: 0.1, maxG: 5 })
      expect(PORTION_RANGES[band].autre).toEqual({ minG: 1, maxG: 15 })
    }
  })

  it('the allergen vocabulary covers every allergen used by the foods, with unique ids and labels', () => {
    const ids = ALLERGENS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(ALLERGENS.map((a) => a.label)).size).toBe(ids.length)
    const used = new Set(FOODS.flatMap((f) => f.allergens))
    for (const allergen of used) expect(ids, allergen).toContain(allergen)
    for (const id of ids) expect(used.has(id), id).toBe(true)
  })
})
