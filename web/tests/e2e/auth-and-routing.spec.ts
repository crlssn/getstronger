import {
  allowRuntimeErrors,
  boxOf,
  expect,
  expectAccessible,
  logIn,
  logInAs,
  newUserEmail,
  passwordResetToken,
  resetSeedData,
  seedPassword,
  test,
  uniqueName,
  verificationToken,
  waitForHome,
} from './fixtures'

test.beforeAll(resetSeedData)

test.describe('guest authentication and routing', () => {
  test('routes guests through the public authentication pages @smoke', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: 'Log in to GetStronger' })).toBeVisible()
    await expect(page.getByText('Lift it. Log it. Beat it.')).toBeVisible()
    await expectAccessible(page)

    await page.getByRole('link', { name: 'Create an account' }).click()
    await expect(page).toHaveURL(/\/signup$/)
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
    await expect(page.getByText('Lift it. Log it. Beat it.')).toBeVisible()
    await expect(page.getByLabel('Username')).toBeVisible()
    await expect(page.getByRole('link', { name: 'privacy policy' })).toHaveAttribute(
      'href',
      '/privacy',
    )

    await page.getByRole('link', { name: 'Log in', exact: true }).click()
    await page.getByRole('link', { name: 'Forgot password?' }).click()
    await expect(page).toHaveURL(/\/forgot-password$/)
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
  })

  test('rejects invalid credentials without authenticating', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.goto('/login')
    await page.getByLabel('Email address').fill('nobody@example.com')
    await page.getByLabel('Password', { exact: true }).fill('not-the-password')

    await page.getByRole('button', { name: 'Log in' }).click()

    await expect(page.getByRole('alert')).toContainText(
      'That was not accepted. Check what you entered and try again.',
    )
    await expect(page).toHaveURL(/\/login$/)

    // The complaint stays inline in the form rather than toasting: it sits
    // with the fields that need correcting and does not dismiss itself.
    await expect(page.getByRole('status')).toBeHidden()
    await expect(page.locator('form').getByRole('alert')).toBeVisible()
  })

  // A link the schema turns away and one it lets through to a token nothing
  // matches read the same to whoever clicked it: the page says the link did not
  // work and offers the way to a new one, rather than showing nothing.
  test('explains a verification link that names no account @smoke', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)

    for (const token of ['not-a-token', '00000000-0000-0000-0000-000000000000']) {
      await page.goto(`/verify-email?token=${token}`)
      await expect(page.getByRole('alert')).toContainText('That link did not work')
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
      await expect(page).toHaveURL(/\/verify-email/)
    }

    // The only way forward is the one that issues a link that will work.
    await page.getByRole('link', { name: 'Send a new link' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)
  })

  test('signs up, resends the verification link, verifies and logs in @mutation', async ({
    page,
  }) => {
    // The flow spans signup, a login attempt, a resend and the verification
    // link, and reads the token straight from the database.
    test.slow()
    test.info().annotations.push(allowRuntimeErrors)
    const email = `${uniqueName('e2e-signup').replaceAll(' ', '-')}@example.com`.toLowerCase()
    const password = 'StrongPassword123!'

    await page.goto('/signup')
    await page.getByLabel('Name', { exact: true }).fill('E2E Member')
    // The name suggests the username, so most people never touch that field.
    await expect(page.getByLabel('Username')).toHaveValue('e2emember')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)

    // Units are not asked for here; the account starts metric and is changed
    // in the profile.
    await expect(page.getByText('Preferred weight unit')).toHaveCount(0)
    await expect(page.getByText('Preferred distance unit')).toHaveCount(0)

    // A name the app keeps for itself is refused, whether it carries the brand
    // through separators or is one of the app's own routes. The words are the
    // ones a held name gets, so nothing tells the reader which applied — these
    // go first, before any other refusal has put an alert on screen.
    for (const reserved of ['xX.get.stronger.Xx', 'verify_email']) {
      await page.getByLabel('Username').fill(reserved)
      await page.getByRole('button', { name: 'Create an account' }).click()
      await expect(page.getByRole('alert')).toContainText('already taken')
      await expect(page).toHaveURL(/\/signup$/)
    }

    // A username someone already holds is refused the same way and leaves the
    // rest of the form intact.
    await page.getByLabel('Username').fill('alex')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page.getByRole('alert')).toContainText('already taken')
    await expect(page).toHaveURL(/\/signup$/)

    await page.getByLabel('Username').fill(`e2e.${Date.now()}`)

    // bcrypt hashes at most 72 bytes, so a longer passphrase — what a password
    // manager offers — is refused as bad input rather than dying as an
    // internal error. The two render different catalogue messages.
    const tooLong = 'a'.repeat(73)
    await page.getByLabel('Password', { exact: true }).fill(tooLong)
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page.getByRole('alert')).toContainText(
      'That was not accepted. Check what you entered and try again.',
    )
    await expect(page.getByRole('alert')).not.toContainText('Something went wrong')
    await expect(page).toHaveURL(/\/signup$/)

    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create an account' }).click()

    // The notice says the link was sent, not that the account is verified.
    await expect(page).toHaveURL(/\/verify-email\/pending$/)
    await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible()
    await expect(page.getByText('Waiting for verification')).toBeVisible()
    await expect(page.getByText('Your account is not verified yet')).toBeVisible()
    // The destination is masked rather than printed in full.
    await expect(page.getByText(`@${email.split('@')[1]}.`)).toBeVisible()
    await expect(page.getByText(email, { exact: true })).toHaveCount(0)
    // The signup email already counts towards the resend rate limit.
    await expect(page.getByRole('button', { name: /Send again in \d+s/ })).toBeDisabled()
    await expectAccessible(page)

    // Logging in before verifying returns to the same actionable state.
    await page.goto('/login')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)

    // A reload without the stored address still offers a way to resend.
    await page.evaluate(() => sessionStorage.clear())
    await page.reload()
    await page.getByLabel('Email address').fill(email)
    await page.getByRole('button', { name: 'Send a new link' }).click()
    await expect(page.getByRole('status')).toContainText('a new link is on its way')
    await expect(page.getByRole('button', { name: /Send again in \d+s/ })).toBeDisabled()

    await page.goto(`/verify-email?token=${verificationToken(email)}`)
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('status')).toContainText('Thank you for verifying your email')

    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/home$/)

    // A new account is metric until the settings say otherwise.
    await page.goto('/settings/units')
    await expect(
      page
        .getByRole('group', { name: 'Preferred weight unit' })
        .getByRole('button', { name: 'kg', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      page
        .getByRole('group', { name: 'Preferred distance unit' })
        .getByRole('button', { name: 'km', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  test('treats one mailbox as one account whatever the case @mutation', async ({ page }) => {
    // Mail providers deliver Alice@example.com and alice@example.com to the
    // same inbox, so the app has to as well: the second signup must not open a
    // second account, and the first must accept a lowercased login.
    test.slow()
    test.info().annotations.push(allowRuntimeErrors)

    const local = uniqueName('E2E-Case').replaceAll(' ', '-')
    const mixedCase = `${local}@Example.com`
    const password = 'StrongPassword123!'
    const username = `e2e.case.${Date.now()}`

    await page.goto('/signup')
    await page.getByLabel('Name', { exact: true }).fill('E2E Casing')
    await page.getByLabel('Username').fill(username)
    await page.getByLabel('Email address').fill(mixedCase)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)

    // The same address lowercased is the same mailbox. Signup answers the same
    // way it answers any duplicate, so that it cannot be used to discover who
    // is registered; what it must not do is open a second account.
    await page.goto('/signup')
    await page.getByLabel('Name', { exact: true }).fill('E2E Twin')
    await page.getByLabel('Username').fill(`${username}.twin`)
    await page.getByLabel('Email address').fill(mixedCase.toLowerCase())
    await page.getByLabel('Password', { exact: true }).fill('AnotherPassword123!')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)

    await page.goto(`/verify-email?token=${verificationToken(mixedCase)}`)
    await expect(page).toHaveURL(/\/login$/)

    // The address typed back lowercased, as an autocorrecting keyboard leaves
    // it, reaches the account that signed up with capitals.
    await logInAs(page, mixedCase.toLowerCase(), password)

    // And it is the first account, not a second one the twin signup opened.
    await page.goto('/profile')
    await expect(page.getByText(`@${username} · Edit profile`, { exact: true })).toBeVisible()
  })

  test('accepts password reset requests without exposing account existence', async ({ page }) => {
    await page.goto('/forgot-password')
    await page
      .getByLabel('Email address')
      .fill(`${uniqueName('unknown').replaceAll(' ', '-')}@example.com`)
    await page.getByRole('button', { name: 'Send reset link' }).click()

    await expect(page.getByRole('status')).toContainText(
      'Please check your inbox to reset your password',
    )
    await expect(page.getByLabel('Email address')).toHaveValue('')

    // The toast floats near the bottom of the viewport, over the tab bar where
    // nothing needs reading, clear of both edges and inside the column the rest
    // of the page is read in. At the top it covered the page's own title.
    const toast = await boxOf(page.getByRole('status'))
    const viewport = page.viewportSize()
    const height = viewport?.height ?? 0

    expect(toast.y).toBeGreaterThan(height / 2)
    expect(toast.y + toast.height).toBeLessThanOrEqual(height)
    expect(toast.x).toBeGreaterThan(0)
    expect(toast.x + toast.width).toBeLessThanOrEqual(viewport?.width ?? 0)

    // Nothing has to be tapped for it to go: it takes itself away.
    await expect(page.getByRole('status')).toBeHidden({ timeout: 15_000 })
  })

  // The stores need a policy URL that opens without an account.
  test('opens the privacy policy without signing in @smoke', async ({ page }) => {
    await page.goto('/privacy')

    await expect(page).toHaveURL(/\/privacy$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'What we store' })).toBeVisible()
    await expectAccessible(page)
  })

  // Google's Data safety form and App Store Connect both want a deletion URL
  // that answers for someone who has already uninstalled the app — so it has
  // to open with no session, and the policy has to lead to it.
  test('opens the account deletion page without signing in @smoke', async ({ page }) => {
    await page.goto('/delete-account')

    await expect(page).toHaveURL(/\/delete-account$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Delete your account' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'What is deleted' })).toBeVisible()
    await expect(page.getByText('privacy@getstronger.studio')).toBeVisible()
    await expectAccessible(page)

    await page.goto('/privacy')
    await page.getByRole('link', { name: 'How to delete your account' }).click()
    await expect(page).toHaveURL(/\/delete-account$/)
  })

  test('shows the not-found route', async ({ page }) => {
    await page.goto('/this-route-does-not-exist')
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  })
})

