import {
  acceptConfirmDialog,
  allowRuntimeErrors,
  boxOf,
  expect,
  logIn,
  logInAs,
  newUserEmail,
  openExerciseActions,
  openPlanActions,
  resetSeedData,
  scrollToListEnd,
  seedPassword,
  test,
  testCreatedName,
  uniqueName,
} from './fixtures'

test.beforeAll(resetSeedData)

// Shared handles for a screen built almost entirely of anonymous grid cells.
type E2EPage = Parameters<typeof logIn>[0]

// The picker's options are the buttons that name something; its close and
// load-more controls carry no name of their own.
const pickerOptions = (page: E2EPage, dialog: ReturnType<E2EPage['getByRole']>) =>
  dialog.getByRole('button').filter({ has: page.locator('strong') })

const openExerciseName = async (page: E2EPage) =>
  (await page.getByRole('button', { expanded: true }).locator('strong').innerText()).trim()

// One header per station, in session order. Two exercises may carry the same
// title, so position is what tells the stations apart; a name is not.
const stationHeaders = (page: E2EPage) => page.locator('button[aria-expanded]')

// The unit is a label on the field, so it lives in the field's own box beside
// the input rather than anywhere nameable.
const unitFieldFor = (page: E2EPage, label: string) =>
  page.getByRole('textbox', { name: label, exact: true }).locator('xpath=..')

const setRow = (page: E2EPage, number: number) =>
  page.getByRole('button', { name: `Remove set ${number}` }).locator('xpath=..')

const sectionWithHeading = (page: E2EPage, heading: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: heading }) })

const addFirstExercise = async (page: E2EPage) => {
  await page.getByRole('button', { name: 'Choose exercise' }).click()
  const picker = page.getByRole('dialog', { name: 'Add exercise' })
  // The callers log weight and reps, so the seeded cardio exercise — whose
  // set inputs are distance and time — must never be the one picked. Nor must
  // an exercise another test made and failed to delete: newest-first puts a
  // leftover at the front, and the caller then times out on a field that a
  // distance exercise does not have.
  const option = pickerOptions(page, picker)
    .filter({ hasNotText: 'Cardio' })
    .filter({ hasNotText: testCreatedName })
    .first()
  const name = (await option.locator('strong').innerText()).trim()
  await option.click()
  return name
}

// The one exercise a test made for itself, which the library offers among all
// the others rather than first.
const addExerciseNamed = async (page: E2EPage, name: string) => {
  await page.getByRole('button', { name: 'Choose exercise' }).click()
  const picker = page.getByRole('dialog', { name: 'Add exercise' })
  await picker.getByLabel('Search exercises').fill(name)
  await pickerOptions(page, picker).first().click()
}

// The seeded cardio exercise, whose set inputs are distance and time rather
// than the weight and reps addFirstExercise deliberately avoids.
const addCardioExercise = async (page: E2EPage) => {
  await page.getByRole('button', { name: 'Choose exercise' }).click()
  const picker = page.getByRole('dialog', { name: 'Add exercise' })
  const option = pickerOptions(page, picker).filter({ hasText: 'Cardio' }).first()
  const name = (await option.locator('strong').innerText()).trim()
  await option.click()
  return name
}

// The stat is shown the way a runner reads it, so a total under a kilometre
// comes back in metres.
const kilometresIn = async (stat: ReturnType<E2EPage['locator']>) => {
  const text = (await stat.innerText()).trim()
  const value = Number(text.replace(/[^\d.]/g, ''))
  return text.endsWith('km') ? value : value / 1000
}

