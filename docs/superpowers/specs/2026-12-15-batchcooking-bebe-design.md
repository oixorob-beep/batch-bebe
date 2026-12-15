# Application de batchcooking pour bébé : conception

Date : 2026-12-15. Statut : en attente d'approbation par l'utilisateur.

## 1. Intention

Une application personnelle, dans l'esprit de « Cuisinez pour bébé » mais limitée au batchcooking. Chaque semaine, elle propose 12 repas (du lundi au samedi, midi et soir) adaptés à l'âge de l'enfant et aux fruits et légumes de saison. Elle fournit la liste de courses correspondante, puis le déroulé d'une unique session de cuisine le dimanche, avec des visuels.

**Pourquoi.** Supprimer la charge mentale de décider chaque semaine quoi cuisiner, tout en gardant des repas variés, de saison, avec plusieurs textures, et sûrs pour l'âge. L'utilisateur est un parent (un seul utilisateur, usage perso, en français).

## 2. Objectifs, non-objectifs, anti-objectifs

**Objectifs**
- Proposer en moins d'une minute une semaine de 12 repas cohérents, de saison, adaptés à la tranche d'âge choisie.
- Varier d'une semaine à l'autre : aucune recette de l'historique récent ne revient (voir §6.4).
- Alterner les textures dans la semaine (lisse, écrasé, morceaux), selon ce que permet la tranche d'âge.
- Produire une liste de courses agrégée par rayon, cochable et copiable.
- Produire un déroulé unique de la session du dimanche (une seule grosse session pour les 12 repas), avec un pictogramme par étape, utilisable en cuisine sur téléphone.
- Mélanger recettes importées du web (base fixe) et recettes générées par IA.

**Non-objectifs**
- Plusieurs utilisateurs, comptes, publication, application dans une boutique.
- Synchronisation entre appareils (une sauvegarde par export/import suffit).
- Calcul nutritionnel, suivi de croissance, gestion d'allergies en dehors de l'âge minimum et des allergènes des aliments.
- Repas autres que les 12 prévus (pas de petit-déjeuner, goûter, biberon, ni repas du dimanche).
- Génération d'images par IA, vidéos.
- Aspirer des sites entiers de recettes.

**Anti-objectifs (ce qui serait un échec même si l'application fonctionne)**
- Proposer une recette dangereuse ou inadaptée à l'âge (miel avant 12 mois, morceaux entiers à risque d'étouffement, sel ajouté…).
- Proposer des associations absurdes (carotte-chocolat) ou des quantités incohérentes.
- Un déroulé de batchcooking inutilisable en cuisine : texte trop petit, écran qui s'éteint, étapes dans le désordre.
- Se présenter comme un avis médical. L'application est une aide : la page Réglages le dit, et les tables de règles sont à faire relire par le pédiatre.

## 3. Contraintes

- Personnel, français, unités métriques, saisons de France métropolitaine.
- Usage principal sur téléphone ou tablette, posé dans la cuisine.
- Pas de serveur à maintenir pour l'application (voir décision 1), mais un accès à Internet est requis pour générer une semaine et importer une recette.
- La lecture d'une semaine déjà générée, de sa liste de courses et de son déroulé doit fonctionner sans connexion.
- Les règles d'âge, d'allergènes, de quantités et de conservation viennent des recommandations officielles françaises (Santé publique France, PNNS pour les 0-3 ans). Le constructeur les sourcera et les citera dans les données ; il n'invente aucun chiffre.

## 4. Approches envisagées

