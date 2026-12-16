import { describe, expect, it } from 'vitest'
import { BackupError, exportData, importData } from './backup'
import { openDb } from './db'
import { makeRecipe, makeWeek, uniqueDbName } from './fixtures'

const SECRET = 'sk-ant-SECRET-123'

async function seededDb() {
  const db = await openDb(uniqueDbName())
  await db.recipes.put(makeRecipe('r1', 'midi', { image: { kind: 'photo', imageId: 'img1' } }))
  await db.recipes.put(makeRecipe('r2', 'fruit', { image: { kind: 'icons' }, sourceUrl: 'https://exemple.fr/r2' }))
  await db.weeks.put(makeWeek('2026-12-14', 'w', ['carotte']))
  await db.images.put('img1', new Blob(['PNGDATA'], { type: 'image/png' }))
  await db.settings.set({ apiKey: SECRET, band: '12-24', relayUrl: 'https://relais.exemple.workers.dev', model: 'm1' })
  return db
}

async function snapshot(db: Awaited<ReturnType<typeof openDb>>) {
  return {
    recipes: (await db.recipes.all()).map((r) => r.id).sort(),
    week: await db.weeks.get('2026-12-14'),
    image: (await db.images.get('img1'))?.size,
    settings: await db.settings.get(),
  }
}

describe('backup', () => {
  it('export does not contain the api key', async () => {
    const db = await seededDb()
    const json = await exportData(db)
    expect(json).not.toContain(SECRET)
    expect(json).not.toContain('apiKey')
    const parsed = JSON.parse(json)
    expect(parsed.version).toBe(1)
    expect(typeof parsed.exportedAt).toBe('string')
    expect(parsed.settings).toEqual({ band: '12-24', relayUrl: 'https://relais.exemple.workers.dev', model: 'm1' })
    expect(parsed.images.img1).toMatch(/^data:image\/png;base64,/)
  })

  it('export then import into a fresh db restores recipes, weeks and images', async () => {
    const source = await seededDb()
    const json = await exportData(source)
    const target = await openDb(uniqueDbName())
    await importData(target, json)
    expect((await target.recipes.all()).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      (await source.recipes.all()).sort((a, b) => a.id.localeCompare(b.id)),
    )
    expect(await target.weeks.get('2026-12-14')).toEqual(await source.weeks.get('2026-12-14'))
    const img = await target.images.get('img1')
    expect(img?.type).toBe('image/png')
    expect(img?.size).toBe('PNGDATA'.length)
    expect(await target.settings.get()).toEqual({
      band: '12-24',
      apiKey: null,
      relayUrl: 'https://relais.exemple.workers.dev',
      model: 'm1',
    })
  })

  it('import replaces existing data and preserves the local api key', async () => {
    const source = await seededDb()
    const json = await exportData(source)
    const target = await openDb(uniqueDbName())
    await target.recipes.put(makeRecipe('old'))
    await target.weeks.put(makeWeek('2026-11-30', 'old'))
    await target.images.put('oldimg', new Blob(['x']))
    await target.settings.set({ apiKey: 'local-key' })
    await importData(target, json)
    expect((await target.recipes.all()).map((r) => r.id).sort()).toEqual(['r1', 'r2'])
    expect(await target.weeks.get('2026-11-30')).toBeUndefined()
    expect(await target.images.get('oldimg')).toBeUndefined()
    expect((await target.settings.get()).apiKey).toBe('local-key')
  })

  it('import rejects invalid JSON with BackupError and leaves existing data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const json = await exportData(db)
    await expect(importData(db, '{"version": 1, "recipes": [')).rejects.toBeInstanceOf(BackupError)
    await expect(importData(db, json.slice(0, json.length - 20))).rejects.toBeInstanceOf(BackupError)
    expect(await snapshot(db)).toEqual(before)
  })

  it('import rejects a file with a missing field and leaves existing data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const parsed = JSON.parse(await exportData(db))
    delete parsed.weeks
    await expect(importData(db, JSON.stringify(parsed))).rejects.toBeInstanceOf(BackupError)
    const noSettings = JSON.parse(await exportData(db))
    delete noSettings.settings.model
    await expect(importData(db, JSON.stringify(noSettings))).rejects.toThrow(/Fichier de sauvegarde invalide/)
    expect(await snapshot(db)).toEqual(before)
  })

  it('import is all-or-nothing when one record is invalid', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const base = JSON.parse(await exportData(db))

    const badEnum = structuredClone(base)
    badEnum.recipes[1].mealSlot = 'brunch'
    await expect(importData(db, JSON.stringify(badEnum))).rejects.toBeInstanceOf(BackupError)

    const badWeek = structuredClone(base)
    badWeek.weeks[0].meals[3].main.portions = 'beaucoup'
    await expect(importData(db, JSON.stringify(badWeek))).rejects.toBeInstanceOf(BackupError)

    const badDate = structuredClone(base)
    badDate.weeks[0].mondayISO = 'lundi'
    await expect(importData(db, JSON.stringify(badDate))).rejects.toBeInstanceOf(BackupError)

    const badImage = structuredClone(base)
    badImage.images.img1 = 'pas-une-data-url'
    await expect(importData(db, JSON.stringify(badImage))).rejects.toBeInstanceOf(BackupError)

    const badVersion = structuredClone(base)
    badVersion.version = 2
    await expect(importData(db, JSON.stringify(badVersion))).rejects.toBeInstanceOf(BackupError)

    expect(await snapshot(db)).toEqual(before)
  })

  it('import never takes an api key from the file', async () => {
    const db = await openDb(uniqueDbName())
    const parsed = JSON.parse(await exportData(await seededDb()))
    parsed.settings.apiKey = 'injected'
    await importData(db, JSON.stringify(parsed))
    expect((await db.settings.get()).apiKey).toBeNull()
  })
})
