// @vitest-environment jsdom

import type { MessageInitShape } from '@bufbuild/protobuf'

import { create } from '@bufbuild/protobuf'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/requests')>()),
  deleteWorkout: vi.fn(),
  likeWorkout: vi.fn(),
  postWorkoutComment: vi.fn(),
  unlikeWorkout: vi.fn(),
}))

import * as requests from '@/http/requests'
import {
  ExerciseMetric,
  RoutineGroupMode,
  RoutineGroupRole,
  WeightUnit,
} from '@/proto/api/v1/shared_pb'
import {
  DeleteWorkoutResponseSchema,
  LikeWorkoutResponseSchema,
  PostCommentResponseSchema,
  UnlikeWorkoutResponseSchema,
  WorkoutSchema,
} from '@/proto/api/v1/workout_service_pb'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { useConfirmationStore } from '@/stores/confirmation'
import { usePreferencesStore } from '@/stores/preferences'
import { usePageNavActionStore } from '@/stores/pageNavAction'
import { renderWithProviders } from '@/ui/testing'
import { CardWorkout } from './CardWorkout'

const mocked = {
  deleteWorkout: vi.mocked(requests.deleteWorkout),
  likeWorkout: vi.mocked(requests.likeWorkout),
  postWorkoutComment: vi.mocked(requests.postWorkoutComment),
  unlikeWorkout: vi.mocked(requests.unlikeWorkout),
}

const ownerId = 'user-owner'

type WorkoutInit = MessageInitShape<typeof WorkoutSchema>

// Spelled out rather than spread over a base: `create` also accepts a built
// Workout, and a spread of two partial inits matches that overload instead.
const workout = ({
  exerciseSets,
  comments,
  groups,
  likeCount,
  likedByViewer,
}: Pick<
  WorkoutInit,
  'exerciseSets' | 'comments' | 'groups' | 'likeCount' | 'likedByViewer'
> = {}) =>
  create(WorkoutSchema, {
    id: 'workout-1',
    name: 'Push Day',
    intensity: 4200,
    user: { id: ownerId, name: 'Alice Lifter', username: 'alice' },
    exerciseSets,
    comments,
    groups,
    likeCount,
    likedByViewer,
  })

const withSets = () =>
  workout({
    exerciseSets: [
      {
        exercise: {
          id: 'exercise-1',
          name: 'Bench press',
          metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS],
        },
        sets: [
          { id: 'set-1', weight: 100, reps: 5, metadata: { personalBest: true } },
          { id: 'set-2', weight: 90, reps: 8 },
        ],
      },
    ],
  })

// The two shapes the row's counts read differently for: sets spread one apiece
// over several exercises, and a session that is one set of one exercise.
const spread = () =>
  workout({
    exerciseSets: [
      { exercise: { id: 'exercise-1', name: 'Bench press' }, sets: [{ id: 'set-1', reps: 5 }] },
      { exercise: { id: 'exercise-2', name: 'Squat' }, sets: [{ id: 'set-2', reps: 5 }] },
    ],
  })

const single = () =>
  workout({
    exerciseSets: [
      { exercise: { id: 'exercise-1', name: 'Bench press' }, sets: [{ id: 'set-1', reps: 5 }] },
    ],
  })

// A session with ground covered and nothing lifted, which is what the row's
// zero-hiding is for. The clock is optional: only the summary's own reading of
// duration against set time needs one.
const ran = (clock: Pick<WorkoutInit, 'startedAt' | 'finishedAt'> = {}) =>
  create(WorkoutSchema, {
    ...clock,
    id: 'workout-2',
    name: 'Intervals',
    intensity: 0,
    user: { id: ownerId, name: 'Alice Lifter', username: 'alice' },
    exerciseSets: [
      {
        exercise: {
          id: 'exercise-run',
          name: 'Run',
          metrics: [ExerciseMetric.DISTANCE, ExerciseMetric.TIME],
        },
        sets: [
          { id: 'set-1', distance: 2.6, durationSeconds: 600 },
          { id: 'set-2', distance: 2.6, durationSeconds: 600 },
        ],
      },
    ],
  })

