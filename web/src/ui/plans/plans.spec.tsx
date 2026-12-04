// @vitest-environment jsdom

import type { MessageInitShape } from '@bufbuild/protobuf'

import { create } from '@bufbuild/protobuf'
import { DateTime } from 'luxon'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/http/requests')>()),
  consumeRequestError: vi.fn(),
  consumeRequestNotFound: vi.fn(),
  getPlan: vi.fn(),
  listRoutines: vi.fn(),
}))

import * as requests from '@/http/requests'
import {
  GetPlanResponseSchema,
  ListRoutinesResponseSchema,
  PlanSchema,
} from '@/proto/api/v1/routine_service_pb'
import { useToastStore } from '@/stores/toasts'
import { useConfirmationStore } from '@/stores/confirmation'
import { useDashboardStore } from '@/stores/dashboard'
import { useActivityStore } from '@/stores/activity'
import { usePlanStore } from '@/stores/plans'
import { lowerKeyboard, raiseKeyboard, renderWithProviders } from '@/ui/testing'
import { PlanForm } from './PlanForm'
import { PlansView } from './PlansView'
import { ViewPlan } from './ViewPlan'

const mocked = {
  consumeRequestError: vi.mocked(requests.consumeRequestError),
  consumeRequestNotFound: vi.mocked(requests.consumeRequestNotFound),
  getPlan: vi.mocked(requests.getPlan),
  listRoutines: vi.mocked(requests.listRoutines),
}

const routines = [
  { id: 'push', name: 'Push day', exercises: [{ id: 'bench' }, { id: 'dips' }] },
  { id: 'pull', name: 'Pull day', exercises: [{ id: 'row' }] },
  { id: 'legs', name: 'Leg day', exercises: [{ id: 'squat' }] },
]

const plan = (fields: MessageInitShape<typeof PlanSchema> = {}) =>
  create(PlanSchema, {
    id: 'plan-1',
    name: 'Push pull legs',
    routines: routines.slice(0, 2),
    currentPosition: 0,
    ...fields,
  })

const accept = async () => {
  await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
  useConfirmationStore.getState().accept()
}

const decline = async () => {
  await waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull())
  useConfirmationStore.getState().dismiss()
}

beforeEach(() => {
  // Nothing restores a spy on a store singleton's method, so without this one
  // test's `activate` answers the next one's click and carries its call count
  // into an assertion that nothing was called.
  vi.restoreAllMocks()
  lowerKeyboard()
  useActivityStore.setState({ routineLastPerformed: {}, loaded: true, failed: false })
  Object.values(mocked).forEach((mock) => mock.mockReset())
  mocked.consumeRequestNotFound.mockReturnValue(false)
  mocked.listRoutines.mockResolvedValue(create(ListRoutinesResponseSchema, { routines }))
  mocked.getPlan.mockResolvedValue(create(GetPlanResponseSchema, { plan: plan() }))
  vi.spyOn(useDashboardStore.getState(), 'load').mockResolvedValue(undefined)
  usePlanStore.setState({ plans: [], loading: false, failed: false })
  useToastStore.getState().dismiss()
  useConfirmationStore.setState({ confirmation: null, resolver: null })
})

