// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { ConnectionStatus } from '@capacitor/network'

const bridge = vi.hoisted(() => ({
  native: false,
  listeners: [] as Array<(status: ConnectionStatus) => void>,
  status: { connected: true, connectionType: 'wifi' },
  failing: false,
  attempts: 0,
  remove: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
}))

vi.mock('@capacitor/network', () => ({
  Network: {
    getStatus: () =>
      bridge.failing ? Promise.reject(new Error('unavailable')) : Promise.resolve(bridge.status),
    addListener: (_event: string, listener: (status: ConnectionStatus) => void) => {
      bridge.attempts++
      if (bridge.failing) return Promise.reject(new Error('unavailable'))
      bridge.listeners.push(listener)
      return Promise.resolve({ remove: bridge.remove })
    },
  },
}))

import { useConnectionStore } from './connection'

const store = () => useConnectionStore.getState()

/**
 * Starts the store and waits for the native subscription and the baseline
 * reading that follows it, so neither lands in the middle of a test.
 */
const startNative = async (): Promise<(status: ConnectionStatus) => void> => {
  store().start()
  await vi.waitFor(() => expect(bridge.listeners).toHaveLength(1))
  await vi.waitFor(() => expect(store().connectionType).toBe(bridge.status.connectionType))
  return bridge.listeners[0]
}

describe('useConnectionStore', () => {
  beforeEach(() => {
    bridge.native = false
    bridge.listeners = []
    bridge.status = { connected: true, connectionType: 'wifi' }
    bridge.failing = false
    bridge.attempts = 0
    bridge.remove.mockClear()
    useConnectionStore.setState({
      online: navigator.onLine,
      connectionType: 'unknown',
      reconnectCallbacks: [],
    })
  })

  afterEach(() => {
    store().stop()
  })

  test('starts from the browser connectivity state', () => {
    expect(store().online).toBe(navigator.onLine)
    expect(store().connectionType).toBe('unknown')
  })

  test('runs reconnect callbacks when connectivity returns', () => {
    const callback = vi.fn()
    store().onReconnect(callback)

    store().setOnline(false)
    expect(callback).not.toHaveBeenCalled()

    store().setOnline(true)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  test('does not run reconnect callbacks while already online', () => {
    const callback = vi.fn()
    store().onReconnect(callback)

    store().setOnline(true)
    expect(callback).not.toHaveBeenCalled()
  })

  test('follows browser online and offline events once started', () => {
    store().start()

    window.dispatchEvent(new Event('offline'))
    expect(store().online).toBe(false)

    window.dispatchEvent(new Event('online'))
    expect(store().online).toBe(true)

    store().stop()
    window.dispatchEvent(new Event('offline'))
    expect(store().online).toBe(true)
  })

  test('loads no plugin on the web', () => {
    store().start()

    expect(bridge.listeners).toHaveLength(0)
  })

  describe('on native', () => {
    beforeEach(() => {
      bridge.native = true
    })

    test('takes its baseline from the platform rather than the WebView', async () => {
      bridge.status = { connected: false, connectionType: 'none' }

      await startNative()

      expect(store().online).toBe(false)
      expect(store().connectionType).toBe('none')
    })

    test('follows the plugin status changes, flushing once on reconnect', async () => {
      const callback = vi.fn()
      store().onReconnect(callback)
      const emit = await startNative()

      emit({ connected: false, connectionType: 'none' })
      expect(store().online).toBe(false)

      emit({ connected: true, connectionType: 'cellular' })
      expect(store().online).toBe(true)
      expect(store().connectionType).toBe('cellular')
      expect(callback).toHaveBeenCalledTimes(1)
    })

    // `navigator.onLine` reports the interface, not reachability, and inside a
    // WebView it is the weaker of the two signals.
    test('does not attach the browser listeners', async () => {
      await startNative()

      window.dispatchEvent(new Event('offline'))
      expect(store().online).toBe(true)
    })

    // StrictMode mounts the effect that starts the store twice, so a listener
    // and a reading can both land after the run that asked for them stopped.
    test('drops the plugin listener when stopped', async () => {
      const emit = await startNative()

      store().stop()
      await vi.waitFor(() => expect(bridge.remove).toHaveBeenCalledTimes(1))

      emit({ connected: false, connectionType: 'none' })
      expect(store().online).toBe(true)
    })

    test('leaves the signal alone when the platform will not answer', async () => {
      bridge.failing = true
      store().setOnline(false)

      store().start()
      await vi.waitFor(() => expect(bridge.attempts).toBe(1))

      expect(store().online).toBe(false)
    })
  })
})
