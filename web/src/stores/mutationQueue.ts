import {
  create as createMessage,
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

import { exerciseClient, routineClient, workoutClient } from '@/http/clients'
import { isConnectivityError } from '@/http/offlineCache'
import { ExerciseService, type CreateExerciseRequest } from '@/proto/api/v1/exercise_service_pb'
import {
  type CreateRoutineRequest,
  type DeleteRoutineRequest,
  RoutineService,
  type UpdateExerciseOrderRequest,
  type UpdateRoutineRequest,
  UpdateRoutineRequestSchema,
} from '@/proto/api/v1/routine_service_pb'
import { WorkoutService, type CreateWorkoutRequest } from '@/proto/api/v1/workout_service_pb'
import { useConnectionStore } from '@/stores/connection'
import { queueKey } from '@/stores/queueKey'

// Mutations that may be queued while offline and replayed on reconnect.
// Making another method offline-capable is one entry here: how its request is
// stored as a JSON string, and how a stored request goes out through the
// regular client. The schemas stay concrete so the compiler never has to
// reason about serializing arbitrary messages.
type Replayer = {
  serialize: (message: Message) => string
  replay: (request: string, entry: PendingMutation) => Promise<unknown>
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
  [`${RoutineService.typeName}.CreateRoutine`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(RoutineService.method.createRoutine.input, message as CreateRoutineRequest),
      ),
    replay: async (request, { amended }) => {
      const routine = fromJson(
        RoutineService.method.createRoutine.input,
        JSON.parse(request) as JsonValue,
      )
      await routineClient.createRoutine(routine, replayDeadline)
      if (!amended) return

      // The attempt that was queued may have been stored with its reply lost.
      // A repeated create changes nothing then, so the edit is sent as one.
      await routineClient.updateRoutine(updateOf(routine), replayDeadline)
    },
  },
  [`${RoutineService.typeName}.UpdateRoutine`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(RoutineService.method.updateRoutine.input, message as UpdateRoutineRequest),
      ),
    replay: (request) =>
      routineClient.updateRoutine(
        fromJson(RoutineService.method.updateRoutine.input, JSON.parse(request) as JsonValue),
        replayDeadline,
      ),
  },
  [`${RoutineService.typeName}.UpdateExerciseOrder`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(
          RoutineService.method.updateExerciseOrder.input,
          message as UpdateExerciseOrderRequest,
        ),
      ),
    replay: (request) =>
      routineClient.updateExerciseOrder(
        fromJson(RoutineService.method.updateExerciseOrder.input, JSON.parse(request) as JsonValue),
        replayDeadline,
      ),
  },
  [`${RoutineService.typeName}.DeleteRoutine`]: {
    serialize: (message) =>
      JSON.stringify(
        toJson(RoutineService.method.deleteRoutine.input, message as DeleteRoutineRequest),
      ),
    replay: (request) =>
      routineClient.deleteRoutine(
        fromJson(RoutineService.method.deleteRoutine.input, JSON.parse(request) as JsonValue),
        replayDeadline,
      ),
  },
}

const updateOf = ({ id, name, exerciseIds, groups }: CreateRoutineRequest) =>
  createMessage(UpdateRoutineRequestSchema, {
    routine: {
      id,
      name,
      groups,
      exercises: exerciseIds.map((exerciseId) => ({ id: exerciseId })),
    },
  })

// The request stays a JSON string rather than a JsonValue, so a recursive JSON
// type never has to be carried through the store's own types.
export type PendingMutation = {
  method: string
  request: string
  queuedAt: string
  /** The routine this entry leaves behind, as the device shows it until it syncs. */
  routine?: string
  /** The request was rewritten after it was first tried. */
  amended?: boolean
}

interface MutationQueueState {
  pending: PendingMutation[]
  enqueue: (method: DescMethodUnary, message: Message, routine?: string) => void
  amend: (entry: PendingMutation, message: Message, routine: string) => boolean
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
      enqueue: (method, message, routine) => {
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
              ...(routine === undefined ? {} : { routine }),
            },
          ],
        })
      },

      /**
       * Rewrites a queued request in place, and answers whether it could: one
       * being replayed right now is already on its way out as it was.
       */
      amend: (entry, message, routine) => {
        const { pending } = get()
        const replayer = replayers[entry.method]
        const sending = flushing !== undefined && pending[0] === entry
        if (!replayer || sending || !pending.includes(entry)) return false

        const amended = { ...entry, request: replayer.serialize(message), routine, amended: true }
        set({ pending: pending.map((queued) => (queued === entry ? amended : queued)) })
        return true
      },

      flush: () => {
        flushing ??= (async () => {
          while (get().pending.length) {
            const entry = get().pending[0]
            if (!entry) break

            const replayer = replayers[entry.method]
            try {
              // A queue persisted by an older build can name a method this one
              // no longer registers; dropping it silently loses the workout.
              if (replayer) await replayer.replay(entry.request, entry)
              else console.error('dropping queued mutation with no replayer', entry.method)
            } catch (error) {
              // Still unreachable, or the backend faulted: keep everything for
              // the next attempt. Any other failure means the backend saw and
              // rejected this request, and retrying it forever would block the
              // rest of the queue.
              if (isRetryable(error)) return
              console.error('dropping queued mutation rejected by the backend', error)
            }
            // Clearing the queue during replay starts a new account's queue.
            if (get().pending[0] !== entry) return
            set({ pending: get().pending.slice(1) })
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
