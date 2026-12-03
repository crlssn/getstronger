// @vitest-environment jsdom

import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderWithProviders } from '@/ui/testing'
import { RoutineStartCard } from './RoutineStartCard'

describe('RoutineStartCard', () => {
  test('starts the routine from a link named for it', () => {
    renderWithProviders(
      <RoutineStartCard
        eyebrow="Up next"
        label="Start Pull day"
        meta="5 exercises · About 45 min"
        name="Pull day"
        to="/workouts/routine/r1"
      />,
    )

    expect(screen.getByRole('link', { name: 'Start Pull day' })).toHaveAttribute(
      'href',
      '/workouts/routine/r1',
    )
    expect(screen.getByRole('heading', { name: 'Pull day' })).toBeVisible()
  })

  // WCAG 2.5.3: a label may only add to the text it covers, so the link is
  // the play alone and the card's words stay outside it.
  test('keeps the card text out of the labelled link', () => {
    renderWithProviders(
      <RoutineStartCard
        eyebrow="Up next"
        label="Start Pull day"
        meta="5 exercises · About 45 min"
        name="Pull day"
        to="/workouts/routine/r1"
      />,
    )

    expect(screen.getByRole('link')).toHaveTextContent(/^$/)
  })
})
