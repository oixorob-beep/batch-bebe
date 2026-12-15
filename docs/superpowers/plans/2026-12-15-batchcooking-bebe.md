# Batchcooking bébé : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Une application web installable (PWA) qui propose 12 repas de saison adaptés à l'âge de bébé, la liste de courses, et le déroulé d'une session de batchcooking le dimanche.

**Architecture:** La logique métier (règles, composition de la semaine, courses, déroulé) est du code TypeScript déterministe et testé, sans dépendance à l'interface. L'IA (API Claude appelée depuis le navigateur) ne produit que des recettes structurées, toujours revalidées par ce code. Un petit relais Cloudflare Worker récupère les pages web pour l'import. Les données restent dans IndexedDB.

**Tech Stack:** Node.js LTS, Vite, React, TypeScript, Tailwind CSS v4, shadcn/ui, lucide-react, vitest, @testing-library/react, fake-indexeddb, idb, zod, @anthropic-ai/sdk, vite-plugin-pwa, Cloudflare Workers (wrangler).

**Spec:** `docs/superpowers/specs/2026-12-15-batchcooking-bebe-design.md`

## Global Constraints

- Application personnelle, un seul utilisateur, en français, unités métriques, saisons de France métropolitaine.
- Usage sur téléphone ou tablette : zones tactiles d'au moins 44 px, contrastes lisibles, navigation clavier.
- Aucun serveur applicatif. Seul serveur autorisé : le relais d'import (une fonction qui récupère une page, sans rien stocker).
- Lecture d'une semaine déjà générée, de ses courses et de son déroulé : fonctionne hors connexion. Générer et importer exigent Internet.
- Quatre onglets : Semaine, Courses, Batch, Réglages.
- Quatre tranches d'âge : `6-8`, `9-12`, `12-24`, `24-36` mois.
- 12 repas par semaine (lundi à samedi, `midi` et `soir`) ; chaque repas = un plat + un fruit.
- Au plus 2 repas identiques par semaine ; aucune recette des 4 dernières semaines.
- Légumes et fruits hors saison exclus ; repli seulement sur des légumes surgelés nature signalés `surgelé` ; jamais de conserves.
- Aucun chiffre médical inventé : chaque table de `src/data/` porte un champ `source` (URL Santé publique France / PNNS) et le drapeau `provisional: true` tant qu'elle n'a pas été relue par le pédiatre.
- La clé d'accès à l'IA reste dans IndexedDB et n'est jamais incluse dans l'export.
- Palette (variables CSS) : fond `#FBF6EE`, vert sauge `#3F7A55`, abricot `#F4B26B`, pêche `#F2C9BC`, encre `#2B3A2F`, texte secondaire `#5F6F63`, carte `#FFFFFF`, bordure `#EFE6D8` ; textures `lisse` `#E3F0E6`/`#2F6B45`, `ecrase` `#FCEBD2`/`#8A5314`, `morceaux` `#F9DDD3`/`#8F3F26` ; police Nunito ; coins 16 px.
- La page Réglages indique que l'application est une aide et non un avis médical.
- Modèle d'IA par défaut : `claude-sonnet-5-5` (réglable dans Réglages).

## Review Focus

1. **Génération hors connexion ou sans clé** : message clair dans l'écran Semaine, aucune exception, aucune semaine enregistrée (Task 12).
2. **Page importée sans données de recette** : l'import répond `no-recipe-data` et l'écran propose le copier-coller (Task 10).
3. **Semaine impossible à compléter** (hiver, 6-8 mois, bibliothèque vide) : `WeekIncompleteError` avec le nombre de repas manquants, et rien n'est enregistré (Tasks 4 et 12).
4. **Semaine à cheval sur deux mois** (lundi 28 déc.) : la saison est celle du mois du lundi, de façon documentée et testée (Task 3).
5. **Fichier de sauvegarde invalide ou tronqué** : l'import le refuse et laisse les données intactes (Task 7).

---

## File Structure

