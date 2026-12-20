// @vitest-environment jsdom

import type { MessageInitShape } from '@bufbuild/protobuf'

import { create } from '@bufbuild/protobuf'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DateTime } from 'luxon'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/requests')>()),
  listExercises: vi.fn(),
}))

import * as requests from '@/http/requests'
import {
  CreateExerciseRequestSchema,
  ExerciseService,
  ListExercisesResponseSchema,
} from '@/proto/api/v1/exercise_service_pb'
import { ExerciseMetric } from '@/proto/api/v1/shared_pb'
import { useActivityStore } from '@/stores/activity'
import { useMutationQueueStore } from '@/stores/mutationQueue'
import { renderWithProviders } from '@/ui/testing'
import { ListExercises } from './ListExercises'

const listExercises = vi.mocked(requests.listExercises)

type ExerciseInit = NonNullable<
  MessageInitShape<typeof ListExercisesResponseSchema>['exercises']
>[number]

const page = (exercises: ExerciseInit[], nextPageToken = new Uint8Array(0)) =>
  create(ListExercisesResponseSchema, { exercises, pagination: { nextPageToken } })

const bench: ExerciseInit = {
  id: 'bench',
  name: 'Bench press',
  tags: ['Chest', 'Push'],
  metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS],
}
const run: ExerciseInit = {
  id: 'run',
  name: 'Treadmill run',
  tags: [],
  metrics: [ExerciseMetric.DISTANCE, ExerciseMetric.TIME],
}

const second = new Uint8Array([1])

const daysAgo = (days: number) => DateTime.now().minus({ days }).toISO() ?? ''

const render = () => renderWithProviders(<ListExercises />, { route: '/exercises' })

const groupNamed = (label: string) =>
  screen.getByRole('heading', { name: label, level: 2 }).parentElement!

