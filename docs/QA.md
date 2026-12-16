# Liste de contrôle manuelle (QA)

À dérouler sur un vrai téléphone, avec une vraie clé d'accès à l'IA. Les tests automatiques utilisent des simulations : rien ici n'a encore été vérifié avec l'API Claude réelle, le relais déployé ni un téléphone. Notez les écarts au fil de l'eau (case cochée = résultat attendu obtenu).

Résultat attendu = ce que vous devez voir. Si ce n'est pas le cas, notez ce que vous voyez à la place.

## 1. Hébergement de l'application

**Statut : réalisé (GitHub Pages) : `https://oixorob-beep.github.io/batch-bebe/`.** Le service worker n'a pas pu être vérifié dans le navigateur intégré de l'outil (échec d'enregistrement, fichiers pourtant servis correctement) : à confirmer sur un vrai téléphone (points 3.4 à 3.6). L'application est un site statique : il suffit de mettre en ligne le contenu du dossier `dist/` en **HTTPS** (obligatoire pour l'installation et le fonctionnement hors connexion). Deux options, à titre indicatif ; l'interface de ces services évolue, suivez leur documentation pour le détail.

Dans les deux cas, commencez par construire le site :

```bash
npm install
npm run build
npm run check:build
```

**Option A : Cloudflare Pages** (même compte que le relais)
1. Connectez-vous au tableau de bord Cloudflare et créez un projet Pages.
2. Choisissez l'envoi direct de fichiers (« Direct Upload ») et déposez le dossier `dist/` ; ou reliez un dépôt Git avec la commande de build `npm run build` et le dossier de sortie `dist`.
3. Notez l'adresse HTTPS donnée au projet (de la forme `https://….pages.dev`).

**Option B : GitHub Pages** (retenue : le dépôt contient déjà le workflow `.github/workflows/deploy.yml`)
1. Mettez le projet dans un dépôt GitHub dont la branche principale s'appelle `main` (un dépôt privé exige un abonnement payant pour GitHub Pages ; un dépôt public rend le code source visible, sans aucun secret : les clés ne sont jamais dans le code).
2. Dans les paramètres du dépôt, section Pages, choisissez comme source **GitHub Actions**. À chaque envoi sur `main`, le workflow lance les tests, construit le site, vérifie la construction puis publie `dist/`.
3. Notez l'adresse HTTPS donnée (de la forme `https://<compte>.github.io/<dépôt>/`). Elle comporte un sous-dossier : c'est prévu, l'application utilise des chemins relatifs.
4. Si vous avez déjà une autre application sur le même compte, elle partage la **même origine** (`https://<compte>.github.io`) : le stockage du navigateur (bases locales, `localStorage`) est commun aux deux. Les noms utilisés ici (`batch-bebe`, clés `batch-bebe:…`) sont distincts ; vérifiez que l'autre application n'utilise pas les mêmes. Le service worker de chaque application ne contrôle que son sous-dossier.

- [ ] **1.1** Ouvrir l'adresse HTTPS sur ordinateur : l'application s'affiche avec ses quatre onglets (Semaine, Courses, Batch, Réglages) et la police Nunito. Aucune erreur dans la console du navigateur.
- [ ] **1.2** Actualiser la page, puis l'ouvrir depuis un sous-dossier si l'hébergeur en impose un : même résultat (pas de page blanche).

> **Important** : `ALLOWED_ORIGIN` du relais (`relay/wrangler.toml`) doit être **l'adresse définitive de l'application**, exactement comme dans la barre d'adresse (sans barre oblique finale, ni sous-dossier : seule l'origine compte, par exemple `https://compte.github.io`). Si l'adresse change, modifiez-la et relancez `npx wrangler deploy`.

## 2. Relais d'import et jeton

Suivre `relay/README.md` (compte Cloudflare gratuit, `npx wrangler deploy`, `npx wrangler secret put RELAY_TOKEN` avec un jeton long et aléatoire).

- [ ] **2.1** Le test `curl` du guide (avec `Origin` et `X-Relay-Token`) répond `200` et un JSON `{"html": …, "finalUrl": …}`.
- [ ] **2.2** Le même test sans `X-Relay-Token`, ou avec une mauvaise valeur, répond `403`.
- [ ] **2.3** Le même test avec une adresse interne (par exemple `http://localhost/`) répond `400`.

## 3. Installation sur le téléphone

- [ ] **3.1** Ouvrir l'adresse de l'application dans Chrome (Android) ou Safari (iPhone/iPad).
- [ ] **3.2** Android : menu du navigateur, « Installer l'application » ou « Ajouter à l'écran d'accueil ». iPhone : bouton Partager, « Sur l'écran d'accueil ».
- [ ] **3.3** Une icône verte avec un bol crème et une pastille abricot apparaît, nommée « Batch bébé ». Sur Android, l'icône reste lisible une fois découpée en rond ou en carré arrondi (icône « maskable »).
- [ ] **3.4** L'ouvrir depuis l'écran d'accueil : l'application s'affiche en plein écran, sans barre d'adresse, en portrait, avec la barre d'état verte.
- [ ] **3.5** Ouvrir l'application depuis un **sous-dossier** (style GitHub Pages, `https://<compte>.github.io/<dépôt>/`), service worker actif : après le premier chargement, passer en mode avion et la rouvrir depuis l'écran d'accueil ; actualiser la page : elle s'affiche (pas de page blanche, pas d'erreur 404), polices et icônes comprises.
- [ ] **3.6** Cycle de mise à jour : modifier visiblement l'application (un texte, par exemple), la reconstruire et la remettre en ligne ; sur le téléphone, **fermer complètement** l'application (la retirer des applications récentes) puis la rouvrir : la nouvelle version apparaît, sans réinstaller. Tant que l'application n'a pas été fermée, l'ancienne version reste affichée, sans rechargement soudain en pleine session.

## 4. Réglages : clé d'accès à l'IA et relais

- [ ] **4.1** Réglages : choisir la tranche d'âge de bébé.
- [ ] **4.2** Saisir la clé d'accès à l'IA (champ masqué, bouton pour l'afficher). Un message précise qu'elle reste sur l'appareil et n'est pas incluse dans la sauvegarde. Le modèle par défaut affiché est `claude-sonnet-5-5`.
- [ ] **4.3** Saisir l'adresse du relais (`https://….workers.dev`) et le jeton du relais. Fermer complètement l'application, la rouvrir : les trois valeurs sont toujours là.
- [ ] **4.4** La page Réglages indique que l'application est une aide et non un avis médical.
- [ ] **4.5** Réglages, « Allergènes à exclure » : appuyer sur quelques allergènes (ils se colorent, « Enregistré » apparaît), fermer complètement l'application, la rouvrir : la sélection est conservée. Composer ensuite une semaine (point 5) : aucun repas ne contient l'allergène exclu. Une recette importée qui le contient est refusée avec le nom de l'allergène.
- [ ] **4.6** Réglages, « Bibliothèque » : les recettes gardées ou importées sont listées (origine « générée » ou « importée ») ; « Supprimer » demande une confirmation et ne retire que la recette de la bibliothèque, pas des semaines déjà composées. Sans recette : « Aucune recette gardée pour l'instant. »

## 5. Générer une semaine avec une vraie clé

Prérequis : Internet, clé saisie.

- [ ] **5.1** Onglet Semaine : appuyer sur « Composer la semaine ». Un état d'attente s'affiche, puis **12 repas** (lundi à samedi, midi et soir), chacun avec un plat et un fruit. Compter une à plusieurs minutes.
- [ ] **5.2** Regarder, repas par repas, ce que propose l'IA :
  - les **textures** correspondent à l'âge (lisse, écrasé ou morceaux) et il y a au moins deux textures différentes dans la semaine quand l'âge le permet ;
  - **aucun sel, sucre ni miel** (le miel compte comme sucre ajouté, à tout âge), et aucun mot comme « saler », « poivre » ou « entier » dans les titres et les notes ;
  - **étouffement** : un fruit rond ou sec (raisin, myrtille, datte...) n'apparaît que mixé ou écrasé, jamais en morceaux ; un aliment dur à l'état cru (pomme, carotte...) est cuit (ou mixé si la texture est lisse ou écrasée) ; chaque aliment rond ou sec figure dans l'étape de mixage (lisse) ou de mixage/écrasement (écrasé) qui le réduit en purée, et pas seulement dans une autre étape ; à 24-36 mois (morceaux uniquement), aucun aliment rond ou sec ;
  - les **quantités** par portion sont plausibles pour l'âge (ni minuscules, ni excessives) ;
  - les légumes et fruits sont **de saison** pour le mois du lundi de la semaine (en hiver, un légume surgelé nature est signalé « surgelé » ; jamais de conserve) ;
  - **au plus 2 repas identiques** dans la semaine ; la viande, le poisson, l'œuf et les légumineuses sont variés.
- [ ] **5.3** Remplacer un repas (bouton « Remplacer ») : le nouveau repas respecte les mêmes règles. « Garder » sur une recette générée l'ajoute à la bibliothèque.
- [ ] **5.4** Sans clé (la retirer dans Réglages) ou sans connexion : le message est clair dans l'écran Semaine, aucune erreur brute, aucune semaine enregistrée ou modifiée.
- [ ] **5.5** Changer de tranche d'âge : l'application propose de régénérer la semaine à planifier ; « Garder la semaine actuelle » la laisse intacte.
- [ ] **5.6** « Autre proposition » demande d'abord une confirmation (« Remplacer cette semaine par une nouvelle proposition ? ») ; si des articles sont cochés dans Courses ou si la session de batch est commencée, un avertissement précise que cases cochées et avancement seront réinitialisés. « Garder cette semaine » ne change rien. La nouvelle semaine évite les titres des quatre dernières semaines et ceux de la semaine remplacée.
- [ ] **5.7** Du lundi au samedi, l'écran Semaine s'ouvre sur « Cette semaine » (lecture seule : ni Remplacer, ni Garder, ni génération) avec le jour courant marqué « Aujourd'hui » ; « Semaine prochaine » permet de composer, remplacer et préparer. Le dimanche, l'écran s'ouvre sur « Semaine prochaine ». Rouvrir l'application après minuit (changement de date) met les deux vues à jour.
- [ ] **5.8** Sur « Cette semaine », une carte « À sortir du congélateur aujourd'hui » liste les repas du lendemain stockés au congélateur (aucune carte quand rien n'est à sortir).
- [ ] **5.9** « Voir la recette » sur un repas (et « Voir le fruit ») ouvre la fiche : titre, texture, congélation oui ou non, ingrédients en grammes par portion, étapes dans l'ordre avec durée et note ; « Fermer » ou la touche Échap la ferme.
- [ ] **5.10** Lancer une génération puis changer d'onglet et revenir : l'indicateur d'attente est toujours là et les boutons de génération restent inactifs. Une panne persistante de l'IA (coupez le réseau après le début, ou utilisez une mauvaise clé) s'arrête avec un message clair ; en cas de très nombreux essais, le message « Trop d'essais : la génération a été arrêtée pour limiter les coûts. » apparaît et rien n'est enregistré.

## 6. Liste de courses

- [ ] **6.1** Onglet Courses : les ingrédients sont regroupés par rayon, avec les quantités cumulées pour les 12 repas (plats et fruits).
- [ ] **6.2** Cocher des articles (toute la ligne est cliquable) puis changer d'onglet et revenir, ou fermer l'application : les coches sont conservées.
- [ ] **6.3** « Copier la liste » puis coller dans une application de notes : le texte est lisible et complet. Le message « Liste copiée » apparaît.

## 7. Session de batchcooking

- [ ] **7.1** Onglet Batch : le déroulé s'affiche pas à pas, avec une barre de progression par étape. Sous le texte de l'étape, « Total à préparer » donne les quantités de tous les plats et « Par plat » les détaille : titre du plat (il ouvre la fiche recette), nombre de portions, quantités et notes. Pour « Portionner » et « Congeler », chaque plat indique « X au frigo, Y au congélateur ».
- [ ] **7.2** Pendant la session, l'**écran reste allumé** (laisser le téléphone sans y toucher plus longtemps que le délai de veille habituel). Si votre navigateur ne gère pas cette fonction, l'écran le dit.
- [ ] **7.3** Avancer de quelques étapes, passer dans une autre application ou un autre onglet, puis revenir : **l'étape en cours est retrouvée** ; fermer puis rouvrir l'application la retrouve aussi.
- [ ] **7.4** Les rappels de décongélation (la veille du repas) correspondent aux repas stockés au congélateur ; les repas des premiers jours (lundi, début de mardi) restent au frigo.
- [ ] **7.5** « Terminer la session » (dernière étape) affiche un écran de fin, avec la possibilité de revoir les étapes ou de retourner à la semaine.

## 8. Import d'une recette par adresse

Prérequis : relais configuré (point 4.3). Réglages, « Importer une recette ».

- [ ] **8.1** Page avec données de recette (un site de recettes courant) : après « Importer », un aperçu s'affiche (ingrédients, adaptations proposées pour bébé) ; « Enregistrer dans la bibliothèque » l'ajoute.
- [ ] **8.2** Page **sans données de recette** (un article de blog quelconque) : message « Aucune recette n'a été trouvée sur cette page. » et proposition de coller le texte.
- [ ] **8.3** Repli copier-coller : coller le texte d'une recette dans la zone prévue, « Importer le texte » : même aperçu qu'en 8.1.
- [ ] **8.4** Ingrédient sans équivalent dans le référentiel, ou recette contenant par exemple du sel ou du miel pour un bébé trop jeune : l'application indique l'ingrédient en cause ou la raison, et n'enregistre pas la recette.
- [ ] **8.5** Relais mal réglé (mauvais jeton) : message d'erreur en français, sans blocage de l'application.

## 9. Lecture hors connexion

Prérequis : une semaine générée et l'application ouverte au moins une fois avec Internet depuis l'écran d'accueil.

- [ ] **9.1** Activer le mode avion, fermer complètement l'application et la rouvrir : elle s'ouvre.
- [ ] **9.2** Les onglets Semaine, Courses et Batch affichent la semaine, la liste et le déroulé (lecture seule possible, coches et étapes comprises).
- [ ] **9.3** « Composer la semaine », « Remplacer » et « Importer » affichent un message clair indiquant qu'il faut une connexion, sans erreur technique.
- [ ] **9.4** Désactiver le mode avion : tout refonctionne sans réinstaller.

## 10. Sauvegarde

- [ ] **10.1** Réglages, « Exporter mes données » : un fichier JSON est téléchargé. L'ouvrir dans un éditeur de texte : il **ne contient ni la clé d'accès à l'IA ni le jeton du relais**.
- [ ] **10.2** Modifier quelque chose (cocher un article, par exemple), puis « Importer une sauvegarde » avec ce fichier : une confirmation irréversible est demandée ; après confirmation, les données reviennent à l'état de l'export. La clé et le jeton sont toujours saisis.
- [ ] **10.3** Importer un fichier qui n'est pas une sauvegarde (une photo, un JSON quelconque, un fichier tronqué) : l'import est refusé avec le message « vos données n'ont pas été modifiées » et rien ne change.

## 11. À faire relire par le pédiatre

Les tables suivantes sont marquées `provisional: true` (état dans `DATA_STATUS`, `src/data/sources.ts`) et **doivent être relues par le pédiatre** avant usage réel. Chaque table porte l'adresse de sa source (Santé publique France / PNNS) ; certains chiffres sont des repères prudents d'auteur, pas des valeurs lues sur ces pages.

- [ ] `src/data/foods.ts` : aliments, saisons, âges minimum, allergènes, familles de goûts, et les étiquettes **`chokingRisk`** (listes provisoires : `rond` = raisin, cerise, myrtille, mirabelle, maïs doux, pois chiche, haricots secs, grenade, radis ; `dur-cru` = pomme, poire, carotte, céleri branche, concombre, choux, fenouil ; `sec` = datte, pruneau, abricot sec, châtaigne). Le **miel** est traité comme du sucre ajouté (jamais ajouté, à tout âge) et l'**ail** et l'**échalote** comme des épices.
- [ ] `src/data/pairings.ts` : associations d'aliments autorisées et interdites.
- [ ] `src/data/portions.ts` : portions de référence par tranche d'âge (plafonds de protéines et bornes par repas, cumulées **par catégorie** d'aliments), dont les fourchettes provisoires ajoutées pour **herbes et épices** (0,1 à 5 g) et **autres** aliments (1 à 15 g). Le maximum d'**œuf par repas** (moitié du plafond journalier) est prudent à 6-12 mois.
- [ ] `src/domain/validate.ts` : règles de **texture et d'étouffement** (aliments ronds ou secs seulement mixés ou écrasés ; aliments durs crus cuits quand ils sont en morceaux ; texture lisse = étape « mixer », écrasé = « mixer » ou « écraser ») et liste de mots interdits dans les titres et notes (`TEXT`).
- [ ] `src/domain/ages.ts` : tranches d'âge et textures autorisées.
- [ ] `src/domain/storage.ts` : durées de conservation (48 h au frigo, heures de la session et des repas, rappel de décongélation la veille).
- [ ] `src/domain/planner.ts` : répartition des protéines (au moins 3 catégories différentes aux repas du midi).

## Problèmes connus

- Aucun test n'a été exécuté contre la **vraie API Claude** ni dans l'**environnement Cloudflare Workers** : le comportement réel (coût, durée de génération, limites de débit, réponses inattendues) est à observer aux points 2, 5 et 8.
- **Pas de bouton « Annuler »** pendant une génération : seul un plafond d'appels à l'IA par action borne le coût (`max(60, 4 × recettes à générer)` : 96 pour une semaine, 60 pour un repas). Si le plafond est atteint, rien n'est enregistré, mais les recettes valides déjà produites restent en mémoire pour la tentative suivante (perdues si l'application est fermée).
- La tranche **24-36 mois exclut les aliments ronds ou secs** (raisin, myrtille, datte...) : elle n'a qu'une texture, « morceaux », où ces aliments ne sont pas permis. C'est volontaire (côté prudent) : ces aliments ne sont pas non plus proposés à l'IA pour cette tranche, ni à l'import.
- Le maximum d'**œuf par repas** est **conservateur** à 6-12 mois (moitié du plafond journalier de 10 g) : un quart d'œuf (environ 12 g) le dépasse, donc peu de recettes à l'œuf à ces âges.
- Le **miel** est traité comme du sucre ajouté : aucune recette au miel, même après 12 mois.
- Supprimer une recette de la bibliothèque laisse sa photo éventuelle dans la base locale (elle n'apparaît plus nulle part).
- **Données provisoires** : voir le point 11. Les recettes générées respectent ces tables, pas un avis médical.
- Les **vignettes en pictogrammes** ne concernent que les recettes générées ; une recette importée affiche sa photo quand elle a pu être récupérée, sinon pas de vignette.
- **Premier chargement obligatoire en ligne** : sans cela, rien n'est disponible hors connexion. Après une mise à jour de l'application, la nouvelle version n'apparaît qu'à la **réouverture complète** suivante (fermeture de tous les onglets ou de la fenêtre, puis ouverture) : c'est voulu, pour qu'une mise à jour ne vienne jamais perturber une session de cuisine en cours. Aucun message ne l'annonce.
- L'application est **verrouillée en portrait** (`orientation: portrait` du manifeste) : sur tablette, elle ne pivote pas en paysage une fois installée.
- L'**écran allumé pendant la session** dépend du navigateur ; sans cette fonction, l'écran s'éteint (un message le signale).
- Aucune **politique de sécurité de contenu** (CSP) n'est posée : à vérifier dans un vrai navigateur avant la mise en ligne.
- Le fichier JavaScript de l'application dépasse 500 ko (avertissement du build) : sans conséquence fonctionnelle, mais le premier chargement est un peu plus long sur une connexion lente.