// A reset is what someone reaches for when they suspect another person is in
// their account, so this walks the whole route on two devices: one holds a
// session, the other resets the password, and the first is proven to be out.
test.describe('password reset', () => {
  test('ends the sessions that were open before the reset @mutation', async ({ browser, page }) => {
    test.slow()
    test.info().annotations.push(allowRuntimeErrors)

    const email = `${uniqueName('e2e-reset').replaceAll(' ', '-')}@example.com`.toLowerCase()
    const password = 'StrongPassword123!'
    const newPassword = 'BrandNewPassword456!'

    await page.goto('/signup')
    await page.getByLabel('Name', { exact: true }).fill('E2E Resetter')
    await page.getByLabel('Username').fill(`e2e.resetter.${Date.now()}`)
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)

    await page.goto(`/verify-email?token=${verificationToken(email)}`)
    await expect(page).toHaveURL(/\/login$/)
    await logInAs(page, email, password)

    // This browser now holds the session the reset has to end. The pages that
    // reset a password are for guests, so the reset itself happens elsewhere.
    const other = await browser.newContext({ baseURL: new URL(page.url()).origin })
    const device = await other.newPage()

    await device.goto('/forgot-password')
    await device.getByLabel('Email address').fill(email)
    await device.getByRole('button', { name: 'Send reset link' }).click()
    await expect(device.getByRole('status')).toContainText(
      'Please check your inbox to reset your password',
    )

    await device.goto(`/reset-password?token=${passwordResetToken(email)}`)
    await device.getByLabel('New password', { exact: true }).fill(newPassword)
    await device.getByLabel('Confirm new password').fill(newPassword)
    await device.getByRole('button', { name: 'Update password' }).click()
    await expect(device).toHaveURL(/\/login$/)
    await logInAs(device, email, newPassword)
    await other.close()

    // The first browser is still on /home with an access token that is good for
    // another fifteen minutes; standing in for that quarter of an hour passing
    // is all this does. What it cannot fake is the refresh token behind it,
    // which the reset deleted, so the renewal fails and the session ends.
    await page.evaluate(() => {
      const auth = JSON.parse(window.localStorage.getItem('auth') ?? '{}')
      auth.state.accessToken = 'expired.access.token'
      window.localStorage.setItem('auth', JSON.stringify(auth))
    })
    await page.goto('/profile')

    await expect(page).toHaveURL(/\/login$/)
    // And the old password no longer opens it either.
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page.getByRole('alert')).toContainText(
      'That was not accepted. Check what you entered and try again.',
    )
  })
})