```
package.json  vite.config.ts  tsconfig.json  components.json  index.html
src/main.tsx  src/App.tsx  src/styles/theme.css  src/test/setup.ts
src/domain/types.ts        types partagés
src/domain/ages.ts         tranches d'âge
src/domain/season.ts       saison, surgelé, lundi de planification
src/domain/validate.ts     contrôle déterministe d'une recette
src/domain/planner.ts      composition de la semaine
src/domain/storage.ts      frigo/congélateur, rappel de décongélation
src/domain/shopping.ts     liste de courses
src/domain/batch.ts        déroulé de la session
src/data/foods.ts  pairings.ts  portions.ts  sources.ts
src/db/db.ts  backup.ts    IndexedDB, export, import
src/ai/client.ts  generate.ts
src/import/relayClient.ts  extract.ts  importRecipe.ts
src/ui/services.tsx        contexte des services (db, ia, relais, horloge)
src/ui/visuals.tsx         pictogrammes, vignettes
src/ui/screens/WeekScreen.tsx  ShoppingScreen.tsx  BatchScreen.tsx  SettingsScreen.tsx
relay/src/index.ts  relay/wrangler.toml  relay/README.md
```

Les tests vivent à côté du code (`*.test.ts(x)`).

---

### Task 1: Environnement et squelette

**Files:**
- Create: tout le squelette ci-dessus (config, `src/main.tsx`, `src/App.tsx`, `src/styles/theme.css`, `src/test/setup.ts`)
- Test: `src/App.test.tsx`

**Interfaces:**
- Produces: `App` (composant par défaut) affichant la barre d'onglets ; `theme.css` expose les variables de la palette ; script `npm test` (vitest).

- [ ] **Step 1: Installer Node.js LTS** (absent de la machine) : `winget install OpenJS.NodeJS.LTS`, rouvrir le terminal, vérifier `node -v` et `npm -v`.
- [ ] **Step 2: `git init`** à la racine du projet ; `.gitignore` avec `node_modules`, `dist`, `.superpowers`, `.wrangler`.
- [ ] **Step 3: Écrire le test qui échoue** dans `src/App.test.tsx` : `renders four tabs` (les libellés `Semaine`, `Courses`, `Batch`, `Réglages` sont présents) et `switches screen on tab click` (cliquer `Courses` affiche le titre `Liste de courses`).
- [ ] **Step 4: Créer le projet** : `npm create vite@latest . -- --template react-ts` (ignorer les fichiers existants), puis installer les dépendances de la Tech Stack ; configurer vitest (environnement `jsdom`, `src/test/setup.ts` importe `fake-indexeddb/auto` et `@testing-library/jest-dom`).
- [ ] **Step 5: Installer Tailwind v4 et shadcn/ui** (`npx shadcn@latest init`), ajouter `button`, `select`, `input`, `textarea`, `checkbox`, `dialog`.
- [ ] **Step 6: Implémenter `App`** avec les quatre onglets (écrans vides titrés `Vos 12 repas`, `Liste de courses`, `Session du dimanche`, `Réglages`) et `theme.css` (palette, Nunito, rayon 16 px, hauteur minimale de contrôle 44 px).
- [ ] **Step 7: Lancer** `npm test` : PASS.
- [ ] **Step 8: Commit** `scaffold app shell`.

---

### Task 2: Types du domaine et données de référence

**Files:**
- Create: `src/domain/types.ts`, `src/domain/ages.ts`, `src/data/foods.ts`, `src/data/pairings.ts`, `src/data/portions.ts`, `src/data/sources.ts`
- Test: `src/data/data.test.ts`

**Interfaces:**
- Produces (types, dans `types.ts`) :
  - `AgeBandId = '6-8'|'9-12'|'12-24'|'24-36'`; `Texture = 'lisse'|'ecrase'|'morceaux'`; `Slot = 'midi'|'soir'`; `Day = 'lundi'|'mardi'|'mercredi'|'jeudi'|'vendredi'|'samedi'`
  - `FoodCategory = 'legume'|'fruit'|'feculent'|'viande'|'poisson'|'oeuf'|'legumineuse'|'laitier'|'matiere-grasse'|'herbe-epice'|'autre'`; `Aisle = 'fruits-legumes'|'viandes-poissons'|'cremerie'|'epicerie'|'surgeles'`
  - `Food { id: string; name: string; category: FoodCategory; seasonMonths: number[] | 'all'; minAgeMonths: number; allergens: string[]; flavorFamily: string; aisle: Aisle; icon: string; pieceGrams?: number; neverAdded?: boolean; frozenAvailable?: boolean }`
  - `Operation = 'preparer'|'vapeur'|'four'|'casserole'|'poele'|'mixer'|'ecraser'|'refroidir'|'portionner'|'congeler'`
  - `RecipeStep { op: Operation; foodIds: string[]; minutes: number; note: string }`
  - `Recipe { id: string; title: string; origin: 'importee'|'generee'; sourceUrl?: string; mealSlot: Slot|'fruit'; minAgeMonths: number; maxAgeMonths: number; ingredients: { foodId: string; gramsPerPortion: number }[]; portions: number; textures: Partial<Record<AgeBandId, Texture>>; freezable: boolean; steps: RecipeStep[]; image?: { kind: 'photo'; imageId: string } | { kind: 'icons' } }`
  - `Meal { day: Day; slot: Slot; main: Recipe; fruit: Recipe; storage: 'frigo'|'congelateur' }`; `Week { mondayISO: string; band: AgeBandId; meals: Meal[]; checked: string[] }`
