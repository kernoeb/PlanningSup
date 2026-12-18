import { describe, expect, it } from 'bun:test'

import { createPrefsMetaHooks } from '@api/utils/prefs-meta'

function setup() {
  const merges: Array<{ userId: string, incoming: string }> = []
  const hooks = createPrefsMetaHooks(async (userId, incoming) => {
    merges.push({ userId, incoming })
  })
  const ctx = { context: { session: { user: { id: 'u1' } } } }
  return { hooks, merges, ctx }
}

describe('prefsMeta user update hooks', () => {
  it('merges the stamps only after the row update', async () => {
    const { hooks, merges, ctx } = setup()

    const result = await hooks.before({ theme: 'dark', prefsMeta: '{"theme":5}' }, ctx)
    expect(result).toEqual({ data: { theme: 'dark', prefsMeta: undefined } })
    expect(merges).toEqual([])

    await hooks.after({}, ctx)
    expect(merges).toEqual([{ userId: 'u1', incoming: '{"theme":5}' }])

    await hooks.after({}, ctx)
    expect(merges).toHaveLength(1)
  })

  // When the row update fails, better-auth never calls `after`: no stamp may be written.
  it('writes no stamp when the update does not complete', async () => {
    const { hooks, merges, ctx } = setup()
    await hooks.before({ theme: 'dark', prefsMeta: '{"theme":5}' }, ctx)
    expect(merges).toEqual([])
  })

  it('leaves updates without prefsMeta or without a session alone', async () => {
    const { hooks, merges, ctx } = setup()
    expect(await hooks.before({ image: 'x' }, ctx)).toBeUndefined()
    expect(await hooks.before({ prefsMeta: '{}' }, { context: { session: null } })).toBeUndefined()
    expect(await hooks.before({ prefsMeta: '{}' }, null)).toBeUndefined()
    await hooks.after({}, ctx)
    expect(merges).toEqual([])
  })
})
