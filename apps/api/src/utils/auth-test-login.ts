import config from '@api/config'
import { defaultLogger as logger } from '@api/utils/logger'

import { auth } from './auth'

/**
 * Creates the test account from AUTH_TEST_EMAIL and AUTH_TEST_PASSWORD, or resets its password.
 * Runs at startup only when AUTH_TEST_PASSWORD_LOGIN is set (never in production, see config/test-login.ts).
 */
export async function ensureTestPasswordAccount() {
  const { enabled, email, password } = config.auth.testPasswordLogin
  if (!enabled || !auth || !email || !password) return

  const ctx = await auth.$context
  const normalizedEmail = email.toLowerCase()
  const hash = await ctx.password.hash(password)
  const found = await ctx.internalAdapter.findUserByEmail(normalizedEmail, { includeAccounts: true })

  // Never add a password to a real user who signs in with Discord, GitHub or a passkey.
  if (found?.accounts.some(a => a.providerId !== 'credential')) {
    throw new Error('AUTH_TEST_EMAIL belongs to an account that signs in another way')
  }

  const user = found?.user ?? await ctx.internalAdapter.createUser({ email: normalizedEmail, name: 'Test account', emailVerified: true }, { method: 'email-password' })
  if (found?.accounts.some(a => a.providerId === 'credential')) {
    await ctx.internalAdapter.updatePassword(user.id, hash)
  } else {
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash })
  }
  logger.warn('Test password login is on for {email}', { email: normalizedEmail })
}
