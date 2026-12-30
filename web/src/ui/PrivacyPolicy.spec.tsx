// @vitest-environment jsdom

import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { en, sv } from '@/i18n/messages'
import { renderWithProviders } from '@/ui/testing'
import { PrivacyPolicy } from './PrivacyPolicy'

describe('PrivacyPolicy', () => {
  test('says what is stored, why, and who else sees it', () => {
    renderWithProviders(<PrivacyPolicy />, { route: '/privacy' })

    expect(screen.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeInTheDocument()
    for (const section of [
      'What we store',
      'Why we store it',
      'Who else sees it',
      'How long we keep it',
      'Your choices',
      'Cookies and on-device storage',
      'Changes',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: section })).toBeInTheDocument()
    }
  })

  // The stores read this page to fill in the privacy questionnaires, so the
  // two routes out of it — deletion and a human to ask — have to be on it.
  test('points at account deletion and a contact address', () => {
    renderWithProviders(<PrivacyPolicy />, { route: '/privacy' })

    expect(screen.getByText(/Delete account/)).toBeInTheDocument()
    expect(screen.getByText(/privacy@getstronger\.studio/)).toBeInTheDocument()
  })

  // Signing out keeps drafts on purpose (stores/accountState.ts), so someone
  // leaving a shared device must not read that it wipes them.
  test('says unsaved workouts outlast a sign-out', () => {
    renderWithProviders(<PrivacyPolicy />, { route: '/privacy' })

    expect(
      screen.getByText(/Signing out clears the preferences, but unsaved workouts stay/),
    ).toBeInTheDocument()
    expect(en.privacy.storageBody).toMatch(
      /until you delete your account or another account signs in/,
    )
    expect(sv.privacy.storageBody).toMatch(/osparade träningspass ligger kvar på enheten tills/)
  })
})
