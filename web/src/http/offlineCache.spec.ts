// @vitest-environment jsdom

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, createContextValues } from '@connectrpc/connect'

import { ExerciseService } from '@/proto/api/v1/exercise_service_pb'
import { WorkoutService } from '@/proto/api/v1/workout_service_pb'
import {
  GetExerciseRequestSchema,
  GetExerciseResponseSchema,
  ListExercisesRequestSchema,
  ListExercisesResponseSchema,
} from '@/proto/api/v1/exercise_service_pb'
import {
  CreateWorkoutRequestSchema,
  CreateWorkoutResponseSchema,
} from '@/proto/api/v1/workout_service_pb'
import { useAuthStore } from '@/stores/auth'
import { useConnectionStore } from '@/stores/connection'
import {
  GetPlanRequestSchema,
  ListPlansRequestSchema,
  ListPlansResponseSchema,
  ListRoutinesRequestSchema,
  RoutineSchema,
  RoutineService,
} from '@/proto/api/v1/routine_service_pb'
import { ExerciseSchema, type Exercise } from '@/proto/api/v1/shared_pb'
import {
  clearOfflineCache,
  isConnectivityError,
  networkOnly,
  offlineCache,
  onLibraryChange,
  saveExerciseLibrary,
  saveRoutineLibrary,
} from './offlineCache'
import { readResponse } from './responseCache'

const networkError = () => ConnectError.from(new TypeError('Failed to fetch'))

const listRequest = (pageToken = new Uint8Array(0)) => ({
  stream: false,
  service: ExerciseService,
  method: ExerciseService.method.listExercises,
  message: create(ListExercisesRequestSchema, { pagination: { pageLimit: 25, pageToken } }),
  header: new Headers(),
  contextValues: createContextValues(),
  url: 'https://api.test/list',
})

const listResponse = (name: string) => ({
  stream: false,
  service: ExerciseService,
  method: ExerciseService.method.listExercises,
  message: create(ListExercisesResponseSchema, { exercises: [{ id: 'e1', name }] }),
  header: new Headers(),
  trailer: new Headers(),
})

const run = (req: unknown, next: (req: unknown) => Promise<unknown>): Promise<unknown> =>
  offlineCache(next as never)(req as never)

// The jsdom build used by vitest ships without localStorage, so the cache's
// storage is stood in for by a Map with the same surface.
const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    clear: () => storage.clear(),
    getItem: (key: string) => storage.get(key) ?? null,
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size
    },
    removeItem: (key: string) => void storage.delete(key),
    setItem: (key: string, value: string) => void storage.set(key, value),
  },
})