// Finishing always pauses on the confirmation sheet that carries the note.
const finishAndSave = async (page: Parameters<typeof logIn>[0]) => {
  await page.getByRole('button', { name: 'Finish workout' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
}

// Stepping out of the session without discarding it, which is what hands the
// global navigation back.
const leaveInBackground = async (page: E2EPage) => {
  await page.getByRole('button', { name: 'Leave workout?' }).click()
  await page
    .getByRole('dialog', { name: 'Leave workout?' })
    .getByRole('button', { name: 'Continue in the background' })
    .click()
  await expect(page).toHaveURL(/\/home$/)
}

const logFirstSet = async (
  page: Parameters<typeof logIn>[0],
  exerciseName: string,
  weight = '25',
  repetitions = '8',
) => {
  await page
    .getByRole('textbox', { name: `${exerciseName} set 1 weight`, exact: true })
    .fill(weight)
  await page
    .getByRole('textbox', { name: `${exerciseName} set 1 reps`, exact: true })
    .fill(repetitions)
}

test.describe('quick workout lifecycle', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('autosaves, resumes, adds exercises, and finishes early with its note @mutation', async ({
    page,
  }) => {
    const note = uniqueName('E2E resumed workout')
    await page.goto('/workouts/quick')

    // The focused shell takes over: global navigation is gone and the session
    // chrome stays one band, carrying the elapsed time — the one number read
    // between sets. No progress rail: a glance should not do arithmetic.
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
    // Not a banner: the session runs inside the shell's <main>, which takes the
    // role away. It is the form's own header, inside the sticky chrome it
    // shares with the rest bar.
    const headerBox = await page.locator('form header').first().boundingBox()
    expect(headerBox?.height).toBeLessThanOrEqual(80)
    await expect(page.getByRole('progressbar', { name: 'Session progress' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Add your first exercise' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add exercise' })).toHaveCount(0)
    await expect(page.getByLabel('Workout note')).toHaveCount(0)
    // Until an exercise exists there is nothing to complete: the empty state
    // leads with choosing one, and no primary action competes with it.
    await expect(page.locator('button[type="submit"]')).toHaveCount(0)

    const firstExercise = await addFirstExercise(page)
    // Blocked, not disabled: the dominant control stays pressable and names
    // what is missing, rather than greying out and reading as broken.
    await expect(page.locator('button[type="submit"]')).toBeEnabled()
    await page
      .getByRole('textbox', { name: `${firstExercise} set 1 weight`, exact: true })
      .fill('25')
    await expect(
      page.getByRole('button', { name: 'Finish workout: Complete 1 partial set' }),
    ).toBeDisabled()
    await page.getByRole('textbox', { name: `${firstExercise} set 1 reps`, exact: true }).fill('8')

    const restRegion = page.getByRole('region', { name: 'Rest timer' })
    await expect(restRegion).toBeVisible()
    const restCountdown = restRegion.locator('strong').first()
    const initialTimer = await restCountdown.innerText()
    expect(initialTimer).toMatch(/^\d{2}:\d{2}$/)
    // A card in the content column rather than a coloured band across the
    // viewport, sitting under the session header and covering neither the
    // header nor an editable field.
    const bannerBox = await restRegion.boundingBox()
    const headerBottom = await page
      .locator('form header')
      .first()
      .boundingBox()
      .then((box) => box!.y + box!.height)
    const repsBox = await page
      .getByRole('textbox', { name: `${firstExercise} set 1 reps`, exact: true })
      .boundingBox()
    expect(bannerBox!.x).toBeGreaterThan(0)
    expect(bannerBox!.width).toBeLessThan(page.viewportSize()!.width)
    expect(bannerBox!.y).toBeGreaterThanOrEqual(headerBottom)
    expect(bannerBox!.y + bannerBox!.height).toBeLessThanOrEqual(repsBox!.y)

    await page.getByRole('button', { name: '+30 sec' }).click()
    await expect(restCountdown).not.toHaveText(initialTimer)
    const extendedTimer = await restCountdown.innerText()

    // The note lives in the finish sheet; write it there and keep training.
    await page.getByRole('button', { name: 'Finish workout' }).click()
    const noteDialog = page.getByRole('dialog', { name: 'Finish workout early?' })
    await noteDialog.getByLabel('Workout note').fill(note)
    await noteDialog.getByRole('button', { name: 'Keep training' }).click()
    await expect(noteDialog).toHaveCount(0)

    await page.getByRole('button', { name: 'Leave workout?' }).click()
    const leaveDialog = page.getByRole('dialog', { name: 'Leave workout?' })
    await expect(leaveDialog).toBeVisible()
    await leaveDialog.getByRole('button', { name: 'Stay' }).click()
    await expect(leaveDialog).toHaveCount(0)
    await expect(page).toHaveURL(/\/workouts\/quick$/)
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Leave workout?' }).click()
    await page
      .getByRole('dialog', { name: 'Leave workout?' })
      .getByRole('button', { name: 'Continue in the background' })
      .click()

    // Continuing in the background lands on home; the workout tab's timer
    // badge is the way back into the running session.
    await expect(page).toHaveURL(/\/home$/)
    // Leaving the session hands the global navigation back.
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    const workoutNavigation = page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Workout' })
    // The ticking duration is decorative, so it is the tab's one hidden span.
    const timerBadge = workoutNavigation.locator('span[aria-hidden="true"]')
    await expect(timerBadge).toHaveText(/^\d+:\d{2}$/)
    await page.waitForTimeout(1100)
    await workoutNavigation.click()
    await expect(restRegion).toBeVisible()
    await expect(restCountdown).not.toHaveText(extendedTimer)
    await page.getByRole('button', { name: 'Skip', exact: true }).click()
    await expect(restRegion).toHaveCount(0)
    await page.goto('/home')
    await expect(timerBadge).toHaveText(/^\d+m \d{2}s$/)
    await workoutNavigation.click()
    await expect(
      page.getByRole('textbox', { name: `${firstExercise} set 1 weight`, exact: true }),
    ).toHaveValue('25')
    await expect(
      page.getByRole('textbox', { name: `${firstExercise} set 1 reps`, exact: true }),
    ).toHaveValue('8')
    // The note written before leaving is still waiting in the finish sheet.
    await page.getByRole('button', { name: 'Finish workout' }).click()
    await expect(page.getByLabel('Workout note')).toHaveValue(note)
    await page.getByRole('button', { name: 'Keep training' }).click()

    // A completed set stays correctable in place.
    const weightInput = page.getByRole('textbox', {
      name: `${firstExercise} set 1 weight`,
      exact: true,
    })
    await weightInput.fill('26')
    await expect(weightInput).toHaveValue('26')

    await page.getByRole('button', { name: 'Complete exercise' }).click()
    const stations = stationHeaders(page)
    await expect(stations).toHaveCount(1)
    await page.getByRole('button', { name: 'Add exercise' }).click()
    const picker = page.getByRole('dialog', { name: 'Add exercise' })
    const secondOption = pickerOptions(page, picker).first()
    const secondExercise = (await secondOption.locator('strong').innerText()).trim()
    await secondOption.click()
    // The exercise joins the end of the session, so the count proves it was
    // added exactly once and the last header proves it is the one added.
    await expect(stations).toHaveCount(2)
    await expect(stations.nth(1)).toContainText(secondExercise)

    await page.getByRole('button', { name: 'Finish workout' }).click()
    const finishDialog = page.getByRole('dialog', { name: 'Finish workout early?' })
    await expect(finishDialog).toContainText('1 exercise unfinished')
    await finishDialog.getByRole('button', { name: 'Finish and save' }).click()

    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Quick workout', exact: true })).toBeVisible()
    await expect(page.getByText(note, { exact: true })).toBeVisible()
    await expect(page.getByText(firstExercise, { exact: true })).toBeVisible()
    await expect(page.getByText('1 exercise', { exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: /26\s*kg/ })).toBeVisible()
    // The collapsed row names the best set, so how it went reads without opening it.
    await expect(page.getByRole('button', { name: firstExercise })).toContainText(/best 26\s*kg/)

    // The save confirmation spans the viewport rather than sitting inset.
    await expect(page.getByRole('status')).toContainText('Workout saved')
    // The card spans the viewport; the region around it is what carries that.
    const notificationBox = await boxOf(page.getByRole('status').locator('xpath=..'))
    expect(notificationBox.x).toBe(0)
    expect(notificationBox.width).toBe(390)

    // Finishing a workout marks the current week complete on the home streak.
    await page.goto('/home')
    // Each week tick names itself and its state, which is a better handle
    // than the classes that colour it.
    await expect(
      page.getByRole('listitem', { name: /^This week: \d+ workouts? logged$/ }),
    ).toBeVisible()
    await expect(page.getByText('Secured this week')).toBeVisible()
  })

  // A workout starts when the training does. Choosing a routine, picking an
  // exercise and queueing for a rack are not time under the bar, so the clock
  // waits for the first number — and until it runs there is no session for the
  // tab bar to offer back.
  test('starts the clock and the tab timer at the first logged value @mutation', async ({
    page,
  }) => {
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)

    const elapsed = page.getByLabel('Elapsed')
    await expect(elapsed).toHaveText('0:00')
    // Long enough that a clock started on the screen would have moved on.
    await page.waitForTimeout(1500)
    await expect(elapsed).toHaveText('0:00')

    const workoutTab = page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Workout' })
    const timerBadge = workoutTab.locator('span[aria-hidden="true"]')

    await leaveInBackground(page)
    // Nothing logged, so the tab leads to the picker and carries no clock.
    await expect(workoutTab).toHaveAttribute('href', '/workout')
    await expect(timerBadge).toHaveCount(0)

    await page.goto('/workouts/quick')
    await expect(elapsed).toHaveText('0:00')
    // One field is enough: the set is being filled, so the session is running.
    await page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }).fill('25')
    await expect(elapsed).not.toHaveText('0:00')

    await leaveInBackground(page)
    await expect(workoutTab).toHaveAttribute('href', '/workouts/quick')
    await expect(timerBadge).toHaveText(/^\d+m \d{2}s$/)

    // And it saves from there like any other session.
    await workoutTab.click()
    await page.getByRole('textbox', { name: `${exercise} set 1 reps`, exact: true }).fill('8')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('cell', { name: /25\s*kg/ })).toBeVisible()
  })

  test('promotes previous-session values into the set rows @mutation', async ({ page }) => {
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise, '25', '8')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    await page.goto('/workouts/quick')
    await page.getByRole('button', { name: 'Choose exercise' }).click()
    const picker = page.getByRole('dialog', { name: 'Add exercise' })
    await picker.getByRole('searchbox').fill(exercise)
    await pickerOptions(page, picker).first().click()

    // The previous column is the second of the row's two spans, after the set
    // number: read-only, and named by nothing.
    await expect(setRow(page, 1).locator(':scope > span').nth(1)).toContainText('25')
    const weight = page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true })
    // The prefill is off until the account asks for it: what the row shows is
    // the previous column, not a value nobody typed.
    await weight.focus()
    await expect(weight).toHaveValue('')

    await page.goto('/profile')
    await page.getByRole('switch', { name: 'Repeat my last set' }).click()
    await expect(page.getByRole('status')).toContainText('Set prefill updated')

    await page.goto('/workouts/quick')
    // Focusing an empty field now offers the previous value without retyping.
    await weight.focus()
    await expect(weight).toHaveValue('25')

    // Reading what you lifted last time is not training: the number came from
    // the app, so the session clock waits for one that comes from the athlete.
    const elapsed = page.getByLabel('Elapsed')
    await page.waitForTimeout(1500)
    await expect(elapsed).toHaveText('0:00')

    // The copy arrives inside the focus itself, already selected, so typing
    // straight over it replaces the number rather than landing behind it.
    await weight.fill('30')
    await expect(elapsed).not.toHaveText('0:00')
    await expect(weight).toHaveValue('30')
    await weight.fill('25')
    await expect(weight).toHaveValue('25')

    await page.getByRole('textbox', { name: `${exercise} set 1 reps`, exact: true }).fill('8')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('cell', { name: /25\s*kg/ })).toBeVisible()
  })

  // A session logged late and backdated was trained before today's, so it is
  // neither the latest in the history nor the "last time" the next one shows.
  test('reads a backdated session as older training @mutation', async ({ page }) => {
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise, '41', '5')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const todayPath = new URL(page.url()).pathname

    await page.goto('/workouts/quick')
    await addExerciseNamed(page, exercise)
    await logFirstSet(page, exercise, '37', '5')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const backdatedPath = new URL(page.url()).pathname

    // Two days back, in the datetime-local form the field commits on blur.
    const local = (date: Date) => {
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    }
    const started = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    started.setHours(10, 0, 0, 0)
    const finished = new Date(started.getTime() + 60 * 60 * 1000)

    await page.goto(`${backdatedPath}/edit`)
    const start = page.getByLabel('Start time', { exact: true })
    await start.fill(local(started))
    await start.blur()
    const end = page.getByLabel('End time', { exact: true })
    await end.fill(local(finished))
    await end.blur()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Workout updated')

    await page.goto('/workout')
    const history = sectionWithHeading(page, 'Previous workouts')
    await expect(history.getByRole('link')).not.toHaveCount(0)
    await scrollToListEnd(page, page.getByText(/reached the end of your workout history/))
    const paths = await history
      .getByRole('link')
      .evaluateAll((links) =>
        links.map((link) => new URL((link as HTMLAnchorElement).href).pathname),
      )
    expect(paths.indexOf(todayPath)).toBeGreaterThanOrEqual(0)
    expect(paths.indexOf(backdatedPath)).toBeGreaterThan(paths.indexOf(todayPath))

    // The previous column reads today's session, not the one saved after it.
    await page.goto('/workouts/quick')
    await addExerciseNamed(page, exercise)
    const previous = setRow(page, 1).locator(':scope > span').nth(1)
    await expect(previous).toContainText('41')
    await expect(previous).not.toContainText('37')
  })

  test('counts every logged workout on the profile @mutation', async ({ page }) => {
    // The dashboard sends a three-workout preview, and the seed already fills
    // it. A stat measured off that preview reads the same number forever.
    const workoutsStat = page
      .getByRole('region', { name: 'Training summary' })
      .locator('article')
      .filter({ hasText: 'workouts' })
      .locator('strong')

    await page.goto('/profile')
    await expect(workoutsStat).toBeVisible()
    const before = Number((await workoutsStat.innerText()).replace(/\D/g, ''))
    expect(before).toBeGreaterThanOrEqual(3)

    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise)
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    await page.goto('/profile')
    // Rendered through formatNumber(), so the expectation carries separators too.
    await expect(workoutsStat).toHaveText((before + 1).toLocaleString('en-US'))
  })

  // Distance is stored in kilometres whatever unit the set was entered in, so
  // a run has to reach the week's total on the Me tab and the row on the home
  // feed, through the dashboard and the feed alike.
  test('counts a run’s distance on the profile and the feed row @mutation', async ({ page }) => {
    const distanceStat = page
      .getByRole('region', { name: 'Training summary' })
      .locator('article')
      .filter({ hasText: 'distance this week' })
      .locator('strong')

    await page.goto('/profile')
    await expect(distanceStat).toBeVisible()
    const before = await kilometresIn(distanceStat)

    await page.goto('/workouts/quick')
    const exercise = await addCardioExercise(page)
    await page.getByRole('textbox', { name: `${exercise} set 1 distance`, exact: true }).fill('4')
    const time = page.getByRole('textbox', { name: `${exercise} set 1 time`, exact: true })
    await time.fill('2000')
    await time.blur()
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    await page.goto('/profile')
    await expect.poll(async () => kilometresIn(distanceStat)).toBeCloseTo(before + 4, 1)

    // The newest row on the feed says how far the session went, and says
    // nothing about the kilograms a run never lifted.
    await page.goto('/home')
    const row = page.getByRole('listitem').filter({ hasText: 'Quick Workout' }).first()
    await expect(row).toContainText('4 km')
    await expect(row).not.toContainText('kg')
  })

  test('discards local progress without creating a workout @mutation', async ({ page }) => {
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise)
    // Write a note through the finish sheet, then abandon it all.
    await page.getByRole('button', { name: 'Finish workout' }).click()
    await page.getByLabel('Workout note').fill('This should be discarded.')
    await page.getByRole('button', { name: 'Keep training' }).click()

    await page.getByRole('button', { name: 'Leave workout?' }).click()
    await page
      .getByRole('dialog', { name: 'Leave workout?' })
      .getByRole('button', {
        name: 'Discard workout',
      })
      .click()
    const discardDialog = page.getByRole('dialog', { name: 'Delete this workout?' })
    await discardDialog.getByRole('button', { name: 'Discard workout' }).click()

    await expect(page).toHaveURL(/\/workout$/)
    // No draft survives: the workout tab carries no timer badge any more.
    await expect(
      page
        .getByRole('navigation', { name: 'Primary navigation' })
        .locator('span[aria-hidden="true"]'),
    ).toHaveCount(0)
    await page.goto('/workouts/quick')
    await expect(page.getByRole('heading', { name: 'Add your first exercise' })).toBeVisible()
    await expect(page.getByText('This should be discarded.')).toHaveCount(0)
  })

  test('keeps the workout retryable when saving fails @mutation', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise)
    await page.getByRole('button', { name: 'Complete exercise' }).click()

    // A rejection from the backend, not a network failure: an unreachable
    // network queues the save for later instead (see offline.spec.ts).
    await page.route('**/api.v1.WorkoutService/CreateWorkout', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }),
    )
    await finishAndSave(page)
    await expect(
      page.getByText('Workout could not be saved. Check your connection and try again.'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Reopen' }).click()
    await expect(
      page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }),
    ).toHaveValue('25')
    await page.getByRole('button', { name: 'Complete exercise' }).click()

    await page.unroute('**/api.v1.WorkoutService/CreateWorkout')
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
  })

  test('gives a record to the first of the sets that tie for it @mutation', async ({ page }) => {
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)

    // Three identical sets, heavier than anything seeded, so all three are the
    // exercise's best and only the order they were logged in separates them.
    // They are written in one transaction and share a timestamp to the
    // microsecond, so the record used to land on whichever row was read first.
    for (const number of [1, 2, 3]) {
      await page
        .getByRole('textbox', { name: `${exercise} set ${number} weight`, exact: true })
        .fill('250')
      await page
        .getByRole('textbox', { name: `${exercise} set ${number} reps`, exact: true })
        .fill('5')
    }
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    // One record, on the set that reached it first. The workout's first
    // exercise opens onto its sets, so there is nothing to expand.
    const sets = page.getByRole('table', { name: `${exercise} sets` })
    await expect(sets.getByRole('cell', { name: 'Set 1, PR' })).toBeVisible()
    await expect(sets.getByRole('cell', { name: /Set [23], PR/ })).toHaveCount(0)
  })

  // An Android System WebView that never updated is stuck on Chrome 90, two
  // versions short of crypto.randomUUID. The draft mints its idempotency key
  // the moment the screen opens, so the missing method used to throw before
  // the first exercise could be chosen. Hiding it here is the only way to run
  // that device, since every browser Playwright ships has the method.
  test('records a workout on a WebView without crypto.randomUUID @mutation', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
    })

    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise)
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)

    // The saved workout, which only exists if the key reached the backend.
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('table', { name: `${exercise} sets` })).toBeVisible()
  })

  // The best thing that can happen in a workout gets a moment of its own, then
  // gives way to the workout it happened in.
  test('celebrates a record before the workout it was set in @mutation', async ({ page }) => {
    // The moment is motion; the suite otherwise asks for none.
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // An exercise of its own, so its first set is certainly its record.
    const exercise = uniqueName('E2E Record press')
    await page.goto('/exercises/create')
    await page.locator('form input[type="text"]').first().fill(exercise)
    await page.getByRole('button', { name: 'Create exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)

    await page.goto('/workouts/quick')
    await addExerciseNamed(page, exercise)
    await page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }).fill('120')
    await page.getByLabel(`${exercise} set 1 reps`).fill('5')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)

    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByText('New personal record')).toBeVisible()
    await expect(page.getByText('120 kg × 5', { exact: true })).toBeVisible()

    // It ends on its own, on the workout with the record in it.
    await expect(page.getByText('New personal record')).toBeHidden()
    const record = page
      .getByRole('table', { name: `${exercise} sets` })
      .getByRole('cell', { name: 'Set 1, PR' })
    await expect(record).toBeVisible()

    // The record was the save's news: reading the workout again is not a save.
    await page.reload()
    await expect(record).toBeVisible()
    await expect(page.getByRole('status')).toHaveCount(0)
  })
})