- Produces (données) : `AGE_BANDS: Record<AgeBandId, { label: string; minMonths: number; maxMonths: number; textures: Texture[] }>`, `FOODS: Food[]`, `PAIRINGS: { compatible: Record<string, string[]>; forbidden: [string, string][] }` (par `flavorFamily`), `PORTION_RANGES: Record<AgeBandId, Partial<Record<FoodCategory, { minG: number; maxG: number }>>>`, `DATA_STATUS: { provisional: boolean; tables: Record<'foods'|'pairings'|'portions'|'ages', { source: string; provisional: boolean }> }`.

- [ ] **Step 1: Écrire les tests qui échouent** dans `data.test.ts` : `food ids are unique`, `at least 100 foods`, `every food has a valid aisle and either 'all' or months 1-12`, `fruit and vegetable foods have an icon`, `salt and sugar are flagged neverAdded`, `every age band has portion ranges for legume, feculent, viande`, `every table has a non-empty source and provisional true`.
- [ ] **Step 2: Lancer** `npx vitest run src/data` : FAIL.
- [ ] **Step 3: Écrire `types.ts` et `ages.ts`** (textures provisoires : `6-8` lisse/ecrase ; `9-12` lisse/ecrase/morceaux ; `12-24` ecrase/morceaux ; `24-36` morceaux).
- [ ] **Step 4: Constituer `foods.ts` (100 à 150 aliments de saison en France), `pairings.ts`, `portions.ts`** en lisant les sources officielles sur le web (Santé publique France, PNNS 0-3 ans) ; renseigner `sources.ts` avec les URL consultées. Le miel a `minAgeMonths: 12` ; sel et sucre `neverAdded: true`.
- [ ] **Step 5: Lancer** `npx vitest run src/data` : PASS.
- [ ] **Step 6: Commit** `domain types and reference data`.

---

### Task 3: Saison et contrôle des recettes

**Files:**
- Create: `src/domain/season.ts`, `src/domain/validate.ts`
- Test: `src/domain/season.test.ts`, `src/domain/validate.test.ts`

**Interfaces:**
- Consumes: types et données de la Task 2.
- Produces :
  - `seasonMonthOf(mondayISO: string): number` (mois du lundi, 1 à 12) ; `planningMonday(now: Date): string` (dimanche → lendemain ; lundi à samedi → lundi suivant) ; `isInSeason(food: Food, month: number): boolean` ; `isFrozenSubstitute(food: Food, month: number): boolean` (hors saison et `frozenAvailable`) ; `seasonalHighlights(month: number, foods: Food[], count: number): Food[]`
  - `Violation { code: 'AGE_MIN'|'ALLERGEN'|'OUT_OF_SEASON'|'SALT_SUGAR'|'TEXTURE'|'PAIRING'|'QUANTITY'|'UNKNOWN_FOOD'; foodId?: string; message: string }`
  - `ValidationContext { band: AgeBandId; month: number; foods: Food[]; allowFrozen: boolean; excludedAllergens?: string[] }`
  - `validateRecipe(recipe: Recipe, ctx: ValidationContext): Violation[]` (liste vide = recette acceptée)

- [ ] **Step 1: Écrire les tests qui échouent** (aliments de test définis dans le fichier de test, indépendants des données réelles) :
  - `seasonMonthOf('2026-12-28') === 12`, `seasonMonthOf('2027-01-04') === 1` (cas lundi du mois suivant)
  - `planningMonday(new Date('2026-12-13'))` → `'2026-12-14'` ; `planningMonday(new Date('2026-12-14'))` → `'2026-12-21'` ; `planningMonday(new Date('2026-12-15'))` → `'2026-12-21'`
  - `rejects carrot with chocolate` : code `PAIRING` ; `rejects honey at band 6-8` : `AGE_MIN` ; `rejects added salt` : `SALT_SUGAR` ; `rejects an out-of-season vegetable` : `OUT_OF_SEASON` ; `accepts the same vegetable when allowFrozen and frozenAvailable` ; `rejects 400 g of carrot per portion at 6-8` : `QUANTITY` ; `rejects a texture not allowed for the band` : `TEXTURE` ; `rejects an unknown foodId` : `UNKNOWN_FOOD` ; `accepts a valid recipe` : `[]`.
