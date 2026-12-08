// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'

const {
  createExercise,
  createWorkout,
  getDashboard,
  getUser,
  login,
  markNotificationsAsRead,
  resendVerificationEmail,
  updateRoutine,
} = vi.hoisted(() => ({
  createExercise: vi.fn(),
  createWorkout: vi.fn(),
  getDashboard: vi.fn(),
  getUser: vi.fn(),
  login: vi.fn(),
  markNotificationsAsRead: vi.fn(),
  resendVerificationEmail: vi.fn(),
  updateRoutine: vi.fn(),
}))

vi.mock('./clients', () => ({
  authClient: { login, resendVerificationEmail },
  exerciseClient: { createExercise },
  feedClient: {},
  notificationClient: { markNotificationsAsRead },
  routineClient: { getDashboard, updateRoutine },
  userClient: { getUser },
  workoutClient: { createWorkout },
}))

import { CreateExerciseRequestSchema, ExerciseService } from '@/proto/api/v1/exercise_service_pb'
import { useMutationQueueStore } from '@/stores/mutationQueue'
import { Error as ApiError, ErrorDetailSchema } from '@/proto/api/v1/errors_pb'
import { setNavigator, type Navigate } from '@/router/navigation'
import { i18n } from '@/i18n'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { useConnectionStore } from '@/stores/connection'
import { useEmailVerificationStore } from '@/stores/emailVerification'
import {
  consumeRequestError,
  consumeRequestNotFound,
  createWorkout as createAWorkout,
  getCurrentUser,
  getDashboard as fetchDashboard,
  getUser as fetchUser,
  login as logIn,
  markNotificationAsRead,
  resendVerificationEmail as resend,
  updateRoutine as saveRoutine,
  verifyEmailPendingPath,
} from './requests'

const navigate = vi.fn<Navigate>()

beforeEach(() => {
  navigate.mockReset()
  setNavigator(navigate)
})

afterEach(() => {
  setNavigator(undefined)
})

describe('getDashboard', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // The server totals the week from the athlete's own Monday midnight, which it
  // can only find with the device's offset from UTC.
  it("sends the device's offset from UTC", async () => {
    // New York in winter: getTimezoneOffset counts minutes behind UTC.
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(300)
    getDashboard.mockResolvedValue({})

    await fetchDashboard('')

    expect(getDashboard).toHaveBeenCalledWith(
      expect.objectContaining({ utcOffsetMinutes: -300 }),
    )
  })
})

describe('markNotificationAsRead', () => {
  beforeEach(() => {
    markNotificationsAsRead.mockReset()
    markNotificationsAsRead.mockResolvedValue({})
  })

  it('sends a notification ID when marking one notification', async () => {
    const notificationId = 'c772e4cd-4b23-44df-bddd-22c96a444055'

    await markNotificationAsRead(notificationId)

    expect(markNotificationsAsRead).toHaveBeenCalledWith(
      expect.objectContaining({ notificationId }),
    )
  })

  it('omits the notification ID when marking every notification', async () => {
    await markNotificationAsRead()

    expect(markNotificationsAsRead).toHaveBeenCalledWith(
      expect.not.objectContaining({ notificationId: expect.anything() }),
    )
  })

  it('suppresses failures for best-effort item updates', async () => {
    markNotificationsAsRead.mockRejectedValue(new Error('network unavailable'))

    await expect(
      markNotificationAsRead('c772e4cd-4b23-44df-bddd-22c96a444055', true),
    ).resolves.toBe(undefined)
  })
})

