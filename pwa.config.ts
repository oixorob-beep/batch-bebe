import type { VitePWAOptions } from 'vite-plugin-pwa'

/**
 * Options de la PWA (importées par vite.config.ts, relues par src/pwa.test.ts).
 *
 * Stratégie `generateSW` : le service worker précache la sortie du build, ce qui suffit à lire hors
 * connexion une semaine déjà générée. Aucune réponse n'est mise en cache à l'exécution : les appels à
 * l'API Claude et au relais d'import (autres domaines que l'application) vont toujours au réseau.
 */
export const pwaOptions: Partial<VitePWAOptions> = {
  registerType: 'autoUpdate',
  manifest: {
    name: 'Batch bébé',
    short_name: 'Batch bébé',
    description: 'Les repas de bébé de la semaine, la liste de courses et la session de batchcooking du dimanche.',
    lang: 'fr',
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
    navigateFallback: 'index.html',
    cleanupOutdatedCaches: true,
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
