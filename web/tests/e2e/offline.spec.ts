import { allowRuntimeErrors, expect, logIn, resetSeedData, test } from './fixtures'

test.beforeAll(resetSeedData)

// Cold serverless starts and gym basements both take the backend away. These
// journeys pin the offline contract: reads fall back to the cached last page,
// the user is told they are offline, and a workout finished without internet
// is queued and synced once connectivity returns.
test.describe('offline mode', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  const offlineBanner = (page: Parameters<typeof logIn>[0]) =>
    page.getByRole('status').filter({ hasText: 'offline' })

  const navLink = (page: Parameters<typeof logIn>[0], name: string) =>
    page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name })

  // Opens a quick workout with one exercise chosen, and returns its name. The
  // options are the buttons that name something; the sheet's close and
  // load-more controls carry no name of their own. The seeded cardio exercise
  // is skipped: the callers log weight and reps.
  const startQuickWorkout = async (page: Parameters<typeof logIn>[0]) => {
    await page.goto('/workouts/quick')
    await page.getByRole('button', { name: 'Choose exercise' }).click()
    const picker = page.getByRole('dialog', { name: 'Add exercise' })
    const option = picker
      .getByRole('button')
      .filter({ has: page.locator('strong') })
      .filter({ hasNotText: 'Cardio' })
      .first()
    const exerciseName = (await option.locator('strong').innerText()).trim()
    await option.click()
    return exerciseName
  }

  const logFirstSet = async (page: Parameters<typeof logIn>[0], exerciseName: string) => {
    await page
      .getByRole('textbox', { name: `${exerciseName} set 1 weight`, exact: true })
      .fill('40')
    await page.getByRole('textbox', { name: `${exerciseName} set 1 reps`, exact: true }).fill('12')
  }

  const finishAndSave = async (page: Parameters<typeof logIn>[0]) => {
    await page.getByRole('button', { name: 'Complete exercise' }).click()
    await page.getByRole('button', { name: 'Finish workout' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
  }

  // Opens the library online so its first page is cached, and lets the app
  // finish warming its lazy screens: offline, an unfetched one aborts the
  // navigation. Offline, a pending exercise is listed beside the cached page.
  const openLibraryOnline = async (page: Parameters<typeof logIn>[0]) => {
    await page.goto('/exercises')
    await expect(page.locator('a[href^="/exercises/"] strong').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
  }

  // A library row, linked or not: one still waiting to sync links nowhere.
  const libraryRow = (page: Parameters<typeof logIn>[0], name: string) =>
    page.getByRole('listitem').filter({ hasText: name })

  // Files a new exercise from the library, which must already be cached, while
  // offline. Every move is in-app: offline, a document request reaches nothing.
  const createExerciseOffline = async (page: Parameters<typeof logIn>[0], name: string) => {
    await page
      .getByRole('main')
      .locator('header')
      .getByRole('link', { name: 'New exercise' })
      .click()
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
    await page.getByRole('button', { name: 'Create exercise' }).click()

    // Filing it without internet is a success: it is kept on the device and
    // the library shows it from here on.
    await expect(page.getByText('Exercise saved on this device')).toBeVisible()
    await expect(page).toHaveURL(/\/exercises$/)
    await expect(libraryRow(page, name)).toBeVisible()
  }

  // Opens a quick workout in-app and chooses the named exercise.
  const trainInQuickWorkout = async (page: Parameters<typeof logIn>[0], name: string) => {
    await navLink(page, 'Workout').click()
    // The quick-start card sits above the history, whose rows are called
    // Quick workout too.
    await page.getByRole('link', { name: 'Quick workout' }).first().click()
    await page.getByRole('button', { name: 'Choose exercise' }).click()
    const picker = page.getByRole('dialog', { name: 'Add exercise' })
    await picker.getByRole('button').filter({ hasText: name }).first().click()
    await logFirstSet(page, name)
  }

  test('serves cached pages and shows the banner while offline', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    // Visit the exercise library online so its first page lands in the cache.
    await page.goto('/exercises')
    // The route is the stable handle here: every exercise in the library is a
    // link to its own page, and the create link carries no name inside it.
    const firstExercise = page.locator('a[href^="/exercises/"] strong').first()
    await expect(firstExercise).toBeVisible()
    const exerciseName = (await firstExercise.innerText()).trim()

    await navLink(page, 'Home').click()
    await expect(page).toHaveURL(/\/home$/)

    await context.setOffline(true)
    try {
      // In-app navigation must keep working from the cache, with the banner up.
      await navLink(page, 'Exercises').click()
      await expect(offlineBanner(page)).toBeVisible()
      await expect(
        page.locator('a[href^="/exercises/"] strong').filter({ hasText: exerciseName }).first(),
      ).toBeVisible()
    } finally {
      await context.setOffline(false)
    }

    await expect(offlineBanner(page)).toHaveCount(0)
  })

  // A failed fetch used to be indistinguishable from an empty list: the library
  // came back "No exercises yet" for an account that has a full one.
  test('tells a failed list apart from an empty one, and reloads it on retry', async ({
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    await page.route('**/ListExercises', (route) => route.abort())
    await navLink(page, 'Exercises').click()
    await expect(page).toHaveURL(/\/exercises$/)

    const failure = page.getByRole('alert').filter({ hasText: 'Something went wrong' })
    await expect(failure).toBeVisible()
    await expect(page.getByText('No exercises yet')).toHaveCount(0)

    await page.unroute('**/ListExercises')
    await failure.getByRole('button', { name: 'Try again' }).click()

    await expect(page.locator('a[href^="/exercises/"] strong').first()).toBeVisible()
    await expect(failure).toHaveCount(0)
  })

  // Tapping "Log in" against an unreachable server used to do nothing at all.
  test('says so when a sign-in cannot reach the server', async ({ page }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    await page.goto('/logout')
    await expect(page).toHaveURL(/\/login$/)

    await page.route('**/Login', (route) => route.abort())
    await page.getByLabel('Email address').fill('alex@example.test')
    await page.getByLabel('Password', { exact: true }).fill('password123')
    await page.getByRole('button', { name: 'Log in' }).click()

    await expect(page.getByRole('alert')).toContainText('offline')
    await expect(page).toHaveURL(/\/login$/)
  })

  test('completes a workout offline and syncs it on reconnect @mutation', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const exerciseName = await startQuickWorkout(page)

    await context.setOffline(true)
    let synced: Promise<unknown> | undefined
    try {
      await logFirstSet(page, exerciseName)

      // Finishing without internet is a success, not an error: the workout is
      // stored on the device, the draft is gone, and the user is back home.
      await finishAndSave(page)
      await expect(page.getByText('Workout saved on this device')).toBeVisible()
      await expect(page).toHaveURL(/\/home$/)
      await expect(offlineBanner(page)).toContainText('1 change will sync')

      // Armed before reconnecting so the replayed save cannot slip past it.
      synced = page.waitForResponse(
        (response) => response.url().includes('CreateWorkout') && response.ok(),
      )
    } finally {
      await context.setOffline(false)
    }

    // Reconnecting replays the queued save without any further interaction.
    await synced
    await page.goto('/workout')
    // Scoped to the history: the quick-start card at the top of the screen is
    // also a link, and it is called Quick workout too.
    const history = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Previous workouts' }) })
    await expect(history.getByRole('link', { name: /Quick workout/ }).first()).toBeVisible()
  })

  // Adding a movement in a gym with no signal used to fail outright, with the
  // exercise kept nowhere: the queue could only replay a finished workout.
  test('creates an exercise offline, trains it, and syncs it on reconnect', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const exerciseName = `Sled push ${Date.now()}`

    await openLibraryOnline(page)

    await context.setOffline(true)
    let created: Promise<unknown> | undefined
    try {
      await createExerciseOffline(page, exerciseName)

      // The workout picker offers it, so the session that wanted the movement
      // can be built out of it before the queue has flushed.
      await trainInQuickWorkout(page, exerciseName)
      await finishAndSave(page)
      await expect(page).toHaveURL(/\/home$/)

      // Armed before reconnecting so the replayed create cannot slip past it.
      created = page.waitForResponse(
        (response) => response.url().includes('CreateExercise') && response.ok(),
      )
    } finally {
      await context.setOffline(false)
    }

    await created
    await expect(offlineBanner(page)).toHaveCount(0)

    // Stored once, under the id the device has been using all along, so the
    // workout that already references it resolves without remapping.
    await page.goto('/exercises')
    await expect(
      page.locator('a[href^="/exercises/"] strong').filter({ hasText: exerciseName }),
    ).toHaveCount(1)

    // The id the device minted is the id the server stored it under, so the
    // link the library has been showing all along now opens the real exercise.
    await page.locator('a[href^="/exercises/"]').filter({ hasText: exerciseName }).first().click()
    await expect(page.getByRole('heading', { name: exerciseName })).toBeVisible()
  })

  // The queue lets go of the create before the library refetches, so the row
  // must stay put, and become the link to the exercise the server now holds.
  test('keeps an exercise created offline listed through the sync', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const exerciseName = `Farmer carry ${Date.now()}`
    await openLibraryOnline(page)

    await context.setOffline(true)
    let created: Promise<unknown> | undefined
    try {
      await createExerciseOffline(page, exerciseName)
      // Its page would ask the backend for an exercise it does not have yet.
      await expect(page.getByRole('link', { name: exerciseName })).toHaveCount(0)

      created = page.waitForResponse(
        (response) => response.url().includes('CreateExercise') && response.ok(),
      )
    } finally {
      await context.setOffline(false)
    }

    await created
    // Same screen, no reload: the row never left, and now opens the exercise.
    await page.getByRole('link', { name: exerciseName }).click()
    await expect(page.getByRole('heading', { name: exerciseName })).toBeVisible()
  })

  // Back online mid-session, the save must not overtake the queued create of
  // the exercise it logs, or the server refuses a workout naming one it lacks.
  test('saves a workout on an exercise still syncing once back online', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const exerciseName = `Sled drag ${Date.now()}`
    await openLibraryOnline(page)

    await context.setOffline(true)
    try {
      await createExerciseOffline(page, exerciseName)
      await trainInQuickWorkout(page, exerciseName)

      // Held back so the save below is tapped while the replay is in flight.
      await page.route('**/CreateExercise', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000))
        await route.continue()
      })
    } finally {
      await context.setOffline(false)
    }

    const saved = page.waitForResponse(
      (response) => response.url().includes('CreateWorkout') && response.ok(),
    )
    await finishAndSave(page)
    await saved
    // Saved online, so it opens the workout rather than going home queued.
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    await expect(page.getByRole('table', { name: `${exerciseName} sets` })).toBeVisible()
  })

  // The whole gym-basement sequence: every step used to fail, because neither
  // the exercise nor the routine had an id until the server minted one.
  test('builds a routine offline out of an offline exercise, trains it, and syncs both @mutation', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const exerciseName = `Sled pull ${Date.now()}`
    const draftName = `Basement ${Date.now()}`
    const routineName = `${draftName} edited`
    const routineCard = (name: string) =>
      page.getByRole('main').locator('article').filter({ hasText: name })

    await page.goto('/routines')
    await expect(page.getByRole('main').locator('article').first()).toBeVisible()
    await openLibraryOnline(page)

    await context.setOffline(true)
    let saved: Promise<unknown> | undefined
    try {
      await createExerciseOffline(page, exerciseName)

      // Training opens on the routines.
      await navLink(page, 'Training').click()
      await expect(page).toHaveURL(/\/routines$/)
      await page.getByRole('link', { name: 'New routine' }).first().click()
      await page.getByRole('button', { name: /^Blank/ }).click()
      await page.getByLabel('Routine name').fill(draftName)
      await page.getByRole('button', { name: /Add exercise/ }).click()
      await page
        .getByRole('dialog')
        .getByRole('button')
        .filter({ hasText: exerciseName })
        .first()
        .click()
      await page.getByRole('button', { name: 'Create routine' }).click()
      await expect(page.getByText('Routine saved on this device')).toBeVisible()
      await expect(routineCard(draftName)).toBeVisible()

      await routineCard(draftName)
        .getByRole('link', { name: new RegExp(draftName) })
        .click()
      await page.getByRole('link', { name: 'Edit exercises' }).click()
      await page.getByLabel('Routine name').fill(routineName)
      await page.getByRole('button', { name: 'Save changes' }).click()
      await expect(page.getByText('Changes saved on this device')).toBeVisible()
      // The rename joins the create it edits: the exercise, and one routine.
      await expect(offlineBanner(page)).toContainText('2 changes will sync')

      await page.getByRole('link', { name: 'Start workout' }).click()
      await logFirstSet(page, exerciseName)
      await finishAndSave(page)
      await expect(page).toHaveURL(/\/home$/)

      // The workout is last in the queue, so its save is everything's.
      saved = page.waitForResponse(
        (response) => response.url().includes('CreateWorkout') && response.ok(),
      )
    } finally {
      await context.setOffline(false)
    }

    await saved
    await expect(offlineBanner(page)).toHaveCount(0)

    // One routine, in the state the device was showing.
    await page.goto('/routines')
    await expect(routineCard(draftName)).toHaveCount(1)
    await expect(routineCard(routineName)).toHaveCount(1)

    // The workout hangs off it, so the routine knows when it was last trained.
    await page.goto('/workout')
    const history = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Previous workouts' }) })
    await expect(history.getByRole('link', { name: new RegExp(routineName) }).first()).toBeVisible()
  })

  // A save the server committed but whose reply never arrived is queued and
  // sent again on reconnect. It used to be stored twice; the key the request
  // carries lets the server answer the repeat with the workout it already has.
  test('saves a workout once when the reply to its save is lost @mutation', async ({
    context,
    page,
  }, testInfo) => {
    testInfo.annotations.push(allowRuntimeErrors)

    const workoutsStat = page
      .getByRole('region', { name: 'Training summary' })
      .locator('article')
      .filter({ hasText: 'workouts' })
      .locator('strong')
    await page.goto('/profile')
    await expect(workoutsStat).toBeVisible()
    const before = Number((await workoutsStat.innerText()).replace(/\D/g, ''))

    const exerciseName = await startQuickWorkout(page)
    await logFirstSet(page, exerciseName)

    // The server commits the save, and the connection drops before its reply.
    // Offline, the home screen's reads cannot report the backend reachable
    // and replay the queue before the banner is read.
    await page.route(
      '**/api.v1.WorkoutService/CreateWorkout',
      async (route) => {
        await route.fetch()
        await context.setOffline(true)
        await route.abort('failed')
      },
      { times: 1 },
    )
    await finishAndSave(page)
    await expect(page.getByText('Workout saved on this device')).toBeVisible()
    await expect(offlineBanner(page)).toContainText('1 change will sync')

    // The queue replays when the browser reports the connection back.
    const synced = page.waitForResponse(
      (response) => response.url().includes('CreateWorkout') && response.ok(),
    )
    await context.setOffline(false)
    await synced
    await expect(offlineBanner(page)).toHaveCount(0)

    await page.goto('/profile')
    // Rendered through formatNumber(), so the expectation carries separators too.
    await expect(workoutsStat).toHaveText((before + 1).toLocaleString('en-US'))
  })
})
