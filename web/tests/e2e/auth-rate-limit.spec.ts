import type { APIRequestContext } from '@playwright/test'

import { localAuthRatePolicy } from '../auth-rate-policy'
import { allowRuntimeErrors, expect, logIn, resetSeedData, test } from './fixtures'
import { seedEmail, seedPassword } from './seed'

test.beforeAll(resetSeedData)

const endpoint = `http://localhost:${process.env.E2E_SERVER_PORT ?? '18180'}/api.v1.AuthService/Login`
const accountAttempts = Number(localAuthRatePolicy.AUTH_RATE_ACCOUNT_ATTEMPTS)
const ceilingAttempts = Number(localAuthRatePolicy.AUTH_RATE_ACCOUNT_CEILING_ATTEMPTS)

// Each source is a forwarded address, so none of them is the browser's own.
const logInFrom = (request: APIRequestContext, source: string, email: string, password: string) =>
  request.post(endpoint, {
    data: { email, password },
    headers: { 'X-Forwarded-For': source },
  })

const failFrom = async (
  request: APIRequestContext,
  source: string,
  email: string,
  attempts: number,
) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await logInFrom(request, source, email, 'incorrect')
    expect(response.status()).toBe(400)
    await response.dispose()
  }
}

test('shows exhausted authentication budgets inline and lets another account sign in @mutation', async ({
  page,
  request,
}) => {
  test.info().annotations.push(allowRuntimeErrors)
  const email = 'rate-limit-unknown@example.test'
  await failFrom(request, '198.51.100.1', email, accountAttempts)
  await failFrom(request, '198.51.100.2', email, ceilingAttempts - accountAttempts)

  await page.goto('/login')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('incorrect')
  const refused = page.waitForResponse(
    (response) => response.url().endsWith('/api.v1.AuthService/Login') && response.status() === 429,
  )
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await refused
  await expect(page.locator('form').getByRole('alert')).toContainText(
    'Too many attempts. Please try again later.',
  )
  await expect(page).toHaveURL(/\/login$/)
  await logIn(page)
  await expect(page).toHaveURL(/\/home$/)
})

test('lets the owner sign in while someone elsewhere is locked out guessing @mutation', async ({
  page,
  request,
}) => {
  const guesser = '198.51.100.3'
  await failFrom(request, guesser, seedEmail, accountAttempts)
  const refused = await logInFrom(request, guesser, seedEmail, seedPassword)
  expect(refused.status()).toBe(429)
  await refused.dispose()

  await logIn(page)
  await expect(page).toHaveURL(/\/home$/)
})