- [ ] **Step 2: Lancer** `npx vitest run src/domain` : FAIL.
- [ ] **Step 3: Implémenter `season.ts`**, puis **`validate.ts`** (toutes les violations sont collectées, pas seulement la première ; association vérifiée par familles de goûts de `PAIRINGS` et paires interdites).
- [ ] **Step 4: Lancer** `npx vitest run src/domain` : PASS.
- [ ] **Step 5: Commit** `season and recipe validation`.

---

### Task 4: Composition de la semaine et stockage

**Files:**
- Create: `src/domain/storage.ts`, `src/domain/planner.ts`
- Test: `src/domain/storage.test.ts`, `src/domain/planner.test.ts`

**Interfaces:**
- Consumes: `validateRecipe`, `ValidationContext`, `seasonMonthOf`, `AGE_BANDS`.
- Produces :
  - `storage.ts` : `FRIDGE_MAX_HOURS = 48` (provisoire, source dans `sources.ts`) ; `assignStorage(day: Day, slot: Slot): 'frigo'|'congelateur'` (session le dimanche à 14 h ; midi 12 h, soir 19 h) ; `defrostPlan(meals: Meal[]): { day: Day; items: string[] }[]` (jour où sortir les plats du congélateur : la veille)
  - `GenerationRequest { band: AgeBandId; month: number; slot: Slot|'fruit'; preferTexture?: Texture; preferProtein?: FoodCategory; avoidTitles: string[]; allowFrozen: boolean }`
  - `RecipeGenerator = (req: GenerationRequest) => Promise<Recipe>`
  - `ComposeInput { mondayISO: string; band: AgeBandId; library: Recipe[]; history: string[]; foods: Food[]; generator: RecipeGenerator; rng?: () => number }` (`history` = ids des recettes des 4 dernières semaines)
  - `class WeekIncompleteError extends Error { missing: number; reasons: string[] }`
  - `GENERATION_CONCURRENCY = 4` ; `composeWeek(input: ComposeInput): Promise<Week>` ; `replaceMeal(week: Week, index: number, input: ComposeInput): Promise<Week>`

- [ ] **Step 1: Écrire les tests qui échouent.** Stockage : `Monday midi, Monday soir and Tuesday midi go to the fridge`, `Tuesday soir onward go to the freezer`, `defrost plan lists freezer meals the day before`. Planner (avec un faux `generator`) : `returns 12 meals Monday to Saturday midi and soir`, `prefers library recipes that pass validation`, `never reuses a recipe id from history`, `uses a recipe at most twice`, `has at least 2 distinct textures when the band allows it`, `has at least 3 distinct protein categories at midi`, `each meal has a fruit recipe`, `generator calls never exceed concurrency 4`, `retries with allowFrozen true when the first pass cannot fill the week`, `throws WeekIncompleteError with the missing count when generation keeps failing`, `uses the month of the Monday for seasonality` (lundi 28 déc.), `replaceMeal changes only the chosen meal`.
- [ ] **Step 2: Lancer** `npx vitest run src/domain` : FAIL.
- [ ] **Step 3: Implémenter `storage.ts`**, puis `planner.ts` : 1) piocher dans la bibliothèque (recettes valides, créneau, hors historique, au plus 2 occurrences), 2) compléter par `generator` pour les repas restants avec `preferTexture`/`preferProtein` selon ce qui manque, 3) seconde passe avec `allowFrozen: true` si la première échoue, 4) attribuer `storage`. `PROTEIN_MIN_DISTINCT = 3` est une constante provisoire sourcée dans `sources.ts`.
- [ ] **Step 4: Lancer** `npx vitest run src/domain` : PASS.
- [ ] **Step 5: Commit** `week planner and storage`.

---

### Task 5: Liste de courses

**Files:**
- Create: `src/domain/shopping.ts`
- Test: `src/domain/shopping.test.ts`

**Interfaces:**
- Consumes: `Week`, `Food`, `isFrozenSubstitute`, `seasonMonthOf`.
- Produces: `ShoppingItem { foodId: string; name: string; grams: number; pieces?: number; frozen: boolean }` ; `ShoppingGroup { aisle: Aisle; label: string; items: ShoppingItem[] }` ; `buildShoppingList(week: Week, foods: Food[]): ShoppingGroup[]` ; `shoppingToText(groups: ShoppingGroup[]): string`.

