import { describe, expect, it } from 'vitest'
import { openDb } from './db'
import { vi } from 'vitest'
import { makeRecipe, makeWeek, snapshot, uniqueDbName } from './fixtures'

describe('db', () => {
  it('settings default values', async () => {
    const db = await openDb(uniqueDbName())
    expect(await db.settings.get()).toEqual({
      band: '9-12',
      apiKey: null,
      relayUrl: null,
      relayToken: null,
      model: 'claude-sonnet-5-5',
      excludedAllergens: [],
    })
  })

  it('settings set merges a patch', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ apiKey: 'k', band: '6-8' })
    await db.settings.set({ model: 'autre' })
    expect(await db.settings.get()).toEqual({ band: '6-8', apiKey: 'k', relayUrl: null, relayToken: null, model: 'autre', excludedAllergens: [] })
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

  it('recentTitles returns the titles of the recent weeks, de-duplicated, with the same window as recentRecipeIds', async () => {
    const db = await openDb(uniqueDbName())
    const mondays = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']
    for (const [i, monday] of mondays.entries()) await db.weeks.put(makeWeek(monday, `w${i + 1}`))
    const titles = await db.weeks.recentTitles('2027-01-04', 4)
    expect(titles).toHaveLength(4 * 12 * 2)
    expect(new Set(titles).size).toBe(titles.length)
    expect(titles.some((t) => t.startsWith('Recette w1-'))).toBe(false)
    for (const tag of ['w2', 'w3', 'w4', 'w5']) expect(titles.some((t) => t.startsWith(`Recette ${tag}-`))).toBe(true)
  })

  it('recentTitles excludes the week at beforeISO itself and later weeks, and de-duplicates across weeks', async () => {
    const db = await openDb(uniqueDbName())
    await db.weeks.put(makeWeek('2026-12-07', 'x'))
    await db.weeks.put(makeWeek('2026-12-14', 'x'))
    await db.weeks.put(makeWeek('2026-12-21', 'later'))
    const titles = await db.weeks.recentTitles('2026-12-21', 4)
    expect(titles).toHaveLength(12 * 2)
    expect(titles.every((t) => t.startsWith('Recette x-'))).toBe(true)
    expect(await db.weeks.recentTitles('2026-12-21', 0)).toEqual([])
    expect(await db.weeks.recentTitles('2027-01-04', 1)).toEqual([])
  })

  it('settings excludedAllergens persist', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ excludedAllergens: ['gluten', 'lait'] })
    expect((await db.settings.get()).excludedAllergens).toEqual(['gluten', 'lait'])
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

  it('settings set ignores undefined values', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ model: undefined, band: '6-8' })
    expect(await db.settings.get()).toEqual({ band: '6-8', apiKey: null, relayUrl: null, relayToken: null, model: 'claude-sonnet-5-5', excludedAllergens: [] })
    await db.settings.set({ model: 'm', apiKey: 'k' })
    await db.settings.set({ model: undefined, apiKey: undefined })
    expect(await db.settings.get()).toMatchObject({ model: 'm', apiKey: 'k' })
  })

  async function seeded() {
    const db = await openDb(uniqueDbName())
    await db.recipes.put(makeRecipe('keep'))
    await db.weeks.put(makeWeek('2026-12-14', 'keep', ['x']))
    await db.images.put('keepimg', new Blob(['AAA'], { type: 'image/png' }))
    await db.settings.set({ apiKey: 'secret', band: '6-8' })
    return db
  }

  const replacement = (weeks: ReturnType<typeof makeWeek>[]) => ({
    recipes: [makeRecipe('new')],
    weeks,
    images: { newimg: new Blob(['BBBB'], { type: 'image/png' }) },
    settings: { band: '24-36' as const, relayUrl: null, model: 'm' },
  })

  it('replaceAll replaces everything and keeps the local api key', async () => {
    const db = await seeded()
    await db.replaceAll(replacement([makeWeek('2026-12-21', 'new')]))
    const after = await snapshot(db)
    expect(after.recipes.map((r) => r.id)).toEqual(['new'])
    expect(after.weeks.map((w) => w.mondayISO)).toEqual(['2026-12-21'])
    expect(Object.keys(after.images)).toEqual(['newimg'])
    expect(after.settings).toEqual({ band: '24-36', apiKey: 'secret', relayUrl: null, relayToken: null, model: 'm', excludedAllergens: [] })
  })

  it('replaceAll applies the given excludedAllergens, and keeps the local ones when absent', async () => {
    const db = await seeded()
    await db.settings.set({ excludedAllergens: ['lait'] })
    await db.replaceAll(replacement([makeWeek('2026-12-21', 'new')]))
    expect((await db.settings.get()).excludedAllergens).toEqual(['lait'])
    await db.replaceAll({ ...replacement([makeWeek('2026-12-21', 'new')]), settings: { band: '6-8', relayUrl: null, model: 'm', excludedAllergens: ['oeuf'] } })
    expect((await db.settings.get()).excludedAllergens).toEqual(['oeuf'])
  })

  it('replaceAll keeps the local relay token', async () => {
    const db = await seeded()
    await db.settings.set({ relayToken: 'tok-local' })
    await db.replaceAll(replacement([makeWeek('2026-12-21', 'new')]))
    expect((await db.settings.get()).relayToken).toBe('tok-local')
  })

  it('replaceAll aborts the whole transaction when a write fails synchronously', async () => {
    const db = await seeded()
    const before = await snapshot(db)
    const bad = { ...makeWeek('2026-12-21', 'bad'), mondayISO: undefined } as never
    await expect(db.replaceAll(replacement([bad]))).rejects.toBeDefined()
    expect(await snapshot(db)).toEqual(before)
  })

  it('replaceAll aborts the whole transaction when the transaction fails asynchronously', async () => {
    const db = await seeded()
    const before = await snapshot(db)
    const original = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = original.apply(this, args)
      // la dernière écriture (images) est acceptée, puis la transaction échoue plus tard
      if (this.name === 'images') queueMicrotask(() => this.transaction.abort())
      return request
    })
    try {
      await expect(db.replaceAll(replacement([makeWeek('2026-12-21', 'new')]))).rejects.toBeDefined()
    } finally {
      spy.mockRestore()
    }
    expect(await snapshot(db)).toEqual(before)
  })

  it('replaceAll writes nothing when an image cannot be read before the transaction', async () => {
    const db = await seeded()
    const before = await snapshot(db)
    const unreadable = new Blob(['x'], { type: 'image/png' })
    unreadable.arrayBuffer = () => Promise.reject(new Error('lecture impossible'))
    await expect(
      db.replaceAll({ ...replacement([makeWeek('2026-12-21', 'new')]), images: { bad: unreadable } }),
    ).rejects.toThrow('lecture impossible')
    expect(await snapshot(db)).toEqual(before)
  })
})
