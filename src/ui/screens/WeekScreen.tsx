import { cn } from 'cn'
import { Bookmark, BookOpen, Check, Loader2, RefreshCw, Snowflake, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { budgetFor, makeGenerator, type GenerationBudget, type TrackedGenerator } from '../../ai/generate'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { AGE_BANDS } from '../../domain/ages'
import { composeWeek, replaceMeal, WeekIncompleteError } from '../../domain/planner'
import { eatingMonday, planningMonday, seasonalHighlights, seasonMonthOf } from '../../domain/season'
import { defrostPlan } from '../../domain/storage'
import type { AgeBandId, Day, Food, Meal, Recipe, Week } from '../../domain/types'
import { clearStoredBatchStep, hasStoredBatchStep } from '../batchProgress'
import { describeGenerationError, NO_KEY_MESSAGE, SAVE_WEEK_MESSAGE } from '../errors'
import { RecipeSheet } from '../RecipeSheet'
import { useAppState, usePhotoUrl, useServices, type GenerationTarget } from '../services'
import { RecipeThumb, TextureChip } from '../visuals'

const BAND_IDS = Object.keys(AGE_BANDS) as AgeBandId[]

/** Recettes à générer au plus : 12 repas, un plat et un fruit chacun (une semaine entière), ou le plat et le fruit d'un repas. */
const WEEK_SLOTS = 24
const MEAL_SLOTS = 2

const isBandId = (value: string): value is AgeBandId => value in AGE_BANDS

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const SHORT_DATE = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' })

/** « 21 déc. » : le lundi est lu comme une date locale (jamais décalé par le fuseau). */
function shortDate(mondayISO: string): string {
  const [y, m, d] = mondayISO.split('-').map(Number)
  return SHORT_DATE.format(new Date(y, m - 1, d))
}

const DB_ERROR_ID = 'week-db-error'

type Busy = GenerationTarget

type View = 'current' | 'next'

/** Jour de la semaine (heure locale) d'une date : lundi à samedi, undefined le dimanche. */
const DAY_BY_INDEX: (Day | undefined)[] = [undefined, 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const REPLACE_WARNING = 'Vos cases cochées et votre avancement dans la session seront réinitialisés.'

function MealThumb({ recipe }: { recipe: Recipe }) {
  const { foods } = useAppState()
  const photoUrl = usePhotoUrl(recipe)
  return (
    <span aria-hidden="true" className="shrink-0">
      <RecipeThumb recipe={recipe} foods={foods} size={48} photoUrl={photoUrl} />
    </span>
  )
}

const SEE_RECIPE =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-sauge hover:bg-lisse-fond focus-visible:outline-2 focus-visible:outline-sauge'

function MealRow({
  meal,
  index,
  band,
  savedIds,
  busy,
  locked,
  readOnly,
  foods,
  onReplace,
  onKeep,
}: {
  meal: Meal
  index: number
  band: AgeBandId
  savedIds: ReadonlySet<string>
  busy: Busy | null
  /** Base indisponible : remplacer et garder restent visibles mais inactifs. */
  locked: boolean
  /** Semaine en cours : lecture seule, ni « Remplacer » ni « Garder ». */
  readOnly: boolean
  foods: Food[]
  onReplace: (index: number) => void
  onKeep: (recipes: Recipe[]) => void
}) {
  const slotLabel = capitalise(meal.slot)
  const texture = meal.main.textures[band]
  const generated = [meal.main, meal.fruit].filter((r) => r.origin === 'generee')
  const unsaved = generated.filter((r) => !savedIds.has(r.id))
  const replacing = busy?.kind === 'meal' && busy.index === index

  return (
    <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
      <MealThumb recipe={meal.main} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-xs font-bold tracking-wide text-texte-secondaire uppercase">
          {slotLabel}
          {texture && <TextureChip texture={texture} />}
        </p>
        <p className="text-base leading-snug font-bold text-encre">{meal.main.title}</p>
        <p className="text-sm leading-snug text-texte-secondaire">{`+ ${meal.fruit.title}`}</p>
        <div className="mt-1 -ml-2 flex flex-wrap items-center gap-x-1">
          <RecipeSheet recipe={meal.main} band={band} foods={foods}>
            <button type="button" aria-label={`Voir la recette : ${meal.main.title}`} className={SEE_RECIPE}>
              <BookOpen width={18} height={18} aria-hidden="true" />
              Voir la recette
            </button>
          </RecipeSheet>
          <RecipeSheet recipe={meal.fruit} band={band} foods={foods}>
            <button type="button" aria-label={`Voir la recette : ${meal.fruit.title}`} className={SEE_RECIPE}>
              Voir le fruit
            </button>
          </RecipeSheet>
        </div>
        {!readOnly &&
          (unsaved.length > 0 ? (
            <button
              type="button"
              onClick={() => onKeep(unsaved)}
              disabled={locked}
              aria-describedby={locked ? DB_ERROR_ID : undefined}
              aria-label={`Garder la recette du ${meal.day} ${meal.slot} : ${meal.main.title}`}
              className="mt-1 -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-sauge hover:bg-lisse-fond focus-visible:outline-2 focus-visible:outline-sauge disabled:opacity-50"
            >
              <Bookmark width={18} height={18} aria-hidden="true" />
              Garder
            </button>
          ) : (
            generated.length > 0 && (
              <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-lisse-texte">
                <Check width={16} height={16} aria-hidden="true" />
                Gardée
              </p>
            )
          ))}
      </div>
      {!readOnly && (
        <button
          type="button"
          onClick={() => onReplace(index)}
          disabled={busy !== null || locked}
          aria-describedby={locked ? DB_ERROR_ID : undefined}
          aria-label={`Remplacer le repas du ${meal.day} ${meal.slot}`}
          className="flex size-11 shrink-0 items-center justify-center rounded-full border border-bordure bg-fond text-sauge transition-colors hover:bg-lisse-fond focus-visible:outline-2 focus-visible:outline-sauge disabled:opacity-50"
        >
          <RefreshCw width={20} height={20} aria-hidden="true" className={cn(replacing && 'animate-spin')} />
        </button>
      )}
    </li>
  )
}

function ViewSwitch({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  const option = (id: View, label: string) => (
    <button
      type="button"
      aria-pressed={view === id}
      onClick={() => onChange(id)}
      className={cn(
        'min-h-11 rounded-full px-3 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-sauge',
        view === id ? 'bg-sauge text-white' : 'text-texte-secondaire hover:bg-lisse-fond',
      )}
    >
      {label}
    </button>
  )
  return (
    <div
      role="group"
      aria-label="Semaine affichée"
      className="grid grid-cols-2 gap-1 rounded-full border border-bordure bg-carte p-1"
    >
      {option('current', 'Cette semaine')}
      {option('next', 'Semaine prochaine')}
    </div>
  )
}

export function WeekScreen({ onStartSession }: { onStartSession: () => void }) {
  const { db, now, aiFactory } = useServices()
  const {
    planningWeek,
    currentWeek,
    settings,
    foods,
    loading,
    dbError,
    generating,
    generationTarget,
    generationError,
    runGeneration,
    setGenerationError,
    generatedPool,
    addToGeneratedPool,
    clearGeneratedPool,
    saveWeek,
    updateSettings,
  } = useAppState()

  const [choice, setChoice] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingBand, setPendingBand] = useState<AgeBandId | null>(null)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const proposalButton = useRef<HTMLButtonElement>(null)
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(new Set())
  // L'état de génération vit dans AppState : il survit à un changement d'onglet (démontage de cet écran).
  const busy: Busy | null = generating ? (generationTarget ?? { kind: 'week' }) : null
  // Sans base de données, rien ne peut être composé ni gardé : les actions restent visibles mais inactives.
  const locked = generating || dbError !== null
  const lockedHint = dbError ? DB_ERROR_ID : undefined

  const view: View = choice ?? (currentWeek ? 'current' : 'next')
  const readOnly = view === 'current'
  const week = readOnly ? currentWeek : planningWeek
  const today = DAY_BY_INDEX[now().getDay()]

  // Recettes déjà gardées dans la bibliothèque (l'écran peut être remonté après un changement d'onglet).
  useEffect(() => {
    let cancelled = false
    db.recipes
      .all()
      .then((recipes) => {
        if (!cancelled) setSavedIds((current) => new Set([...current, ...recipes.map((r) => r.id)]))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [db])

  const mondayISO = readOnly
    ? (currentWeek?.mondayISO ?? eatingMonday(now()))
    : (planningWeek?.mondayISO ?? planningMonday(now()))
  const month = seasonMonthOf(mondayISO ?? planningMonday(now()))
  const highlights = seasonalHighlights(month, foods, 4)
  const defrostToday =
    readOnly && currentWeek && today ? (defrostPlan(currentWeek.meals).find((g) => g.day === today)?.items ?? []) : []

  /**
   * Lance une génération (semaine ou repas) : sans clé, rien n'est appelé ; en cas d'erreur, rien n'est
   * enregistré et la semaine affichée reste celle d'avant. Une seule génération à la fois dans toute
   * l'application (AppState.runGeneration) ; l'erreur est gardée dans AppState si l'écran est démonté.
   * `onSaved` : nettoyage fait seulement une fois la nouvelle semaine enregistrée. Le travail déjà validé n'est
   * jamais perdu : le travail reçoit `track` pour déclarer ses générateurs ; si la composition ou l'enregistrement
   * échoue, les recettes valides qu'ils ont produites rejoignent le réservoir de l'application (réutilisé par la
   * tentative suivante) ; une semaine enregistrée vide ce réservoir.
   */
  async function generate(target: Busy, job: (track: (g: TrackedGenerator) => void) => Promise<Week>, onSaved?: () => void) {
    if (generating || dbError) return
    setError(null)
    if (!settings.apiKey) {
      setError(NO_KEY_MESSAGE)
      return
    }
    await runGeneration(async () => {
      const generators: TrackedGenerator[] = []
      const keepWork = () => addToGeneratedPool(generators.flatMap((g) => g.accepted()))
      let next: Week
      try {
        next = await job((g) => generators.push(g))
      } catch (e) {
        keepWork()
        setGenerationError(describeGenerationError(e))
        return
      }
      try {
        await saveWeek(next)
      } catch {
        keepWork()
        setGenerationError(SAVE_WEEK_MESSAGE)
        return
      }
      clearGeneratedPool()
      onSaved?.()
    }, target)
  }

  async function context(
    forMonday: string,
    band: AgeBandId,
    budget: GenerationBudget,
    track: (g: TrackedGenerator) => void,
    extraAvoid: string[] = [],
  ) {
    const [library, history, recentTitles] = await Promise.all([
      db.recipes.all(),
      db.weeks.recentRecipeIds(forMonday, 4),
      db.weeks.recentTitles(forMonday, 4),
    ])
    const excludedAllergens = settings.excludedAllergens
    const generator = makeGenerator(
      aiFactory({ ...settings, band }),
      { band, month: seasonMonthOf(forMonday), foods, excludedAllergens },
      { budget },
    )
    track(generator)
    return {
      mondayISO: forMonday,
      band,
      // Les recettes déjà validées par une tentative échouée repartent dans la bibliothèque (recontrôlées par le planificateur).
      library: [...library, ...generatedPool],
      history,
      foods,
      generator,
      excludedAllergens,
      avoidTitles: [...new Set([...recentTitles, ...extraAvoid])],
    }
  }

  /**
   * `differentFrom` : « Autre proposition » ne doit pas redonner la même semaine, donc les recettes de la
   * semaine affichée rejoignent l'historique (ids) et ses titres sont évités. Si la bibliothèque est trop
   * petite pour cela, on retente une seule fois sans cette exclusion avant de signaler l'erreur. Le budget
   * d'appels IA est unique pour toute l'action, nouvelle tentative comprise (96 appels pour 24 recettes à
   * générer au plus), et la nouvelle tentative repart aussi des recettes valides de la première.
   */
  const composeFor = (band: AgeBandId, differentFrom?: Week | null) => {
    const replaced = planningWeek
    return generate(
      { kind: 'week' },
      async (track) => {
        const budget = budgetFor(WEEK_SLOTS)
        const monday = planningMonday(now())
        const currentTitles = differentFrom ? differentFrom.meals.flatMap((m) => [m.main.title, m.fruit.title]) : []
        const input = await context(monday, band, budget, track, currentTitles)
        const currentIds = differentFrom ? differentFrom.meals.flatMap((m) => [m.main.id, m.fruit.id]) : []
        if (currentIds.length === 0) return composeWeek(input)
        try {
          return await composeWeek({ ...input, history: [...input.history, ...currentIds] })
        } catch (e) {
          if (e instanceof WeekIncompleteError) {
            const without = new Set(currentTitles)
            return composeWeek({
              ...input,
              library: [...input.library, ...input.generator.accepted()],
              avoidTitles: input.avoidTitles.filter((t) => !without.has(t)),
            })
          }
          throw e
        }
      },
      // La nouvelle semaine repart sans case cochée : l'avancement enregistré de l'ancienne n'a plus de sens.
      () => {
        if (replaced) clearStoredBatchStep(replaced.mondayISO)
      },
    )
  }

  const replaceAt = (index: number) =>
    planningWeek &&
    generate({ kind: 'meal', index }, async (track) => {
      const input = await context(planningWeek.mondayISO, planningWeek.band, budgetFor(MEAL_SLOTS), track)
      return replaceMeal(planningWeek, index, input)
    })

  async function changeBand(value: string) {
    if (!isBandId(value) || value === settings.band) return
    setError(null)
    try {
      await updateSettings({ band: value })
    } catch {
      setError("Impossible d'enregistrer ce réglage.")
      return
    }
    if (planningWeek) setPendingBand(value)
  }

  async function keep(recipes: Recipe[]) {
    if (dbError) return
    try {
      for (const recipe of recipes) await db.recipes.put(recipe)
      setSavedIds((current) => new Set([...current, ...recipes.map((r) => r.id)]))
      setError(null)
    } catch {
      setError("Impossible d'enregistrer la recette.")
    }
  }

  function confirmRegeneration() {
    const band = pendingBand
    setPendingBand(null)
    if (band) void composeFor(band)
  }

  function confirmNewProposal() {
    setConfirmReplace(false)
    if (planningWeek) void composeFor(settings.band, planningWeek)
  }

  /** Cases cochées ou avancement enregistré dans la session : ce que le remplacement de la semaine effacerait. */
  const loseProgress = planningWeek ? planningWeek.checked.length > 0 || hasStoredBatchStep(planningWeek.mondayISO) : false

  const days = week ? groupByDay(week.meals) : []
  const shownError = error ?? generationError

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-texte-secondaire">
            {mondayISO ? `Semaine du ${shortDate(mondayISO)}` : 'Aucune semaine en cours'}
          </p>
          <h1 className="text-2xl font-extrabold text-encre">Vos 12 repas</h1>
        </div>
        {readOnly ? (
          week && (
            <p className="shrink-0 rounded-full border border-sauge px-4 py-2.5 text-sm font-bold text-sauge">
              {AGE_BANDS[week.band].label}
            </p>
          )
        ) : (
          <Select value={settings.band} onValueChange={(v) => void changeBand(v)} disabled={locked || loading}>
            <SelectTrigger
              aria-label={`Tranche d'âge : ${AGE_BANDS[settings.band].label}`}
              className="h-11 shrink-0 rounded-full border-sauge bg-sauge px-4 font-bold text-white shadow-none [&_svg:not([class*='text-'])]:text-white [&_svg]:opacity-100"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {BAND_IDS.map((id) => (
                <SelectItem key={id} value={id} className="min-h-11">
                  {AGE_BANDS[id].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </header>

      <ViewSwitch view={view} onChange={setChoice} />

      {highlights.length > 0 && (
        <ul aria-label="De saison ce mois-ci" className="flex flex-wrap gap-2">
          {highlights.map((food) => (
            <li
              key={food.id}
              className="rounded-full border border-abricot bg-ecrase-fond px-3 py-1 text-sm font-semibold text-ecrase-texte"
            >
              {food.name}
            </li>
          ))}
        </ul>
      )}

      {!readOnly && week && week.band !== settings.band && (
        <p className="rounded-[16px] border border-bordure bg-carte px-4 py-3 text-sm text-texte-secondaire">
          {`Cette semaine a été composée pour ${AGE_BANDS[week.band].label}`}
        </p>
      )}

      {busy && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-[16px] border border-bordure bg-lisse-fond px-4 py-3 font-semibold text-lisse-texte"
        >
          <Loader2 className="animate-spin" width={22} height={22} aria-hidden="true" />
          {busy.kind === 'week' ? 'Je compose votre semaine…' : 'Je cherche un autre repas…'}
        </div>
      )}

      {dbError && (
        <div
          id={DB_ERROR_ID}
          role="alert"
          className="rounded-[16px] border border-morceaux-texte/30 bg-morceaux-fond px-4 py-3 text-sm font-semibold text-morceaux-texte"
        >
          {dbError}
          <span className="block font-normal">
            Rien ne peut être composé ni gardé tant que les données sont inaccessibles : rouvrez l&apos;application
            hors navigation privée.
          </span>
        </div>
      )}

      {shownError && (
        <div
          role="alert"
          className="rounded-[16px] border border-morceaux-texte/30 bg-morceaux-fond px-4 py-3 text-sm font-semibold whitespace-pre-line text-morceaux-texte"
        >
          {shownError}
        </div>
      )}

      {loading && !week && (
        <p role="status" className="text-texte-secondaire">
          Chargement…
        </p>
      )}

      {!loading && !week && readOnly && (
        <section className="flex flex-col items-center gap-3 rounded-[16px] border border-bordure bg-carte p-6 text-center">
          <h2 className="text-lg font-extrabold text-encre">Pas de semaine en cours</h2>
          <p className="text-texte-secondaire">
            La semaine en cours s&apos;affiche ici du lundi au samedi, une fois composée la semaine d&apos;avant.
          </p>
          <Button
            size="lg"
            variant="outline"
            onClick={() => setChoice('next')}
            className="rounded-full border-sauge font-bold text-sauge"
          >
            Voir la semaine prochaine
          </Button>
        </section>
      )}

      {!loading && !week && !readOnly && (
        <section className="flex flex-col items-center gap-3 rounded-[16px] border border-bordure bg-carte p-6 text-center">
          <Sparkles width={32} height={32} aria-hidden="true" className="text-abricot" />
          <h2 className="text-lg font-extrabold text-encre">Composez votre première semaine</h2>
          <p className="text-texte-secondaire">
            Douze repas de saison, adaptés à l&apos;âge de bébé, prêts pour une seule session le dimanche.
          </p>
          <Button
            size="lg"
            onClick={() => void composeFor(settings.band)}
            disabled={locked}
            aria-describedby={lockedHint}
            className="rounded-full px-6 font-bold"
          >
            Composer la semaine
          </Button>
        </section>
      )}

      {defrostToday.length > 0 && (
        <section
          aria-labelledby="defrost-today-title"
          className="rounded-[16px] border border-bordure bg-lisse-fond p-4 text-lisse-texte"
        >
          <h2 id="defrost-today-title" className="mb-2 flex items-center gap-2 text-lg font-extrabold">
            <Snowflake width={20} height={20} aria-hidden="true" />À sortir du congélateur aujourd&apos;hui
          </h2>
          <ul className="flex flex-col gap-1 text-base font-semibold">
            {defrostToday.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {week && (
        <>
          {days.map(({ day, meals }) => {
            const isToday = readOnly && day === today
            return (
              <article
                key={day}
                aria-current={isToday ? 'date' : undefined}
                className={cn(
                  'rounded-[16px] border bg-carte p-4',
                  isToday ? 'border-sauge ring-2 ring-sauge' : 'border-bordure',
                )}
              >
                <h2 className="mb-3 flex items-center gap-2 text-lg font-extrabold text-encre">
                  {capitalise(day)}
                  {isToday && (
                    <span className="rounded-full bg-sauge px-2.5 py-0.5 text-xs font-bold text-white">
                      Aujourd&apos;hui
                    </span>
                  )}
                </h2>
                <ul>
                  {meals.map(({ meal, index }) => (
                    <MealRow
                      key={`${meal.day}-${meal.slot}`}
                      meal={meal}
                      index={index}
                      band={week.band}
                      savedIds={savedIds}
                      busy={busy}
                      locked={dbError !== null}
                      readOnly={readOnly}
                      foods={foods}
                      onReplace={(i) => void replaceAt(i)}
                      onKeep={(recipes) => void keep(recipes)}
                    />
                  ))}
                </ul>
              </article>
            )
          })}

          {!readOnly && (
            <div className="flex flex-col gap-3 pt-2">
              <Button size="lg" onClick={onStartSession} className="rounded-full font-bold">
                Lancer la session du dimanche
              </Button>
              <Button
                ref={proposalButton}
                size="lg"
                variant="outline"
                onClick={() => setConfirmReplace(true)}
                disabled={locked}
                aria-describedby={lockedHint}
                className="rounded-full border-sauge font-bold text-sauge"
              >
                Autre proposition
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog open={pendingBand !== null} onOpenChange={(open) => !open && setPendingBand(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Régénérer la semaine pour ${pendingBand ? AGE_BANDS[pendingBand].label : ''} ?`}</DialogTitle>
            <DialogDescription>
              Les 12 repas seront recomposés pour cette tranche d&apos;âge. Vous pouvez aussi garder la semaine
              actuelle.
              {loseProgress && ` ${REPLACE_WARNING}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingBand(null)} className="rounded-full">
              Garder la semaine actuelle
            </Button>
            <Button onClick={confirmRegeneration} className="rounded-full font-bold">
              Régénérer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmReplace} onOpenChange={setConfirmReplace}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            // Pas de DialogTrigger : on rend le focus au bouton qui a ouvert la confirmation.
            event.preventDefault()
            proposalButton.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>Remplacer cette semaine par une nouvelle proposition ?</DialogTitle>
            <DialogDescription>
              Les 12 repas seront recomposés.
              {loseProgress && ` ${REPLACE_WARNING}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmReplace(false)} className="rounded-full">
              Garder cette semaine
            </Button>
            <Button onClick={confirmNewProposal} className="rounded-full font-bold">
              Remplacer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Regroupe les repas par jour (dans l'ordre de la semaine) en gardant l'indice de chaque repas. */
function groupByDay(meals: Meal[]): { day: Meal['day']; meals: { meal: Meal; index: number }[] }[] {
  const groups: { day: Meal['day']; meals: { meal: Meal; index: number }[] }[] = []
  meals.forEach((meal, index) => {
    const last = groups[groups.length - 1]
    if (last && last.day === meal.day) last.meals.push({ meal, index })
    else groups.push({ day: meal.day, meals: [{ meal, index }] })
  })
  return groups
}
