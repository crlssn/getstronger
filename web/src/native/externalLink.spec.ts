// @vitest-environment jsdom

import { beforeEach, describe, expect, test, vi } from 'vitest'

const bridge = vi.hoisted(() => ({
  native: false,
  open: vi.fn(() => Promise.resolve()),
  openUrl: vi.fn(() => Promise.resolve({ completed: true })),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
}))

vi.mock('@capacitor/browser', () => ({ Browser: { open: bridge.open } }))

vi.mock('@capacitor/app-launcher', () => ({ AppLauncher: { openUrl: bridge.openUrl } }))

import { openExternalNatively } from './externalLink'

beforeEach(() => {
  bridge.native = false
  bridge.open.mockClear()
  bridge.openUrl.mockClear()
})

describe('openExternalNatively', () => {
  test('leaves the link to the browser on web', () => {
    expect(openExternalNatively('https://example.com')).toBe(false)
    expect(openExternalNatively('mailto:someone@example.com')).toBe(false)
    expect(bridge.open).not.toHaveBeenCalled()
    expect(bridge.openUrl).not.toHaveBeenCalled()
  })

  test.each(['https://example.com/page', 'http://example.com'])(
    'opens %s in the in-app browser on native',
    async (href) => {
      bridge.native = true

      expect(openExternalNatively(href)).toBe(true)

      await vi.waitFor(() => expect(bridge.open).toHaveBeenCalledWith({ url: href }))
      expect(bridge.openUrl).not.toHaveBeenCalled()
    },
  )

  test.each(['mailto:privacy@example.com', 'tel:+46700000000'])(
    'hands %s to the app that owns the scheme on native',
    async (href) => {
      bridge.native = true

      expect(openExternalNatively(href)).toBe(true)

      await vi.waitFor(() => expect(bridge.openUrl).toHaveBeenCalledWith({ url: href }))
      expect(bridge.open).not.toHaveBeenCalled()
    },
  )

  test('keeps the app where it is when the plugin fails', async () => {
    bridge.native = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    bridge.open.mockImplementationOnce(() => Promise.reject(new Error('no browser')))

    expect(openExternalNatively('https://example.com')).toBe(true)

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith('external link unavailable', expect.any(Error)),
    )
    warn.mockRestore()
  })
})
