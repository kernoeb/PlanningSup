function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

export function createPerKeySemaphore<TKey extends string>(maxConcurrent: number) {
  const max = Math.max(1, maxConcurrent)
  const state = new Map<TKey, { active: number, waiters: Array<ReturnType<typeof deferred<void>>> }>()

  async function acquire(key: TKey) {
    const entry = state.get(key) ?? { active: 0, waiters: [] }
    state.set(key, entry)

    if (entry.active < max) {
      entry.active++
      return
    }

    const d = deferred<void>()
    entry.waiters.push(d)
    // release() hands its slot over, so `active` already counts this caller.
    await d.promise
  }

  function release(key: TKey) {
    const entry = state.get(key)
    if (!entry) return

    const next = entry.waiters.shift()
    if (next) {
      // Keep the slot taken until the waiter resumes, so no other caller can slip in.
      next.resolve()
      return
    }

    entry.active = Math.max(0, entry.active - 1)
    if (entry.active === 0) {
      state.delete(key)
    }
  }

  return { acquire, release }
}