// Apple and Google both require an account created in the app to be deletable
// from inside it, so this walks the whole route: a real account is signed up,
// verified, deleted, and then proven gone by trying to sign back in.
test.describe('account deletion', () => {
  test('deletes the account and everything it owns @mutation', async ({ page }) => {
    test.slow()
    test.info().annotations.push(allowRuntimeErrors)

    const email = `${uniqueName('e2e-delete').replaceAll(' ', '-')}@example.com`.toLowerCase()
    const password = 'StrongPassword123!'

    await page.goto('/signup')
    await page.getByLabel('Name', { exact: true }).fill('E2E Leaver')
    await page.getByLabel('Username').fill(`e2e.leaver.${Date.now()}`)
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page).toHaveURL(/\/verify-email\/pending$/)

    await page.goto(`/verify-email?token=${verificationToken(email)}`)
    await expect(page).toHaveURL(/\/login$/)
    await logInAs(page, email, password)

    // Something of the account's own, so the deletion has data to take with it.
    await page.goto('/exercises/create')
    const exercise = uniqueName('Leaver Press')
    await page.locator('form input[type="text"]').first().fill(exercise)
    await page.getByRole('button', { name: 'Create exercise' }).click()
    await expect(page).toHaveURL(/\/exercises$/)
    await expect(page.getByText(exercise)).toBeVisible()

    await page.goto('/settings/account')
    await page
      .getByRole('region', { name: 'Danger zone' })
      .getByRole('button', { name: /Delete account/ })
      .click()

    const sheet = page.getByRole('dialog')
    await expect(sheet).toContainText('cannot be undone')

    // A wrong password is refused without ending the session or the sheet.
    await sheet.getByLabel('Confirm with your password').fill('not-the-password')
    await sheet.getByRole('button', { name: 'Delete my account' }).click()
    await expect(sheet.getByRole('alert')).toContainText('That password is not correct.')
    await expect(page).toHaveURL(/\/settings\/account$/)

    await sheet.getByLabel('Confirm with your password').fill(password)
    await sheet.getByRole('button', { name: 'Delete my account' }).click()

    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('status')).toContainText('Your account has been deleted.')

    // The account is gone from the server, not just from this browser.
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page.getByRole('alert')).toContainText(
      'That was not accepted. Check what you entered and try again.',
    )
    await expect(page).toHaveURL(/\/login$/)
  })

  // A comment notifies every earlier commenter, with the new commenter as its
  // actor and the leaving account's workout as its subject. Once the workout
  // is gone the list cannot show that notification, so it must not be counted.
  test('clears what others were told about the account’s workouts @mutation', async ({
    browser,
    page,
  }) => {
    test.slow()
    test.info().annotations.push(allowRuntimeErrors)

    const leaverContext = await browser.newContext()
    const leaver = await leaverContext.newPage()
    const email = `${uniqueName('e2e-orphan').replaceAll(' ', '-')}@example.com`.toLowerCase()
    const password = 'StrongPassword123!'

    await leaver.goto('/signup')
    await leaver.getByLabel('Name', { exact: true }).fill('E2E Orphan')
    await leaver.getByLabel('Username').fill(`e2e.orphan.${Date.now()}`)
    await leaver.getByLabel('Email address').fill(email)
    await leaver.getByLabel('Password', { exact: true }).fill(password)
    await leaver.getByRole('button', { name: 'Create an account' }).click()
    await expect(leaver).toHaveURL(/\/verify-email\/pending$/)
    await leaver.goto(`/verify-email?token=${verificationToken(email)}`)
    await expect(leaver).toHaveURL(/\/login$/)
    await logInAs(leaver, email, password)

    const exercise = uniqueName('Orphan Press')
    await leaver.goto('/exercises/create')
    await leaver.locator('form input[type="text"]').first().fill(exercise)
    await leaver.getByRole('button', { name: 'Create exercise' }).click()
    await expect(leaver).toHaveURL(/\/exercises$/)

    await leaver.goto('/workouts/quick')
    await leaver.getByRole('button', { name: 'Choose exercise' }).click()
    const picker = leaver.getByRole('dialog', { name: 'Add exercise' })
    await picker.getByLabel('Search exercises').fill(exercise)
    await picker.getByRole('button').filter({ hasText: exercise }).first().click()
    await leaver.getByRole('textbox', { name: `${exercise} set 1 weight`, exact: true }).fill('25')
    await leaver.getByRole('textbox', { name: `${exercise} set 1 reps`, exact: true }).fill('8')
    await leaver.getByRole('button', { name: 'Complete exercise' }).click()
    await leaver.getByRole('button', { name: 'Finish workout' }).click()
    await leaver.getByRole('dialog').getByRole('button', { name: 'Finish and save' }).click()
    await expect(leaver).toHaveURL(/\/workouts\/[0-9a-f-]+$/)
    const workout = new URL(leaver.url()).pathname

    const comment = async (commenter: typeof page, text: string) => {
      await commenter.goto(workout)
      await commenter.getByLabel('Add a comment').fill(text)
      await commenter.getByRole('button', { name: 'Post comment' }).click()
      await expect(commenter.getByText(text, { exact: true })).toBeVisible()
    }

    // Alex starts from nothing unread, so Sam's comment below is all the
    // badge can be counting.
    await logIn(page)
    await page.goto('/notifications')
    const markAll = page.getByRole('button', { name: 'Mark all read' })
    await markAll.click()
    await expect(markAll).toBeHidden()
    await comment(page, uniqueName('First'))

    const samsContext = await browser.newContext()
    const sam = await samsContext.newPage()
    await logInAs(sam, newUserEmail, seedPassword)
    await comment(sam, uniqueName('Second'))
    await samsContext.close()

    // Sam's comment reaches Alex off an event, not inside the request.
    await expect(async () => {
      await page.goto('/profile')
      await expect(page.getByRole('link', { name: 'Notifications, 1 unread' })).toBeVisible({
        timeout: 5_000,
      })
    }).toPass({ timeout: 20_000 })

    await leaver.goto('/settings/account')
    await leaver
      .getByRole('region', { name: 'Danger zone' })
      .getByRole('button', { name: /Delete account/ })
      .click()
    const sheet = leaver.getByRole('dialog')
    await sheet.getByLabel('Confirm with your password').fill(password)
    await sheet.getByRole('button', { name: 'Delete my account' }).click()
    await expect(leaver).toHaveURL(/\/login$/)
    await leaverContext.close()

    await page.goto('/profile')
    await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible()
  })
})

