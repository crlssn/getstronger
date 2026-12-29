import type { Locator } from '@playwright/test'

import {
  acceptConfirmDialog,
  allowRuntimeErrors,
  expect,
  expectAccessible,
  logIn,
  openExerciseActions,
  openPlanActions,
  resetSeedData,
  test,
  uniqueName,
  waitForHome,
} from './fixtures'

test.beforeAll(resetSeedData)

// The library groups by when an exercise was last performed, most recent
// bucket first, so this is the order the headings must appear in.
const activityBucketLabels = [
  'Today',
  'Last week',
  'Last month',
  'Older than a month',
  'Not tried yet',
]

// The exercises a block holds, as its rows. The form's name field is a list
// item too, so the ordered list is what separates the exercises from it — and
// the rows carry no control of their own while the rest lengths are on show.
const routineExercises = (page: Parameters<typeof logIn>[0]) => page.locator('ol > li')

// A rest field is a textbox between two nudge buttons, and the buttons quote the
// field's own name so a screen reader can tell one row's from another's. That
// makes a label match find all three, so the textbox is asked for by role.
// A rest is a value between two nudge buttons rather than a field, and the
// buttons quote the value's own name so one row's can be told from another's.
const restValue = (page: Parameters<typeof logIn>[0], name: string) =>
  page.getByRole('spinbutton', { name, exact: true })

const stepRest = async (
  page: Parameters<typeof logIn>[0],
  name: string,
  by: 'Add' | 'Subtract',
  times = 1,
) => {
  const label = by === 'Add' ? `Add 30 seconds to ${name}` : `Subtract 30 seconds from ${name}`
  for (let step = 0; step < times; step += 1) {
    await page.getByRole('button', { name: label, exact: true }).click()
  }
}

// The rounds a circuit is prescribed for, nudged by the same kind of stepper as
// the rests beside it.
const stepRounds = async (page: Parameters<typeof logIn>[0], by: 'Add' | 'Subtract', times = 1) => {
  const label = by === 'Add' ? 'Add a round to Rounds' : 'Subtract a round from Rounds'
  for (let step = 0; step < times; step += 1) {
    await page.getByRole('button', { name: label, exact: true }).click()
  }
}

// Everything a block or an exercise is set up with lives behind the chip on its
// row, which names what it opens so one row's can be told from another's.
const blockChip = (page: Parameters<typeof logIn>[0], title: string) =>
  page.getByRole('button', { name: `Block settings: ${title}`, exact: true })

const exerciseChip = (page: Parameters<typeof logIn>[0], name: string) =>
  page.getByRole('button', { name: `Exercise settings: ${name}`, exact: true })

// A sheet edits as it goes, so "Done" only closes it.
const closeSheet = async (page: Parameters<typeof logIn>[0]) => {
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
}

// A new routine opens on the starting shapes, each of them a list of blocks the
// editor forgets the origin of.
const startRoutine = async (
  page: Parameters<typeof logIn>[0],
  shape: 'Blank' | 'Circuit' | 'Intervals',
) => {
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: new RegExp(`^${shape} —`) }).click()
  await expect(sheet).toBeHidden()
}

// Whether a search found the row a cleanup is about to delete. isVisible()
// does not retry, so the search settles on a hit or on its empty state before
// the answer is read. The guard is for a try block that failed before the row
// existed, not for a list that has yet to render: answering early skips the
// deletion and leaves the row behind to poison a later test in this file.
const foundInSearch = async (hit: Locator, emptyState: Locator) => {
  await expect(hit.or(emptyState)).toBeVisible()
  return hit.isVisible()
}

const deleteExercise = async (page: Parameters<typeof logIn>[0], name: string) => {
  await page.goto('/exercises')
  await page.getByLabel('Search exercises').fill(name)
  const link = page.getByRole('link').filter({ hasText: name }).first()
  const noMatches = page.getByRole('heading', { name: 'No matching exercises' })
  if (!(await foundInSearch(link, noMatches))) return
  await link.click()
  await openExerciseActions(page)
  await page.getByRole('menuitem', { name: 'Delete exercise' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete exercise' }).click()
  await expect(page).toHaveURL(/\/exercises$/)
}

const deleteRoutine = async (page: Parameters<typeof logIn>[0], name: string) => {
  await page.goto('/routines')
  await page.getByLabel('Search routines').fill(name)
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name }) })
  await expect(card).toBeVisible()
  // The routine a plan trains next is a card that starts it, so it opens from
  // its menu instead.
  if (await card.getByRole('link', { name: `Start ${name}`, exact: true }).isVisible()) {
    await card.getByRole('button', { name: 'Routine actions' }).click()
    await page.getByRole('menuitem', { name: 'View routine' }).click()
  } else {
    await page.getByRole('heading', { name }).click()
  }
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await acceptConfirmDialog(page, 'Delete')
  await expect(page.getByRole('status')).toContainText('Routine deleted')
}

