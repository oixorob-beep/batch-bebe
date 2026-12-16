import type { Day, Meal, Slot } from './types'

export const DAYS: Day[] = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
export const SLOTS: Slot[] = ['midi', 'soir']

/**
 * Durée maximale de conservation d'un plat cuisiné au réfrigérateur, en heures.
 * Valeur PROVISOIRE (provisional: true, voir DATA_STATUS.tables.storage dans src/data/sources.ts) :
 * 48 h est un repère prudent d'auteur, pas un chiffre relu par le pédiatre.
 */
export const FRIDGE_MAX_HOURS = 48

/** La session de batchcooking a lieu le dimanche à 14 h. */
export const SESSION_HOUR = 14

/** Heure du repas dans la journée. */
export const SLOT_HOUR: Record<Slot, number> = { midi: 12, soir: 19 }

/** Heures écoulées entre la fin de la session (dimanche 14 h) et le repas. */
function hoursSinceSession(day: Day, slot: Slot): number {
  const untilMidnight = 24 - SESSION_HOUR // dimanche 14 h -> lundi 0 h
  return untilMidnight + DAYS.indexOf(day) * 24 + SLOT_HOUR[slot]
}

/**
 * Lundi midi (22 h), lundi soir (29 h) et mardi midi (46 h) restent au frigo ;
 * à partir de mardi soir (53 h) le plat va au congélateur.
 */
export function assignStorage(day: Day, slot: Slot): 'frigo' | 'congelateur' {
  return hoursSinceSession(day, slot) <= FRIDGE_MAX_HOURS ? 'frigo' : 'congelateur'
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Rappels de décongélation : pour chaque repas du congélateur, sortir le plat la VEILLE du repas.
 * Les repas du frigo n'apparaissent jamais. Résultat groupé par jour de rappel (dans l'ordre de la
 * semaine), chaque entrée de la forme `Mercredi midi : <titre du plat>` ; le titre du fruit est ajouté
 * (` + <fruit>`) seulement si la recette du fruit est elle aussi congelable.
 * Un repas du congélateur placé le lundi (impossible avec assignStorage) est rappelé le lundi même.
 */
export function defrostPlan(meals: Meal[]): { day: Day; items: string[] }[] {
  const groups = new Map<Day, { order: number; text: string }[]>()
  for (const meal of meals) {
    if (meal.storage !== 'congelateur') continue
    const dayIndex = DAYS.indexOf(meal.day)
    const reminderDay = DAYS[Math.max(0, dayIndex - 1)]
    const fruit = meal.fruit.freezable ? ` + ${meal.fruit.title}` : ''
    const entry = {
      order: dayIndex * SLOTS.length + SLOTS.indexOf(meal.slot),
      text: `${capitalize(meal.day)} ${meal.slot} : ${meal.main.title}${fruit}`,
    }
    groups.set(reminderDay, [...(groups.get(reminderDay) ?? []), entry])
  }
  return DAYS.filter((d) => groups.has(d)).map((day) => ({
    day,
    items: groups
      .get(day)!
      .sort((a, b) => a.order - b.order)
      .map((e) => e.text),
  }))
}
