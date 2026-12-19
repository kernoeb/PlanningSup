import { describe, expect, it, jest, mock } from 'bun:test'
import { ref } from 'vue'

describe('useUserPrefsSync', () => {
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

      const { useUserPrefsSync } = await import('@web/composables/useUserPrefsSync')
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
