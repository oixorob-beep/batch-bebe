/** Position enregistrée dans la session de batch, une clé par lundi de semaine (localStorage). */
export const STEP_PREFIX = 'batch-bebe:batch-step:'
export const stepKey = (mondayISO: string): string => `${STEP_PREFIX}${mondayISO}`

/** Une étape est-elle enregistrée pour cette semaine ? Un stockage inaccessible compte comme « non ». */
export function hasStoredBatchStep(mondayISO: string): boolean {
  try {
    return localStorage.getItem(stepKey(mondayISO)) !== null
  } catch {
    return false
  }
}

/** Oublie la position enregistrée pour cette semaine (nouvelle semaine : l'avancement repart de zéro). */
export function clearStoredBatchStep(mondayISO: string): void {
  try {
    localStorage.removeItem(stepKey(mondayISO))
  } catch {
    // Stockage indisponible : rien à effacer.
  }
}
