# Relais d'import (Cloudflare Worker)

Ce dossier contient le petit relais dont l'application a besoin pour **importer une recette depuis une page web** (ou récupérer l'image d'une recette). Ce guide vous explique, pas à pas, comment le mettre en ligne gratuitement. Aucune connaissance technique particulière n'est requise : il suffit de copier-coller quelques commandes.

## 1. À quoi sert le relais ?

Un navigateur n'a pas le droit de lire directement la page d'un autre site (c'est une protection appelée CORS). Le relais fait cette lecture à sa place : l'application lui donne l'adresse d'une page, il la récupère et la renvoie.

- Il **ne stocke rien** : ni pages, ni images, ni historique, ni cookies.
- Il ne répond **qu'à votre application** (adresse réglée à l'étape 4).
- Il refuse les adresses internes ou dangereuses (réseau local, `localhost`, etc.), les pages ou images de plus de 2 Mo et les images SVG.
- Il n'est utile que pour l'import. Le reste de l'application fonctionne sans lui.

## 2. Créer un compte Cloudflare gratuit

1. Allez sur <https://dash.cloudflare.com/sign-up>.
2. Créez un compte avec votre adresse e-mail et confirmez-la grâce au message reçu.
3. Le forfait gratuit suffit. Aucun moyen de paiement n'est nécessaire pour ce relais.

## 3. Se connecter depuis votre ordinateur

Il vous faut [Node.js](https://nodejs.org/) (version LTS) installé. Dans un terminal, à la racine du projet :

```bash
npm install
cd relay
npx wrangler login
```

`wrangler` est l'outil officiel de Cloudflare. La dernière commande ouvre votre navigateur : cliquez sur **Allow** (Autoriser) pour relier l'outil à votre compte.

## 4. Indiquer l'adresse de votre application

Ouvrez le fichier `relay/wrangler.toml` et remplacez la valeur de `ALLOWED_ORIGIN` par l'adresse où votre application est hébergée, **sans** barre oblique à la fin :

```toml
[vars]
ALLOWED_ORIGIN = "https://mon-app.example.com"
```

Pour tester aussi en local pendant le développement, ajoutez l'adresse de développement, séparée par une virgule :

```toml
ALLOWED_ORIGIN = "https://mon-app.example.com,http://localhost:5173"
```

L'adresse doit être écrite exactement comme dans la barre d'adresse du navigateur (`https` ou `http`, même nom, même port éventuel).

## 5. Mettre le relais en ligne

Toujours dans le dossier `relay` :

```bash
npx wrangler deploy
```

À la fin, la commande affiche une adresse du type `https://batch-bebe-relay.votre-nom.workers.dev`. Notez-la.

## 6. Relier l'application au relais

Dans l'application, ouvrez l'onglet **Réglages**, puis **Adresse du relais**, collez l'adresse `https://….workers.dev` obtenue à l'étape 5 et enregistrez.

## 7. Tester et dépanner

Le relais n'accepte que les requêtes venant de votre application. Pour un test en ligne de commande, il faut donc simuler cet en-tête `Origin` :

```bash
curl -i -H "Origin: https://mon-app.example.com" \
  "https://batch-bebe-relay.votre-nom.workers.dev/?url=https%3A%2F%2Fexample.com%2F"
```

Vous devez obtenir `200` et un JSON `{"html": "...", "finalUrl": "..."}`. Ouvrir cette adresse directement dans un navigateur affiche volontairement une erreur 403, car aucune origine n'est envoyée.

Paramètres : `url` (adresse complète de la page, encodée) et `mode` (`html` par défaut, ou `image`).

Les erreurs sont renvoyées en JSON, avec un message en français :

| Code | Signification et remède |
| --- | --- |
| 400 | Requête invalide : adresse absente ou mal formée, autre chose que http/https, port inhabituel, identifiant dans l'adresse, adresse interne refusée, mode inconnu. |
| 403 | Mauvaise origine : `ALLOWED_ORIGIN` ne correspond pas exactement à l'adresse de l'application. Corrigez `wrangler.toml` puis relancez `npx wrangler deploy`. |
| 405 | Seules les requêtes GET (et OPTIONS) sont acceptées. |
| 413 | La page ou l'image dépasse 2 Mo. |
| 415 | Le site n'a pas renvoyé une page web (ou une image non SVG en mode `image`). |
| 502 | Le site est injoignable, a répondu par une erreur ou redirige trop de fois (3 maximum). |
| 504 | Le site a mis plus de 10 secondes à répondre. |

Pour suivre ce que fait le relais en direct : `npx wrangler tail`.

## 8. Limites du forfait gratuit

Cloudflare applique des limites gratuites, à vérifier sur leur site (<https://developers.cloudflare.com/workers/platform/limits/>). Pour un usage personnel, elles sont très largement suffisantes.

## Pour les curieux

- Le code est dans `src/index.ts`, ses tests dans `src/index.test.ts` (`npx vitest run` dans ce dossier ; aucun test ne contacte Internet).
- Le relais refuse les adresses IP privées ou locales et les noms internes, mais ne résout pas les noms de domaine : un nom public configuré pour pointer vers une adresse privée n'est pas détecté. Cloudflare Workers ne peut de toute façon pas joindre votre réseau privé, ce qui limite ce risque.