// A session with a route saved on it: two intervals walked around a corner,
// which is what the feed row draws its thumbnail from.
const recorded = () =>
  create(WorkoutSchema, {
    id: 'workout-3',
    name: 'Walk/Run Intervals',
    user: { id: ownerId, name: 'Alice Lifter', username: 'alice' },
    recordingJson: JSON.stringify({
      version: 1,
      startedAt: 1000,
      endedAt: 9000,
      interrupted: false,
      pauses: [],
      phases: ['walk', 'run'].map((name) => ({
        exerciseId: name,
        stationKey: name,
        name,
        round: 1,
        durationSeconds: 4,
        instruction: name,
      })),
      points: Array.from({ length: 9 }, (_, index) => ({
        timestamp: 1000 + index * 1000,
        latitude: 51 + index * 0.00003,
        longitude: index * 0.0001,
        accuracy: 3,
      })),
    }),
  })

const lift = (id: string, name: string) => ({
  id,
  name,
  metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS],
})

// A warm-up worked straight through, then a circuit taken twice round.
const withBlocks = () =>
  workout({
    exerciseSets: [
      { exercise: lift('exercise-1', 'Bench press'), sets: [{ weight: 40, reps: 10 }] },
      {
        exercise: lift('exercise-2', 'Squat'),
        sets: [
          { weight: 90, reps: 5 },
          { weight: 95, reps: 5 },
        ],
      },
    ],
    groups: [
      {
        id: 'group-warmup',
        mode: RoutineGroupMode.STRAIGHT,
        exercises: [
          { exercise: lift('exercise-1', 'Bench press'), sets: [{ weight: 40, reps: 10 }] },
        ],
      },
      {
        id: 'group-circuit',
        mode: RoutineGroupMode.CIRCUIT,
        rounds: 2,
        exercises: [
          {
            exercise: lift('exercise-2', 'Squat'),
            sets: [
              { weight: 90, reps: 5 },
              { weight: 95, reps: 5 },
            ],
          },
        ],
      },
    ],
  })

// The same session, with the blocks named as the athlete named them.
const withNamedBlocks = () =>
  workout({
    exerciseSets: [
      { exercise: lift('exercise-1', 'Bench press'), sets: [{ weight: 40, reps: 10 }] },
      { exercise: lift('exercise-2', 'Squat'), sets: [{ weight: 90, reps: 5 }] },
    ],
    groups: [
      {
        id: 'group-warmup',
        mode: RoutineGroupMode.STRAIGHT,
        title: 'Warm-up',
        exercises: [
          { exercise: lift('exercise-1', 'Bench press'), sets: [{ weight: 40, reps: 10 }] },
        ],
      },
      {
        id: 'group-main',
        mode: RoutineGroupMode.STRAIGHT,
        exercises: [{ exercise: lift('exercise-2', 'Squat'), sets: [{ weight: 90, reps: 5 }] }],
      },
    ],
  })

// A walk-run: the parts of an interval session, none of them named.
const withIntervalBlocks = () =>
  workout({
    exerciseSets: [
      { exercise: lift('exercise-1', 'Walk'), sets: [{ weight: 0, reps: 1 }] },
      { exercise: lift('exercise-2', 'Run'), sets: [{ weight: 0, reps: 1 }] },
    ],
    groups: [
      {
        id: 'group-warmup',
        mode: RoutineGroupMode.STRAIGHT,
        role: RoutineGroupRole.WARMUP,
        exercises: [{ exercise: lift('exercise-1', 'Walk'), sets: [{ weight: 0, reps: 1 }] }],
      },
      {
        id: 'group-repeat',
        mode: RoutineGroupMode.STRAIGHT,
        role: RoutineGroupRole.REPEAT,
        rounds: 3,
        exercises: [{ exercise: lift('exercise-2', 'Run'), sets: [{ weight: 0, reps: 1 }] }],
      },
    ],
  })

const render = (element: React.ReactElement) =>
  renderWithProviders(
    <Routes>
      <Route path="/home" element={<p>home</p>} />
      <Route path="*" element={element} />
    </Routes>,
    { route: '/workouts/workout-1' },
  )

const deleteViaMenu = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Workout actions' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete workout' }))
  await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
  useConfirmationStore.getState().accept()
}

