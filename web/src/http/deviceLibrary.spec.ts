// @vitest-environment jsdom

import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listExercises: vi.fn(),
  listRoutines: vi.fn(),
  listPlans: vi.fn(),
  getRoutine: vi.fn(),
}))

vi.mock('@/http/clients', () => ({
  exerciseClient: { listExercises: api.listExercises },
  routineClient: {
    listRoutines: api.listRoutines,
    listPlans: api.listPlans,
    getRoutine: api.getRoutine,
  },
}))

vi.mock('@/http/responseCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/responseCache')>()),
  hasResponse: vi.fn(),
  keepResponses: vi.fn(),
}))

vi.mock('@/http/offlineCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/offlineCache')>()),
  saveExerciseLibrary: vi.fn(),
  saveRoutineLibrary: vi.fn(),
  onLibraryChange: vi.fn(),
}))

import {
  networkOnly,
  onLibraryChange,
  saveExerciseLibrary,
  saveRoutineLibrary,
} from '@/http/offlineCache'
import { hasResponse, keepResponses } from '@/http/responseCache'
import { appStateChanged } from '@/native/appState'
import {
  ListExercisesResponseSchema,
  type ListExercisesRequest,
} from '@/proto/api/v1/exercise_service_pb'
import { ListRoutinesResponseSchema } from '@/proto/api/v1/routine_service_pb'
import { useAuthStore } from '@/stores/auth'
import { useConnectionStore } from '@/stores/connection'
import { settleDelay, staleAfter, startDeviceLibrary } from './deviceLibrary'

const exercisePage = (ids: string[], next: number[] = []) =>
  create(ListExercisesResponseSchema, {
    exercises: ids.map((id) => ({ id, name: id })),
    pagination: { nextPageToken: new Uint8Array(next) },
  })

const routinePage = (ids: string[], next: number[] = []) =>
  create(ListRoutinesResponseSchema, {
    routines: ids.map((id) => ({ id, name: id })),
    pagination: { nextPageToken: new Uint8Array(next) },
  })

const ids = (entries: readonly { id: string }[] | undefined) => entries?.map(({ id }) => id)
const opened = () => api.getRoutine.mock.calls.map(([request]) => (request as { id: string }).id)
const settle = () => vi.advanceTimersByTimeAsync(settleDelay)

let stop: () => void
const changeLibrary = () => vi.mocked(onLibraryChange).mock.calls[0]?.[0]()

