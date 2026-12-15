// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  CapacitorHttp: { request: vi.fn() },
}))

import { CapacitorHttp } from '@capacitor/core'
import { create } from '@bufbuild/protobuf'
import { createClient } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'

import { GetUserRequestSchema, UserService } from '@/proto/api/v1/user_service_pb'
import { useAuthStore } from '@/stores/auth'
import { isConnectivityError, offlineCache } from './offlineCache'
import { nativeFetch } from './native'

const request = vi.mocked(CapacitorHttp.request)

const jsonHeaders = { 'content-type': 'application/json' }

// native-bridge.js rejects an offline plugin call with a CapacitorException:
// a plain Error carrying the platform's message and error domain.
const nativeOfflineError = () =>
  Object.assign(new Error('The Internet connection appears to be offline.'), {
    code: 'NSURLErrorDomain',
  })

describe('nativeFetch', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    request.mockReset()
  })

  test('routes unary requests through the native http layer', async () => {
    request.mockResolvedValue({
      data: { accessToken: 'token' },
      headers: jsonHeaders,
      status: 200,
      url: '',
    })

    const body = new TextEncoder().encode(JSON.stringify({ email: 'a@b.c' }))
    const res = await nativeFetch('https://api.example.com/api.v1.AuthService/Login', {
      body,
      headers: jsonHeaders,
      method: 'POST',
    })

    expect(request).toHaveBeenCalledWith({
      data: { email: 'a@b.c' },
      headers: jsonHeaders,
      method: 'POST',
      url: 'https://api.example.com/api.v1.AuthService/Login',
    })
    expect(res.status).toBe(200)
    // CapacitorHttp parses JSON bodies; connect must receive the raw text back.
    await expect(res.text()).resolves.toBe(JSON.stringify({ accessToken: 'token' }))
  })

  test('keeps streaming requests on the webview fetch', async () => {
    const streamed = new Response('stream')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(streamed)

    const res = await nativeFetch('https://api.example.com/api.v1.NotificationService/Unread', {
      headers: { 'content-type': 'application/connect+json' },
      method: 'POST',
    })

    expect(res).toBe(streamed)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  })

  test('passes error statuses and string bodies through untouched', async () => {
    request.mockResolvedValue({
      data: JSON.stringify({ code: 'unauthenticated', message: 'expired' }),
      headers: jsonHeaders,
      status: 401,
      url: '',
    })

    const res = await nativeFetch('https://api.example.com/api.v1.UserService/GetUser', {
      body: new TextEncoder().encode('{}'),
      headers: jsonHeaders,
      method: 'POST',
    })

    expect(res.status).toBe(401)
    await expect(res.json()).resolves.toEqual({ code: 'unauthenticated', message: 'expired' })
  })

  test('rejects when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      nativeFetch('https://api.example.com/api.v1.UserService/GetUser', {
        headers: jsonHeaders,
        method: 'POST',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(request).not.toHaveBeenCalled()
  })

  // fetch rejects with a TypeError when the network fails, and the offline
  // paths key off that; the native layer has to keep the same contract.
  test('rejects a failed native call as a network TypeError', async () => {
    const cause = nativeOfflineError()
    request.mockRejectedValue(cause)

    const rejection = nativeFetch('https://api.example.com/api.v1.UserService/GetUser', {
      body: new TextEncoder().encode('{}'),
      headers: jsonHeaders,
      method: 'POST',
    })

    await expect(rejection).rejects.toBeInstanceOf(TypeError)
    await expect(rejection).rejects.toMatchObject({ message: cause.message, cause })
  })

  test('rejects as an abort when the signal fires during the native call', async () => {
    const controller = new AbortController()
    request.mockImplementation(() => {
      controller.abort()
      return Promise.reject(nativeOfflineError())
    })

    await expect(
      nativeFetch('https://api.example.com/api.v1.UserService/GetUser', {
        body: new TextEncoder().encode('{}'),
        headers: jsonHeaders,
        method: 'POST',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('nativeFetch behind connect', () => {
  // The jsdom build used by vitest ships without localStorage.
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
      },
    })
    useAuthStore.setState({ userId: 'u1', accessToken: 'token' })
    request.mockReset()
  })

  const client = () =>
    createClient(
      UserService,
      createConnectTransport({
        baseUrl: 'https://api.example.com',
        fetch: nativeFetch,
        interceptors: [offlineCache],
      }),
    )

  test('reads a native offline failure as lost connectivity', async () => {
    request.mockRejectedValue(nativeOfflineError())

    const error: unknown = await client()
      .getUser({ id: 'u1' })
      .catch((e: unknown) => e)

    expect(isConnectivityError(error)).toBe(true)
  })

  test('serves the cached read when the device is offline', async () => {
    request.mockResolvedValueOnce({
      data: { user: { id: 'u1', name: 'Ada' } },
      headers: jsonHeaders,
      status: 200,
      url: '',
    })
    await client().getUser(create(GetUserRequestSchema, { id: 'u1' }))
    request.mockRejectedValueOnce(nativeOfflineError())

    const res = await client().getUser({ id: 'u1' })

    expect(res.user?.name).toBe('Ada')
  })
})
