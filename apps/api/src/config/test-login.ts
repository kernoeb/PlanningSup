// Hosts where the test password login must never run.
const PRODUCTION_HOSTS = new Set(['planningsup.app', 'www.planningsup.app'])

export interface TestPasswordLoginSettings {
  enabled: boolean
  authEnabled: boolean
  publicOrigin: string
  email?: string
  password?: string
}

/** Throws at startup when AUTH_TEST_PASSWORD_LOGIN is set where it must not be, or set without its account. */
export function checkTestPasswordLogin(settings: TestPasswordLoginSettings) {
  if (!settings.enabled) return
  if (PRODUCTION_HOSTS.has(new URL(settings.publicOrigin).hostname)) {
    throw new Error('AUTH_TEST_PASSWORD_LOGIN must never be set in production')
  }
  if (!settings.authEnabled) throw new Error('AUTH_TEST_PASSWORD_LOGIN needs AUTH_ENABLED=true')
  if (!settings.email?.includes('@')) throw new Error('AUTH_TEST_PASSWORD_LOGIN needs AUTH_TEST_EMAIL')
  if ((settings.password?.length ?? 0) < 16) throw new Error('AUTH_TEST_PASSWORD must have at least 16 characters')
}
