export interface Pairings {
  /** Compatibilités explicites (relation symétrique : il suffit qu'un des deux côtés liste l'autre). */
  compatible: Record<string, string[]>
  /** Paires toujours refusées, dans un sens comme dans l'autre ; l'emporte sur tout le reste. */
  forbidden: [string, string][]
  /** Groupes de familles : deux familles d'un même groupe sont compatibles, sauf paire interdite. */
  groups?: string[][]
}

/**
 * Associations de familles de saveurs (clé `flavorFamily` de FOODS).
 * Il s'agit d'affinités culinaires, pas de consignes médicales ; table provisional: true (voir sources.ts).
 * - groups : un groupe « salé » (légumes, féculents, viandes, poissons, oeuf, légumineuses, laitier) et un
 *   groupe « fruits » ; deux familles d'un même groupe se marient, sauf paire de `forbidden`.
 * - compatible : liens entre groupes ou avec les familles hors groupe (matières grasses, herbes, épices,
 *   noix, sucrant, condiment) ; les mélanges légume-fruit (purées carotte-pomme) et laitier-fruit y figurent.
 *   Fruit avec viande ou poisson n'est volontairement jamais listé.
 * - forbidden : paires de familles qui ne se mélangent pas dans un même plat : volaille, viande rouge et poissons
 *   (maigre/gras) deux à deux, viande rouge + fruits de mer, et quelques goûts qui jurent (chou + poisson gras ou fruit
 *   acide, poisson gras + laitier, légumineuse + poisson gras, melon + laitier). Cette table N'impose PAS « une seule
 *   protéine animale par plat » : l'oeuf, les fruits de mer et le laitier restent combinables avec une viande ou un
 *   poisson par la règle de groupe. Le plafond JOURNALIER de protéines animales (PROTEIN_DAILY_CAP_G) et les
 *   quantités par catégorie sont appliqués dans le code (planner.ts et validate.ts), pas par cette table.
 * La compatibilité est évaluée par `areFamiliesCompatible` (src/domain/validate.ts).
 */
