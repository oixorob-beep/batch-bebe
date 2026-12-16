import { cn } from 'cn'
import { ArrowLeft, ArrowRight, Check, ChefHat, Clock, Snowflake } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Button } from '../../components/ui/button'
import { buildBatchSequence, type BatchStep, type MealRef } from '../../domain/batch'
import { defrostPlan } from '../../domain/storage'
import type { Day, Food, Recipe, Slot, Week } from '../../domain/types'
import { STEP_PREFIX, stepKey } from '../batchProgress'
import { formatDuration } from '../format'
import { RecipeSheet } from '../RecipeSheet'
import { useAppState } from '../services'
import { Pictogram, PICTOGRAMS } from '../visuals'

export { formatDuration }

const DAY_SHORT: Record<Day, string> = {
  lundi: 'Lun.',
  mardi: 'Mar.',
  mercredi: 'Mer.',
  jeudi: 'Jeu.',
  vendredi: 'Ven.',
  samedi: 'Sam.',
}

const SLOT_LABEL: Record<Slot, string> = { midi: 'midi', soir: 'soir' }

const shortMeal = (m: MealRef): string => `${DAY_SHORT[m.day]} ${SLOT_LABEL[m.slot]}`
const longMeal = (m: MealRef): string => `${m.day.charAt(0).toUpperCase()}${m.day.slice(1)} ${SLOT_LABEL[m.slot]}`

// --- Position persistée -------------------------------------------------------------------------

/** Signature courte du déroulé : change dès qu'une étape apparaît, disparaît ou change de place. */
const signatureOf = (steps: BatchStep[]): string => steps.map((s) => s.id).join('|')

/**
 * Étape enregistrée pour cette semaine, ou 0. Un accès au stockage peut échouer (mode privé, quota) et la
 * valeur peut être corrompue : tout est toléré. Si le déroulé a changé (semaine régénérée : nombre d'étapes
 * ou signature différents, ou ancienne entrée sans signature), la position est abandonnée.
 */
function readStoredStep(mondayISO: string, steps: BatchStep[]): number {
  try {
    const raw = localStorage.getItem(stepKey(mondayISO))
    if (raw === null) return 0
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 0
    const { index, length, sig } = parsed as { index?: unknown; length?: unknown; sig?: unknown }
    if (typeof index !== 'number' || !Number.isFinite(index)) return 0
    if (length !== steps.length || sig !== signatureOf(steps)) return 0
    return Math.min(Math.max(Math.trunc(index), 0), steps.length - 1)
  } catch {
    return 0
  }
}

/** Enregistre la position et ne garde que la clé de la semaine courante (celles des autres semaines sont retirées). */
function writeStoredStep(mondayISO: string, index: number, steps: BatchStep[]): void {
  try {
    const current = stepKey(mondayISO)
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(STEP_PREFIX) && key !== current) stale.push(key)
    }
    for (const key of stale) localStorage.removeItem(key)
    localStorage.setItem(current, JSON.stringify({ index, length: steps.length, sig: signatureOf(steps) }))
  } catch {
    // Stockage indisponible : la position reste en mémoire, rien d'autre à faire.
  }
}

// --- Maintien de l'écran allumé -----------------------------------------------------------------

const releaseQuietly = (sentinel: WakeLockSentinel): void => {
  try {
    // Appel immédiat (démontage) ; un refus asynchrone est ignoré.
    void Promise.resolve(sentinel.release()).catch(() => undefined)
  } catch {
    // Déjà libéré : rien à faire.
  }
}

/**
 * Garde l'écran allumé pendant la cuisine. Tout échec (API absente, refus, onglet masqué) est silencieux ;
 * seule l'absence de l'API est signalée, pour que l'on sache pourquoi l'écran s'éteint.
 */
