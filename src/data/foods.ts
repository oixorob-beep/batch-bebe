import type { Aisle, Food, FoodCategory } from '../domain/types'

/**
 * Référentiel d'aliments de saison en France métropolitaine.
 *
 * Table provisional: true (voir sources.ts), à faire relire par le pédiatre.
 * - Saisons : calendrier courant des fruits et légumes de France métropolitaine ; 'all' = disponible toute
 *   l'année (conservation, import, produit non périssable).
 * - minAgeMonths : 6 par défaut (début de la diversification du programme de l'application). Seul le miel (12)
 *   vient d'une consigne explicite. Les autres âges supérieurs à 6 (petits morceaux durs, mollusques,
 *   crustacés...) sont des choix prudents à confirmer.
 * - Exclus volontairement (sante.fr) : poissons à PCB ou méthylmercure (anguille, carpe, silure, espadon,
 *   requin...), charcuterie, abats, fromages au lait cru, huiles de tournesol/maïs/arachide crues,
 *   poivre et piment.
 * - chokingRisk // à confirmer par le pédiatre : risque d'étouffement selon la forme ('rond' : petit fruit/graine ronde ; 'dur-cru' : dur à l'état
 *   cru ; 'sec' : fruit sec collant). Listes provisoires, à confirmer par le pédiatre ; appliquées par validateRecipe
 *   (CHOKING). Un aliment `rond` ou `sec` n'est permis qu'en texture lisse ou écrasée ; un `dur-cru` en morceaux
 *   doit être cuit.
 * - pieceGrams : poids moyen d'une pièce (conversion culinaire), sauf l'oeuf (50 g, sante.fr).
 */

type Opts = Partial<
  Pick<Food, 'allergens' | 'pieceGrams' | 'neverAdded' | 'frozenAvailable' | 'chokingRisk'>
>

/** Mois consécutifs de `from` à `to`, en passant par décembre si besoin (ex. span(10, 3) = oct. à mars). */
const span = (from: number, to: number): number[] => {
  const out: number[] = []
  for (let m = from; ; m = (m % 12) + 1) {
    out.push(m)
    if (m === to) break
  }
  return out
}

const food = (
  id: string,
  name: string,
  category: FoodCategory,
  seasonMonths: number[] | 'all',
  minAgeMonths: number,
  aisle: Aisle,
  icon: string,
  flavorFamily: string,
  opts: Opts = {},
): Food => ({
  id,
  name,
  category,
  seasonMonths,
  minAgeMonths,
  allergens: opts.allergens ?? [],
  flavorFamily,
  aisle,
  icon,
  ...(opts.pieceGrams !== undefined && { pieceGrams: opts.pieceGrams }),
  ...(opts.neverAdded && { neverAdded: true }),
  ...(opts.frozenAvailable && { frozenAvailable: true }),
  ...(opts.chokingRisk && { chokingRisk: opts.chokingRisk }),
})

const FV: Aisle = 'fruits-legumes'
const VP: Aisle = 'viandes-poissons'
const CR: Aisle = 'cremerie'
const EP: Aisle = 'epicerie'
const FROZEN = { frozenAvailable: true }

