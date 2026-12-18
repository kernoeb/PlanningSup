import { describe, expect, it, mock } from 'bun:test'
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
})
