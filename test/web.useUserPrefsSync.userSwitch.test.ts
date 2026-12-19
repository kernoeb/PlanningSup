import { describe, expect, it, mock } from 'bun:test'
import { ref } from 'vue'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('useUserPrefsSync', () => {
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

      const { useUserPrefsSync } = await import('@web/composables/useUserPrefsSync')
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
})
