import type { GetDashboardResponse, Plan, Routine } from '@/proto/api/v1/routine_service_pb'
import type { Exercise } from '@/proto/api/v1/shared_pb'
import type { PendingMutation } from '@/stores/mutationQueue'
import type { DraftGroup } from '@/utils/routineGroups'

import { create, fromJson, toJson, type JsonValue } from '@bufbuild/protobuf'
import { useMemo, useState } from 'react'

import { routineGroupMessages } from '@/http/routineMessages'
import { ExerciseService } from '@/proto/api/v1/exercise_service_pb'
import {
  CreateRoutineRequestSchema,
  DeleteRoutineRequestSchema,
  RoutineSchema,
  RoutineService,
  UpdateExerciseOrderRequestSchema,
  UpdateRoutineRequestSchema,
} from '@/proto/api/v1/routine_service_pb'
import { ExerciseSchema } from '@/proto/api/v1/shared_pb'
import { useMutationQueueStore } from '@/stores/mutationQueue'
import { queueKey } from '@/stores/queueKey'

const createKey = queueKey(RoutineService.method.createRoutine)
const updateKey = queueKey(RoutineService.method.updateRoutine)
const orderKey = queueKey(RoutineService.method.updateExerciseOrder)
const deleteKey = queueKey(RoutineService.method.deleteRoutine)
const createExerciseKey = queueKey(ExerciseService.method.createExercise)

/** What the queue leaves each routine it names as: null once deleted. */
type QueuedRoutines = ReadonlyMap<string, Routine | null>

const queuedRoutines = (pending: readonly PendingMutation[]): QueuedRoutines => {
  const routines = new Map<string, Routine | null>()
  for (const entry of pending) {
    try {
      if (entry.method === deleteKey) {
        const { id } = fromJson(DeleteRoutineRequestSchema, JSON.parse(entry.request) as JsonValue)
        routines.set(id, null)
      } else if (entry.routine) {
        const routine = fromJson(RoutineSchema, JSON.parse(entry.routine) as JsonValue)
        routines.set(routine.id, routine)
      }
    } catch {
      // A queue written by another build is still the queue: an entry this one
      // cannot read costs the list a row, not the screen.
    }
  }
  return routines
}

/** A routine as the queue leaves it: null once deleted, undefined if unqueued. */
export const queuedRoutine = (id: string): Routine | null | undefined =>
  queuedRoutines(useMutationQueueStore.getState().pending).get(id)

/** Whether any change to a routine is still waiting to sync. */
export const queueHoldsRoutines = (): boolean =>
  queuedRoutines(useMutationQueueStore.getState().pending).size > 0

/**
 * Whether the queue still holds a write this one has to follow: one to the same
 * routine or the create of an exercise it names, and before a delete the
 * workouts trained from the routine too.
 */
export const queueHoldsBack = ({
  routineId,
  exerciseIds = [],
  deletes = false,
}: {
  routineId: string
  exerciseIds?: readonly string[]
  deletes?: boolean
}): boolean =>
  useMutationQueueStore.getState().pending.some(({ method, request }) => {
    if (method === createExerciseKey) return exerciseIds.some((id) => request.includes(id))
    const writesRoutine = [createKey, updateKey, orderKey, deleteKey].includes(method)
    // Ids are uuids, so finding one in a request is finding what names it.
    return (deletes || writesRoutine) && request.includes(routineId)
  })

/**
 * The routine a form describes, named in full so it reads offline as it would
 * have been read back from the server.
 */
export const draftRoutine = (
  id: string,
  name: string,
  exercises: readonly Exercise[],
  groups: readonly DraftGroup[],
): Routine => {
  const known = new Map(exercises.map((exercise) => [exercise.id, exercise]))
  const blocks = routineGroupMessages(groups).map((group, index) => ({
    ...group,
    // The server mints the real one; this keeps the blocks apart until then.
    id: `queued-${index}`,
    exercises: group.exercises.map((entry) => ({
      ...entry,
      exercise: known.get(entry.exercise?.id ?? '') ?? entry.exercise,
    })),
  }))

  return create(RoutineSchema, {
    id,
    name,
    exercises: blocks.flatMap((block) =>
      block.exercises.flatMap(({ exercise }) => (exercise ? [exercise] : [])),
    ),
    groups: blocks,
  })
}

/** A single-block routine with its exercises, and the block, in a new order. */
export const reorderedRoutine = (routine: Routine, exercises: Exercise[]): Routine => {
  const position = new Map(exercises.map(({ id }, index) => [id, index]))
  const at = (id = '') => position.get(id) ?? exercises.length

  return {
    ...routine,
    exercises,
    groups: routine.groups.map((group) => ({
      ...group,
      exercises: [...group.exercises].sort((a, b) => at(a.exercise?.id) - at(b.exercise?.id)),
    })),
  }
}

const exerciseIdsOf = (routine: Routine) => routine.exercises.map(({ id }) => id)

// A request names exercises and leaves the block ids to the server.
const requestGroups = (routine: Routine) =>
  routine.groups.map((group) => ({
    ...group,
    id: '',
    exercises: group.exercises.map((entry) => ({
      ...entry,
      exercise: create(ExerciseSchema, { id: entry.exercise?.id }),
    })),
  }))