- [ ] **Step 1: Écrire les tests qui échouent** : `sums quantities of the same food across recipes`, `counts the fruit recipes of each meal`, `groups by aisle in the order fruits-legumes, viandes-poissons, cremerie, epicerie, surgeles`, `rounds each quantity up to the next 10 g`, `gives pieces when the food has pieceGrams` (ex. 4 poires), `marks out-of-season frozen substitutes as frozen and files them under surgeles`, `shoppingToText prints one line per item under its aisle label`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** `buildShoppingList` (grammes par portion × nombre de repas utilisant la recette ; chaque repas consomme une portion du plat et une du fruit) et `shoppingToText`.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `shopping list`.

---

### Task 6: Déroulé de la session du dimanche

**Files:**
- Create: `src/domain/batch.ts`
- Test: `src/domain/batch.test.ts`

**Interfaces:**
- Consumes: `Week`, `Operation`.
- Produces: `MealRef { day: Day; slot: Slot }` ; `BatchStep { id: string; op: Operation; title: string; minutes: number; items: { foodId: string; grams: number }[]; serves: MealRef[]; notes: string[] }` ; `buildBatchSequence(week: Week): { steps: BatchStep[]; totalMinutes: number }` ; `OPERATION_ORDER: Operation[]` = `preparer, four, vapeur, casserole, poele, mixer, ecraser, refroidir, portionner, congeler`.

- [ ] **Step 1: Écrire les tests qui échouent** : `creates one step per operation present, in OPERATION_ORDER`, `merges all steam steps of the week into one step`, `step minutes is the longest member`, `totalMinutes is the sum of step minutes`, `serves lists every meal whose recipes use the step`, `items add up grams across meals`, `step ids are stable between two calls`, `a week with no oven step has no oven step`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** : regrouper les étapes des recettes (plat et fruit) de tous les repas par `op`, appliquer l'ordre, calculer `serves` et `items` ; titres français par opération (« Cuire à la vapeur », « Mixer », etc.) dans un tableau `OPERATION_TITLES`.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `batch sequence`.

---

### Task 7: Stockage local, sauvegarde et réglages

**Files:**
- Create: `src/db/db.ts`, `src/db/backup.ts`
- Test: `src/db/db.test.ts`, `src/db/backup.test.ts`

**Interfaces:**
- Consumes: types de la Task 2.
- Produces :
  - `Settings { band: AgeBandId; apiKey: string | null; relayUrl: string | null; model: string }` (défauts : `9-12`, `null`, `null`, `claude-sonnet-5-5`)
  - `openDb(name?: string): Promise<Db>` avec `Db.recipes: { all(): Promise<Recipe[]>; put(r: Recipe): Promise<void>; remove(id: string): Promise<void> }`, `Db.weeks: { put(w: Week): Promise<void>; get(mondayISO: string): Promise<Week | undefined>; recentRecipeIds(beforeISO: string, weeks: number): Promise<string[]> }`, `Db.settings: { get(): Promise<Settings>; set(patch: Partial<Settings>): Promise<void> }`, `Db.images: { put(id: string, blob: Blob): Promise<void>; get(id: string): Promise<Blob | undefined> }`
  - `exportData(db: Db): Promise<string>` (JSON, sans `apiKey`) ; `importData(db: Db, json: string): Promise<void>` ; `class BackupError extends Error`

- [ ] **Step 1: Écrire les tests qui échouent** : `settings default values`, `week round-trip`, `recentRecipeIds returns ids from the 4 previous weeks only`, `export does not contain the api key`, `export then import into a fresh db restores recipes, weeks and images`, `import rejects invalid JSON with BackupError and leaves existing data untouched`, `import rejects a file with a missing field and leaves existing data untouched`, `import is all-or-nothing when one record is invalid`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** `db.ts` avec `idb` et `backup.ts` : valider tout le fichier avec un schéma zod avant d'écrire, puis écrire dans une seule transaction.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `local storage and backup`.

---

### Task 8: Client IA et génération de recettes

**Files:**
- Create: `src/ai/client.ts`, `src/ai/generate.ts`
- Test: `src/ai/client.test.ts`, `src/ai/generate.test.ts`

