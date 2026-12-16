// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { pwaOptions } from '../pwa.config'

const root = path.resolve(import.meta.dirname, '..')
const manifest = pwaOptions.manifest as {
  name: string
  short_name: string
  description: string
  lang: string
  id: string
  theme_color: string
  background_color: string
  display: string
  orientation: string
  start_url: string
  scope: string
  icons: { src: string; sizes: string; type: string; purpose?: string }[]
}

// Table CRC32 (même polynôme que PNG) pour relire les fichiers sans dépendance.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Lit un PNG : signature, chaque CRC, IHDR, et décompresse les IDAT (taille attendue des pixels). */
function readPng(file: string) {
  const buf = readFileSync(file)
  expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
  let pos = 8
  let width = 0
  let height = 0
  let colorType = -1
  const idat: Buffer[] = []
  let sawIend = false
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.subarray(pos + 4, pos + 8).toString('latin1')
    const data = buf.subarray(pos + 8, pos + 8 + len)
    expect(crc32(buf.subarray(pos + 4, pos + 8 + len))).toBe(buf.readUInt32BE(pos + 8 + len))
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9]!
    }
    if (type === 'IDAT') idat.push(data)
    if (type === 'IEND') sawIend = true
    pos += 12 + len
  }
  expect(sawIend).toBe(true)
  const raw = inflateSync(Buffer.concat(idat))
  return { width, height, colorType, rawLength: raw.length }
}

describe('manifeste de la PWA', () => {
  it('porte le nom, la langue et les couleurs de la palette', () => {
    expect(manifest.name).toBe('Batch bébé')
    expect(manifest.short_name).toBe('Batch bébé')
    expect(manifest.description.length).toBeGreaterThan(10)
    expect(manifest.lang).toBe('fr')
    expect(manifest.theme_color).toBe('#3F7A55')
    expect(manifest.background_color).toBe('#FBF6EE')
  })

  it('est installable en mode standalone, portrait, depuis n\'importe quel chemin', () => {
    expect(manifest.display).toBe('standalone')
    expect(manifest.orientation).toBe('portrait')
    expect(manifest.start_url).toBe('./')
    expect(manifest.scope).toBe('./')
    expect(manifest.id).toBe('./')
  })

  it('déclare des icônes 192 et 512 plus une icône maskable 512', () => {
    const plain = manifest.icons.filter((i) => !i.purpose || i.purpose === 'any')
    expect(plain.map((i) => i.sizes).sort()).toEqual(['192x192', '512x512'])
    const maskable = manifest.icons.filter((i) => i.purpose === 'maskable')
    expect(maskable.map((i) => i.sizes)).toEqual(['512x512'])
    expect(manifest.icons.every((i) => i.type === 'image/png')).toBe(true)
  })

  it('référence uniquement des fichiers PNG valides, à la taille déclarée', () => {
    for (const icon of manifest.icons) {
      const file = path.join(root, 'public', icon.src)
      expect(existsSync(file), icon.src).toBe(true)
      const png = readPng(file)
      const [w, h] = icon.sizes.split('x').map(Number)
      expect([png.width, png.height], icon.src).toEqual([w, h])
      // RGBA 8 bits : une ligne = 1 octet de filtre + 4 octets par pixel.
      expect(png.colorType).toBe(6)
      expect(png.rawLength).toBe(png.height * (1 + png.width * 4))
    }
  })

  it('fournit aussi l\'icône iOS 180x180 et le favicon SVG', () => {
    const apple = readPng(path.join(root, 'public/icons/apple-touch-icon.png'))
    expect([apple.width, apple.height]).toEqual([180, 180])
    expect(readFileSync(path.join(root, 'public/favicon.svg'), 'utf8')).toContain('<svg')
  })
})

describe('options Workbox', () => {
  const workbox = pwaOptions.workbox!

  it('précache la sortie du build et replie les navigations sur index.html', () => {
    expect(workbox.globPatterns).toEqual(
      expect.arrayContaining(['**/*.{js,css,html,png,svg,woff2,webmanifest}']),
    )
    expect(workbox.navigateFallback).toBe('index.html')
    expect(workbox.cleanupOutdatedCaches).toBe(true)
  })

  it('envoie toujours au réseau les requêtes vers un autre domaine (API Claude, relais)', () => {
    const route = workbox.runtimeCaching!.find((r) => r.handler === 'NetworkOnly')!
    const match = route.urlPattern as (ctx: { url: URL }) => boolean
    vi.stubGlobal('self', { location: { origin: 'https://app.example' } })
    try {
      expect(match({ url: new URL('https://api.anthropic.com/v1/messages') })).toBe(true)
      expect(match({ url: new URL('https://batch-bebe-relay.moi.workers.dev/?url=x') })).toBe(true)
      expect(match({ url: new URL('https://app.example/assets/index.js') })).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
    // Aucune route de mise en cache à l'exécution : seul le précache stocke des réponses.
    expect(workbox.runtimeCaching!.every((r) => r.handler === 'NetworkOnly')).toBe(true)
  })

  it('ne remplace jamais le service worker en pleine session : la nouvelle version attend la réouverture', () => {
    expect(pwaOptions.registerType).toBe('prompt')
    expect(workbox.skipWaiting).toBe(false)
    expect(workbox.clientsClaim).toBe(false)
  })

  it('ne précache que les polices latin et latin-ext de Nunito', () => {
    const ignores = workbox.globIgnores ?? []
    expect(ignores).toHaveLength(1)
    expect(ignores[0]).toContain('nunito-')
    for (const subset of ['cyrillic', 'cyrillic-ext', 'greek', 'vietnamese']) {
      expect(ignores[0]).toContain(subset)
    }
    expect(ignores[0]).not.toMatch(/latin/)
  })
})

describe('index.html', () => {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8')

  it('annonce l\'application installable (titre, couleur, icônes, mode plein écran)', () => {
    expect(html).toContain('<html lang="fr">')
    expect(html).toContain('<title>Batch bébé</title>')
    expect(html).toContain('viewport-fit=cover')
    expect(html).toContain('<meta name="theme-color" content="#3F7A55"')
    expect(html).toContain('rel="apple-touch-icon"')
    expect(html).toContain('rel="icon"')
    expect(html).toContain('name="mobile-web-app-capable"')
    expect(html).toContain('name="apple-mobile-web-app-title" content="Batch bébé"')
  })

  it('ne pose pas de politique de sécurité de contenu (décision reportée)', () => {
    expect(html).not.toContain('Content-Security-Policy')
  })
})
