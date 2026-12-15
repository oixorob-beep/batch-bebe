import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import App from './App'

describe('App', () => {
  it('renders four tabs', () => {
    render(<App />)
    for (const label of ['Semaine', 'Courses', 'Batch', 'Réglages']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
  })

  it('switches screen on tab click', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Vos 12 repas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Semaine' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('button', { name: 'Courses' }))

    expect(screen.getByRole('heading', { name: 'Liste de courses' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Courses' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Semaine' })).not.toHaveAttribute('aria-current')
  })
})
