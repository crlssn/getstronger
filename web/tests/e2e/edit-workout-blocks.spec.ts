import { allowRuntimeErrors, expect, logIn, resetSeedData, test } from './fixtures'

// Its own file, so the edit below never reaches the interval session the
// workout lifecycle spec reads unchanged.
test.beforeAll(resetSeedData)

test.describe('editing a workout trained in blocks', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  // The seeded walk is in two blocks: once to warm up, then four times in the
  // repeat. Removing the warm-up walk used to slide the first repeat walk into
  // the warm-up, because each set was put back by its index in the list.
  test('keeps every other set in its block when one is removed @mutation', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.route('https://tiles.openfreemap.org/**', (route) => route.abort())

    await page.goto('/workout')
    await page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Previous workouts' }) })
      .getByRole('link')
      .filter({ hasText: 'Walk-Run Intervals' })
      .first()
      .click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workoutUrl = page.url()

    const blocks = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Exercises', exact: true }) })
    await expect(blocks.getByText('Warm-up', { exact: true })).toBeVisible()
    await expect(blocks.getByText('Repeat', { exact: true })).toBeVisible()

    await page.goto(`${workoutUrl}/edit`)
    const walkEntry = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: 'Walk', exact: true }) })
    await walkEntry.getByRole('button', { name: 'Remove set 1' }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Workout updated')
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    // The warm-up held only the walk that was removed, so it goes; the repeat
    // keeps all four of its walks rather than lending one to the warm-up.
    await expect(blocks.getByText('Repeat', { exact: true })).toBeVisible()
    await expect(blocks.getByText('Warm-up', { exact: true })).toHaveCount(0)

    await page.goto(`${workoutUrl}/edit`)
    await expect(walkEntry.getByRole('button', { name: /^Remove set \d+$/ })).toHaveCount(4)
  })
})
