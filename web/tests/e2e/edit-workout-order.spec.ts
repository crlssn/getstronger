import { expect, logIn, resetSeedData, test } from './fixtures'

// Its own file, so the reorder below never reaches the specs that read the
// seeded circuit in the order it was trained.
test.beforeAll(resetSeedData)

test.describe('reordering a workout trained in blocks', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  // Squats are the straight block, push-ups and lunges the circuit after it.
  // The edit used to say "updated" while the page went on drawing the old order.
  test('shows a circuit in the order it was edited to @mutation', async ({ page }) => {
    await page.goto('/profile')
    await page.getByRole('link', { name: /Public profile/ }).click()
    await page.getByRole('link', { name: 'View Full Body Circuit workout details' }).first().click()
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workoutUrl = page.url()

    await page.goto(`${workoutUrl}/edit`)
    const handles = page.getByRole('button', { name: /^Reorder / })
    await expect(handles).toHaveCount(2)
    const first = (await handles.first().getAttribute('aria-label')) ?? ''
    const second = (await handles.last().getAttribute('aria-label')) ?? ''

    await page.getByRole('button', { name: second, exact: true }).focus()
    await page.keyboard.press('ArrowUp')
    await expect(handles.first()).toHaveAccessibleName(second)

    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Workout updated')
    await expect(page).toHaveURL(/\/workouts\/[0-9a-f-]+$/)

    // Read back from the API, on the page and then in the form.
    const moved = second.replace('Reorder ', '')
    const passed = first.replace('Reorder ', '')
    const exercises = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Exercises', exact: true }) })
    await expect(exercises).toContainText(passed)
    // Every round repeats both names, so it is the first of each that counts.
    const drawn = await exercises.innerText()
    expect(drawn.indexOf(moved)).toBeGreaterThanOrEqual(0)
    expect(drawn.indexOf(moved)).toBeLessThan(drawn.indexOf(passed))

    await page.goto(`${workoutUrl}/edit`)
    await expect(handles.first()).toHaveAccessibleName(second)
    await expect(handles.last()).toHaveAccessibleName(first)
  })
})
