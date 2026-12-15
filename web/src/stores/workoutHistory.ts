import { useActivityStore } from './activity'
import { useDashboardStore } from './dashboard'
import { useProgressStore } from './progress'
import { useStreakStore } from './streak'

const dashboardUnchanged = () => {
  /* A dashboard that did not reload is not worth reporting on a saved workout. */
}

/**
 * Refreshes everything computed from the athlete's workouts. Call it after any
 * workout is created, edited or deleted, or the streak, progress chart and
 * last-performed lists keep showing the old history until the app reloads.
 */
export const workoutHistoryChanged = () => {
  useStreakStore.getState().reset()
  useActivityStore.getState().reset()
  useProgressStore.getState().reset()
  useDashboardStore.getState().load().catch(dashboardUnchanged)
}
