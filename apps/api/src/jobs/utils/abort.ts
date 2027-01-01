/**
 * Resolves when `start` calls `done`, or when the signal aborts.
 * Job signals live as long as the server: a listener left behind on each wait is a memory leak.
 */
export function untilAbort(signal: AbortSignal, start: (done: () => void) => (() => void) | void) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()

    let cleanup: (() => void) | void
    const done = () => {
      signal.removeEventListener('abort', done)
      cleanup?.()
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
    cleanup = start(done)
  })
}

export function sleepOrAbort(ms: number, signal: AbortSignal) {
  return untilAbort(signal, (done) => {
    const timer = setTimeout(done, ms)
    return () => clearTimeout(timer)
  })
}
