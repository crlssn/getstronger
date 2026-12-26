import {
  create,
  fromJson,
  toJson,
  type DescMessage,
  type DescMethodUnary,
  type JsonValue,
  type Message,
  type MessageShape,
} from '@bufbuild/protobuf'
import { Code, ConnectError, createContextKey, type Interceptor } from '@connectrpc/connect'

import {
  ExerciseService,
  GetExerciseResponseSchema,
  ListExercisesResponseSchema,
  type GetExerciseRequest,
  type ListExercisesRequest,
} from '@/proto/api/v1/exercise_service_pb'
import {
  GetPlanResponseSchema,
  ListPlansRequestSchema,
  ListRoutinesResponseSchema,
  RoutineService,
  type GetPlanRequest,
  type ListRoutinesRequest,
  type Routine,
} from '@/proto/api/v1/routine_service_pb'
import type { Exercise } from '@/proto/api/v1/shared_pb'

import { clearResponses, readResponse, writeResponse } from '@/http/responseCache'
import { useAuthStore } from '@/stores/auth'
import { useConnectionStore } from '@/stores/connection'
import { disposableCachePrefix } from '@/stores/persistence'

/**
 * True when a request never reached the backend: the fetch itself failed
 * (offline, DNS, refused connection) or the service answered Unavailable.
 * Everything else is an application error and must surface as usual.
 */
export const isConnectivityError = (error: unknown): boolean => {
  if (error instanceof TypeError) return true
  if (!(error instanceof ConnectError)) return false
  if (error.code === Code.Unavailable) return true
  return error.code === Code.Unknown && error.cause instanceof TypeError
}

/** Removes every cached response, e.g. when the user logs out. */
export const clearOfflineCache = (): void => void clearResponses()

/** Set on a request that wants the backend's answer or none at all. */
export const networkOnly = createContextKey(false, { description: 'networkOnly' })

// Reads follow the API's naming convention; anything else is a mutation and
// must never be replayed from storage.
const isReadMethod = (name: string) => /^(Get|List|Search)/.test(name)

// A list is cached by its first page, so follow-up pages are not stored. The
// lists training needs offline are saved whole instead; see `libraryAnswers`.
const isFirstPage = (message: unknown): boolean => {
  const pagination = (message as { pagination?: { pageToken?: Uint8Array } }).pagination
  return !pagination?.pageToken?.length
}

const methodName = (method: DescMethodUnary) => `${method.parent.typeName}.${method.name}`

/** The key a user's response to one exact request is stored under. */
export const responseKey = (userId: string, method: DescMethodUnary, message: Message): string =>
  [
    disposableCachePrefix + userId,
    methodName(method),
    JSON.stringify(toJson(method.input, message)),
  ].join(':')

/** The key a user's whole exercise or routine list is stored under. */
export const libraryKey = (userId: string, method: DescMethodUnary): string =>
  [disposableCachePrefix + userId, 'library', methodName(method)].join(':')

const isSignedIn = (userId: string) => () => useAuthStore.getState().userId === userId

const readMessage = async <Desc extends DescMessage>(
  key: string,
  schema: Desc,
): Promise<MessageShape<Desc> | undefined> => {
  const stored = await readResponse(key)
  if (stored === undefined) return undefined
  try {
    return fromJson(schema, JSON.parse(stored) as JsonValue)
  } catch {
    // Stale or damaged cache data must not mask the transport failure.
    return undefined
  }
}

/** Stores every exercise the athlete has, for `offlineCache` to answer from. */
export const saveExerciseLibrary = (userId: string, exercises: Exercise[]): Promise<void> =>
  writeResponse(
    libraryKey(userId, ExerciseService.method.listExercises),
    JSON.stringify(
      toJson(ListExercisesResponseSchema, create(ListExercisesResponseSchema, { exercises })),
    ),
    isSignedIn(userId),
  )

/** Stores every routine the athlete has, for `offlineCache` to answer from. */
export const saveRoutineLibrary = (userId: string, routines: Routine[]): Promise<void> =>
  writeResponse(
    libraryKey(userId, RoutineService.method.listRoutines),
    JSON.stringify(
      toJson(ListRoutinesResponseSchema, create(ListRoutinesResponseSchema, { routines })),
    ),
    isSignedIn(userId),
  )