test.describe('authenticated session routing', () => {
  test.beforeEach(async ({ page }) => logIn(page))

  test('persists the session across reloads and keeps guests out of auth pages @smoke', async ({
    page,
  }) => {
    await page.reload()
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await waitForHome(page)

    await page.goto('/login')
    await expect(page).toHaveURL(/\/home$/)
  })

  // Not @smoke: Safari and Firefox cap cookie lifetimes on their own terms, so
  // only Chromium says anything reliable about what the server asked for.
  test('keeps the refresh token for the thirty days the session lasts', async ({ page }) => {
    const cookie = (await page.context().cookies()).find(({ name }) => name === 'refreshToken')
    expect(cookie, 'Logging in should store a refresh-token cookie').toBeDefined()

    const thirtyDays = 30 * 24 * 60 * 60
    const lifetime = (cookie?.expires ?? 0) - Date.now() / 1000
    // An upper bound as well as a lower one: a Max-Age in the wrong unit is
    // clamped by the browser to its own cap rather than rejected, so only the
    // ceiling shows the difference between thirty days and four hundred.
    expect(lifetime).toBeGreaterThan(thirtyDays - 60 * 60)
    expect(lifetime).toBeLessThanOrEqual(thirtyDays)
  })

  test('logs out and protects the session after reload @mutation', async ({ page }) => {
    await page.goto('/profile')
    await page.getByRole('link', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    await page.goto('/profile')
    await expect(page).toHaveURL(/\/login$/)
  })

  // An account has one refresh token, so a second device signing in holds the
  // same cookie. Once the first device logs out that token is gone, and the
  // second device — still open, its access token good for another quarter of an
  // hour — has nothing left to revoke. Logging out must expire the dead cookie
  // all the same.
  test('expires the cookie when the session it names has already ended @mutation', async ({
    browser,
    page,
  }) => {
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin })
    const device = await second.newPage()
    await logIn(device)

    await page.goto('/profile')
    await page.getByRole('link', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    const staleCookie = async () =>
      (await second.cookies()).find(({ name }) => name === 'refreshToken')
    expect(await staleCookie(), 'The second device should still hold the cookie').toBeDefined()

    // Navigated within the app rather than reloaded: a reload renews the access
    // token first, and that is what would notice the session had ended. The tab
    // is matched on its trailing name because it carries an unread badge, and
    // because a bare 'Me' also matches 'Home'.
    await device
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: /Me$/ })
      .click()
    await expect(device).toHaveURL(/\/profile$/)
    await device.getByRole('link', { name: 'Log out' }).click()
    await expect(device).toHaveURL(/\/login$/)
    expect(await staleCookie(), 'Logging out should expire the cookie either way').toBeUndefined()

    await second.close()
  })

  test('logs out when a protected endpoint reports an expired session', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.route('**/api.v1.UserService/GetUser', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'unauthenticated', message: 'session expired' }),
      })
    })

    await page.goto('/profile')
    await expect(page).toHaveURL(/\/login$/)

    await page.goto('/profile')
    await expect(page).toHaveURL(/\/login$/)
  })

  test('logs out when the current user no longer exists', async ({ page }) => {
    test.info().annotations.push(allowRuntimeErrors)
    await page.route('**/api.v1.UserService/GetUser', async (route) => {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'not_found', message: 'user not found' }),
      })
    })

    await page.goto('/profile')
    await expect(page).toHaveURL(/\/login$/)
  })
})
