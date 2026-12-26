// @vitest-environment jsdom

import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/clients', () => ({
  exerciseClient: { createExercise: vi.fn() },
  routineClient: {
    createRoutine: vi.fn(),
    updateRoutine: vi.fn(),
    updateExerciseOrder: vi.fn(),
    deleteRoutine: vi.fn(),
  },
  workoutClient: { createWorkout: vi.fn() },
}))

import { exerciseClient, routineClient, workoutClient } from '@/http/clients'
import { CreateExerciseRequestSchema, ExerciseService } from '@/proto/api/v1/exercise_service_pb'
import { RoutineSchema } from '@/proto/api/v1/routine_service_pb'
import { CreateWorkoutRequestSchema, WorkoutService } from '@/proto/api/v1/workout_service_pb'
import { useMutationQueueStore } from './mutationQueue'
import {
  queuedRoutine,
  queueExerciseOrder,
  queueHoldsBack,
  queueRoutineCreate,
  queueRoutineDelete,
  queueRoutineUpdate,
  reorderedRoutine,
  useRoutinesWithPending,
} from './pendingRoutines'

const calls: string[] = []
const clients = {
  createExercise: vi.mocked(exerciseClient.createExercise),
  createRoutine: vi.mocked(routineClient.createRoutine),
  updateRoutine: vi.mocked(routineClient.updateRoutine),
  updateExerciseOrder: vi.mocked(routineClient.updateExerciseOrder),
  deleteRoutine: vi.mocked(routineClient.deleteRoutine),
  createWorkout: vi.mocked(workoutClient.createWorkout),
}

const queue = () => useMutationQueueStore.getState()
const queued = () => queue().pending.map(({ method }) => method.split('.').at(-1))

const routine = (name: string, exerciseIds = ['bench', 'dips'], id = 'legs') =>
  create(RoutineSchema, {
    id,
    name,
    exercises: exerciseIds.map((exerciseId) => ({ id: exerciseId, name: `The ${exerciseId}` })),
    groups: [
      {
        id: 'queued-0',
        exercises: exerciseIds.map((exerciseId) => ({
          exercise: { id: exerciseId, name: `The ${exerciseId}` },
          sets: 4,
        })),
      },
    ],
  })

const enqueueExercise = (id: string) =>
  queue().enqueue(
    ExerciseService.method.createExercise,
    create(CreateExerciseRequestSchema, { id, name: id }),
  )

const enqueueWorkout = (routineId: string) =>
  queue().enqueue(
    WorkoutService.method.createWorkout,
    create(CreateWorkoutRequestSchema, { routineId }),
  )

beforeEach(() => {
  localStorage.clear()
  useMutationQueueStore.setState({ pending: [] })
  calls.length = 0
  Object.entries(clients).forEach(([name, client]) => {
    client.mockReset()
    client.mockImplementation((() => {
      calls.push(name)
      return Promise.resolve({})
    }) as never)
  })
})

describe('replaying routine writes', () => {
  test('sends a routine after its exercise and before the workout trained from it', async () => {
    enqueueExercise('sled')
    queueRoutineCreate(routine('Legs', ['sled']))
    enqueueWorkout('legs')
    queueRoutineDelete('legs')

    await queue().flush()

    expect(calls).toEqual(['createExercise', 'createRoutine', 'createWorkout', 'deleteRoutine'])
    // Named by id alone, as an online save names them.
    expect(clients.createRoutine.mock.calls[0]?.[0]).toMatchObject({
      id: 'legs',
      name: 'Legs',
      exerciseIds: ['sled'],
      groups: [{ id: '', exercises: [{ exercise: { id: 'sled', name: '' }, sets: 4 }] }],
    })
  })

  test('collapses repeated edits into the pending create', async () => {
    queueRoutineCreate(routine('Legs'))
    queueRoutineUpdate(routine('Leg day'))
    queueRoutineUpdate(routine('Heavy legs'))
    queueExerciseOrder(routine('Heavy legs', ['dips', 'bench']))

    expect(queued()).toEqual(['CreateRoutine'])

    await queue().flush()

    // The attempt that was queued may have been stored with its reply lost, and
    // a repeated create changes nothing, so the edit follows as an update.
    expect(calls).toEqual(['createRoutine', 'updateRoutine'])
    const latest = { id: 'legs', name: 'Heavy legs' }
    expect(clients.createRoutine.mock.calls[0]?.[0]).toMatchObject({
      ...latest,
      exerciseIds: ['dips', 'bench'],
    })
    expect(clients.updateRoutine.mock.calls[0]?.[0]).toMatchObject({
      routine: { ...latest, exercises: [{ id: 'dips' }, { id: 'bench' }] },
    })
    expect(queue().pending).toHaveLength(0)
  })

  test('sends only the create of a routine nobody edited', async () => {
    queueRoutineCreate(routine('Legs'))

    await queue().flush()

    expect(calls).toEqual(['createRoutine'])
  })

  test('collapses repeated edits of a routine the server already has', async () => {
    queueExerciseOrder(routine('Legs'))
    queueExerciseOrder(routine('Legs', ['dips', 'bench']))
    queueRoutineUpdate(routine('Leg day', ['dips', 'bench']))
    queueRoutineUpdate(routine('Heavy legs', ['dips', 'bench']))

    await queue().flush()

    expect(calls).toEqual(['updateExerciseOrder', 'updateRoutine'])
    expect(clients.updateExerciseOrder.mock.calls[0]?.[0]).toMatchObject({
      routineId: 'legs',
      exerciseIds: ['dips', 'bench'],
    })
    expect(clients.updateRoutine.mock.calls[0]?.[0].routine?.name).toBe('Heavy legs')
  })

  // Folded into the create, the edit would name an exercise the server only
  // hears of afterwards, and the whole routine would be refused.
  test('keeps an edit behind the exercise it adds', async () => {
    queueRoutineCreate(routine('Legs', ['bench']))
    enqueueExercise('sled')
    queueRoutineUpdate(routine('Legs', ['bench', 'sled']))
    queueRoutineUpdate(routine('Leg day', ['bench', 'sled']))

    await queue().flush()

    expect(calls).toEqual(['createRoutine', 'createExercise', 'updateRoutine'])
    expect(clients.createRoutine.mock.calls[0]?.[0].exerciseIds).toEqual(['bench'])
    expect(clients.updateRoutine.mock.calls[0]?.[0].routine?.name).toBe('Leg day')
  })

  test('does not rewrite a create already on its way', async () => {
    queueRoutineCreate(routine('Legs'))
    let land = (): void => {}
    clients.createRoutine.mockReturnValue(
      new Promise((resolve) => {
        land = () => resolve({ id: 'legs' } as never)
      }),
    )
    const flushing = queue().flush()

    queueRoutineUpdate(routine('Leg day'))
    expect(queued()).toEqual(['CreateRoutine', 'UpdateRoutine'])

    land()
    await flushing
    expect(clients.updateRoutine.mock.calls[0]?.[0].routine?.name).toBe('Leg day')
  })

  // The create landed and the edit did not: both go again, and the server
  // answers the repeat with the routine it stored.
  test('keeps an edited create queued until its edit lands', async () => {
    queueRoutineCreate(routine('Legs'))
    queueRoutineUpdate(routine('Leg day'))
    clients.updateRoutine.mockRejectedValueOnce(new ConnectError('down', Code.Unavailable))

    await queue().flush()
    expect(queued()).toEqual(['CreateRoutine'])

    await queue().flush()
    expect(queue().pending).toHaveLength(0)
    expect(clients.updateRoutine).toHaveBeenCalledTimes(2)
  })
})

