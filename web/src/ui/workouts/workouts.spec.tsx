// @vitest-environment jsdom

import type { MessageInitShape } from '@bufbuild/protobuf'

import { create, toJson } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import Sortable from 'sortablejs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/requests')>()),
  consumeRequestNotFound: vi.fn(),
  getWorkout: vi.fn(),
  updateWorkout: vi.fn(),
  listWorkouts: vi.fn(),
}))

const haptics = vi.hoisted(() => ({ haptic: vi.fn() }))
vi.mock('@/native/haptics', () => haptics)

import * as requests from '@/http/requests'
import { GetDashboardResponseSchema, PlanSchema } from '@/proto/api/v1/routine_service_pb'
import { ExerciseMetric } from '@/proto/api/v1/shared_pb'
import {
  GetWorkoutResponseSchema,
  ListWorkoutsResponseSchema,
  UpdateWorkoutResponseSchema,
  WorkoutSchema,
} from '@/proto/api/v1/workout_service_pb'
import { usePageNavActionStore } from '@/stores/pageNavAction'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { useConfirmationStore } from '@/stores/confirmation'
import { useDashboardStore } from '@/stores/dashboard'
import { usePlanStore } from '@/stores/plans'
import { lowerKeyboard, raiseKeyboard, renderWithProviders } from '@/ui/testing'
import { EditWorkout } from './EditWorkout'
import { ViewWorkout } from './ViewWorkout'
import { WorkoutView } from './WorkoutView'

const mocked = {
  consumeRequestNotFound: vi.mocked(requests.consumeRequestNotFound),
  getWorkout: vi.mocked(requests.getWorkout),
  updateWorkout: vi.mocked(requests.updateWorkout),
  listWorkouts: vi.mocked(requests.listWorkouts),
}

const me = 'user-me'

// Spelled out rather than spread: `create` also accepts a built Workout, and a
// spread of a partial init matches that overload instead.
type WorkoutInit = MessageInitShape<typeof WorkoutSchema>

const workout = ({
  id = 'workout-1',
  name = 'Push day',
  finishedAt = '2026-08-14T11:00:00Z',
  intensity,
  exerciseSets,
  groups,
}: Pick<WorkoutInit, 'intensity' | 'exerciseSets' | 'groups'> & {
  id?: string
  name?: string
  finishedAt?: string
} = {}) =>
  create(WorkoutSchema, {
    id,
    name,
    user: { id: me, username: 'alex', name: 'Alex Morgan' },
    startedAt: timestampFromDate(new Date('2026-08-14T10:00:00Z')),
    finishedAt: timestampFromDate(new Date(finishedAt)),
    intensity,
    exerciseSets,
    groups,
  })

const withSets = () =>
  workout({
    exerciseSets: [
      {
        exercise: {
          id: 'bench',
          name: 'Bench press',
          metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS],
        },
        sets: [{ id: 'set-1', weight: 100, reps: 5 }],
      },
      {
        exercise: { id: 'row', name: 'Row', metrics: [ExerciseMetric.REPS] },
        sets: [{ id: 'set-2', reps: 8 }],
      },
    ],
  })

beforeEach(() => {
  Object.values(mocked).forEach((mock) => mock.mockReset())
  mocked.consumeRequestNotFound.mockReturnValue(false)
  mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: workout() }))
  mocked.updateWorkout.mockResolvedValue(create(UpdateWorkoutResponseSchema, {}))
  mocked.listWorkouts.mockResolvedValue(create(ListWorkoutsResponseSchema, {}))
  vi.spyOn(useDashboardStore.getState(), 'load').mockResolvedValue(undefined)
  vi.spyOn(usePlanStore.getState(), 'load').mockResolvedValue(undefined)
  useAuthStore.setState({ userId: me })
  useDashboardStore.setState({ dashboard: undefined, loading: false, failed: false })
  useToastStore.getState().dismiss()
  useConfirmationStore.setState({ confirmation: null, resolver: null })
  haptics.haptic.mockReset()
})