function useWakeLock(): { unsupported: boolean } {
  const [unsupported] = useState(() => typeof navigator === 'undefined' || !navigator.wakeLock)

  useEffect(() => {
    const wakeLock: WakeLock | undefined = typeof navigator === 'undefined' ? undefined : navigator.wakeLock
    if (!wakeLock) return
    let sentinel: WakeLockSentinel | null = null
    let cancelled = false
    let requesting = false

    const acquire = async () => {
      if (cancelled || requesting || (sentinel && !sentinel.released)) return
      requesting = true
      try {
        const obtained = await wakeLock.request('screen')
        if (cancelled) {
          releaseQuietly(obtained)
          return
        }
        sentinel = obtained
      } catch {
        // Refus (économiseur de batterie, onglet masqué...) : silencieux.
      } finally {
        requesting = false
      }
    }

    // Le navigateur libère le verrou quand la page est masquée : on le redemande au retour.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void acquire()

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (sentinel) releaseQuietly(sentinel)
      sentinel = null
    }
  }, [])

  return { unsupported }
}

// --- Écran --------------------------------------------------------------------------------------

function EmptyState({ onGoToWeek }: { onGoToWeek?: () => void }) {
  return (
    <section className="flex flex-col items-center gap-3 rounded-[16px] border border-bordure bg-carte p-6 text-center">
      <ChefHat width={32} height={32} aria-hidden="true" className="text-abricot" />
      <h1 className="text-lg font-extrabold text-encre">Composez d&apos;abord votre semaine</h1>
      <p className="text-base text-texte-secondaire">
        Le déroulé de la session se construit à partir des 12 repas de la semaine.
      </p>
      <Button size="lg" onClick={onGoToWeek} className="rounded-full px-6 font-bold">
        Aller à la semaine
      </Button>
    </section>
  )
}

const portionsText = (n: number): string => `${n} portion${n > 1 ? 's' : ''}`

