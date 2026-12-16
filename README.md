# Batch bébé

Application web personnelle (installable sur téléphone, PWA), en français, qui prépare la semaine alimentaire de bébé :

- **12 repas de saison** par semaine (lundi à samedi, midi et soir), chacun avec un plat et un fruit, adaptés à la tranche d'âge de bébé (`6-8`, `9-12`, `12-24`, `24-36` mois) ;
- la **liste de courses** de la semaine, rangée par rayon ;
- le **déroulé d'une seule grosse session de batchcooking le dimanche**, pas à pas, avec les rappels de décongélation ; chaque étape détaille, **plat par plat**, les quantités, le nombre de portions (frigo / congélateur) et les notes.

L'écran Semaine propose deux vues : **« Cette semaine »** (celle que l'on mange, du lundi au samedi : lecture seule, le jour courant mis en avant et la carte « À sortir du congélateur aujourd'hui ») et **« Semaine prochaine »** (celle que l'on compose, remplace et prépare). Chaque repas ouvre une **fiche recette** (ingrédients, étapes dans l'ordre). Réglages permet d'**exclure des allergènes**, de gérer la **bibliothèque** de recettes gardées ou importées, d'importer une recette par adresse et de sauvegarder les données.

Un seul utilisateur, unités métriques, saisons de France métropolitaine. Les données restent sur l'appareil (IndexedDB) ; aucune base de données ni serveur applicatif.

> **Ceci est une aide, pas un avis médical.** Les tables d'aliments, d'âges, de portions et de conservation sont **provisoires** : elles doivent être relues par le pédiatre avant tout usage réel (voir `docs/QA.md`, dernier point).

## Lancer le projet

Prérequis : [Node.js](https://nodejs.org/) (version LTS).

```bash
npm install        # installe les dépendances
npm run dev        # serveur de développement (http://localhost:5173)
npm test           # lance tous les tests (vitest)
npm run build      # vérifie les types puis construit l'application dans dist/
npm run check:build  # contrôle dist/ : manifeste, service worker, précache
npm run preview    # sert dist/ en local pour essayer la version construite
npm run icons      # régénère les icônes de public/ (script sans dépendance)
```

Le dossier `dist/` est un site statique : il peut être servi par n'importe quel hébergeur de fichiers en HTTPS, depuis la racine ou un sous-dossier (les chemins sont relatifs). Les étapes d'hébergement sont décrites dans `docs/QA.md`.

## Architecture

Quatre couches, de la plus sûre à la plus changeante :

1. **Logique métier** (`src/domain/`, `src/data/`) : code TypeScript déterministe et testé, sans dépendance à l'interface. Âges et textures, saisons, contrôle d'une recette (`validate.ts`), composition de la semaine (`planner.ts`), stockage frigo/congélateur, liste de courses, déroulé de session. Les tables de référence (`src/data/`) portent chacune une `source` et le drapeau `provisional: true`.
2. **IA** (`src/ai/`) : l'API Claude est appelée directement depuis le navigateur avec la clé de l'utilisateur. L'IA ne produit que des recettes structurées (JSON validé par `zod`) ; chaque recette est **revalidée par la logique métier** et rejetée si elle ne respecte pas les règles. Modèle par défaut : `claude-sonnet-5-5`, modifiable dans Réglages.
3. **Import par relais** (`src/import/`, `relay/`) : un navigateur ne peut pas lire la page d'un autre site ; un petit Cloudflare Worker gratuit (`relay/`) récupère la page sans rien stocker. L'extraction lit d'abord les données de recette publiées par la page (schema.org/Recipe), puis demande à l'IA de les structurer. Le copier-coller du texte reste un repli.
4. **Interface** (`src/ui/`, `src/components/`) : React, Tailwind CSS v4 et composants shadcn/ui, quatre onglets (Semaine, Courses, Batch, Réglages), zones tactiles d'au moins 44 px. Les services (base, IA, relais, horloge) sont injectés par `src/ui/services.tsx`, ce qui permet de tester les écrans sans réseau.

La base locale et la sauvegarde (export/import JSON) sont dans `src/db/`. La clé d'accès à l'IA et le jeton du relais restent dans IndexedDB et ne sont **jamais** inclus dans l'export.

## Limites à connaître

- **Données provisoires** : aliments (saisons, âges minimum, allergènes), associations, portions, tranches d'âge et textures, durée de conservation au frigo (48 h) et répartition des protéines sont des repères sourcés sur Santé publique France / PNNS ou de jugement, **non relus par un pédiatre**.
- **Pas d'avis médical** : l'application ne remplace ni le pédiatre ni les recommandations officielles.
- **Générer et importer exigent Internet** ; lire une semaine déjà générée, ses courses et son déroulé fonctionne hors connexion après un premier chargement.
- **Aucun test contre la vraie API Claude ni contre l'environnement Cloudflare Workers** n'a été exécuté : les tests utilisent des simulations.
- **Règles de sécurité appliquées par le code** (`validateRecipe`) : aucun sel, sucre ni **miel** (compté comme sucre ajouté, à tout âge) ; quantités cumulées **par catégorie d'aliments** ; aliments **ronds ou secs** (raisin, myrtille, datte, pois chiche...) jamais en morceaux et cités dans les `foodIds` de l'étape qui les réduit en purée (« mixer » pour une texture lisse, « mixer » ou « écraser » pour une texture écrasée) ; aliments **durs à l'état cru** (pomme, carotte...) cités dans une étape de cuisson quand ils sont servis en morceaux, cuits ou mixés quand la texture est lisse ou écrasée (les écraser crus à la fourchette est refusé) ; une texture « lisse » ou « écrasé » exige en outre au moins une étape « mixer » ou « mixer/écraser » ; les titres et notes ne contiennent ni sel, sucre, miel, poivre, piment, « entier » ni noix. En conséquence, la tranche 24-36 mois (textures « morceaux » seulement) **exclut** les aliments ronds ou secs.
- **Coût de génération borné** : au plus `max(60, 4 × recettes à générer)` appels à l'IA par action (96 pour composer ou régénérer une semaine, 60 pour remplacer un repas) ; au-delà, la génération s'arrête avec un message. Les recettes déjà validées pendant une tentative échouée sont gardées en mémoire (jamais enregistrées) et réutilisées à la tentative suivante. Il n'y a pas de bouton « Annuler ».
- Le maximum d'**œuf par repas** (moitié du plafond journalier de protéines animales) est **prudent** aux tranches 6-8 et 9-12 mois : un quart d'œuf peut le dépasser, donc peu de recettes à l'œuf à ces âges.

## Où trouver quoi

| Chemin | Contenu |
| --- | --- |
| `src/` | l'application (domaine, données, IA, import, base, interface) ; les tests sont à côté du code (`*.test.ts(x)`) |
| `relay/` | le relais d'import (Cloudflare Worker) et son guide d'installation `relay/README.md` |
| `docs/superpowers/specs/` | la conception détaillée |
| `docs/QA.md` | la liste de contrôle manuelle (hébergement, installation, essais réels) |
| `pwa.config.ts`, `public/`, `scripts/` | manifeste et service worker, icônes, scripts (`make-icons.mjs`, `check-build.mjs`) |