**Interfaces:**
- Consumes: `GenerationRequest`, `validateRecipe`, `ValidationContext`, `FOODS`, `PAIRINGS`, `Recipe`.
- Produces :
  - `class AiError extends Error { kind: 'no-key'|'offline'|'api' }`
  - `AiClient { callTool<T>(args: { system: string; user: string; toolName: string; jsonSchema: object; schema: ZodType<T> }): Promise<T> }`
  - `createAiClient(opts: { apiKey: string | null; model: string; fetchImpl?: typeof fetch }): AiClient`
  - `RecipeDraft` (schéma zod : `Recipe` sans `id`, `origin`, `image`) ; `class GenerationFailedError extends Error { violations: Violation[] }`
  - `generateRecipe(ai: AiClient, req: GenerationRequest, ctx: ValidationContext, maxAttempts?: number): Promise<Recipe>` (3 essais par défaut) ; `makeGenerator(ai: AiClient, base: Omit<ValidationContext,'allowFrozen'>): RecipeGenerator`

- [ ] **Step 1: Écrire les tests qui échouent.** Client : `throws AiError no-key without a key`, `throws AiError offline when fetch rejects`, `sends the anthropic-dangerous-direct-browser-access header, x-api-key and a forced tool_choice`, `returns the tool input parsed by the zod schema`. Génération (faux `AiClient`) : `returns a valid recipe on the first attempt`, `feeds the violations back into the second attempt prompt`, `throws GenerationFailedError after maxAttempts invalid drafts`, `prompt lists only foods allowed for the band and season`, `generated recipe has origin generee and a fresh id`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter `client.ts`** avec `@anthropic-ai/sdk` (`dangerouslyAllowBrowser: true`) ou `fetch` direct, appel forcé d'un outil unique, validation par le schéma zod ; **`generate.ts`** : l'invite ne contient que les aliments du référentiel autorisés pour l'âge et la saison, et leurs familles compatibles ; chaque brouillon passe par `validateRecipe`.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `ai client and recipe generation`.

---

### Task 9: Relais d'import

**Files:**
- Create: `relay/src/index.ts`, `relay/wrangler.toml`, `relay/README.md`, `relay/package.json`
- Test: `relay/src/index.test.ts`

**Interfaces:**
- Produces: `handleRequest(req: Request, env: { ALLOWED_ORIGIN: string }, fetchImpl?: typeof fetch): Promise<Response>` ; requête `GET ?url=<adresse>&mode=html|image` ; réponse `html` : JSON `{ html: string; finalUrl: string }` ; réponse `image` : octets avec le type `image/*` ; en-têtes CORS limités à `ALLOWED_ORIGIN`.

- [ ] **Step 1: Écrire les tests qui échouent** : `rejects a request whose Origin is not ALLOWED_ORIGIN (403)`, `rejects non-http(s) schemes (400)`, `rejects localhost, 127.0.0.1, 10.x, 192.168.x, 172.16-31.x, 169.254.x, [::1] and .local/.internal hosts (400)`, `revalidates the host on each redirect and stops after 3 hops`, `rejects non-html responses in html mode`, `rejects responses over 2 MB`, `returns html and finalUrl as JSON with the CORS header`, `image mode only accepts image content types`, `answers OPTIONS preflight`.
- [ ] **Step 2: Lancer** `cd relay; npx vitest run` : FAIL.
- [ ] **Step 3: Implémenter `handleRequest`** et le point d'entrée Worker ; rédiger `README.md` : pas-à-pas pour créer un compte Cloudflare gratuit, `npx wrangler login`, définir `ALLOWED_ORIGIN` (adresse de l'application), `npx wrangler deploy`, puis coller l'adresse du relais dans Réglages.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `import relay worker`.
- [ ] **Step 6: Action de l'utilisateur** (hors code) : créer le compte et déployer le relais avec le README. Les tests d'intégration réelle de l'import (Task 10, étape finale) en dépendent.

---

### Task 10: Import d'une recette

**Files:**
- Create: `src/import/relayClient.ts`, `src/import/extract.ts`, `src/import/importRecipe.ts`
- Test: `src/import/extract.test.ts`, `src/import/importRecipe.test.ts`, `src/import/fixtures/*.html`