function StepCard({ step, foods, week }: { step: BatchStep; foods: Food[]; week: Week }) {
  const { bg, fg } = PICTOGRAMS[step.op]
  const nameOf = (foodId: string): string => foods.find((f) => f.id === foodId)?.name ?? foodId
  const hasBody = step.notes.length > 0 || step.items.length > 0 || step.serves.length > 0 || step.groups.length > 0
  const recipeById = (id: string): Recipe | undefined =>
    week.meals.flatMap((m) => [m.main, m.fruit]).find((r) => r?.id === id)

  return (
    <>
      <div
        className="flex flex-col items-center gap-3 rounded-[16px] border border-bordure px-4 pt-4 pb-5 text-center"
        style={{ backgroundColor: bg, color: fg }}
      >
        <Pictogram op={step.op} size="lg" />
        <h2 className="text-lg font-extrabold">{step.title}</h2>
        <span
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-white px-3 text-base font-bold"
          style={{ color: fg }}
        >
          <Clock width={16} height={16} aria-hidden="true" />
          {formatDuration(step.minutes)}
        </span>
      </div>

      {hasBody && (
        <div className="flex flex-col gap-4 rounded-[16px] border border-bordure bg-carte p-4">
          {step.notes.length > 0 && (
            <div className="flex flex-col gap-2 text-base leading-relaxed text-encre">
              {step.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}

          {step.items.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-extrabold text-encre">Total à préparer</h3>
              <ul aria-label="Total à préparer" className="flex flex-col">
                {step.items.map((item) => (
                  <li
                    key={item.foodId}
                    className="flex items-baseline justify-between gap-3 border-t border-bordure py-2 text-base first:border-t-0"
                  >
                    <span className="font-semibold text-encre">{nameOf(item.foodId)}</span>
                    <span className="shrink-0 font-bold text-texte-secondaire tabular-nums">{item.grams} g</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {step.groups.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-base font-extrabold text-encre">Par plat</h3>
              <ul aria-label="Par plat" className="flex flex-col gap-3">
                {step.groups.map((group) => {
                  const recipe = recipeById(group.recipeId)
                  const title = <span className="text-base font-extrabold text-encre">{group.title}</span>
                  return (
                    <li key={group.recipeId} className="flex flex-col gap-1 rounded-[14px] border border-bordure bg-fond p-3">
                      {recipe ? (
                        <RecipeSheet recipe={recipe} band={week.band} foods={foods}>
                          <button
                            type="button"
                            aria-label={`Voir la recette : ${group.title}`}
                            className="-mx-1 -my-1 flex min-h-11 items-center rounded-lg px-1 text-left underline decoration-sauge decoration-2 underline-offset-4 focus-visible:outline-2 focus-visible:outline-sauge"
                          >
                            {title}
                          </button>
                        </RecipeSheet>
                      ) : (
                        title
                      )}
                      <p className="text-base font-semibold text-encre">
                        {portionsText(group.meals)}
                        {group.storageCounts &&
                          (step.op === 'congeler'
                            ? ` : ${group.storageCounts.congelateur} au congélateur`
                            : ` : ${group.storageCounts.frigo} au frigo, ${group.storageCounts.congelateur} au congélateur`)}
                      </p>
                      {group.items.length > 0 && (
                        <ul aria-label={`Quantités : ${group.title}`} className="flex flex-col">
                          {group.items.map((item) => (
                            <li
                              key={item.foodId}
                              className="flex items-baseline justify-between gap-3 border-t border-bordure py-1.5 text-base first:border-t-0"
                            >
                              <span className="text-encre">{nameOf(item.foodId)}</span>
                              <span className="shrink-0 font-bold text-texte-secondaire tabular-nums">{item.grams} g</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {group.notes.map((note) => (
                        <p key={note} className="text-base leading-snug text-texte-secondaire">
                          {note}
                        </p>
                      ))}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {step.serves.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-base font-extrabold text-encre">Servira pour :</p>
              <ul aria-label="Servira pour" className="flex flex-wrap gap-2">
                {step.serves.map((meal) => (
                  <li
                    key={`${meal.day}-${meal.slot}`}
                    aria-label={longMeal(meal)}
                    className="rounded-full bg-lisse-fond px-3 py-1 text-base font-bold text-lisse-texte"
                  >
                    {shortMeal(meal)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </>
  )
}

function DoneView({
  week,
  headingRef,
  onGoToWeek,
  onReview,
}: {
  week: Week
  headingRef: RefObject<HTMLHeadingElement | null>
  onGoToWeek?: () => void
  onReview: () => void
}) {
  const plan = useMemo(() => defrostPlan(week.meals), [week.meals])
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <header className="flex flex-col items-center gap-2 text-center">
        <span
          aria-hidden="true"
          className="flex size-14 items-center justify-center rounded-full bg-lisse-fond text-lisse-texte"
        >
          <Check width={28} height={28} />
        </span>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="rounded text-2xl font-extrabold text-encre focus-visible:outline-2 focus-visible:outline-sauge"
        >
          Session terminée
        </h1>
      </header>

      <section className="flex flex-col gap-3 rounded-[16px] border border-bordure bg-carte p-4">
        <div className="flex items-center gap-2">
          <Snowflake width={20} height={20} aria-hidden="true" className="text-texte-secondaire" />
          <h2 className="text-lg font-extrabold text-encre">Pensez à sortir du congélateur</h2>
        </div>
        {plan.length === 0 ? (
          <p className="text-base text-texte-secondaire">Rien à décongeler cette semaine.</p>
        ) : (
          plan.map((group) => (
            <div key={group.day} className="flex flex-col gap-1">
              <h3 className="text-base font-extrabold text-encre">{`À sortir ${group.day}`}</h3>
              <ul className="flex flex-col gap-1">
                {group.items.map((line) => (
                  <li key={line} className="text-base text-encre">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>

      <div className="flex flex-col gap-3">
        <Button size="lg" onClick={onGoToWeek} className="rounded-full font-bold">
          Retour à la semaine
        </Button>
        <Button size="lg" variant="outline" onClick={onReview} className="rounded-full font-bold">
          Revoir les étapes
        </Button>
      </div>
    </div>
  )
}

function Session({
  week,
  steps,
  totalMinutes,
  foods,
  onGoToWeek,
}: {
  week: Week
  steps: BatchStep[]
  totalMinutes: number
  foods: Food[]
  onGoToWeek?: () => void
}) {
  const count = steps.length
  const [index, setIndex] = useState(() => readStoredStep(week.mondayISO, steps))
  const [done, setDone] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const { unsupported } = useWakeLock()

  const headingRef = useRef<HTMLHeadingElement>(null)
  const shown = useRef({ index, done })
  useEffect(() => {
    // Le focus suit le changement d'étape (jamais au premier affichage) : lecteur d'écran et clavier restent au bon endroit.
    if (shown.current.index === index && shown.current.done === done) return
    shown.current = { index, done }
    headingRef.current?.focus()
  }, [index, done])

  function goTo(target: number) {
    const clamped = Math.min(Math.max(target, 0), count - 1)
    setIndex(clamped)
    setDone(false)
    setAnnouncement(`Étape ${clamped + 1} sur ${count} : ${steps[clamped].title}`)
    writeStoredStep(week.mondayISO, clamped, steps)
  }

  if (done) {
    return <DoneView week={week} headingRef={headingRef} onGoToWeek={onGoToWeek} onReview={() => goTo(0)} />
  }

  const step = steps[index]
  const isLast = index === count - 1

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 pb-2">
      <header className="flex items-start justify-between gap-3">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="rounded text-xl font-extrabold text-encre focus-visible:outline-2 focus-visible:outline-sauge"
        >
          {`Étape ${index + 1} sur ${count}`}
        </h1>
        <p className="flex items-center gap-1.5 pt-1 text-base font-bold text-texte-secondaire">
          <Clock width={18} height={18} aria-hidden="true" />
          {`${formatDuration(totalMinutes)} en tout`}
        </p>
      </header>

      <div
        role="progressbar"
        aria-label="Progression de la session"
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuenow={index + 1}
        aria-valuetext={`Étape ${index + 1} sur ${count}`}
        className="flex gap-1.5"
      >
        {steps.map((s, i) => (
          <span
            key={s.id}
            data-segment
            data-filled={i <= index ? 'true' : 'false'}
            className={cn('h-2 flex-1 rounded-full', i <= index ? 'bg-sauge' : 'bg-[#EADFCC]')}
          />
        ))}
      </div>

      <StepCard step={step} foods={foods} week={week} />

      {unsupported && (
        <p className="text-center text-base text-texte-secondaire">L&apos;écran peut s&apos;éteindre pendant la cuisine.</p>
      )}

      {/* Barre d'actions épinglée au-dessus de la barre d'onglets : toujours à portée de pouce, même avec une longue liste. */}
      <div
        data-testid="batch-actions"
        className="sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] z-10 -mx-4 flex gap-3 border-t border-bordure bg-fond px-4 py-3"
      >
        <Button
          size="lg"
          variant="outline"
          disabled={index === 0}
          onClick={() => goTo(index - 1)}
          className="rounded-full border-bordure font-bold"
        >
          <ArrowLeft aria-hidden="true" />
          Retour
        </Button>
        {isLast ? (
          <Button size="lg" onClick={() => setDone(true)} className="flex-1 rounded-full font-bold">
            <Check aria-hidden="true" />
            Terminer la session
          </Button>
        ) : (
          <Button size="lg" onClick={() => goTo(index + 1)} className="flex-1 rounded-full font-bold">
            Étape suivante
            <ArrowRight aria-hidden="true" />
          </Button>
        )}
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </div>
  )
}

export function BatchScreen({ onGoToWeek }: { onGoToWeek?: () => void }) {
  const { week, foods, loading } = useAppState()
  const sequence = useMemo(() => (week ? buildBatchSequence(week) : null), [week])

  if (loading && !week) {
    return (
      <p role="status" className="text-texte-secondaire">
        Chargement…
      </p>
    )
  }

  if (!week || !sequence || sequence.steps.length === 0) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <EmptyState onGoToWeek={onGoToWeek} />
      </div>
    )
  }

  return (
    <Session
      // Semaine ou déroulé différents : on repart d'un état neuf (la position enregistrée est alors revérifiée).
      key={`${week.mondayISO}:${signatureOf(sequence.steps)}`}
      week={week}
      steps={sequence.steps}
      totalMinutes={sequence.totalMinutes}
      foods={foods}
      onGoToWeek={onGoToWeek}
    />
  )
}