test.describe('weight units', () => {
  test('changing the profile preference sets a static suffix, keeps history correct, and persists across sign-in @mutation', async ({
    page,
  }) => {
    await logInAs(page, 'active@getstronger.test', 'password123')

    // Weight unit is a profile preference, not a per-set choice: a set row
    // shows a static suffix, not a toggle.
    await page.goto('/workouts/quick')
    let exercise = await addFirstExercise(page)
    let weightEntry = unitFieldFor(page, `${exercise} set 1 weight`)
    await expect(weightEntry.locator('span')).toHaveText('kg')
    await expect(weightEntry.getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('group', { name: /weight unit/ })).toHaveCount(0)

    await page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }).fill('60')
    await page.getByLabel(`${exercise} set 1 reps`).fill('8')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('cell', { name: /60\s*kg/ })).toBeVisible()

    // Switch the preference from the units settings screen.
    await page.goto('/settings/units')
    const unit = page.getByRole('group', { name: 'Preferred weight unit' })
    await expect(unit.getByRole('button', { name: 'kg', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await unit.getByRole('button', { name: 'lbs', exact: true }).click()
    await expect(unit.getByRole('button', { name: 'lbs', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('status')).toContainText('Weight unit updated')

    // An exercise of its own, so nothing but the set below can hold its
    // record. Out-lifting the seed is not enough: the athlete is shared, and a
    // test that lifts heavier on the library's first exercise takes that
    // record with it.
    exercise = uniqueName('E2E Pounds press')
    await page.goto('/exercises/create')
    await page.locator('form input[type="text"]').first().fill(exercise)
    await page.getByRole('button', { name: 'Create exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)

    // New set inputs pick up the new preference as a static suffix.
    await page.goto('/workouts/quick')
    await addExerciseNamed(page, exercise)
    weightEntry = unitFieldFor(page, `${exercise} set 1 weight`)
    await expect(weightEntry.locator('span')).toHaveText('lbs')

    // The exercise's personal best, which the records view has to render back
    // in the unit it was entered in.
    await page
      .getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true })
      .fill('330.69')
    await page.getByLabel(`${exercise} set 1 reps`).fill('5')
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)

    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    // A first set is a record, so the save is celebrated rather than toasted.
    await expect(page.getByRole('status')).toHaveCount(0)
    await expect(page.getByRole('cell', { name: /330\.69\s*lbs/ })).toBeVisible()

    await page.goto('/progress')
    await expect(
      sectionWithHeading(page, 'Personal records').getByText(/330\.69\s*lbs/),
    ).toBeVisible()

    // Switching back to kilograms must not rewrite the set logged in pounds:
    // historical display stays correct even after the preference changes.
    await page.goto('/settings/units')
    const kgAgain = page.getByRole('group', { name: 'Preferred weight unit' })
    await kgAgain.getByRole('button', { name: 'kg', exact: true }).click()
    await expect(kgAgain.getByRole('button', { name: 'kg', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await page.goto('/progress')
    await expect(
      sectionWithHeading(page, 'Personal records').getByText(/330\.69\s*lbs/),
    ).toBeVisible()

    await page.goto('/workouts/quick')
    exercise = await addFirstExercise(page)
    weightEntry = unitFieldFor(page, `${exercise} set 1 weight`)
    await expect(weightEntry.locator('span')).toHaveText('kg')
    await page.getByRole('button', { name: 'Leave workout?' }).click()
    await page.getByRole('button', { name: 'Discard workout' }).click()
    await page.getByRole('button', { name: 'Discard workout' }).click()

    // The preference is a signed-in server value, not device-local state: it
    // survives a fresh sign-in, not just a reload of the current session.
    await page.goto('/logout')
    await logInAs(page, 'active@getstronger.test', 'password123')
    await page.goto('/settings/units')
    await expect(
      page.getByRole('group', { name: 'Preferred weight unit' }).getByRole('button', {
        name: 'kg',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  // A draft outlives the page: continuing in the background keeps it in local
  // storage, so the preference can change before the athlete returns to it.
  test('converts an in-progress draft when the preference changes mid-workout @mutation', async ({
    page,
  }) => {
    await logInAs(page, 'active@getstronger.test', 'password123')

    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    const weight = page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true })
    await weight.fill('100')
    await page.getByLabel(`${exercise} set 1 reps`).fill('5')

    await page.getByRole('button', { name: 'Leave workout?' }).click()
    await page.getByRole('button', { name: 'Continue in the background' }).click()

    await page.goto('/settings/units')
    await page
      .getByRole('group', { name: 'Preferred weight unit' })
      .getByRole('button', { name: 'lbs', exact: true })
      .click()
    await expect(page.getByRole('status')).toContainText('Weight unit updated')

    // 100 kg is the same weight as 220.46 lb. The row must never show the old
    // number beside the new unit, or finishing saves a weight nobody entered.
    await page.goto('/workouts/quick')
    await expect(unitFieldFor(page, `${exercise} set 1 weight`).locator('span')).toHaveText('lbs')
    await expect(
      page.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }),
    ).toHaveValue('220.46')

    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await finishAndSave(page)
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('cell', { name: /220\.46\s*lbs/ })).toBeVisible()

    // Restore the seeded default so the preference does not leak into the
    // tests that follow.
    await page.goto('/settings/units')
    await page
      .getByRole('group', { name: 'Preferred weight unit' })
      .getByRole('button', { name: 'kg', exact: true })
      .click()
    await expect(page.getByRole('status')).toContainText('Weight unit updated')
  })

  test('logs distance and time in the preferred unit and keeps history in the entered unit @mutation', async ({
    page,
  }) => {
    await logInAs(page, 'active@getstronger.test', 'password123')
    const exerciseName = uniqueName('E2E Evening Run')

    // Creating the exercise shows the account's distance unit on the
    // measurement card, so the athlete knows what a set will be logged in.
    await page.goto('/exercises/create')
    await page.locator('form input[type="text"]').first().fill(exerciseName)
    await expect(
      page
        .getByRole('group', { name: 'How do you track it?' })
        .getByRole('button', { name: /Distance/ }),
    ).toContainText('km')
    await page
      .getByRole('group', { name: 'Common measurement combinations' })
      .getByRole('button', { name: 'Distance', exact: true })
      .click()
    await page.getByRole('button', { name: 'Create exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)

    try {
      await page.goto('/settings/units')
      const unit = page.getByRole('group', { name: 'Preferred distance unit' })
      await expect(unit.getByRole('button', { name: 'km', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await unit.getByRole('button', { name: 'mi', exact: true }).click()
      await expect(unit.getByRole('button', { name: 'mi', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(page.getByRole('status')).toContainText('Distance unit updated')

      await page.goto('/workouts/quick')
      await addExerciseNamed(page, exerciseName)

      // Distance is a decimal field carrying the preference as a static
      // suffix; time is a stopwatch-style field where bare digits fill in
      // from the right, so "1230" reads as 12:30.
      await expect(unitFieldFor(page, `${exerciseName} set 1 distance`).locator('span')).toHaveText(
        'mi',
      )
      await page
        .getByRole('textbox', { name: `${exerciseName} set 1 distance`, exact: true })
        .fill('3.5')
      const time = page.getByRole('textbox', { name: `${exerciseName} set 1 time`, exact: true })
      await time.fill('1230')
      await time.blur()
      await expect(time).toHaveValue('12:30')

      await page.getByRole('button', { name: 'Complete exercise' }).click()
      await finishAndSave(page)
      await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
      const workoutUrl = page.url()
      // The completed view splits the duration into units and derives a pace
      // from the set's own distance unit: 12:30 over 3.5 mi is 3:34 min/mi.
      // Distance and time each appear twice — the summary totals every unit
      // the session trained in, and the set row keeps its own values. The
      // summary's unit is its own element, so nothing separates it from the
      // figure in the cell's text.
      await expect(
        page.getByRole('listitem').filter({ hasText: /^Distance\s*3\.5\s*mi$/ }),
      ).toBeVisible()
      await expect(
        page.getByRole('listitem').filter({ hasText: /^Time\s*12 min 30 sec$/ }),
      ).toBeVisible()
      await expect(page.getByRole('cell', { name: /3\.5\s*mi/ })).toBeVisible()
      await expect(page.getByRole('cell', { name: '3:34 min/mi' })).toBeVisible()

      // Switching back to kilometers must not rewrite the set logged in
      // miles: historical display stays in the unit it was entered in.
      await page.goto('/settings/units')
      await unit.getByRole('button', { name: 'km', exact: true }).click()
      await expect(page.getByRole('status')).toContainText('Distance unit updated')

      await page.goto(workoutUrl)
      await expect(page.getByRole('cell', { name: /3\.5\s*mi/ })).toBeVisible()
    } finally {
      await page.goto('/settings/units')
      const unit = page.getByRole('group', { name: 'Preferred distance unit' })
      if (
        (await unit
          .getByRole('button', { name: 'km', exact: true })
          .getAttribute('aria-pressed')) !== 'true'
      ) {
        await unit.getByRole('button', { name: 'km', exact: true }).click()
        await expect(page.getByRole('status')).toContainText('Distance unit updated')
      }

      await page.goto('/exercises')
      await page.getByLabel('Search exercises').fill(exerciseName)
      const link = page.getByRole('link').filter({ hasText: exerciseName }).first()
      // isVisible() does not retry, so the search settles on a hit or on its
      // empty state before the guard below reads it. That guard is for a try
      // block that failed before the exercise existed, not for a slow list:
      // skipping the deletion leaves a distance-only exercise behind.
      await expect(
        link.or(page.getByRole('heading', { name: 'No matching exercises' })),
      ).toBeVisible()
      if (await link.isVisible()) {
        await link.click()
        await openExerciseActions(page)
        await page.getByRole('menuitem', { name: 'Delete exercise' }).click()
        await page.getByRole('dialog').getByRole('button', { name: 'Delete exercise' }).click()
        await expect(page).toHaveURL(/\/exercises$/)
      }
    }
  })
})

test.describe('planned workouts and history', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('advances only the active plan after a planned workout @mutation', async ({ page }) => {
    const planName = uniqueName('E2E Workout Plan')
    await page.goto('/plans/create')
    await page.getByLabel('Plan name').fill(planName)

    // The two seeded walk/run routines are trained a round at a time and their
    // rows hold distance and time, so a plan built for logging a weight below
    // it takes any other routine. They are named a slash and a hyphen apart,
    // which one exclusion of each is clearer about than one pattern spanning
    // both.
    for (let index = 0; index < 2; index += 1) {
      await page.getByRole('button', { name: 'Add routine' }).click()
      await pickerOptions(page, page.getByRole('dialog', { name: 'Choose a routine' }))
        .filter({ hasNotText: 'Walk/Run Intervals' })
        .filter({ hasNotText: 'Walk-Run Intervals' })
        .first()
        .click()
    }
    await page.getByRole('button', { name: 'Create plan' }).click()
    await expect(page.getByRole('heading', { name: planName })).toBeVisible()
    const planUrl = page.url()
    await page.getByRole('button', { name: 'Make active' }).click()
    await acceptConfirmDialog(page, 'Make active')
    await expect(page.getByText('Active plan', { exact: true })).toBeVisible()

    await page.goto('/workout')
    // The card that offers the next session is the one holding its start link.
    const nextCard = page
      .locator('section')
      .filter({ has: page.getByRole('link', { name: /^Start / }) })
    await expect(nextCard).toContainText('1 of 2')
    const planned = await nextCard.getByRole('heading', { level: 2 }).innerText()

    // The Routines tab offers the same session, and starting it there is what
    // moves the plan on.
    await page.goto('/routines')
    const upNext = page.getByRole('link', { name: `Start ${planned}`, exact: true })
    await expect(upNext).toHaveAttribute('href', /\?plan_id=/)
    await upNext.click()

    // The routines page's menus carry aria-expanded too, so the stations are
    // counted once the workout has opened one, not while the click navigates.
    const exercise = await openExerciseName(page)
    const stations = stationHeaders(page)
    const stationCount = await stations.count()
    await logFirstSet(page, exercise, '30', '6')
    await page.getByRole('button', { name: 'Complete exercise' }).click()

    // Seeded routines vary in length, and the length is what says whether
    // anything is left to clear: a routine with a further exercise advances to
    // it and opens it on an empty set, and that empty set is what blocks
    // finishing. A single-exercise routine is finishable the moment it is
    // complete, and the row still on screen is the one just logged — a
    // "Remove set 1" on screen is no evidence of anything to remove.
    const finishWorkout = page.getByRole('button', { name: 'Finish workout' })
    if (stationCount > 1) {
      await expect(stations.nth(1)).toHaveAttribute('aria-expanded', 'true')
      await page.getByRole('button', { name: 'Remove set 1' }).click()
    }

    await expect(finishWorkout).toBeEnabled()
    await finishWorkout.click()
    // The finish sheet always confirms — titled "early" only when exercises
    // remain unfinished.
    await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    await page.goto('/workout')
    await expect(nextCard).toContainText('2 of 2')
    const second = await nextCard.getByRole('heading', { level: 2 }).innerText()
    await page.goto('/routines')
    await expect(page.getByRole('link', { name: `Start ${second}`, exact: true })).toHaveAttribute(
      'href',
      /\?plan_id=/,
    )

    await page.goto('/plans')
    await openPlanActions(page)
    await page.getByRole('menuitem', { name: 'Pause' }).click()
    await acceptConfirmDialog(page, 'Pause')
    await expect(page.getByRole('heading', { name: 'No active plan' })).toBeVisible()
    await page.goto(planUrl)
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await acceptConfirmDialog(page, 'Delete plan')
    await expect(page).toHaveURL(/\/plans$/)
  })

  // An edit rewrites every set of the workout, and a session trained in blocks
  // is read as its blocks rather than as the flat list: a set added by the edit
  // that lands outside them is work the athlete never sees again, under a
  // summary that goes on counting it.
  test('keeps a set added by an edit in the block it extends @mutation', async ({ page }) => {
    const squat = 'Barbell back squat'

    await page.goto('/profile')
    await page.getByRole('link', { name: /Public profile/ }).click()
    await page.getByRole('link', { name: 'View Full Body Circuit workout details' }).first().click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workoutUrl = page.url()

    const squatBlockRow = sectionWithHeading(page, 'Exercises')
      .locator('button[aria-expanded]')
      .filter({ hasText: squat })
    await expect(squatBlockRow).toContainText('3 sets')

    const setsLogged = page.getByRole('listitem').filter({ hasText: 'Sets logged' })
    const loggedBefore = Number((await setsLogged.innerText()).replace(/\D/g, ''))

    await page.goto(`${workoutUrl}/edit`)
    const squatEntry = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: squat, exact: true }) })
    await squatEntry.getByRole('button', { name: 'Add set' }).click()
    await page.getByRole('textbox', { name: `${squat} set 4 weight`, exact: true }).fill('62.5')
    await page.getByRole('textbox', { name: `${squat} set 4 reps`, exact: true }).fill('8')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Workout updated')
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    // The summary counts the stored sets and the block list shows them, so the
    // two are the same session read twice: four squat sets, one more than the
    // block held before the edit.
    await expect(squatBlockRow).toContainText('4 sets')
    await expect(setsLogged).toContainText(String(loggedBefore + 1))

    // The block list opens no exercise of its own accord, unlike the flat one.
    if ((await squatBlockRow.getAttribute('aria-expanded')) !== 'true') await squatBlockRow.click()
    await expect(squatBlockRow).toHaveAttribute('aria-expanded', 'true')

    const squatSets = page
      .getByRole('table', { name: `${squat} sets` })
      .getByRole('row')
      .filter({ hasNotText: 'Set' })
    await expect(squatSets).toHaveCount(4)
    await expect(squatSets.last()).toContainText('62.5')
  })

  // 0 reps satisfies the field's `required`, so the editor used to carry it
  // all the way to the save's completeness filter, drop the set there, and
  // report a workout updated. The set was gone and nothing had said so.
  test('refuses a set corrected to zero reps instead of deleting it', async ({ page }) => {
    const squat = 'Barbell back squat'

    await page.goto('/profile')
    await page.getByRole('link', { name: /Public profile/ }).click()
    await page.getByRole('link', { name: 'View Full Body Circuit workout details' }).first().click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workoutUrl = page.url()

    // Read rather than hardcoded: an earlier spec in this file adds a set to
    // this same block, and the assertion is that the count does not move.
    const squatBlockRow = sectionWithHeading(page, 'Exercises')
      .locator('button[aria-expanded]')
      .filter({ hasText: squat })
    await expect(squatBlockRow).toContainText(/\d+ sets/)
    const setsBefore = (await squatBlockRow.innerText()).match(/(\d+) sets/)?.[1]

    await page.goto(`${workoutUrl}/edit`)
    await page.getByRole('textbox', { name: `${squat} set 1 reps`, exact: true }).fill('0')
    await page.getByRole('button', { name: 'Save changes' }).click()

    // Said where the save lives, and the editor is still open on the set that
    // has to be fixed — no toast, and no navigation away from it.
    await expect(page.getByText('Complete 1 partial set')).toBeVisible()
    await expect(page).toHaveURL(/\/edit$/)
    await expect(
      page.getByRole('textbox', { name: `${squat} set 1 reps`, exact: true }),
    ).toHaveValue('0')

    // Nothing reached the database: the block still holds every set it did.
    await page.goto(workoutUrl)
    await expect(squatBlockRow).toContainText(`${setsBefore} sets`)
  })

  // A circuit recorded on a phone comes back on the web as its route: every
  // interval's time and distance, one colour per exercise across all the
  // rounds, and the totals in whichever unit the athlete prefers.
  test('shows a recorded circuit as a route in the preferred unit @mutation', async ({ page }) => {
    // The map's tiles come from the internet, which a test must not depend
    // on. Withholding them is also the offline case, and what the route falls
    // back to then — its bare shape — is what the assertions below read.
    test.info().annotations.push(allowRuntimeErrors)
    await page.route('https://tiles.openfreemap.org/**', (route) => route.abort())
    await page.goto('/workout')
    const history = sectionWithHeading(page, 'Previous workouts')
    await history.getByRole('link').filter({ hasText: 'Walk/Run Intervals' }).first().click()
    await expect(
      page.getByRole('heading', { name: 'Walk/Run Intervals', exact: true }),
    ).toBeVisible()
    const workoutURL = page.url()

    const route = sectionWithHeading(page, 'Workout route')
    await expect(route.getByRole('heading', { name: 'Workout route' })).toBeVisible()
    // Twelve intervals, twelve segments, and each exercise wears one colour on
    // every round it appears in.
    const segments = route.getByRole('img', { name: 'Workout route' }).locator('path')
    await expect(segments).toHaveCount(12)
    const strokes = await segments.evaluateAll((paths) =>
      paths.map((path) => (path as SVGPathElement).style.stroke),
    )
    expect(new Set(strokes.filter((_, index) => index % 2 === 0)).size).toBe(1)
    expect(new Set(strokes.filter((_, index) => index % 2 === 1)).size).toBe(1)
    expect(strokes[0]).not.toBe(strokes[1])
    await expect(route.getByRole('list').first()).toHaveText(/Walk.*Run/)

    // The two totals are a tile each rather than one sentence.
    await expect(route.getByText('Active time', { exact: true })).toBeVisible()
    await expect(route.getByText('36:00', { exact: true })).toBeVisible()
    await expect(route.getByText(/^5\.\d\d\s*km$/)).toBeVisible()

    // And the twelve interval lines are the six rounds they were, headed by
    // what the circuit prescribed.
    await expect(route.getByText('6 rounds')).toBeVisible()
    await expect(route.getByText('Walk 2:00 → Run 4:00')).toBeVisible()
    const rounds = route.getByRole('list').nth(1).getByRole('listitem')
    await expect(rounds).toHaveCount(6)
    await expect(rounds.first()).toContainText('Walk')
    await expect(rounds.first()).toContainText(/2:00/)
    await expect(rounds.first()).toContainText(/0\.1\d km/)
    await expect(rounds.last()).toContainText('Run')
    await expect(rounds.last()).toContainText(/0\.7\d km/)

    // The same route read in miles, once that is what the athlete prefers.
    const distanceUnit = () => page.getByRole('group', { name: 'Preferred distance unit' })
    try {
      await page.goto('/settings/units')
      await distanceUnit().getByRole('button', { name: 'mi', exact: true }).click()
      await expect(page.getByRole('status')).toContainText('Distance unit updated')

      await page.goto(workoutURL)
      const inMiles = sectionWithHeading(page, 'Workout route')
      await expect(inMiles.getByText(/^3\.\d\d\s*mi$/)).toBeVisible()
      await expect(inMiles.getByRole('list').nth(1).getByRole('listitem').last()).toContainText(
        /0\.4\d mi/,
      )
    } finally {
      // Put the seeded default back: the account is shared with the tests
      // after this one.
      await page.goto('/settings/units')
      await distanceUnit().getByRole('button', { name: 'km', exact: true }).click()
      await expect(page.getByRole('status')).toContainText('Distance unit updated')
    }
  })

  // A session recorded from an interval routine is one session with a shape, so
  // it reads as one numbered sequence rather than as the three parts it was
  // built from — and the round is a sub-line under an interval, not a heading
  // over a group of them.
  test('reads a recorded interval session as one numbered sequence', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.route('https://tiles.openfreemap.org/**', (route) => route.abort())
    await page.goto('/workout')
    const history = sectionWithHeading(page, 'Previous workouts')
    await history.getByRole('link').filter({ hasText: 'Walk-Run Intervals' }).first().click()
    await expect(
      page.getByRole('heading', { name: 'Walk-Run Intervals', exact: true }),
    ).toBeVisible()

    const intervals = sectionWithHeading(page, 'Intervals')
    await expect(intervals.getByRole('heading', { name: 'Intervals' })).toBeVisible()
    // Five rounds, counted off the repeating block alone: the warm-up in front
    // of it is worked once, outside the count.
    await expect(intervals.getByText('5 rounds')).toBeVisible()
    await expect(
      intervals.getByText('Walk 5:00 · 5 × (Run 1:00 → Walk 2:00)', { exact: true }),
    ).toBeVisible()

    // A warm-up walk, then five runs and four walks: the final walk is dropped,
    // so the session ends on the run.
    const rows = intervals.getByRole('list').last().getByRole('listitem')
    await expect(rows).toHaveCount(10)
    await expect(rows.first()).toContainText('Warm-up')
    await expect(rows.nth(1)).toContainText('Round 1 of 5')
    await expect(rows.last()).toContainText('Run')
    await expect(rows.last()).toContainText('Round 5 of 5')

    // Numbered straight through rather than restarting inside each part, and
    // paced on every row, which is the number the session was for.
    await expect(rows.first()).toContainText('Interval 1')
    await expect(rows.last()).toContainText('Interval 10')
    // Ten rows and the tile beside the totals: the pace of each interval, and
    // of the whole session.
    await expect(intervals.getByText('/km')).toHaveCount(11)
    await expect(intervals.getByText('Average pace')).toBeVisible()
    await expect(rows.nth(1)).toContainText(/\d:\d\d/)
  })

  test('loads previous workouts to a clear end state and opens a summary', async ({ page }) => {
    await page.goto('/workout')
    const history = sectionWithHeading(page, 'Previous workouts')
    await expect(history.getByRole('heading', { name: 'Previous workouts' })).toBeVisible()
    await expect(history.getByRole('link')).not.toHaveCount(0)
    await scrollToListEnd(page, page.getByText(/reached the end of your workout history/))
    await expect(history.getByRole('status')).toContainText('reached the end')

    // The title holds a PR chip beside the name when the session set a record,
    // and the summary's heading is the name on its own, so read the text before
    // the chip rather than the row's whole title.
    const firstWorkoutName = (
      await history
        .getByRole('link')
        .first()
        .locator('strong')
        .evaluate((title) => title.childNodes[0]?.textContent ?? '')
    ).trim()
    await history.getByRole('link').first().click()
    await expect(page.getByRole('heading', { name: firstWorkoutName, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '@alex', exact: true }).first()).toBeVisible()
    await expect(page.getByText('Completed workout', { exact: true })).toBeVisible()

    // Every exercise is a row that opens onto its sets, and the session opens
    // on its first: six exercises used to be six tables and several screens.
    const firstExercise = sectionWithHeading(page, 'Exercises')
      .locator('button[aria-expanded]')
      .first()
    await expect(firstExercise).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('table').first()).toBeVisible()

    await firstExercise.click()
    await expect(firstExercise).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('table')).toHaveCount(0)

    await firstExercise.click()
    await expect(page.getByRole('table').first()).toBeVisible()
  })

  // The history is read by month, and a month's heading is a claim about the
  // rows under it: state a count or a volume the rows do not add up to and the
  // landmark is worse than none.
  test('heads each month of history with what that month holds', async ({ page }) => {
    await page.goto('/workout')
    const history = sectionWithHeading(page, 'Previous workouts')
    await expect(history.getByRole('link')).not.toHaveCount(0)
    await scrollToListEnd(page, page.getByText(/reached the end of your workout history/))

    const months = history.getByRole('list')
    const headings = await months.evaluateAll((lists) =>
      lists.map((list) => list.getAttribute('aria-label') ?? ''),
    )

    expect(headings.length).toBeGreaterThan(0)
    // One card per month: a month split in two would head the same one twice.
    expect(new Set(headings).size).toBe(headings.length)

    for (const [index, heading] of headings.entries()) {
      // "August · 4 workouts · 12,400 kg", with the year while it is not this
      // one and the volume only where the month lifted something.
      expect(heading).toMatch(/^\p{L}+( \d{4})? · \d+ workouts?( · [\d,]+ kg)?$/u)

      const stated = Number(/(\d+) workouts?/.exec(heading)?.[1])
      await expect(months.nth(index).getByRole('link')).toHaveCount(stated)
    }
  })
})

// A draft outlives the session that logged it, so the same athlete finds it on
// their way back in. A phone lent to a training partner must not.
test.describe('a draft and the device it is on', () => {
  const workoutTab = (page: E2EPage) =>
    page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Workout' })

  const signOut = async (page: E2EPage) => {
    await page.goto('/profile')
    await page.getByRole('link', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login$/)
  }

  test('follows the athlete who logged it, not the phone @mutation', async ({ page }) => {
    await logIn(page)
    await page.goto('/workouts/quick')
    const exercise = await addFirstExercise(page)
    await logFirstSet(page, exercise)
    await leaveInBackground(page)
    await expect(workoutTab(page)).toHaveAttribute('href', '/workouts/quick')

    await signOut(page)
    await logIn(page)

    // Same athlete, same session: still ticking, still theirs to finish. The
    // badge carries whichever clock the session is on — the rest countdown
    // while it runs, the elapsed time once it has.
    await expect(workoutTab(page)).toHaveAttribute('href', '/workouts/quick')
    await expect(workoutTab(page).locator('span[aria-hidden="true"]')).toHaveText(
      /^(\d+:\d{2}|\d+m \d{2}s)$/,
    )

    await signOut(page)
    await logInAs(page, newUserEmail, seedPassword)

    await expect(workoutTab(page)).toHaveAttribute('href', '/workout')
    await expect(workoutTab(page).locator('span[aria-hidden="true"]')).toHaveCount(0)
    await page.goto('/workouts/quick')
    await expect(page.getByRole('heading', { name: 'Add your first exercise' })).toBeVisible()
  })
})
