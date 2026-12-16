/**
 * Sources officielles consultées (décembre 2026) pour les tables de référence.
 * Les tables restent `provisional: true` tant qu'elles n'ont pas été relues par le pédiatre.
 */
export const SOURCES = {
  santeDiversification6a12:
    'https://www.sante.fr/6-12-mois-poursuite-de-la-diversification-alimentaire',
  santeCommencerDiversification: 'https://www.sante.fr/commencer-la-diversification',
  sante1a3ans: 'https://www.sante.fr/1-et-3-ans-besoins-nutritionnels-de-mon-enfant-0',
  // Fiche mémo Santé publique France hébergée sur mangerbouger.fr : repérée via une recherche,
  // mais non lisible directement (HTTP 404 au téléchargement). À confirmer.
  mangerbougerFicheMemo:
    'https://www.mangerbouger.fr/site/content/show/2253/file/1011-Spf_fiches%20memo%20diversification.pdf',
} as const

/**
 * - 'official' : chiffres tirés des pages Santé publique France / sante.fr citées dans `source`.
 * - 'judgement' : choix culinaires ou valeurs prudentes de l'auteur ; `source` n'est alors que la page
 *   officielle de contexte, elle ne contient pas la table elle-même.
 * - 'plan' : valeurs fixées par le plan d'implémentation de l'application.
 */
export type TableBasis = 'official' | 'judgement' | 'plan'

export interface TableStatus {
  source: string
  provisional: boolean
  basis: TableBasis
}

export const DATA_STATUS: {
  provisional: boolean
  tables: Record<string, TableStatus>
} = {
  provisional: true,
  tables: {
    // Saisons, familles de saveurs, âges minimums : jugement ; exclusions alimentaires : sante.fr.
    foods: { source: SOURCES.santeCommencerDiversification, provisional: true, basis: 'judgement' },
    // Affinités culinaires, aucune source officielle.
    pairings: { source: SOURCES.santeDiversification6a12, provisional: true, basis: 'judgement' },
    // Plafonds protéines journaliers : sante.fr ; bornes par repas et autres catégories : mélange de repères
    // officiels et de valeurs prudentes (voir portions.ts), donc classée en jugement.
    portions: { source: SOURCES.sante1a3ans, provisional: true, basis: 'judgement' },
    // Tranches et textures : fixées par le plan, à faire relire par le pédiatre.
    ages: { source: SOURCES.santeDiversification6a12, provisional: true, basis: 'plan' },
    // Conservation au frigo (FRIDGE_MAX_HOURS = 48 h, src/domain/storage.ts) : valeur prudente d'auteur, PAS un
    // chiffre relu sur la page citée (qui n'est que la page officielle de contexte sur la diversification).
    // Ce qui est une estimation : les 48 h, ainsi que les heures de la session (dimanche 14 h) et des repas
    // (midi 12 h, soir 19 h). À faire confirmer par le pédiatre.
    storage: { source: SOURCES.santeDiversification6a12, provisional: true, basis: 'judgement' },
    // Variété des protéines (PROTEIN_MIN_DISTINCT = 3 catégories différentes au midi, src/domain/planner.ts) :
    // règle fixée par le plan. Les catégories comptées (viande, poisson, oeuf, légumineuse) suivent les
    // repères sante.fr ; le seuil de 3 sur 6 repas du midi est une estimation, à confirmer par le pédiatre.
    protein: { source: SOURCES.santeDiversification6a12, provisional: true, basis: 'plan' },
  },
}