describe('offlineCache', () => {
  beforeEach(() => {
    storage.clear()
    useAuthStore.setState({ userId: 'user-1', accessToken: 'token' })
    useConnectionStore.setState({ online: true, reconnectCallbacks: [] })
  })

  test('serves the cached response when the network call fails', async () => {
    const next = vi
      .fn()
      .mockResolvedValueOnce(listResponse('Bench Press'))
      .mockRejectedValueOnce(networkError())

    await run(listRequest(), next)
    const replayed = (await run(listRequest(), next)) as {
      message: { exercises: { name: string }[] }
    }

    expect(replayed.message.exercises[0].name).toBe('Bench Press')
    expect(useConnectionStore.getState().online).toBe(false)
  })

  test('rethrows a network failure when nothing is cached', async () => {
    const next = vi.fn().mockRejectedValue(networkError())

    await expect(run(listRequest(), next)).rejects.toThrow(ConnectError)
  })

  test.each(['{invalid', '{"exercises":"invalid"}'])(
    'preserves the network error when the cached response is damaged: %s',
    async (cached) => {
      await run(listRequest(), vi.fn().mockResolvedValue(listResponse('Bench Press')))
      // The write is not waited for; a read takes its turn behind it.
      await readResponse('')
      for (const key of storage.keys()) storage.set(key, cached)
      const error = networkError()

      await expect(run(listRequest(), vi.fn().mockRejectedValue(error))).rejects.toBe(error)
    },
  )

  test('rethrows application errors without touching the cache', async () => {
    const next = vi
      .fn()
      .mockResolvedValueOnce(listResponse('Bench Press'))
      .mockRejectedValueOnce(new ConnectError('boom', Code.InvalidArgument))

    await run(listRequest(), next)

    await expect(run(listRequest(), next)).rejects.toThrow('boom')
  })

  test('caches only the first page of paginated lists', async () => {
    const secondPage = listRequest(new Uint8Array([1, 2, 3]))
    const next = vi
      .fn()
      .mockResolvedValueOnce(listResponse('Page two'))
      .mockRejectedValueOnce(networkError())

    await run(secondPage, next)

    await expect(run(secondPage, next)).rejects.toThrow(ConnectError)
  })

  test('keeps caches from different requests apart', async () => {
    const requestFor = (id: string) => ({
      ...listRequest(),
      method: ExerciseService.method.getExercise,
      message: create(GetExerciseRequestSchema, { id }),
    })
    const responseFor = (name: string) => ({
      ...listResponse(name),
      method: ExerciseService.method.getExercise,
      message: create(GetExerciseResponseSchema, { exercise: { id: name, name } }),
    })
    const next = vi
      .fn()
      .mockResolvedValueOnce(responseFor('Squat'))
      .mockResolvedValueOnce(responseFor('Deadlift'))
      .mockRejectedValue(networkError())

    await run(requestFor('a'), next)
    await run(requestFor('b'), next)

    const replayed = (await run(requestFor('a'), next)) as {
      message: { exercise: { name: string } }
    }
    expect(replayed.message.exercise.name).toBe('Squat')
  })

  test('keeps caches from different users apart', async () => {
    const next = vi
      .fn()
      .mockResolvedValueOnce(listResponse('Bench Press'))
      .mockRejectedValue(networkError())

    await run(listRequest(), next)

    useAuthStore.setState({ userId: 'user-2' })
    await expect(run(listRequest(), next)).rejects.toThrow(ConnectError)
  })

  test('never serves mutations from the cache', async () => {
    const mutation = {
      ...listRequest(),
      service: WorkoutService,
      method: WorkoutService.method.createWorkout,
      message: create(CreateWorkoutRequestSchema, { routineId: 'r1' }),
    }
    const next = vi
      .fn()
      .mockResolvedValueOnce({
        ...listResponse(''),
        service: WorkoutService,
        method: WorkoutService.method.createWorkout,
        message: create(CreateWorkoutResponseSchema, { workoutId: 'w1' }),
      })
      .mockRejectedValueOnce(networkError())

    await run(mutation, next)

    await expect(run(mutation, next)).rejects.toThrow(ConnectError)
  })

  test('clearOfflineCache removes cached responses and nothing else', async () => {
    const next = vi
      .fn()
      .mockResolvedValueOnce(listResponse('Bench Press'))
      .mockRejectedValue(networkError())
    await run(listRequest(), next)
    window.localStorage.setItem('unrelated', 'kept')

    clearOfflineCache()

    await expect(run(listRequest(), next)).rejects.toThrow(ConnectError)
    expect(window.localStorage.getItem('unrelated')).toBe('kept')
  })

  test('marks the connection online again after a successful read', async () => {
    useConnectionStore.getState().setOnline(false)
    const next = vi.fn().mockResolvedValue(listResponse('Bench Press'))

    await run(listRequest(), next)

    expect(useConnectionStore.getState().online).toBe(true)
  })
})