describe('login', () => {
  beforeEach(() => {
    login.mockReset()
    useEmailVerificationStore.getState().clear()
  })

  it('sends an unverified account to the pending verification page', async () => {
    login.mockRejectedValue(
      new ConnectError('unverified', Code.FailedPrecondition, undefined, [
        {
          desc: ErrorDetailSchema,
          value: create(ErrorDetailSchema, { error: ApiError.EMAIL_NOT_VERIFIED }),
        },
      ]),
    )

    await logIn('alex.morgan@example.com', 'password123')

    // Pushed rather than replaced: the login screen stays in history, so a
    // user who mistyped their address can go back to it.
    expect(navigate).toHaveBeenCalledWith(
      verifyEmailPendingPath,
      expect.not.objectContaining({ replace: true }),
    )
    expect(useEmailVerificationStore.getState().pendingEmail).toBe('alex.morgan@example.com')
  })

  it('leaves other failures to the generic error handling', async () => {
    login.mockRejectedValue(new ConnectError('invalid credentials', Code.InvalidArgument))
    vi.stubGlobal('alert', vi.fn())

    await logIn('alex.morgan@example.com', 'wrong')

    expect(navigate).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('resendVerificationEmail', () => {
  beforeEach(() => {
    resendVerificationEmail.mockReset()
  })

  it('returns the cooldown the server is enforcing', async () => {
    resendVerificationEmail.mockResolvedValue({ retryAfterSeconds: 60 })

    await expect(resend('alex.morgan@example.com')).resolves.toEqual({ retryAfterSeconds: 60 })
    expect(resendVerificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'alex.morgan@example.com' }),
    )
  })

  it('reports failures to the caller instead of interrupting with a dialog', async () => {
    const alerted = vi.fn()
    vi.stubGlobal('alert', alerted)
    resendVerificationEmail.mockRejectedValue(new ConnectError('unavailable', Code.Internal))

    await expect(resend('alex.morgan@example.com')).resolves.toBe(undefined)
    expect(alerted).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

// Every request in this module routes its failures through one shared
// tryCatch, so these cover the behaviour all ~90 of them inherit.
describe('shared error handling', () => {
  const detailed = (error: ApiError) =>
    new ConnectError('rejected', Code.FailedPrecondition, undefined, [
      { desc: ErrorDetailSchema, value: create(ErrorDetailSchema, { error }) },
    ])

  beforeEach(() => {
    getUser.mockReset()
    createWorkout.mockReset()
    useToastStore.getState().dismiss()
    useConnectionStore.setState({ online: true })
    useAuthStore.setState({ userId: 'user-1', accessToken: 'token' })
  })

  it.each([
    ['en', 'Too many attempts. Please try again later.'],
    ['sv', 'För många försök. Försök igen senare.'],
  ])('localizes exhausted request budgets in %s', async (locale, message) => {
    const previous = i18n.language
    try {
      await i18n.changeLanguage(locale)
      getUser.mockRejectedValue(new ConnectError('server text', Code.ResourceExhausted))
      await getCurrentUser('user-1')
      expect(consumeRequestError()).toBe(message)
      expect(useConnectionStore.getState().online).toBe(true)
      expect(useAuthStore.getState().accessToken).toBe('token')
    } finally {
      await i18n.changeLanguage(previous)
    }
  })

  // A detail screen hides the thing it asked for, so it needs the one
  // distinction the message cannot carry: gone, or never arrived.
  it('marks a refusal that says the thing is not there', async () => {
    getUser.mockRejectedValue(new ConnectError('no such plan', Code.NotFound))

    await fetchUser('user-2')

    expect(consumeRequestNotFound()).toBe(true)
    // Consuming is a read-once: the next caller must not inherit it.
    expect(consumeRequestNotFound()).toBe(false)
  })

  it.each([
    ['a server error', Code.Internal],
    ['an unreachable backend', Code.Unavailable],
  ])('does not read %s as the thing being gone', async (_, code) => {
    getUser.mockRejectedValue(new ConnectError('transport', code))

    await fetchUser('user-2')

    expect(consumeRequestNotFound()).toBe(false)
  })

  it('clears a previous not-found once a request succeeds', async () => {
    getUser.mockRejectedValue(new ConnectError('no such user', Code.NotFound))
    await fetchUser('user-2')

    getUser.mockResolvedValue({ user: { id: 'user-2' } })
    await fetchUser('user-2')

    expect(consumeRequestNotFound()).toBe(false)
  })

  // Nothing the backend sends is written for a reader: a refusal arrives as
  // "[failed_precondition]" or as a Go sentence in English, so what the
  // caller renders inline is a catalogue message chosen by the code.
  it.each([
    [Code.InvalidArgument, 'en', 'That was not accepted. Check what you entered and try again.'],
    [Code.InvalidArgument, 'sv', 'Det godkändes inte. Kontrollera uppgifterna och försök igen.'],
    [Code.FailedPrecondition, 'en', 'That cannot be done right now.'],
    [Code.FailedPrecondition, 'sv', 'Det går inte att göra just nu.'],
    [Code.PermissionDenied, 'en', 'You do not have permission to do that.'],
    [Code.PermissionDenied, 'sv', 'Du har inte behörighet att göra det.'],
    [Code.AlreadyExists, 'en', 'That already exists.'],
    [Code.AlreadyExists, 'sv', 'Det finns redan.'],
    [Code.NotFound, 'en', 'That could not be found.'],
    [Code.NotFound, 'sv', 'Det gick inte att hitta.'],
    [Code.Internal, 'en', 'Something went wrong. Please try again.'],
    [Code.Internal, 'sv', 'Något gick fel. Försök igen.'],
    [Code.DeadlineExceeded, 'en', 'Something went wrong. Please try again.'],
  ])('renders a %s refusal from the catalogue in %s', async (code, locale, message) => {
    const previous = i18n.language
    try {
      await i18n.changeLanguage(locale)
      getUser.mockRejectedValue(new ConnectError('workout must start before it finishes', code))

      await fetchUser('user-2')

      expect(consumeRequestError()).toBe(message)
      // Consuming is a read-once: the next caller must not inherit it.
      expect(consumeRequestError()).toBeUndefined()
      expect(useToastStore.getState().toast).toBeNull()
    } finally {
      await i18n.changeLanguage(previous)
    }
  })

  // The bare token is what an error built with a nil cause carries, and the
  // only text on screen before the codes were mapped.
  it('never renders the protocol token', async () => {
    getUser.mockRejectedValue(new ConnectError('', Code.FailedPrecondition))

    await fetchUser('user-2')

    expect(consumeRequestError()).toBe('That cannot be done right now.')
  })

  // The failure the app used to swallow. Silence here is what let the screens
  // render an unreachable backend as an empty list, so an unreachable backend
  // now says so — and says it about the connection, not about the request.
  it('names a connectivity failure as one', async () => {
    getUser.mockRejectedValue(new ConnectError('transport', Code.Unavailable))

    await getCurrentUser('user-1')

    expect(consumeRequestError()).toContain('offline')
    expect(useConnectionStore.getState().online).toBe(false)
  })

  // The banner carries the offline state; each failed action can still say so
  // inline where it was tried.
  it('records the failure even while already offline', async () => {
    useConnectionStore.setState({ online: false })
    getUser.mockRejectedValue(new ConnectError('transport', Code.Unavailable))

    await getCurrentUser('user-1')

    expect(consumeRequestError()).toContain('offline')
    expect(useConnectionStore.getState().online).toBe(false)
  })

  // An Unknown carries a transport message the user can do nothing with.
  it('replaces an unknown failure’s message with one that means something', async () => {
    getUser.mockRejectedValue(new ConnectError('[unknown] Failed to fetch', Code.Unknown))

    await getCurrentUser('user-1')

    expect(consumeRequestError()).toBe('Something went wrong. Please try again.')
  })

  // The app changing its mind — a superseded search, a screen left behind — is
  // not something the user did or needs telling about.
  it('stays quiet about a cancelled request', async () => {
    getUser.mockRejectedValue(new ConnectError('aborted', Code.Canceled))

    await getCurrentUser('user-1')

    expect(consumeRequestError()).toBeUndefined()
  })

  it('ends the session when the server rejects the token', async () => {
    getUser.mockRejectedValue(new ConnectError('expired', Code.Unauthenticated))

    await getCurrentUser('user-1')

    expect(useAuthStore.getState().accessToken).toBe('')
    expect(navigate).toHaveBeenCalledWith('/login', { replace: true })
  })

  // A missing current user means the account is gone, not that a lookup
  // missed, so it ends the session like an expired token.
  it('ends the session when the current user has gone missing', async () => {
    getUser.mockRejectedValue(new ConnectError('no such user', Code.NotFound))

    await getCurrentUser('user-1')

    expect(useAuthStore.getState().accessToken).toBe('')
  })

  it('translates a known error detail rather than showing the raw message', async () => {
    getUser.mockRejectedValue(detailed(ApiError.PASSWORDS_DO_NOT_MATCH))

    await getCurrentUser('user-1')

    expect(consumeRequestError()).toBe('Passwords do not match')
  })

  // The caller queues the workout for a later retry, which it can only do if
  // the failure reaches it.
  it('rethrows a failed workout save instead of swallowing it', async () => {
    createWorkout.mockRejectedValue(new ConnectError('offline', Code.Unavailable))

    await expect(createAWorkout({} as never)).rejects.toThrow(ConnectError)
  })

  it('resolves with the response when nothing fails', async () => {
    getUser.mockResolvedValue({ user: { id: 'user-1' } })

    await expect(getCurrentUser('user-1')).resolves.toEqual({ user: { id: 'user-1' } })
    expect(consumeRequestError()).toBeUndefined()
  })
})

// An exercise created offline is referenced by id before the server has it, so
// a save naming it must wait for the queued create or be refused.
describe('writes that can name a queued exercise', () => {
  let land = (): void => {}

  beforeEach(() => {
    useMutationQueueStore.setState({ pending: [] })
    useMutationQueueStore
      .getState()
      .enqueue(
        ExerciseService.method.createExercise,
        create(CreateExerciseRequestSchema, { id: 'exercise-1', name: 'Sled push' }),
      )
    createExercise.mockReset()
    createExercise.mockReturnValue(
      new Promise((resolve) => {
        land = () => resolve({ id: 'exercise-1' })
      }),
    )
    createWorkout.mockReset()
    createWorkout.mockResolvedValue({ workoutId: 'workout-1' })
    updateRoutine.mockReset()
    updateRoutine.mockResolvedValue({})
  })

  it.each([
    ['createWorkout', () => createAWorkout({} as never), createWorkout],
    ['updateRoutine', () => saveRoutine('routine-1', 'Legs', ['exercise-1']), updateRoutine],
  ])('%s is sent after the queued exercise lands', async (_name, save, sent) => {
    const saving = save()
    await vi.waitFor(() => expect(createExercise).toHaveBeenCalled())

    expect(sent).not.toHaveBeenCalled()

    land()
    await saving

    expect(sent).toHaveBeenCalledTimes(1)
    expect(useMutationQueueStore.getState().pending).toHaveLength(0)
  })
})
