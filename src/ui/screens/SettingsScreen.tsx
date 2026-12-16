import { cn } from 'cn'
import {
  Archive,
  Baby,
  BookPlus,
  ShieldAlert,
  Check,
  Download,
  Eye,
  EyeOff,
  Info,
  Library,
  Link2,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { AiError } from '../../ai/client'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { ALLERGENS } from '../../data/allergens'
import { DATA_STATUS } from '../../data/sources'
import { BackupError, exportData, importData } from '../../db/backup'
import { DEFAULT_SETTINGS, type Settings } from '../../db/db'
import { AGE_BANDS } from '../../domain/ages'
import { planningMonday, seasonMonthOf } from '../../domain/season'
import type { AgeBandId, Recipe } from '../../domain/types'
import { importRecipe, type ImportInput } from '../../import/importRecipe'
import { fetchImage, fetchPage, RelayError } from '../../import/relayClient'
import { isAllowedRelayUrl, RELAY_ADDRESS_ERROR } from '../../import/relayUrl'
import { describeGenerationError, NO_KEY_MESSAGE } from '../errors'
import { useAppState, useServices } from '../services'
import { RecipeThumb } from '../visuals'

const BAND_IDS = Object.keys(AGE_BANDS) as AgeBandId[]
const isBandId = (value: string): value is AgeBandId => value in AGE_BANDS

// --- Textes ------------------------------------------------------------------------------------

const SAVED = 'Enregistré'
const SAVE_FAILED = "Impossible d'enregistrer ce réglage."
const DELETE_FAILED = 'Impossible de supprimer la recette.'
const LIBRARY_EMPTY = "Aucune recette gardée pour l'instant."
const KEY_HELP = "La clé reste sur cet appareil et n'est jamais incluse dans la sauvegarde."
const TOKEN_HELP = "Le jeton reste sur cet appareil et n'est jamais inclus dans la sauvegarde."
/** Taille maximale d'un fichier de sauvegarde accepté (lu en mémoire). */
const MAX_BACKUP_BYTES = 20 * 1024 * 1024
const BACKUP_TOO_BIG = 'Ce fichier est trop volumineux pour être une sauvegarde.'
const RELAY_MISSING = "Ajoutez l'adresse du relais ci-dessus."
const NO_RECIPE_MESSAGE = "Aucune recette n'a été trouvée sur cette page."
const IMPORT_FAILED = "L'import a échoué."
const PHOTO_FAILED = "La photo n'a pas pu être récupérée."
const IMPORT_SAVED = 'Recette enregistrée dans la bibliothèque.'
const DISCLAIMER =
  "Cette application est une aide, pas un avis médical. Les tables d'aliments, d'âges et de portions sont provisoires : faites-les relire par votre pédiatre."

/** Noms français des tables de `DATA_STATUS`. */
const TABLE_LABELS: Record<string, string> = {
  foods: 'aliments',
  pairings: "associations d'aliments",
  portions: 'portions',
  ages: "tranches d'âge",
  storage: 'conservation',
  protein: 'variété des protéines',
}

function dataStatusLine(): string {
  const pending = Object.entries(DATA_STATUS.tables)
    .filter(([, table]) => table.provisional)
    .map(([name]) => TABLE_LABELS[name] ?? name)
  if (pending.length === 0) return 'Toutes les tables de référence ont été relues.'
  return `Tables encore provisoires : ${pending.join(', ')}.`
}

// --- Aides -------------------------------------------------------------------------------------

const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

/** AAAA-MM-JJ en heure locale. */
function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
}

/** Délai avant de révoquer l'adresse temporaire : certains navigateurs lisent le fichier après le clic. */
const REVOKE_DELAY_MS = 1000

// --- Briques d'interface -----------------------------------------------------------------------

