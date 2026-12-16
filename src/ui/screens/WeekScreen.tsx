import { cn } from 'cn'
import { Bookmark, Check, Loader2, RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { makeGenerator } from '../../ai/generate'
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
import { planningMonday, seasonalHighlights, seasonMonthOf } from '../../domain/season'
import type { AgeBandId, Meal, Recipe, Week } from '../../domain/types'
import { describeGenerationError, NO_KEY_MESSAGE, SAVE_WEEK_MESSAGE } from '../errors'
import { useAppState, usePhotoUrl, useServices } from '../services'
import { RecipeThumb, TextureChip } from '../visuals'

const BAND_IDS = Object.keys(AGE_BANDS) as AgeBandId[]

const isBandId = (value: string): value is AgeBandId => value in AGE_BANDS

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const SHORT_DATE = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' })

/** « 21 déc. » : le lundi est lu comme une date locale (jamais décalé par le fuseau). */
function shortDate(mondayISO: string): string {
  const [y, m, d] = mondayISO.split('-').map(Number)
  return SHORT_DATE.format(new Date(y, m - 1, d))
}

const DB_ERROR_ID = 'week-db-error'

type Busy = { kind: 'week' } | { kind: 'meal'; index: number }

function MealThumb({ recipe }: { recipe: Recipe }) {
  const { foods } = useAppState()
  const photoUrl = usePhotoUrl(recipe)
  return (
    <span aria-hidden="true" className="shrink-0">
      <RecipeThumb recipe={recipe} foods={foods} size={48} photoUrl={photoUrl} />
    </span>
  )
}

function MealRow({
  meal,
  index,
  band,
  savedIds,
  busy,
  locked,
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
        {unsaved.length > 0 ? (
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
        )}
      </div>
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
    </li>
  )
}

export function WeekScreen({ onStartSession }: { onStartSession: () => void }) {
  const { db, now, aiFactory } = useServices()
  const { week, settings, foods, loading, dbError, saveWeek, updateSettings } = useAppState()

  const [busy, setBusy] = useState<Busy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingBand, setPendingBand] = useState<AgeBandId | null>(null)
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(new Set())
  const running = useRef(false)
  // Sans base de données, rien ne peut être composé ni gardé : les actions restent visibles mais inactives.
  const locked = busy !== null || dbError !== null
  const lockedHint = dbError ? DB_ERROR_ID : undefined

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

  const mondayISO = week?.mondayISO ?? planningMonday(now())
  const month = seasonMonthOf(mondayISO)
  const highlights = seasonalHighlights(month, foods, 4)

  /**
   * Lance une génération (semaine ou repas) : sans clé, rien n'est appelé ; en cas d'erreur, rien n'est
   * enregistré et la semaine affichée reste celle d'avant.
   */
  async function generate(state: Busy, job: () => Promise<Week>) {
    if (running.current || dbError) return
    setError(null)
    if (!settings.apiKey) {
      setError(NO_KEY_MESSAGE)
      return
    }
    running.current = true
    setBusy(state)
    try {
      let next: Week
      try {
        next = await job()
      } catch (e) {
        setError(describeGenerationError(e))
        return
      }
      try {
        await saveWeek(next)
      } catch {
        setError(SAVE_WEEK_MESSAGE)
      }
    } finally {
      running.current = false
      setBusy(null)
    }
  }

  async function context(forMonday: string, band: AgeBandId) {
    const [library, history] = await Promise.all([db.recipes.all(), db.weeks.recentRecipeIds(forMonday, 4)])
    const generator = makeGenerator(aiFactory({ ...settings, band }), {
      band,
      month: seasonMonthOf(forMonday),
      foods,
    })
    return { mondayISO: forMonday, band, library, history, foods, generator }
  }

  /**
   * `differentFrom` : « Autre proposition » ne doit pas redonner la même semaine, donc les recettes de la
   * semaine affichée rejoignent l'historique. Si la bibliothèque est trop petite pour cela, on retente une
   * seule fois sans cette exclusion avant de signaler l'erreur.
   */
  const composeFor = (band: AgeBandId, differentFrom?: Week | null) =>
    generate({ kind: 'week' }, async () => {
      const input = await context(planningMonday(now()), band)
      const current = differentFrom ? differentFrom.meals.flatMap((m) => [m.main.id, m.fruit.id]) : []
      if (current.length === 0) return composeWeek(input)
      try {
        return await composeWeek({ ...input, history: [...input.history, ...current] })
      } catch (e) {
        if (e instanceof WeekIncompleteError) return composeWeek(input)
        throw e
      }
    })

  const replaceAt = (index: number) =>
    week &&
    generate({ kind: 'meal', index }, async () =>
      replaceMeal(week, index, await context(week.mondayISO, week.band)),
    )

  async function changeBand(value: string) {
    if (!isBandId(value) || value === settings.band) return
    setError(null)
    try {
      await updateSettings({ band: value })
    } catch {
      setError("Impossible d'enregistrer ce réglage.")
      return
    }
    if (week) setPendingBand(value)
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

  const days = week ? groupByDay(week.meals) : []

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-texte-secondaire">{`Semaine du ${shortDate(mondayISO)}`}</p>
          <h1 className="text-2xl font-extrabold text-encre">Vos 12 repas</h1>
        </div>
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
      </header>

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

      {week && week.band !== settings.band && (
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

      {error && (
        <div
          role="alert"
          className="rounded-[16px] border border-morceaux-texte/30 bg-morceaux-fond px-4 py-3 text-sm font-semibold whitespace-pre-line text-morceaux-texte"
        >
          {error}
        </div>
      )}

      {loading && !week && (
        <p role="status" className="text-texte-secondaire">
          Chargement…
        </p>
      )}

      {!loading && !week && (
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

      {week && (
        <>
          {days.map(({ day, meals }) => (
            <article key={day} className="rounded-[16px] border border-bordure bg-carte p-4">
              <h2 className="mb-3 text-lg font-extrabold text-encre">{capitalise(day)}</h2>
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
                    onReplace={(i) => void replaceAt(i)}
                    onKeep={(recipes) => void keep(recipes)}
                  />
                ))}
              </ul>
            </article>
          ))}

          <div className="flex flex-col gap-3 pt-2">
            <Button size="lg" onClick={onStartSession} className="rounded-full font-bold">
              Lancer la session du dimanche
            </Button>
            <Button
              size="lg"
              variant="outline"
              onClick={() => void composeFor(settings.band, week)}
              disabled={locked}
              aria-describedby={lockedHint}
              className="rounded-full border-sauge font-bold text-sauge"
            >
              Autre proposition
            </Button>
          </div>
        </>
      )}

      <Dialog open={pendingBand !== null} onOpenChange={(open) => !open && setPendingBand(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`Régénérer la semaine pour ${pendingBand ? AGE_BANDS[pendingBand].label : ''} ?`}</DialogTitle>
            <DialogDescription>
              Les 12 repas seront recomposés pour cette tranche d&apos;âge. Vous pouvez aussi garder la semaine
              actuelle.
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
