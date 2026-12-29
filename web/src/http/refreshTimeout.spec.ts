// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Code } from '@connectrpc/connect'

// Read once, when the transport is created on import.
vi.hoisted(() => vi.stubEnv('VITE_API_URL', 'https://api.example.com'))

import { useAuthStore } from '@/stores/auth'
import { isConnectivityError } from './offlineCache'
import { getExercise, refreshToken } from './requests'

const jsonHeaders = { 'content-type': 'application/json' }
const unauthenticated = () =>
  new Response(JSON.stringify({ code: 'unauthenticated' }), { status: 401, headers: jsonHeaders })

// What fetch does with a server that accepts the request and never responds.
const neverAnswers = (init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    )
  })

describe('refreshing the access token', () => {
  const fetchMock = vi.fn<typeof globalThis.fetch>()
  const sentTo = (method: string) =>
    fetchMock.mock.calls.filter(([url]) => new Request(url).url.endsWith(method)).length

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    useAuthStore.setState({ userId: 'user-1', accessToken: 'expired-token' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fetchMock.mockReset()
  })

  test('gives up on a server that never answers, as lost connectivity', async () => {
    fetchMock.mockImplementation((_url, init) => neverAnswers(init))

    const settled = refreshToken().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(15_000)

    const failure = await settled
    expect(failure).toMatchObject({ code: Code.Unavailable })
    expect(isConnectivityError(failure)).toBe(true)
  })

  // Replaying with the expired token would be refused as a dead session.
  test('keeps the athlete signed in when an expired token cannot be renewed', async () => {
    fetchMock.mockImplementation((url, init) =>
      new Request(url).url.endsWith('/RefreshToken')
        ? neverAnswers(init)
        : Promise.resolve(unauthenticated()),
    )

    const settled = getExercise('exercise-1')
    await vi.advanceTimersByTimeAsync(15_000)
    await settled

    expect(sentTo('/GetExercise')).toBe(1)
    expect(useAuthStore.getState().accessToken).toBe('expired-token')
  })

  test('still ends the session when the refresh token is refused', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(unauthenticated()))

    await getExercise('exercise-1')

    expect(useAuthStore.getState().accessToken).toBe('')
  })
})