describe('reading routines the queue holds', () => {
  test('answers with the latest edit, null once deleted, and nothing for the rest', () => {
    queueRoutineCreate(routine('Legs'))
    queueRoutineUpdate(routine('Leg day'))

    expect(queuedRoutine('legs')?.name).toBe('Leg day')
    // In full, so a session can be laid out from it.
    expect(queuedRoutine('legs')?.exercises[0]?.name).toBe('The bench')
    expect(queuedRoutine('push')).toBeUndefined()

    queueRoutineDelete('legs')
    expect(queuedRoutine('legs')).toBeNull()
  })

  test('survives a restart of the app', async () => {
    queueRoutineCreate(routine('Legs'))
    const stored = localStorage.getItem('mutationQueue') ?? ''
    useMutationQueueStore.setState({ pending: [] })
    localStorage.setItem('mutationQueue', stored)

    await useMutationQueueStore.persist.rehydrate()

    expect(queuedRoutine('legs')?.name).toBe('Legs')
  })

  test('skips an entry it cannot read', () => {
    queueRoutineCreate(routine('Legs'))
    const [entry] = queue().pending
    useMutationQueueStore.setState({ pending: [{ ...entry, routine: '{' }] })

    expect(queuedRoutine('legs')).toBeUndefined()
  })

  test('applies creates, edits and deletes to a list, and holds them through the sync', async () => {
    const fetched = [routine('Push', ['bench'], 'push'), routine('Pull', ['bench'], 'pull')]
    queueRoutineCreate(routine('Legs'))
    const { result } = renderHook(() => useRoutinesWithPending(fetched))
    act(() => {
      queueRoutineUpdate(routine('Push harder', ['bench'], 'push'))
      queueRoutineDelete('pull')
    })
    const names = () => result.current.map(({ name }) => name)
    expect(names()).toEqual(['Legs', 'Push harder'])

    // The page fetched on mount still shows the list as it was before.
    await act(() => queue().flush())
    expect(queue().pending).toHaveLength(0)
    expect(names()).toEqual(['Legs', 'Push harder'])
  })
})

describe('what a write waits for', () => {
  test('its own routine and its exercises, but not somebody else’s', () => {
    enqueueExercise('sled')
    queueRoutineCreate(routine('Legs'))

    expect(queueHoldsBack({ routineId: 'legs' })).toBe(true)
    expect(queueHoldsBack({ routineId: 'push', exerciseIds: ['sled'] })).toBe(true)
    expect(queueHoldsBack({ routineId: 'push', exerciseIds: ['bench'] })).toBe(false)
  })

  test('a workout holds back only the delete of its routine', () => {
    enqueueWorkout('legs')

    expect(queueHoldsBack({ routineId: 'legs' })).toBe(false)
    expect(queueHoldsBack({ routineId: 'legs', deletes: true })).toBe(true)
  })
})

test('reordering moves the block with the list', () => {
  const before = routine('Legs')
  const after = reorderedRoutine(before, [...before.exercises].reverse())

  expect(after.groups[0]?.exercises.map(({ exercise }) => exercise?.id)).toEqual(['dips', 'bench'])
})