describe('CardWorkout', () => {
  beforeEach(() => {
    Object.values(mocked).forEach((mock) => mock.mockReset())
    mocked.deleteWorkout.mockResolvedValue(create(DeleteWorkoutResponseSchema, {}))
    mocked.likeWorkout.mockResolvedValue(create(LikeWorkoutResponseSchema, {}))
    mocked.unlikeWorkout.mockResolvedValue(create(UnlikeWorkoutResponseSchema, {}))
    useAuthStore.setState({ userId: ownerId })
    useToastStore.getState().dismiss()
    useConfirmationStore.setState({ confirmation: null, resolver: null })
    usePreferencesStore.setState({ weightUnit: WeightUnit.KILOGRAMS })

    // The full workout portals its menu into the nav bar's action slot.
    const slot = document.createElement('div')
    document.body.append(slot)
    usePageNavActionStore.setState({ container: slot })
  })

  describe('as a feed card', () => {
    test('is one link to the workout it summarises', () => {
      render(<CardWorkout compact workout={workout()} />)

      expect(screen.getByRole('link', { name: 'View Push Day workout details' })).toHaveAttribute(
        'href',
        '/workouts/workout-1',
      )
    })

    // The session and the account share the title row; the numbers get the
    // line under it. The 2x2 grid cost around 340px a card, so a phone showed
    // one and a half of them.
    test('names the session and the account on one row', () => {
      render(<CardWorkout compact workout={withSets()} />)

      const title = screen.getByRole('heading', { name: 'Push Day' }).closest('div')
      expect(within(title!).getByRole('link', { name: '@alice' })).toBeInTheDocument()
    })

    test('carries the numbers on the line under it', () => {
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.getByText(/4,200 kg/)).toHaveTextContent(/2 sets/)
    })

    test("reads the volume in the athlete's unit", () => {
      usePreferencesStore.setState({ weightUnit: WeightUnit.POUNDS })
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.getByText(/9,259 lbs/)).toHaveTextContent(/2 sets/)
    })

    // Twenty sets across three exercises and twenty across ten are different
    // sessions, and the row read the same for both.
    test('counts the exercises the sets were spread over', () => {
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.getByText(/4,200 kg/)).toHaveTextContent('1 exercise · 2 sets')
    })

    // Neither count says anything about the other's plural: one exercise can
    // carry ten sets, and ten exercises one apiece.
    test('plurals the two counts apart', () => {
      render(<CardWorkout compact workout={spread()} />)
      expect(screen.getByText(/2 exercises/)).toHaveTextContent('2 exercises · 2 sets')

      render(<CardWorkout compact workout={single()} />)
      expect(screen.getByText(/1 exercise ·/)).toHaveTextContent('1 exercise · 1 set')
    })

    test('counts the ground a session covered', () => {
      render(<CardWorkout compact workout={ran()} />)

      expect(screen.getByText(/5.2 km/)).toHaveTextContent(/2 sets/)
    })

    // A run is recognised by its shape long before it is read as its numbers,
    // and the map that carries the shape is a page away.
    test('pictures the route a recorded session followed', () => {
      const { container } = render(<CardWorkout compact workout={recorded()} />)

      const lines = container.querySelectorAll('polyline')
      expect(lines).toHaveLength(2)
      expect(lines[0].style.stroke).toBe('var(--color-route-1)')
      expect(lines[1].style.stroke).toBe('var(--color-route-2)')
    })

    // The shape says more about the session than the author's initials do, and
    // the handle beside it already names the author.
    test('gives the route the tile the initials would have held', () => {
      render(<CardWorkout compact workout={recorded()} />)

      expect(screen.queryByText('AL')).not.toBeInTheDocument()
    })

    // The tile is the avatar's own 44px, so a feed of lifts is the height it
    // has always been.
    test('draws no tile for a session that recorded nothing', () => {
      const { container } = render(<CardWorkout compact workout={withSets()} />)

      expect(container.querySelector('polyline')).toBeNull()
      expect(screen.getByText('AL')).toBeInTheDocument()
    })

    // Every fix rejected leaves nothing to draw, and a row with no tile at all
    // sits its copy where no other row's does.
    test('keeps the initials when a recorded session has no shape to show', () => {
      const empty = recorded()
      empty.recordingJson = JSON.stringify({
        ...JSON.parse(empty.recordingJson),
        points: [],
      })

      const { container } = render(<CardWorkout compact workout={empty} />)

      expect(container.querySelector('polyline')).toBeNull()
      expect(screen.getByText('AL')).toBeInTheDocument()
    })

    // A row said "0 kg" for every run and would now say "0 km" for every
    // lift: a unit the session never trained in is a unit it has nothing to
    // report in.
    test('leaves out a unit the session logged nothing in', () => {
      render(<CardWorkout compact workout={ran()} />)
      expect(screen.getByText(/5.2 km/)).not.toHaveTextContent('kg')

      render(<CardWorkout compact workout={withSets()} />)
      expect(screen.getByText(/4,200 kg/)).not.toHaveTextContent('km')
    })

    // PRS repeated the badge beside the title, and DURATION was 60 min on
    // nearly every card in a seeded year.
    test('leaves the record count and the duration off the row', () => {
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.queryByText('Sets logged')).not.toBeInTheDocument()
      expect(screen.queryByText('Duration')).not.toBeInTheDocument()
      expect(screen.queryByText('Personal records')).not.toBeInTheDocument()
    })

    // The tint on a new row says nothing to a screen reader, so the row says
    // it in words.
    test('says it is new, in words, while it has not been seen', () => {
      render(<CardWorkout compact unseen workout={workout()} />)

      expect(screen.getByText('New workout')).toBeInTheDocument()
    })

    test('says nothing about newness once it has been seen', () => {
      render(<CardWorkout compact workout={workout()} />)

      expect(screen.queryByText('New workout')).not.toBeInTheDocument()
    })

    test('flags a session that set a personal best', () => {
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.getByText('PR')).toBeInTheDocument()
    })

    test('says nothing about records when there were none', () => {
      render(<CardWorkout compact workout={workout()} />)

      expect(screen.queryByText(/\bPR\b/)).not.toBeInTheDocument()
    })

    // Every card opens the workout, your own included: editing and deleting
    // live in the nav bar once it is open, so the row stays one tap with one
    // meaning.
    test('offers no menu of its own, on anybody’s workout', () => {
      useAuthStore.setState({ userId: 'user-1' })
      render(<CardWorkout compact workout={workout()} />)

      expect(screen.queryByRole('button', { name: 'Workout actions' })).not.toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'View Push Day workout details' }),
      ).toBeInTheDocument()
    })

    // The whole row is one link to the workout, and a control inside it is
    // reached by tapping past that link. Repping happens where the session is
    // read.
    test('offers no rep control on the row', () => {
      render(<CardWorkout compact workout={workout({ likeCount: 2 })} />)

      expect(screen.queryByRole('button', { name: /rep/i })).not.toBeInTheDocument()
    })

    test('leaves out the exercises and the comments', () => {
      render(<CardWorkout compact workout={withSets()} />)

      expect(screen.queryByRole('table')).not.toBeInTheDocument()
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    })
  })

  describe('as the full workout', () => {
    // "Distance" and "Time" also head the columns of a set table, so the
    // summary's own figures are the ones inside its list.
    const summaryMetric = (label: string) =>
      screen
        .queryAllByText(label)
        .map((node) => node.closest('li'))
        .find(Boolean)

    // The unit is its own element so it can be set quieter than the figure it
    // follows, which is the whole reason the summary reads as numbers now.
    test('sets each figure beside the unit it was measured in', () => {
      render(<CardWorkout compact={false} workout={ran()} />)

      const distance = summaryMetric('Distance')
      expect(within(distance!).getByText('5.2')).toBeVisible()
      expect(within(distance!).getByText('km')).toBeVisible()
    })

    test("states the total volume in the athlete's unit", () => {
      usePreferencesStore.setState({ weightUnit: WeightUnit.POUNDS })
      render(<CardWorkout compact={false} workout={withSets()} />)

      const volume = summaryMetric('Total volume')
      expect(within(volume!).getByText('9,259')).toBeVisible()
      expect(within(volume!).getByText('lbs')).toBeVisible()
    })

    // Both read "20 min" on a session logged straight through, and a reader
    // asked to tell two identical numbers apart concludes one of them is wrong.
    test('drops the set time when it only repeats the session’s duration', () => {
      const clocked = ran({ startedAt: { seconds: 1000n }, finishedAt: { seconds: 2200n } })
      render(<CardWorkout compact={false} workout={clocked} />)

      expect(summaryMetric('Duration')).toBeVisible()
      expect(summaryMetric('Time')).toBeUndefined()
    })

    test('keeps the set time when it measures something else', () => {
      const rested = ran({ startedAt: { seconds: 1000n }, finishedAt: { seconds: 4600n } })
      render(<CardWorkout compact={false} workout={rested} />)

      expect(within(summaryMetric('Time')!).getByText('20 min')).toBeVisible()
      expect(summaryMetric('Duration')).toBeVisible()
    })

    test('counts the records a session set', () => {
      render(<CardWorkout compact={false} workout={withSets()} />)

      expect(within(summaryMetric('PRs')!).getByText('1')).toBeVisible()
    })

    // "PRs 0" reads as a score the session failed, not as nothing to report.
    test('leaves the record count out when there were none', () => {
      render(<CardWorkout compact={false} workout={ran()} />)

      expect(summaryMetric('PRs')).toBeUndefined()
    })

    test('totals a sub-kilometre distance in metres', () => {
      const short = workout({
        exerciseSets: [
          {
            exercise: {
              id: 'exercise-run',
              name: 'Run',
              metrics: [ExerciseMetric.DISTANCE, ExerciseMetric.TIME],
            },
            sets: [
              { id: 'set-1', distance: 0.4, durationSeconds: 150 },
              { id: 'set-2', distance: 0.45, durationSeconds: 150 },
            ],
          },
        ],
      })
      render(<CardWorkout compact={false} workout={short} />)

      const distance = summaryMetric('Distance')
      expect(within(distance!).getByText('850')).toBeVisible()
      expect(within(distance!).getByText('m')).toBeVisible()
    })

    test('lists every exercise with its sets', () => {
      render(<CardWorkout compact={false} workout={withSets()} />)

      // The session opens on its first exercise; the rest are one tap away.
      expect(screen.getByRole('button', { name: /Bench press/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      expect(screen.getByRole('table', { name: /Bench press/ })).toBeInTheDocument()
      expect(screen.getAllByRole('row')).toHaveLength(3)
    })

    // A circuit and a block of straight sets used to read identically once the
    // session was saved, which is the whole reason the workout records them.
    test('reads a grouped session in its blocks', () => {
      render(<CardWorkout compact={false} workout={withBlocks()} />)

      expect(screen.getByText('Block A')).toBeInTheDocument()
      expect(screen.getByText('Straight sets')).toBeInTheDocument()
      // What the session actually did, not what it was prescribed.
      expect(screen.getByText('Circuit · 2 rounds')).toBeInTheDocument()

      // The straight block keeps the accordion; the circuit is read by round.
      expect(screen.getByRole('button', { name: /Bench press/ })).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Round 1' })).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Round 2' })).toBeInTheDocument()
      expect(screen.getByText('95 kg × 5')).toBeInTheDocument()
    })

    // The athlete's own word for the block, kept with the session that trained
    // it: history used to read "Block A" whatever they had called it.
    test('names a block the way the athlete did', () => {
      render(<CardWorkout compact={false} workout={withNamedBlocks()} />)

      expect(screen.getByText('Warm-up')).toBeInTheDocument()
      // A block left unnamed still reads by its position.
      expect(screen.getByText('Block B')).toBeInTheDocument()
      expect(screen.queryByText('Block A')).not.toBeInTheDocument()
    })

    // An interval session is a warm-up, a block repeated and a cool-down, so
    // its parts are named for what they are rather than lettered.
    test('names an unnamed interval block for the part it is', () => {
      render(<CardWorkout compact={false} workout={withIntervalBlocks()} />)

      expect(screen.getByText('Warm-up')).toBeInTheDocument()
      expect(screen.getByText('Repeat')).toBeInTheDocument()
      expect(screen.queryByText('Block A')).not.toBeInTheDocument()
    })

    // A plain routine, a quick workout, and every session logged before blocks
    // were recorded: one list, no badges.
    test('reads an ungrouped session as the flat list it always was', () => {
      render(<CardWorkout compact={false} workout={withSets()} />)

      expect(screen.queryByText('Block A')).not.toBeInTheDocument()
      expect(screen.getByRole('table', { name: /Bench press/ })).toBeInTheDocument()
    })

    // The toast has to survive the navigation home that follows.
    test('announces a deletion and goes home', async () => {
      render(<CardWorkout compact={false} workout={workout()} />)

      await deleteViaMenu()

      await waitFor(() => expect(screen.getByText('home')).toBeInTheDocument())
      expect(useToastStore.getState().toast).not.toBeNull()
    })

    test('does nothing when the deletion is declined', async () => {
      render(<CardWorkout compact={false} workout={workout()} />)

      await userEvent.click(screen.getByRole('button', { name: 'Workout actions' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete workout' }))
      await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
      useConfirmationStore.getState().dismiss()

      await waitFor(() => expect(mocked.deleteWorkout).not.toHaveBeenCalled())
      expect(useToastStore.getState().toast).toBeNull()
    })

    test('offers no menu on a workout that is not yours', () => {
      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout()} />)

      expect(screen.queryByRole('button', { name: 'Workout actions' })).not.toBeInTheDocument()
    })

    // The tap is answered here and reconciled after: a rep is the lightest
    // thing on the screen and waiting on the round trip is what makes it feel
    // like work.
    test('reps a workout and moves the count before the request returns', async () => {
      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout({ likeCount: 2 })} />)

      await userEvent.click(screen.getByRole('button', { name: 'Rep this workout, 2 reps' }))

      const control = await screen.findByRole('button', { name: 'Remove your rep, 3 reps' })
      expect(control).toHaveAttribute('aria-pressed', 'true')
      expect(mocked.likeWorkout).toHaveBeenCalledWith('workout-1')
    })

    test('takes the rep back again', async () => {
      useAuthStore.setState({ userId: 'someone-else' })
      render(
        <CardWorkout compact={false} workout={workout({ likeCount: 3, likedByViewer: true })} />,
      )

      await userEvent.click(screen.getByRole('button', { name: 'Remove your rep, 3 reps' }))

      const control = await screen.findByRole('button', { name: 'Rep this workout, 2 reps' })
      expect(control).toHaveAttribute('aria-pressed', 'false')
      expect(mocked.unlikeWorkout).toHaveBeenCalledWith('workout-1')
    })

    // A count that stayed where the tap put it says the rep landed when it did
    // not, and the next reader of the workout sees a different number.
    test('puts the count back and says so when the rep fails', async () => {
      mocked.likeWorkout.mockResolvedValue(undefined)
      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout({ likeCount: 2 })} />)

      await userEvent.click(screen.getByRole('button', { name: 'Rep this workout, 2 reps' }))

      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
      expect(screen.getByRole('button', { name: 'Rep this workout, 2 reps' })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
    })

    test('reps your own workout as readily as anyone else’s', () => {
      render(<CardWorkout compact={false} workout={workout({ likeCount: 1 })} />)

      expect(screen.getByRole('button', { name: 'Rep this workout, 1 rep' })).toBeInTheDocument()
    })

    test('posts a comment and shows it straight away', async () => {
      mocked.postWorkoutComment.mockResolvedValue(
        create(PostCommentResponseSchema, {
          comment: {
            id: 'comment-1',
            comment: 'Strong session',
            user: { id: 'u2', username: 'bo' },
          },
        }),
      )
      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout()} />)

      const field = screen.getByRole('textbox')
      await userEvent.type(field, 'Strong session')
      await userEvent.click(screen.getByRole('button', { name: 'Post comment' }))

      expect(mocked.postWorkoutComment).toHaveBeenCalledWith('workout-1', 'Strong session')
      expect(await screen.findByText('Strong session')).toBeInTheDocument()
      expect(field).toHaveValue('')
    })

    test('will not post an empty comment', async () => {
      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout()} />)

      expect(screen.getByRole('button', { name: 'Post comment' })).toBeDisabled()

      await userEvent.type(screen.getByRole('textbox'), '   ')
      expect(screen.getByRole('button', { name: 'Post comment' })).toBeDisabled()
    })

    // The owner has nothing to say to themselves on an empty thread; anyone
    // else is looking at the way to say something.
    test('hides an empty comment thread from the owner only', () => {
      const { unmount } = render(<CardWorkout compact={false} workout={workout()} />)
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
      unmount()

      useAuthStore.setState({ userId: 'someone-else' })
      render(<CardWorkout compact={false} workout={workout()} />)
      expect(screen.getByRole('textbox')).toBeInTheDocument()
    })

    test('shows an existing thread to the owner', () => {
      render(
        <CardWorkout
          compact={false}
          workout={workout({
            comments: [{ id: 'c1', comment: 'Nice one', user: { id: 'u2', username: 'bo' } }],
          })}
        />,
      )

      expect(screen.getByText('Nice one')).toBeInTheDocument()
    })
  })
})
