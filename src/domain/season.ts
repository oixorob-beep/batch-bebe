import type { Food } from './types'

/**
 * Mois de saison d'une semaine : celui du LUNDI (mondayISO, format YYYY-MM-DD).
 * Une semaine à cheval sur deux mois (lundi 28 déc. -> samedi 2 janv.) suit donc la saison de décembre.
 * La chaîne est lue telle quelle, sans passer par Date, pour éviter tout décalage de fuseau horaire.
 */
export function seasonMonthOf(mondayISO: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(mondayISO)
  if (!match) throw new Error(`Date invalide : ${mondayISO}`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12) throw new Error(`Date invalide : ${mondayISO}`)
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > daysInMonth) throw new Error(`Date invalide : ${mondayISO}`)
  return month
}

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * Lundi de la semaine à planifier, en HEURE LOCALE : le dimanche renvoie le lendemain,
 * du lundi au samedi on renvoie le lundi suivant. Format YYYY-MM-DD.
 */
export function planningMonday(now: Date): string {
  if (Number.isNaN(now.getTime())) throw new Error('Date invalide')
  const day = now.getDay() // 0 = dimanche
  const daysToAdd = day === 0 ? 1 : 8 - day
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysToAdd)
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`
}

/**
 * Lundi de la semaine EN COURS (celle que l'on mange), en HEURE LOCALE : du lundi au samedi, le lundi de
 * la semaine ; le dimanche, `null` (la semaine suivante n'a pas commencé et la précédente est finie).
 */
export function eatingMonday(now: Date): string | null {
  if (Number.isNaN(now.getTime())) throw new Error('Date invalide')
  const day = now.getDay() // 0 = dimanche
  if (day === 0) return null
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (day - 1))
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`
}

export function isInSeason(food: Food, month: number): boolean {
  return food.seasonMonths === 'all' || food.seasonMonths.includes(month)
}

/** Hors saison mais disponible surgelé nature (repli autorisé, à signaler `surgelé`). */
export function isFrozenSubstitute(food: Food, month: number): boolean {
  return !isInSeason(food, month) && food.frozenAvailable === true
}

/**
 * Légumes et fruits réellement de saison ce mois-ci (les aliments « toute l'année » sont exclus),
 * les plus typiquement saisonniers d'abord (saison la plus courte), à égalité dans l'ordre d'entrée.
 */
export function seasonalHighlights(month: number, foods: Food[], count: number): Food[] {
  if (count <= 0) return []
  return foods
    .filter(
      (f) =>
        (f.category === 'legume' || f.category === 'fruit') &&
        f.seasonMonths !== 'all' &&
        f.seasonMonths.includes(month),
    )
    .map((f, index) => ({ f, index, span: (f.seasonMonths as number[]).length }))
    .sort((a, b) => a.span - b.span || a.index - b.index)
    .slice(0, count)
    .map((x) => x.f)
}
