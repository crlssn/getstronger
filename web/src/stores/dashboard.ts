import type { GetDashboardResponse, Plan, Routine } from '@/proto/api/v1/routine_service_pb'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { migratedStorage } from '@/stores/persistence'

import { getDashboard } from '@/http/requests'

interface DashboardState {
  preferredRoutineId: string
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

/** A plan decides what comes next; the athlete's own pick is for when none runs. */
export const selectUpNextRoutineId = (state: DashboardState): string | undefined =>
  selectActivePlan(state) ? selectNextRoutine(state)?.id : state.preferredRoutineId

let latestLoad = 0

export const useDashboardStore = create<DashboardState>()(
  persist(
    (set, get) => ({
      preferredRoutineId: '',
      dashboard: undefined,
      loading: false,
      failed: false,

      load: async () => {
        const load = ++latestLoad
        set({ loading: true })
        try {
          const response = await getDashboard(get().preferredRoutineId)
          if (load !== latestLoad) return
          if (!response) {
            set({ failed: true })
            return
          }

          set({ dashboard: response, failed: false })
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
      // The response itself is server state; only the choice of routine is
      // worth carrying across a reload.
      partialize: ({ preferredRoutineId }) => ({ preferredRoutineId }),
    },
  ),
)
