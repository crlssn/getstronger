// @vitest-environment jsdom

import { beforeEach, describe, expect, test, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ native: false, entries: new Map<string, string>() }))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
}))

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: ({ key }: { key: string }) => Promise.resolve({ value: bridge.entries.get(key) ?? null }),
    set: ({ key, value }: { key: string; value: string }) => {
      bridge.entries.set(key, value)
      return Promise.resolve()
    },
    remove: ({ key }: { key: string }) => {
      bridge.entries.delete(key)
      return Promise.resolve()
    },
    keys: () => Promise.resolve({ keys: [...bridge.entries.keys()] }),
  },
}))

import {
  cacheBudget,
  clearResponses,
  hasResponse,
  keepResponses,
  readResponse,
  writeResponse,
} from './responseCache'

const webView = new Map<string, string>()
const localStorageStub = {
  getItem: (key: string) => webView.get(key) ?? null,
  key: (index: number) => [...webView.keys()][index] ?? null,
  get length() {
    return webView.size
  },
  removeItem: (key: string) => void webView.delete(key),
  setItem: (key: string, value: string) => void webView.set(key, value),
}
Object.defineProperty(window, 'localStorage', { configurable: true, value: localStorageStub })

const key = (name: string) => `offlineCache:user-1:${name}`
const sized = (share: number) => 'x'.repeat(Math.floor(cacheBudget * share))

describe.each([
  { where: 'the browser', native: false },
  { where: 'the native app', native: true },
])('responseCache in $where', ({ native }) => {
  const entries = native ? bridge.entries : webView

  beforeEach(() => {
    bridge.native = native
    bridge.entries.clear()
    webView.clear()
  })

  test('reads back what it wrote, and nothing for what it did not', async () => {
    await writeResponse(key('a'), 'saved')

    expect(await readResponse(key('a'))).toBe('saved')
    expect(await hasResponse(key('a'))).toBe(true)
    expect(await readResponse(key('b'))).toBeUndefined()
    expect(await hasResponse(key('b'))).toBe(false)
  })

  test('drops the oldest response once the budget is spent', async () => {
    await writeResponse(key('oldest'), sized(0.4))
    await writeResponse(key('newer'), sized(0.4))
    await writeResponse(key('newest'), sized(0.4))

    expect(await readResponse(key('oldest'))).toBeUndefined()
    expect(await hasResponse(key('newer'))).toBe(true)
    expect(await hasResponse(key('newest'))).toBe(true)
  })

  test('counts a rewritten response once, and as new', async () => {
    await writeResponse(key('a'), sized(0.4))
    await writeResponse(key('b'), sized(0.4))
    await writeResponse(key('a'), sized(0.4))
    await writeResponse(key('c'), sized(0.4))

    expect(await hasResponse(key('a'))).toBe(true)
    expect(await hasResponse(key('b'))).toBe(false)
  })

  test('gives up what was browsed before what is kept', async () => {
    await writeResponse(key('library'), sized(0.4))
    await keepResponses([key('library')])
    await writeResponse(key('browsed'), sized(0.4))
    await writeResponse(key('newest'), sized(0.4))

    expect(await hasResponse(key('library'))).toBe(true)
    expect(await hasResponse(key('browsed'))).toBe(false)
  })

  test('refuses a response there is no room for without emptying the cache', async () => {
    await writeResponse(key('browsed'), 'saved')
    await writeResponse(key('huge'), sized(1.1))

    expect(await hasResponse(key('huge'))).toBe(false)
    expect(await hasResponse(key('browsed'))).toBe(true)
  })

  test('forgets an older copy it has no room to replace', async () => {
    await writeResponse(key('a'), 'stale')
    await writeResponse(key('a'), sized(1.1))

    expect(await readResponse(key('a'))).toBeUndefined()
  })

  test('writes nothing for a response no longer wanted when its turn comes', async () => {
    await writeResponse(key('a'), 'saved', () => false)

    expect(await readResponse(key('a'))).toBeUndefined()
  })

  // An earlier build kept no record of what it stored, so its entries would
  // never be counted or evicted.
  test('sweeps out responses it has no record of before the first write', async () => {
    entries.set(key('legacy'), sized(0.9))

    await writeResponse(key('a'), 'saved')

    expect(entries.has(key('legacy'))).toBe(false)
    expect(await readResponse(key('a'))).toBe('saved')
  })

  test('clears every response and nothing else, in both places', async () => {
    await writeResponse(key('a'), 'saved')
    entries.set('auth', 'kept')
    webView.set(key('left by an earlier build'), 'stale')

    await clearResponses()

    expect([...entries.keys()]).toEqual(['auth'])
    expect([...webView.keys()].filter((name) => name !== 'auth')).toEqual([])
  })
})

test('empties the WebView before the call returns, as a tab may close on it', async () => {
  bridge.native = false
  await writeResponse(key('a'), 'saved')

  const cleared = clearResponses()

  expect([...webView.keys()]).toEqual([])
  await cleared
})

describe('responseCache where storage misbehaves', () => {
  beforeEach(() => {
    bridge.native = false
    webView.clear()
  })

  test('survives a storage with no room left', async () => {
    const full = vi.spyOn(localStorageStub, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })

    await expect(writeResponse(key('a'), 'saved')).resolves.toBeUndefined()
    full.mockRestore()

    expect(await readResponse(key('a'))).toBeUndefined()
    await writeResponse(key('a'), 'saved')
    expect(await readResponse(key('a'))).toBe('saved')
  })

  test('has nothing to read from a storage that refuses access', async () => {
    const denied = vi.spyOn(localStorageStub, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(await readResponse(key('a'))).toBeUndefined()
    denied.mockRestore()
  })
})

describe('responseCache in the native app', () => {
  test('survives iOS clearing the WebView', async () => {
    bridge.native = true
    bridge.entries.clear()
    await writeResponse(key('a'), 'saved')

    webView.clear()

    expect(await readResponse(key('a'))).toBe('saved')
  })
})