describe('ListExercises', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-08-14T12:00:00Z'))
    listExercises.mockReset()
    // The server matches a name the way ListExercisesWithName does.
    listExercises.mockImplementation((_token, name = '') =>
      Promise.resolve(
        page([bench, run].filter((e) => e.name!.toLowerCase().includes(name.toLowerCase()))),
      ),
    )
    vi.spyOn(useActivityStore.getState(), 'load').mockResolvedValue(undefined)
    useActivityStore.setState({ exerciseLastPerformed: {}, loaded: true, failed: false })
    useMutationQueueStore.setState({ pending: [] })
  })

  // Created in a gym with no signal, the movement is in the library from the
  // moment it is filed rather than from the moment the queue flushes.
  test('lists an exercise still waiting to reach the backend', async () => {
    useMutationQueueStore
      .getState()
      .enqueue(
        ExerciseService.method.createExercise,
        create(CreateExerciseRequestSchema, { id: 'sled', name: 'Sled push' }),
      )
    render()

    expect(await screen.findByText('Sled push')).toBeInTheDocument()
    // Its page asks the backend for an exercise the backend does not have yet.
    expect(screen.queryByRole('link', { name: /Sled push/ })).not.toBeInTheDocument()
  })

  // The queue lets go of the create once the backend has it, before the page
  // fetched on mount does; the row must not blink out in between.
  test('keeps listing an exercise once it has synced', async () => {
    useMutationQueueStore
      .getState()
      .enqueue(
        ExerciseService.method.createExercise,
        create(CreateExerciseRequestSchema, { id: 'sled', name: 'Sled push' }),
      )
    render()
    await screen.findByText('Sled push')

    act(() => {
      useMutationQueueStore.setState({ pending: [] })
    })

    expect(await screen.findByRole('link', { name: /Sled push/ })).toBeInTheDocument()
  })

  // A library that will not load is an error page, but not while this device
  // holds exercises of its own to show.
  test('shows what is queued rather than an error when the library will not load', async () => {
    listExercises.mockResolvedValue(undefined)
    useMutationQueueStore
      .getState()
      .enqueue(
        ExerciseService.method.createExercise,
        create(CreateExerciseRequestSchema, { id: 'sled', name: 'Sled push' }),
      )
    render()

    expect(await screen.findByText('Sled push')).toBeInTheDocument()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('lists each exercise, linked to itself', async () => {
    render()

    expect(await screen.findByRole('link', { name: /Bench press/ })).toHaveAttribute(
      'href',
      '/exercises/bench',
    )
  })

  // The row's meta line says how the exercise is tracked, then where it bites.
  test('says how each exercise is tracked and what it works', async () => {
    render()

    expect(await screen.findByText('Weight × Reps · Chest, Push')).toBeInTheDocument()
    expect(screen.getByText('Distance × Time')).toBeInTheDocument()
  })

  test('groups by when each was last trained', async () => {
    useActivityStore.setState({
      exerciseLastPerformed: { bench: daysAgo(0), run: daysAgo(200) },
    })
    render()

    await screen.findByRole('link', { name: /Bench press/ })
    expect(
      within(groupNamed('Today')).getByRole('link', { name: /Bench press/ }),
    ).toBeInTheDocument()
    expect(
      within(groupNamed('Older than a month')).getByRole('link', { name: /Treadmill run/ }),
    ).toBeInTheDocument()
  })

  describe('search', () => {
    test('matches on the name', async () => {
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'tread')

      expect(screen.getByRole('link', { name: /Treadmill run/ })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /Bench press/ })).not.toBeInTheDocument()
    })

    test('matches on a tag too', async () => {
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'chest')

      expect(screen.getByRole('link', { name: /Bench press/ })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /Treadmill run/ })).not.toBeInTheDocument()
    })

    // Offering "create an exercise" for a search that found nothing would name
    // it after the query, which is not what the reader asked for.
    test('offers no create action when a search comes up empty', async () => {
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'zzz')

      expect(screen.getByText('No matching exercises')).toBeInTheDocument()
      // Only the header's, not one inside the empty state.
      expect(screen.getAllByRole('link', { name: /New exercise/ })).toHaveLength(1)
    })

    // The library arrives newest first, so the oldest staples are the ones a
    // search of the loaded pages alone would never find.
    test('asks the server for a name the loaded pages lack', async () => {
      const squat: ExerciseInit = { id: 'squat', name: 'Back squat', tags: [], metrics: [] }
      listExercises.mockImplementation((_token, name = '') =>
        Promise.resolve(name ? page(name === 'squat' ? [squat] : []) : page([bench], second)),
      )
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'squat')

      expect(await screen.findByRole('link', { name: /Back squat/ })).toHaveAttribute(
        'href',
        '/exercises/squat',
      )
      expect(listExercises).toHaveBeenLastCalledWith(new Uint8Array(0), 'squat')
      expect(screen.queryByRole('link', { name: /Bench press/ })).not.toBeInTheDocument()
    })

    // The server matches names only, so a tag on an unloaded page is still
    // reached by paging the library in.
    test('still offers the next page when nothing loaded matches', async () => {
      listExercises.mockImplementation((token, name = '') =>
        Promise.resolve(
          name
            ? page([])
            : token.length
              ? page([{ ...run, tags: ['Cardio'] }])
              : page([bench], second),
        ),
      )
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'cardio')

      expect(await screen.findByText('No matching exercises')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Load more exercises' }))

      expect(await screen.findByRole('link', { name: /Treadmill run/ })).toBeInTheDocument()
      expect(screen.queryByText('No matching exercises')).not.toBeInTheDocument()
    })

    // A slow answer for an earlier query must not land under a later one.
    test('keeps only the latest query’s server matches', async () => {
      const squat: ExerciseInit = { id: 'squat', name: 'Back squat', tags: [], metrics: [] }
      listExercises.mockImplementation((_token, name = '') =>
        Promise.resolve(
          name ? page(name.startsWith('squat') ? [squat] : []) : page([bench], second),
        ),
      )
      render()

      await screen.findByRole('link', { name: /Bench press/ })
      await userEvent.type(screen.getByRole('searchbox'), 'squat')
      await screen.findByRole('link', { name: /Back squat/ })
      await userEvent.clear(screen.getByRole('searchbox'))
      await userEvent.type(screen.getByRole('searchbox'), 'bench')

      expect(await screen.findByRole('link', { name: /Bench press/ })).toBeInTheDocument()
      await waitFor(() =>
        expect(listExercises).toHaveBeenLastCalledWith(new Uint8Array(0), 'bench'),
      )
      expect(screen.queryByRole('link', { name: /Back squat/ })).not.toBeInTheDocument()
    })
  })

  test('asks for a first exercise when the library is empty', async () => {
    listExercises.mockResolvedValue(page([]))
    render()

    expect(await screen.findByText('No exercises yet')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /New exercise/ })[0]).toHaveAttribute(
      'href',
      '/exercises/create',
    )
  })

  // "No exercises yet" for a library that never arrived invites the reader to
  // recreate a library they already have.
  test('says the library failed rather than that it is empty', async () => {
    listExercises.mockResolvedValue(undefined)
    render()

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('No exercises yet')).not.toBeInTheDocument()

    listExercises.mockResolvedValue(page([bench]))
    await userEvent.click(within(failure).getByRole('button'))

    expect(await screen.findByRole('link', { name: /Bench press/ })).toBeInTheDocument()
  })

  test('loads another page on request', async () => {
    listExercises.mockResolvedValueOnce(page([bench], second)).mockResolvedValue(page([run]))
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Load more exercises' }))

    await waitFor(() => expect(listExercises).toHaveBeenLastCalledWith(second))
    expect(await screen.findByRole('link', { name: /Treadmill run/ })).toBeInTheDocument()
  })

  test('stops offering more once the last page has landed', async () => {
    render()

    await screen.findByRole('link', { name: /Bench press/ })
    expect(screen.queryByRole('button', { name: 'Load more exercises' })).not.toBeInTheDocument()
  })
})
