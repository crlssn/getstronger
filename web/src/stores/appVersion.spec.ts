// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ native: false }))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
}))

import { fetchDeployedVersion, isOutdated, useAppVersionStore } from './appVersion'

describe('isOutdated', () => {
  it('reports a deploy when the served version differs', () => {
    expect(isOutdated('abc123', 'def456')).toBe(true)
  })

  it('stays quiet when the versions match', () => {
    expect(isOutdated('abc123', 'abc123')).toBe(false)
  })

  it.each([
    ['a missing version', undefined],
    ['a null version', null],
    ['a non-string version', 42],
    ['an empty string', ''],
  ])('does not prompt on %s', (_label, latest) => {
    expect(isOutdated('abc123', latest)).toBe(false)
  })

  it('does not prompt when the running version is unknown', () => {
    // A dev build has no injected version; never nag in that case.
    expect(isOutdated('', 'def456')).toBe(false)
  })
})

const respondWith = (body: unknown, ok = true) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok,
    json: () => Promise.resolve(body),
  } as Response)

describe('fetchDeployedVersion', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads the deployed version', async () => {
    respondWith({ version: 'def456' })

    await expect(fetchDeployedVersion()).resolves.toBe('def456')
  })

  // A stale read defeats the whole point of polling.
  it('asks for an uncached copy', async () => {
    const fetchMock = respondWith({ version: 'def456' })

    await fetchDeployedVersion()

    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/^\/version\.json\?t=\d+$/), {
      cache: 'no-store',
    })
  })

  it.each([
    ['a malformed body', { version: 42 }],
    ['a body with no version', {}],
    ['a null body', null],
  ])('gives up on %s', async (_label, body) => {
    respondWith(body)

    await expect(fetchDeployedVersion()).resolves.toBeUndefined()
  })

  it('gives up on an error response', async () => {
    respondWith({ version: 'def456' }, false)

    await expect(fetchDeployedVersion()).resolves.toBeUndefined()
  })

  it('gives up when the request throws', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))

    await expect(fetchDeployedVersion()).resolves.toBeUndefined()
  })
})

describe('useAppVersionStore', () => {
  const store = () => useAppVersionStore.getState()

  beforeEach(() => {
    useAppVersionStore.setState({
      runningVersion: 'abc123',
      updateAvailable: false,
      dismissedVersion: '',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('offers the update once a new version is deployed', async () => {
    respondWith({ version: 'def456' })

    await store().check()

    expect(store().updateAvailable).toBe(true)
  })

  it('stays quiet while the deployed version is the running one', async () => {
    respondWith({ version: 'abc123' })

    await store().check()

    expect(store().updateAvailable).toBe(false)
  })

  it('stops offering a version the user dismissed', async () => {
    respondWith({ version: 'def456' })

    await store().dismiss()
    await store().check()

    expect(store().dismissedVersion).toBe('def456')
    expect(store().updateAvailable).toBe(false)
  })

  // Otherwise dismissing once would silence every later deploy too.
  it('offers again when a further version lands after a dismissal', async () => {
    respondWith({ version: 'def456' })
    await store().dismiss()

    respondWith({ version: 'ghi789' })
    await store().check()

    expect(store().updateAvailable).toBe(true)
  })
})

// Mirrors the store's own interval, so shortening or lengthening it there
// fails this spec rather than passing quietly.
const pollIntervalMs = 5 * 60 * 1000

const visibility = (state: DocumentVisibilityState) =>
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)

const backgroundThenForeground = async () => {
  visibility('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
}

describe('useAppVersionStore.start', () => {
  const store = () => useAppVersionStore.getState()

  beforeEach(() => {
    bridge.native = false
    // The poller is a production-only concern, and returns immediately without this.
    vi.stubEnv('PROD', true)
    vi.useFakeTimers()
    useAppVersionStore.setState({
      runningVersion: 'abc123',
      updateAvailable: false,
      dismissedVersion: '',
    })
  })

  afterEach(() => {
    // `timer` is a module singleton: a test that left it set would make the next
    // `start()` return early.
    store().stop()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('checks on start and again on every interval', async () => {
    const fetchMock = respondWith({ version: 'abc123' })

    store().start()
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(pollIntervalMs)

    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  // A tab left open for hours is the likeliest place to be running a dead build.
  it('re-checks when a backgrounded tab comes back', async () => {
    const fetchMock = respondWith({ version: 'abc123' })
    store().start()
    await vi.advanceTimersByTimeAsync(0)
    fetchMock.mockClear()

    await backgroundThenForeground()

    expect(fetchMock).not.toHaveBeenCalled()

    visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  // Native assets ship inside the binary, so a web deploy changes nothing there.
  it('does not poll inside the native app', async () => {
    bridge.native = true
    const fetchMock = respondWith({ version: 'abc123' })
    const listen = vi.spyOn(document, 'addEventListener')

    store().start()
    await vi.advanceTimersByTimeAsync(pollIntervalMs)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(listen).not.toHaveBeenCalledWith('visibilitychange', expect.anything())
  })

  it('runs one poller however often it is started', async () => {
    const fetchMock = respondWith({ version: 'abc123' })

    store().start()
    store().start()
    await vi.advanceTimersByTimeAsync(pollIntervalMs)

    // One check on the first start and one on the single interval, not two of each.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('stops polling and listening', async () => {
    const fetchMock = respondWith({ version: 'abc123' })
    store().start()
    await vi.advanceTimersByTimeAsync(0)
    fetchMock.mockClear()

    store().stop()
    visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(pollIntervalMs)

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