describe('PlansView', () => {
  const render = () => renderWithProviders(<PlansView />, { route: '/plans' })

  const withPlans = (loaded: ReturnType<typeof plan>[]) =>
    vi.spyOn(usePlanStore.getState(), 'load').mockImplementation(async () => {
      usePlanStore.setState({ plans: loaded })
    })

  // A plan is an unfamiliar idea, so the empty state offers to teach it — but
  // behind a link. Spelled out in the card it spent the whole screen and
  // pushed its own button off the bottom.
  test('leads with the way in, and keeps the explainer behind a link', async () => {
    withPlans([])
    render()

    expect(await screen.findByText('No plans yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Create your first plan/ })).toHaveAttribute(
      'href',
      '/plans/create',
    )
    expect(screen.queryByText('Choose routines')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'How plans work' }))
    const sheet = within(screen.getByRole('dialog'))
    expect(sheet.getByText('Choose routines')).toBeVisible()
    expect(sheet.getByText('Activate the plan')).toBeVisible()

    // The header's create link would be a second way to do the same thing.
    expect(screen.queryByRole('link', { name: /New plan/ })).not.toBeInTheDocument()
  })

  // The empty state teaches what a plan is, which is the wrong lesson for
  // someone who already has three of them.
  test('says the fetch failed rather than explaining what a plan is', async () => {
    vi.spyOn(usePlanStore.getState(), 'load').mockImplementation(async () => {
      usePlanStore.setState({ failed: true })
    })
    render()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('No plans yet')).not.toBeInTheDocument()
  })

  test('leads with the running plan and where it is in the loop', async () => {
    withPlans([plan({ active: true, currentPosition: 1 })])
    render()

    await screen.findByText('Push pull legs')
    expect(screen.getByText('Routine 2 of 2')).toBeInTheDocument()
    expect(screen.getByText('Up next').parentElement).toHaveTextContent('Pull day')
    expect(screen.getByRole('link', { name: 'View plan' })).toHaveAttribute('href', '/plans/plan-1')
  })

  // Numbered squares looked like buttons and said nothing a name would not.
  test('shows the loop as named steps, marking where it is', async () => {
    withPlans([plan({ active: true, currentPosition: 1, routines })])
    render()

    const steps = await screen.findByRole('list', { name: 'Routine 2 of 3' })
    const rows = within(steps).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(['Push day', 'Pull day', 'Leg day'])
    expect(rows[1]).toHaveAttribute('aria-current', 'step')
    expect(rows[0]).not.toHaveAttribute('aria-current')
    expect(within(steps).queryByRole('button')).not.toBeInTheDocument()
  })

  // A long loop writes out only the current name; the rest are still read.
  test('keeps every step named in a loop too long to label', async () => {
    const long = Array.from({ length: 6 }, (_, index) => ({
      id: `r${index}`,
      name: `Routine ${index}`,
    }))
    withPlans([plan({ active: true, currentPosition: 2, routines: long })])
    render()

    const steps = await screen.findByRole('list', { name: 'Routine 3 of 6' })
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(long.map((routine) => routine.name))
  })

  // The plan is what says what to train next, so the card that says it is
  // also where the session starts — and starts as the plan's.
  test('starts the routine up next as part of the plan', async () => {
    withPlans([plan({ active: true, currentPosition: 1 })])
    render()

    expect(await screen.findByRole('link', { name: 'Start routine' })).toHaveAttribute(
      'href',
      '/workouts/routine/pull?plan_id=plan-1',
    )
  })

  // The same question the Workout tab asks, since skipping logs nothing.
  test('skips to the next routine, once confirmed', async () => {
    const skip = vi.spyOn(usePlanStore.getState(), 'skip').mockResolvedValue(plan())
    withPlans([plan({ active: true })])
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Skip to next' }))
    await waitFor(() =>
      expect(useConfirmationStore.getState().confirmation?.title).toBe('Skip Push day?'),
    )
    useConfirmationStore.getState().accept()

    await waitFor(() => expect(skip).toHaveBeenCalledWith('plan-1'))
    await waitFor(() => expect(useDashboardStore.getState().load).toHaveBeenCalled())
  })

  // The lead explained plans to someone already looking at theirs, and pushed
  // the running one down the screen to do it.
  test('opens on the title without an explainer under it', async () => {
    withPlans([plan({ active: true })])
    render()

    await screen.findByText('Push pull legs')
    expect(screen.queryByText(/Put routines in order/)).not.toBeInTheDocument()
  })

  test('says so when no plan is running', async () => {
    withPlans([plan()])
    render()

    expect(await screen.findByText('No active plan')).toBeInTheDocument()
  })

  // Pausing, editing and deleting are occasional, so they wait behind the
  // menu rather than sitting beside the session the card is there to start.
  const openActions = async () =>
    userEvent.click(await screen.findByRole('button', { name: 'Plan actions' }))

  test('pauses the running plan from its menu, once confirmed', async () => {
    const pause = vi.spyOn(usePlanStore.getState(), 'pause').mockResolvedValue(true)
    withPlans([plan({ active: true })])
    render()

    await openActions()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause' }))
    await accept()

    await waitFor(() => expect(pause).toHaveBeenCalled())
  })

  test('edits the running plan from its menu', async () => {
    withPlans([plan({ active: true })])
    render()

    await openActions()
    expect(screen.getByRole('menuitem', { name: 'Edit plan' })).toHaveAttribute(
      'href',
      '/plans/plan-1/edit',
    )
  })

  // The same warning the plan's own page gives, since it is the same delete.
  test('deletes the running plan from its menu, once confirmed', async () => {
    const remove = vi.spyOn(usePlanStore.getState(), 'remove').mockResolvedValue(true)
    withPlans([plan({ active: true })])
    render()

    await openActions()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete plan' }))
    await waitFor(() =>
      expect(useConfirmationStore.getState().confirmation).toMatchObject({
        destructive: true,
        title: 'Delete this plan?',
      }),
    )
    useConfirmationStore.getState().accept()

    await waitFor(() => expect(remove).toHaveBeenCalledWith('plan-1'))
    await waitFor(() => expect(useDashboardStore.getState().load).toHaveBeenCalled())
  })

  // A row that navigates says so, here as everywhere else.
  test('gives every other plan a chevron to its own page', async () => {
    withPlans([plan({ active: true }), plan({ id: 'plan-2', name: 'Full body' })])
    render()

    const other = (await screen.findByText('Full body')).closest('article')!
    expect(within(other).getByRole('link', { name: /Full body/ })).toHaveAttribute(
      'href',
      '/plans/plan-2',
    )
    expect(other.querySelectorAll('svg')).toHaveLength(1)
  })

  // Only one plan runs at a time, so activating another one ends the first.
  test('asks before swapping the running plan for another', async () => {
    const activate = vi.spyOn(usePlanStore.getState(), 'activate').mockResolvedValue(undefined)
    withPlans([plan({ active: true }), plan({ id: 'plan-2', name: 'Full body' })])
    render()

    const other = (await screen.findByText('Full body')).closest('article')!
    await userEvent.click(within(other).getByRole('button', { name: 'Make active' }))
    await accept()

    await waitFor(() => expect(activate).toHaveBeenCalledWith('plan-2'))
  })

  test('activates straight away when nothing is running', async () => {
    const activate = vi.spyOn(usePlanStore.getState(), 'activate').mockResolvedValue(undefined)
    withPlans([plan()])
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Make active' }))

    await waitFor(() => expect(activate).toHaveBeenCalledWith('plan-1'))
    expect(useConfirmationStore.getState().confirmation).toBeNull()
  })
})

