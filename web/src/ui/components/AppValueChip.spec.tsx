// @vitest-environment jsdom

import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/ui/testing'
import { AppValueChip } from './AppValueChip'

describe('AppValueChip', () => {
  test('reads the value, and is named by what the value belongs to', () => {
    renderWithProviders(
      <AppValueChip label="Rest between sets of Bench press" value="1:30" onClick={vi.fn()} />,
    )

    const chip = screen.getByRole('button', { name: 'Rest between sets of Bench press 1:30' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
  })

  // WCAG 2.5.3: someone driving the app by voice says the words on screen, so
  // those words have to be in the name, not replaced by it.
  test('keeps the words it shows in its name', () => {
    renderWithProviders(
      <AppValueChip
        label="Block settings: Block A"
        caption="Straight"
        value="No rest"
        onClick={vi.fn()}
      />,
    )

    expect(
      screen.getByRole('button', { name: 'Block settings: Block A Straight No rest' }),
    ).toBeInTheDocument()
  })

  test('says when the control it opens is showing', async () => {
    const onClick = vi.fn()
    renderWithProviders(<AppValueChip label="Rest" value="1:30" expanded onClick={onClick} />)

    const chip = screen.getByRole('button', { name: 'Rest 1:30' })
    expect(chip).toHaveAttribute('aria-expanded', 'true')

    await userEvent.click(chip)
    expect(onClick).toHaveBeenCalled()
  })
})
