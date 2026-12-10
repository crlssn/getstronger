// @vitest-environment jsdom

import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/ui/testing'

import { AppDatetimeField } from './AppDatetimeField'

describe('AppDatetimeField', () => {
  test('shows the moment in words, not the raw value', () => {
    renderWithProviders(
      <AppDatetimeField label="Started" model="2026-03-17T09:30" onUpdate={() => undefined} />,
    )

    expect(screen.getByText('Tue 17 Mar · 09:30')).toBeInTheDocument()
    expect(screen.getByLabelText('Started')).toHaveValue('2026-03-17T09:30')
  })

  // Enter submits a form without a blur, so a value reported only on leaving
  // the field reached the save as the old one.
  test('reports each value that parses, as it is changed', () => {
    const onUpdate = vi.fn()
    renderWithProviders(
      <AppDatetimeField label="Started" model="2026-03-17T09:30" onUpdate={onUpdate} />,
    )

    fireEvent.change(screen.getByLabelText('Started'), { target: { value: '2026-03-18T10:00' } })

    expect(onUpdate).toHaveBeenCalledWith('2026-03-18T10:00')
  })

  test('keeps a value that does not parse to itself', () => {
    const onUpdate = vi.fn()
    renderWithProviders(
      <AppDatetimeField label="Started" model="2026-03-17T09:30" onUpdate={onUpdate} />,
    )

    fireEvent.change(screen.getByLabelText('Started'), { target: { value: '' } })

    expect(onUpdate).not.toHaveBeenCalled()
  })
})
