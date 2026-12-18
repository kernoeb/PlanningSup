import { describe, expect, it } from 'bun:test'

import { createPerKeySemaphore } from '@api/jobs/utils/per-key-semaphore'

describe('per-key semaphore', () => {
  it('limits concurrency per key', async () => {
    const sem = createPerKeySemaphore<string>(2)

    let active = 0
    let maxActive = 0

    const run = async () => {
      await sem.acquire('a')
      try {
        active++
        maxActive = Math.max(maxActive, active)
        // Yield to let other tasks attempt to enter.
        await new Promise(resolve => setTimeout(resolve, 10))
      } finally {
        active--
        sem.release('a')
      }
    }

    await Promise.all([run(), run(), run(), run(), run()])

    expect(maxActive).toBe(2)
  })

  // Trace found by TLA-ts: a caller arriving between release() and the woken waiter's resume.
  it('does not let a new caller take the slot handed to a waiter', async () => {
    const sem = createPerKeySemaphore<string>(1)
    const entered: string[] = []
    let active = 0
    let maxActive = 0

    const enter = (name: string) => sem.acquire('host').then(() => {
      entered.push(name)
      active++
      maxActive = Math.max(maxActive, active)
    })
    const leave = () => {
      active--
      sem.release('host')
    }

    await enter('c')
    const a = enter('a') // waits: the slot is taken
    leave() // c releases and wakes a
    const b = enter('b') // arrives before a resumes
    await a
    await Promise.resolve()
    expect(entered).toEqual(['c', 'a'])
    expect(maxActive).toBe(1)

    leave() // a releases, b gets the slot
    await b
    expect(entered).toEqual(['c', 'a', 'b'])
    expect(maxActive).toBe(1)

    leave()
    await enter('d') // the key was cleaned up and works again
    expect(maxActive).toBe(1)
  })
})
