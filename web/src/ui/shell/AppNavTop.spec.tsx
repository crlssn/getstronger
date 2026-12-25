// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { i18n } from '@/i18n'
import { useActionButton } from '@/stores/actionButton'
import { usePageTitleStore } from '@/stores/pageTitle'
import { renderWithProviders } from '@/ui/testing'
import { AppNavTop } from './AppNavTop'

const Icon = () => null

describe('AppNavTop', () => {
  beforeEach(() => {
    usePageTitleStore.setState({
      pageTitle: 'Exercises',
      pageTitleKey: '',
      idx: 0,
      titles: {},
    })
    useActionButton.setState({ action: () => {}, icon: undefined })
    window.history.replaceState({ idx: 0 }, '', '/')
  })

  test('shows the title the route set', () => {
    renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

    expect(screen.getByRole('heading', { name: 'Exercises' })).toBeInTheDocument()
  })

  // The language is chosen in the settings, on a screen this bar is titling at
  // the time: a title resolved on arrival stayed in the language the reader
  // had just left.
  test('re-reads the route’s title when the language changes', async () => {
    usePageTitleStore.setState({ pageTitle: '', pageTitleKey: 'pages.exercises' })
    renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

    await act(async () => {
      await i18n.changeLanguage('sv')
    })

    expect(screen.getByRole('heading', { name: 'Övningar' })).toBeInTheDocument()
    await act(async () => {
      await i18n.changeLanguage('en')
    })
  })

  // The title is often the only place a screen names what it shows, and jsdom
  // lays nothing out, so the rule itself is what is checked.
  test('wraps a long title instead of cutting it with an ellipsis', () => {
    const css = readFileSync(join(import.meta.dirname, 'AppNavTop.module.css'), 'utf8')
    const title = /\.titleRow > h1 \{([^}]*)\}/.exec(css)?.[1] ?? ''

    expect(title).not.toMatch(/\btruncate\b/)
    expect(title).toMatch(/\bbreak-words\b/)
  })

  // Back says where it goes, rather than only that it goes back.
  test.each([
    ['/exercises/1', 'Exercises'],
    ['/workouts/1', 'Workout'],
    ['/routines/1', 'Training'],
    ['/plans/1', 'Training'],
    ['/notifications', 'Me'],
    ['/users/1/followers', 'Home'],
  ])('names the tab %s was pushed onto', (route, label) => {
    renderWithProviders(<AppNavTop />, { route })

    expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
  })

  // The tab is the fallback, not the answer. Reached from somewhere, back is
  // named after that somewhere: the public profile opened from the Me tab used
  // to say "Home", because /users/... hangs off no tab in particular.
  test('names the screen actually left behind', () => {
    usePageTitleStore.setState({
      pageTitle: 'Alex',
      idx: 1,
      titles: { 0: { title: 'Me', key: '' } },
    })
    window.history.pushState({ idx: 1 }, '', '/users/1')

    renderWithProviders(<AppNavTop />, { route: '/users/1' })

    expect(screen.getByRole('button', { name: 'Me' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Home' })).not.toBeInTheDocument()
  })

  // A screen opened from a link or a bookmark has no history to go back
  // through, so back goes to the tab that owns it instead.
  test('falls back to the owning tab when there is no history', async () => {
    renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

    await userEvent.click(screen.getByRole('button', { name: 'Exercises' }))

    expect(window.location.pathname).not.toBe('/exercises/1')
  })

  describe('the page action', () => {
    test('is absent until a screen supplies one', () => {
      renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

      expect(screen.queryByRole('button', { name: 'Page action' })).not.toBeInTheDocument()
    })

    test('appears once a screen supplies one', () => {
      useActionButton.setState({ action: vi.fn(), icon: Icon })
      renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

      expect(screen.getByRole('button', { name: 'Page action' })).toBeInTheDocument()
    })

    test('runs what the screen supplied', async () => {
      const action = vi.fn()
      useActionButton.setState({ action, icon: Icon })
      renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

      await userEvent.click(screen.getByRole('button', { name: 'Page action' }))

      expect(action).toHaveBeenCalledOnce()
    })

    // Screens portal their own action into this node.
    test('leaves a slot for a screen to portal into', () => {
      renderWithProviders(<AppNavTop />, { route: '/exercises/1' })

      expect(document.getElementById('page-nav-action')).toBeInTheDocument()
    })
  })
})