describe('ViewWorkout', () => {
  const render = () =>
    renderWithProviders(
      <Routes>
        <Route path="/workouts/:id" element={<ViewWorkout />} />
      </Routes>,
      { route: '/workouts/workout-1' },
    )

  test('shows the workout in full', async () => {
    mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: withSets() }))
    render()

    expect(await screen.findByRole('button', { name: /Bench press/ })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /Bench press/ })).toBeInTheDocument()
  })

  describe('straight after it was saved', () => {
    const withRecord = () =>
      workout({
        exerciseSets: [
          {
            exercise: {
              id: 'bench',
              name: 'Bench press',
              metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS],
            },
            sets: [{ id: 'set-1', weight: 100, reps: 5, metadata: { personalBest: true } }],
          },
        ],
      })

    const renderSaved = () =>
      renderWithProviders(
        <Routes>
          <Route path="/workouts/:id" element={<ViewWorkout />} />
        </Routes>,
        { route: { pathname: '/workouts/workout-1', state: { saved: true } } },
      )

    afterEach(() => {
      vi.useRealTimers()
    })

    test('celebrates a record in place of the saved toast', async () => {
      mocked.getWorkout.mockResolvedValue(
        create(GetWorkoutResponseSchema, { workout: withRecord() }),
      )
      renderSaved()

      expect(await screen.findByText('New PR', { selector: '[aria-live]' })).toBeInTheDocument()
      expect(screen.getByText('New personal record')).toBeInTheDocument()
      expect(useToastStore.getState().toast).toBeNull()
      expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith('personalBest')
    })

    test('lands on the workout once the celebration has played', async () => {
      mocked.getWorkout.mockResolvedValue(
        create(GetWorkoutResponseSchema, { workout: withRecord() }),
      )
      vi.useFakeTimers({ shouldAdvanceTime: true })
      renderSaved()
      await screen.findByText('New personal record')

      // The card is up before the effect that times it has run.
      await act(async () => {})
      act(() => void vi.advanceTimersByTime(2000))
      expect(screen.queryByText('New personal record')).not.toBeInTheDocument()
      expect(screen.getByRole('table', { name: /Bench press/ })).toBeInTheDocument()
    })

    test('reports a save without a record the way it always did', async () => {
      mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: withSets() }))
      renderSaved()

      expect(await screen.findByRole('table', { name: /Bench press/ })).toBeInTheDocument()
      expect(useToastStore.getState().toast?.message).toBe('Workout saved')
      expect(screen.queryByText('New personal record')).not.toBeInTheDocument()
      expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith('workoutSaved')
    })

    // The record was this save's news; opening the workout again is reading it.
    test('does not celebrate a workout opened again later', async () => {
      mocked.getWorkout.mockResolvedValue(
        create(GetWorkoutResponseSchema, { workout: withRecord() }),
      )
      render()

      expect(await screen.findByRole('table', { name: /Bench press/ })).toBeInTheDocument()
      expect(screen.queryByText('New personal record')).not.toBeInTheDocument()
      expect(useToastStore.getState().toast).toBeNull()
      expect(haptics.haptic).not.toHaveBeenCalled()
    })
  })

  test('offers a way back when the workout is gone', async () => {
    mocked.getWorkout.mockResolvedValue(undefined)
    mocked.consumeRequestNotFound.mockReturnValue(true)
    render()

    expect(await screen.findByText('Workout unavailable')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View workouts' })).toHaveAttribute('href', '/workout')
  })

  // Only the backend saying not-found means gone. A 500 used to read as one,
  // and the way back was the only thing on offer.
  test('offers a retry when the workout does not load', async () => {
    mocked.getWorkout.mockResolvedValue(undefined)
    render()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('Workout unavailable')).not.toBeInTheDocument()

    mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: withSets() }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('table', { name: /Bench press/ })).toBeInTheDocument()
  })
})

