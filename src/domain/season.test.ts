import { describe, expect, it } from 'vitest'
import type { Food } from './types'
import {
  eatingMonday,
  isFrozenSubstitute,
  isInSeason,
  planningMonday,
  seasonalHighlights,
  seasonMonthOf,
} from './season'

const mk = (over: Partial<Food> & Pick<Food, 'id'>): Food => ({
  name: over.id,
  category: 'legume',
  seasonMonths: 'all',
  minAgeMonths: 6,
  allergens: [],
  flavorFamily: 'legume-doux',
  aisle: 'fruits-legumes',
  icon: 'Carrot',
  ...over,
})

const summerVeg = mk({ id: 'courgette', seasonMonths: [6, 7, 8, 9], frozenAvailable: true })
const winterVeg = mk({ id: 'poireau', seasonMonths: [10, 11, 12, 1, 2, 3] })
const wideVeg = mk({ id: 'carotte', seasonMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] })
const allYear = mk({ id: 'riz', category: 'feculent', seasonMonths: 'all' })
const summerFruit = mk({ id: 'peche', category: 'fruit', seasonMonths: [7, 8] })

describe('seasonMonthOf', () => {
  it('returns the month of the Monday', () => {
    expect(seasonMonthOf('2026-12-28')).toBe(12)
    expect(seasonMonthOf('2027-01-04')).toBe(1)
    expect(seasonMonthOf('2026-03-02')).toBe(3)
  })
  it('throws on malformed or impossible dates', () => {
    for (const bad of ['2026-13-01', '2026-00-10', 'abc', '', '2026-12-99', '2026-12-00', '2026-02-30', '2026-1-4', '2026-12-14T00:00']) {
      expect(() => seasonMonthOf(bad), bad).toThrow()
    }
  })
})

describe('eatingMonday (local time)', () => {
  it('Monday gives that same Monday', () => {
    expect(eatingMonday(new Date(2026, 11, 14, 0, 5))).toBe('2026-12-14')
  })
  it('Tuesday to Saturday give the Monday of the week', () => {
    expect(eatingMonday(new Date(2026, 11, 15))).toBe('2026-12-14')
    expect(eatingMonday(new Date(2026, 11, 19, 23, 59))).toBe('2026-12-14')
  })
  it('Sunday gives null', () => {
    expect(eatingMonday(new Date(2026, 11, 13))).toBeNull()
    expect(eatingMonday(new Date(2026, 11, 20, 12))).toBeNull()
  })
  it('crosses month and year boundaries', () => {
    expect(eatingMonday(new Date(2027, 0, 2))).toBe('2026-12-28') // Saturday
    expect(eatingMonday(new Date(2027, 0, 1))).toBe('2026-12-28') // Friday
    expect(eatingMonday(new Date(2027, 0, 4))).toBe('2027-01-04') // Monday
    expect(eatingMonday(new Date(2026, 2, 1))).toBe(null) // Sunday 1 March 2026
    expect(eatingMonday(new Date(2026, 2, 4))).toBe('2026-03-02')
  })
  it('throws on an invalid date', () => {
    expect(() => eatingMonday(new Date(NaN))).toThrow()
  })
})

describe('planningMonday (local time)', () => {
  it('Sunday gives the next day', () => {
    expect(planningMonday(new Date(2026, 11, 13))).toBe('2026-12-14')
  })
  it('Monday gives the Monday after', () => {
    expect(planningMonday(new Date(2026, 11, 14))).toBe('2026-12-21')
  })
  it('Tuesday to Saturday give the next Monday', () => {
    expect(planningMonday(new Date(2026, 11, 15))).toBe('2026-12-21')
    expect(planningMonday(new Date(2026, 11, 19, 23, 59))).toBe('2026-12-21')
  })
  it('throws on an invalid date instead of returning NaN', () => {
    expect(() => planningMonday(new Date(NaN))).toThrow()
  })
  it('crosses month and year boundaries', () => {
    expect(planningMonday(new Date(2026, 11, 29))).toBe('2027-01-04')
    expect(planningMonday(new Date(2026, 11, 27))).toBe('2026-12-28')
  })
})

describe('isInSeason / isFrozenSubstitute', () => {
  it('knows seasonal and all-year foods', () => {
    expect(isInSeason(summerVeg, 7)).toBe(true)
    expect(isInSeason(summerVeg, 12)).toBe(false)
    expect(isInSeason(allYear, 12)).toBe(true)
  })
  it('frozen substitute only out of season and frozenAvailable', () => {
    expect(isFrozenSubstitute(summerVeg, 12)).toBe(true)
    expect(isFrozenSubstitute(summerVeg, 7)).toBe(false)
    expect(isFrozenSubstitute(winterVeg, 7)).toBe(false)
    expect(isFrozenSubstitute(allYear, 12)).toBe(false)
  })
})

describe('seasonalHighlights', () => {
  const foods = [wideVeg, allYear, summerVeg, winterVeg, summerFruit]
  it('keeps only seasonal vegetables and fruits in season, at most count', () => {
    const out = seasonalHighlights(7, foods, 10).map((f) => f.id)
    expect(out).toContain('peche')
    expect(out).toContain('courgette')
    expect(out).not.toContain('poireau')
    expect(out).not.toContain('riz')
    expect(seasonalHighlights(7, foods, 1)).toHaveLength(1)
  })
  it('puts the most distinctly seasonal first', () => {
    expect(seasonalHighlights(7, foods, 10)[0].id).toBe('peche')
  })
  it('is empty when count is 0', () => {
    expect(seasonalHighlights(7, foods, 0)).toEqual([])
  })
})
