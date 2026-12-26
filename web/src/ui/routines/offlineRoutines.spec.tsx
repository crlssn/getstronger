// @vitest-environment jsdom

import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const { sortable } = vi.hoisted(() => ({
  sortable: { reorder: (_from: number, _to: number): void => {} },
}))

vi.mock('@/utils/useSortable', () => ({
  useSortable: ({ onReorder }: { onReorder: (from: number, to: number) => void }) => {
    sortable.reorder = onReorder
    return { current: null }
  },
}))

vi.mock('@/http/clients', () => ({
  exerciseClient: { listExercises: vi.fn(), getPreviousWorkoutSets: vi.fn() },
  routineClient: {
    createRoutine: vi.fn(),
    updateRoutine: vi.fn(),
    updateExerciseOrder: vi.fn(),
    deleteRoutine: vi.fn(),
    getRoutine: vi.fn(),
    listRoutines: vi.fn(),
    getDashboard: vi.fn(),
  },
  workoutClient: { listWorkouts: vi.fn() },
}))

import { exerciseClient, routineClient, workoutClient } from '@/http/clients'
import { ListExercisesResponseSchema } from '@/proto/api/v1/exercise_service_pb'
import {
  GetRoutineResponseSchema,
  ListRoutinesResponseSchema,
} from '@/proto/api/v1/routine_service_pb'
import { useConfirmationStore } from '@/stores/confirmation'
import { useConnectionStore } from '@/stores/connection'
import { useMutationQueueStore } from '@/stores/mutationQueue'
import { queuedRoutine } from '@/stores/pendingRoutines'
import { useToastStore } from '@/stores/toasts'
import { renderWithProviders } from '@/ui/testing'
import { CreateRoutine } from './CreateRoutine'
import { EditRoutine } from './EditRoutine'
import { ListRoutines } from './ListRoutines'
import { ViewRoutine } from './ViewRoutine'

const offline = () => ConnectError.from(new TypeError('Failed to fetch'))
const push = {
  id: 'push',
  name: 'Push day',
  exercises: [
    { id: 'bench', name: 'Bench press' },
    { id: 'dips', name: 'Dips' },
  ],
}

const queue = () => useMutationQueueStore.getState().pending
const queued = () => queue().map(({ method }) => method.split('.').at(-1))
const toast = () => useToastStore.getState().toast?.message

const render = (route: string) =>
  renderWithProviders(
    <Routes>
      <Route path="/routines" element={<ListRoutines />} />
      <Route path="/routines/create" element={<CreateRoutine />} />
      <Route path="/routines/:id" element={<ViewRoutine />} />
      <Route path="/routines/:id/edit" element={<EditRoutine />} />
    </Routes>,
    { route },
  )

// Reads answer from the cache, as they do offline; every write goes nowhere.
beforeEach(() => {
  localStorage.clear()
  useMutationQueueStore.setState({ pending: [] })
  useConnectionStore.setState({ online: true, reconnectCallbacks: [] })
  useConfirmationStore.setState({ confirmation: null, resolver: null })
  useToastStore.getState().dismiss()
  ;[...Object.values(routineClient), ...Object.values(exerciseClient)].forEach((client) =>
    vi.mocked(client).mockReset().mockRejectedValue(offline()),
  )
  vi.mocked(workoutClient.listWorkouts).mockReset().mockRejectedValue(offline())
  vi.mocked(routineClient.getRoutine).mockResolvedValue(
    create(GetRoutineResponseSchema, { routine: push }),
  )
  vi.mocked(routineClient.listRoutines).mockResolvedValue(
    create(ListRoutinesResponseSchema, { routines: [push] }),
  )
  vi.mocked(exerciseClient.listExercises).mockResolvedValue(
    create(ListExercisesResponseSchema, { exercises: push.exercises }),
  )
})

const rename = async (from: string, to: string) => {
  const field = await screen.findByDisplayValue(from)
  await userEvent.clear(field)
  await userEvent.type(field, to)
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
}

