// Génère les icônes de l'application (PNG) et le favicon SVG, sans aucune dépendance :
//   npm run icons
// Dessin : fond vert sauge en carré arrondi, bol crème (demi-disque sur un petit pied)
// et une pastille abricot (la vapeur). Les fichiers produits sont versionnés dans public/.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'

const SAUGE = [0x3f, 0x7a, 0x55]
const CREME = [0xfb, 0xf6, 0xee]
const ABRICOT = [0xf4, 0xb2, 0x6b]

// Géométrie en coordonnées relatives (0..1). Tout le motif tient dans un disque de rayon ~0.35 autour du
// centre (le point le plus éloigné est le coin du pied du bol, à ~0.34). La « zone de sécurité » des icônes
// maskable est le disque de rayon 0.4 (diamètre = 80 % de l'icône) : le motif y tient avec une petite marge.
const BOL = { cx: 0.5, cy: 0.5, r: 0.27 }
const PIED = { x0: 0.38, x1: 0.62, y0: 0.75, y1: 0.82, r: 0.025 }
const PASTILLE = { cx: 0.5, cy: 0.27, r: 0.065 }
const COIN = 0.22 // rayon des coins du carré arrondi

const inRoundedRect = (u, v, x0, y0, x1, y1, r) => {
  if (u < x0 || u > x1 || v < y0 || v > y1) return false
  const dx = Math.max(x0 + r - u, 0, u - (x1 - r))
  const dy = Math.max(y0 + r - v, 0, v - (y1 - r))
  return dx * dx + dy * dy <= r * r
}

/** Couleur RGBA (0..255) du point (u, v) ; `plein` = fond jusqu'aux bords (maskable, iOS). */
function colorAt(u, v, plein) {
  if (!plein && !inRoundedRect(u, v, 0, 0, 1, 1, COIN)) return [0, 0, 0, 0]
  const dBol = (u - BOL.cx) ** 2 + (v - BOL.cy) ** 2
  if (v >= BOL.cy && dBol <= BOL.r ** 2) return [...CREME, 255]
  if (inRoundedRect(u, v, PIED.x0, PIED.y0, PIED.x1, PIED.y1, PIED.r)) return [...CREME, 255]
  if ((u - PASTILLE.cx) ** 2 + (v - PASTILLE.cy) ** 2 <= PASTILLE.r ** 2) return [...ABRICOT, 255]
  return [...SAUGE, 255]
}

/** Rasterisation avec suréchantillonnage 4x4 (bords lissés, moyenne en alpha prémultiplié). */
function render(size, plein) {
  const SS = 4
  const px = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, plein)
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]
        }
      }
      const o = (y * size + x) * 4
      if (a > 0) {
        px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a)
        px[o + 3] = Math.round(a / (SS * SS))
      }
    }
  }
  return px
}

// --- Encodeur PNG minimal (RGBA 8 bits, sans entrelacement) ---------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // profondeur
  ihdr[9] = 6 // RGBA
  const stride = size * 4
  const raw = Buffer.alloc(size * (stride + 1))
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride) // filtre 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// --- Fichiers ---------------------------------------------------------------------------------
const publicDir = path.resolve(import.meta.dirname, '../public')
const iconsDir = path.join(publicDir, 'icons')
mkdirSync(iconsDir, { recursive: true })

const targets = [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true], // fond plein : c'est le système qui découpe la forme
  ['apple-touch-icon.png', 180, true], // iOS arrondit lui-même et noircit la transparence
]
for (const [name, size, plein] of targets) {
  writeFileSync(path.join(iconsDir, name), encodePng(size, render(size, plein)))
  console.log(`public/icons/${name} (${size}x${size})`)
}

const hex = (c) => `#${c.map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`
const f = (n) => +(n * 100).toFixed(2)
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="${f(COIN)}" fill="${hex(SAUGE)}"/>
  <path d="M${f(BOL.cx - BOL.r)} ${f(BOL.cy)}A${f(BOL.r)} ${f(BOL.r)} 0 0 0 ${f(BOL.cx + BOL.r)} ${f(BOL.cy)}Z" fill="${hex(CREME)}"/>
  <rect x="${f(PIED.x0)}" y="${f(PIED.y0)}" width="${f(PIED.x1 - PIED.x0)}" height="${f(PIED.y1 - PIED.y0)}" rx="${f(PIED.r)}" fill="${hex(CREME)}"/>
  <circle cx="${f(PASTILLE.cx)}" cy="${f(PASTILLE.cy)}" r="${f(PASTILLE.r)}" fill="${hex(ABRICOT)}"/>
</svg>
`
writeFileSync(path.join(publicDir, 'favicon.svg'), svg)
console.log('public/favicon.svg')