test.describe('exercise library', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('groups exercises by recent activity and searches names and tags', async ({ page }) => {
    await page.goto('/exercises')
    // allTextContents does not retry, so wait for the list before reading it.
    // Each activity group is a section headed by its bucket name.
    const groupHeadings = page.getByRole('heading', { level: 2 })
    await expect(groupHeadings.first()).toBeVisible()
    const groups = await groupHeadings.allTextContents()
    expect(groups).toEqual(activityBucketLabels.filter((label) => groups.includes(label)))

    // Every exercise in the library is a link to its own page; the create link
    // is one too, but it names nothing inside itself.
    const exerciseLinks = page
      .locator('a[href^="/exercises/"]')
      .filter({ has: page.locator('strong') })
    const firstExercise = exerciseLinks.first()
    const firstExerciseName = (await firstExercise.locator('strong').innerText()).trim()
    await page.getByLabel('Search exercises').fill(firstExerciseName.toLowerCase())
    const matches = exerciseLinks
    await expect(matches.first()).toBeVisible()
    await expect
      .poll(async () =>
        Promise.all(
          (await matches.all()).map(async (match) =>
            (await match.locator('strong').innerText()).trim().toLocaleLowerCase(),
          ),
        ),
      )
      .toEqual(
        Array.from({ length: await matches.count() }, () => firstExerciseName.toLocaleLowerCase()),
      )
    await expectAccessible(page)
  })

  test('reuses tag suggestions, rejects duplicates, and enforces the ten-tag limit @mutation', async ({
    page,
  }) => {
    const sourceName = uniqueName('Zz E2E tag source')
    const targetName = uniqueName('Aa E2E tag target')
    const sharedTag = uniqueName('E2E shared tag')

    try {
      await page.goto('/exercises/create')
      await page.locator('form input[type="text"]').first().fill(sourceName)
      await page.getByRole('button', { name: 'Add tags' }).click()
      await page.getByLabel('Add exercise tag').fill(sharedTag)
      await page.getByLabel('Add exercise tag').press('Enter')
      await page.getByRole('button', { name: 'Create exercise' }).click()
      await expect(page).toHaveURL(/\/exercises$/)

      await page.goto('/exercises/create')
      await page.locator('form input[type="text"]').first().fill(targetName)
      await page.getByRole('button', { name: 'Add tags' }).click()
      const tagInput = page.getByLabel('Add exercise tag')
      const tagSuggestions = page.getByRole('listbox', { name: 'Existing exercise tags' })
      // Before a letter is typed: the tags already on the account are what the
      // field opens with, so one can be found without knowing its spelling.
      await tagInput.click()
      await expect(tagSuggestions).toBeVisible()

      await tagInput.fill(sharedTag.slice(0, Math.max(3, sharedTag.length - 3)))
      // The list was already open, so its presence says nothing about the
      // typing having landed: the arrow keys walk whatever is rendered, and
      // what has to be rendered by then is the one tag the query leaves.
      await expect(tagSuggestions.getByRole('option')).toHaveCount(1)
      await tagInput.press('ArrowDown')
      await tagInput.press('Enter')
      // Exact: the field keeps its suggestions open between tags, and
      // "Existing exercise tags" contains this label as a substring.
      await expect(page.getByLabel('Exercise tags', { exact: true })).toContainText(sharedTag)

      await tagInput.fill(sharedTag.toUpperCase())
      await tagInput.press('Enter')
      // As an alert: the field keeps focus, so the refusal has to announce
      // itself for a screen reader to hear that nothing was added.
      await expect(page.getByRole('alert')).toHaveText(/is already added/)

      for (let index = 1; index <= 9; index += 1) {
        await tagInput.fill(`E2E tag ${index}`)
        await tagInput.press('Enter')
      }
      await expect(
        page.getByLabel('Exercise tags', { exact: true }).locator(':scope > button'),
      ).toHaveCount(10)
      await expect(page.getByLabel('Add exercise tag')).toHaveCount(0)

      await page.getByRole('button', { name: 'Create exercise' }).click()
      await page.getByLabel('Search exercises').fill(sharedTag)
      await expect(page.getByRole('link').filter({ hasText: sourceName })).toBeVisible()
      await expect(page.getByRole('link').filter({ hasText: targetName })).toBeVisible()
    } finally {
      await deleteExercise(page, targetName)
      await deleteExercise(page, sourceName)
    }
  })

  // A logged set is stored in the columns its exercise measured by at the time,
  // and nothing records which those were. Re-reading it under other
  // measurements would restate the training log rather than the exercise.
  test('settles the measurements of a logged exercise while its name stays editable @mutation', async ({
    page,
  }) => {
    const exerciseName = uniqueName('E2E Measurement lock')
    const renamedExercise = `${exerciseName} renamed`

    try {
      await page.goto('/exercises/create')
      await page.locator('form input[type="text"]').first().fill(exerciseName)
      await page.getByRole('button', { name: 'Create exercise' }).click()
      await expect(page).toHaveURL(/\/exercises$/)

      const openForEditing = async (name: string) => {
        await page.goto('/exercises')
        await page.getByLabel('Search exercises').fill(name)
        await page.getByRole('link').filter({ hasText: name }).first().click()
        await openExerciseActions(page)
        await page.getByRole('menuitem', { name: 'Edit exercise' }).click()
        await expect(page).toHaveURL(/\/exercises\/[0-9a-f-]+\/edit$/)
      }

      // Nothing logged yet, so a mistake made at creation time is correctable.
      await openForEditing(exerciseName)
      await expect(page.getByRole('group', { name: 'How do you track it?' })).toBeVisible()
      await expect(
        page
          .getByRole('group', { name: 'Common measurement combinations' })
          .getByRole('button', { name: 'Distance', exact: true }),
      ).toBeVisible()

      await page.goto('/workouts/quick')
      await page.getByRole('button', { name: 'Choose exercise' }).click()
      const picker = page.getByRole('dialog', { name: 'Add exercise' })
      await picker.getByLabel('Search exercises').fill(exerciseName)
      await picker
        .getByRole('button')
        .filter({ has: page.locator('strong') })
        .first()
        .click()
      await page
        .getByRole('textbox', { name: `${exerciseName} set 1 weight`, exact: true })
        .fill('100')
      await page.getByRole('textbox', { name: `${exerciseName} set 1 reps`, exact: true }).fill('5')
      await page.getByRole('button', { name: 'Complete exercise' }).click()
      await page.getByRole('button', { name: 'Finish workout' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
      await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

      // With a set behind it the block is read back rather than offered, and
      // says why.
      await openForEditing(exerciseName)
      await expect(page.getByRole('list', { name: 'How do you track it?' })).toBeVisible()
      await expect(page.getByRole('group', { name: 'How do you track it?' })).toHaveCount(0)
      await expect(
        page.getByRole('group', { name: 'Common measurement combinations' }),
      ).toHaveCount(0)
      await expect(
        page.getByText('Measurements stay as they are once sets are logged'),
      ).toBeVisible()
      await expectAccessible(page)

      // The name is not a unit of the recorded history, so it still saves.
      await page.locator('form input[type="text"]').first().fill(renamedExercise)
      await page.getByRole('button', { name: 'Save changes' }).click()
      await expect(page).toHaveURL(/\/exercises\/[0-9a-f-]+$/)
      await expect(page.getByText('Exercise updated')).toBeVisible()

      // And the set is still the lift it was logged as.
      await expect(page.getByRole('heading', { name: 'Logged sets' })).toBeVisible()
      await expect(page.getByText(/100\s*(kg|lbs)\s*×\s*5/)).toBeVisible()
    } finally {
      await deleteExercise(page, renamedExercise)
      await deleteExercise(page, exerciseName)
    }
  })

  test('deletes an exercise through the header menu while preserving workout history @mutation', async ({
    page,
  }) => {
    const exerciseName = uniqueName('E2E Deletion target')

    // Create the exercise and log it once so there is history to preserve.
    await page.goto('/exercises/create')
    await page.locator('form input[type="text"]').first().fill(exerciseName)
    await page.getByRole('button', { name: 'Create exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)

    await page.goto('/workouts/quick')
    await page.getByRole('button', { name: 'Choose exercise' }).click()
    const picker = page.getByRole('dialog', { name: 'Add exercise' })
    await picker.getByLabel('Search exercises').fill(exerciseName)
    await picker
      .getByRole('button')
      .filter({ has: page.locator('strong') })
      .first()
      .click()
    await page
      .getByRole('textbox', { name: `${exerciseName} set 1 weight`, exact: true })
      .fill('40')
    await page.getByRole('textbox', { name: `${exerciseName} set 1 reps`, exact: true }).fill('5')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    // Finishing always pauses on the confirmation sheet that carries the note.
    await page.getByRole('button', { name: 'Finish workout' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workoutURL = page.url()

    // The exercise page leads with history; management sits in the header menu.
    await page.goto('/exercises')
    await page.getByLabel('Search exercises').fill(exerciseName)
    await page.getByRole('link').filter({ hasText: exerciseName }).first().click()
    await expect(page.getByRole('heading', { name: 'Logged sets' })).toBeVisible()

    // The confirmation explains what deleting does before anything happens.
    await openExerciseActions(page)
    await page.getByRole('menuitem', { name: 'Delete exercise' }).click()
    // The menu fades out as the sheet opens, and a contrast check that catches
    // it mid-fade measures the transition rather than the design.
    await expect(page.getByRole('menu')).toHaveCount(0)
    const dialog = page.getByRole('dialog', { name: `Delete “${exerciseName}”?` })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(
      'The exercise is removed from your library and from every routine that includes it.',
    )
    await expect(dialog).toContainText(
      'Sets you have already logged are kept in your workout history.',
    )
    await expectAccessible(page)

    // Escape backs out from the keyboard, the cancel button by pointer, and
    // neither deletes anything.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await openExerciseActions(page)
    await page.getByRole('menuitem', { name: 'Delete exercise' }).click()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Logged sets' })).toBeVisible()

    // Confirming deletes, reports success, and removes it from the library.
    await openExerciseActions(page)
    await page.getByRole('menuitem', { name: 'Delete exercise' }).click()
    await dialog.getByRole('button', { name: 'Delete exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)
    await expect(page.getByText('Exercise deleted')).toBeVisible()
    await page.getByLabel('Search exercises').fill(exerciseName)
    await expect(page.getByText('No matching exercises')).toBeVisible()

    // The finished workout keeps the deleted exercise and its logged set.
    await page.goto(workoutURL)
    await expect(page.getByText(exerciseName, { exact: true })).toBeVisible()
    const setsTable = page.getByRole('table', { name: `${exerciseName} sets` })
    await expect(setsTable.getByRole('row', { name: /Set 1.*40\s*(kg|lbs)\s*5/ })).toBeVisible()
  })
})

// Exercises are picked into the block that trains them, through the sheet the
// session uses. `groupIndex` names which block's button to press.
const addRoutineExercise = async (
  page: Parameters<typeof logIn>[0],
  name?: string,
  groupIndex = 0,
  tracking?: 'Sets' | 'Timed' | 'Distance',
) => {
  await page.getByRole('button', { name: 'Add exercise' }).nth(groupIndex).click()
  const sheet = page.getByRole('dialog')

  // How the routine counts the work is chosen before the exercise is, so the
  // row arrives prescribed rather than needing a second visit.
  if (tracking) await sheet.getByRole('button', { name: tracking, exact: true }).click()
  if (name) await sheet.getByLabel('Search exercises').fill(name)
  // A blind pick feeds callers that log weight and reps, so the seeded cardio
  // exercise — whose set inputs are distance and time — stays out of it.
  const option = name
    ? sheet.getByRole('button').filter({ hasText: name })
    : sheet
        .getByRole('button')
        .filter({ has: page.locator('strong') })
        .filter({ hasNotText: 'Cardio' })

  const chosen = option.first()
  const chosenName = (await chosen.locator('strong').innerText()).trim()
  await chosen.click()
  await expect(sheet).toBeHidden()

  return chosenName
}

test.describe('routine lifecycle', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('creates, searches, updates, and deletes a routine @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Routine')
    const updatedName = `${routineName} Updated`

    await page.goto('/routines/create')
    await startRoutine(page, 'Blank')
    const saveButton = page.getByRole('button', { name: 'Create routine' })
    await expect(saveButton).toBeDisabled()
    await page.getByLabel('Routine name').fill(routineName)
    await addRoutineExercise(page)
    await addRoutineExercise(page)
    await expect(routineExercises(page)).toHaveCount(2)
    await saveButton.click()

    await expect(page).toHaveURL(/\/routines$/)
    await page.getByLabel('Search routines').fill(routineName)
    await expect(page.getByRole('heading', { name: routineName })).toBeVisible()
    await page.getByRole('heading', { name: routineName }).click()

    await expect(page.getByRole('heading', { name: 'Exercise order' })).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(2)
    await page.getByRole('link', { name: 'Edit exercises' }).click()
    await page.getByLabel('Routine name').fill(updatedName)
    await page.getByRole('button', { name: 'Save changes' }).click()

    await expect(page.getByRole('heading', { name: updatedName })).toBeVisible()
    await page.getByRole('button', { name: 'Delete' }).click()
    await acceptConfirmDialog(page, 'Delete')
    await expect(page).toHaveURL(/\/routines$/)
    await expect(page.getByRole('status')).toContainText('Routine deleted')
  })

  // The list's overflow menu used to be a hand-rolled <details>: it stayed open
  // until the same three dots were tapped again, and its panel opened upward
  // inside a card that clipped it.
  test("opens, dismisses and acts from a routine row's menu", async ({ page }) => {
    // A running plan decides what is up next, so the menu only offers to
    // choose once the seeded rotation is paused.
    await page.goto('/plans')
    await openPlanActions(page)
    await page.getByRole('menuitem', { name: 'Pause' }).click()
    await acceptConfirmDialog(page, 'Pause')
    await expect(page.getByRole('heading', { name: 'No active plan' })).toBeVisible()

    await page.goto('/routines')

    // The seed already marks a routine up next, and that card's menu has
    // nothing left to offer but editing, so the row acted on here is one that
    // is not it. Its id identifies it afterwards: seeded names repeat, and the
    // card stops matching "not up next" the moment the menu item is taken.
    const card = page.getByRole('article').filter({ hasNotText: 'Up next' }).first()
    const href = await card.getByRole('link').first().getAttribute('href')
    const id = href!.split('/').pop()
    // Once up next, the card links to the session it starts rather than here.
    const chosen = page.getByRole('article').filter({
      has: page.locator(`a[href="/routines/${id}"], a[href="/workouts/routine/${id}"]`),
    })

    const actions = card.getByRole('button', { name: 'Routine actions' })
    await actions.click()

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu).toHaveCSS('opacity', '1')

    // Opened upward inside a card that clipped, the panel's top was cut off.
    const panel = await menu.boundingBox()
    const viewport = page.viewportSize()
    expect(panel).not.toBeNull()
    expect(panel!.y).toBeGreaterThanOrEqual(0)
    expect(panel!.y + panel!.height).toBeLessThanOrEqual(viewport!.height)

    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    // The panel leaves on a transition, and the button only says it is closed
    // once that has run. Reopening before then toggles nothing, and the item
    // below is waited for until the test times out.
    await expect(actions).toHaveAttribute('aria-expanded', 'false')

    await actions.click()
    await expect(menu).toBeVisible()
    await expect(menu).toHaveCSS('opacity', '1')
    await page.getByRole('menuitem', { name: 'Set as up next' }).click()

    // The dashboard is asked again with the new preference, and the badge that
    // comes back survives a reload.
    await expect(chosen.getByText('Up next')).toBeVisible()
    await page.reload()
    await expect(chosen).toContainText('Up next')
  })

  // Reordering is a drag: the row carries a handle, and where it is dropped is
  // the order the routine is saved and read back in.
  test('drags an exercise into a new place and saves the order @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Drag')

    try {
      await page.goto('/routines/create')
      await startRoutine(page, 'Blank')
      await page.getByLabel('Routine name').fill(routineName)
      const first = await addRoutineExercise(page)
      const second = await addRoutineExercise(page)

      const rows = routineExercises(page)
      await expect(rows.first()).toContainText(first)

      await page
        .getByRole('button', { name: `Reorder ${second}`, exact: true })
        .dragTo(page.getByRole('button', { name: `Reorder ${first}`, exact: true }))
      await expect(rows.first()).toContainText(second)

      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page).toHaveURL(/\/routines$/)

      // Read back from the API rather than from the form that dragged it.
      await page.getByLabel('Search routines').fill(routineName)
      await page.getByRole('heading', { name: routineName }).click()
      await expect(page.getByRole('listitem').first()).toContainText(second)
    } finally {
      await page.goto('/routines')
      await page.getByLabel('Search routines').fill(routineName)
      const saved = page.getByRole('heading', { name: routineName })
      const noRoutines = page.getByRole('heading', { name: 'No matching routines' })
      if (await foundInSearch(saved, noRoutines)) {
        await saved.click()
        await page.getByRole('button', { name: 'Delete' }).click()
        await acceptConfirmDialog(page, 'Delete')
      }
    }
  })

  // The form's chrome: a save that a long routine cannot scroll away from, and
  // one way out — the nav bar's back row, which is the only one now that the
  // form's own "Cancel" is gone from the slot right beside it.
  test('keeps the save pinned and leaves by the back row @mutation', async ({ page }) => {
    await page.goto('/routines/create')
    await startRoutine(page, 'Blank')
    await page.getByLabel('Routine name').fill(uniqueName('E2E Pinned'))
    for (let added = 0; added < 4; added += 1) await addRoutineExercise(page)

    // Still in the viewport with the form scrolled to the top, which is where
    // the old save — parked under the last exercise — was not.
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(page.getByRole('button', { name: 'Create routine' })).toBeInViewport()

    await expect(page.getByRole('link', { name: 'Cancel' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Training' }).click()
    await expect(page).toHaveURL(/\/routines$/)
  })

  // Saving and deleting leave the screen rather than pushing where they go, so
  // back never walks into the saved form or the deleted routine, and the back
  // row is named after the entry it goes to rather than the screen last left.
  test('leaves a saved edit and a deleted routine out of history @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Back')
    const updatedName = `${routineName} Updated`

    await page.goto('/routines/create')
    await startRoutine(page, 'Blank')
    await page.getByLabel('Routine name').fill(routineName)
    await addRoutineExercise(page)
    await page.getByRole('button', { name: 'Create routine' }).click()
    await expect(page).toHaveURL(/\/routines$/)

    await page.getByLabel('Search routines').fill(routineName)
    await page.getByRole('heading', { name: routineName }).click()
    await expect(page).toHaveURL(/\/routines\/[^/]+$/)
    const routineURL = page.url()

    await page.getByRole('link', { name: 'Edit exercises' }).click()
    await page.getByLabel('Routine name').fill(updatedName)
    await page.getByRole('button', { name: 'Save changes' }).click()

    await expect(page).toHaveURL(routineURL)
    await expect(page.getByRole('heading', { name: updatedName })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Routines', exact: true })).toBeVisible()

    await page.goBack()
    await expect(page).toHaveURL(/\/routines$/)
    await page.goForward()
    await expect(page.getByRole('heading', { name: updatedName })).toBeVisible()

    await page.getByRole('button', { name: 'Delete' }).click()
    await acceptConfirmDialog(page, 'Delete')
    await expect(page).toHaveURL(/\/routines$/)
    await expect(page.getByRole('status')).toContainText('Routine deleted')

    // Back from the list goes to where the list was opened from — Home, after
    // signing in — and not to the routine just deleted.
    await page.goBack()
    await expect(page).toHaveURL(/\/home$/)
  })

  // The walk-run of the ticket, end to end: a longer first walk and a block
  // repeated, built as one routine rather than as two groups, saved, read back,
  // and reopened still in the shape it was built in. The recorded reading it
  // produces is the seeded session the test below reads.
  test('builds a warm-up and a repeating block as one routine @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Intervals')
    const walk = uniqueName('E2E Intervals walk')
    const run = uniqueName('E2E Intervals run')

    try {
      for (const exercise of [walk, run]) {
        await page.goto('/exercises/create')
        await page.locator('form input[type="text"]').first().fill(exercise)
        await page.getByRole('button', { name: 'Create exercise' }).click()
        await expect(page).toHaveURL(/\/exercises$/)
      }

      await page.goto('/routines/create')
      await startRoutine(page, 'Intervals')
      await page.getByLabel('Routine name').fill(routineName)

      // The shape laid out three blocks, named for what they are.
      await expect(page.getByRole('button', { name: 'Add exercise' })).toHaveCount(3)
      await expect(blockChip(page, 'Warm-up')).toBeVisible()
      await expect(blockChip(page, 'Repeat')).toBeVisible()
      await expect(blockChip(page, 'Cool-down')).toBeVisible()

      // A five-minute walk to warm up, then a minute's run and two minutes'
      // walk, five times through. A timed exercise arrives held for half a
      // minute, so the steps are what it takes to get from there. The same walk
      // is trained in two blocks, so each row's own chip opens the one being
      // set.
      const setHold = async (chip: Locator, steps: number, value: string) => {
        await chip.click()
        await stepRest(page, 'Held for', 'Add', steps)
        await closeSheet(page)
        await expect(chip).toContainText(value)
      }

      await addRoutineExercise(page, walk, 0, 'Timed')
      await setHold(exerciseChip(page, walk).first(), 9, '5:00')
      await addRoutineExercise(page, run, 1, 'Timed')
      await addRoutineExercise(page, walk, 1, 'Timed')
      await setHold(exerciseChip(page, run), 1, '1:00')
      await setHold(exerciseChip(page, walk).last(), 3, '2:00')

      await blockChip(page, 'Repeat').click()
      await stepRounds(page, 'Add', 2)
      await expect(page.getByText('Worked through 5 times')).toBeVisible()
      await closeSheet(page)
      await expect(page.getByText('One set of each, 5 times through')).toBeVisible()

      // The last walk is dropped, so the session ends on the run: ten intervals
      // rather than eleven, and eighteen minutes rather than twenty.
      await expect(page.getByText('10 intervals')).toBeVisible()
      await expect(page.getByText('≈ 18 min planned')).toBeVisible()

      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page).toHaveURL(/\/routines$/)

      // Reopened for editing, the builder shows the blocks it was built with —
      // names, rounds and skip included — and never asks what to start from.
      await page.getByLabel('Search routines').fill(routineName)
      await page.getByRole('heading', { name: routineName }).click()
      await page.getByRole('link', { name: 'Edit exercises' }).click()

      await expect(page.getByText('Start from')).toHaveCount(0)
      await expect(blockChip(page, 'Warm-up')).toBeVisible()
      await expect(blockChip(page, 'Repeat')).toBeVisible()
      // The cool-down was never filled in, so it is not part of the routine.
      await expect(blockChip(page, 'Cool-down')).toHaveCount(0)
      await expect(page.getByText('10 intervals')).toBeVisible()

      await blockChip(page, 'Repeat').click()
      await expect(page.getByRole('spinbutton', { name: 'Rounds' })).toHaveText('5')
      await expect(
        page.getByRole('switch', { name: 'Skip last exercise on final round' }),
      ).toBeChecked()
      await closeSheet(page)
    } finally {
      await deleteRoutine(page, routineName)
      await deleteExercise(page, walk)
      await deleteExercise(page, run)
    }
  })

  // The whole circuit, end to end: built in groups and prescribed for a number
  // of rounds, saved, read back, and then trained one round at a time until the
  // last round walks the block out.
  //
  // It brings its own exercises rather than borrowing seeded ones: a saved
  // workout becomes the previous session for whatever it was logged against,
  // and that is what later tests autofill from.
  test('builds a circuit and trains it a round at a time @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Circuit')
    const first = uniqueName('E2E Circuit press')
    const second = uniqueName('E2E Circuit squat')

    try {
      for (const exercise of [first, second]) {
        await page.goto('/exercises/create')
        await page.locator('form input[type="text"]').first().fill(exercise)
        await page.getByRole('button', { name: 'Create exercise' }).click()
        await expect(page).toHaveURL(/\/exercises$/)
      }

      await page.goto('/routines/create')
      await startRoutine(page, 'Circuit')
      await page.getByLabel('Routine name').fill(routineName)
      // A circuit rotates through stations held against the clock, so that is
      // what an exercise added to one arrives as.
      await addRoutineExercise(page, first)
      await addRoutineExercise(page, second)
      await expect(routineExercises(page)).toHaveCount(2)
      await expect(exerciseChip(page, first)).toContainText('Timed')

      await exerciseChip(page, first).click()
      await stepRest(page, 'Held for', 'Add', 3)
      await closeSheet(page)
      await expect(exerciseChip(page, first)).toContainText('2:00')

      await blockChip(page, 'Block A').click()
      await stepRest(page, 'Rest after each exercise', 'Add')
      await stepRest(page, 'Rest after each round', 'Add')
      // A new circuit arrives prescribed for three rounds; two is enough here.
      await expect(page.getByRole('spinbutton', { name: 'Rounds' })).toHaveText('3')
      await stepRounds(page, 'Subtract')
      await closeSheet(page)

      await page.getByRole('button', { name: 'Create routine' }).click()

      await expect(page).toHaveURL(/\/routines$/)
      await page.getByLabel('Search routines').fill(routineName)
      await page.getByRole('heading', { name: routineName }).click()

      // Saved, read back from the API, and described in the words it was built
      // with — the prescription included.
      await expect(page.getByText('Circuit · 2 rounds', { exact: true })).toBeVisible()
      await expect(
        page.getByText('Rest 30s between exercises · Rest 120s between rounds'),
      ).toBeVisible()

      // Reopened for editing, the builder shows the circuit as a circuit rather
      // than as the plain block a routine starts as, and a change to it is
      // saved as one.
      await page.getByRole('link', { name: 'Edit exercises' }).click()
      await expect(page.getByText('One set of each, 2 times through')).toBeVisible()
      await expect(routineExercises(page)).toHaveCount(2)
      // The hold came back with the routine, for the one row it was set on.
      await expect(exerciseChip(page, first)).toContainText('2:00')
      await expect(exerciseChip(page, second)).toContainText('0:30')

      await blockChip(page, 'Block A').click()
      await expect(page.getByRole('spinbutton', { name: 'Rounds' })).toHaveText('2')
      await stepRest(page, 'Rest after each round', 'Subtract', 3)
      await closeSheet(page)
      await page.getByRole('button', { name: 'Save changes' }).click()

      await expect(
        page.getByText('Rest 30s between exercises · Rest 30s between rounds'),
      ).toBeVisible()

      await page.getByRole('link', { name: 'Start workout' }).click()
      await expect(page.getByText('Round 1 of 2', { exact: true })).toBeVisible()

      // The circuit is walked a round at a time: the open round holds a row for
      // every exercise in it, and the rounds still to come sit folded below.
      const complete = page.locator('button[type="submit"]')
      await expect(complete).toHaveText('Complete round')
      const round = (number: number) =>
        page.getByRole('button', { name: new RegExp(`Round ${number}(?!\\d)`) })
      await expect(round(1)).toHaveAttribute('aria-expanded', 'true')
      await expect(round(2)).toHaveAttribute('aria-expanded', 'false')
      await expect(
        page.getByRole('textbox', { name: `${second} set 1 weight`, exact: true }),
      ).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: `${first} set 2 weight`, exact: true }),
      ).toHaveCount(0)

      await page.getByRole('textbox', { name: `${first} set 1 weight`, exact: true }).fill('25')
      await page.getByRole('textbox', { name: `${first} set 1 reps`, exact: true }).fill('8')
      // A set inside the round is the walk to the next exercise, and rests for
      // it.
      await expect(page.getByRole('region', { name: 'Rest timer' })).toBeVisible()

      await page.getByRole('textbox', { name: `${second} set 1 weight`, exact: true }).fill('30')
      await page.getByRole('textbox', { name: `${second} set 1 reps`, exact: true }).fill('6')
      await complete.click()

      // The round that closed folds down to what was logged in it, and the
      // last round is the end of the block, so the button that closes it says
      // so — and pressing it ticks off every exercise at once.
      await expect(page.getByText('Round 2 of 2', { exact: true })).toBeVisible()
      await expect(page.getByText('25 kg × 8 / 30 kg × 6')).toBeVisible()
      await expect(round(2)).toHaveAttribute('aria-expanded', 'true')
      await expect(complete).toHaveText('Complete circuit')

      await page.getByRole('textbox', { name: `${first} set 2 weight`, exact: true }).fill('25')
      await page.getByRole('textbox', { name: `${first} set 2 reps`, exact: true }).fill('8')
      await page.getByRole('textbox', { name: `${second} set 2 weight`, exact: true }).fill('30')
      await page.getByRole('textbox', { name: `${second} set 2 reps`, exact: true }).fill('6')

      await complete.click()
      await expect(page.getByRole('button', { name: 'Complete circuit' })).toHaveCount(0)
      await expect(page.getByText('Circuit completed')).toBeVisible()
      await expect(complete).toHaveText('Finish workout')

      await page.getByRole('button', { name: 'Finish workout' }).first().click()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
      await expect(page).toHaveURL(/\/workouts\//)

      // The saved workout reads as the block it was trained in, round by round,
      // rather than as two unrelated exercises each with its sets.
      await expect(page.getByText('Circuit · 2 rounds')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Round 1' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Round 2' })).toBeVisible()
      await expect(page.getByText('25 kg × 8').first()).toBeVisible()
      await expect(page.getByText('30 kg × 6').first()).toBeVisible()

      await page.getByRole('button', { name: 'Workout actions' }).click()
      await page.getByRole('menuitem', { name: 'Delete workout' }).click()
      await acceptConfirmDialog(page, 'Delete workout')
      await expect(page.getByRole('status')).toContainText('Workout deleted')
    } finally {
      await page.goto('/routines')
      await page.getByLabel('Search routines').fill(routineName)
      const savedRoutine = page.getByRole('heading', { name: routineName })
      const noRoutines = page.getByRole('heading', { name: 'No matching routines' })
      if (await foundInSearch(savedRoutine, noRoutines)) {
        await savedRoutine.click()
        await page.getByRole('button', { name: 'Delete' }).click()
        await acceptConfirmDialog(page, 'Delete')
        await expect(page.getByRole('status')).toContainText('Routine deleted')
      }
      await deleteExercise(page, second)
      await deleteExercise(page, first)
    }
  })

  // The name is the athlete's own word for the block, and the workout keeps its
  // own copy of the blocks it was trained in: named in the builder, trained,
  // and read back off the saved session rather than off the routine.
  test('carries a block’s name onto the workout it was trained in @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Named')
    const lift = uniqueName('E2E Named press')
    const second = uniqueName('E2E Named row')

    try {
      for (const name of [lift, second]) {
        await page.goto('/exercises/create')
        await page.locator('form input[type="text"]').first().fill(name)
        await page.getByRole('button', { name: 'Create exercise' }).click()
        await expect(page).toHaveURL(/\/exercises$/)
      }

      await page.goto('/routines/create')
      await startRoutine(page, 'Blank')
      await page.getByLabel('Routine name').fill(routineName)
      await addRoutineExercise(page, lift)

      // One straight block is read as the plain session it is rather than as a
      // block, so a routine that is read as its blocks is what a block's name
      // is read off: two of them.
      await page.getByRole('button', { name: 'Add block' }).click()
      await addRoutineExercise(page, second, 1)

      await blockChip(page, 'Block A').click()
      await page.getByLabel('Block name').fill('Warm-up')
      await closeSheet(page)
      await expect(blockChip(page, 'Warm-up')).toBeVisible()

      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page).toHaveURL(/\/routines$/)
      await page.getByLabel('Search routines').fill(routineName)
      await page.getByRole('heading', { name: routineName }).click()
      await expect(page.getByText('Warm-up', { exact: true })).toBeVisible()

      await page.getByRole('link', { name: 'Start workout' }).click()
      await page.getByRole('textbox', { name: `${lift} set 1 weight`, exact: true }).fill('40')
      await page.getByRole('textbox', { name: `${lift} set 1 reps`, exact: true }).fill('10')

      // A block with no work logged in it is not part of the session that
      // happened, so the second block is trained too — the session opens one
      // exercise at a time, and ticking the first off opens it.
      await page.getByRole('button', { name: 'Complete exercise' }).first().click()
      await page.getByRole('textbox', { name: `${second} set 1 weight`, exact: true }).fill('30')
      await page.getByRole('textbox', { name: `${second} set 1 reps`, exact: true }).fill('8')

      await page.getByRole('button', { name: 'Finish workout' }).first().click()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
      await expect(page).toHaveURL(/\/workouts\//)

      // Stored on the workout rather than read off the routine: the session
      // used to come back as "Block A" however the athlete had named it.
      await expect(page.getByText('Warm-up', { exact: true })).toBeVisible()
      await expect(page.getByText('Block A', { exact: true })).toHaveCount(0)

      await page.reload()
      await expect(page.getByText('Warm-up', { exact: true })).toBeVisible()

      await page.getByRole('button', { name: 'Workout actions' }).click()
      await page.getByRole('menuitem', { name: 'Delete workout' }).click()
      await acceptConfirmDialog(page, 'Delete workout')
      await expect(page.getByRole('status')).toContainText('Workout deleted')
    } finally {
      await page.goto('/routines')
      await page.getByLabel('Search routines').fill(routineName)
      const savedRoutine = page.getByRole('heading', { name: routineName })
      const noRoutines = page.getByRole('heading', { name: 'No matching routines' })
      if (await foundInSearch(savedRoutine, noRoutines)) {
        await savedRoutine.click()
        await page.getByRole('button', { name: 'Delete' }).click()
        await acceptConfirmDialog(page, 'Delete')
        await expect(page.getByRole('status')).toContainText('Routine deleted')
      }
      await deleteExercise(page, second)
      await deleteExercise(page, lift)
    }
  })

  // Both rests belong to the routine: how long a lift rests between its sets,
  // and how long the block pauses on the way to the next lift. Built, saved,
  // read back, and then trained with both lengths on the clock.
  test('rests for the lengths the routine gives an exercise @mutation', async ({ page }) => {
    const routineName = uniqueName('E2E Rest')
    const lift = uniqueName('E2E Rest press')
    const second = uniqueName('E2E Rest row')

    try {
      for (const name of [lift, second]) {
        await page.goto('/exercises/create')
        await page.locator('form input[type="text"]').first().fill(name)
        await page.getByRole('button', { name: 'Create exercise' }).click()
        await expect(page).toHaveURL(/\/exercises$/)
      }

      await page.goto('/routines/create')
      await startRoutine(page, 'Blank')
      await page.getByLabel('Routine name').fill(routineName)
      await addRoutineExercise(page, lift)
      await addRoutineExercise(page, second)

      // Read off a clock, and a real value from the moment it is picked rather
      // than a placeholder for a length written down somewhere else.
      await expect(exerciseChip(page, lift)).toContainText('1:30 rest')
      await exerciseChip(page, lift).click()
      await stepRest(page, 'Rest between sets', 'Add', 7)
      await expect(restValue(page, 'Rest between sets')).toHaveText('5:00')
      await closeSheet(page)
      await expect(exerciseChip(page, lift)).toContainText('5:00 rest')

      // A block says how long it pauses between exercises too, without having
      // to be turned into a circuit first.
      await blockChip(page, 'Block A').click()
      const between = restValue(page, 'Rest after each exercise')
      await expect(between).toHaveText('0:00')
      await stepRest(page, 'Rest after each exercise', 'Add', 4)
      await expect(between).toHaveText('2:00')
      await closeSheet(page)

      await page.getByRole('button', { name: 'Create routine' }).click()

      await expect(page).toHaveURL(/\/routines$/)
      await page.getByLabel('Search routines').fill(routineName)
      await page.getByRole('heading', { name: routineName }).click()

      // Saved and read back from the API: reopening the builder shows the
      // routine's own answers rather than a default.
      await page.getByRole('link', { name: 'Edit exercises' }).click()
      await expect(exerciseChip(page, lift)).toContainText('5:00 rest')
      await expect(blockChip(page, 'Block A')).toContainText('2:00 rest')
      await page.getByRole('button', { name: 'Save changes' }).click()

      await page.getByRole('link', { name: 'Start workout' }).click()
      await page.getByRole('textbox', { name: `${lift} set 1 weight`, exact: true }).fill('40')
      await page.getByRole('textbox', { name: `${lift} set 1 reps`, exact: true }).fill('10')

      // Five minutes, not the ninety seconds it started at.
      const restTimer = page.getByRole('region', { name: 'Rest timer' })
      await expect(restTimer).toContainText(/0[45]:\d\d/)

      // Moving on rests for the block's length instead, which is the pause
      // between one exercise and the next rather than between two sets.
      await page.getByRole('button', { name: 'Complete exercise' }).first().click()
      await expect(restTimer).toContainText(/0[12]:\d\d/)

      await page.getByRole('button', { name: 'Finish workout' }).first().click()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
      await expect(page).toHaveURL(/\/workouts\//)

      await page.getByRole('button', { name: 'Workout actions' }).click()
      await page.getByRole('menuitem', { name: 'Delete workout' }).click()
      await acceptConfirmDialog(page, 'Delete workout')
      await expect(page.getByRole('status')).toContainText('Workout deleted')
    } finally {
      await page.goto('/routines')
      await page.getByLabel('Search routines').fill(routineName)
      const savedRoutine = page.getByRole('heading', { name: routineName })
      const noRoutines = page.getByRole('heading', { name: 'No matching routines' })
      if (await foundInSearch(savedRoutine, noRoutines)) {
        await savedRoutine.click()
        await page.getByRole('button', { name: 'Delete' }).click()
        await acceptConfirmDialog(page, 'Delete')
        await expect(page.getByRole('status')).toContainText('Routine deleted')
      }
      await deleteExercise(page, second)
      await deleteExercise(page, lift)
    }
  })
})

