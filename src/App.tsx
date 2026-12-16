import { useState, type ReactNode } from 'react'
import { cn } from 'cn'
import { BatchScreen } from './ui/screens/BatchScreen'
import { SettingsScreen } from './ui/screens/SettingsScreen'
import { ShoppingScreen } from './ui/screens/ShoppingScreen'
import { WeekScreen } from './ui/screens/WeekScreen'
import { AppStateProvider, createDefaultServices, ServicesProvider, type Services } from './ui/services'

type TabId = 'semaine' | 'courses' | 'batch' | 'reglages'

const TABS: { id: TabId; label: string; screen: (go: (tab: TabId) => void) => ReactNode }[] = [
  { id: 'semaine', label: 'Semaine', screen: (go) => <WeekScreen onStartSession={() => go('batch')} /> },
  { id: 'courses', label: 'Courses', screen: (go) => <ShoppingScreen onGoToWeek={() => go('semaine')} /> },
  { id: 'batch', label: 'Batch', screen: (go) => <BatchScreen onGoToWeek={() => go('semaine')} /> },
  { id: 'reglages', label: 'Réglages', screen: () => <SettingsScreen /> },
]

/** `services` : doublures injectées par les tests ; en production, les vrais services. */
export default function App({ services }: { services?: Services }) {
  const [defaults] = useState(() => (services ? null : createDefaultServices()))
  return (
    <ServicesProvider services={services ?? defaults!}>
      <AppStateProvider>
        <Shell />
      </AppStateProvider>
    </ServicesProvider>
  )
}

function Shell() {
  const [active, setActive] = useState<TabId>('semaine')
  const current = TABS.find((t) => t.id === active) ?? TABS[0]

  return (
    <div className="flex min-h-dvh flex-col bg-fond text-encre">
      <main className="flex-1 p-4 pb-[calc(6rem+env(safe-area-inset-bottom))]">{current.screen(setActive)}</main>
      <nav
        aria-label="Navigation principale"
        className="fixed inset-x-0 bottom-0 flex h-[calc(var(--tabbar-h)+env(safe-area-inset-bottom))] gap-2 border-t border-bordure bg-carte p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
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
