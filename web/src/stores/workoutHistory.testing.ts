import { useActivityStore } from './activity'
import { useProgressStore } from './progress'
import { useStreakStore } from './streak'

/** Marks every store built from the workout history as loaded, as a session that has shown them would. */
export const cacheWorkoutHistory = () => {
  useStreakStore.setState({ loaded: true, failed: false })
  useActivityStore.setState({ loaded: true, failed: false })
  useProgressStore.setState({ loaded: true, failed: false })
}

/** Whether any store built from the workout history would skip its next load. */
export const workoutHistoryCached = () =>
  useStreakStore.getState().loaded ||
  useActivityStore.getState().loaded ||
  useProgressStore.getState().loaded