test.describe('plan lifecycle', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('builds an ordered loop, activates, pauses, updates, and deletes it @mutation', async ({
    page,
  }) => {
    const planName = uniqueName('E2E Plan')
    const updatedPlanName = `${planName} Updated`

    await page.goto('/plans/create')
    await page.getByLabel('Plan name').fill(planName)
    await page.getByRole('button', { name: 'Add routine' }).click()
    let picker = page.getByRole('dialog', { name: 'Choose a routine' })
    const firstOption = picker.getByRole('button').filter({ has: page.locator('strong') })
    const firstRoutineName = (await firstOption.first().locator('strong').innerText()).trim()
    await firstOption.first().click()

    await page.getByRole('button', { name: 'Add routine' }).click()
    picker = page.getByRole('dialog', { name: 'Choose a routine' })
    const secondOption = picker.getByRole('button').filter({ has: page.locator('strong') })
    const secondRoutineName = (await secondOption.first().locator('strong').innerText()).trim()
    await secondOption.first().click()

    // The plan's order is the only list on the builder.
    const order = page.getByRole('listitem')
    await expect(order).toHaveCount(2)
    await order
      .nth(1)
      .getByRole('button', { name: /^Reorder / })
      .press('ArrowUp')
    await page.getByRole('button', { name: 'Create plan' }).click()

    await expect(page.getByRole('heading', { name: planName })).toBeVisible()
    const viewOrder = page.getByRole('listitem')
    await expect(viewOrder.first()).toContainText(secondRoutineName)
    await expect(viewOrder.nth(1)).toContainText(firstRoutineName)

    await page.getByRole('button', { name: 'Make active' }).click()
    await acceptConfirmDialog(page, 'Make active')
    await expect(page.getByText('Active plan', { exact: true })).toBeVisible()
    await expect(page.getByRole('listitem').first()).toContainText('UP NEXT')

    await page.goto('/plans')
    const activePlanCard = page
      .locator('section')
      // The card's status pill. It used to be found by an "ACTIVE PLAN"
      // eyebrow above the plan's name, which said the same thing as the pill
      // beside it and is gone.
      .filter({ has: page.getByText('Active', { exact: true }) })
    await expect(activePlanCard).toContainText(planName)
    await expect(activePlanCard).toContainText(secondRoutineName)
    await openPlanActions(page)
    await page.getByRole('menuitem', { name: 'Pause' }).click()
    await acceptConfirmDialog(page, 'Pause')
    await expect(page.getByRole('heading', { name: 'No active plan' })).toBeVisible()

    await page.getByRole('link', { name: new RegExp(planName) }).click()
    await page.getByRole('link', { name: 'Edit plan' }).click()
    await page.getByLabel('Plan name').fill(updatedPlanName)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('heading', { name: updatedPlanName })).toBeVisible()

    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await acceptConfirmDialog(page, 'Delete plan')
    await expect(page).toHaveURL(/\/plans$/)
    await expect(page.getByText(updatedPlanName)).toHaveCount(0)
  })

  // The Plans tab follows a plan as well as managing it: the card saying what
  // is up next is also where it is skipped, and where it starts as the plan's.
  test('skips and starts the routine up next from the Plans tab @mutation', async ({ page }) => {
    const planName = uniqueName('E2E Follow Plan')

    await page.goto('/plans/create')
    await page.getByLabel('Plan name').fill(planName)
    const routineNames: string[] = []
    for (let pick = 0; pick < 2; pick++) {
      await page.getByRole('button', { name: 'Add routine' }).click()
      const picker = page.getByRole('dialog', { name: 'Choose a routine' })
      const option = picker
        .getByRole('button')
        .filter({ has: page.locator('strong') })
        .first()
      routineNames.push((await option.locator('strong').innerText()).trim())
      await option.click()
      await expect(picker).toBeHidden()
    }
    await page.getByRole('button', { name: 'Create plan' }).click()
    await expect(page.getByRole('heading', { name: planName })).toBeVisible()
    const planURL = new URL(page.url()).pathname
    const planID = planURL.split('/').pop()!
    await page.getByRole('button', { name: 'Make active' }).click()
    await acceptConfirmDialog(page, 'Make active')
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

    await page.goto('/plans')
    const card = page.locator('section').filter({ hasText: planName })
    await expect(card).toContainText('Routine 1 of 2')
    await expect(card).toContainText(routineNames[0])

    await card.getByRole('button', { name: 'Skip to next' }).click()
    await acceptConfirmDialog(page, 'Skip')
    await expect(card).toContainText('Routine 2 of 2')
    await expect(card).toContainText(routineNames[1])

    await card.getByRole('link', { name: 'Start routine' }).click()
    await expect(page).toHaveURL(new RegExp(`/workouts/routine/[0-9a-f-]{36}\\?plan_id=${planID}$`))
    await expect(page.getByRole('button', { name: 'Leave workout?' })).toBeVisible()
    await page.getByRole('button', { name: 'Leave workout?' }).click()
    await page.getByRole('button', { name: 'Discard workout' }).click()
    await page.getByRole('button', { name: 'Discard workout' }).click()
    await expect(page).toHaveURL(/\/workout$/)

    await page.goto(planURL)
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await acceptConfirmDialog(page, 'Delete plan')
    await expect(page).toHaveURL(/\/plans$/)
  })

  // A running plan overrules the athlete's own pick, so a routine's page only
  // offers one once the plan is paused.
  test("leaves a routine's page to the plan until it is paused @mutation", async ({ page }) => {
    const planName = uniqueName('E2E Up Next Plan')
    const planned = uniqueName('E2E Planned')
    const chosen = uniqueName('E2E Chosen')
    const routineURLs: string[] = []

    for (const name of [planned, chosen]) {
      await page.goto('/routines/create')
      await startRoutine(page, 'Blank')
      await page.getByLabel('Routine name').fill(name)
      await addRoutineExercise(page)
      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page).toHaveURL(/\/routines$/)
      await page.getByLabel('Search routines').fill(name)
      await page.getByRole('heading', { name }).click()
      await expect(page).toHaveURL(/\/routines\/[0-9a-f-]{36}$/)
      routineURLs.push(page.url())
    }
    const [plannedURL, chosenURL] = routineURLs

    await page.goto('/plans/create')
    await page.getByLabel('Plan name').fill(planName)
    await page.getByRole('button', { name: 'Add routine' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a routine' })
    await picker.getByRole('button').filter({ hasText: planned }).click()
    await expect(picker).toBeHidden()
    await page.getByRole('button', { name: 'Create plan' }).click()
    await expect(page.getByRole('heading', { name: planName })).toBeVisible()
    const planURL = page.url()
    await page.getByRole('button', { name: 'Make active' }).click()
    await acceptConfirmDialog(page, 'Make active')
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

    const makeUpNext = page.getByRole('button', { name: 'Set as up next' })
    await page.goto(plannedURL)
    await expect(page.getByText('Up next', { exact: true })).toBeVisible()
    await expect(makeUpNext).toHaveCount(0)

    // The button is absent before the dashboard answers too, so wait for it.
    const dashboard = page.waitForResponse(/GetDashboard$/)
    await page.goto(chosenURL)
    await (await dashboard).finished()
    await expect(page.getByRole('link', { name: 'Start workout' })).toBeVisible()
    await expect(makeUpNext).toHaveCount(0)

    await page.goto(planURL)
    await page.getByRole('button', { name: 'Pause' }).click()
    await acceptConfirmDialog(page, 'Pause')
    await expect(page.getByRole('button', { name: 'Make active' })).toBeVisible()

    await page.goto(chosenURL)
    await makeUpNext.click()
    await expect(page.getByRole('status')).toContainText(`${chosen} is up next`)
    await expect(page.getByText('Up next', { exact: true })).toBeVisible()

    await page.goto('/home')
    await expect(
      page.getByRole('list', { name: 'Routines to train next' }).getByRole('listitem').first(),
    ).toContainText(chosen)
    await waitForHome(page)

    await page.goto(planURL)
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await acceptConfirmDialog(page, 'Delete plan')
    await expect(page).toHaveURL(/\/plans$/)
    await deleteRoutine(page, planned)
    await deleteRoutine(page, chosen)
  })

  // Deleting a routine is the one way a rotation changes without the athlete
  // editing it. It used to shift the plan onto a routine it was not on, or
  // strand it past the end of what was left, where nothing rotated it again.
  test('keeps a plan on its routine when another one is deleted @mutation', async ({ page }) => {
    const planName = uniqueName('E2E Delete Plan')
    const firstRoutine = uniqueName('E2E First')
    const secondRoutine = uniqueName('E2E Second')

    for (const name of [firstRoutine, secondRoutine]) {
      await page.goto('/routines/create')
      await startRoutine(page, 'Blank')
      await page.getByLabel('Routine name').fill(name)
      await addRoutineExercise(page)
      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page).toHaveURL(/\/routines$/)
    }

    await page.goto('/plans/create')
    await page.getByLabel('Plan name').fill(planName)
    for (const name of [firstRoutine, secondRoutine]) {
      await page.getByRole('button', { name: 'Add routine' }).click()
      const picker = page.getByRole('dialog', { name: 'Choose a routine' })
      await picker.getByRole('button').filter({ hasText: name }).click()
      await expect(picker).toBeHidden()
    }
    await page.getByRole('button', { name: 'Create plan' }).click()
    await expect(page.getByRole('heading', { name: planName })).toBeVisible()

    const planURL = new URL(page.url()).pathname
    await page.getByRole('button', { name: 'Make active' }).click()
    await acceptConfirmDialog(page, 'Make active')
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

    // Move the plan onto the second routine, so a rotation re-read without the
    // first one would offer the wrong routine — or nothing at all.
    await page.goto('/workout')
    await page.getByRole('button', { name: 'Skip this routine' }).click()
    await acceptConfirmDialog(page, 'Skip')
    await expect(page.getByRole('heading', { name: secondRoutine })).toBeVisible()

    await deleteRoutine(page, firstRoutine)

    await page.goto(planURL)
    const order = page.getByRole('listitem')
    await expect(order).toHaveCount(1)
    await expect(order.first()).toContainText(secondRoutine)
    await expect(order.first()).toContainText('UP NEXT')
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

    // And the rotation still turns, rather than being stuck past its own end.
    await page.goto('/workout')
    await expect(page.getByRole('heading', { name: secondRoutine })).toBeVisible()

    // The last routine leaves the plan with nothing to train, so it stops
    // being the plan the athlete is following.
    await deleteRoutine(page, secondRoutine)
    await page.goto(planURL)
    await expect(
      page.getByText('Every routine this plan trained has been deleted. Edit the plan to add one.'),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pause' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Your repeating sequence' })).toHaveCount(0)
    // Following it again would put it straight back into a state where it
    // cannot say what to train next, so it is not offered.
    await expect(page.getByRole('button', { name: 'Make active' })).toHaveCount(0)
    // Scoped to this plan's own card: the list holds the seeded rotation too,
    // and that one is still a plan there is something to follow.
    await page.goto('/plans')
    const planCard = page.getByRole('article').filter({ hasText: planName })
    await expect(planCard.getByRole('link', { name: new RegExp(planName) })).toBeVisible()
    await expect(planCard.getByRole('button', { name: 'Make active' })).toHaveCount(0)
    await page.goto(planURL)

    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await acceptConfirmDialog(page, 'Delete plan')
    await expect(page).toHaveURL(/\/plans$/)
  })

  // Not-found is the one answer that means the plan is gone, and it is an
  // answer: the screen says so and stays where it is, rather than replacing
  // the history entry that would have taken the athlete back.
  test('says a plan nobody has is gone, without leaving the screen', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    const missing = '/plans/8eb869b2-b5b8-405f-a744-0dab20a4f406'

    await page.goto(missing)

    await expect(page.getByRole('heading', { name: 'Plan unavailable' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'View plans' })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`${missing}$`))
  })

  // A server error says nothing about whether the plan exists. Both plan
  // screens used to read it as "gone" and send the reader back to the list.
  test('offers a retry when a plan does not load', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)

    // Refused until the retry rather than once: the dev server runs the app
    // under StrictMode, where the screen's load effect fires twice, and a
    // single refusal is spent by the first of the two.
    let refusing = true
    await page.route('**/api.v1.RoutineService/GetPlan', async (route) => {
      if (refusing) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
        return
      }
      await route.continue()
    })

    await page.goto('/plans')
    // Whichever plan the seed left behind: the active one is linked as "View
    // plan", a paused one under its own name, and either is a real plan.
    await page.locator('a[href^="/plans/"]:not([href="/plans/create"])').first().click()

    const failure = page.getByRole('alert').filter({ hasText: 'Something went wrong' })
    await expect(failure).toBeVisible()
    await expect(page).toHaveURL(/\/plans\/[0-9a-f-]{36}$/)

    refusing = false
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'Delete plan' })).toBeVisible()
  })
})
