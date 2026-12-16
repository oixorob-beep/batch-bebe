import { describe, expect, it } from 'vitest'
import { assignStorage, defrostPlan, FRIDGE_MAX_HOURS } from './storage'
import type { Day, Meal, Recipe, Slot } from './types'

const recipe = (title: string, freezable = true): Recipe => ({
  id: title,
  title,
  origin: 'generee',
  mealSlot: 'midi',
  minAgeMonths: 6,
  maxAgeMonths: 36,
  ingredients: [],
  portions: 4,
  textures: {},
  freezable,
  steps: [],
})

const meal = (day: Day, slot: Slot, title: string, fruitFreezable = false): Meal => ({
  day,
  slot,
  main: recipe(title),
  fruit: recipe(`Fruit ${title}`, fruitFreezable),
  storage: assignStorage(day, slot),
})

describe('assignStorage', () => {
  it('keeps the fridge limit at 48 hours (provisional)', () => {
    expect(FRIDGE_MAX_HOURS).toBe(48)
  })

  it('Monday midi, Monday soir and Tuesday midi go to the fridge', () => {
    // Session Sunday 14:00 -> Monday 12:00 = 22 h, Monday 19:00 = 29 h, Tuesday 12:00 = 46 h.
    expect(assignStorage('lundi', 'midi')).toBe('frigo')
    expect(assignStorage('lundi', 'soir')).toBe('frigo')
    expect(assignStorage('mardi', 'midi')).toBe('frigo')
  })

  it('Tuesday soir onward go to the freezer', () => {
    // Tuesday 19:00 = 53 h, past the 48 h limit.
    expect(assignStorage('mardi', 'soir')).toBe('congelateur')
    for (const day of ['mercredi', 'jeudi', 'vendredi', 'samedi'] as Day[]) {
      expect(assignStorage(day, 'midi')).toBe('congelateur')
      expect(assignStorage(day, 'soir')).toBe('congelateur')
    }
  })
})

describe('defrostPlan', () => {
  it('defrost plan lists freezer meals the day before', () => {
    const meals = [
      meal('lundi', 'midi', 'Purée A'),
      meal('mardi', 'midi', 'Purée B'),
      meal('mardi', 'soir', 'Purée C'),
      meal('mercredi', 'midi', 'Purée D'),
      meal('mercredi', 'soir', 'Purée E'),
      meal('samedi', 'midi', 'Purée F'),
    ]
    expect(defrostPlan(meals)).toEqual([
      { day: 'lundi', items: ['Mardi soir : Purée C'] },
      { day: 'mardi', items: ['Mercredi midi : Purée D', 'Mercredi soir : Purée E'] },
      { day: 'vendredi', items: ['Samedi midi : Purée F'] },
    ])
  })

  it('never lists fridge meals and is empty when nothing is frozen', () => {
    expect(defrostPlan([meal('lundi', 'midi', 'A'), meal('mardi', 'midi', 'B')])).toEqual([])
  })

  it('mentions the fruit only when the fruit recipe is freezable', () => {
    const plan = defrostPlan([
      meal('jeudi', 'midi', 'Plat', true),
      meal('jeudi', 'soir', 'Autre', false),
    ])
    expect(plan).toEqual([
      { day: 'mercredi', items: ['Jeudi midi : Plat + Fruit Plat', 'Jeudi soir : Autre'] },
    ])
  })

  it('orders groups by day regardless of input order', () => {
    const plan = defrostPlan([meal('samedi', 'soir', 'Z'), meal('mercredi', 'midi', 'Y')])
    expect(plan.map((g) => g.day)).toEqual(['mardi', 'vendredi'])
  })
})