describe('ViewPlan', () => {
  const render = () =>
    renderWithProviders(
      <Routes>
        <Route path="/plans" element={<p>plans</p>} />
        <Route path="/plans/:id" element={<ViewPlan />} />
      </Routes>,
      { route: '/plans/plan-1' },
    )

  // A refusal, a 500 and an unreachable backend all answer with void. Sending
  // the reader back to the list said the plan was gone in all three cases, and
  // replaced the history entry that would have taken them back to it.
  test('stays put and offers a retry when the plan does not load', async () => {
    mocked.getPlan.mockResolvedValue(undefined)
    render()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('plans')).not.toBeInTheDocument()

    mocked.getPlan.mockResolvedValue(create(GetPlanResponseSchema, { plan: plan() }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Push day')).toBeInTheDocument()
  })

  test('says the plan is gone when the backend says it is', async () => {
    mocked.getPlan.mockResolvedValue(undefined)
    mocked.consumeRequestNotFound.mockReturnValue(true)
    render()

    expect(await screen.findByText('Plan unavailable')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/plans')
  })

  test('lists the loop in order', async () => {
    render()

    const rows = await screen.findAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Push day')
    expect(rows[1]).toHaveTextContent('Pull day')
  })

  // The loop is the point of a plan, so the wrap-around is spelled out.
  test('says what follows the last routine', async () => {
    render()

    expect(await screen.findByText(/After Pull day.*Push day/)).toBeInTheDocument()
  })

  test('marks where an active plan currently is', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true, currentPosition: 1 }) }),
    )
    render()

    const rows = await screen.findAllByRole('listitem')
    expect(rows[1]).toHaveTextContent('UP NEXT')
    expect(rows[0]).not.toHaveTextContent('UP NEXT')
  })

  test('offers to activate a paused plan and to pause a running one', async () => {
    render()

    expect(await screen.findByRole('button', { name: 'Make active' })).toBeInTheDocument()

    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true }) }),
    )
    renderWithProviders(<ViewPlan />, { route: '/plans/plan-1' })
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  // The page's own two actions. The suite asserted that the buttons render and
  // then never pressed either, so nothing held the confirm, the store call, the
  // reload or the refusal in place.
  test('activates the plan once confirmed, and refreshes the dashboard', async () => {
    const activate = vi
      .spyOn(usePlanStore.getState(), 'activate')
      .mockResolvedValue(plan({ active: true }))
    const load = vi.mocked(useDashboardStore.getState().load)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Make active' }))
    await waitFor(() =>
      expect(useConfirmationStore.getState().confirmation?.title).toBe('Make this plan active?'),
    )
    await accept()

    await waitFor(() => expect(activate).toHaveBeenCalledWith('plan-1'))
    // The plan that came back is what the page shows, rather than the one it
    // loaded with: the next workout is the activated plan's.
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeVisible()
    // The home screen leads with the active plan, so it is stale until reloaded.
    await waitFor(() => expect(load).toHaveBeenCalled())
  })

  test('leaves the plan paused when the activation is declined', async () => {
    const activate = vi.spyOn(usePlanStore.getState(), 'activate').mockResolvedValue(undefined)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Make active' }))
    await decline()

    expect(activate).not.toHaveBeenCalled()
    expect(vi.mocked(useDashboardStore.getState().load)).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Make active' })).toBeInTheDocument()
  })

  test('pauses the running plan once confirmed, and refreshes the dashboard', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true }) }),
    )
    const pause = vi.spyOn(usePlanStore.getState(), 'pause').mockResolvedValue(true)
    const load = vi.mocked(useDashboardStore.getState().load)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await waitFor(() =>
      expect(useConfirmationStore.getState().confirmation?.title).toBe('Pause this plan?'),
    )
    await accept()

    await waitFor(() => expect(pause).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Make active' })).toBeInTheDocument()
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
    await waitFor(() => expect(load).toHaveBeenCalled())
  })

  test('keeps the plan running when the pause is declined', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true }) }),
    )
    const pause = vi.spyOn(usePlanStore.getState(), 'pause').mockResolvedValue(false)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await decline()

    expect(pause).not.toHaveBeenCalled()
    expect(await screen.findByText('Active')).toBeVisible()
  })

  // A refusal answers with void and leaves its message behind for the caller to
  // collect, so the page says what the backend said rather than a generic line.
  test("says why the activation failed, in the backend's own words", async () => {
    vi.spyOn(usePlanStore.getState(), 'activate').mockResolvedValue(undefined)
    mocked.consumeRequestError.mockReturnValueOnce('That plan no longer exists')
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Make active' }))
    await accept()

    expect(await screen.findByRole('alert')).toHaveTextContent('That plan no longer exists')

    // A second attempt that fails with nothing to say falls back to the
    // generic line instead of showing an empty one.
    await userEvent.click(screen.getByRole('button', { name: 'Make active' }))
    await accept()

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong'))
    // Nothing is shown as active on the strength of a refused activation.
    expect(screen.getByRole('button', { name: 'Make active' })).toBeInTheDocument()
    expect(screen.queryByText('Active')).not.toBeInTheDocument()
  })

  // The refusal is cleared before the retry, or the plan reads as active with
  // the last failure's message still sitting under it.
  test('clears the refusal once the activation goes through', async () => {
    vi.spyOn(usePlanStore.getState(), 'activate')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(plan({ active: true }))
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Make active' }))
    await accept()
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Make active' }))
    await accept()

    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('falls back to a generic message when a pause fails without one', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true }) }),
    )
    vi.spyOn(usePlanStore.getState(), 'pause').mockResolvedValue(false)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await accept()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    // The plan is still the active one, because the pause did not happen.
    expect(screen.getByText('Active')).toBeVisible()
  })

  test('clears the refusal once the pause goes through', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ active: true }) }),
    )
    vi.spyOn(usePlanStore.getState(), 'pause')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    render()

    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await accept()
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await accept()

    expect(await screen.findByRole('button', { name: 'Make active' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('deletes the plan and returns to the list, once confirmed', async () => {
    const remove = vi.spyOn(usePlanStore.getState(), 'remove').mockResolvedValue(true)
    render()

    await userEvent.click(await screen.findByRole('button', { name: /^Delete$/ }))
    await accept()

    await waitFor(() => expect(remove).toHaveBeenCalledWith('plan-1'))
    expect(await screen.findByText('plans')).toBeInTheDocument()
  })

  test('stays on the plan and says so when the delete fails', async () => {
    vi.spyOn(usePlanStore.getState(), 'remove').mockResolvedValue(false)
    render()

    await userEvent.click(await screen.findByRole('button', { name: /^Delete$/ }))
    await accept()

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.queryByText('plans')).not.toBeInTheDocument()
  })

  test('deletes nothing when the delete is declined', async () => {
    const remove = vi.spyOn(usePlanStore.getState(), 'remove').mockResolvedValue(true)
    render()

    await userEvent.click(await screen.findByRole('button', { name: /^Delete$/ }))
    await decline()

    expect(remove).not.toHaveBeenCalled()
    expect(screen.queryByText('plans')).not.toBeInTheDocument()
  })

  // Deleting a routine takes it out of every plan that trained it, so a plan
  // can outlive its whole rotation. The loop footer named a first and a last
  // routine that were no longer there.
  test('says why a plan has no sequence left, instead of an empty loop', async () => {
    mocked.getPlan.mockResolvedValue(
      create(GetPlanResponseSchema, { plan: plan({ routines: [] }) }),
    )
    render()

    expect(
      await screen.findByText(/Every routine this plan trained has been deleted/),
    ).toBeInTheDocument()
    expect(screen.queryByText('Your repeating sequence')).not.toBeInTheDocument()
    expect(screen.queryByText(/the plan returns to/)).not.toBeInTheDocument()
    // Following it again would put it straight back into a state where it
    // cannot say what to train next.
    expect(screen.queryByRole('button', { name: 'Make active' })).not.toBeInTheDocument()
  })
})

