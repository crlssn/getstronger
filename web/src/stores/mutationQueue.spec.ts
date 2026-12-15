// @vitest-environment jsdom

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'

vi.mock('@/http/clients', () => ({
  exerciseClient: { createExercise: vi.fn() },
  workoutClient: { createWorkout: vi.fn() },
}))

import { exerciseClient, workoutClient } from '@/http/clients'
import { CreateExerciseRequestSchema, ExerciseService } from '@/proto/api/v1/exercise_service_pb'
import { CreateWorkoutRequestSchema, WorkoutService } from '@/proto/api/v1/workout_service_pb'
import { useActivityStore } from '@/stores/activity'
import { useConnectionStore } from '@/stores/connection'
import { useProgressStore } from '@/stores/progress'
import { useStreakStore } from '@/stores/streak'
import { startMutationQueue, useMutationQueueStore } from './mutationQueue'

const createWorkout = vi.mocked(workoutClient.createWorkout)
const createExercise = vi.mocked(exerciseClient.createExercise)

const networkError = () => ConnectError.from(new TypeError('Failed to fetch'))

const request = (routineId: string) => create(CreateWorkoutRequestSchema, { routineId })

const store = () => useMutationQueueStore.getState()

describe('useMutationQueueStore', () => {
  beforeEach(() => {
    localStorage.clear()
    useMutationQueueStore.setState({ pending: [] })
    useConnectionStore.setState({ online: true, reconnectCallbacks: [] })
    createWorkout.mockReset()
    createExercise.mockReset()
  })

  // An exercise created offline is queued under the id the device already
  // shows it under, so the replay stores it there rather than minting another.
  test('replays a queued exercise under the id it was created with', async () => {
    store().enqueue(
      ExerciseService.method.createExercise,
      create(CreateExerciseRequestSchema, { id: 'exercise-1', name: 'Sled push' }),
    )
    createExercise.mockResolvedValue({ id: 'exercise-1' } as never)

    await store().flush()

    expect(store().pending).toHaveLength(0)
    expect(createExercise.mock.calls[0]?.[0]).toMatchObject({ id: 'exercise-1', name: 'Sled push' })
  })

  // A save waits for the queue, so a replay that hangs would hang the save.
  test('gives every replay a deadline', async () => {
    store().enqueue(
      ExerciseService.method.createExercise,
      create(CreateExerciseRequestSchema, { id: 'exercise-1', name: 'Sled push' }),
    )
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    createExercise.mockResolvedValue({ id: 'exercise-1' } as never)
    createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)

    await store().flush()

    expect(createExercise.mock.calls[0]?.[1]).toMatchObject({ timeoutMs: 15_000 })
    expect(createWorkout.mock.calls[0]?.[1]).toMatchObject({ timeoutMs: 15_000 })
  })

  test('replays queued mutations in order and empties the queue', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    store().enqueue(WorkoutService.method.createWorkout, request('routine-2'))
    createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)

    await store().flush()

    expect(store().pending).toHaveLength(0)
    expect(createWorkout).toHaveBeenCalledTimes(2)
    expect(createWorkout.mock.calls[0]?.[0].routineId).toBe('routine-1')
    expect(createWorkout.mock.calls[1]?.[0].routineId).toBe('routine-2')
  })

  test('keeps the queue when the network is still unreachable', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    createWorkout.mockRejectedValue(networkError())

    await store().flush()

    expect(store().pending).toHaveLength(1)
    expect(createWorkout).toHaveBeenCalledTimes(1)
  })

  test('drops a mutation the backend rejects and continues with the rest', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-bad'))
    store().enqueue(WorkoutService.method.createWorkout, request('routine-good'))
    createWorkout
      .mockRejectedValueOnce(new ConnectError('invalid', Code.InvalidArgument))
      .mockResolvedValueOnce({ workoutId: 'w2' } as never)

    await store().flush()

    expect(store().pending).toHaveLength(0)
    expect(createWorkout).toHaveBeenCalledTimes(2)
  })

  // Two call sites can start a flush while one is in flight: the mount effect
  // in AppOfflineBanner, which <StrictMode> runs twice, and onReconnect.
  test('does not replay an entry a flush already in flight is sending', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    // The executor runs synchronously, so this is assigned before it is called.
    let land = (): void => {}
    createWorkout.mockReturnValue(
      new Promise((resolve) => {
        land = () => {
          resolve({ workoutId: 'w1' })
        }
      }) as never,
    )

    const first = store().flush()
    const second = store().flush()
    await Promise.resolve()

    // The entry is still in flight and still queued, so an unguarded second
    // flush would read it and send it again.
    expect(createWorkout).toHaveBeenCalledTimes(1)

    land()
    await Promise.all([first, second])

    expect(createWorkout).toHaveBeenCalledTimes(1)
    expect(store().pending).toHaveLength(0)
  })

  // A save that must follow the queue awaits flush(); returning before the
  // entry in flight lands would let the save overtake it.
  test('a second flush resolves only once the one in flight has landed', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    let land = (): void => {}
    createWorkout.mockReturnValue(
      new Promise((resolve) => {
        land = () => resolve({ workoutId: 'w1' })
      }) as never,
    )
    void store().flush()
    let settled = false
    const second = store()
      .flush()
      .then(() => {
        settled = true
      })

    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    land()
    await second
    expect(store().pending).toHaveLength(0)
  })

  // A fault is not a refusal: the backend may take the request on the next
  // attempt, and a dropped exercise takes every workout that names it along.
  test.each([
    ['Internal', Code.Internal],
    ['Unknown', Code.Unknown],
    ['DeadlineExceeded', Code.DeadlineExceeded],
  ])('keeps the queue when the backend fails with %s', async (_name, code) => {
    store().enqueue(
      ExerciseService.method.createExercise,
      create(CreateExerciseRequestSchema, { id: 'exercise-1', name: 'Sled push' }),
    )
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    createExercise.mockRejectedValue(new ConnectError('fault', code))

    await store().flush()

    expect(store().pending).toHaveLength(2)
    expect(createWorkout).not.toHaveBeenCalled()
  })

  // A queue persisted by an older build can name a method this one no longer
  // registers. Dropping it silently loses the workout it was holding.
  test('drops a queued method it has no replayer for, and says so', async () => {
    useMutationQueueStore.setState({
      pending: [
        {
          method: 'api.v1.WorkoutService.Retired',
          request: '{}',
          queuedAt: new Date().toISOString(),
        },
        ...store().pending,
      ],
    })
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
    createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    await store().flush()

    expect(store().pending).toHaveLength(0)
    expect(createWorkout).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith(
      'dropping queued mutation with no replayer',
      'api.v1.WorkoutService.Retired',
    )
    logged.mockRestore()
  })

  test('refuses to queue a method without a registered replay', () => {
    expect(() =>
      store().enqueue(
        ExerciseService.method.deleteExercise as never,
        request('routine-1') as never,
      ),
    ).toThrow(/not queueable/)
  })

  test('drops everything queued when asked', () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))

    store().clear()

    expect(store().pending).toHaveLength(0)
  })

  test('does not discard a new queue when a cleared replay finishes', async () => {
    store().enqueue(WorkoutService.method.createWorkout, request('old-account'))
    let land = (): void => {}
    createWorkout.mockReturnValueOnce(
      new Promise((resolve) => {
        land = () => resolve({ workoutId: 'old-workout' })
      }) as never,
    )
    const flushing = store().flush()

    store().clear()
    store().enqueue(WorkoutService.method.createWorkout, request('new-account'))
    land()
    await flushing

    expect(store().pending).toHaveLength(1)
    expect(createWorkout).toHaveBeenCalledTimes(1)
    createWorkout.mockResolvedValue({ workoutId: 'new-workout' } as never)
    await store().flush()
    expect(createWorkout.mock.calls[1]?.[0].routineId).toBe('new-account')
    expect(store().pending).toHaveLength(0)
  })

  // The queue is the offline safety net, so it has to survive the reload that
  // an offline user is most likely to trigger.
  test('persists the queue across a reload', () => {
    store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))

    expect(JSON.parse(localStorage.getItem('mutationQueue') ?? '{}')).toMatchObject({
      state: { pending: [{ method: 'api.v1.WorkoutService.CreateWorkout' }] },
    })
  })

  describe('the caches built from workout history', () => {
    beforeEach(() => {
      useStreakStore.setState({ loaded: true, computedForWeek: '2026-W51' })
      useProgressStore.setState({ loaded: true })
      useActivityStore.setState({ loaded: true })
    })

    const cachesLoaded = () => [
      useStreakStore.getState().loaded,
      useProgressStore.getState().loaded,
      useActivityStore.getState().loaded,
    ]

    // The online save resets them; a workout saved by replay is the same save.
    test('are reset once a queued workout has been saved', async () => {
      store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
      createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)

      await store().flush()

      expect(cachesLoaded()).toEqual([false, false, false])
    })

    test('are reset once per flush, not once per workout', async () => {
      store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
      store().enqueue(WorkoutService.method.createWorkout, request('routine-2'))
      createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)
      const reset = vi.spyOn(useStreakStore.getState(), 'reset')

      await store().flush()

      expect(reset).toHaveBeenCalledTimes(1)
      reset.mockRestore()
    })

    // A later entry still waiting on the network does not undo the one saved.
    test('are reset when a workout saved before the network dropped again', async () => {
      store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
      store().enqueue(WorkoutService.method.createWorkout, request('routine-2'))
      createWorkout
        .mockResolvedValueOnce({ workoutId: 'w1' } as never)
        .mockRejectedValueOnce(networkError())

      await store().flush()

      expect(store().pending).toHaveLength(1)
      expect(cachesLoaded()).toEqual([false, false, false])
    })

    test('are kept when no workout was saved', async () => {
      store().enqueue(
        ExerciseService.method.createExercise,
        create(CreateExerciseRequestSchema, { id: 'exercise-1', name: 'Sled push' }),
      )
      store().enqueue(WorkoutService.method.createWorkout, request('routine-bad'))
      createExercise.mockResolvedValue({ id: 'exercise-1' } as never)
      createWorkout.mockRejectedValue(new ConnectError('invalid', Code.InvalidArgument))
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

      await store().flush()

      expect(store().pending).toHaveLength(0)
      expect(cachesLoaded()).toEqual([true, true, true])
      logged.mockRestore()
    })
  })

  describe('startMutationQueue', () => {
    test('flushes when connectivity returns', async () => {
      startMutationQueue()
      useConnectionStore.getState().setOnline(false)
      store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
      createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)

      useConnectionStore.getState().setOnline(true)

      await vi.waitFor(() => expect(store().pending).toHaveLength(0))
    })

    // Importing the store used to register this, which meant it fired in
    // whatever order the bundler resolved modules and could not be undone.
    test('does not register until it is called', async () => {
      useConnectionStore.getState().setOnline(false)
      store().enqueue(WorkoutService.method.createWorkout, request('routine-1'))
      createWorkout.mockResolvedValue({ workoutId: 'w1' } as never)

      useConnectionStore.getState().setOnline(true)
      await Promise.resolve()

      expect(store().pending).toHaveLength(1)
      expect(createWorkout).not.toHaveBeenCalled()
    })
  })
})
