import { refreshAccessTokenOrLogout } from '@/jwt/jwt'
import { identifyUser } from '@/posthog'
import { selectAuthorised, useAuthStore } from '@/stores/auth'
import { useNotificationStore } from '@/stores/notifications'

/**
 * Picks up the session the device already holds, without waiting on the network.
 *
 * The refresh is a head start, not a gate: a request that needs a newer token
 * renews it itself, and a refused refresh logs out and redirects on its own.
 */
export const resumeSession = (): void => {
  if (!selectAuthorised(useAuthStore.getState())) return

  refreshAccessTokenOrLogout().catch((error: unknown) => {
    console.warn('Failed to refresh the session at launch', error)
  })
  identifyUser(useAuthStore.getState().userId)
  useNotificationStore.getState().pollUnreadNotifications()
}