const exerciseLibrary = (userId: string) =>
  readMessage(libraryKey(userId, ExerciseService.method.listExercises), ListExercisesResponseSchema)

const routineLibrary = (userId: string) =>
  readMessage(libraryKey(userId, RoutineService.method.listRoutines), ListRoutinesResponseSchema)

// The backend's own rule for a list's `name`: anywhere in it, in any case.
const named = <T extends { name: string }>(entries: T[], name: string): T[] =>
  entries.filter((entry) => entry.name.toLowerCase().includes(name.toLowerCase()))

type LibraryAnswer = (userId: string, request: Message) => Promise<Message | undefined>

// A list comes back whole whichever page was asked for, with no page after it:
// a page token is the backend's to read, and the lists skip rows they hold.
const libraryAnswers: Record<string, LibraryAnswer> = {
  [methodName(ExerciseService.method.listExercises)]: async (userId, request) => {
    const { name, exerciseIds } = request as ListExercisesRequest
    const library = await exerciseLibrary(userId)
    return (
      library &&
      create(ListExercisesResponseSchema, {
        exercises: named(library.exercises, name).filter(
          ({ id }) => !exerciseIds.length || exerciseIds.includes(id),
        ),
      })
    )
  },
  [methodName(ExerciseService.method.getExercise)]: async (userId, request) => {
    const { id } = request as GetExerciseRequest
    const exercise = (await exerciseLibrary(userId))?.exercises.find((entry) => entry.id === id)
    return exercise && create(GetExerciseResponseSchema, { exercise })
  },
  [methodName(RoutineService.method.listRoutines)]: async (userId, request) => {
    const { name } = request as ListRoutinesRequest
    const library = await routineLibrary(userId)
    return (
      library && create(ListRoutinesResponseSchema, { routines: named(library.routines, name) })
    )
  },
  [methodName(RoutineService.method.getPlan)]: async (userId, request) => {
    const { id } = request as GetPlanRequest
    const { listPlans } = RoutineService.method
    const plans = await readMessage(
      responseKey(userId, listPlans, create(ListPlansRequestSchema)),
      listPlans.output,
    )
    const plan = plans?.plans.find((entry) => entry.id === id)
    return plan && create(GetPlanResponseSchema, { plan })
  },
}

const libraryServices: readonly string[] = [ExerciseService.typeName, RoutineService.typeName]
const libraryListeners = new Set<() => void>()

/** Hears of every write the backend accepted to an exercise, routine or plan. */
export const onLibraryChange = (listener: () => void): (() => void) => {
  libraryListeners.add(listener)
  return () => void libraryListeners.delete(listener)
}

/**
 * Serves unary reads from the device when the network is unreachable, so the
 * app stays navigable offline with stale data.
 *
 * The exercises, routines and plans come from the library `deviceLibrary.ts`
 * saves; any other read gets its last successful response, kept per user and
 * request, first page only. Also feeds observed connectivity into the
 * connection store.
 */
export const offlineCache: Interceptor = (next) => async (req) => {
  if (req.stream) return next(req)

  if (!isReadMethod(req.method.name)) {
    const res = await next(req)
    if (libraryServices.includes(req.service.typeName)) {
      libraryListeners.forEach((listener) => listener())
    }
    return res
  }

  const fromLibrary = libraryAnswers[methodName(req.method)]
  const firstPage = isFirstPage(req.message)
  if (req.contextValues.get(networkOnly) || (!firstPage && !fromLibrary)) return next(req)

  const { userId } = useAuthStore.getState()
  const key = responseKey(userId, req.method, req.message)

  try {
    const res = await next(req)
    useConnectionStore.getState().setOnline(true)
    if (!res.stream && firstPage) {
      // Not waited for: a slow write must not hold up the screen.
      void writeResponse(
        key,
        JSON.stringify(toJson(req.method.output, res.message)),
        isSignedIn(userId),
      )
    }
    return res
  } catch (error) {
    if (!isConnectivityError(error)) throw error

    useConnectionStore.getState().setOnline(false)
    const message =
      (await fromLibrary?.(userId, req.message)) ?? (await readMessage(key, req.method.output))
    if (!message) throw error

    return {
      stream: false,
      service: req.service,
      method: req.method,
      header: new Headers(),
      trailer: new Headers(),
      message,
    }
  }
}
