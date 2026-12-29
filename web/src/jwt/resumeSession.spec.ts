// @vitest-environment jsdom

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Code, ConnectError } from '@connectrpc/connect'

vi.mock('@/jwt/jwt', () => ({ refreshAccessTokenOrLogout: vi.fn() }))
vi.mock('@/posthog', () => ({ identifyUser: vi.fn(), resetUser: vi.fn() }))

import * as jwt from '@/jwt/jwt'
import { identifyUser } from '@/posthog'
import { useAuthStore } from '@/stores/auth'
import { useNotificationStore } from '@/stores/notifications'
import { resumeSession } from './resumeSession'

const refreshAccessTokenOrLogout = vi.mocked(jwt.refreshAccessTokenOrLogout)
const pollUnreadNotifications = vi.fn()

describe('resumeSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    refreshAccessTokenOrLogout.mockResolvedValue(undefined)
    useNotificationStore.setState({ pollUnreadNotifications })
    useAuthStore.setState({ userId: 'user-1', accessToken: 'access-token' })
  })

  // Boot renders straight after this returns, so nothing in it may wait.
  test('starts the session without waiting for a refresh that never answers', () => {
    refreshAccessTokenOrLogout.mockReturnValue(new Promise(() => {}))

    expect(resumeSession()).toBeUndefined()

    expect(refreshAccessTokenOrLogout).toHaveBeenCalledTimes(1)
    expect(identifyUser).toHaveBeenCalledWith('user-1')
    expect(pollUnreadNotifications).toHaveBeenCalledTimes(1)
  })

  test('keeps the session when the refresh fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failure = new ConnectError('no answer', Code.Unavailable)
    refreshAccessTokenOrLogout.mockRejectedValue(failure)

    resumeSession()

    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), failure))
    expect(useAuthStore.getState().accessToken).toBe('access-token')
  })

  test('does nothing for a signed-out visitor', () => {
    useAuthStore.setState({ userId: '', accessToken: '' })

    resumeSession()

    expect(refreshAccessTokenOrLogout).not.toHaveBeenCalled()
    expect(identifyUser).not.toHaveBeenCalled()
    expect(pollUnreadNotifications).not.toHaveBeenCalled()
  })
})
