import { describe, expect, it } from 'vitest'
import { openDb } from './db'
import { makeRecipe, makeWeek, uniqueDbName } from './fixtures'

describe('db', () => {
  it('settings default values', async () => {
    const db = await openDb(uniqueDbName())
    expect(await db.settings.get()).toEqual({
      band: '9-12',
      apiKey: null,
      relayUrl: null,
      model: 'claude-sonnet-5-5',
    })
  })

  it('settings set merges a patch', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ apiKey: 'k', band: '6-8' })
    await db.settings.set({ model: 'autre' })
    expect(await db.settings.get()).toEqual({ band: '6-8', apiKey: 'k', relayUrl: null, model: 'autre' })
  })

  it('recipes put, all and remove', async () => {
    const db = await openDb(uniqueDbName())
    await db.recipes.put(makeRecipe('a'))
    await db.recipes.put(makeRecipe('b'))
    await db.recipes.put(makeRecipe('a', 'midi', { title: 'Modifiée' }))
    const all = await db.recipes.all()
    expect(all.map((r) => r.id).sort()).toEqual(['a', 'b'])
    expect(all.find((r) => r.id === 'a')?.title).toBe('Modifiée')
    await db.recipes.remove('a')
    expect((await db.recipes.all()).map((r) => r.id)).toEqual(['b'])
  })

  it('week round-trip', async () => {
    const db = await openDb(uniqueDbName())
    const week = makeWeek('2026-12-14', 'w', ['carotte', 'poire'])
    await db.weeks.put(week)
    expect(await db.weeks.get('2026-12-14')).toEqual(week)
    expect(await db.weeks.get('2026-12-21')).toBeUndefined()
  })

  it('recentRecipeIds returns ids from the 4 previous weeks only', async () => {
    const db = await openDb(uniqueDbName())
    const mondays = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']
    for (const [i, monday] of mondays.entries()) await db.weeks.put(makeWeek(monday, `w${i + 1}`))
    const monday6 = '2027-01-04'
    const ids = await db.weeks.recentRecipeIds(monday6, 4)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.some((id) => id.startsWith('w1-'))).toBe(false)
    for (const tag of ['w2', 'w3', 'w4', 'w5']) expect(ids.some((id) => id.startsWith(`${tag}-`))).toBe(true)
    // 4 semaines x 12 repas x (plat + fruit), sans doublon
    expect(ids).toHaveLength(4 * 12 * 2)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('recentRecipeIds excludes the week at beforeISO itself and later weeks', async () => {
    const db = await openDb(uniqueDbName())
    await db.weeks.put(makeWeek('2026-12-07', 'prev'))
    await db.weeks.put(makeWeek('2026-12-14', 'same'))
    await db.weeks.put(makeWeek('2026-12-21', 'next'))
    const ids = await db.weeks.recentRecipeIds('2026-12-14', 4)
    expect(ids.every((id) => id.startsWith('prev-'))).toBe(true)
    expect(ids.length).toBeGreaterThan(0)
  })

  it('recentRecipeIds de-duplicates recipes reused across weeks', async () => {
    const db = await openDb(uniqueDbName())
    const a = makeWeek('2026-12-07', 'x')
    const b = makeWeek('2026-12-14', 'x')
    await db.weeks.put(a)
    await db.weeks.put(b)
    const ids = await db.weeks.recentRecipeIds('2026-12-21', 4)
    expect(ids).toHaveLength(12 * 2)
  })

  it('recentRecipeIds handles month and year boundaries without timezone shifts', async () => {
    const db = await openDb(uniqueDbName())
    await db.weeks.put(makeWeek('2026-12-28', 'edge'))
    expect(await db.weeks.recentRecipeIds('2027-01-04', 1)).not.toHaveLength(0)
    expect(await db.weeks.recentRecipeIds('2027-01-04', 0)).toHaveLength(0)
  })

  it('images put and get round-trip a Blob', async () => {
    const db = await openDb(uniqueDbName())
    await db.images.put('img1', new Blob(['bonjour'], { type: 'image/png' }))
    const blob = await db.images.get('img1')
    expect(blob).toBeInstanceOf(Blob)
    expect(blob?.type).toBe('image/png')
    expect(blob?.size).toBe(7)
    expect(await db.images.get('absent')).toBeUndefined()
  })

  it('replaceAll aborts the whole transaction when a write fails', async () => {
    const db = await openDb(uniqueDbName())
    await db.recipes.put(makeRecipe('keep'))
    await db.weeks.put(makeWeek('2026-12-14', 'keep'))
    await db.settings.set({ apiKey: 'secret', band: '6-8' })
    const bad = { ...makeWeek('2026-12-21', 'bad'), mondayISO: undefined } as never
    await expect(
      db.replaceAll({
        recipes: [makeRecipe('new')],
        weeks: [bad],
        images: {},
        settings: { band: '24-36', relayUrl: null, model: 'm' },
      }),
    ).rejects.toBeDefined()
    expect((await db.recipes.all()).map((r) => r.id)).toEqual(['keep'])
    expect(await db.weeks.get('2026-12-14')).toBeDefined()
    expect(await db.settings.get()).toMatchObject({ band: '6-8', apiKey: 'secret' })
  })
})
