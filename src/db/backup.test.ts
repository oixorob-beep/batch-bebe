import { describe, expect, it } from 'vitest'
import { BackupError, exportData, importData } from './backup'
import { openDb } from './db'
import { makeRecipe, makeWeek, snapshot, uniqueDbName } from './fixtures'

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

describe('backup', () => {
  it('export does not contain the api key', async () => {
    const db = await seededDb()
    const json = await exportData(db)
    expect(json).not.toContain(SECRET)
    expect(json).not.toContain('apiKey')
    const parsed = JSON.parse(json)
    expect(parsed.version).toBe(1)
    expect(typeof parsed.exportedAt).toBe('string')
    expect(parsed.settings).toEqual({ band: '12-24', relayUrl: 'https://relais.exemple.workers.dev', model: 'm1', excludedAllergens: [] })
    expect(parsed.images.img1).toMatch(/^data:image\/png;base64,/)
  })

  it('export never contains the relay token nor its property name', async () => {
    const db = await seededDb()
    await db.settings.set({ relayToken: 'TOKEN-RELAIS-XYZ' })
    const json = await exportData(db)
    expect(json).not.toContain('TOKEN-RELAIS-XYZ')
    expect(json).not.toContain('relayToken')
    expect(JSON.parse(json).settings).toStrictEqual({
      band: '12-24',
      relayUrl: 'https://relais.exemple.workers.dev',
      model: 'm1',
      excludedAllergens: [],
    })
  })

  it('import keeps the local relay token and ignores any relayToken in the file', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ relayToken: 'local-token' })
    const parsed = JSON.parse(await exportData(await seededDb()))
    parsed.relayToken = 'injected-root'
    parsed.settings.relayToken = 'injected-settings'
    await importData(db, JSON.stringify(parsed))
    expect((await db.settings.get()).relayToken).toBe('local-token')
    expect(JSON.stringify(await db.settings.get())).not.toContain('injected')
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
      relayToken: null,
      model: 'm1',
      excludedAllergens: [],
    })
  })

  it('exports excludedAllergens as a non-secret setting and applies it on import', async () => {
    const source = await seededDb()
    await source.settings.set({ excludedAllergens: ['gluten', 'arachide'] })
    const json = await exportData(source)
    expect(JSON.parse(json).settings.excludedAllergens).toEqual(['gluten', 'arachide'])
    const target = await openDb(uniqueDbName())
    await importData(target, json)
    expect((await target.settings.get()).excludedAllergens).toEqual(['gluten', 'arachide'])
  })

  it('accepts an older file without excludedAllergens and keeps the local exclusion', async () => {
    const source = await seededDb()
    const parsed = JSON.parse(await exportData(source))
    delete parsed.settings.excludedAllergens
    const target = await openDb(uniqueDbName())
    await target.settings.set({ excludedAllergens: ['lait'] })
    await importData(target, JSON.stringify(parsed))
    expect((await target.settings.get()).excludedAllergens).toEqual(['lait'])
  })

  it('validates relayUrl with the same rule as Réglages (https, or http on localhost)', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const base = JSON.parse(await exportData(db))
    for (const bad of ['http://relais.exemple.fr', 'ftp://x.fr', 'javascript:alert(1)', 'pas une adresse', 'https://user:pw@relais.fr', '']) {
      const file = structuredClone(base)
      file.settings.relayUrl = bad
      const error = await importData(db, JSON.stringify(file)).catch((e: unknown) => e)
      expect(error, bad).toBeInstanceOf(BackupError)
      expect((error as Error).message, bad).toMatch(/adresse du relais/)
      expect(await snapshot(db), bad).toEqual(before)
    }
    for (const ok of [null, 'https://relais.exemple.workers.dev', 'http://localhost:8787', 'http://127.0.0.1:8787']) {
      const file = structuredClone(base)
      file.settings.relayUrl = ok
      await importData(db, JSON.stringify(file))
      expect((await db.settings.get()).relayUrl).toBe(ok)
    }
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

  it('import never takes an api key from the file and keeps the local one', async () => {
    const db = await openDb(uniqueDbName())
    await db.settings.set({ apiKey: 'local-key' })
    const parsed = JSON.parse(await exportData(await seededDb()))
    parsed.apiKey = 'injected-root'
    parsed.settings.apiKey = 'injected-settings'
    await importData(db, JSON.stringify(parsed))
    expect((await db.settings.get()).apiKey).toBe('local-key')
    expect(JSON.stringify(await db.settings.get())).not.toContain('injected')
  })

  it('import rejects valid JSON of the wrong shape and leaves data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    for (const json of ['null', '[]', '42', '"texte"', 'true', '{}']) {
      await expect(importData(db, json)).rejects.toBeInstanceOf(BackupError)
    }
    expect(await snapshot(db)).toEqual(before)
  })

  it('import rejects an invalid week band and an invalid textures key, data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const base = JSON.parse(await exportData(db))

    const badBand = structuredClone(base)
    badBand.weeks[0].band = '3-5'
    await expect(importData(db, JSON.stringify(badBand))).rejects.toBeInstanceOf(BackupError)

    const badTextures = structuredClone(base)
    badTextures.recipes[0].textures = { '0-1': 'lisse' }
    await expect(importData(db, JSON.stringify(badTextures))).rejects.toBeInstanceOf(BackupError)

    const badTextureValue = structuredClone(base)
    badTextureValue.recipes[0].textures = { '9-12': 'liquide' }
    await expect(importData(db, JSON.stringify(badTextureValue))).rejects.toBeInstanceOf(BackupError)

    const badSettingsBand = structuredClone(base)
    badSettingsBand.settings.band = 'x'
    await expect(importData(db, JSON.stringify(badSettingsBand))).rejects.toBeInstanceOf(BackupError)

    expect(await snapshot(db)).toEqual(before)
  })

  it('import ignores an unknown root key', async () => {
    const source = await seededDb()
    const parsed = JSON.parse(await exportData(source))
    parsed.futur = { a: 1 }
    const target = await openDb(uniqueDbName())
    await importData(target, JSON.stringify(parsed))
    const expected = await snapshot(source)
    const actual = await snapshot(target)
    expect(actual.recipes).toEqual(expected.recipes)
    expect(actual.weeks).toEqual(expected.weeks)
    expect(actual.images).toEqual(expected.images)
  })

  it('import rejects a non-image data URL and leaves data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const parsed = JSON.parse(await exportData(db))
    parsed.images.img1 = 'data:text/html;base64,PGI+eDwvYj4='
    await expect(importData(db, JSON.stringify(parsed))).rejects.toBeInstanceOf(BackupError)
    expect(await snapshot(db)).toEqual(before)
  })

  it('export then import round-trips an image whose type carries parameters', async () => {
    const source = await openDb(uniqueDbName())
    await source.images.put('svg', new Blob(['<svg/>'], { type: 'image/svg+xml;charset=utf-8' }))
    const json = await exportData(source)
    expect(JSON.parse(json).images.svg).toMatch(/^data:image\/svg\+xml;base64,/)
    const target = await openDb(uniqueDbName())
    await importData(target, json)
    const blob = await target.images.get('svg')
    expect(blob?.type).toBe('image/svg+xml')
    expect(await blob?.text()).toBe('<svg/>')
  })

  it('import wraps a replaceAll failure in a BackupError with its cause and leaves data untouched', async () => {
    const db = await seededDb()
    const before = await snapshot(db)
    const json = await exportData(db)
    const boom = new Error('boom')
    const failing = {
      ...db,
      replaceAll: async () => {
        throw boom
      },
    }
    const error = await importData(failing, json).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BackupError)
    expect((error as BackupError).cause).toBe(boom)
    expect(await snapshot(db)).toEqual(before)
  })
})
