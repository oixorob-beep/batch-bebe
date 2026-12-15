import type { AgeBandId, Texture } from './types'

// Textures provisoires (provisional: true, voir src/data/sources.ts), à faire relire par le pédiatre.
export const AGE_BANDS: Record<
  AgeBandId,
  { label: string; minMonths: number; maxMonths: number; textures: Texture[] }
> = {
  '6-8': { label: '6 à 8 mois', minMonths: 6, maxMonths: 8, textures: ['lisse', 'ecrase'] },
  '9-12': {
    label: '9 à 12 mois',
    minMonths: 9,
    maxMonths: 12,
    textures: ['lisse', 'ecrase', 'morceaux'],
  },
  '12-24': { label: '12 à 24 mois', minMonths: 12, maxMonths: 24, textures: ['ecrase', 'morceaux'] },
  '24-36': { label: '24 à 36 mois', minMonths: 24, maxMonths: 36, textures: ['morceaux'] },
}
