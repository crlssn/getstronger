import { Capacitor } from '@capacitor/core'

/**
 * Opens a link that leaves the app through the native shell, so the WebView
 * never navigates away from its own origin.
 *
 * Returns false in a browser, where the anchor's own navigation is the right
 * answer. On native, http(s) opens in an in-app browser the athlete can
 * dismiss, and any other scheme goes to the app that owns it.
 */
export const openExternalNatively = (href: string): boolean => {
  if (!Capacitor.isNativePlatform()) return false

  // The in-app browser is for web pages only: handed a mailto: it does nothing.
  const opening = /^https?:/i.test(href)
    ? import('@capacitor/browser').then(({ Browser }) => Browser.open({ url: href }))
    : import('@capacitor/app-launcher').then(({ AppLauncher }) =>
        AppLauncher.openUrl({ url: href }),
      )

  opening.catch((error: unknown) => console.warn('external link unavailable', error))
  return true
}
