import { Capacitor } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import type { ConnectionStatus, ConnectionType } from '@capacitor/network'
import { create } from 'zustand'

interface ConnectionState {
  online: boolean
  connectionType: ConnectionType
  reconnectCallbacks: Array<() => void>
  setOnline: (value: boolean) => void
  setStatus: (status: ConnectionStatus) => void
  onReconnect: (callback: () => void) => void
  start: () => void
  stop: () => void
}

/**
 * Tracks whether the app can reach the backend. Three inputs feed it: inside
 * the native app the platform's own reachability, in a browser the
 * online/offline events, and everywhere the request outcomes the transport
 * layer observes — since `navigator.onLine` only knows about the network
 * interface, which in a WebView leaves a captive portal or a dead cell
 * connection reading as online.
 */
export const useConnectionStore = create<ConnectionState>()((set, get) => {
  const onBrowserOnline = () => get().setOnline(true)
  const onBrowserOffline = () => get().setOnline(false)

  // The plugin subscribes over the bridge, so a `stop()` can land before the
  // listener it is meant to remove exists. The generation counter is what tells
  // a listener from a finished run to stop speaking for the store.
  let generation = 0
  let watching: Promise<PluginListenerHandle> | null = null

  // The module rather than the plugin: a browser bundle must never execute it.
  const watch = (mine: number): Promise<PluginListenerHandle> =>
    import('@capacitor/network').then(async ({ Network }) => {
      const handle = await Network.addListener('networkStatusChange', (status) => {
        if (mine === generation) get().setStatus(status)
      })
      // The status can have changed while the listener was being attached.
      if (mine === generation) get().setStatus(await Network.getStatus())
      return handle
    })

  return {
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    connectionType: 'unknown',
    reconnectCallbacks: [],

    setOnline: (value) => {
      const reconnected = !get().online && value
      set({ online: value })
      if (reconnected) get().reconnectCallbacks.forEach((callback) => callback())
    },

    /** Takes a reading from the platform, which also names the connection. */
    setStatus: (status) => {
      set({ connectionType: status.connectionType })
      get().setOnline(status.connected)
    },

    /** Registers a callback to run every time connectivity returns. */
    onReconnect: (callback) => {
      set({ reconnectCallbacks: [...get().reconnectCallbacks, callback] })
    },

    start: () => {
      if (Capacitor.isNativePlatform()) {
        watching = watch(++generation)
        // A platform that will not answer leaves the request outcomes as the
        // signal, which is all the browser ever gave us.
        void watching.catch(() => undefined)
        return
      }

      window.addEventListener('online', onBrowserOnline)
      window.addEventListener('offline', onBrowserOffline)
    },

    stop: () => {
      generation++
      const attached = watching
      watching = null
      if (attached) {
        void attached.then((handle) => handle.remove()).catch(() => undefined)
        return
      }

      window.removeEventListener('online', onBrowserOnline)
      window.removeEventListener('offline', onBrowserOffline)
    },
  }
})
