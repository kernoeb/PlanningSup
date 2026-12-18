import { describe, expect, it } from 'bun:test'

import { checkTestPasswordLogin } from '@api/config/test-login'

const ok = {
  enabled: true,
  authEnabled: true,
  publicOrigin: 'https://dev.planningsup.app',
  email: 'test@example.test',
  password: 'a-long-test-password',
}

describe('checkTestPasswordLogin', () => {
  it('accepts a complete setup outside production', () => {
    expect(() => checkTestPasswordLogin(ok)).not.toThrow()
    expect(() => checkTestPasswordLogin({ ...ok, publicOrigin: 'http://localhost:20001' })).not.toThrow()
  })

  it('does nothing when the mode is off', () => {
    expect(() => checkTestPasswordLogin({ enabled: false, authEnabled: false, publicOrigin: 'https://planningsup.app' })).not.toThrow()
  })

  it('refuses to start on the production origin', () => {
    expect(() => checkTestPasswordLogin({ ...ok, publicOrigin: 'https://planningsup.app' })).toThrow('production')
    expect(() => checkTestPasswordLogin({ ...ok, publicOrigin: 'https://www.planningsup.app' })).toThrow('production')
  })

  it('refuses an incomplete setup', () => {
    expect(() => checkTestPasswordLogin({ ...ok, authEnabled: false })).toThrow('AUTH_ENABLED')
    expect(() => checkTestPasswordLogin({ ...ok, email: undefined })).toThrow('AUTH_TEST_EMAIL')
    expect(() => checkTestPasswordLogin({ ...ok, password: 'short' })).toThrow('16')
  })
})