describe('EditWorkout', () => {
  const render = () =>
    renderWithProviders(
      <Routes>
        <Route path="/home" element={<p>home</p>} />
        <Route path="/workouts/:id" element={<p>workout</p>} />
        <Route path="/workouts/:id/edit" element={<EditWorkout />} />
      </Routes>,
      { route: '/workouts/workout-1/edit' },
    )

  beforeEach(() => {
    lowerKeyboard()
    mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: withSets() }))
  })

  // Cancel portals into the nav bar's action slot — the same spot
  // Notifications keeps Mark all read — which only a mounted bar publishes.
  test('offers the way back in the nav bar rather than beside the update', async () => {
    const slot = document.createElement('div')
    document.body.append(slot)
    usePageNavActionStore.setState({ container: slot })

    render()

    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeVisible()
    expect(slot.contains(screen.getByRole('link', { name: 'Cancel' }))).toBe(true)

    usePageNavActionStore.setState({ container: null })
    slot.remove()
  })

  // The same pinned footer as every other create and edit screen, and the only
  // thing in the app that stands down while the keyboard is up.
  test('pins its update above the tab bar', async () => {
    raiseKeyboard()
    render()

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument(),
    )
  })

  // The form is only mounted with the workout in hand, so a fetch that failed
  // left the screen pulsating with nothing to press.
  test('offers a retry when the workout does not load', async () => {
    mocked.getWorkout.mockResolvedValue(undefined)
    render()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')

    mocked.getWorkout.mockResolvedValue(create(GetWorkoutResponseSchema, { workout: withSets() }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByDisplayValue('100')).toBeInTheDocument()
  })

  // Refused here as well as by the API, so the form is never shown for one.
  test('will not edit someone else’s workout', async () => {
    useAuthStore.setState({ userId: 'someone-else' })
    render()

    // The refusal renders in place rather than toasting over a redirect.
    expect(
      await screen.findByText('You do not have permission to edit this workout'),
    ).toBeInTheDocument()
    expect(useToastStore.getState().toast).toBeNull()
  })

  test('opens with every set filled in', async () => {
    render()

    expect(await screen.findByDisplayValue('100')).toBeInTheDocument()
    expect(screen.getByDisplayValue('5')).toBeInTheDocument()
    expect(screen.getByDisplayValue('8')).toBeInTheDocument()
  })

  test('saves the edited sets', async () => {
    render()

    const weight = await screen.findByDisplayValue('100')
    await userEvent.clear(weight)
    await userEvent.type(weight, '110')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    const saved = mocked.updateWorkout.mock.calls[0]?.[0]
    expect(saved?.exerciseSets[0]?.sets[0]?.weight).toBe(110)
    expect(await screen.findByText('workout')).toBeInTheDocument()
  })

  // Counted by their remove controls: the editor renders the runner's table
  // now, where the row is a row rather than a block under a "SET 1" heading.
  test('adds and removes sets', async () => {
    render()

    await userEvent.click((await screen.findAllByRole('button', { name: 'Add set' }))[0])
    expect(screen.getAllByRole('button', { name: /^Remove set/ })).toHaveLength(3)

    await userEvent.click(screen.getAllByRole('button', { name: 'Remove set 2' })[0])
    expect(screen.getAllByRole('button', { name: /^Remove set/ })).toHaveLength(2)
  })

  // A row with a value in it makes the rest of its fields required, so the
  // browser holds this one before the form is ever submitted. What matters is
  // that nothing goes to the server behind it: this used to save the workout
  // with the half-filled row quietly removed.
  test('will not save a set that was started and never finished', async () => {
    render()

    await userEvent.click((await screen.findAllByRole('button', { name: 'Add set' }))[0])
    // Every field names its own row now, where the stacked block called each
    // one of them "Weight" and left a screen reader to count.
    await userEvent.type(screen.getByRole('textbox', { name: 'Bench press set 2 weight' }), '90')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(mocked.updateWorkout).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Bench press set 2 weight' })).toHaveValue('90')
  })

  // `required` is satisfied by any non-empty field, so 0 and 2.5 cleared the
  // browser's check and then failed the save's — which deleted the set and
  // said the workout was updated.
  test.each([
    ['zero', '0'],
    ['a fraction of a rep', '2.5'],
  ])('refuses a set corrected to %s rather than deleting it', async (_, entered) => {
    render()

    const reps = await screen.findByRole('textbox', { name: 'Bench press set 1 reps' })
    await userEvent.clear(reps)
    await userEvent.type(reps, entered)
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Complete 1 partial set')).toBeVisible()
    expect(mocked.updateWorkout).not.toHaveBeenCalled()
  })

  // An exercise whose sets were all dropped went with them, so correcting
  // Row's only set to 0 took the whole exercise off the workout.
  test('refuses rather than losing the exercise whose only set went to zero', async () => {
    render()

    const reps = await screen.findByRole('textbox', { name: 'Row set 1 reps' })
    await userEvent.clear(reps)
    await userEvent.type(reps, '0')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Complete 1 partial set')).toBeVisible()
    expect(mocked.updateWorkout).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Row' })).toBeVisible()
  })

  test('counts every partial set, not just the first', async () => {
    render()

    const bench = await screen.findByRole('textbox', { name: 'Bench press set 1 reps' })
    await userEvent.clear(bench)
    await userEvent.type(bench, '0')
    const row = screen.getByRole('textbox', { name: 'Row set 1 reps' })
    await userEvent.clear(row)
    await userEvent.type(row, '0')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByText('Complete 2 partial sets')).toBeVisible()
  })

  // The refusal is about this attempt, not the screen: fixing the set and
  // pressing save again clears it.
  test('saves once the partial set is completed', async () => {
    render()

    const reps = await screen.findByRole('textbox', { name: 'Bench press set 1 reps' })
    await userEvent.clear(reps)
    await userEvent.type(reps, '0')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Complete 1 partial set')).toBeVisible()

    await userEvent.clear(reps)
    await userEvent.type(reps, '6')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(screen.queryByText('Complete 1 partial set')).not.toBeInTheDocument()
    expect(mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets[0]?.sets[0]?.reps).toBe(6)
  })

  // A new row is empty, not the zero every proto scalar defaults to — so
  // adding one and thinking better of it is still free.
  test('adds an empty row, and drops it again when nothing is typed in', async () => {
    render()

    await userEvent.click((await screen.findAllByRole('button', { name: 'Add set' }))[0])
    expect(screen.getByRole('textbox', { name: 'Bench press set 2 reps' })).toHaveValue('')
    expect(screen.getByRole('textbox', { name: 'Bench press set 2 weight' })).toHaveValue('')

    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets[0]?.sets).toHaveLength(1)
  })

  // A new row starts with its measurements absent, and absent is nothing the
  // wire takes: encoded the way the transport encodes it, a set still carrying
  // `undefined` throws before the request ever leaves the browser.
  test('saves a new set that was filled in, as a message the wire encodes', async () => {
    render()

    await userEvent.click((await screen.findAllByRole('button', { name: 'Add set' }))[0])
    await userEvent.type(screen.getByRole('textbox', { name: 'Bench press set 2 weight' }), '90')
    await userEvent.type(screen.getByRole('textbox', { name: 'Bench press set 2 reps' }), '8')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    const saved = create(WorkoutSchema, mocked.updateWorkout.mock.calls[0]?.[0])
    expect(toJson(WorkoutSchema, saved)).toMatchObject({
      exerciseSets: [
        {
          sets: [
            { weight: 100, reps: 5 },
            { weight: 90, reps: 8 },
          ],
        },
        {},
      ],
    })
  })

  // Emptying every field is how a set is taken out by hand, next to the row's
  // own remove control. An exercise with nothing left in it still goes.
  test('drops a set whose every field was cleared', async () => {
    render()

    await userEvent.clear(await screen.findByRole('textbox', { name: 'Bench press set 1 weight' }))
    await userEvent.clear(screen.getByRole('textbox', { name: 'Bench press set 1 reps' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(
      mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets.map((set) => set.exercise?.id),
    ).toEqual(['row'])
  })

  // Logging a set is the app's most-used interaction, so correcting one is the
  // same table: the columns the runner logs into, with the previous session's
  // column carrying the way to take a set out instead.
  test('corrects a workout in the table the session was logged in', async () => {
    render()

    await screen.findByText('Bench press')
    expect(screen.getAllByText('Set').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Weight').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Reps').length).toBeGreaterThan(0)
    // There is no previous session to point at when correcting one.
    expect(screen.queryByText('Previous')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Remove set/ })[0]).toBeVisible()
  })

  // One handle per exercise, dragged or moved with the arrow keys — the same
  // control the routine builder and the plan builder use. It was a pair of
  // chevrons here, which was a third way of saying "this can move".
  test('reorders the exercises', async () => {
    render()

    ;(await screen.findByRole('button', { name: 'Reorder Row' })).focus()
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(
      mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets.map((set) => set.exercise?.id),
    ).toEqual(['row', 'bench'])
  })

  test('will not move the first exercise up or the last one down', async () => {
    render()

    ;(await screen.findByRole('button', { name: 'Reorder Bench press' })).focus()
    await userEvent.keyboard('{ArrowUp}')
    screen.getByRole('button', { name: 'Reorder Row' }).focus()
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(
      mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets.map((set) => set.exercise?.id),
    ).toEqual(['bench', 'row'])
  })

  // Dragging cannot move an exercise into another block, so one with nothing
  // in its own block to trade places with offers no handle.
  test('offers a handle only where a block has an order to change', async () => {
    const squat = { exercise: { id: 'squat', name: 'Squat' }, sets: [{ id: 'set-3', reps: 5 }] }
    mocked.getWorkout.mockResolvedValue(
      create(GetWorkoutResponseSchema, {
        workout: workout({
          exerciseSets: [squat, ...withSets().exerciseSets],
          groups: [
            { id: 'straight', exercises: [{ exercise: { id: 'squat' } }] },
            {
              id: 'circuit',
              exercises: [{ exercise: { id: 'bench' } }, { exercise: { id: 'row' } }],
            },
          ],
        }),
      }),
    )
    render()

    const handle = await screen.findByRole('button', { name: 'Reorder Bench press' })
    expect(screen.getByRole('button', { name: 'Reorder Row' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reorder Squat' })).not.toBeInTheDocument()

    handle.focus()
    await userEvent.keyboard('{ArrowUp}')
    screen.getByRole('button', { name: 'Reorder Row' }).focus()
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocked.updateWorkout).toHaveBeenCalled())
    expect(
      mocked.updateWorkout.mock.calls[0]?.[0]?.exerciseSets.map((set) => set.exercise?.id),
    ).toEqual(['squat', 'row', 'bench'])
  })

  // jsdom has no drag, so SortableJS is asked what it would allow.
  test('keeps a dragged exercise inside its block', async () => {
    const sortable = vi.spyOn(Sortable, 'create')
    const [bench, row] = withSets().exerciseSets
    const squat = { exercise: { id: 'squat', name: 'Squat' }, sets: [{ id: 'set-3', reps: 5 }] }
    const press = { exercise: { id: 'press', name: 'Press' }, sets: [{ id: 'set-4', reps: 5 }] }
    mocked.getWorkout.mockResolvedValue(
      create(GetWorkoutResponseSchema, {
        workout: workout({
          exerciseSets: [squat, press, bench, row].filter((set) => set !== undefined),
          groups: [
            {
              id: 'first',
              exercises: [{ exercise: squat.exercise }, { exercise: press.exercise }],
            },
            {
              id: 'second',
              exercises: [{ exercise: { id: 'bench' } }, { exercise: { id: 'row' } }],
            },
          ],
        }),
      }),
    )
    render()

    const rowOf = async (name: string) =>
      (await screen.findByRole('button', { name: `Reorder ${name}` })).closest('li')
    const dragged = await rowOf('Squat')
    await waitFor(() => expect(sortable).toHaveBeenCalled())
    const { onMove } = sortable.mock.calls.at(-1)?.[1] as unknown as {
      onMove: (move: { dragged: Element | null; related: Element | null }) => boolean
    }
    const allows = async (name: string) => onMove({ dragged, related: await rowOf(name) })

    expect(await allows('Press')).toBe(true)
    expect(await allows('Bench press')).toBe(false)
  })
})

