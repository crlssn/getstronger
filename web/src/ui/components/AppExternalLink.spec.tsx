// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const native = vi.hoisted(() => ({ handled: false, open: vi.fn() }))

vi.mock('@/native/externalLink', () => ({
  openExternalNatively: (href: string) => {
    native.open(href)
    return native.handled
  },
}))

import { AppExternalLink } from './AppExternalLink'

beforeEach(() => {
  native.handled = false
  native.open.mockClear()
})

describe('AppExternalLink', () => {
  test('opens a web address in a new tab that cannot reach back into the app', () => {
    render(<AppExternalLink href="https://example.com">Example</AppExternalLink>)

    const link = screen.getByRole('link', { name: 'Example' })
    expect(link).toHaveAttribute('href', 'https://example.com')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noreferrer')
  })

  // A mail or phone scheme hands off to another app; a new tab would be left
  // blank behind it.
  test('opens a mail address in place', () => {
    render(<AppExternalLink href="mailto:privacy@example.com">privacy@example.com</AppExternalLink>)

    const link = screen.getByRole('link', { name: 'privacy@example.com' })
    expect(link).toHaveAttribute('href', 'mailto:privacy@example.com')
    expect(link).not.toHaveAttribute('target')
  })

  test('lets the browser follow the link on web', () => {
    render(<AppExternalLink href="https://example.com">Example</AppExternalLink>)

    const clicked = fireEvent.click(screen.getByRole('link', { name: 'Example' }))

    expect(native.open).toHaveBeenCalledWith('https://example.com')
    expect(clicked).toBe(true)
  })

  test('keeps the WebView on its own origin when the native app opens the link', () => {
    native.handled = true
    render(<AppExternalLink href="https://example.com">Example</AppExternalLink>)

    const clicked = fireEvent.click(screen.getByRole('link', { name: 'Example' }))

    expect(native.open).toHaveBeenCalledWith('https://example.com')
    expect(clicked).toBe(false)
  })
})
