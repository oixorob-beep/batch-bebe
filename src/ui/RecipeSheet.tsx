import { Clock, Snowflake } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '../components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../components/ui/dialog'
import { AGE_BANDS } from '../domain/ages'
import { OPERATION_TITLES } from '../domain/batch'
import type { AgeBandId, Food, Recipe } from '../domain/types'
import { formatDuration } from './format'
import { Pictogram, TextureChip } from './visuals'

/**
 * Fiche d'une recette dans une boîte de dialogue : texture de la tranche, congélation, ingrédients (grammes
 * par portion) et étapes dans l'ordre. `children` est le bouton qui l'ouvre (le focus lui revient à la fermeture).
 */
export function RecipeSheet({
  recipe,
  band,
  foods,
  children,
}: {
  recipe: Recipe
  band: AgeBandId
  foods: Food[]
  children: ReactNode
}) {
  const nameOf = (foodId: string): string => foods.find((f) => f.id === foodId)?.name ?? foodId
  const texture = recipe.textures[band]

  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent showCloseButton={false} className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-extrabold text-encre">{recipe.title}</DialogTitle>
          <DialogDescription>{`Recette pour ${AGE_BANDS[band].label}, ${recipe.portions} portion${recipe.portions > 1 ? 's' : ''}.`}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          {texture && <TextureChip texture={texture} />}
          <span className="inline-flex items-center gap-1.5 rounded-full bg-fond px-2.5 py-0.5 text-xs font-semibold text-texte-secondaire">
            <Snowflake width={14} height={14} aria-hidden="true" />
            {recipe.freezable ? 'Congélation : oui' : 'Congélation : non'}
          </span>
        </div>

        <section aria-label="Ingrédients" className="flex flex-col gap-1">
          <h3 className="text-base font-extrabold text-encre">Ingrédients</h3>
          {recipe.ingredients.length === 0 ? (
            <p className="text-base text-texte-secondaire">Aucun ingrédient.</p>
          ) : (
            <ul className="flex flex-col">
              {recipe.ingredients.map((ingredient, index) => (
                <li
                  key={`${index}-${ingredient.foodId}`}
                  className="flex items-baseline justify-between gap-3 border-t border-bordure py-2 text-base first:border-t-0"
                >
                  <span className="font-semibold text-encre">{nameOf(ingredient.foodId)}</span>
                  <span className="shrink-0 font-bold text-texte-secondaire tabular-nums">{`${ingredient.gramsPerPortion} g par portion`}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Étapes" className="flex flex-col gap-2">
          <h3 className="text-base font-extrabold text-encre">Étapes</h3>
          {recipe.steps.length === 0 ? (
            <p className="text-base text-texte-secondaire">Aucune étape.</p>
          ) : (
            <ol className="flex flex-col gap-3">
              {recipe.steps.map((step, i) => (
                <li key={i} className="flex items-start gap-3">
                  <Pictogram op={step.op} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline gap-x-2 text-base font-bold text-encre">
                      {OPERATION_TITLES[step.op]}
                      <span className="inline-flex items-center gap-1 text-base font-semibold text-texte-secondaire">
                        <Clock width={14} height={14} aria-hidden="true" />
                        {formatDuration(step.minutes)}
                      </span>
                    </p>
                    {step.note && <p className="text-base leading-snug text-encre">{step.note}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <DialogFooter>
          <DialogClose asChild>
            <Button size="lg" variant="outline" className="rounded-full font-bold">
              Fermer
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
