// @vitest-environment jsdom

import { act, fireEvent, screen } from '@testing-library/react'
import { Link, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const haptics = vi.hoisted(() => ({ vibrateRestOver: vi.fn() }))
vi.mock('@/native/haptics', () => haptics)

import { quickWorkoutRoutineID, useWorkoutStore } from '@/stores/workout'
import { renderWithProviders } from '@/ui/testing'
import { AppRestTimerBanner } from './AppRestTimerBanner'

const Pathname = () => <output aria-label="Path">{useLocation().pathname}</output>

/** The banner in the shell, with a field to type in and links to leave by. */
const renderShell = (route: string) =>
  renderWithProviders(
    <>
      <AppRestTimerBanner />
      <Pathname />
      <input aria-label="Comment" />
      <input type="checkbox" aria-label="Public" />
      <Link to="/home">Home</Link>
    </>,
    { route },
  )

const pathname = () => screen.getByLabelText('Path').textContent
const restOver = () => screen.queryByRole('region', { name: 'Rest over' })
const runOut = () =>
  act(() => {
    vi.advanceTimersByTime(3000)
  })

const now = new Date('2026-08-14T12:00:00Z')
const inSeconds = (seconds: number) => new Date(now.getTime() + seconds * 1000).toISOString()

const resting = (secondsLeft: number, totalSeconds = 90) => {
  useWorkoutStore.setState({
    workouts: {
      [quickWorkoutRoutineID]: {
        startedAt: '2026-08-14T11:50:00Z',
        exerciseSets: { squat: [{ weight: 100, reps: 5 }] },
        restTimerEndsAt: inSeconds(secondsLeft),
        restTimerTotalSeconds: totalSeconds,
      },
    },
  })
}

const banner = () => screen.queryByRole('region', { name: /Rest timer/ })

describe('AppRestTimerBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(now)
    useWorkoutStore.setState({ workouts: {} })
    haptics.vibrateRestOver.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('says nothing when no rest is running', () => {
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    expect(banner()).not.toBeInTheDocument()
  })

  test('counts the rest down while the user is elsewhere', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    expect(banner()).toHaveAccessibleName('Rest timer: 01:30')
  })

  // The workout screens run their own timer; this is for when the user has
  // left the session.
  test.each(['/workouts/quick', '/workouts/routine/routine-1'])(
    'stays out of the way on %s',
    (route) => {
      resting(90)
      renderWithProviders(<AppRestTimerBanner />, { route })

      expect(banner()).not.toBeInTheDocument()
    },
  )

  // Same shape as the banner on the workout itself: the digits are the whole
  // message, with no REST eyebrow and no clock icon beside them. Their size is
  // set in the stylesheet, so the one-row alignment is checked on screen.
  test('leads with the countdown alone, with no eyebrow beside it', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    const copy = screen.getByText('01:30').parentElement
    expect(copy).toHaveTextContent(/^01:30$/)
    expect(copy?.querySelector('svg')).toBeNull()
  })

  test('offers a way back to the workout', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    expect(screen.getByRole('link', { name: /Go to workout/ })).toHaveAttribute(
      'href',
      '/workouts/quick',
    )
  })

  test('ticks down', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(banner()).toHaveAccessibleName('Rest timer: 01:25')
  })

  // Once the rest is over the timer is cleared, which is what stops the tab
  // bar showing a countdown that has already finished.
  test('clears the timer when the rest runs out', () => {
    resting(2)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(
      useWorkoutStore.getState().workouts[quickWorkoutRoutineID]?.restTimerEndsAt,
    ).toBeUndefined()
    expect(banner()).not.toBeInTheDocument()
  })

  // Each timer is retired once; without that the expiry would fire on every
  // tick afterwards and keep pulling the user back.
  test('retires a finished timer only once', () => {
    resting(1)
    const setRestTimer = vi.spyOn(useWorkoutStore.getState(), 'setRestTimer')
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(setRestTimer).toHaveBeenCalledTimes(1)
    setRestTimer.mockRestore()
  })

  // The athlete is looking at the room, not the screen: a rest that ends
  // without a physical signal has not ended as far as they are concerned.
  test('vibrates once when the rest runs out', () => {
    resting(1)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(haptics.vibrateRestOver).toHaveBeenCalledTimes(1)
    expect(haptics.vibrateRestOver).toHaveBeenCalledWith(Date.parse(inSeconds(1)))
  })

  test('stays still while the rest is running', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(haptics.vibrateRestOver).not.toHaveBeenCalled()
  })

  // Clearing the timer from elsewhere — a skip on the workout screen, or the
  // workout finishing — is not the rest running out.
  test('stays still when the rest is cleared before it runs out', () => {
    resting(90)
    renderWithProviders(<AppRestTimerBanner />, { route: '/home' })

    act(() => {
      useWorkoutStore.getState().setRestTimer(quickWorkoutRoutineID)
      vi.advanceTimersByTime(95_000)
    })

    expect(haptics.vibrateRestOver).not.toHaveBeenCalled()
  })

  test('goes back to the workout when the rest runs out on a screen with nothing to lose', () => {
    resting(2)
    renderShell('/home')

    runOut()

    expect(pathname()).toBe('/workouts/quick')
    expect(restOver()).not.toBeInTheDocument()
  })

  // Leaving a form discards what was typed into it, so the athlete is told
  // rather than taken.
  test.each([
    '/exercises/create',
    '/exercises/exercise-1/edit',
    '/routines/create',
    '/plans/plan-1/edit',
    '/workouts/workout-1/edit',
  ])('says the rest is over instead of leaving %s', (route) => {
    resting(2)
    renderShell(route)

    runOut()

    expect(pathname()).toBe(route)
    expect(restOver()).toHaveTextContent('Rest over')
    expect(screen.getByRole('link', { name: /Go to workout/ })).toHaveAttribute(
      'href',
      '/workouts/quick',
    )
    expect(haptics.vibrateRestOver).toHaveBeenCalledTimes(1)
  })

  test('says the rest is over instead of leaving a text field being typed in', () => {
    resting(2)
    renderShell('/workouts/workout-1')
    screen.getByLabelText('Comment').focus()

    runOut()

    expect(pathname()).toBe('/workouts/workout-1')
    expect(restOver()).toBeInTheDocument()
  })

  test('still goes back when what is focused holds no text', () => {
    resting(2)
    renderShell('/home')
    screen.getByLabelText('Public').focus()

    runOut()

    expect(pathname()).toBe('/workouts/quick')
  })

  test('keeps saying so after the form is left, until the workout is reached', () => {
    resting(2)
    renderShell('/exercises/create')
    runOut()

    fireEvent.click(screen.getByRole('link', { name: 'Home' }))
    expect(pathname()).toBe('/home')
    expect(restOver()).toBeInTheDocument()

    fireEvent.click(screen.getByRole('link', { name: /Go to workout/ }))
    expect(pathname()).toBe('/workouts/quick')

    fireEvent.click(screen.getByRole('link', { name: 'Home' }))
    expect(restOver()).not.toBeInTheDocument()
  })

  test('stops saying so once the workout is gone', () => {
    resting(2)
    renderShell('/exercises/create')
    runOut()
    expect(restOver()).toBeInTheDocument()

    act(() => {
      useWorkoutStore.setState({ workouts: {} })
    })

    expect(restOver()).not.toBeInTheDocument()
  })
})
