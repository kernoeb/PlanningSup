// Boots the compiled API (apps/api/server) on a throwaway Postgres, checks its routes and a real backup.
// Usage: bun .claude/skills/update-deps/scripts/smoke-server.ts   (after `NODE_ENV=production bun run build`)
// Also prints the plannings with the most courses, to use in the browser QA.
import { $, sleep } from 'bun'

const root = (await $`git rev-parse --show-toplevel`.text()).trim()
const container = `planningsup-smoke-${process.pid}`
const port = 20077
const base = `http://localhost:${port}`
const failures: string[] = []

function check(ok: boolean, label: string) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (!ok) failures.push(label)
}

async function retry(label: string, fn: () => Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    if (await fn().catch(() => false)) return
    await sleep(500)
  }
  throw new Error(`${label} not ready after 30 s`)
}

const psql = async (sql: string) => (await $`docker exec ${container} psql -h 127.0.0.1 -U postgres -Atc ${sql}`.quiet().text()).trim()

let server: Bun.Subprocess | undefined
try {
  await $`docker run -d --rm --name ${container} -e POSTGRES_PASSWORD=smoke -p 127.0.0.1::5432 postgres:18`.quiet()
  await retry('Postgres', async () => await psql('select 1') === '1')
  const pgPort = (await $`docker port ${container} 5432/tcp`.text()).trim().split(':').pop()

  // A server left over on this port would answer in place of the new one.
  if (await fetch(`${base}/api/ping`).then(() => true, () => false)) throw new Error(`port ${port} is already in use`)

  server = Bun.spawn(['./server'], {
    // Migrations are found relative to this folder.
    cwd: `${root}/apps/api`,
    env: {
      PATH: process.env.PATH!,
      // The app shell is only served in production.
      NODE_ENV: 'production',
      DATABASE_URL: `postgres://postgres:smoke@127.0.0.1:${pgPort}/postgres`,
      PLANNINGS_LOCATION: `${root}/resources/plannings`,
      WEB_DIST_LOCATION: `${root}/apps/web/dist`,
      PORT: String(port),
      PUBLIC_ORIGIN: base,
      RUN_JOBS: 'false',
      AUTH_ENABLED: 'true',
      BETTER_AUTH_SECRET: 'local-smoke-secret-0123456789abcdef',
      DISCORD_CLIENT_ID: 'x',
      DISCORD_CLIENT_SECRET: 'x',
      GITHUB_CLIENT_ID: 'x',
      GITHUB_CLIENT_SECRET: 'x',
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await retry('API', async () => {
    if (server!.exitCode !== null) throw new Error('server exited')
    return (await fetch(`${base}/api/ping`)).ok
  })

  for (const [route, status] of [['/', 200], ['/?error=x', 200], ['/api/auth/ok', 200], ['/api/plannings', 200], ['/api/nope', 404]] as const) {
    const got = (await fetch(base + route)).status
    check(got === status, `${route} ${got}`)
  }

  const ids: string[] = []
  const walk = (node: any) => node.children ? node.children.forEach(walk) : ids.push(node.fullId)
  ;(await (await fetch(`${base}/api/plannings`)).json() as any[]).forEach(walk)

  // 6 at a time, to stay polite with the university servers.
  const queue = ids.toSorted(() => Math.random() - 0.5).slice(0, 60)
  const found: { id: string, nbEvents: number }[] = []
  const from = new Date().toISOString().slice(0, 10)
  const to = new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10)
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let id = queue.pop(); id; id = queue.pop()) {
      const res = await fetch(`${base}/api/plannings/${id}?events=true&from=${from}&to=${to}`, { signal: AbortSignal.timeout(12_000) })
        .then(r => r.json() as any, () => null)
      if (res?.source === 'network' && res.nbEvents > 0) found.push({ id, nbEvents: res.nbEvents })
    }
  }))
  found.sort((a, b) => b.nbEvents - a.nbEvents)
  console.log('most courses in the next 4 weeks:', found.slice(0, 4))

  if (found[0]) {
    await fetch(`${base}/api/plannings/${found[0].id}?events=true`)
    await sleep(2000)
    const saved = await psql(`select jsonb_typeof(events) || ' ' || (fetched_at is not null) from plannings_backup where planning_full_id = '${found[0].id}'`)
    check(saved === 'array true', `backup saved as "${saved}"`)
  } else {
    check(false, 'no planning with courses in the sample (normal in summer): backup not checked')
  }
} catch (error) {
  check(false, String(error))
} finally {
  server?.kill()
  await $`docker stop ${container}`.quiet().nothrow()
}
process.exit(failures.length ? 1 : 0)
