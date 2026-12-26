import type { PaginationResponse } from '@/proto/api/v1/shared_pb'

import { create } from '@bufbuild/protobuf'
import { createContextValues } from '@connectrpc/connect'

import { exerciseClient, routineClient } from '@/http/clients'
import {
  libraryKey,
  networkOnly,
  onLibraryChange,
  responseKey,
  saveExerciseLibrary,
  saveRoutineLibrary,
} from '@/http/offlineCache'
import { hasResponse, keepResponses } from '@/http/responseCache'
import { subscribeAppState } from '@/native/appState'
import { ExerciseService, ListExercisesRequestSchema } from '@/proto/api/v1/exercise_service_pb'
import {
  GetRoutineRequestSchema,
  ListPlansRequestSchema,
  ListRoutinesRequestSchema,
  RoutineService,
} from '@/proto/api/v1/routine_service_pb'
import { selectAuthorised, useAuthStore } from '@/stores/auth'
import { useConnectionStore } from '@/stores/connection'
import { appendPage } from '@/utils/appendPage'

/** How long the screen being opened has the network to itself. */
export const settleDelay = 3_000

/** How old the library gets before coming back to the app refreshes it. */
export const staleAfter = 5 * 60_000

// The most the API serves at once.
const pageLimit = 100

// One request that hangs would otherwise hold up every later refresh.
const timeoutMs = 30_000

/** Thrown out of a walk whose account is no longer the one signed in. */
class SignedOut extends Error {}

/**
 * Fetches every exercise, routine and plan of the signed-in athlete.
 *
 * Nothing is saved until its list is complete, so a walk cut short leaves the
 * last whole library standing.
 */
const fetchLibrary = async (userId: string, everyRoutine: boolean): Promise<void> => {
  const stillSignedIn = () => useAuthStore.getState().userId === userId

  const walk = async <T extends { id: string }>(
    fetchPage: (pageToken: Uint8Array) => Promise<{ rows: T[]; pagination?: PaginationResponse }>,
  ): Promise<T[]> => {
    let rows: T[] = []
    // A token that comes round again would never end.
    const followed = new Set<string>()
    let pageToken: Uint8Array = new Uint8Array(0)
    do {
      followed.add(pageToken.join())
      const page = await fetchPage(pageToken)
      if (!stillSignedIn()) throw new SignedOut()
      rows = appendPage(rows, page.rows)
      pageToken = page.pagination?.nextPageToken ?? new Uint8Array(0)
    } while (!followed.has(pageToken.join()))
    return rows
  }

  // Answered from the device, a page would be the whole old list over again.
  const fromNetwork = () => ({
    contextValues: createContextValues().set(networkOnly, true),
    timeoutMs,
  })

  const exercises = await walk(async (pageToken) => {
    const request = create(ListExercisesRequestSchema, { pagination: { pageLimit, pageToken } })
    const page = await exerciseClient.listExercises(request, fromNetwork())
    return { rows: page.exercises, pagination: page.pagination }
  })
  await saveExerciseLibrary(userId, exercises)

  const routines = await walk(async (pageToken) => {
    const request = create(ListRoutinesRequestSchema, { pagination: { pageLimit, pageToken } })
    const page = await routineClient.listRoutines(request, fromNetwork())
    return { rows: page.routines, pagination: page.pagination }
  })
  await saveRoutineLibrary(userId, routines)

  // These two are cached by the interceptor, under the keys their screens read.
  const plansRequest = create(ListPlansRequestSchema)
  await routineClient.listPlans(plansRequest, { timeoutMs })

  // The list leaves out how a routine's exercises are grouped, which a session
  // needs. One at a time, so they never crowd out what the athlete asks for.
  const { getRoutine, listPlans, listRoutines } = RoutineService.method
  const routineKeys: string[] = []
  for (const { id } of routines) {
    const request = create(GetRoutineRequestSchema, { id })
    const key = responseKey(userId, getRoutine, request)
    routineKeys.push(key)
    if (!everyRoutine && (await hasResponse(key))) continue
    if (!stillSignedIn()) throw new SignedOut()
    await routineClient.getRoutine(request, { timeoutMs })
  }

  await keepResponses(
    [
      libraryKey(userId, ExerciseService.method.listExercises),
      libraryKey(userId, listRoutines),
      responseKey(userId, listPlans, plansRequest),
      ...routineKeys,
    ],
    stillSignedIn,
  )
}

/**
 * Keeps the training library on the device for as long as someone is signed in.
 *
 * It is fetched on sign-in and on coming back to the app or the network, and
 * its lists again after anything in it changes. Returns what stops it.
 */
export const startDeviceLibrary = (): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let everyRoutine = false
  let fetchedAt: number | undefined
  let fetching = Promise.resolve()

  const fetch = async () => {
    const { userId } = useAuthStore.getState()
    const every = everyRoutine
    everyRoutine = false
    try {
      await fetchLibrary(userId, every)
      if (every) fetchedAt = Date.now()
    } catch (error) {
      // The athlete asked for none of this, so its failure is not theirs to
      // read; the next return to the app tries again.
      console.debug('training library not refreshed', error)
    }
  }

  const schedule = () => {
    clearTimeout(timer)
    if (!selectAuthorised(useAuthStore.getState())) return
    timer = setTimeout(() => (fetching = fetching.then(fetch)), settleDelay)
  }

  const refresh = () => {
    if (fetchedAt !== undefined && Date.now() - fetchedAt < staleAfter) return
    everyRoutine = true
    schedule()
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') refresh()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  const stops = [
    () => document.removeEventListener('visibilitychange', onVisibilityChange),
    subscribeAppState((active) => active && refresh()),
    onLibraryChange(schedule),
    useConnectionStore.subscribe((state, previous) => {
      if (state.online && !previous.online) refresh()
    }),
    useAuthStore.subscribe((state, previous) => {
      if (state.userId === previous.userId) return
      fetchedAt = undefined
      refresh()
    }),
  ]
  refresh()

  return () => {
    clearTimeout(timer)
    stops.forEach((stop) => stop())
  }
}