export const PAIRINGS: Pairings = {
  groups: [
    [
      'legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'allium', 'solanacee', 'racine',
      'feculent-neutre', 'legumineuse', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras',
      'fruits-de-mer', 'oeuf', 'laitier',
    ],
    ['fruit-doux', 'fruit-acide', 'fruit-rouge', 'fruit-noyau', 'fruit-melon', 'fruit-exotique'],
  ],
  compatible: {
    'legume-doux': ['legume-sucre', 'legume-vert', 'allium', 'racine', 'solanacee', 'feculent-neutre', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras', 'oeuf', 'legumineuse', 'laitier', 'matiere-grasse', 'herbe-douce', 'epice-douce', 'fruit-doux', 'fruit-acide', 'fruit-rouge', 'fruit-noyau', 'fruit-melon', 'fruit-exotique'],
    'legume-sucre': ['legume-doux', 'allium', 'racine', 'feculent-neutre', 'volaille', 'viande-rouge', 'legumineuse', 'laitier', 'matiere-grasse', 'herbe-douce', 'epice-douce', 'fruit-doux', 'fruit-acide', 'fruit-rouge', 'fruit-noyau', 'fruit-melon', 'fruit-exotique'],
    'legume-vert': ['legume-doux', 'allium', 'feculent-neutre', 'volaille', 'poisson-maigre', 'poisson-gras', 'oeuf', 'laitier', 'matiere-grasse', 'herbe-douce'],
    chou: ['legume-doux', 'allium', 'racine', 'feculent-neutre', 'volaille', 'viande-rouge', 'oeuf', 'laitier', 'matiere-grasse', 'herbe-douce'],
    racine: ['legume-doux', 'legume-sucre', 'chou', 'allium', 'feculent-neutre', 'volaille', 'viande-rouge', 'legumineuse', 'matiere-grasse', 'herbe-douce'],
    allium: ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'racine', 'solanacee', 'feculent-neutre', 'volaille', 'viande-rouge', 'poisson-maigre', 'oeuf', 'legumineuse', 'matiere-grasse', 'herbe-douce'],
    solanacee: ['legume-doux', 'allium', 'feculent-neutre', 'volaille', 'viande-rouge', 'poisson-maigre', 'oeuf', 'legumineuse', 'matiere-grasse', 'herbe-douce'],
    'feculent-neutre': ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'racine', 'allium', 'solanacee', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras', 'fruits-de-mer', 'oeuf', 'legumineuse', 'laitier', 'matiere-grasse', 'herbe-douce', 'epice-douce'],
    legumineuse: ['legume-doux', 'legume-sucre', 'racine', 'allium', 'solanacee', 'feculent-neutre', 'matiere-grasse', 'herbe-douce', 'epice-douce'],
    volaille: ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'racine', 'allium', 'solanacee', 'feculent-neutre', 'laitier', 'matiere-grasse', 'herbe-douce', 'epice-douce'],
    'viande-rouge': ['legume-doux', 'legume-sucre', 'chou', 'racine', 'allium', 'solanacee', 'feculent-neutre', 'matiere-grasse', 'herbe-douce', 'epice-douce'],
    'poisson-maigre': ['legume-doux', 'legume-vert', 'allium', 'solanacee', 'feculent-neutre', 'laitier', 'matiere-grasse', 'herbe-douce'],
    'poisson-gras': ['legume-doux', 'legume-vert', 'feculent-neutre', 'matiere-grasse', 'herbe-douce'],
    'fruits-de-mer': ['feculent-neutre', 'legume-doux', 'allium', 'matiere-grasse', 'herbe-douce'],
    oeuf: ['legume-doux', 'legume-vert', 'chou', 'allium', 'solanacee', 'feculent-neutre', 'laitier', 'matiere-grasse', 'herbe-douce'],
    laitier: ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'feculent-neutre', 'volaille', 'poisson-maigre', 'oeuf', 'herbe-douce', 'fruit-doux', 'fruit-rouge', 'fruit-noyau', 'fruit-exotique', 'epice-douce'],
    'matiere-grasse': ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'racine', 'allium', 'solanacee', 'feculent-neutre', 'legumineuse', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras', 'fruits-de-mer', 'oeuf'],
    'herbe-douce': ['legume-doux', 'legume-sucre', 'legume-vert', 'chou', 'racine', 'allium', 'solanacee', 'feculent-neutre', 'legumineuse', 'volaille', 'viande-rouge', 'poisson-maigre', 'poisson-gras', 'fruits-de-mer', 'oeuf', 'laitier'],
    'epice-douce': ['legume-doux', 'legume-sucre', 'legumineuse', 'volaille', 'viande-rouge', 'feculent-neutre', 'laitier', 'fruit-doux', 'fruit-noyau', 'fruit-exotique'],
    'fruit-doux': ['fruit-doux', 'fruit-rouge', 'fruit-noyau', 'fruit-exotique', 'laitier', 'epice-douce'],
    'fruit-acide': ['fruit-doux', 'fruit-rouge', 'fruit-exotique', 'laitier'],
    'fruit-rouge': ['fruit-doux', 'fruit-acide', 'fruit-noyau', 'laitier'],
    'fruit-noyau': ['fruit-doux', 'fruit-rouge', 'fruit-exotique', 'laitier', 'epice-douce'],
    'fruit-exotique': ['fruit-doux', 'fruit-acide', 'fruit-noyau', 'laitier', 'epice-douce'],
    'fruit-melon': ['fruit-melon', 'fruit-rouge', 'fruit-noyau'],
    noix: ['fruit-doux', 'fruit-noyau', 'laitier'],
    // Familles des aliments « hors plat » : entrées présentes pour que toute famille de FOODS ait une clé.
    sucrant: ['laitier', 'fruit-doux', 'fruit-rouge', 'fruit-noyau', 'fruit-exotique', 'epice-douce', 'feculent-neutre'], // miel, dès 12 mois
    condiment: ['legume-doux', 'volaille', 'viande-rouge', 'poisson-maigre', 'matiere-grasse'], // moutarde, dès 12 mois (à confirmer)
    assaisonnement: [], // sel, sucre : jamais ajoutés (neverAdded)
  },
  forbidden: [
    // viandes et poissons : jamais deux d'entre eux dans un même plat
    ['volaille', 'viande-rouge'],
    ['volaille', 'poisson-maigre'],
    ['volaille', 'poisson-gras'],
    ['viande-rouge', 'poisson-maigre'],
    ['viande-rouge', 'poisson-gras'],
    ['poisson-maigre', 'poisson-gras'],
    ['viande-rouge', 'fruits-de-mer'],
    // goûts qui jurent
    ['chou', 'poisson-gras'],
    ['chou', 'fruit-acide'],
    ['poisson-gras', 'laitier'],
    ['legumineuse', 'poisson-gras'],
    ['fruit-melon', 'laitier'],
  ],
}
