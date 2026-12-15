import { describe, expect, it } from 'vitest'
import { FOODS } from './foods'
import { PAIRINGS } from './pairings'
import { PORTION_RANGES } from './portions'
import { DATA_STATUS } from './sources'
import { AGE_BANDS } from '../domain/ages'
import type { AgeBandId, Aisle } from '../domain/types'

const AISLES: Aisle[] = ['fruits-legumes', 'viandes-poissons', 'cremerie', 'epicerie', 'surgeles']
const BANDS = Object.keys(AGE_BANDS) as AgeBandId[]

describe('reference data', () => {
  it('food ids are unique', () => {
    const ids = FOODS.map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('at least 100 foods', () => {
    expect(FOODS.length).toBeGreaterThanOrEqual(100)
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
    for (const key of ['foods', 'pairings', 'portions', 'ages']) {
      const t = DATA_STATUS.tables[key]
      expect(t, key).toBeDefined()
      expect(t.source.length, key).toBeGreaterThan(0)
      expect(t.provisional, key).toBe(true)
    }
  })
})
