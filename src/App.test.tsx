import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { AiClient } from './ai/client'
import App from './App'
import { FOODS } from './data/foods'
import { openDb } from './db/db'
import { makeWeek, uniqueDbName } from './db/fixtures'
import type { Services } from './ui/services'

async function fakeServices(): Promise<Services> {
  const db = await openDb(uniqueDbName())
  const ai: AiClient = { callTool: vi.fn(async () => Promise.reject(new Error('no network in tests'))) }
  return {
    db,
    now: () => new Date(2026, 11, 13, 10),
    foods: FOODS,
    aiFactory: () => ai,
    fetchImpl: vi.fn() as unknown as typeof fetch,
  }
}

describe('App', () => {
  it('renders four tabs', async () => {
    render(<App services={await fakeServices()} />)
    for (const label of ['Semaine', 'Courses', 'Batch', 'Réglages']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
  })

  it('switches screen on tab click', async () => {
    const user = userEvent.setup()
    render(<App services={await fakeServices()} />)
    expect(screen.getByRole('heading', { name: 'Vos 12 repas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Semaine' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('button', { name: 'Courses' }))

    expect(screen.getByRole('heading', { name: 'Liste de courses' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Courses' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Semaine' })).not.toHaveAttribute('aria-current')
  })

  it('shows the saved week again after a tab switch', async () => {
    const user = userEvent.setup()
    const services = await fakeServices()
    await services.db.weeks.put(makeWeek('2026-12-14', 'w'))
    render(<App services={services} />)
    expect(await screen.findByText('Recette w-main-lundi-midi')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Courses' }))
    await user.click(screen.getByRole('button', { name: 'Semaine' }))

    expect(await screen.findByText('Recette w-main-lundi-midi')).toBeInTheDocument()
  })

  it('shows the shopping list of the saved week on the Courses tab', async () => {
    const user = userEvent.setup()
    const services = await fakeServices()
    await services.db.weeks.put(makeWeek('2026-12-14', 'w'))
    render(<App services={services} />)
    await screen.findByText('Recette w-main-lundi-midi')

    await user.click(screen.getByRole('button', { name: 'Courses' }))

    expect(screen.getByRole('heading', { name: 'Liste de courses' })).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: 'Carotte' })).toBeInTheDocument()
  })

  it('switches to the Semaine tab from the empty Courses state', async () => {
    const user = userEvent.setup()
    render(<App services={await fakeServices()} />)
    await user.click(screen.getByRole('button', { name: 'Courses' }))

    await user.click(await screen.findByRole('button', { name: 'Aller à la semaine' }))

    expect(screen.getByRole('heading', { name: 'Vos 12 repas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Semaine' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens the Batch tab from "Lancer la session du dimanche"', async () => {
    const user = userEvent.setup()
    const services = await fakeServices()
    await services.db.weeks.put(makeWeek('2026-12-14', 'w'))
    render(<App services={services} />)

    await user.click(await screen.findByRole('button', { name: 'Lancer la session du dimanche' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Étape 1 sur 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Batch' })).toHaveAttribute('aria-current', 'page')
  })

  it('switches to the Semaine tab from the empty Batch state', async () => {
    const user = userEvent.setup()
    render(<App services={await fakeServices()} />)
    await user.click(screen.getByRole('button', { name: 'Batch' }))

    await user.click(await screen.findByRole('button', { name: 'Aller à la semaine' }))

    expect(screen.getByRole('heading', { name: 'Vos 12 repas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Semaine' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows the Réglages screen on the Réglages tab', async () => {
    const user = userEvent.setup()
    render(<App services={await fakeServices()} />)

    await user.click(screen.getByRole('button', { name: 'Réglages' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Réglages' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Réglages' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('region', { name: 'À propos' })).toBeInTheDocument()
  })
})