describe('WorkoutView', () => {
  const render = () => renderWithProviders(<WorkoutView />, { route: '/workout' })

  const history = (workouts: ReturnType<typeof workout>[]) =>
    mocked.listWorkouts.mockResolvedValue(create(ListWorkoutsResponseSchema, { workouts }))

  test('always offers a quick workout', async () => {
    render()

    expect(await screen.findByRole('link', { name: /Quick workout/ })).toHaveAttribute(
      'href',
      '/workouts/quick',
    )
  })

  test('leads with the next routine when there is one', async () => {
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, {
        nextRoutine: { id: 'push', name: 'Push day', exercises: [{ id: 'bench' }] },
      }),
    })
    render()

    expect(await screen.findByRole('heading', { name: 'Push day' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Start routine/ })).toHaveAttribute(
      'href',
      '/workouts/routine/push',
    )
  })

  test('carries the plan through to the workout it starts', async () => {
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, {
        nextRoutine: { id: 'push', name: 'Push day', exercises: [{ id: 'bench' }] },
        activePlan: { id: 'plan-1', name: 'PPL', routines: [{ id: 'push' }, { id: 'pull' }] },
      }),
    })
    render()

    expect(await screen.findByRole('link', { name: /Start routine/ })).toHaveAttribute(
      'href',
      '/workouts/routine/push?plan_id=plan-1',
    )
  })

  // Skipping moves a plan on, so it is only offered when a plan is running.
  test('offers to skip only under a plan', async () => {
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, {
        nextRoutine: { id: 'push', name: 'Push day', exercises: [{ id: 'bench' }] },
      }),
    })
    const { unmount } = render()

    await screen.findByRole('heading', { name: 'Push day' })
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument()
    unmount()

    const skip = vi
      .spyOn(usePlanStore.getState(), 'skip')
      .mockResolvedValue(create(PlanSchema, { id: 'plan-1' }))
    useDashboardStore.setState({
      dashboard: create(GetDashboardResponseSchema, {
        nextRoutine: { id: 'push', name: 'Push day', exercises: [{ id: 'bench' }] },
        activePlan: { id: 'plan-1', name: 'PPL', routines: [{ id: 'push' }] },
      }),
    })
    render()

    await userEvent.click(await screen.findByRole('button', { name: /Skip/ }))
    await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
    useConfirmationStore.getState().accept()

    await waitFor(() => expect(skip).toHaveBeenCalledWith('plan-1'))
  })

  test('sends the reader to plans when nothing is queued', async () => {
    useDashboardStore.setState({ dashboard: create(GetDashboardResponseSchema, {}) })
    render()

    expect(await screen.findByText('No workout selected')).toBeInTheDocument()
  })

  // "No workout selected" is a claim about the account, and a dashboard that
  // has not arrived yet cannot back it: the home tab waits, so this one does.
  test('waits for the dashboard before saying nothing is queued', async () => {
    useDashboardStore.setState({ dashboard: undefined, loading: true })
    render()

    await screen.findByRole('link', { name: /Quick workout/ })
    expect(screen.queryByText('No workout selected')).not.toBeInTheDocument()
  })

  // Someone with a routine queued opened this tab offline and was told to go
  // and choose one.
  test('says the dashboard failed rather than that nothing is queued', async () => {
    const load = vi.spyOn(useDashboardStore.getState(), 'load').mockResolvedValue(undefined)
    useDashboardStore.setState({ dashboard: undefined, failed: true })
    render()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('No workout selected')).not.toBeInTheDocument()

    load.mockClear()
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))

    expect(load).toHaveBeenCalled()
  })

  test('lists previous workouts with their headline stats', async () => {
    history([workout({ intensity: 4200 })])
    render()

    const row = await screen.findByRole('link', { name: /Push day/ })
    expect(row).toHaveAttribute('href', '/workouts/workout-1')
    expect(row).toHaveTextContent('4,200 kg')
    // Duration was "60 min" on nearly every row; it lives on the detail view.
    expect(row).not.toHaveTextContent('min')
  })

  // A heading drops the year while it is the current one, so the clock is
  // held at the year these sessions were trained in.
  describe('grouped by month', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.setSystemTime(new Date('2026-09-08T12:00:00Z'))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    // The history is an unbroken run of rows otherwise, with nothing in it to
    // say where one month of training ended and the next began.
    test('breaks the history into a card per month', async () => {
      history([
        workout({ id: 'w1', name: 'Push day', finishedAt: '2026-08-28T11:00:00Z' }),
        workout({ id: 'w2', name: 'Pull day', finishedAt: '2026-08-02T11:00:00Z' }),
        workout({ id: 'w3', name: 'Leg day', finishedAt: '2026-07-30T11:00:00Z' }),
      ])
      render()

      const august = await screen.findByRole('list', { name: /^August/ })
      expect(
        within(august)
          .getAllByRole('link')
          .map((row) => row.textContent),
      ).toEqual([expect.stringContaining('Push day'), expect.stringContaining('Pull day')])

      const july = screen.getByRole('list', { name: /^July/ })
      expect(within(july).getAllByRole('link')).toHaveLength(1)
    })

    test('heads each month with what it holds', async () => {
      history([
        workout({ id: 'w1', finishedAt: '2026-08-28T11:00:00Z', intensity: 1800 }),
        workout({ id: 'w2', finishedAt: '2026-08-02T11:00:00Z', intensity: 1200 }),
      ])
      render()

      expect(
        await screen.findByRole('list', { name: 'August · 2 workouts · 3,000 kg' }),
      ).toBeVisible()
    })

    // A month trained entirely on runs has no volume to state, and "0 kg" reads
    // as a session that lifted nothing rather than as one that never lifted.
    test('states no volume for a month that lifted none', async () => {
      history([workout({ id: 'w1', finishedAt: '2026-08-28T11:00:00Z' })])
      render()

      expect(await screen.findByRole('list', { name: 'August · 1 workout' })).toBeVisible()
    })
  })

  test('says so when there is no history yet', async () => {
    render()

    expect(await screen.findByText('Your completed workouts will appear here.')).toBeInTheDocument()
  })

  test('offers a retry when the history could not be loaded', async () => {
    mocked.listWorkouts.mockResolvedValueOnce(undefined)
    render()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Workout history could not be loaded.')

    history([workout()])
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('link', { name: /Push day/ })).toBeInTheDocument()
  })
})
