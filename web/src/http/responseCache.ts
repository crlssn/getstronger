import { Capacitor } from '@capacitor/core'

import { disposableCachePrefix, dropDisposableCache } from '@/stores/persistence'

/**
 * How many characters of responses the device keeps.
 *
 * A browser gives `localStorage` about five million, and the stores need some
 * of them for a workout in progress. The native store has no limit of its own.
 */
export const cacheBudget = 3_000_000

interface Backing {
  get: (key: string) => string | null | Promise<string | null>
  set: (key: string, value: string) => void | Promise<void>
  remove: (key: string) => void | Promise<void>
  /** Removes every response, including any an earlier build left elsewhere. */
  clear: () => void | Promise<void>
}

const webView: Backing = {
  get: (key) => window.localStorage.getItem(key),
  set: (key, value) => window.localStorage.setItem(key, value),
  remove: (key) => window.localStorage.removeItem(key),
  clear: () => dropDisposableCache(window.localStorage),
}

// Website data is iOS's to clear, so inside the app responses live where the
// stores do. The module rather than the plugin, as in `stores/persistence.ts`.
const plugin = () => import('@capacitor/preferences')

const os: Backing = {
  get: async (key) => (await (await plugin()).Preferences.get({ key })).value,
  set: async (key, value) => (await plugin()).Preferences.set({ key, value }),
  remove: async (key) => (await plugin()).Preferences.remove({ key }),
  clear: async () => {
    void webView.clear()
    const { Preferences } = await plugin()
    const { keys } = await Preferences.keys()
    await Promise.all(
      keys
        .filter((key) => key.startsWith(disposableCachePrefix))
        .map((key) => Preferences.remove({ key })),
    )
  },
}

const backing = () => (Capacitor.isNativePlatform() ? os : webView)

/** What is stored, oldest write first, and what must outlive the browsing. */
interface Ledger {
  sizes: [key: string, size: number][]
  kept: string[]
}

// Under the shared prefix, so whatever drops the responses drops this as well.
const ledgerKey = `${disposableCachePrefix}ledger`

// Read from storage every time: `persistence.ts` and the browser can both empty
// it without telling this module.
const readLedger = async (): Promise<Ledger> => {
  try {
    const stored = JSON.parse((await backing().get(ledgerKey)) ?? '') as Ledger
    if (Array.isArray(stored.sizes) && Array.isArray(stored.kept)) return stored
  } catch {
    // Missing or damaged: either way nothing stored is accounted for.
  }
  await backing().clear()
  return { sizes: [], kept: [] }
}

const writeLedger = (ledger: Ledger) => backing().set(ledgerKey, JSON.stringify(ledger))

// The bridge answers in any order and every write rewrites the ledger, so
// everything here takes its turn.
let turn: Promise<unknown> = Promise.resolve()
const inTurn = <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
  // A cache that cannot be reached costs the offline fallback and nothing else.
  const next = turn.then(work).catch(() => otherwise)
  turn = next
  return next
}

export const readResponse = (key: string): Promise<string | undefined> =>
  inTurn<string | undefined>(async () => (await backing().get(key)) ?? undefined, undefined)

export const hasResponse = async (key: string): Promise<boolean> =>
  (await readResponse(key)) !== undefined

/**
 * Stores a response, dropping the oldest ones not kept until it fits.
 *
 * One that would not fit even then is not stored, and neither is one that
 * `wanted` turns down by the time its turn comes.
 */
export const writeResponse = (
  key: string,
  value: string,
  wanted: () => boolean = () => true,
): Promise<void> =>
  inTurn(async () => {
    if (!wanted()) return

    const { sizes, kept } = await readLedger()
    const others = sizes.filter(([stored]) => stored !== key)
    const total = (entries: Ledger['sizes']) => entries.reduce((sum, [, size]) => sum + size, 0)
    const protectedSize = total(others.filter(([stored]) => kept.includes(stored)))

    if (protectedSize + value.length > cacheBudget) {
      await backing().remove(key)
      return writeLedger({ sizes: others, kept })
    }

    let used = total(others) + value.length
    const staying: Ledger['sizes'] = []
    for (const [stored, size] of others) {
      if (used > cacheBudget && !kept.includes(stored)) {
        await backing().remove(stored)
        used -= size
      } else staying.push([stored, size])
    }

    // The ledger first: an entry it lists but storage lacks is harmless, and
    // one it does not list would never be evicted.
    await writeLedger({ sizes: [...staying, [key, value.length]], kept })
    await backing().set(key, value)
  }, undefined)

/** Names the responses that browsing may not push out, replacing the last set. */
export const keepResponses = (
  keys: readonly string[],
  wanted: () => boolean = () => true,
): Promise<void> =>
  inTurn(async () => {
    if (!wanted()) return
    await writeLedger({ sizes: (await readLedger()).sizes, kept: [...keys] })
  }, undefined)

/** Removes every response; the WebView's are gone by the time this returns. */
export const clearResponses = (): Promise<void> => {
  void webView.clear()
  // Again in turn, for a write that was already under way.
  return inTurn(async () => backing().clear(), undefined)
}