describe('the library on the device', () => {
  const exercise = (id: string, name: string) => create(ExerciseSchema, { id, name })
  const library = [
    exercise('e1', 'Bench Press'),
    exercise('e2', 'Squat'),
    exercise('e3', 'Front squat'),
  ]
  const offline = () => vi.fn().mockRejectedValue(networkError())

  const listNames = async (
    request: { name?: string; exerciseIds?: string[]; pageToken?: Uint8Array } = {},
  ) => {
    const { name = '', exerciseIds = [], pageToken = new Uint8Array(0) } = request
    const answer = (await run(
      {
        ...listRequest(),
        message: create(ListExercisesRequestSchema, {
          name,
          exerciseIds,
          pagination: { pageLimit: 25, pageToken },
        }),
      },
      offline(),
    )) as { message: { exercises: Exercise[]; pagination?: { nextPageToken: Uint8Array } } }
    expect(answer.message.pagination?.nextPageToken ?? []).toHaveLength(0)
    return answer.message.exercises.map((entry) => entry.name)
  }

  beforeEach(() => {
    storage.clear()
    useAuthStore.setState({ userId: 'user-1', accessToken: 'token' })
    useConnectionStore.setState({ online: true, reconnectCallbacks: [] })
  })

  test('answers any page of the exercise list with all of it', async () => {
    await saveExerciseLibrary('user-1', library)

    expect(await listNames()).toEqual(['Bench Press', 'Squat', 'Front squat'])
    expect(await listNames({ pageToken: new Uint8Array([1]) })).toHaveLength(3)
    expect(useConnectionStore.getState().online).toBe(false)
  })

  test('searches the exercises on the device', async () => {
    await saveExerciseLibrary('user-1', library)

    expect(await listNames({ name: 'SQUAT' })).toEqual(['Squat', 'Front squat'])
    expect(await listNames({ name: 'deadlift' })).toEqual([])
    expect(await listNames({ exerciseIds: ['e1'] })).toEqual(['Bench Press'])
  })

  test('searches the routines on the device', async () => {
    await saveRoutineLibrary('user-1', [
      create(RoutineSchema, { id: 'r1', name: 'Push day' }),
      create(RoutineSchema, { id: 'r2', name: 'Pull day' }),
    ])

    const answer = (await run(
      {
        ...listRequest(),
        service: RoutineService,
        method: RoutineService.method.listRoutines,
        message: create(ListRoutinesRequestSchema, { name: 'pull', pagination: { pageLimit: 25 } }),
      },
      offline(),
    )) as { message: { routines: { name: string }[] } }

    expect(answer.message.routines.map((routine) => routine.name)).toEqual(['Pull day'])
  })

  test('opens an exercise never opened before, and not one it does not hold', async () => {
    await saveExerciseLibrary('user-1', library)
    const get = (id: string) => ({
      ...listRequest(),
      method: ExerciseService.method.getExercise,
      message: create(GetExerciseRequestSchema, { id }),
    })

    const found = (await run(get('e2'), offline())) as { message: { exercise: Exercise } }

    expect(found.message.exercise.name).toBe('Squat')
    await expect(run(get('gone'), offline())).rejects.toThrow(ConnectError)
  })

  test('opens a plan out of the list of plans', async () => {
    const plans = {
      ...listRequest(),
      service: RoutineService,
      method: RoutineService.method.listPlans,
      message: create(ListPlansRequestSchema, {}),
    }
    await run(
      plans,
      vi.fn().mockResolvedValue({
        ...listResponse(''),
        message: create(ListPlansResponseSchema, { plans: [{ id: 'p1', name: 'Strength' }] }),
      }),
    )

    const found = (await run(
      {
        ...plans,
        method: RoutineService.method.getPlan,
        message: create(GetPlanRequestSchema, { id: 'p1' }),
      },
      offline(),
    )) as { message: { plan: { name: string } } }

    expect(found.message.plan.name).toBe('Strength')
  })

  test('belongs to the account it was fetched for', async () => {
    await saveExerciseLibrary('user-1', library)
    useAuthStore.setState({ userId: 'user-2' })

    await expect(listNames()).rejects.toThrow(ConnectError)
  })

  test('is not written once the account has signed out', async () => {
    const saving = saveExerciseLibrary('user-1', library)
    useAuthStore.setState({ userId: '' })
    await saving

    expect([...storage.keys()].filter((key) => key.startsWith('offlineCache:'))).toEqual([])
  })

  test('never stands in for a request that asks for the network', async () => {
    await saveExerciseLibrary('user-1', library)
    const request = {
      ...listRequest(),
      contextValues: createContextValues().set(networkOnly, true),
    }

    await expect(run(request, offline())).rejects.toThrow(ConnectError)
  })

  test('reports a change to the library, and no other call', async () => {
    const changed = vi.fn()
    const stop = onLibraryChange(changed)
    const answered = vi.fn().mockResolvedValue({ stream: false })
    const createExercise = {
      ...listRequest(),
      method: ExerciseService.method.createExercise,
    }

    await run(
      { ...createExercise, method: ExerciseService.method.listExercises },
      vi.fn().mockResolvedValue(listResponse('')),
    )
    await run(
      { ...createExercise, service: WorkoutService, method: WorkoutService.method.createWorkout },
      answered,
    )
    await expect(run(createExercise, offline())).rejects.toThrow(ConnectError)
    expect(changed).not.toHaveBeenCalled()

    await run(createExercise, answered)
    expect(changed).toHaveBeenCalledOnce()

    stop()
    await run(createExercise, answered)
    expect(changed).toHaveBeenCalledOnce()
  })
})

describe('isConnectivityError', () => {
  test('recognises a failed fetch', () => {
    expect(isConnectivityError(networkError())).toBe(true)
  })

  test('recognises an unavailable backend', () => {
    expect(isConnectivityError(new ConnectError('down', Code.Unavailable))).toBe(true)
  })

  test('rejects application errors', () => {
    expect(isConnectivityError(new ConnectError('bad', Code.InvalidArgument))).toBe(false)
    expect(isConnectivityError(new Error('other'))).toBe(false)
  })
})
