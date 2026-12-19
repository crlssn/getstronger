// Browser suites repeatedly sign in as the same seeded people. These larger
// budgets apply only to the local test servers, never to a deployed target.
// Loopback is trusted as a proxy so a spec can sign in from a forwarded source.
export const localAuthRatePolicy = {
  AUTH_RATE_ACCOUNT_ATTEMPTS: '100',
  AUTH_RATE_ACCOUNT_CEILING_ATTEMPTS: '150',
  AUTH_RATE_ACCOUNT_WINDOW: '15m',
  AUTH_RATE_SOURCE_ATTEMPTS: '1000',
  AUTH_RATE_SOURCE_WINDOW: '1m',
  AUTH_RATE_TRUSTED_PROXIES: '127.0.0.1/32,::1/128',
}
