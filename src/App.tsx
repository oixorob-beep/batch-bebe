import { useState, type ReactNode } from 'react'
import { cn } from 'cn'

type TabId = 'semaine' | 'courses' | 'batch' | 'reglages'

// Écrans provisoires : les tâches suivantes les remplacent par les vrais écrans.
const TABS: { id: TabId; label: string; screen: ReactNode }[] = [
  { id: 'semaine', label: 'Semaine', screen: <h1 className="text-2xl font-bold">Vos 12 repas</h1> },
  { id: 'courses', label: 'Courses', screen: <h1 className="text-2xl font-bold">Liste de courses</h1> },
  { id: 'batch', label: 'Batch', screen: <h1 className="text-2xl font-bold">Session du dimanche</h1> },
  { id: 'reglages', label: 'Réglages', screen: <h1 className="text-2xl font-bold">Réglages</h1> },
]

export default function App() {
  const [active, setActive] = useState<TabId>('semaine')
  const current = TABS.find((t) => t.id === active) ?? TABS[0]

  return (
    <div className="flex min-h-dvh flex-col bg-fond text-encre">
      <main className="flex-1 p-4 pb-[calc(6rem+env(safe-area-inset-bottom))]">{current.screen}</main>
      <nav
        aria-label="Navigation principale"
        className="fixed inset-x-0 bottom-0 flex gap-2 border-t border-bordure bg-carte p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-current={tab.id === active ? 'page' : undefined}
            onClick={() => setActive(tab.id)}
            className={cn(
              'min-h-11 flex-1 rounded-2xl px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-sauge',
              tab.id === active ? 'bg-lisse-fond text-lisse-texte' : 'text-texte-secondaire',
            )}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </div>
  )
}
