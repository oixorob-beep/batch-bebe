// Contrôle de la sortie de `npm run build` (à lancer après : `npm run check:build`).
// Vérifie que l'application est installable et lisible hors connexion : manifeste, service worker et
// liste de précache (index.html, au moins un .js et un .css de assets/). Code de sortie 1 au moindre écart.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const dist = path.resolve(import.meta.dirname, '../dist')
const erreurs = []
const lire = (nom) => readFileSync(path.join(dist, nom), 'utf8')

if (!existsSync(dist)) {
  console.error('Contrôle du build : le dossier dist/ est absent. Lancez d\'abord « npm run build ».')
  process.exit(1)
}

if (!existsSync(path.join(dist, 'manifest.webmanifest'))) {
  erreurs.push('dist/manifest.webmanifest est absent : l\'application ne sera pas installable.')
} else {
  const manifeste = JSON.parse(lire('manifest.webmanifest'))
  if (manifeste.name !== 'Batch bébé') erreurs.push(`Le manifeste porte le nom « ${manifeste.name} » au lieu de « Batch bébé ».`)
  for (const icone of manifeste.icons ?? []) {
    if (!existsSync(path.join(dist, icone.src))) erreurs.push(`L'icône ${icone.src} du manifeste est absente de dist/.`)
  }
}

if (!existsSync(path.join(dist, 'sw.js'))) {
  erreurs.push('dist/sw.js est absent : l\'application ne sera pas lisible hors connexion.')
} else {
  const sw = lire('sw.js')
  // Workbox écrit la liste de précache sous la forme [{url:"assets/index-xxx.js",revision:null}, ...].
  const urls = [...sw.matchAll(/url:\s*["']([^"']+)["']/g)].map((m) => m[1])
  if (!urls.includes('index.html')) erreurs.push('Le précache du service worker ne contient pas index.html.')
  if (!urls.some((u) => /^assets\/.+\.js$/.test(u))) erreurs.push('Le précache du service worker ne contient aucun fichier assets/*.js.')
  if (!urls.some((u) => /^assets\/.+\.css$/.test(u))) erreurs.push('Le précache du service worker ne contient aucun fichier assets/*.css.')
  for (const url of urls) {
    if (!existsSync(path.join(dist, url))) erreurs.push(`Le précache cite ${url}, absent de dist/.`)
  }
  if (!/NetworkOnly/.test(sw)) erreurs.push('Le service worker ne contient pas la règle « réseau seulement » pour les autres domaines.')
  if (!urls.length) erreurs.push('La liste de précache du service worker est vide ou illisible.')
  else console.log(`Précache : ${urls.length} fichiers (dont index.html, assets/*.js, assets/*.css).`)
}

if (existsSync(path.join(dist, 'index.html'))) {
  const html = lire('index.html')
  if (/(?:href|src)="\/(?!\/)/.test(html)) erreurs.push('dist/index.html contient des adresses absolues (/...) : l\'application ne fonctionnerait pas depuis un sous-dossier.')
}

if (erreurs.length) {
  console.error('Contrôle du build : ÉCHEC')
  for (const e of erreurs) console.error(` - ${e}`)
  process.exit(1)
}
console.log('Contrôle du build : OK (manifeste, service worker et précache présents).')
