import { describe, expect, it, jest, mock } from 'bun:test'
import { ref } from 'vue'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('useUserPrefsSync', () => {
  // Trace found by TLA-ts: the leading push lands after the trailing one and leaves a stale value.
  it('applies pushes for one key in the order they were made', async () => {
    const store = new Map<string, string>()
    ;(globalThis as any).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
      },
    }
    ;(globalThis as any).__APP_CONFIG__ = { authEnabled: true }

    try {
      let serverTheme = 'light'
      let requests = 0
      const sessionRef = ref<any>({
        isPending: false,
        data: { user: { id: 'u1', additionalFields: { theme: 'light' } }, session: {} },
        error: null,
      })

      mock.module('@libs/auth', () => ({
        authClient: {
          useSession: () => sessionRef,
          // The first request is slow, so it would commit last if both ran at once.
          updateUser: (payload: any) => new Promise((resolve) => {
            const delay = requests++ === 0 ? 40 : 0
            setTimeout(() => {
              serverTheme = payload.theme
              resolve({ ok: true })
            }, delay)
          }),
        },
      }))

      const { useUserPrefsSync } = await import(`@web/composables/useUserPrefsSync?test=pushOrder-${Date.now()}`)
      const { syncPref } = useUserPrefsSync()

      const theme = ref('light')
      syncPref('theme', theme, { debounce: 10 })
      await wait(0)

      theme.value = 'dark' // leading push
      await wait(0)
      theme.value = 'light' // trailing push, after the debounce
      await wait(100)

      expect(theme.value).toBe('light')
      expect(serverTheme).toBe('light')
    } finally {
      delete (globalThis as any).window
      delete (globalThis as any).__APP_CONFIG__
      mock.restore()
    }
  })

  it('drops a queued push when another user signs in before it runs', async () => {
    const store = new Map<string, string>()
    ;(globalThis as any).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
      },
    }
    ;(globalThis as any).__APP_CONFIG__ = { authEnabled: true }

    try {
      const sent: Array<{ user: string, theme: unknown }> = []
      const sessionRef = ref<any>({
        isPending: false,
        data: { user: { id: 'a', additionalFields: { theme: 'light' } }, session: {} },
        error: null,
      })

      mock.module('@libs/auth', () => ({
        authClient: {
          useSession: () => sessionRef,
          updateUser: (payload: any) => new Promise((resolve) => {
            sent.push({ user: sessionRef.value.data.user.id, theme: payload.theme })
            setTimeout(() => resolve({ ok: true }), 40)
          }),
        },
      }))

      const { useUserPrefsSync } = await import(`@web/composables/useUserPrefsSync?test=userSwitch-${Date.now()}`)
      const { syncPref } = useUserPrefsSync()

      const theme = ref('light')
      syncPref('theme', theme, { debounce: 10 })
      await wait(0)

      theme.value = 'dark' // leading push for user a, in flight for 40 ms
      await wait(0)
      theme.value = 'light' // trailing push queues behind it
      await wait(20)

      // User b signs in with a newer theme, which the client adopts.
      sessionRef.value = {
        isPending: false,
        data: {
          user: { id: 'b', additionalFields: { theme: 'blue', prefsMeta: JSON.stringify({ theme: Date.now() + 60_000 }) } },
          session: {},
        },
        error: null,
      }
      await wait(100)

      expect(theme.value).toBe('blue')
      expect(sent).toEqual([{ user: 'a', theme: 'dark' }])
    } finally {
      delete (globalThis as any).window
      delete (globalThis as any).__APP_CONFIG__
      mock.restore()
    }
  })

  it('sends a queued push after 15 s when the previous request hangs', async () => {
    const store = new Map<string, string>()
    ;(globalThis as any).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
      },
    }
    ;(globalThis as any).__APP_CONFIG__ = { authEnabled: true }
    jest.useFakeTimers()
    const flush = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve()
    }

    try {
      const sent: unknown[] = []
      const sessionRef = ref<any>({
        isPending: false,
        data: { user: { id: 'u1', additionalFields: { theme: 'light' } }, session: {} },
        error: null,
      })

      mock.module('@libs/auth', () => ({
        authClient: {
          useSession: () => sessionRef,
          updateUser: (payload: any) => {
            sent.push(payload.theme)
            return new Promise(() => {}) // never settles
          },
        },
      }))

      const { useUserPrefsSync } = await import(`@web/composables/useUserPrefsSync?test=hungPush-${Date.now()}`)
      const { syncPref } = useUserPrefsSync()

      const theme = ref('light')
      syncPref('theme', theme, { debounce: 10 })
      await flush()

      theme.value = 'dark' // leading push hangs
      await flush()
      theme.value = 'light'
      await flush()
      jest.advanceTimersByTime(10) // trailing push queues behind the hung one
      await flush()
      expect(sent).toEqual(['dark'])

      jest.advanceTimersByTime(15_000)
      await flush()
      expect(sent).toEqual(['dark', 'light'])
    } finally {
      jest.useRealTimers()
      delete (globalThis as any).window
      delete (globalThis as any).__APP_CONFIG__
      mock.restore()
    }
  })
})
