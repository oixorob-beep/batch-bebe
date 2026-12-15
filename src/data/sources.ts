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

export interface TableStatus {
  source: string
  provisional: boolean
}

export const DATA_STATUS: {
  provisional: boolean
  tables: Record<string, TableStatus>
} = {
  provisional: true,
  tables: {
    foods: { source: SOURCES.santeCommencerDiversification, provisional: true },
    pairings: { source: SOURCES.santeDiversification6a12, provisional: true },
    portions: { source: SOURCES.sante1a3ans, provisional: true },
    ages: { source: SOURCES.santeDiversification6a12, provisional: true },
  },
}