**Plateforme** (choisie par l'utilisateur : A)
- A. Application web installable sur l'écran d'accueil du téléphone, données sur l'appareil. Retenue : pas de boutique, pas de serveur, gratuite hors coût d'IA.
- B. Vraie application mobile : plus lourde pour un usage perso, gain faible. Écartée.
- C. Programme de bureau produisant un document imprimable : pas de téléphone, ne répond pas au besoin. Écartée.

**Source des recettes** (choisie : mélange)
- Bibliothèque fixe seule : fiable mais longue à constituer. IA seule : illimitée mais à contrôler. Retenu : mélange.

**Alimentation de la bibliothèque fixe** (choisie : import recette par recette)
- Aspirer un site entier : fragile, problème de droits. Écarté.
- Coller l'adresse d'une page, extraire la recette, la structurer et la valider. Retenu.

**Visuels** (décision de Claude, acceptée par l'utilisateur)
- Pictogrammes illustrés par étape, photo de la page d'origine pour les recettes importées, illustration composée par approximation pour les recettes générées. Écartée pour l'instant : génération d'images par IA (coût, incohérence, erreurs sur la nourriture).

## 5. Décisions de l'utilisateur

1. Application personnelle, mélange bibliothèque et IA, plateforme A (web installable).
2. Les recettes de la bibliothèque viennent du web, importées une par une par adresse.
3. Les recettes générées doivent rester cohérentes en goût (pas de carotte-chocolat) et en quantités. Leurs visuels peuvent être générés par approximation.
4. 12 repas par semaine, du lundi au samedi, midi et soir. Une seule session de batchcooking le dimanche pour les 12 repas.
5. Tranche d'âge choisissable (exemples donnés : 6-8 mois, 9-12 mois).
6. L'import par adresse passe par un relais gratuit (voir §6.9), avec le copier-coller en repli.
7. Quatre onglets : Semaine, Courses, Batch, Réglages. L'utilisateur a validé le contenu des trois maquettes et la direction visuelle : fond crème, vert sauge, abricot, police Nunito, coins très arrondis, zones tactiles d'au moins 44 px.

## 6. Conception

### 6.1 Données

Les données restent sur l'appareil (base du navigateur). Un export et un import JSON servent de sauvegarde.

- **Aliment (référentiel fixe)** : identifiant, nom, catégorie (légume, fruit, féculent, viande/volaille, poisson, œuf, légumineuse, produit laitier, matière grasse, herbe/épice, autre), mois de saison (ou « toute l'année »), âge minimum en mois, allergènes, famille de goûts, rayon de courses, icône.
- **Recette** : titre, origine (importée ou générée, avec l'adresse d'origine le cas échéant), âge minimum et maximum, ingrédients structurés (aliment du référentiel, quantité par portion), nombre de portions, texture par tranche d'âge, congélable ou non, étapes structurées, image (photo importée ou composition d'icônes).
- **Étape de recette** : type d'opération (laver/éplucher/couper, vapeur, four, casserole, poêle, mixer, écraser, portionner, refroidir, congeler), aliments concernés, durée, équipement.
- **Semaine** : date du lundi, tranche d'âge, 12 repas (recette, jour, midi ou soir, stockage frigo ou congélateur), liste de courses, déroulé.
- **Historique** : les semaines passées, pour la variété.

### 6.2 Tranches d'âge (décision de Claude)

Quatre tranches : 6-8 mois, 9-12 mois, 12-24 mois, 24-36 mois. Chacune définit les textures autorisées, la liste d'aliments autorisés, les portions de référence et les règles de sécurité. Le changement de tranche propose de régénérer la semaine en cours.

### 6.3 Règles et contrôle des recettes

Deux couches :
1. **Une liste d'aliments et d'associations validées.** L'IA assemble uniquement des aliments du référentiel, dans des associations autorisées par famille de goûts, avec une liste d'interdits. Elle ne produit jamais de texte libre non structuré.
2. **Un contrôle automatique et déterministe** de chaque recette (importée ou générée) avant qu'elle soit proposée : âge minimum de chaque aliment, allergènes de la tranche, saison, sel et sucre ajoutés, texture compatible avec l'âge, associations, quantités par portion comprises dans une fourchette plausible tirée des portions de référence. Une recette qui échoue est rejetée, et l'IA en régénère une autre (nombre d'essais limité, avec message clair si la semaine ne peut pas être complétée).

Exemples de règles à valider avec les sources officielles et le pédiatre : pas de miel avant 12 mois ; pas de sel ni de sucre ajoutés ; pas de noix entières ni de petits fruits ronds entiers aux âges à risque ; limites sur certains poissons.

Pour une recette importée, un contrôle d'adaptation s'ajoute : si la recette d'origine pensée pour des adultes contient du sel, des épices fortes, etc., l'application l'indique, propose une adaptation, et l'utilisateur confirme avant l'enregistrement.

### 6.4 Composition de la semaine (décisions de Claude)

- Un repas du midi est un plat complet (légume, féculent, protéine) et un repas du soir est plus léger (velouté ou légumes avec un féculent et éventuellement un produit laitier ou un œuf), avec un fruit de saison à chaque repas (compote ou morceaux selon l'âge).
- Les repas piochent d'abord dans la bibliothèque (recettes qui passent le contrôle pour l'âge et la saison), puis l'IA complète les repas manquants.
- Au plus deux repas identiques dans la semaine, pour limiter les préparations.
- Aucune recette de l'historique des 4 dernières semaines.
- Répartition des protéines à définir à partir des recommandations officielles (la proposition de départ est de varier viande, poisson, œuf et légumineuses sur la semaine).
- Au moins deux textures différentes chaque semaine dès que la tranche d'âge le permet, mélangées sur les jours.
- Un repas se compose d'un plat (une recette) et d'un fruit (composant simple : compote ou morceaux selon l'âge). Le fruit apparaît dans la liste de courses ; les compotes sont une étape du déroulé (cuisson, mixage, portionnage) et se congèlent comme le reste.
- Les légumes et fruits hors saison sont exclus ; les aliments « toute l'année » (pomme de terre, carotte…) sont autorisés. Si la réserve d'aliments de saison est trop petite pour compléter 12 repas (typiquement en hiver pour 6-8 mois), le générateur peut recourir à des légumes surgelés nature, signalés « surgelé » dans la liste de courses ; jamais à des conserves. Si cela ne suffit pas, un message clair l'indique.
- Le stockage est calculé : les repas des premiers jours en frigo, les suivants au congélateur, avec un rappel de décongélation la veille. Les durées de conservation viennent des sources officielles.
- L'utilisateur peut remplacer un repas ou régénérer toute la semaine. Une recette générée appréciée peut être gardée dans la bibliothèque.

### 6.5 Liste de courses

Agrégation des ingrédients des 12 repas (quantités par portion multipliées par le nombre de portions), regroupés par rayon, avec arrondis pratiques. Chaque ligne se coche. Un bouton copie la liste en texte pour la coller dans une autre application.

### 6.6 Déroulé du batchcooking

Une séquence unique pour les 12 repas, calculée par code (pas par l'IA) à partir des étapes structurées des recettes : regrouper les opérations de même type et compatibles (par exemple cuire à la vapeur tous les légumes dans le même panier), placer d'abord les cuissons longues, finir par mixer, portionner, étiqueter, refroidir et congeler. Chaque étape de la séquence affiche : un pictogramme, un titre, les aliments et quantités, la durée, et la liste des repas qu'elle sert (« Lun. midi, Mar. midi… »). Un total de durée est affiché. Pendant la session, l'écran reste allumé.

### 6.7 Visuels

- Un pictogramme par type d'opération (jeu d'icônes Tabler).
- Photo de la page d'origine pour les recettes importées (conservée localement pour ne pas dépendre du site).
- Pour les recettes générées, une vignette composée d'icônes d'aliments sur fond pastel.

### 6.8 Écrans

Conformes aux maquettes validées.
1. **Semaine** : titre « Vos 12 repas », sélecteur de tranche d'âge, aliments de saison du moment, cartes par jour avec midi et soir (vignette, titre, texture), boutons « Lancer la session du dimanche » et « Autre proposition ».
2. **Courses** : barre de progression, groupes par rayon, lignes cochables, bouton « Copier la liste ».
3. **Batch** : « Étape N sur M », barre de segments, grande carte illustrée de l'étape, texte, durée, repas servis, boutons précédent et suivant.
4. **Réglages** : tranche d'âge, clé d'accès à l'IA (saisie une fois, stockée sur l'appareil), import d'une recette par adresse, export et import des données, mention que l'application est une aide et non un avis médical.

### 6.9 Fabrication (décisions de Claude)

- Application web installable (PWA) construite avec React, Vite, Tailwind et shadcn/ui, thème par variables de couleur, accessibilité (zones de 44 px minimum, contrastes lisibles, navigation clavier).
- Stockage : IndexedDB.
- IA : appels directs à l'API de Claude depuis le téléphone avec la clé de l'utilisateur, en sortie structurée (JSON conforme au schéma de recette). Le modèle est un choix du constructeur ; le coût visé est de quelques centimes par semaine générée.
- Import d'une recette par adresse : un navigateur ne peut pas lire directement la page d'un autre site. **Décision de l'utilisateur :** un relais minimal gratuit (une fonction serverless qui ne fait que récupérer la page, sans stocker de données), installé une fois par l'utilisateur sur un hébergeur gratuit avec son propre compte. Le relais doit refuser les adresses internes ou locales et n'accepter que les requêtes de l'application (pas de relais ouvert à tous). Le copier-coller du texte d'une page reste un repli si une page ne peut pas être récupérée. L'extraction lit d'abord les données de recette que la page publie (format schema.org/Recipe), puis demande à l'IA de les structurer et de les rattacher aux aliments du référentiel.
- Les règles et le contrôle (6.3), la composition (6.4) et le déroulé (6.6) sont du code déterministe, testable séparément, avec des tests sur les cas qui doivent être refusés (carotte-chocolat, miel à 8 mois, hors saison…).

### 6.10 Données de départ et import (décisions de Claude)

- **Référentiel d'aliments :** environ 100 à 150 aliments au départ, centrés sur ceux de saison en France, avec les âges minimum et les allergènes, extensible ensuite.
- **Tables officielles :** le constructeur les sourcera sur le web auprès de Santé publique France. La première version peut les livrer comme provisoires, marquées « à faire relire par le pédiatre » dans l'application.
- **Bibliothèque de départ :** vide. Les premières semaines sont donc surtout générées par l'IA, et la bibliothèque se remplit par les imports et par le bouton « Garder » sur une recette générée. Pas d'import en lot au départ.
- **Ingrédient d'une recette importée sans correspondance dans le référentiel :** l'application propose l'aliment le plus proche ; s'il n'y en a pas, elle indique l'ingrédient en cause et la recette n'est pas enregistrée. Pas de création d'aliment par l'utilisateur dans la première version.
- **Clé d'accès à l'IA :** stockée sur le téléphone et utilisée directement par l'application, ce qui est acceptable pour un seul utilisateur. Elle n'est jamais incluse dans l'export des données.

## 7. Ce qui est laissé au constructeur

- Les tables officielles : portions de référence par tranche, aliments et âges minimum, allergènes, durées de conservation, répartition des protéines (avec sources citées).
- Le référentiel d'aliments et des associations autorisées (amorce de départ à constituer, puis à faire relire).
- Le schéma exact des recettes et des étapes, l'algorithme de regroupement du déroulé, la stratégie de nouvel essai de l'IA, le choix du modèle.
- La technique du relais d'import (hébergeur gratuit, protections contre l'usage détourné) et un pas-à-pas d'installation simple pour l'utilisateur.
- Le détail des interactions (remplacement d'un repas, décongélation), dans l'esprit des maquettes.

## 8. Décisions de Claude à vérifier par l'utilisateur

- Quatre tranches d'âge : 6-8, 9-12, 12-24, 24-36 mois.
- Midi complet, soir plus léger, un fruit à chaque repas.
- Au plus deux repas identiques par semaine ; aucune recette des 4 dernières semaines.
- Frigo les premiers jours, congélateur ensuite, avec rappel de décongélation.
- Vignettes des recettes générées composées d'icônes.
- Hors saison exclu, avec repli sur des légumes surgelés nature (signalés) seulement si la réserve de saison est insuffisante ; jamais de conserves.
- Un repas = un plat + un fruit (composant distinct dans la liste de courses et le déroulé).
- Bibliothèque vide au départ, référentiel de 100 à 150 aliments, tables officielles provisoires à faire relire.
- Ingrédient importé sans correspondance : aliment le plus proche proposé, sinon recette refusée avec explication.
- Clé d'accès à l'IA stockée sur le téléphone, hors export.