describe('startDeviceLibrary', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    vi.mocked(onLibraryChange).mockReturnValue(() => undefined)
    api.listExercises.mockResolvedValue(exercisePage(['e1']))
    api.listRoutines.mockResolvedValue(routinePage(['r1', 'r2']))
    api.listPlans.mockResolvedValue({ plans: [] })
    api.getRoutine.mockResolvedValue({})
    useAuthStore.setState({ userId: 'user-1', accessToken: 'token' })
    useConnectionStore.setState({ online: true, reconnectCallbacks: [] })
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  test('leaves the first screen the network, then fetches the library', async () => {
    stop = startDeviceLibrary()

    await vi.advanceTimersByTimeAsync(settleDelay - 1)
    expect(api.listExercises).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(ids(vi.mocked(saveExerciseLibrary).mock.lastCall?.[1])).toEqual(['e1'])
    expect(ids(vi.mocked(saveRoutineLibrary).mock.lastCall?.[1])).toEqual(['r1', 'r2'])
    expect(api.listPlans).toHaveBeenCalledOnce()
    expect(opened()).toEqual(['r1', 'r2'])
    // Both lists, the plans, and each routine as its own screen reads it.
    expect(vi.mocked(keepResponses).mock.lastCall?.[0]).toHaveLength(5)
  })

  test('walks every page, from the network alone', async () => {
    api.listExercises
      .mockResolvedValueOnce(exercisePage(['e1'], [1]))
      .mockResolvedValueOnce(exercisePage(['e2'], [2]))
      .mockResolvedValueOnce(exercisePage(['e3']))
    stop = startDeviceLibrary()
    await settle()

    expect(ids(vi.mocked(saveExerciseLibrary).mock.lastCall?.[1])).toEqual(['e1', 'e2', 'e3'])
    const [request, options] = api.listExercises.mock.lastCall as [
      ListExercisesRequest,
      { contextValues: { get: (key: unknown) => unknown } },
    ]
    expect([...(request.pagination?.pageToken ?? [])]).toEqual([2])
    expect(options.contextValues.get(networkOnly)).toBe(true)
  })

  test('stops at a page token it has already followed', async () => {
    api.listExercises.mockResolvedValue(exercisePage(['e1'], [1]))
    stop = startDeviceLibrary()
    await settle()

    expect(api.listExercises).toHaveBeenCalledTimes(2)
    expect(ids(vi.mocked(saveExerciseLibrary).mock.lastCall?.[1])).toEqual(['e1'])
  })

  // Half a list saved as the whole one would hide the rest of it.
  test('keeps the library it has when a page fails, and tries again', async () => {
    api.listExercises
      .mockResolvedValueOnce(exercisePage(['e1'], [1]))
      .mockRejectedValueOnce(new ConnectError('down', Code.Unavailable))
    stop = startDeviceLibrary()
    await settle()
    expect(saveExerciseLibrary).not.toHaveBeenCalled()

    appStateChanged(true)
    await settle()
    expect(saveExerciseLibrary).toHaveBeenCalledOnce()
  })

  test('waits for a sign-in, and starts over for another account', async () => {
    useAuthStore.setState({ userId: '', accessToken: '' })
    stop = startDeviceLibrary()
    await settle()
    expect(api.listExercises).not.toHaveBeenCalled()

    useAuthStore.setState({ userId: 'user-1', accessToken: 'token' })
    await settle()
    expect(vi.mocked(saveExerciseLibrary).mock.lastCall?.[0]).toBe('user-1')

    useAuthStore.setState({ userId: 'user-2', accessToken: 'token' })
    await settle()
    expect(vi.mocked(saveExerciseLibrary).mock.lastCall?.[0]).toBe('user-2')
  })

  test('gives up when the account signs out part way', async () => {
    api.listExercises.mockImplementation(() => {
      useAuthStore.setState({ userId: '', accessToken: '' })
      return Promise.resolve(exercisePage(['e1'], [1]))
    })
    stop = startDeviceLibrary()
    await settle()

    expect(api.listExercises).toHaveBeenCalledOnce()
    expect(saveExerciseLibrary).not.toHaveBeenCalled()
    expect(api.listRoutines).not.toHaveBeenCalled()
  })

  test.each([
    ['the app returns to the foreground', () => appStateChanged(true)],
    ['the tab is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
    [
      'the connection returns',
      () => {
        useConnectionStore.getState().setOnline(false)
        useConnectionStore.getState().setOnline(true)
      },
    ],
  ])('refreshes an old library when %s, and not a recent one', async (_when, happen) => {
    stop = startDeviceLibrary()
    await settle()

    happen()
    await settle()
    expect(api.listExercises).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(staleAfter)
    happen()
    await settle()
    expect(api.listExercises).toHaveBeenCalledTimes(2)
  })

  test('does nothing as the app leaves for the background', async () => {
    stop = startDeviceLibrary()
    await settle()
    await vi.advanceTimersByTimeAsync(staleAfter)

    appStateChanged(false)
    await settle()

    expect(api.listExercises).toHaveBeenCalledOnce()
  })

  test('takes the lists again after a change, and only the routines it lacks', async () => {
    stop = startDeviceLibrary()
    await settle()
    api.getRoutine.mockClear()
    api.listRoutines.mockResolvedValue(routinePage(['r3', 'r1', 'r2']))
    vi.mocked(hasResponse).mockImplementation((key) => Promise.resolve(!key.includes('r3')))

    changeLibrary()
    changeLibrary()
    await settle()

    expect(api.listExercises).toHaveBeenCalledTimes(2)
    expect(opened()).toEqual(['r3'])
    expect(vi.mocked(keepResponses).mock.lastCall?.[0]).toHaveLength(6)
  })

  test('stops listening and cancels what it had scheduled', async () => {
    const stopChanges = vi.fn()
    vi.mocked(onLibraryChange).mockReturnValue(stopChanges)
    stop = startDeviceLibrary()
    stop()

    appStateChanged(true)
    document.dispatchEvent(new Event('visibilitychange'))
    useAuthStore.setState({ userId: 'user-2' })
    await settle()

    expect(stopChanges).toHaveBeenCalledOnce()
    expect(api.listExercises).not.toHaveBeenCalled()
  })
})