const CARD = 'flex flex-col gap-3 rounded-[16px] border border-bordure bg-carte p-4'
const ALERT =
  'rounded-[16px] border border-morceaux-texte/30 bg-morceaux-fond px-4 py-3 text-sm font-semibold text-morceaux-texte'
const LABEL = 'text-sm font-bold text-encre'
const HINT = 'text-sm text-texte-secondaire'
const FIELD = 'rounded-xl border-texte-secondaire/60 bg-fond'

function Card({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={CARD}>
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-full bg-lisse-fond text-lisse-texte">
          <Icon width={18} height={18} />
        </span>
        <h2 id={headingId} className="text-lg font-extrabold text-encre">
          {title}
        </h2>
      </div>
      {children}
    </section>
  )
}

/** Zone de confirmation « Enregistré » : toujours présente, seul son texte change. */
function SaveStatus({ children }: { children?: ReactNode }) {
  return (
    <p role="status" className="min-h-5 text-sm font-semibold text-lisse-texte">
      {children}
    </p>
  )
}

interface SecretOptions {
  /** Une valeur est déjà enregistrée (elle n'est jamais affichée). */
  isSet: boolean
  savedText: string
  showLabel: string
  removeLabel: string
}

/**
 * Champ de réglage : la saisie vit dans un brouillon local ; elle est enregistrée à la sortie du champ ou avec
 * Entrée. Un champ secret n'affiche jamais la valeur enregistrée (le brouillon est vidé après l'enregistrement).
 */
function SettingField({
  label,
  savedValue = '',
  secret,
  type = 'text',
  hint,
  onSave,
  onEdit,
}: {
  label: string
  savedValue?: string
  secret?: SecretOptions
  type?: 'text' | 'url'
  hint?: ReactNode
  /** Reçoit la valeur nettoyée ; renvoie un message d'erreur, ou null une fois enregistrée. */
  onSave: (value: string) => Promise<string | null>
  onEdit: () => void
}) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)
  const saving = useRef(false)

  async function submit(value: string): Promise<boolean> {
    if (saving.current) return false
    saving.current = true
    try {
      const message = await onSave(value)
      if (message) {
        setError(message)
        return false
      }
      setDraft(null)
      setError(null)
      setReveal(false)
      return true
    } finally {
      saving.current = false
    }
  }

  async function commit() {
    if (draft === null) return
    const value = draft.trim()
    // Un secret vidé ou réduit à des espaces est une annulation : seul le bouton « Supprimer » l'efface.
    if (secret ? value === '' : value === savedValue) {
      setDraft(null)
      setError(null)
      return
    }
    await submit(value)
  }

  const shown = secret ? (draft ?? '') : (draft ?? savedValue)

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <div
        className="flex items-center gap-2"
        onBlur={(e) => {
          // Passer du champ au bouton d'affichage n'est pas une sortie : la saisie n'est enregistrée qu'en quittant l'ensemble.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void commit()
        }}
      >
        <Input
          id={id}
          type={secret && !reveal ? 'password' : type}
          value={shown}
          autoComplete={secret ? 'new-password' : 'off'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={secret?.isSet ? 'Saisir pour remplacer' : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={cn(hint && hintId, error && errorId) || undefined}
          className={FIELD}
          onChange={(e) => {
            setDraft(e.target.value)
            setError(null)
            onEdit()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void commit()
            }
          }}
        />
        {secret && (
          <button
            type="button"
            aria-pressed={reveal}
            aria-label={secret.showLabel}
            // Garde le focus dans le champ : afficher la saisie ne l'enregistre pas.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setReveal((r) => !r)}
            className="flex size-11 shrink-0 items-center justify-center rounded-full border border-bordure bg-fond text-sauge transition-colors hover:bg-lisse-fond focus-visible:outline-2 focus-visible:outline-sauge aria-pressed:bg-lisse-fond"
          >
            {reveal ? <EyeOff width={20} height={20} aria-hidden="true" /> : <Eye width={20} height={20} aria-hidden="true" />}
          </button>
        )}
      </div>
      {secret?.isSet && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-lisse-texte">
            <Check width={16} height={16} aria-hidden="true" />
            {secret.savedText}
          </p>
          <button
            type="button"
            onClick={() => {
              setDraft(null)
              void submit('')
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-morceaux-texte hover:bg-morceaux-fond focus-visible:outline-2 focus-visible:outline-morceaux-texte"
          >
            <Trash2 width={18} height={18} aria-hidden="true" />
            {secret.removeLabel}
          </button>
        </div>
      )}
      {hint && (
        <p id={hintId} className={HINT}>
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm font-semibold text-morceaux-texte">
          {error}
        </p>
      )}
    </div>
  )
}

