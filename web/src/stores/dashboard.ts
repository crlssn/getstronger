import type { GetDashboardResponse, Plan, Routine } from '@/proto/api/v1/routine_service_pb'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { migratedStorage } from '@/stores/persistence'

import { getDashboard } from '@/http/requests'
import { useConnectionStore } from '@/stores/connection'
import { dashboardWithPending, queueHoldsRoutines } from '@/stores/pendingRoutines'

interface DashboardState {
  preferredRoutineId: string
  /** The preference the last dashboard was asked for with, which is what it is cached under. */
  answeredRoutineId: string | undefined
  dashboard: GetDashboardResponse | undefined
  loading: boolean
  /** The last load failed, so an absent dashboard is not an empty account. */
  failed: boolean
  load: () => Promise<void>
  /** Remembers the routine to put up next, without asking for the dashboard. */
  preferRoutine: (routineId: string) => void
  selectRoutine: (routineId: string) => Promise<void>
}

export const selectNextRoutine = (state: DashboardState): Routine | undefined =>
  state.dashboard?.nextRoutine

export const selectActivePlan = (state: DashboardState): Plan | undefined =>
  state.dashboard?.activePlan

let latestLoad = 0

export const useDashboardStore = create<DashboardState>()(
  persist(
    (set, get) => ({
      preferredRoutineId: '',
      answeredRoutineId: undefined,
      dashboard: undefined,
      loading: false,
      failed: false,

      load: async () => {
        const load = ++latestLoad
        set({ loading: true })
        try {
          const { preferredRoutineId, answeredRoutineId } = get()
          let asked = preferredRoutineId
          let answer = await getDashboard(asked)
          // Offline, a routine picked since the last visit has no cached
          // dashboard of its own; the last one answered still has them all.
          if (
            !answer &&
            !useConnectionStore.getState().online &&
            answeredRoutineId !== undefined &&
            answeredRoutineId !== asked
          ) {
            asked = answeredRoutineId
            answer = await getDashboard(asked)
          }
          if (load !== latestLoad) return
          if (!answer) {
            set({ failed: true })
            return
          }

          const untouched = asked === preferredRoutineId && !queueHoldsRoutines()
          const response = untouched ? answer : dashboardWithPending(answer, preferredRoutineId)
          set({ answeredRoutineId: asked, dashboard: response, failed: false })
          if (
            !response.activePlan &&
            response.nextRoutine?.id &&
            response.nextRoutine.id !== get().preferredRoutineId
          ) {
            set({ preferredRoutineId: response.nextRoutine.id })
          }
        } finally {
          if (load === latestLoad) set({ loading: false })
        }
      },

      // Starting a routine is a choice made on the way off the screen: the
      // reload it would have asked for is aborted by the navigation, and the
      // screen loads the dashboard again the next time it is opened anyway.
      preferRoutine: (routineId) => set({ preferredRoutineId: routineId }),

      selectRoutine: async (routineId) => {
        get().preferRoutine(routineId)
        await get().load()
      },
    }),
    {
      name: 'dashboard',
      storage: migratedStorage(),
      // The response itself is server state; only the choice of routine, and
      // the one the cached dashboard was asked with, outlive a reload.
      partialize: ({ preferredRoutineId, answeredRoutineId }) => ({
        preferredRoutineId,
        answeredRoutineId,
      }),
    },
  ),
)
