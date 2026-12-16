import type { VitePWAOptions } from 'vite-plugin-pwa'

/**
 * Options de la PWA (importées par vite.config.ts, relues par src/pwa.test.ts).
 *
 * Stratégie `generateSW` : le service worker précache la sortie du build, ce qui suffit à lire hors
 * connexion une semaine déjà générée. Aucune réponse n'est mise en cache à l'exécution : les appels à
 * l'API Claude et au relais d'import (autres domaines que l'application) vont toujours au réseau.
 *
 * Mises à jour : un nouveau service worker ne doit JAMAIS prendre la main au milieu d'une session de cuisine
 * (rechargement ou ressources qui changent sous les pieds). Il s'installe donc puis ATTEND (`skipWaiting` et
 * `clientsClaim` désactivés, aucune interface de mise à jour) : il s'applique à la prochaine ouverture
 * complète de l'application, quand tous ses onglets ou fenêtres ont été fermés.
 */
export const pwaOptions: Partial<VitePWAOptions> = {
  registerType: 'prompt',
  manifest: {
    name: 'Batch bébé',
    short_name: 'Batch bébé',
    description: 'Les repas de bébé de la semaine, la liste de courses et la session de batchcooking du dimanche.',
    lang: 'fr',
    // Identité stable de l'application installée, indépendante de l'adresse de départ.
    id: './',
    theme_color: '#3F7A55',
    background_color: '#FBF6EE',
    display: 'standalone',
    orientation: 'portrait',
    // Chemins relatifs : l'application fonctionne depuis n'importe quelle adresse statique en HTTPS.
    start_url: './',
    scope: './',
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  },
  workbox: {
    globPatterns: ['**/*.{js,css,html,png,svg,woff2,webmanifest}'],
    // L'application est en français : seuls les sous-ensembles latin et latin-ext de Nunito sont préchargés.
    // Les autres alphabets (cyrillique, grec, vietnamien) ne sont téléchargés par le navigateur que si un texte les demande.
    globIgnores: ['**/nunito-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
    navigateFallback: 'index.html',
    cleanupOutdatedCaches: true,
    // Le nouveau service worker attend la prochaine ouverture complète : jamais de prise de contrôle en pleine session.
    skipWaiting: false,
    clientsClaim: false,
    // Garde-fou explicite : tout ce qui vient d'un autre domaine (API Claude, relais) passe par le réseau,
    // sans cache ni repli. (Sans route correspondante, Workbox n'y toucherait pas non plus.)
    runtimeCaching: [
      {
        urlPattern: ({ url }: { url: URL }) => url.origin !== self.location.origin,
        handler: 'NetworkOnly',
      },
    ],
  },
}
