import { afterEach, describe, expect, it } from 'bun:test'

import { installApiDbMock } from './helpers/api-db-mock'

// The signal lives as long as the server, so a listener left on each poll leaks memory.
describe('Refresh worker polling', () => {
  const previous = Bun.env.PLANNINGS_REFRESH_WORKER_MIN_POLL_MS
  const previousMax = Bun.env.PLANNINGS_REFRESH_WORKER_MAX_POLL_MS

  afterEach(() => {
    if (previous == null) delete Bun.env.PLANNINGS_REFRESH_WORKER_MIN_POLL_MS
    else Bun.env.PLANNINGS_REFRESH_WORKER_MIN_POLL_MS = previous
    if (previousMax == null) delete Bun.env.PLANNINGS_REFRESH_WORKER_MAX_POLL_MS
    else Bun.env.PLANNINGS_REFRESH_WORKER_MAX_POLL_MS = previousMax
  })

  it('leaves no abort listener behind, and stops on abort', async () => {
    Bun.env.PLANNINGS_REFRESH_WORKER_MIN_POLL_MS = '1'
    Bun.env.PLANNINGS_REFRESH_WORKER_MAX_POLL_MS = '1'

    installApiDbMock()
    const { start } = await import('@api/jobs/plannings-refresh-worker')
    const controller = new AbortController()
    const { signal } = controller
    let listeners = 0
    let peak = 0
    const add = signal.addEventListener.bind(signal)
    const remove = signal.removeEventListener.bind(signal)
    signal.addEventListener = (...args: Parameters<typeof add>) => {
      peak = Math.max(peak, ++listeners)
      add(...args)
    }
    signal.removeEventListener = (...args: Parameters<typeof remove>) => {
      listeners--
      remove(...args)
    }

    let polls = 0
    const reachedPolls = Promise.withResolvers<void>()
    const db = {
      execute: async () => {
        if (++polls === 20) reachedPolls.resolve()
        return []
      },
    }
    const ctx = { isPaused: () => false, quietHours: null, timezone: 'Europe/Paris', waitForResumeOrStop: async () => {} }

    const worker = start(db as any, signal, ctx)
    await reachedPolls.promise
    controller.abort()
    await worker

    expect(peak).toBe(1)
    expect(listeners).toBe(0)
  })
})