const requests = {
  [createKey]: (routine: Routine) =>
    create(CreateRoutineRequestSchema, {
      id: routine.id,
      name: routine.name,
      exerciseIds: exerciseIdsOf(routine),
      groups: requestGroups(routine),
    }),
  [updateKey]: (routine: Routine) =>
    create(UpdateRoutineRequestSchema, {
      routine: {
        id: routine.id,
        name: routine.name,
        exercises: exerciseIdsOf(routine).map((id) => ({ id })),
        groups: requestGroups(routine),
      },
    }),
  [orderKey]: (routine: Routine) =>
    create(UpdateExerciseOrderRequestSchema, {
      routineId: routine.id,
      exerciseIds: exerciseIdsOf(routine),
    }),
}

const snapshot = (routine: Routine) => JSON.stringify(toJson(RoutineSchema, routine))

/**
 * Folds an edit into the last queued write to its routine, so a routine edited
 * five times offline is not sent five times.
 *
 * An edit naming an exercise queued after that write stays behind the exercise
 * instead, or it would replay before the server holds what it names.
 */
const amendQueued = (routine: Routine, methods: readonly string[]): boolean => {
  const { pending, amend } = useMutationQueueStore.getState()
  const entry = pending
    .filter(({ routine: left, request }) => left && request.includes(routine.id))
    .at(-1)
  if (!entry || !methods.includes(entry.method)) return false

  const ids = exerciseIdsOf(routine)
  const overtakes = pending
    .slice(pending.indexOf(entry) + 1)
    .some(
      ({ method, request }) =>
        method === createExerciseKey && ids.some((id) => request.includes(id)),
    )
  if (overtakes) return false

  return amend(entry, requests[entry.method](routine), snapshot(routine))
}

/** Queues a routine built offline, under the id the device already uses for it. */
export const queueRoutineCreate = (routine: Routine) =>
  useMutationQueueStore
    .getState()
    .enqueue(RoutineService.method.createRoutine, requests[createKey](routine), snapshot(routine))

/** Queues a routine saved offline from the edit screen. */
export const queueRoutineUpdate = (routine: Routine) => {
  if (amendQueued(routine, [createKey, updateKey])) return
  useMutationQueueStore
    .getState()
    .enqueue(RoutineService.method.updateRoutine, requests[updateKey](routine), snapshot(routine))
}

/** Queues a routine whose exercises were rearranged offline. */
export const queueExerciseOrder = (routine: Routine) => {
  if (amendQueued(routine, [createKey, updateKey, orderKey])) return
  useMutationQueueStore
    .getState()
    .enqueue(
      RoutineService.method.updateExerciseOrder,
      requests[orderKey](routine),
      snapshot(routine),
    )
}

/**
 * Queues the delete of a routine, behind everything queued about it.
 *
 * A pending create is sent before it all the same: its first attempt may have
 * been stored, and a queued workout may name it.
 */
export const queueRoutineDelete = (id: string) =>
  useMutationQueueStore
    .getState()
    .enqueue(RoutineService.method.deleteRoutine, create(DeleteRoutineRequestSchema, { id }))

const withQueued = (fetched: readonly Routine[], queued: QueuedRoutines): Routine[] => {
  const stored = new Set(fetched.map(({ id }) => id))
  const unfetched = [...queued].flatMap(([id, routine]) =>
    routine && !stored.has(id) ? [routine] : [],
  )
  const current = fetched.flatMap((routine) => {
    const latest = queued.get(routine.id)
    if (latest === null) return []
    return [latest ?? routine]
  })
  return [...unfetched, ...current]
}

/**
 * The routines as this device knows them: what the backend returned, with every
 * create, edit and delete still waiting to reach it already applied.
 */
export const useRoutinesWithPending = (fetched: readonly Routine[]): Routine[] => {
  const pending = useMutationQueueStore((state) => state.pending)
  const queued = useMemo(() => queuedRoutines(pending), [pending])

  // The queue lets go of a change before the page fetched on mount shows it, so
  // it is remembered rather than undone on screen.
  const [seen, setSeen] = useState(queued)
  const [known, setKnown] = useState(queued)
  if (queued !== seen) {
    setSeen(queued)
    setKnown(new Map([...known, ...queued]))
  }

  return useMemo(() => withQueued(fetched, known), [fetched, known])
}

const planWithQueued = (plan: Plan | undefined, queued: QueuedRoutines): Plan | undefined => {
  if (!plan) return undefined

  const current = plan.routines[plan.currentPosition]?.id
  const routines = plan.routines.flatMap((routine) => {
    const latest = queued.get(routine.id)
    return latest === null ? [] : [latest ?? routine]
  })
  // As the server will have it: losing its last routine pauses a plan, and
  // losing the current one starts the rotation again.
  if (!routines.length) return undefined
  const position = routines.findIndex(({ id }) => id === current)
  return { ...plan, routines, currentPosition: Math.max(position, 0) }
}

/**
 * The dashboard with the queued routine changes applied, and the athlete's own
 * pick up next even where the server has never heard of it.
 */
export const dashboardWithPending = (
  dashboard: GetDashboardResponse,
  preferredRoutineId: string,
): GetDashboardResponse => {
  const queued = queuedRoutines(useMutationQueueStore.getState().pending)
  const routines = withQueued(dashboard.routines, queued)
  const activePlan = planWithQueued(dashboard.activePlan, queued)
  const nextRoutine = activePlan
    ? activePlan.routines[activePlan.currentPosition]
    : (routines.find(({ id }) => id === preferredRoutineId) ??
      routines.find(({ id }) => id === dashboard.nextRoutine?.id) ??
      (queued.get(dashboard.nextRoutine?.id ?? '') === null ? undefined : dashboard.nextRoutine) ??
      routines[0])

  return { ...dashboard, routines, activePlan, nextRoutine }
}
