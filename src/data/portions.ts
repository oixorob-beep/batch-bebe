import type { AgeBandId, FoodCategory } from '../domain/types'

/**
 * Fourchettes de grammes par repas et par catégorie, volontairement larges.
 * Repères officiels (sante.fr / Santé publique France, voir sources.ts) :
 *  - viande + poisson + oeuf : 10 g/jour la 1re année (2 c. à café ; 1/4 d'oeuf), 20 g/jour de 1 à 2 ans,
 *    30 g/jour de 2 à 3 ans ; un oeuf pèse environ 50 g ;
 *  - légumes : 100 à 150 g et fruits : 100 g chez certains bébés, sinon quelques cuillères au début ;
 *  - féculents : 1/3 à 1/2 de l'assiette à chaque repas de 12 à 23 mois (assiette d'environ 200-240 g) ;
 *  - matières grasses : 1 c. à café d'huile crue à 6 mois, 2 c. à café par repas de 12 à 23 mois.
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
    viande: { minG: 5, maxG: 10 }, // 10 g/jour max (2 c. à café)
    poisson: { minG: 5, maxG: 10 }, // 10 g/jour max, comptée avec la viande
    oeuf: { minG: 10, maxG: 13 }, // 1/4 d'oeuf (~50 g)
    legumineuse: { minG: 10, maxG: 40 }, // à confirmer
    laitier: { minG: 30, maxG: 125 }, // à confirmer
    'matiere-grasse': { minG: 2, maxG: 5 }, // 1 c. à café
  },
  '9-12': {
    legume: { minG: 50, maxG: 150 },
    fruit: { minG: 50, maxG: 100 },
    feculent: { minG: 30, maxG: 100 }, // à confirmer
    viande: { minG: 5, maxG: 30 }, // sources divergentes (10 g/jour vs 20-30 g) : fourchette large, à confirmer
    poisson: { minG: 5, maxG: 30 }, // à confirmer
    oeuf: { minG: 10, maxG: 25 }, // 1/4 à 1/2 d'oeuf, à confirmer
    legumineuse: { minG: 15, maxG: 50 }, // à confirmer
    laitier: { minG: 60, maxG: 125 }, // à confirmer
    'matiere-grasse': { minG: 2, maxG: 10 }, // 1 à 2 c. à café
  },
  '12-24': {
    legume: { minG: 60, maxG: 150 },
    fruit: { minG: 50, maxG: 100 },
    feculent: { minG: 60, maxG: 120 }, // 1/3 à 1/2 d'une assiette de 200-240 g, arrondi
    viande: { minG: 10, maxG: 20 }, // 20 g/jour
    poisson: { minG: 10, maxG: 20 }, // 20 g/jour
    oeuf: { minG: 15, maxG: 25 }, // jusqu'à 1/2 oeuf par repas
    legumineuse: { minG: 20, maxG: 70 }, // à confirmer
    laitier: { minG: 60, maxG: 125 }, // 500 à 800 ml/jour au total, à confirmer par repas
    'matiere-grasse': { minG: 5, maxG: 10 }, // 2 c. à café d'huile par repas
  },
  '24-36': {
    legume: { minG: 80, maxG: 150 }, // 80 g : une portion de fruits et légumes
    fruit: { minG: 60, maxG: 120 }, // à confirmer
    feculent: { minG: 70, maxG: 150 }, // à confirmer
    viande: { minG: 15, maxG: 30 }, // 30 g/jour de 2 à 3 ans
    poisson: { minG: 15, maxG: 30 }, // 30 g/jour
    oeuf: { minG: 20, maxG: 30 }, // à confirmer
    legumineuse: { minG: 30, maxG: 80 }, // à confirmer
    laitier: { minG: 60, maxG: 150 }, // à confirmer
    'matiere-grasse': { minG: 5, maxG: 10 }, // à confirmer
  },
}