**Interfaces:**
- Consumes: `AiClient`, `validateRecipe`, `RecipeDraft`, `Recipe`, `Db`.
- Produces :
  - `fetchPage(relayUrl: string, pageUrl: string, fetchImpl?: typeof fetch): Promise<{ html: string; finalUrl: string }>` ; `fetchImage(relayUrl: string, imageUrl: string, fetchImpl?: typeof fetch): Promise<Blob>`
  - `RawRecipe { title: string; ingredients: string[]; steps: string[]; imageUrl?: string; yield?: number }` ; `extractRecipeFromHtml(html: string): RawRecipe | null` (lit le JSON-LD `schema.org/Recipe`, y compris dans `@graph`)
  - `ImportInput = { kind: 'html'; html: string; url: string } | { kind: 'text'; text: string }`
  - `ImportResult = { ok: true; recipe: Recipe; adaptations: string[] } | { ok: false; reason: 'no-recipe-data' | 'unmapped-ingredient' | 'violations'; unmapped?: string[]; violations?: Violation[] }`
  - `importRecipe(ai: AiClient, input: ImportInput, ctx: ValidationContext): Promise<ImportResult>`

- [ ] **Step 1: Écrire les tests qui échouent.** Extraction (fixtures HTML) : `reads a recipe from JSON-LD`, `reads a recipe nested in @graph`, `reads HowToStep instructions`, `returns null when the page has no recipe data`. Import (faux `AiClient`) : `maps ingredients to referential foods`, `replaces an unmapped ingredient by the closest food and lists it in adaptations`, `rejects with unmapped-ingredient when no close food exists`, `drops added salt and sugar and lists them in adaptations`, `returns violations when the recipe still fails validation`, `returns no-recipe-data for html without recipe data` , `accepts pasted text as input`, `imported recipe has origin importee and keeps sourceUrl`. Client : `fetchPage calls the relay with the encoded url`, `fetchPage throws on a non-200 answer`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** les trois fichiers ; l'IA structure la recette (`RecipeDraft` plus, par ingrédient source, `foodId | null` et `closestFoodId | null`) ; le code vérifie que les identifiants existent, retire les aliments `neverAdded`, puis lance `validateRecipe`.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Vérification réelle** (après la Task 9 déployée) : importer une page de recette de bébé depuis Réglages, attendue acceptée ou refusée avec une raison lisible.
- [ ] **Step 6: Commit** `recipe import`.

---

### Task 11: Visuels

**Files:**
- Create: `src/ui/visuals.tsx`
- Test: `src/ui/visuals.test.tsx`

