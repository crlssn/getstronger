// @vitest-environment jsdom

import { create } from '@bufbuild/protobuf'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/requests')>()),
  getCurrentUser: vi.fn(),
  updateUserAutofillSets: vi.fn(),
  updateUserAutoPause: vi.fn(),
}))

vi.mock('@/native/audioPreview', () => ({
  previewAnnouncement: vi.fn(),
  previewIntervalCue: vi.fn(),
  previewPaceTones: vi.fn(),
  previewHalfway: vi.fn(),
}))

import { previewHalfway } from '@/native/audioPreview'
import * as requests from '@/http/requests'
import { GetDashboardResponseSchema } from '@/proto/api/v1/routine_service_pb'
import { DistanceUnit, WeightUnit } from '@/proto/api/v1/shared_pb'
import {
  GetUserResponseSchema,
  UpdateUserAutofillSetsResponseSchema,
  UpdateUserAutoPauseResponseSchema,
} from '@/proto/api/v1/user_service_pb'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { useDashboardStore } from '@/stores/dashboard'
import { useLocaleStore } from '@/stores/locale'
import { useNotificationStore } from '@/stores/notifications'
import { usePreferencesStore } from '@/stores/preferences'
import { renderWithProviders } from '@/ui/testing'
import { ProfileView } from './ProfileView'

const mocked = {
  getCurrentUser: vi.mocked(requests.getCurrentUser),
  updateUserAutofillSets: vi.mocked(requests.updateUserAutofillSets),
  updateUserAutoPause: vi.mocked(requests.updateUserAutoPause),
}

const me = 'user-me'

const profile = (
  fields: {
    username?: string
    name?: string
    autofillSets?: boolean
    autoPause?: boolean
    weightUnit?: WeightUnit
    distanceUnit?: DistanceUnit
  } = {},
) =>
  create(GetUserResponseSchema, {
    user: {
      id: me,
      name: fields.name ?? 'Alex Morgan',
      username: fields.username ?? 'alex',
      email: 'alex@example.com',
      weightUnit: fields.weightUnit ?? WeightUnit.KILOGRAMS,
      distanceUnit: fields.distanceUnit ?? DistanceUnit.KILOMETERS,
      autofillSets: fields.autofillSets ?? false,
      autoPause: fields.autoPause ?? false,
    },
  })

const updated = () => ({ user: profile().user })

const render = () => renderWithProviders(<ProfileView />, { route: '/profile' })

/** The screen fetches before it renders anything, so specs wait for it. */
const loaded = () => screen.findByRole('heading', { name: 'Alex Morgan' })