const deleteRoutine = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /Delete/ }))
  await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
  act(() => useConfirmationStore.getState().accept())
}

describe('routines without a connection', () => {
  test('keeps a new routine and lists it', async () => {
    render('/routines/create')
    await userEvent.click(await screen.findByRole('button', { name: /^Blank/ }))
    await userEvent.type(screen.getByLabelText('Routine name'), 'Upper body')
    await userEvent.click(screen.getByRole('button', { name: /Add exercise/ }))
    await userEvent.click(
      await within(await screen.findByRole('dialog')).findByRole('button', { name: /Bench press/ }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Create routine' }))

    expect(await screen.findByRole('heading', { name: 'Upper body' })).toBeInTheDocument()
    expect(toast()).toMatch(/^Routine saved on this device/)
    expect(queued()).toEqual(['CreateRoutine'])

    // Queued under the id the first attempt carried, so a lost reply is not a
    // second routine.
    const sent = vi.mocked(routineClient.createRoutine).mock.calls[0]?.[0]
    expect(queuedRoutine(sent?.id ?? '')?.exercises[0]?.name).toBe('Bench press')
  })

  test('keeps an edit, and shows it where the routine is read', async () => {
    render('/routines/push/edit')
    await rename('Push day', 'Push harder')

    await waitFor(() => expect(queued()).toEqual(['UpdateRoutine']))
    expect(toast()).toMatch(/^Changes saved on this device/)
    // Reopened, it is the edited one rather than the last answer cached.
    expect(await screen.findByRole('link', { name: /Edit exercises/ })).toBeInTheDocument()
    expect(queuedRoutine('push')?.name).toBe('Push harder')
  })

  test('keeps a new order', async () => {
    render('/routines/push')
    await screen.findByText('Bench press')

    act(() => sortable.reorder(0, 1))

    await waitFor(() => expect(queued()).toEqual(['UpdateExerciseOrder']))
    expect(queuedRoutine('push')?.exercises.map(({ id }) => id)).toEqual(['dips', 'bench'])
  })

  test('keeps a delete, and takes the routine off the list', async () => {
    render('/routines/push')
    await deleteRoutine()

    expect(await screen.findByText('No routines yet')).toBeInTheDocument()
    expect(queued()).toEqual(['DeleteRoutine'])
    expect(toast()).toMatch(/^Routine deleted on this device/)
  })

  test('says a routine deleted here is gone', async () => {
    render('/routines/push')
    await deleteRoutine()
    await waitFor(() => expect(queued()).toEqual(['DeleteRoutine']))
    vi.mocked(routineClient.getRoutine).mockClear()

    render('/routines/push')

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(routineClient.getRoutine).not.toHaveBeenCalled()
  })

  // Sent straight away, the edit would reach a server that has not been able
  // to store the change before it.
  test('queues behind a change the server is failing to take', async () => {
    render('/routines/push/edit')
    await rename('Push day', 'Push harder')
    await waitFor(() => expect(queued()).toEqual(['UpdateRoutine']))
    await userEvent.click(await screen.findByRole('link', { name: /Edit exercises/ }))

    vi.mocked(routineClient.updateRoutine)
      .mockReset()
      .mockRejectedValue(new ConnectError('fault', Code.Internal))
    await rename('Push harder', 'Push hardest')

    await waitFor(() => expect(queuedRoutine('push')?.name).toBe('Push hardest'))
    // The replay alone: the edit itself was not sent ahead of it.
    expect(routineClient.updateRoutine).toHaveBeenCalledTimes(1)
    expect(queued()).toEqual(['UpdateRoutine'])
  })

  test('leaves a refusal with the form rather than queueing it', async () => {
    vi.mocked(routineClient.updateRoutine).mockRejectedValue(
      new ConnectError('no', Code.InvalidArgument),
    )
    render('/routines/push/edit')
    await rename('Push day', 'Push harder')

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(queue()).toHaveLength(0)
  })
})
