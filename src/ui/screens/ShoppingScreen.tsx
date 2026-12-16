import { cn } from 'cn'
import { Beef, Carrot, Copy, Milk, Package, ShoppingBasket, Snowflake, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { buildShoppingList, shoppingToText, type ShoppingItem } from '../../domain/shopping'
import type { Aisle } from '../../domain/types'
import { useAppState } from '../services'

const AISLE_LOOK: Record<Aisle, { icon: LucideIcon; tint: string }> = {
  'fruits-legumes': { icon: Carrot, tint: 'bg-lisse-fond text-lisse-texte' },
  'viandes-poissons': { icon: Beef, tint: 'bg-morceaux-fond text-morceaux-texte' },
  cremerie: { icon: Milk, tint: 'bg-ecrase-fond text-ecrase-texte' },
  epicerie: { icon: Package, tint: 'bg-peche/50 text-encre' },
  surgeles: { icon: Snowflake, tint: 'bg-bordure text-texte-secondaire' },
}

/** Durée d'affichage de « Liste copiée ». */
const COPIED_MS = 4000

const quantityOf = (item: ShoppingItem): string =>
  item.pieces !== undefined ? `${item.pieces} (≈ ${item.grams} g)` : `${item.grams} g`

function ItemRow({
  item,
  idBase,
  checked,
  onToggle,
}: {
  item: ShoppingItem
  idBase: string
  checked: boolean
  onToggle: (foodId: string) => void
}) {
  const nameId = `${idBase}-name`
  const qtyId = `${idBase}-qty`
  const frozenId = `${idBase}-frozen`
  return (
    <li className="border-t border-bordure first:border-t-0">
      {/* Toute la ligne est une seule cible (label) d'au moins 44 px : la case n'a pas de zone élargie à elle. */}
      <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-sauge">
        <Checkbox
          checked={checked}
          onCheckedChange={() => onToggle(item.foodId)}
          aria-labelledby={nameId}
          // Quantité puis « surgelé » : lue par les lecteurs d'écran avec le nom de l'article.
          aria-describedby={item.frozen ? `${qtyId} ${frozenId}` : qtyId}
          className="size-6 rounded-full border-2 border-sauge"
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            id={nameId}
            className={cn(
              'text-base font-semibold text-encre',
              checked && 'text-texte-secondaire line-through decoration-texte-secondaire/60',
            )}
          >
            {item.name}
          </span>
          {item.frozen && (
            <span id={frozenId} className="rounded-full bg-lisse-fond px-2 py-0.5 text-xs font-bold text-lisse-texte">
              surgelé
            </span>
          )}
        </span>
        <span
          id={qtyId}
          className={cn(
            'shrink-0 text-sm font-semibold tabular-nums',
            // Coché : plus discret que la quantité à acheter, sans passer sous 4,5:1 (pas d'opacité).
            checked ? 'text-texte-secondaire' : 'text-encre',
          )}
        >
          {quantityOf(item)}
        </span>
      </label>
    </li>
  )
}

export function ShoppingScreen({ onGoToWeek }: { onGoToWeek?: () => void }) {
  const { week, foods, loading, saveWeek } = useAppState()
  const baseId = useId()

  const [copied, setCopied] = useState(false)
  const [fallbackText, setFallbackText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fallbackRef = useRef<HTMLTextAreaElement>(null)
  // Cases cochées pas encore enregistrées : deux appuis rapprochés partent de la dernière valeur, pas d'une semaine périmée.
  const pending = useRef<string[] | null>(null)

  const groups = useMemo(() => (week ? buildShoppingList(week, foods) : []), [week, foods])
  const allIds = useMemo(() => groups.flatMap((g) => g.items.map((i) => i.foodId)), [groups])
  const total = allIds.length

  // Les identifiants disparus de la liste sont ignorés ; les nouveaux articles sont décochés.
  const currentIds = new Set(allIds)
  const checkedIds = new Set((week?.checked ?? []).filter((id) => currentIds.has(id)))
  const done = checkedIds.size

  // « Liste copiée » ne reste pas affiché indéfiniment.
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (fallbackText !== null) {
      fallbackRef.current?.focus()
      fallbackRef.current?.select()
    }
  }, [fallbackText])

  async function toggle(foodId: string) {
    if (!week) return
    const base = pending.current ?? week.checked.filter((id) => currentIds.has(id))
    const next = base.includes(foodId) ? base.filter((id) => id !== foodId) : [...base, foodId]
    pending.current = next
    setError(null)
    setCopied(false)
    try {
      await saveWeek({ ...week, checked: next })
    } catch {
      setError("Impossible d'enregistrer cette case.")
    } finally {
      if (pending.current === next) pending.current = null
    }
  }

  async function copy() {
    const text = shoppingToText(groups)
    setCopied(false)
    setFallbackText(null)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setFallbackText(text)
    }
  }

  const mealCount = week?.meals.length ?? 0
  const subtitle = `${mealCount} repas, ${total} ${total > 1 ? 'ingrédients' : 'ingrédient'}`

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <header>
        <h1 className="text-2xl font-extrabold text-encre">Liste de courses</h1>
        {week && <p className="text-sm font-semibold text-texte-secondaire">{subtitle}</p>}
      </header>

      {loading && !week && (
        <p role="status" className="text-texte-secondaire">
          Chargement…
        </p>
      )}

      {!loading && !week && (
        <section className="flex flex-col items-center gap-3 rounded-[16px] border border-bordure bg-carte p-6 text-center">
          <ShoppingBasket width={32} height={32} aria-hidden="true" className="text-abricot" />
          <h2 className="text-lg font-extrabold text-encre">Composez d&apos;abord votre semaine</h2>
          <p className="text-texte-secondaire">La liste de courses se construit à partir des 12 repas de la semaine.</p>
          <Button size="lg" onClick={onGoToWeek} className="rounded-full px-6 font-bold">
            Aller à la semaine
          </Button>
        </section>
      )}

      {week && total === 0 && (
        <p className="rounded-[16px] border border-bordure bg-carte p-4 text-center text-texte-secondaire">
          Aucun ingrédient à acheter cette semaine.
        </p>
      )}

      {week && total > 0 && (
        <>
          <div className="flex flex-col gap-2">
            <div
              role="progressbar"
              aria-label="Avancement des courses"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              className="h-2.5 overflow-hidden rounded-full bg-bordure"
            >
              <div
                className="h-full rounded-full bg-sauge transition-[width]"
                style={{ width: `${(done / total) * 100}%` }}
              />
            </div>
            <p className="text-sm font-bold text-texte-secondaire">{`${done} sur ${total}`}</p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[16px] border border-morceaux-texte/30 bg-morceaux-fond px-4 py-3 text-sm font-semibold text-morceaux-texte"
            >
              {error}
            </div>
          )}

          {groups.map((group) => {
            const { icon: Icon, tint } = AISLE_LOOK[group.aisle]
            const headingId = `${baseId}-${group.aisle}`
            return (
              <section
                key={group.aisle}
                aria-labelledby={headingId}
                className="overflow-hidden rounded-[16px] border border-bordure bg-carte"
              >
                <div className="flex items-center gap-3 px-4 pt-4 pb-2">
                  <span aria-hidden="true" className={cn('flex size-8 items-center justify-center rounded-full', tint)}>
                    <Icon width={18} height={18} />
                  </span>
                  <h2 id={headingId} className="text-lg font-extrabold text-encre">
                    {group.label}
                  </h2>
                </div>
                <ul>
                  {group.items.map((item) => (
                    <ItemRow
                      key={item.foodId}
                      item={item}
                      idBase={`${baseId}-${item.foodId}`}
                      checked={checkedIds.has(item.foodId)}
                      onToggle={(id) => void toggle(id)}
                    />
                  ))}
                </ul>
              </section>
            )
          })}

          <div className="flex flex-col gap-3 pt-2">
            <Button
              size="lg"
              onClick={() => void copy()}
              className="rounded-full bg-abricot font-bold text-encre hover:bg-abricot/90 focus-visible:ring-encre/40"
            >
              <Copy aria-hidden="true" />
              Copier la liste
            </Button>
            {/* Toujours présente (masquée à l'écran quand elle est vide, jamais en display:none) pour que « Liste copiée » soit annoncé. */}
            <div role="status" className={cn('text-center text-sm font-semibold text-lisse-texte', !copied && 'sr-only')}>
              {copied ? 'Liste copiée' : null}
            </div>
            {fallbackText !== null && (
              <div className="flex flex-col gap-2">
                <p role="alert" className="text-sm font-semibold text-morceaux-texte">
                  Copie automatique impossible : sélectionnez le texte pour le copier.
                </p>
                <textarea
                  ref={fallbackRef}
                  readOnly
                  aria-label="Liste de courses à copier"
                  value={fallbackText}
                  rows={Math.min(fallbackText.split('\n').length, 14)}
                  className="w-full rounded-[16px] border border-bordure bg-carte p-3 text-sm text-encre focus-visible:outline-2 focus-visible:outline-sauge"
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
