// Contrôle de la sortie de `npm run build` (à lancer après : `npm run check:build`).
// Vérifie que l'application est installable et lisible hors connexion : manifeste, service worker et
// liste de précache (index.html, au moins un .js et un .css de assets/), absence de prise de contrôle
// automatique par un nouveau service worker. Code de sortie 1 au moindre écart.
import { existsSync, readFileSync, statSync } from 'node:fs'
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
  let manifeste = null
  try {
    manifeste = JSON.parse(lire('manifest.webmanifest'))
  } catch (e) {
    erreurs.push(`dist/manifest.webmanifest n'est pas un JSON valide (${e instanceof Error ? e.message : e}) : l'application ne sera pas installable.`)
  }
  if (manifeste !== null && (typeof manifeste !== 'object' || Array.isArray(manifeste))) {
    erreurs.push('dist/manifest.webmanifest ne contient pas un objet JSON : l\'application ne sera pas installable.')
    manifeste = null
  }
  if (manifeste !== null) {
    if (manifeste.name !== 'Batch bébé') erreurs.push(`Le manifeste porte le nom « ${manifeste.name} » au lieu de « Batch bébé ».`)
    for (const icone of Array.isArray(manifeste.icons) ? manifeste.icons : []) {
      if (!existsSync(path.join(dist, icone.src))) erreurs.push(`L'icône ${icone.src} du manifeste est absente de dist/.`)
    }
  }
}

if (!existsSync(path.join(dist, 'sw.js'))) {
  erreurs.push('dist/sw.js est absent : l\'application ne sera pas lisible hors connexion.')
} else {
  const sw = lire('sw.js')
  // Workbox écrit la liste de précache sous la forme [{url:"assets/index-xxx.js",revision:null}, ...].
  const urls = [...sw.matchAll(/url:\s*["']([^"']+)["']/g)].map((m) => m[1])
  if (urls.length === 0) {
    erreurs.push('Aucune entrée de précache n\'a pu être lue dans dist/sw.js : le service worker est peut-être vide, ou le format de Workbox a changé (ce contrôle cherche des motifs url:"…"). Vérifiez dist/sw.js, puis adaptez scripts/check-build.mjs si besoin.')
  } else {
    if (!urls.includes('index.html')) erreurs.push('Le précache du service worker ne contient pas index.html.')
    if (!urls.some((u) => /^assets\/.+\.js$/.test(u))) erreurs.push('Le précache du service worker ne contient aucun fichier assets/*.js.')
    if (!urls.some((u) => /^assets\/.+\.css$/.test(u))) erreurs.push('Le précache du service worker ne contient aucun fichier assets/*.css.')
    for (const url of urls) {
      if (!existsSync(path.join(dist, url))) erreurs.push(`Le précache cite ${url}, absent de dist/.`)
    }
    if (urls.some((u) => /nunito-(?:cyrillic|cyrillic-ext|greek|greek-ext|vietnamese)-/.test(u))) {
      erreurs.push('Le précache contient des polices Nunito inutiles (cyrillique, grec ou vietnamien) : vérifiez globIgnores dans pwa.config.ts.')
    }
    const taille = [...new Set(urls)].reduce((somme, u) => somme + (existsSync(path.join(dist, u)) ? statSync(path.join(dist, u)).size : 0), 0)
    console.log(`Précache : ${urls.length} entrées, ${(taille / 1024).toFixed(0)} Ko (dont index.html, assets/*.js, assets/*.css).`)
  }
  if (!/NetworkOnly/.test(sw)) erreurs.push('Le service worker ne contient pas la règle « réseau seulement » pour les autres domaines.')
  // Repli des navigations sur index.html (lecture hors connexion depuis n'importe quelle adresse de l'application).
  if (!/NavigationRoute\(/.test(sw) || !/createHandlerBoundToURL\(["']index\.html["']\)/.test(sw)) {
    erreurs.push('Le service worker ne contient pas la route de repli des navigations sur index.html.')
  }
  // Un nouveau service worker ne doit jamais prendre la main au milieu d'une session de cuisine : il attend la
  // prochaine ouverture complète. Aucun clientsClaim(), et skipWaiting() seulement sur message explicite
  // (le gestionnaire « SKIP_WAITING » que Workbox ajoute en mode « prompt » ; rien dans l'application ne l'envoie).
  if (/clientsClaim\s*\(/.test(sw)) erreurs.push('Le service worker appelle clientsClaim() : il prendrait le contrôle des pages ouvertes (désactivez clientsClaim dans pwa.config.ts).')
  for (const m of sw.matchAll(/skipWaiting\s*\(/g)) {
    if (!sw.slice(Math.max(0, m.index - 80), m.index).includes('SKIP_WAITING')) {
      erreurs.push('Le service worker appelle skipWaiting() sans message explicite : une mise à jour pourrait s\'appliquer en pleine session (désactivez skipWaiting dans pwa.config.ts).')
      break
    }
  }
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
