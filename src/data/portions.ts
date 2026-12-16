import type { AgeBandId, FoodCategory } from '../domain/types'

/**
 * Plafond JOURNALIER de protéines animales, viande + poisson + oeuf cumulés, en grammes par jour.
 * Les repères officiels sont des chiffres par jour (sante.fr, voir sources.ts) :
 *  - première année : 10 g/jour (2 c. à café de viande ou poisson, ou 1/4 d'oeuf) ;
 *  - 12 à 23 mois : 20 g/jour (4 c. à café) ;
 *  - 24 à 36 mois : 30 g/jour (extrait de résultat de recherche sante.fr, page non lue directement).
 * Le planificateur (Task 4) doit faire respecter ce plafond sur la somme des deux repas du jour.
 */
export const PROTEIN_DAILY_CAP_G: Record<AgeBandId, number> = {
  '6-8': 10,
  '9-12': 10, // à confirmer : sante.fr dit 10 g/jour la 1re année, une fiche SPF cite 20-30 g vers 9-12 mois ; on garde le plus prudent
  '12-24': 20,
  '24-36': 30, // à confirmer
}

/**
 * Fourchettes de grammes PAR REPAS (une portion de la catégorie dans un plat), volontairement larges.
 *
 * Il y a deux plats par jour (midi et soir). Pour viande, poisson et oeuf, les chiffres officiels sont
 * journaliers (PROTEIN_DAILY_CAP_G) ; le maximum par repas est donc la moitié du plafond journalier, de
 * sorte que deux repas au maximum ne dépassent jamais le plafond. Les minimums sont prudents (à confirmer),
 * toujours inférieurs au maximum.
 * L'oeuf partage le même budget que la viande et le poisson : le planificateur doit cumuler les trois
 * (un quart d'oeuf, environ 12 g, dépasse le maximum par repas de 6-8 mois : à arbitrer avec le pédiatre).
 *
 * Autres catégories :
 *  - légumes : 100 à 150 g et fruits : 100 g chez certains bébés, sinon quelques cuillères au début ;
 *  - féculents : 1/3 à 1/2 de l'assiette à chaque repas de 12 à 23 mois (assiette d'environ 200-240 g) ;
 *  - matières grasses : 1 c. à café d'huile crue à 6 mois, 2 c. à café par repas de 12 à 23 mois ;
 *  - laitier : le repère officiel est journalier (500 à 800 ml de lait et équivalents à 12-23 mois, un yaourt
 *    ou 15 g de gruyère valent environ 100 à 120 ml de lait). Les valeurs ici sont des PORTIONS d'un produit
 *    laitier (un yaourt, un peu de fromage), pas une répartition du chiffre journalier : ce sont des estimations.
 * Les quantités sont cumulées PAR CATÉGORIE (somme des grammes de tous les aliments de la catégorie dans le plat)
 * avant d'être comparées à la fourchette. herbe-epice et autre : fourchettes provisoires (à confirmer).
 * Toute valeur qui ne vient pas directement de ces repères est marquée `// à confirmer`.
 * Table provisional: true (voir DATA_STATUS).
 */
export const PORTION_RANGES: Record<
  AgeBandId,
  Partial<Record<FoodCategory, { minG: number; maxG: number }>>
> = {
  '6-8': {
    legume: { minG: 30, maxG: 150 }, // 150 g : haut des repères officiels ; bas : quelques cuillères
    fruit: { minG: 30, maxG: 100 }, // 100 g : repère officiel
    feculent: { minG: 20, maxG: 80 }, // à confirmer
    viande: { minG: 2, maxG: 5 }, // moitié de 10 g/jour
    poisson: { minG: 2, maxG: 5 }, // moitié de 10 g/jour, comptée avec la viande
    oeuf: { minG: 2, maxG: 5 }, // moitié de 10 g/jour, même budget que viande et poisson
    legumineuse: { minG: 10, maxG: 40 }, // à confirmer
    laitier: { minG: 30, maxG: 125 }, // à confirmer
    'matiere-grasse': { minG: 2, maxG: 5 }, // 1 c. à café
    'herbe-epice': { minG: 0.1, maxG: 5 }, // à confirmer (herbes et épices en petite quantité)
    autre: { minG: 1, maxG: 15 }, // à confirmer (farine, purées d'oléagineux, moutarde...)
  },
  '9-12': {
    legume: { minG: 50, maxG: 150 },
    fruit: { minG: 50, maxG: 100 },
    feculent: { minG: 30, maxG: 100 }, // à confirmer
    viande: { minG: 2, maxG: 5 }, // moitié de 10 g/jour (valeur prudente, sources divergentes), à confirmer
    poisson: { minG: 2, maxG: 5 }, // à confirmer
    oeuf: { minG: 2, maxG: 5 }, // à confirmer
    legumineuse: { minG: 15, maxG: 50 }, // à confirmer
    laitier: { minG: 60, maxG: 125 }, // à confirmer
    'matiere-grasse': { minG: 2, maxG: 10 }, // 1 à 2 c. à café
    'herbe-epice': { minG: 0.1, maxG: 5 }, // à confirmer (herbes et épices en petite quantité)
    autre: { minG: 1, maxG: 15 }, // à confirmer (farine, purées d'oléagineux, moutarde...)
  },
  '12-24': {
    legume: { minG: 60, maxG: 150 },
    fruit: { minG: 50, maxG: 100 },
    feculent: { minG: 60, maxG: 120 }, // 1/3 à 1/2 d'une assiette de 200-240 g, arrondi
    viande: { minG: 5, maxG: 10 }, // moitié de 20 g/jour
    poisson: { minG: 5, maxG: 10 }, // moitié de 20 g/jour
    oeuf: { minG: 5, maxG: 10 }, // moitié de 20 g/jour, même budget
    legumineuse: { minG: 20, maxG: 70 }, // à confirmer
    laitier: { minG: 60, maxG: 125 }, // à confirmer
    'matiere-grasse': { minG: 5, maxG: 10 }, // 2 c. à café d'huile par repas
    'herbe-epice': { minG: 0.1, maxG: 5 }, // à confirmer (herbes et épices en petite quantité)
    autre: { minG: 1, maxG: 15 }, // à confirmer (farine, purées d'oléagineux, moutarde...)
  },
  '24-36': {
    legume: { minG: 80, maxG: 150 }, // 80 g : une portion de fruits et légumes
    fruit: { minG: 60, maxG: 120 }, // à confirmer
    feculent: { minG: 70, maxG: 150 }, // à confirmer
    viande: { minG: 5, maxG: 15 }, // moitié de 30 g/jour, à confirmer
    poisson: { minG: 5, maxG: 15 }, // à confirmer
    oeuf: { minG: 5, maxG: 15 }, // à confirmer
    legumineuse: { minG: 30, maxG: 80 }, // à confirmer
    laitier: { minG: 60, maxG: 150 }, // à confirmer
    'matiere-grasse': { minG: 5, maxG: 10 }, // à confirmer
    'herbe-epice': { minG: 0.1, maxG: 5 }, // à confirmer (herbes et épices en petite quantité)
    autre: { minG: 1, maxG: 15 }, // à confirmer (farine, purées d'oléagineux, moutarde...)
  },
}
