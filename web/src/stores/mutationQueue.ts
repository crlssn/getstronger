import {
  fromJson,
  toJson,
  type DescMethodUnary,
  type JsonValue,
  type Message,
} from '@bufbuild/protobuf'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { Code, ConnectError } from '@connectrpc/connect'

import { migratedStorage } from '@/stores/persistence'

import { exerciseClient, workoutClient } from '@/http/clients'
import { isConnectivityError } from '@/http/offlineCache'
import { ExerciseService, type CreateExerciseRequest } from '@/proto/api/v1/exercise_service_pb'
import { WorkoutService, type CreateWorkoutRequest } from '@/proto/api/v1/workout_service_pb'
import { useActivityStore } from '@/stores/activity'
import { useConnectionStore } from '@/stores/connection'
import { useProgressStore } from '@/stores/progress'
import { useStreakStore } from '@/stores/streak'

// Mutations that may be queued while offline and replayed on reconnect.
// Making another method offline-capable is one entry here: how its request is
// stored as a JSON string, and how a stored request goes out through the
// regular client. The schemas stay concrete so the compiler never has to
// reason about serializing arbitrary messages.
type Replayer = {
  serialize: (message: Message) => string
  replay: (request: string) => Promise<unknown>
  // Saving it changes the history the streak, progress and activity caches read.
  savesWorkout?: boolean
}

// A save waits for the queue to drain first, so a replay is given the same
// deadline the save has rather than the power to hang it.
const replayDeadline = { timeoutMs: 15_000 }

const replayers: Record<string, Replayer> = {
  [`${WorkoutService.typeName}.CreateWorkout`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(WorkoutService.method.createWorkout.input, message as CreateWorkoutRequest),
      ),
    replay: (request) =>
      workoutClient.createWorkout(
        fromJson(WorkoutService.method.createWorkout.input, JSON.parse(request) as JsonValue),
        replayDeadline,
      ),
    savesWorkout: true,
  },
  [`${ExerciseService.typeName}.CreateExercise`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(ExerciseService.method.createExercise.input, message as CreateExerciseRequest),
      ),
    // The request carries the id the device already uses, and the server
    // answers a repeat of it with the exercise it stored the first time.
    replay: (request) =>
      exerciseClient.createExercise(
        fromJson(ExerciseService.method.createExercise.input, JSON.parse(request) as JsonValue),
        replayDeadline,
      ),
  },
}

/** Names a method the way a queued entry records it. */
export const queueKey = (method: DescMethodUnary) => `${method.parent.typeName}.${method.name}`

// The request stays a JSON string rather than a JsonValue, so a recursive JSON
// type never has to be carried through the store's own types.
export type PendingMutation = {
  method: string
  request: string
  queuedAt: string
}

interface MutationQueueState {
  pending: PendingMutation[]
  enqueue: (method: DescMethodUnary, message: Message) => void
  flush: () => Promise<void>
  clear: () => void
}

// A fault may pass where a refusal will not, and dropping a faulted entry loses
// it along with every queued entry that names it, as a workout names an
// exercise created offline.
// ponytail: a fault that never passes holds the queue until the backend is
// fixed; add a retry cap when one is seen.
const isRetryable = (error: unknown): boolean =>
  isConnectivityError(error) ||
  (error instanceof ConnectError &&
    [Code.Internal, Code.Unknown, Code.DeadlineExceeded].includes(error.code))

// A mutex rather than state: a flush in progress is not something to render.
// It is the flush's promise, so a caller arriving mid-flush waits for it too.
let flushing: Promise<void> | undefined

/**
 * Holds mutations made while offline and replays them, oldest first, once the
 * backend is reachable again. The queue survives reloads via persistence.
 */
export const useMutationQueueStore = create<MutationQueueState>()(
  persist(
    (set, get) => ({
      pending: [],

      // Typed against the descriptor base types: the replayer registry, not the
      // signature, is what guarantees a queued request can be replayed.
      enqueue: (method, message) => {
        const key = queueKey(method)
        const replayer = replayers[key]
        if (!replayer) throw new Error(`method ${key} is not queueable`)

        set({
          pending: [
            ...get().pending,
            {
              method: key,
              request: replayer.serialize(message),
              queuedAt: new Date().toISOString(),
            },
          ],
        })
      },

      flush: () => {
        flushing ??= (async () => {
          let savedWorkout = false
          while (get().pending.length) {
            const entry = get().pending[0]
            if (!entry) break

            const replayer = replayers[entry.method]
            try {
              // A queue persisted by an older build can name a method this one
              // no longer registers; dropping it silently loses the workout.
              if (replayer) {
                await replayer.replay(entry.request)
                savedWorkout ||= replayer.savesWorkout === true
              } else console.error('dropping queued mutation with no replayer', entry.method)
            } catch (error) {
              // Still unreachable, or the backend faulted: keep everything for
              // the next attempt. Any other failure means the backend saw and
              // rejected this request, and retrying it forever would block the
              // rest of the queue.
              if (isRetryable(error)) break
              console.error('dropping queued mutation rejected by the backend', error)
            }
            // Clearing the queue during replay starts a new account's queue.
            if (get().pending[0] !== entry) break
            set({ pending: get().pending.slice(1) })
          }
          // Once per flush, as the online save does once per workout.
          if (savedWorkout) {
            useStreakStore.getState().reset()
            useActivityStore.getState().reset()
            useProgressStore.getState().reset()
          }
        })().finally(() => {
          flushing = undefined
        })
        return flushing
      },

      /** Drops everything still queued, e.g. when the user logs out. */
      clear: () => set({ pending: [] }),
    }),
    {
      name: 'mutationQueue',
      storage: migratedStorage(),
      partialize: ({ pending }) => ({ pending }),
    },
  ),
)

/**
 * Replays the queue whenever connectivity returns.
 *
 * Called by the app at mount rather than run on import: a store that wires
 * itself into another store as a side effect of being imported is wiring that
 * fires in whatever order the bundler happens to resolve modules, and that
 * cannot be undone in a test.
 */
export const startMutationQueue = () => {
  useConnectionStore.getState().onReconnect(() => void useMutationQueueStore.getState().flush())
}