describe('ProfileView', () => {
  beforeEach(() => {
    Object.values(mocked).forEach((mock) => mock.mockReset())
    mocked.getCurrentUser.mockResolvedValue(profile())
    mocked.updateUserAutofillSets.mockResolvedValue(
      create(UpdateUserAutofillSetsResponseSchema, updated()),
    )
    mocked.updateUserAutoPause.mockResolvedValue(
      create(UpdateUserAutoPauseResponseSchema, updated()),
    )
    vi.spyOn(useDashboardStore.getState(), 'load').mockResolvedValue(undefined)
    vi.spyOn(useNotificationStore.getState(), 'refreshUnreadNotifications').mockResolvedValue()
    useAuthStore.setState({ userId: me })
    useLocaleStore.setState({ theme: undefined })
    useNotificationStore.setState({ unreadCount: 0 })
    useDashboardStore.setState({ dashboard: undefined, failed: false })
    usePreferencesStore.setState({
      weightUnit: WeightUnit.KILOGRAMS,
      distanceUnit: DistanceUnit.KILOMETERS,
      autofillSets: false,
      autoPause: false,
      intervalCueLeadSeconds: 10,
    })
    useToastStore.getState().dismiss()
  })

  test('leads with who you are', async () => {
    render()

    // A tab root opens with the page header's h1, and the account card's name
    // sits under it as an h2 rather than as a second title.
    expect(await screen.findByRole('heading', { name: 'Me', level: 1 })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Alex Morgan' })).toBeInTheDocument()
    // The username and the way to change it read as one line under the name,
    // and it is rendered through handle(), so a missing one is not a lone '@'.
    expect(screen.getByText('@alex · Edit profile')).toBeInTheDocument()
    // Initials, because there are no avatars in the app.
    expect(screen.getByText('AM')).toBeInTheDocument()
  })

  // The address is on the account screen, which is the only place it can be
  // read and the only place it explains itself. Repeating it here cost the
  // card a line and told nobody anything they could act on.
  test('leaves the email address to the account screen', async () => {
    render()

    await loaded()
    expect(screen.queryByText('alex@example.com')).not.toBeInTheDocument()
  })

  // A username that has not loaded leaves the line as the action alone rather
  // than as a separator with nothing in front of it.
  test('drops the separator when there is no username', async () => {
    mocked.getCurrentUser.mockResolvedValue(profile({ username: '' }))
    render()

    await loaded()
    expect(screen.getByText('Edit profile')).toBeInTheDocument()
  })

  // The tab has no list to fall back to, so the skeleton was the whole page:
  // a fetch that failed left it pulsating with no way to ask again.
  describe('when the profile does not load', () => {
    test('offers a retry rather than a skeleton that never resolves', async () => {
      mocked.getCurrentUser.mockResolvedValue(undefined)
      render()

      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    })

    test('shows the profile once the retry lands', async () => {
      mocked.getCurrentUser.mockResolvedValueOnce(undefined)
      render()

      await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))

      expect(await screen.findByRole('heading', { name: 'Alex Morgan' })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  test('summarises how training is going', async () => {
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, {
        // The dashboard sends a three-workout preview; the stat is the total
        // beside it, so it must not be counted off the preview.
        workoutCount: 1284,
        recentWorkouts: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
        personalBests: [{ set: { id: 's1' } }],
        volumeThisWeek: 4200,
        distanceThisWeek: 8.4,
      }),
    })
    render()

    const stats = within(await screen.findByRole('region', { name: 'Training summary' }))
    expect(stats.getByText('1,284')).toBeInTheDocument()
    expect(stats.queryByText('3')).not.toBeInTheDocument()
    expect(stats.getByText('1')).toBeInTheDocument()
    expect(stats.getByText('4,200 kg')).toBeInTheDocument()
    expect(stats.getByText('8.4 km')).toBeInTheDocument()
    // Two figures scoped to the week stand side by side, so each says which
    // of the two it is rather than both reading "this week".
    expect(stats.getByText('volume this week')).toBeInTheDocument()
    expect(stats.getByText('distance this week')).toBeInTheDocument()
  })

  // Zeros would tell an athlete with a year of training that it is all gone.
  describe('when the dashboard does not load', () => {
    test('offers a retry in place of the figures and keeps the rest of the tab', async () => {
      useDashboardStore.setState({ failed: true })
      render()

      await loaded()
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
      expect(screen.queryByText('workouts')).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: /Units/ })).toBeInTheDocument()
    })

    test('shows the figures once the retry lands', async () => {
      useDashboardStore.setState({ failed: true })
      render()
      await loaded()

      vi.mocked(useDashboardStore.getState().load).mockImplementation(() => {
        useDashboardStore.setState({
          dashboard: create(GetDashboardResponseSchema, { workoutCount: 58 }),
          failed: false,
        })
        return Promise.resolve()
      })
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

      expect(await screen.findByText('58')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    test('keeps the figures it already holds when a refresh fails', async () => {
      useDashboardStore.setState({
        dashboard: create(GetDashboardResponseSchema, { workoutCount: 58 }),
        failed: true,
      })
      render()

      await loaded()
      expect(screen.getByText('58')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  // The dashboard reports kilometres whatever the set was entered in; the
  // card is one of the places the athlete's own unit is read back.
  test('shows the week’s distance in the unit the athlete reads in', async () => {
    mocked.getCurrentUser.mockResolvedValue(profile({ distanceUnit: DistanceUnit.MILES }))
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, { distanceThisWeek: 8.4 }),
    })
    render()

    const stats = within(await screen.findByRole('region', { name: 'Training summary' }))
    expect(stats.getByText('5.22 mi')).toBeInTheDocument()
  })

  describe('the notification badge', () => {
    test('stays away at zero', async () => {
      render()

      // Named without a count, and nothing drawn on it: the exact name is the
      // assertion, because the stats strip below has its own zeroes.
      const link = await screen.findByRole('link', { name: 'Notifications' })
      expect(link).toHaveAttribute('href', '/notifications')
      expect(link.parentElement).toHaveTextContent('')
    })

    // The count is in the control's name as well as on it: a red disc says
    // nothing to a reader who cannot see it.
    test('counts what is unread', async () => {
      useNotificationStore.setState({ unreadCount: 7 })
      render()

      expect(
        await screen.findByRole('link', { name: 'Notifications, 7 unread' }),
      ).toBeInTheDocument()
      expect(screen.getByText('7')).toBeVisible()
    })

    // Past this the badge is wider than the icon it sits on. The name still
    // says the real number — it is the disc that runs out of room, not the
    // sentence.
    test('caps at 99+', async () => {
      useNotificationStore.setState({ unreadCount: 250 })
      render()

      expect(
        await screen.findByRole('link', { name: 'Notifications, 250 unread' }),
      ).toBeInTheDocument()
      expect(screen.getByText('99+')).toBeVisible()
    })
  })

  // The value nobody has to open anything to read is the one they came to
  // check, so the row that opens a setting says what it is set to.
  test('opens each setting from a row that says what it is set to', async () => {
    mocked.getCurrentUser.mockResolvedValue(
      profile({ weightUnit: WeightUnit.POUNDS, distanceUnit: DistanceUnit.MILES }),
    )
    render()

    await loaded()
    const settings = within(await screen.findByRole('region', { name: 'Settings' }))
    const units = settings.getByRole('link', { name: /Units/ })
    expect(units).toHaveAttribute('href', '/settings/units')
    expect(units).toHaveTextContent('lbs · mi')

    // The language in its own name, which is what the screen behind the row
    // lists it as.
    const language = settings.getByRole('link', { name: /Language/ })
    expect(language).toHaveAttribute('href', '/settings/language')
    expect(language).toHaveTextContent('English')

    // The mode, not the palette it resolves to: following the device is what
    // this device is set to.
    const appearance = settings.getByRole('link', { name: /Appearance/ })
    expect(appearance).toHaveAttribute('href', '/settings/appearance')
    expect(appearance).toHaveTextContent('Device appearance')

    // The warning a recording gives before an interval ends, which is only
    // ever heard: the row is where it can be read. What the number is measured
    // from is part of the value — "10 seconds" alone reads as how long the
    // tone lasts.
    const cue = settings.getByRole('link', { name: /Interval cue/ })
    expect(cue).toHaveAttribute('href', '/settings/interval-cue')
    expect(cue).toHaveTextContent('10 seconds before the end')
  })

  test('says the interval cue is off once it is turned off', async () => {
    usePreferencesStore.setState({ intervalCueLeadSeconds: 0 })
    render()

    await loaded()
    const settings = within(await screen.findByRole('region', { name: 'Settings' }))
    expect(settings.getByRole('link', { name: /Interval cue/ })).toHaveTextContent('Off')
  })

  test('names the chosen palette on the appearance row once there is one', async () => {
    useLocaleStore.setState({ theme: 'dark' })
    render()

    await loaded()
    const settings = within(await screen.findByRole('region', { name: 'Settings' }))
    expect(settings.getByRole('link', { name: /Appearance/ })).toHaveTextContent('Dark')
  })

  // A boolean is a switch, not an Off/On segmented control.
  test('switches autofill on and off', async () => {
    render()

    await loaded()
    await userEvent.click(screen.getByRole('switch', { name: 'Repeat my last set' }))

    await waitFor(() => expect(mocked.updateUserAutofillSets).toHaveBeenCalledWith(true))
    expect(usePreferencesStore.getState().autofillSets).toBe(true)
  })

  // What a recording does before there is a recording to change it on, so it
  // sits beside the prefill rather than behind the recorder.
  test('switches auto-pause on and off', async () => {
    render()

    await loaded()
    await userEvent.click(screen.getByRole('switch', { name: 'Pause while I stand still' }))

    await waitFor(() => expect(mocked.updateUserAutoPause).toHaveBeenCalledWith(true))
    expect(usePreferencesStore.getState().autoPause).toBe(true)
  })

  // The one preference on this tab the account knows nothing about: it is the
  // device's, like the interval cue, and turning it on says what it will say.
  test('switches the half-way call on, and says it once', async () => {
    render()

    await loaded()
    await userEvent.click(screen.getByRole('switch', { name: 'Call the half-way point' }))

    expect(usePreferencesStore.getState().halfwayCue).toBe(true)
    expect(previewHalfway).toHaveBeenCalledWith(
      'Half way. {pause} 5 minutes per kilometre',
      true,
      'full',
    )
  })

  // The tab asks the account what the preferences are as it opens, and it
  // writes the reply into a store that outlives it — so a preference can move
  // while the read is out, from the units screen the tab was left for. The
  // reply is then the older of the two answers, and writing it back reverts a
  // unit the server has already accepted, here and on every other screen
  // reading the same cache.
  test('keeps a preference changed while the account was still being read', async () => {
    let answer = () => {}
    mocked.getCurrentUser.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve(profile({ weightUnit: WeightUnit.POUNDS, autofillSets: true, autoPause: true }))
      }),
    )
    render()

    await waitFor(() => expect(mocked.getCurrentUser).toHaveBeenCalled())
    usePreferencesStore.getState().setDistanceUnit(DistanceUnit.MILES)
    await act(async () => {
      answer()
    })

    // Nothing from the reply lands: the cache moved under it, so every value
    // it carries is the stale one.
    expect(usePreferencesStore.getState()).toMatchObject({
      distanceUnit: DistanceUnit.MILES,
      weightUnit: WeightUnit.KILOGRAMS,
      autofillSets: false,
      autoPause: false,
    })
  })

  // Three choices rather than a yes and a no, so the row leads to a screen of
  // its own and reads the choice back; off is the default.
  test('leads to the pace tones screen and reads the choice back', async () => {
    render()

    await loaded()
    const settings = within(await screen.findByRole('region', { name: 'Settings' }))
    const tones = settings.getByRole('link', { name: /Pace tones/ })
    expect(tones).toHaveAttribute('href', '/settings/pace-tones')
    expect(tones).toHaveTextContent('Off')

    act(() => usePreferencesStore.getState().setPaceReference('best'))
    expect(settings.getByRole('link', { name: /Pace tones/ })).toHaveTextContent('Best session')
  })

  // The switch this tab owns is inside the same window, and it is the one an
  // athlete is most likely to reach for on the way out to record.
  test('keeps auto-pause changed while the account was still being read', async () => {
    let answer = () => {}
    mocked.getCurrentUser.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve(profile())
      }),
    )
    render()

    await waitFor(() => expect(mocked.getCurrentUser).toHaveBeenCalled())
    usePreferencesStore.getState().setAutoPause(true)
    await act(async () => {
      answer()
    })

    expect(usePreferencesStore.getState().autoPause).toBe(true)
  })

  // Three levels of alarm for something done once: the only filled red button
  // in the app, in a tinted red card, under a red-outlined log out. The
  // destructive half sits behind the account screen now, and what stays on the
  // tab is the single tap.
  test('keeps the way out on the tab and the way off behind the account', async () => {
    render()

    const settings = within(await screen.findByRole('region', { name: 'Settings' }))
    const account = settings.getByRole('link', { name: /Account/ })
    expect(account).toHaveAttribute('href', '/settings/account')

    expect(screen.getByRole('link', { name: /Log out/ })).toHaveAttribute('href', '/logout')
    expect(screen.queryByRole('button', { name: /Delete account/ })).not.toBeInTheDocument()
  })

  // The whole identity row is the affordance that says the name and the
  // username can be changed; it opens the screen that changes them. A pencil
  // beside the name was a 32px target next to 300px of dead card.
  test('opens the account screen from the card as well as from the group', async () => {
    render()

    const identity = await screen.findByRole('link', { name: /Alex Morgan/ })
    expect(identity).toHaveAttribute('href', '/settings/account')
    expect(identity).toHaveAccessibleName(/Edit profile/)
  })

  test('is where the privacy policy is reached from', async () => {
    render()

    expect(await screen.findByRole('link', { name: /Privacy policy/ })).toHaveAttribute(
      'href',
      '/privacy',
    )
  })
})