export const FOODS: Food[] = [
  // Légumes
  food('carotte', 'Carotte', 'legume', 'all', 6, FV, 'Carrot', 'legume-doux', { pieceGrams: 80, ...FROZEN, chokingRisk: 'dur-cru' }),
  food('courgette', 'Courgette', 'legume', span(6, 9), 6, FV, 'LeafyGreen', 'legume-doux', { pieceGrams: 250, ...FROZEN }),
  food('concombre', 'Concombre', 'legume', span(5, 9), 12, FV, 'LeafyGreen', 'legume-doux', { pieceGrams: 300, chokingRisk: 'dur-cru' }), // cru : morceaux, à confirmer
  food('haricot-vert', 'Haricot vert', 'legume', span(6, 10), 6, FV, 'Bean', 'legume-vert', FROZEN),
  food('petit-pois', 'Petit pois', 'legume', span(5, 7), 6, FV, 'Bean', 'legume-vert', FROZEN),
  food('feve', 'Fève', 'legume', span(5, 6), 12, FV, 'Bean', 'legume-vert'), // à confirmer
  food('epinard', 'Épinard', 'legume', [3, 4, 5, 6, 9, 10, 11], 6, FV, 'Leaf', 'legume-vert', FROZEN),
  food('blette', 'Blette', 'legume', span(6, 11), 6, FV, 'Leaf', 'legume-vert'),
  food('brocoli', 'Brocoli', 'legume', [1, 2, 3, 5, 6, 9, 10, 11, 12], 6, FV, 'Sprout', 'chou', { ...FROZEN, chokingRisk: 'dur-cru' }),
  food('chou-fleur', 'Chou-fleur', 'legume', span(9, 5), 6, FV, 'Sprout', 'chou', { ...FROZEN, chokingRisk: 'dur-cru' }),
  food('chou-vert', 'Chou vert', 'legume', span(10, 3), 6, FV, 'Sprout', 'chou', { chokingRisk: 'dur-cru' }),
  food('chou-de-bruxelles', 'Chou de Bruxelles', 'legume', span(10, 2), 6, FV, 'Sprout', 'chou', { ...FROZEN, chokingRisk: 'dur-cru' }),
  food('potiron', 'Potiron', 'legume', span(9, 12), 6, FV, 'Vegan', 'legume-sucre', { pieceGrams: 1500, ...FROZEN }),
  food('potimarron', 'Potimarron', 'legume', span(9, 12), 6, FV, 'Vegan', 'legume-sucre', { pieceGrams: 1000 }),
  food('butternut', 'Courge butternut', 'legume', span(9, 1), 6, FV, 'Vegan', 'legume-sucre', { pieceGrams: 1000, ...FROZEN }),
  food('patate-douce', 'Patate douce', 'legume', span(9, 3), 6, FV, 'Carrot', 'legume-sucre', { pieceGrams: 250 }),
  food('mais-doux', 'Maïs doux', 'legume', span(7, 10), 12, FV, 'Wheat', 'legume-sucre', { ...FROZEN, chokingRisk: 'rond' }), // grains entiers : à confirmer
  food('poireau', 'Poireau', 'legume', span(9, 4), 6, FV, 'Salad', 'allium', { pieceGrams: 150, ...FROZEN }),
  food('oignon', 'Oignon', 'legume', 'all', 6, FV, 'Circle', 'allium', { pieceGrams: 100 }),
  food('echalote', 'Échalote', 'herbe-epice', 'all', 6, FV, 'Circle', 'allium', { pieceGrams: 30 }),
  food('ail', 'Ail', 'herbe-epice', 'all', 6, FV, 'Circle', 'allium', { pieceGrams: 5 }),
  food('tomate', 'Tomate', 'legume', span(6, 9), 6, FV, 'Cherry', 'solanacee', { pieceGrams: 120 }),
  food('aubergine', 'Aubergine', 'legume', span(7, 9), 6, FV, 'Vegan', 'solanacee', { pieceGrams: 300 }),
  food('poivron', 'Poivron', 'legume', span(7, 10), 9, FV, 'Vegan', 'solanacee', { pieceGrams: 180, ...FROZEN }), // à confirmer
  food('betterave', 'Betterave cuite', 'legume', 'all', 6, FV, 'Circle', 'racine', { pieceGrams: 100 }),
  food('navet', 'Navet', 'legume', span(10, 6), 6, FV, 'Circle', 'racine', { pieceGrams: 150 }),
  food('celeri-rave', 'Céleri-rave', 'legume', span(10, 3), 6, FV, 'Circle', 'racine', { allergens: ['celeri'], pieceGrams: 600 }),
  food('celeri-branche', 'Céleri branche', 'legume', span(7, 11), 6, FV, 'LeafyGreen', 'racine', { allergens: ['celeri'], chokingRisk: 'dur-cru' }),
  food('panais', 'Panais', 'legume', span(10, 3), 6, FV, 'Carrot', 'racine', { pieceGrams: 150 }),
  food('topinambour', 'Topinambour', 'legume', span(10, 3), 6, FV, 'Carrot', 'racine', { pieceGrams: 80 }),
  food('radis', 'Radis rose', 'legume', span(4, 9), 12, FV, 'Circle', 'racine', { pieceGrams: 15, chokingRisk: 'rond' }), // cru : à confirmer
  food('fenouil', 'Fenouil', 'legume', [9, 10, 11, 12, 1, 2, 3, 4, 5, 6], 6, FV, 'Sprout', 'legume-doux', { pieceGrams: 250, chokingRisk: 'dur-cru' }),
  food('artichaut', 'Artichaut (fond)', 'legume', span(5, 10), 6, FV, 'Flower', 'legume-vert', { pieceGrams: 200 }),
  food('asperge', 'Asperge', 'legume', span(4, 6), 6, FV, 'Sprout', 'legume-vert', { pieceGrams: 25 }),
  food('endive', 'Endive', 'legume', span(11, 4), 6, FV, 'Salad', 'legume-vert', { pieceGrams: 100 }),
  food('mache', 'Mâche', 'legume', span(11, 3), 6, FV, 'Salad', 'legume-vert'),
  food('champignon', 'Champignon de Paris', 'legume', 'all', 12, FV, 'Circle', 'legume-doux', { pieceGrams: 20 }), // à confirmer

  // Fruits
  food('pomme', 'Pomme', 'fruit', [1, 2, 3, 4, 5, 8, 9, 10, 11, 12], 6, FV, 'Apple', 'fruit-doux', { pieceGrams: 150, chokingRisk: 'dur-cru' }),
  food('poire', 'Poire', 'fruit', [1, 2, 3, 4, 8, 9, 10, 11, 12], 6, FV, 'Apple', 'fruit-doux', { pieceGrams: 160, chokingRisk: 'dur-cru' }),
  food('coing', 'Coing', 'fruit', span(10, 12), 6, FV, 'Apple', 'fruit-doux', { pieceGrams: 300 }),
  food('banane', 'Banane', 'fruit', 'all', 6, FV, 'Banana', 'fruit-doux', { pieceGrams: 120 }),
  food('kaki', 'Kaki', 'fruit', span(10, 12), 6, FV, 'Apple', 'fruit-doux', { pieceGrams: 150 }),
  food('orange', 'Orange', 'fruit', span(11, 4), 6, FV, 'Citrus', 'fruit-acide', { pieceGrams: 200 }),
  food('clementine', 'Clémentine', 'fruit', span(11, 1), 6, FV, 'Citrus', 'fruit-acide', { pieceGrams: 70 }),
  food('mandarine', 'Mandarine', 'fruit', span(11, 2), 6, FV, 'Citrus', 'fruit-acide', { pieceGrams: 80 }),
  food('citron', 'Citron', 'fruit', 'all', 6, FV, 'Citrus', 'fruit-acide', { pieceGrams: 100 }),
  food('kiwi', 'Kiwi', 'fruit', span(11, 4), 6, FV, 'Citrus', 'fruit-acide', { pieceGrams: 80 }),
  food('fraise', 'Fraise', 'fruit', span(4, 7), 6, FV, 'Cherry', 'fruit-rouge', { pieceGrams: 20, ...FROZEN }),
  food('framboise', 'Framboise', 'fruit', span(6, 9), 6, FV, 'Cherry', 'fruit-rouge', FROZEN),
  food('myrtille', 'Myrtille', 'fruit', span(6, 9), 6, FV, 'Cherry', 'fruit-rouge', { ...FROZEN, chokingRisk: 'rond' }),
  food('mure', 'Mûre', 'fruit', span(8, 9), 6, FV, 'Cherry', 'fruit-rouge', FROZEN),
  food('cassis', 'Cassis', 'fruit', span(6, 8), 6, FV, 'Cherry', 'fruit-rouge', FROZEN),
  food('cerise', 'Cerise dénoyautée', 'fruit', span(5, 7), 12, FV, 'Cherry', 'fruit-rouge', { pieceGrams: 8, chokingRisk: 'rond' }), // noyau, étouffement : à confirmer
  food('abricot', 'Abricot', 'fruit', span(6, 8), 6, FV, 'Citrus', 'fruit-noyau', { pieceGrams: 45 }),
  food('peche', 'Pêche', 'fruit', span(6, 9), 6, FV, 'Apple', 'fruit-noyau', { pieceGrams: 150 }),
  food('nectarine', 'Nectarine', 'fruit', span(6, 9), 6, FV, 'Apple', 'fruit-noyau', { pieceGrams: 140 }),
  food('prune', 'Prune', 'fruit', span(7, 10), 6, FV, 'Cherry', 'fruit-noyau', { pieceGrams: 35 }),
  food('mirabelle', 'Mirabelle', 'fruit', span(8, 9), 6, FV, 'Cherry', 'fruit-noyau', { pieceGrams: 12, chokingRisk: 'rond' }),
  food('melon', 'Melon', 'fruit', span(6, 9), 6, FV, 'Citrus', 'fruit-melon', { pieceGrams: 600 }),
  food('raisin', 'Raisin (pelé, épépiné)', 'fruit', span(8, 10), 12, FV, 'Grape', 'fruit-doux', { chokingRisk: 'rond' }), // grains entiers : étouffement, à confirmer
  food('figue', 'Figue', 'fruit', span(8, 10), 6, FV, 'Apple', 'fruit-doux', { pieceGrams: 50 }),
  food('grenade', 'Grenade', 'fruit', span(10, 12), 12, FV, 'Cherry', 'fruit-acide', { pieceGrams: 250, chokingRisk: 'rond' }), // graines : à confirmer
  food('mangue', 'Mangue', 'fruit', 'all', 6, FV, 'Citrus', 'fruit-exotique', { pieceGrams: 300, ...FROZEN }),
  food('ananas', 'Ananas', 'fruit', 'all', 6, FV, 'Citrus', 'fruit-exotique', { pieceGrams: 900 }),
  food('papaye', 'Papaye', 'fruit', 'all', 6, FV, 'Citrus', 'fruit-exotique', { pieceGrams: 500 }),
  food('avocat', 'Avocat', 'fruit', 'all', 6, FV, 'Apple', 'fruit-exotique', { pieceGrams: 150 }),
  food('rhubarbe', 'Rhubarbe', 'fruit', span(4, 6), 6, FV, 'Leaf', 'fruit-acide'),
  food('datte', 'Datte dénoyautée', 'fruit', 'all', 12, EP, 'Cherry', 'fruit-doux', { pieceGrams: 8, chokingRisk: 'sec' }), // à confirmer
  food('pruneau', 'Pruneau', 'fruit', 'all', 9, EP, 'Cherry', 'fruit-noyau', { pieceGrams: 10, chokingRisk: 'sec' }), // à confirmer
  food('abricot-sec', 'Abricot sec', 'fruit', 'all', 12, EP, 'Citrus', 'fruit-noyau', { allergens: ['sulfites'], pieceGrams: 8, chokingRisk: 'sec' }), // à confirmer

  // Féculents
  food('pomme-de-terre', 'Pomme de terre', 'feculent', 'all', 6, FV, 'Circle', 'feculent-neutre', { pieceGrams: 120 }),
  food('riz', 'Riz', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre'),
  food('riz-complet', 'Riz complet', 'feculent', 'all', 12, EP, 'Wheat', 'feculent-neutre'), // à confirmer
  food('pates', 'Pâtes', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre', { allergens: ['gluten'] }),
  food('semoule', 'Semoule', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre', { allergens: ['gluten'] }),
  food('boulgour', 'Boulgour', 'feculent', 'all', 9, EP, 'Wheat', 'feculent-neutre', { allergens: ['gluten'] }), // à confirmer
  food('quinoa', 'Quinoa', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre'),
  food('millet', 'Millet', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre'),
  food('polenta', 'Polenta', 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre'),
  food('sarrasin', 'Sarrasin', 'feculent', 'all', 9, EP, 'Wheat', 'feculent-neutre'), // à confirmer
  food('flocons-avoine', "Flocons d'avoine", 'feculent', 'all', 6, EP, 'Wheat', 'feculent-neutre', { allergens: ['gluten'] }),
  food('chataigne', 'Châtaigne', 'feculent', span(10, 12), 6, FV, 'Nut', 'feculent-neutre', { pieceGrams: 15, chokingRisk: 'sec' }),
  food('pain', 'Pain', 'feculent', 'all', 9, EP, 'Sandwich', 'feculent-neutre', { allergens: ['gluten'] }), // à confirmer

  // Viandes
  food('poulet', 'Poulet', 'viande', 'all', 6, VP, 'Drumstick', 'volaille'),
  food('dinde', 'Dinde', 'viande', 'all', 6, VP, 'Drumstick', 'volaille'),
  food('canard', 'Canard (filet)', 'viande', 'all', 9, VP, 'Drumstick', 'volaille'), // à confirmer
  food('lapin', 'Lapin', 'viande', 'all', 6, VP, 'Drumstick', 'volaille'),
  food('boeuf', 'Bœuf haché', 'viande', 'all', 6, VP, 'Beef', 'viande-rouge'),
  food('veau', 'Veau', 'viande', 'all', 6, VP, 'Beef', 'viande-rouge'),
  food('agneau', 'Agneau', 'viande', 'all', 9, VP, 'Beef', 'viande-rouge'), // à confirmer
  food('porc', 'Filet de porc', 'viande', 'all', 9, VP, 'Beef', 'viande-rouge'), // à confirmer

  // Poissons et fruits de mer
  food('colin', 'Colin', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'], frozenAvailable: true }),
  food('lieu-noir', 'Lieu noir', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'], frozenAvailable: true }),
  food('cabillaud', 'Cabillaud', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'], frozenAvailable: true }),
  food('merlu', 'Merlu', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'], frozenAvailable: true }),
  food('sole', 'Sole', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'] }),
  food('limande', 'Limande', 'poisson', 'all', 6, VP, 'Fish', 'poisson-maigre', { allergens: ['poisson'] }),
  food('saumon', 'Saumon', 'poisson', 'all', 6, VP, 'Fish', 'poisson-gras', { allergens: ['poisson'], frozenAvailable: true }),
  food('sardine', 'Sardine', 'poisson', 'all', 6, VP, 'Fish', 'poisson-gras', { allergens: ['poisson'] }),
  food('maquereau', 'Maquereau', 'poisson', 'all', 6, VP, 'Fish', 'poisson-gras', { allergens: ['poisson'] }),
  food('truite', 'Truite', 'poisson', 'all', 6, VP, 'Fish', 'poisson-gras', { allergens: ['poisson'] }),
  food('crevette', 'Crevette cuite', 'poisson', 'all', 12, VP, 'Shrimp', 'fruits-de-mer', { allergens: ['crustaces'] }), // à confirmer
  food('moule', 'Moule cuite', 'poisson', 'all', 12, VP, 'Shell', 'fruits-de-mer', { allergens: ['mollusques'] }), // à confirmer
  food('saint-jacques', 'Noix de Saint-Jacques', 'poisson', span(10, 5), 12, VP, 'Shell', 'fruits-de-mer', { allergens: ['mollusques'] }), // à confirmer

  // Oeuf
  food('oeuf', 'Œuf', 'oeuf', 'all', 6, CR, 'Egg', 'oeuf', { allergens: ['oeuf'], pieceGrams: 50 }),

  // Légumineuses
  food('lentille-corail', 'Lentille corail', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse'),
  food('lentille-verte', 'Lentille verte', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse'),
  food('pois-chiche', 'Pois chiche', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse', { chokingRisk: 'rond' }),
  food('haricot-blanc', 'Haricot blanc', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse', { chokingRisk: 'rond' }),
  food('haricot-rouge', 'Haricot rouge', 'legumineuse', 'all', 9, EP, 'Bean', 'legumineuse', { chokingRisk: 'rond' }), // à confirmer
  food('flageolet', 'Flageolet', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse', { chokingRisk: 'rond' }),
  food('pois-casse', 'Pois cassé', 'legumineuse', 'all', 6, EP, 'Bean', 'legumineuse'),
  food('tofu', 'Tofu', 'legumineuse', 'all', 6, CR, 'Bean', 'legumineuse', { allergens: ['soja'] }),

  // Produits laitiers
  food('yaourt-nature', 'Yaourt nature', 'laitier', 'all', 6, CR, 'Milk', 'laitier', { allergens: ['lait'] }),
  food('fromage-blanc', 'Fromage blanc', 'laitier', 'all', 6, CR, 'Milk', 'laitier', { allergens: ['lait'] }),
  food('petit-suisse', 'Petit-suisse nature', 'laitier', 'all', 6, CR, 'Milk', 'laitier', { allergens: ['lait'] }),
  food('gruyere', 'Gruyère râpé pasteurisé', 'laitier', 'all', 6, CR, 'Cheese', 'laitier', { allergens: ['lait'] }),
  food('emmental', 'Emmental râpé pasteurisé', 'laitier', 'all', 6, CR, 'Cheese', 'laitier', { allergens: ['lait'] }),
  food('mozzarella', 'Mozzarella pasteurisée', 'laitier', 'all', 9, CR, 'Cheese', 'laitier', { allergens: ['lait'] }), // à confirmer
  food('ricotta', 'Ricotta pasteurisée', 'laitier', 'all', 9, CR, 'Cheese', 'laitier', { allergens: ['lait'] }), // à confirmer
  food('lait-croissance', 'Lait de croissance', 'laitier', 'all', 6, EP, 'Milk', 'laitier', { allergens: ['lait'] }),

  // Matières grasses
  food('huile-olive', "Huile d'olive", 'matiere-grasse', 'all', 6, EP, 'Droplet', 'matiere-grasse'),
  food('huile-colza', 'Huile de colza', 'matiere-grasse', 'all', 6, EP, 'Droplet', 'matiere-grasse'),
  food('huile-noix', 'Huile de noix', 'matiere-grasse', 'all', 6, EP, 'Droplet', 'matiere-grasse', { allergens: ['fruits-a-coque'] }),
  food('beurre', 'Beurre', 'matiere-grasse', 'all', 6, CR, 'Droplets', 'matiere-grasse', { allergens: ['lait'] }),
  food('creme-fraiche', 'Crème fraîche', 'matiere-grasse', 'all', 6, CR, 'Droplets', 'matiere-grasse', { allergens: ['lait'] }),

  // Herbes et épices
  food('persil', 'Persil', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('ciboulette', 'Ciboulette', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('basilic', 'Basilic', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('aneth', 'Aneth', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('coriandre', 'Coriandre fraîche', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('menthe', 'Menthe', 'herbe-epice', 'all', 6, FV, 'Leaf', 'herbe-douce'),
  food('thym', 'Thym', 'herbe-epice', 'all', 6, EP, 'Leaf', 'herbe-douce'),
  food('laurier', 'Laurier', 'herbe-epice', 'all', 6, EP, 'Leaf', 'herbe-douce'),
  food('cannelle', 'Cannelle', 'herbe-epice', 'all', 6, EP, 'Flame', 'epice-douce'),
  food('curcuma', 'Curcuma', 'herbe-epice', 'all', 6, EP, 'Flame', 'epice-douce'),
  food('cumin', 'Cumin', 'herbe-epice', 'all', 9, EP, 'Flame', 'epice-douce'), // à confirmer
  food('vanille', 'Vanille', 'herbe-epice', 'all', 6, EP, 'Flame', 'epice-douce'),

  // Autres
  food('amande-poudre', "Poudre d'amande", 'autre', 'all', 6, EP, 'Nut', 'noix', { allergens: ['fruits-a-coque'] }), // finement moulue uniquement
  food('noisette-poudre', 'Poudre de noisette', 'autre', 'all', 6, EP, 'Nut', 'noix', { allergens: ['fruits-a-coque'] }),
  food('puree-cacahuete', "Purée de cacahuète lisse", 'autre', 'all', 6, EP, 'Nut', 'noix', { allergens: ['arachide'] }), // forme adaptée uniquement, jamais entière
  food('tahini', 'Purée de sésame (tahini)', 'autre', 'all', 6, EP, 'Nut', 'noix', { allergens: ['sesame'] }), // à confirmer
  food('moutarde', 'Moutarde', 'autre', 'all', 12, EP, 'Flame', 'condiment', { allergens: ['moutarde', 'sulfites'] }), // à confirmer
  food('farine-ble', 'Farine de blé', 'autre', 'all', 6, EP, 'Wheat', 'feculent-neutre', { allergens: ['gluten'] }),
  food('farine-lupin', 'Farine de lupin', 'autre', 'all', 12, EP, 'Wheat', 'feculent-neutre', { allergens: ['lupin'] }), // à confirmer
  food('miel', 'Miel', 'autre', 'all', 12, EP, 'Hexagon', 'sucrant', { neverAdded: true }), // sucre ajouté : jamais ajouté (décision, spec §6.3)
  food('sel', 'Sel', 'autre', 'all', 6, EP, 'Sparkles', 'assaisonnement', { neverAdded: true }),
  food('sucre', 'Sucre', 'autre', 'all', 6, EP, 'Candy', 'assaisonnement', { neverAdded: true }),
]