describe('PlanForm', () => {
  const render = (planId?: string) =>
    renderWithProviders(<PlanForm planId={planId} />, { route: '/plans/create' })

  const addRoutine = async (name: string | RegExp) => {
    await userEvent.click(await screen.findByRole('button', { name: /Add routine/ }))
    await userEvent.click(await screen.findByRole('button', { name }))
  }

  test('will not save until it has a name and a routine', async () => {
    render()

    const save = await screen.findByRole('button', { name: 'Create plan' })
    expect(save).toBeDisabled()

    await userEvent.type(screen.getByRole('textbox'), 'Upper lower')
    expect(save).toBeDisabled()

    await addRoutine(/Push day/)
    expect(save).toBeEnabled()
  })

  // A save that refuses and says nothing leaves the reader to guess which of
  // the form's two requirements is the one holding it shut.
  test('names what the save is still waiting for', async () => {
    render()

    const save = await screen.findByRole('button', { name: 'Create plan' })
    expect(screen.getByText('Add a name and one routine')).toBeVisible()

    await userEvent.type(screen.getByRole('textbox'), 'Upper lower')
    expect(screen.getByText('Add one routine')).toBeVisible()

    await addRoutine(/Push day/)
    expect(screen.queryByText('Add one routine')).not.toBeInTheDocument()
    expect(save).not.toHaveAttribute('aria-describedby')
  })

  // Parked at the end of the scroll the save was sliced in half by the tab
  // bar. The pinned footer is the only thing in the app that stands down for
  // the keyboard, so its absence while one is up says the save is in one.
  test('pins its save above the tab bar', async () => {
    raiseKeyboard()
    render()

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Create plan' })).not.toBeInTheDocument(),
    )
  })

  test('creates the plan with its routines in order', async () => {
    const createPlan = vi.spyOn(usePlanStore.getState(), 'create').mockResolvedValue(plan())
    render()

    await userEvent.type(await screen.findByRole('textbox'), '  Upper lower  ')
    await addRoutine(/Push day/)
    await addRoutine(/Pull day/)
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))

    // Trimmed, so a stray space does not become part of the name.
    await waitFor(() => expect(createPlan).toHaveBeenCalledWith('Upper lower', ['push', 'pull']))
    expect(useToastStore.getState().toast).not.toBeNull()
  })

  // Three routines called Upper Body with the same "3 exercises" subtitle are
  // impossible to tell apart, so the picker says when each was last trained.
  test('says when each routine was last trained', async () => {
    useActivityStore.setState({
      routineLastPerformed: { push: DateTime.now().minus({ days: 3 }).toISO() ?? '' },
      loaded: true,
      failed: false,
    })
    render()

    await userEvent.click(await screen.findByRole('button', { name: /Add routine/ }))

    const pushRow = await screen.findByRole('button', { name: /Push day/ })
    expect(pushRow).toHaveTextContent('3 days ago')
    // A routine with no history says nothing rather than guessing.
    expect(screen.getByRole('button', { name: /Leg day/ })).not.toHaveTextContent('ago')
  })

  // A routine appears once in a plan, so the picker stops offering it.
  test('stops offering a routine already in the plan', async () => {
    render()

    await addRoutine(/Push day/)
    await userEvent.click(await screen.findByRole('button', { name: /Add routine/ }))

    // Scoped to the picker: the chosen routine's own row carries move and
    // remove buttons that also mention it.
    const picker = within(await screen.findByRole('dialog'))
    expect(picker.getByRole('button', { name: /Pull day/ })).toBeInTheDocument()
    expect(picker.queryByRole('button', { name: /Push day/ })).not.toBeInTheDocument()
  })

  test('reorders and removes routines', async () => {
    const createPlan = vi.spyOn(usePlanStore.getState(), 'create').mockResolvedValue(plan())
    render()

    await userEvent.type(await screen.findByRole('textbox'), 'Upper lower')
    await addRoutine(/Push day/)
    await addRoutine(/Pull day/)
    await addRoutine(/Leg day/)

    // The handle is the one reordering affordance, and the arrow keys are how
    // it is worked without a pointer.
    screen.getByRole('button', { name: 'Reorder Leg day' }).focus()
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Push day' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))

    await waitFor(() => expect(createPlan).toHaveBeenCalledWith('Upper lower', ['legs', 'pull']))
  })

  test('will not move the first routine up or the last one down', async () => {
    render()

    await addRoutine(/Push day/)
    await addRoutine(/Pull day/)

    screen.getByRole('button', { name: 'Reorder Push day' }).focus()
    await userEvent.keyboard('{ArrowUp}')
    screen.getByRole('button', { name: 'Reorder Pull day' }).focus()
    await userEvent.keyboard('{ArrowDown}')

    expect(screen.getAllByRole('button', { name: /^Reorder/ }).map((b) => b.ariaLabel)).toEqual([
      'Reorder Push day',
      'Reorder Pull day',
    ])
  })

  describe('editing', () => {
    test('opens with the plan already filled in', async () => {
      render('plan-1')

      expect(await screen.findByDisplayValue('Push pull legs')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    })

    // Effects run twice under StrictMode, so two loads can be in flight at
    // once. The slower answer used to arrive after the field was on screen and
    // overwrite whatever had been typed into it.
    test('keeps what has been typed while a load is still in flight', async () => {
      const answers: (() => void)[] = []
      mocked.getPlan.mockImplementation(
        () =>
          new Promise((resolve) => {
            answers.push(() => resolve(create(GetPlanResponseSchema, { plan: plan() })))
          }),
      )
      renderWithProviders(<PlanForm planId="plan-1" />, {
        reactStrictMode: true,
        route: '/plans/plan-1/edit',
      })

      await waitFor(() => expect(answers.length).toBeGreaterThan(0))
      answers.shift()?.()

      const field = await screen.findByDisplayValue('Push pull legs')
      await userEvent.clear(field)
      await userEvent.type(field, 'Renamed')

      await act(async () => {
        answers.forEach((answer) => answer())
      })

      expect(field).toHaveValue('Renamed')
    })

    test('offers a retry rather than a form it could not fill', async () => {
      mocked.getPlan.mockResolvedValue(undefined)
      renderWithProviders(<PlanForm planId="plan-1" />, { route: '/plans/plan-1/edit' })

      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')

      mocked.getPlan.mockResolvedValue(create(GetPlanResponseSchema, { plan: plan() }))
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

      expect(await screen.findByDisplayValue('Push pull legs')).toBeInTheDocument()
    })

    test('says the plan is gone when the backend says it is', async () => {
      mocked.getPlan.mockResolvedValue(undefined)
      mocked.consumeRequestNotFound.mockReturnValue(true)
      renderWithProviders(<PlanForm planId="plan-1" />, { route: '/plans/plan-1/edit' })

      expect(await screen.findByText('Plan unavailable')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/plans')
    })

    test('saves the changes', async () => {
      const update = vi.spyOn(usePlanStore.getState(), 'update').mockResolvedValue(plan())
      render('plan-1')

      await userEvent.click(await screen.findByRole('button', { name: 'Remove Push day' }))
      await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

      await waitFor(() => expect(update).toHaveBeenCalledWith('plan-1', 'Push pull legs', ['pull']))
    })
  })
})