**Interfaces:**
- Consumes: `Operation`, `Recipe`, `Food`, `Db.images`.
- Produces: `PICTOGRAMS: Record<Operation, { label: string; icon: LucideIcon; bg: string; fg: string }>` ; `iconFor(name: string): LucideIcon` (icône neutre si le nom est inconnu) ; `RecipeThumb(props: { recipe: Recipe; foods: Food[]; size?: number }): JSX.Element` (photo si `image.kind === 'photo'`, sinon deux à trois icônes d'aliments sur fond pastel de la catégorie principale) ; `TextureChip(props: { texture: Texture }): JSX.Element` (couleurs de la palette).

- [ ] **Step 1: Écrire les tests qui échouent** : `every operation has a pictogram`, `iconFor falls back for an unknown name`, `RecipeThumb shows an img when the recipe has a photo`, `RecipeThumb shows at most 3 ingredient icons otherwise`, `TextureChip renders the French label for each texture`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** avec `lucide-react`.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `visuals`.

---

### Task 12: Écran Semaine

**Files:**
- Create: `src/ui/services.tsx`, `src/ui/screens/WeekScreen.tsx`
- Modify: `src/App.tsx`
- Test: `src/ui/screens/WeekScreen.test.tsx`

**Interfaces:**
- Consumes: `composeWeek`, `replaceMeal`, `makeGenerator`, `createAiClient`, `Db`, `seasonalHighlights`, `planningMonday`, `RecipeThumb`, `TextureChip`.
- Produces: `Services { db: Db; now: () => Date; foods: Food[] }` et `ServicesProvider` / `useServices()` ; `WeekScreen(props: { onStartSession: () => void }): JSX.Element`.

- [ ] **Step 1: Écrire les tests qui échouent** (services factices) : `shows the saved week for the planning Monday`, `shows seasonal highlights`, `changing the age band asks to regenerate the week`, `Autre proposition regenerates and saves the week`, `Remplacer on a meal replaces only that meal`, `shows "Ajoutez votre clé dans Réglages" and saves nothing when no api key`, `shows an offline message and saves nothing when the ai call fails offline`, `shows the missing meal count and saves nothing on WeekIncompleteError`, `Lancer la session du dimanche calls onStartSession`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** l'écran d'après la maquette validée (titre « Vos 12 repas », sélecteur d'âge, pastilles de saison, cartes jour avec vignette, titre et texture, deux boutons) ; l'état de chargement pendant la génération est visible.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `week screen`.

---

### Task 13: Écran Courses

**Files:**
- Create: `src/ui/screens/ShoppingScreen.tsx`
- Test: `src/ui/screens/ShoppingScreen.test.tsx`

**Interfaces:**
- Consumes: `buildShoppingList`, `shoppingToText`, `useServices`, `Week.checked`.
- Produces: `ShoppingScreen(): JSX.Element`.

- [ ] **Step 1: Écrire les tests qui échouent** : `groups items by aisle`, `checking an item persists it in week.checked`, `progress shows N sur M`, `copy button writes shoppingToText to the clipboard`, `shows an empty state inviting to generate a week when none exists`, `frozen items show a surgelé label`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** d'après la maquette (barre de progression, groupes en cartes, lignes d'au moins 44 px, bouton « Copier la liste »).
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `shopping screen`.

---

### Task 14: Écran Batch

**Files:**
- Create: `src/ui/screens/BatchScreen.tsx`
- Test: `src/ui/screens/BatchScreen.test.tsx`

**Interfaces:**
- Consumes: `buildBatchSequence`, `PICTOGRAMS`, `useServices`, `defrostPlan`.
- Produces: `BatchScreen(): JSX.Element`.

- [ ] **Step 1: Écrire les tests qui échouent** : `shows "Étape 1 sur N" and the step title`, `next and previous move between steps`, `shows minutes, items and the meals served`, `the segmented progress bar has N segments`, `requests a screen wake lock on mount and releases it on unmount`, `still works when navigator.wakeLock is missing`, `last step offers the defrost reminders`, `shows an empty state when there is no week`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** d'après la maquette (barre de segments, grande carte illustrée avec pictogramme, texte, durée, pastilles des repas servis, boutons précédent et suivant).
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `batch screen`.

---

### Task 15: Écran Réglages

**Files:**
- Create: `src/ui/screens/SettingsScreen.tsx`
- Test: `src/ui/screens/SettingsScreen.test.tsx`

**Interfaces:**
- Consumes: `Db.settings`, `exportData`, `importData`, `BackupError`, `fetchPage`, `fetchImage`, `importRecipe`, `createAiClient`.
- Produces: `SettingsScreen(): JSX.Element`.

- [ ] **Step 1: Écrire les tests qui échouent** : `saves the age band`, `the api key field is a password field and is saved`, `shows the medical disclaimer`, `export downloads a file without the api key`, `importing an invalid backup shows an error and keeps data`, `importing a recipe by url shows its adaptations and asks for confirmation before saving`, `no-recipe-data offers the paste-text fallback`, `unmapped-ingredient shows the ingredient name and does not save`, `a confirmed import saves the recipe and its photo`.
- [ ] **Step 2: Lancer** : FAIL.
- [ ] **Step 3: Implémenter** : tranche d'âge, clé IA, adresse du relais, modèle, import par adresse (aperçu puis confirmation), zone de copier-coller, export et import de sauvegarde, mention médicale.
- [ ] **Step 4: Lancer** : PASS.
- [ ] **Step 5: Commit** `settings screen`.

---

### Task 16: PWA et vérification finale

**Files:**
- Modify: `vite.config.ts`, `index.html`
- Create: `public/icons/*` (icônes 192 et 512 px), `docs/QA.md`
- Test: `src/pwa.test.ts`

**Interfaces:**
- Produces: manifeste (nom « Batch bébé », `theme_color` `#3F7A55`, `background_color` `#FBF6EE`, `display: standalone`, `lang: fr`) et précache de l'application.

- [ ] **Step 1: Écrire le test qui échoue** `src/pwa.test.ts` : le manifeste généré contient le nom, la couleur et deux icônes ; `service worker precaches index.html and the app bundle`.
- [ ] **Step 2: Configurer `vite-plugin-pwa`** (stratégie `generateSW`, précache de l'application ; les appels à l'API et au relais ne sont jamais mis en cache).
- [ ] **Step 3: Lancer** `npm run build; npx vitest run` : tout PASS, `dist/manifest.webmanifest` présent.
- [ ] **Step 4: Rédiger `docs/QA.md`** : liste de contrôle manuelle sur téléphone : installation sur l'écran d'accueil, génération d'une semaine, lecture hors connexion, copie de la liste, déroulé avec écran allumé, import d'une recette par le relais, export puis import d'une sauvegarde.
- [ ] **Step 5: Exécuter la liste avec l'utilisateur** et noter les écarts.
- [ ] **Step 6: Commit** `pwa and manual qa checklist`.