// --- Écran -------------------------------------------------------------------------------------

type Outcome =
  | { kind: 'preview'; recipe: Recipe; adaptations: string[]; imageUrl?: string; band: AgeBandId }
  | { kind: 'no-recipe' }
  | { kind: 'unmapped'; names: string[] }
  | { kind: 'violations'; messages: string[] }
  | { kind: 'error'; message: string }

function describeImportError(e: unknown): string {
  if (e instanceof RelayError) return e.message
  if (e instanceof AiError) return describeGenerationError(e)
  return IMPORT_FAILED
}

export function SettingsScreen() {
  const { db, now, aiFactory, fetchImpl } = useServices()
  const { settings, foods, updateSettings, reload } = useAppState()
  const bandId = useId()
  const urlId = useId()
  const pasteId = useId()

  // --- Réglages simples
  const [bandStatus, setBandStatus] = useState('')
  const [bandError, setBandError] = useState<string | null>(null)
  const [aiStatus, setAiStatus] = useState('')
  const [relayStatus, setRelayStatus] = useState('')

  async function save(patch: Partial<Settings>, setStatus: (text: string) => void): Promise<string | null> {
    try {
      await updateSettings(patch)
      setStatus(SAVED)
      return null
    } catch {
      return SAVE_FAILED
    }
  }

  async function changeBand(value: string) {
    if (!isBandId(value) || value === settings.band) return
    setBandError(null)
    try {
      await updateSettings({ band: value })
      setBandStatus(SAVED)
    } catch {
      setBandStatus('')
      setBandError(SAVE_FAILED)
    }
  }

  // --- Allergènes à exclure
  const [allergenStatus, setAllergenStatus] = useState('')
  const [allergenError, setAllergenError] = useState<string | null>(null)
  /** Dernière sélection demandée : deux appuis rapides s'enchaînent sans écraser l'un l'autre. */
  const latestAllergens = useRef<string[] | null>(null)
  useEffect(() => {
    latestAllergens.current = null // les réglages ont changé (import de sauvegarde...) : on repart de leur valeur
  }, [settings.excludedAllergens])

  async function toggleAllergen(id: string) {
    const base = latestAllergens.current ?? settings.excludedAllergens
    const next = ALLERGENS.map((a) => a.id).filter((a) => (a === id ? !base.includes(a) : base.includes(a)))
    latestAllergens.current = next
    setAllergenError(null)
    setAllergenStatus('')
    try {
      await updateSettings({ excludedAllergens: next })
      setAllergenStatus(SAVED)
    } catch {
      latestAllergens.current = null
      setAllergenError(SAVE_FAILED)
    }
  }

  // --- Bibliothèque
  const [library, setLibrary] = useState<Recipe[] | null>(null)
  const [toDelete, setToDelete] = useState<Recipe | null>(null)
  const [libraryStatus, setLibraryStatus] = useState('')
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const deleting = useRef(false)
  const deleteTrigger = useRef<HTMLElement | null>(null)

  async function refreshLibrary() {
    try {
      const all = await db.recipes.all()
      setLibrary([...all].sort((a, b) => a.title.localeCompare(b.title, 'fr')))
    } catch {
      setLibrary((current) => current ?? [])
    }
  }

  useEffect(() => {
    void refreshLibrary()
    // Chargée une fois au démarrage de l'écran ; les ajouts, suppressions et imports la rafraîchissent.
  }, [db])

  async function confirmDelete() {
    const recipe = toDelete
    setToDelete(null)
    if (!recipe || deleting.current) return
    deleting.current = true
    setLibraryStatus('')
    setLibraryError(null)
    try {
      // Seule la bibliothèque est touchée : les semaines passées ou en cours gardent leurs recettes complètes.
      await db.recipes.remove(recipe.id)
      setLibrary((current) => (current ?? []).filter((r) => r.id !== recipe.id))
      setLibraryStatus('Recette supprimée.')
    } catch {
      setLibraryError(DELETE_FAILED)
    } finally {
      deleting.current = false
    }
  }

  // --- Import d'une recette
  const [url, setUrl] = useState('')
  const [pasted, setPasted] = useState('')
  const [pasteOpen, setPasteOpen] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [working, setWorking] = useState<'import' | 'save' | null>(null)
  const [importStatus, setImportStatus] = useState<{ text: string; note?: string }>({ text: '' })
  const [previewError, setPreviewError] = useState<string | null>(null)
  const busy = useRef(false)

  async function runImport(source: 'url' | 'text') {
    if (busy.current) return
    const target = url.trim()
    const text = pasted.trim()
    if (source === 'text' && !text) return
    setImportStatus({ text: '' })
    setPreviewError(null)
    if (source === 'url') {
      if (!target) return setOutcome({ kind: 'error', message: "Saisissez l'adresse de la recette." })
      if (!isHttpUrl(target)) {
        return setOutcome({ kind: 'error', message: "Saisissez l'adresse complète de la page, par exemple https://…" })
      }
      setPasteOpen(false)
      setOutcome(null)
    }

    busy.current = true
    setWorking('import')
    try {
      // Réglages relus dans la base : une clé saisie à l'instant est prise en compte même si le rendu n'a pas suivi.
      const current = await db.settings.get()
      if (source === 'url' && !current.relayUrl) return setOutcome({ kind: 'error', message: RELAY_MISSING })
      if (!current.apiKey) return setOutcome({ kind: 'error', message: NO_KEY_MESSAGE })

      let input: ImportInput
      if (source === 'url') {
        const page = await fetchPage(current.relayUrl as string, target, fetchImpl, current.relayToken)
        input = { kind: 'html', html: page.html, url: page.finalUrl }
      } else {
        input = { kind: 'text', text }
      }
      const ctx = {
        band: current.band,
        month: seasonMonthOf(planningMonday(now())),
        foods,
        allowFrozen: true,
        excludedAllergens: current.excludedAllergens,
      }
      const result = await importRecipe(aiFactory(current), input, ctx)

      if (result.ok) {
        setPasteOpen(false)
        setOutcome({
          kind: 'preview',
          recipe: result.recipe,
          adaptations: result.adaptations,
          imageUrl: result.imageUrl,
          band: current.band,
        })
      } else if (result.reason === 'no-recipe-data') {
        setPasteOpen(true)
        setOutcome({ kind: 'no-recipe' })
      } else if (result.reason === 'unmapped-ingredient') {
        setOutcome({ kind: 'unmapped', names: result.unmapped ?? [] })
      } else {
        setOutcome({ kind: 'violations', messages: (result.violations ?? []).map((v) => v.message) })
      }
    } catch (e) {
      setOutcome({ kind: 'error', message: describeImportError(e) })
    } finally {
      busy.current = false
      setWorking(null)
    }
  }

  function cancelPreview() {
    setOutcome(null)
    setPreviewError(null)
  }

  async function confirmPreview() {
    if (outcome?.kind !== 'preview' || busy.current) return
    busy.current = true
    setWorking('save')
    setPreviewError(null)
    try {
      let recipe = outcome.recipe
      let photoFailed = false
      if (outcome.imageUrl) {
        // L'adresse de l'image vient de la page : elle ne sert qu'à la demander au relais, jamais à l'afficher.
        try {
          const current = await db.settings.get()
          if (!current.relayUrl) throw new Error('relais absent')
          const blob = await fetchImage(current.relayUrl, outcome.imageUrl, fetchImpl, current.relayToken)
          const imageId = crypto.randomUUID()
          await db.images.put(imageId, blob)
          recipe = { ...recipe, image: { kind: 'photo', imageId } }
        } catch {
          photoFailed = true
        }
      }
      await db.recipes.put(recipe)
      void refreshLibrary()
      setOutcome(null)
      setPasteOpen(false)
      setUrl('')
      setPasted('')
      setImportStatus({ text: IMPORT_SAVED, note: photoFailed ? PHOTO_FAILED : undefined })
    } catch {
      setPreviewError("Impossible d'enregistrer la recette.")
    } finally {
      busy.current = false
      setWorking(null)
    }
  }

  // --- Sauvegarde
  const fileRef = useRef<HTMLInputElement>(null)
  const backupBusy = useRef(false)
  const [pendingBackup, setPendingBackup] = useState<string | null>(null)
  const [backupStatus, setBackupStatus] = useState('')
  const [backupError, setBackupError] = useState<string | null>(null)

  async function exportBackup() {
    setBackupStatus('')
    setBackupError(null)
    try {
      const json = await exportData(db)
      const objectUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = `batch-bebe-sauvegarde-${isoDay(now())}.json`
      link.hidden = true
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), REVOKE_DELAY_MS)
      setBackupStatus('Sauvegarde exportée.')
    } catch {
      setBackupError("L'export a échoué.")
    }
  }

  async function onBackupFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // permet de choisir deux fois le même fichier
    if (!file) return
    setBackupStatus('')
    setBackupError(null)
    if (file.size > MAX_BACKUP_BYTES) {
      setBackupError(BACKUP_TOO_BIG)
      return
    }
    try {
      setPendingBackup(await readFileText(file))
    } catch {
      setBackupError('Impossible de lire ce fichier.')
    }
  }

  async function confirmBackupImport() {
    const text = pendingBackup
    setPendingBackup(null)
    if (text === null || backupBusy.current) return
    backupBusy.current = true
    try {
      await importData(db, text)
      void refreshLibrary()
      try {
        await reload()
      } catch {
        // Les données sont importées ; l'affichage se mettra à jour au prochain chargement.
      }
      setBackupStatus('Sauvegarde importée.')
    } catch (e) {
      setBackupError(
        e instanceof BackupError ? e.message : "Import impossible : vos données n'ont pas été modifiées.",
      )
    } finally {
      backupBusy.current = false
    }
  }

  // --- Rendu
  const importing = working !== null
  const statusText = working === 'import' ? 'Import en cours…' : working === 'save' ? 'Enregistrement…' : importStatus.text
  const showPaste = pasteOpen || outcome?.kind === 'no-recipe'
  const foodName = (id: string) => foods.find((f) => f.id === id)?.name ?? id

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <header>
        <h1 className="text-2xl font-extrabold text-encre">Réglages</h1>
      </header>

      <Card title="Tranche d'âge" icon={Baby}>
        <div className="flex flex-col gap-2">
          <label htmlFor={bandId} className={LABEL}>
            Tranche d&apos;âge
          </label>
          <Select value={settings.band} onValueChange={(v) => void changeBand(v)}>
            <SelectTrigger id={bandId} className={cn('h-11 w-full', FIELD)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BAND_IDS.map((id) => (
                <SelectItem key={id} value={id} className="min-h-11">
                  {AGE_BANDS[id].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <SaveStatus>{bandStatus}</SaveStatus>
        {bandError && (
          <p role="alert" className="text-sm font-semibold text-morceaux-texte">
            {bandError}
          </p>
        )}
      </Card>

      <Card title="Allergènes à exclure" icon={ShieldAlert}>
        <div role="group" aria-label="Allergènes à exclure" className="flex flex-wrap gap-2">
          {ALLERGENS.map(({ id, label }) => {
            const on = settings.excludedAllergens.includes(id)
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => void toggleAllergen(id)}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-sauge',
                  on
                    ? 'border-sauge bg-sauge text-white'
                    : 'border-texte-secondaire/60 bg-fond text-encre hover:bg-lisse-fond',
                )}
              >
                {on && <Check width={16} height={16} aria-hidden="true" />}
                {label}
              </button>
            )
          })}
        </div>
        <p className={HINT}>S&apos;applique aux prochaines compositions et aux imports.</p>
        <SaveStatus>{allergenStatus}</SaveStatus>
        {allergenError && (
          <p role="alert" className="text-sm font-semibold text-morceaux-texte">
            {allergenError}
          </p>
        )}
      </Card>

      <Card title="Intelligence artificielle" icon={Sparkles}>
        <SettingField
          label="Clé d'accès à l'IA"
          secret={{
            isSet: Boolean(settings.apiKey),
            savedText: 'Clé enregistrée',
            showLabel: "Afficher la clé d'accès",
            removeLabel: 'Supprimer la clé',
          }}
          hint={KEY_HELP}
          onEdit={() => setAiStatus('')}
          onSave={(value) => save({ apiKey: value === '' ? null : value }, setAiStatus)}
        />
        <SettingField
          label="Nom du modèle d'IA"
          savedValue={settings.model}
          onEdit={() => setAiStatus('')}
          onSave={(value) => save({ model: value === '' ? DEFAULT_SETTINGS.model : value }, setAiStatus)}
        />
        <SaveStatus>{aiStatus}</SaveStatus>
      </Card>

      <Card title="Relais d'import" icon={Link2}>
        <SettingField
          label="Adresse du relais"
          type="url"
          savedValue={settings.relayUrl ?? ''}
          onEdit={() => setRelayStatus('')}
          onSave={async (value) => {
            if (value !== '' && !isAllowedRelayUrl(value)) return RELAY_ADDRESS_ERROR
            return save({ relayUrl: value === '' ? null : value }, setRelayStatus)
          }}
        />
        <SettingField
          label="Jeton du relais"
          secret={{
            isSet: Boolean(settings.relayToken),
            savedText: 'Jeton enregistré',
            showLabel: 'Afficher le jeton du relais',
            removeLabel: 'Supprimer le jeton',
          }}
          hint={TOKEN_HELP}
          onEdit={() => setRelayStatus('')}
          onSave={(value) => save({ relayToken: value === '' ? null : value }, setRelayStatus)}
        />
        <SaveStatus>{relayStatus}</SaveStatus>
        <p className={HINT}>Voir relay/README.md pour l&apos;installer.</p>
      </Card>

      <Card title="Importer une recette" icon={BookPlus}>
        <div className="flex flex-col gap-2">
          <label htmlFor={urlId} className={LABEL}>
            Adresse de la recette
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id={urlId}
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://…"
              value={url}
              className={FIELD}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void runImport('url')
                }
              }}
            />
            <Button
              size="lg"
              onClick={() => void runImport('url')}
              disabled={importing}
              className="rounded-full px-6 font-bold"
            >
              Importer
            </Button>
          </div>
          <p className={HINT}>
            La recette est adaptée à la tranche d&apos;âge choisie ; vous la relisez avant de l&apos;enregistrer.
          </p>
        </div>

        <p role="status" className="flex min-h-5 items-center gap-2 text-sm font-semibold text-lisse-texte">
          {importing && <Loader2 className="animate-spin" width={18} height={18} aria-hidden="true" />}
          <span>{statusText}</span>
          {importStatus.note && !importing && <span className="text-texte-secondaire">{importStatus.note}</span>}
        </p>

        {outcome?.kind === 'error' && (
          <div role="alert" className={cn(ALERT, 'whitespace-pre-line')}>
            {outcome.message}
          </div>
        )}
        {outcome?.kind === 'no-recipe' && (
          <div role="alert" className={ALERT}>
            {NO_RECIPE_MESSAGE}
          </div>
        )}
        {outcome?.kind === 'unmapped' && (
          <div role="alert" className={ALERT}>
            {`Ingrédients non reconnus : ${outcome.names.join(', ')}`}
          </div>
        )}
        {outcome?.kind === 'violations' && (
          <div role="alert" className={ALERT}>
            <p>Cette recette ne peut pas être enregistrée telle quelle :</p>
            <ul className="mt-1 list-disc pl-5">
              {outcome.messages.map((message, i) => (
                <li key={i}>{message}</li>
              ))}
            </ul>
          </div>
        )}

        {showPaste && (
          <div className="flex flex-col gap-2">
            <label htmlFor={pasteId} className={LABEL}>
              Collez ici le texte de la recette
            </label>
            <Textarea
              id={pasteId}
              rows={6}
              maxLength={20000}
              value={pasted}
              className={FIELD}
              onChange={(e) => setPasted(e.target.value)}
            />
            <Button
              size="lg"
              variant="outline"
              onClick={() => void runImport('text')}
              disabled={importing || pasted.trim() === ''}
              className="rounded-full border-sauge font-bold text-sauge"
            >
              Importer le texte
            </Button>
          </div>
        )}

        {outcome?.kind === 'preview' && (
          <article className="flex flex-col gap-3 rounded-[16px] border border-sauge/40 bg-fond p-4">
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="shrink-0">
                <RecipeThumb recipe={outcome.recipe} foods={foods} size={56} />
              </span>
              <div className="min-w-0">
                <h3 className="text-base leading-snug font-extrabold text-encre">{outcome.recipe.title}</h3>
                <p className="text-sm text-texte-secondaire">{`Adaptée pour ${AGE_BANDS[outcome.band].label}`}</p>
              </div>
            </div>
            <div>
              <h4 className="text-sm font-bold tracking-wide text-texte-secondaire uppercase">Ingrédients</h4>
              <ul className="mt-1 divide-y divide-bordure">
                {outcome.recipe.ingredients.map((ingredient) => (
                  <li key={ingredient.foodId} className="flex justify-between gap-3 py-1.5 text-sm">
                    <span className="font-semibold text-encre">{foodName(ingredient.foodId)}</span>
                    <span className="text-texte-secondaire tabular-nums">{`${ingredient.gramsPerPortion} g par portion`}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-bold tracking-wide text-texte-secondaire uppercase">Adaptations proposées</h4>
              {outcome.adaptations.length === 0 ? (
                <p className="mt-1 text-sm text-encre">Aucune adaptation nécessaire.</p>
              ) : (
                <ul className="mt-1 list-disc pl-5 text-sm text-encre">
                  {outcome.adaptations.map((adaptation, i) => (
                    <li key={i}>{adaptation}</li>
                  ))}
                </ul>
              )}
            </div>
            {previewError && (
              <p role="alert" className="text-sm font-semibold text-morceaux-texte">
                {previewError}
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                size="lg"
                onClick={() => void confirmPreview()}
                disabled={importing}
                className="rounded-full font-bold"
              >
                Enregistrer dans la bibliothèque
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={cancelPreview}
                disabled={importing}
                className="rounded-full border-sauge font-bold text-sauge"
              >
                Annuler
              </Button>
            </div>
          </article>
        )}
      </Card>

      <Card title="Bibliothèque" icon={Library}>
        {library !== null && library.length === 0 && <p className="text-base text-texte-secondaire">{LIBRARY_EMPTY}</p>}
        {library !== null && library.length > 0 && (
          <ul aria-label="Recettes de la bibliothèque" className="flex flex-col">
            {library.map((recipe) => (
              <li
                key={recipe.id}
                className="flex items-center justify-between gap-3 border-t border-bordure py-2 first:border-t-0"
              >
                <div className="min-w-0">
                  <p className="text-base leading-snug font-bold text-encre">{recipe.title}</p>
                  <p className="text-sm text-texte-secondaire">{recipe.origin === 'importee' ? 'importée' : 'générée'}</p>
                </div>
                <button
                  type="button"
                  aria-label={`Supprimer « ${recipe.title} »`}
                  onClick={(e) => {
                    deleteTrigger.current = e.currentTarget
                    setLibraryStatus('')
                    setLibraryError(null)
                    setToDelete(recipe)
                  }}
                  className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-morceaux-texte hover:bg-morceaux-fond focus-visible:outline-2 focus-visible:outline-morceaux-texte"
                >
                  <Trash2 width={18} height={18} aria-hidden="true" />
                  Supprimer
                </button>
              </li>
            ))}
          </ul>
        )}
        <SaveStatus>{libraryStatus}</SaveStatus>
        {libraryError && (
          <div role="alert" className={ALERT}>
            {libraryError}
          </div>
        )}
        <p className={HINT}>
          Supprimer une recette de la bibliothèque ne modifie pas les semaines déjà composées.
        </p>
      </Card>

      <Card title="Sauvegarde" icon={Archive}>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            size="lg"
            variant="outline"
            onClick={() => void exportBackup()}
            className="rounded-full border-sauge font-bold text-sauge"
          >
            <Download aria-hidden="true" />
            Exporter mes données
          </Button>
          <Button
            size="lg"
            variant="outline"
            onClick={() => fileRef.current?.click()}
            className="rounded-full border-sauge font-bold text-sauge"
          >
            <Upload aria-hidden="true" />
            Importer une sauvegarde
          </Button>
          <input
            ref={fileRef}
            type="file"
            hidden
            accept="application/json,.json"
            aria-label="Fichier de sauvegarde"
            tabIndex={-1}
            onChange={(e) => void onBackupFile(e)}
          />
        </div>
        <SaveStatus>{backupStatus}</SaveStatus>
        {backupError && (
          <div role="alert" className={ALERT}>
            {backupError}
          </div>
        )}
        <p className={HINT}>
          La sauvegarde contient vos recettes, vos semaines, vos photos et vos réglages, sans la clé d&apos;accès ni le
          jeton du relais.
        </p>
      </Card>

      <Card title="À propos" icon={Info}>
        <p className="text-sm text-encre">{DISCLAIMER}</p>
        <p className={HINT}>{dataStatusLine()}</p>
      </Card>

      <Dialog open={toDelete !== null} onOpenChange={(open) => !open && setToDelete(null)}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            // Pas de DialogTrigger : le focus revient au bouton « Supprimer » de la ligne, s'il existe encore.
            event.preventDefault()
            if (deleteTrigger.current?.isConnected) deleteTrigger.current.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>{`Supprimer « ${toDelete?.title ?? ''} » de la bibliothèque ?`}</DialogTitle>
            <DialogDescription>
              Cette recette ne sera plus proposée pour les prochaines semaines. Les semaines déjà composées ne changent
              pas.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)} className="rounded-full">
              Annuler
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()} className="rounded-full font-bold">
              Supprimer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingBackup !== null} onOpenChange={(open) => !open && setPendingBackup(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remplacer toutes vos données actuelles par cette sauvegarde ?</DialogTitle>
            <DialogDescription>Cette action est irréversible.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingBackup(null)} className="rounded-full">
              Annuler
            </Button>
            <Button variant="destructive" onClick={() => void confirmBackupImport()} className="rounded-full font-bold">
              Remplacer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
