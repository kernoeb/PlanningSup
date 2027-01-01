import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { SQL } from 'bun'

/**
 * Runs the database code against a real Postgres, in databases of its own.
 * Needs TEST_DATABASE_URL: a server where the user can create databases.
 */
const adminUrl = process.env.TEST_DATABASE_URL
if (!adminUrl) throw new Error('TEST_DATABASE_URL is not set')

const API_DIR = path.resolve(import.meta.dir, '../../apps/api')
const admin = new SQL(adminUrl, { max: 1 })
const databases: string[] = []
const originalCwd = process.cwd()
const originalFetch = globalThis.fetch

async function createDatabase() {
  const name = `planningsup_it_${crypto.randomUUID().replaceAll('-', '')}`
  await admin.unsafe(`create database ${name}`)
  databases.push(name)
  const url = new URL(adminUrl!)
  url.pathname = `/${name}`
  return url.toString()
}

/** Boots the database layer in its own process, like a container start. */
async function boot(databaseUrl: string, env: Record<string, string> = {}) {
  const script = `
    const { db } = await import('@api/db')
    const { init } = await import('@api/db/init')
    await init(db)
    process.exit(0)
  `
  const proc = Bun.spawn(['bun', '-e', script], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl, AUTH_ENABLED: 'false', ...env },
    stdout: 'ignore',
    stderr: 'pipe',
  })
  const stderr = await new Response(proc.stderr).text()
  return { exitCode: await proc.exited, stderr }
}

const event = (uid: string) => ({
  uid,
  summary: uid,
  startDate: new Date('2026-09-01T08:00:00Z'),
  endDate: new Date('2026-09-01T10:00:00Z'),
  location: '',
  description: '',
})

let databaseUrl: string
let client: typeof import('@api/db')['client']
let db: typeof import('@api/db')['db']
let backup: typeof import('@api/utils/plannings-backup')
let events: typeof import('@api/utils/events')
let queue: typeof import('@api/jobs/plannings-refresh-queue')
let backfill: typeof import('@api/jobs/plannings-backfill')
let ids: string[]
let urlById: Map<string, string>

beforeAll(async () => {
  databaseUrl = await createDatabase()
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    AUTH_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'integration-test-secret-0123456789abcdef',
    DISCORD_CLIENT_ID: 'x',
    DISCORD_CLIENT_SECRET: 'x',
    GITHUB_CLIENT_ID: 'x',
    GITHUB_CLIENT_SECRET: 'x',
  })
  process.chdir(API_DIR) // migrate() reads ./drizzle

  ;({ client, db } = await import('@api/db'))
  await (await import('@api/db/init')).init(db)
  backup = await import('@api/utils/plannings-backup')
  events = await import('@api/utils/events')
  queue = await import('@api/jobs/plannings-refresh-queue')
  backfill = await import('@api/jobs/plannings-backfill')
  const { flattenedPlannings } = await import('@api/plannings')
  urlById = new Map(flattenedPlannings.map(p => [p.fullId, p.url]))
  ids = [...urlById.keys()]
}, 60_000)

afterAll(async () => {
  process.chdir(originalCwd)
  await client?.end()
  for (const name of databases) await admin.unsafe(`drop database if exists ${name} with (force)`)
  await admin.end()
}, 60_000)

beforeEach(async () => {
  await client`delete from plannings_backup`
  await client`delete from plannings_refresh_queue`
  await client`delete from plannings_refresh_state`
  backup.__test.reset()
})

const queuedIds = async () => (await client`select planning_full_id as id from plannings_refresh_queue`).map((r: { id: string }) => r.id)
const storedUid = async (id: string) => (await events.getBackupEvents(id))?.events[0]?.uid

describe('backfill', () => {
  it('leaves alone plannings refreshed recently, even when their content is old', async () => {
    await client`insert into plannings_backup (planning_full_id, events, signature, updated_at)
      select full_id, '[]', 'x', now() - interval '30 days' from plannings`
    await client`insert into plannings_refresh_state (planning_full_id, last_attempt_at, last_success_at)
      select full_id, now() - interval '1 hour', now() - interval '1 hour' from plannings`
    await client`update plannings_refresh_state set last_success_at = now() - interval '7 hours', last_attempt_at = now() - interval '7 hours'
      where planning_full_id = ${ids[42]!}`

    await backfill.runOnce(db)
    expect(await queuedIds()).toEqual([ids[42]!])
  })

  it('retries a planning whose refresh succeeded but whose backup was not saved', async () => {
    await client`insert into plannings_backup (planning_full_id, events, signature, updated_at, fetched_at)
      select full_id, '[]', 'x', now() - interval '30 days', now() - interval '1 hour' from plannings`
    await client`insert into plannings_refresh_state (planning_full_id, last_attempt_at, last_success_at)
      select full_id, now() - interval '1 hour', now() - interval '1 hour' from plannings`
    await client`update plannings_backup set fetched_at = now() - interval '7 hours' where planning_full_id = ${ids[42]!}`

    await backfill.runOnce(db)
    expect(await queuedIds()).toEqual([ids[42]!])
  })

  it('reaches every planning, even when many keep failing', async () => {
    await client`insert into plannings_backup (planning_full_id, events, signature, updated_at)
      select full_id, '[]', 'x', now() - interval '30 days' from plannings`

    const seen = new Set<string>()
    const runs = Math.ceil(ids.length / 500)
    for (let i = 0; i < runs; i++) {
      await backfill.runOnce(db)
      const batch = await queuedIds()
      batch.forEach(id => seen.add(id))
      // Every refresh fails, and its row leaves the queue.
      await client`insert into plannings_refresh_state (planning_full_id, last_attempt_at)
        select planning_full_id, now() from plannings_refresh_queue
        on conflict (planning_full_id) do update set last_attempt_at = excluded.last_attempt_at`
      await client`delete from plannings_refresh_queue`
    }
    expect(seen.size).toBe(ids.length)
  }, 60_000)
})

describe('planning backup', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 8, 1, 8, 0, seconds))

  it('keeps the newest fetch, whatever the write order', async () => {
    const id = ids[0]!
    expect((await backup.upsertPlanningBackup(db, id, [event('first')], at(0))).changed).toBe(true)
    expect((await backup.upsertPlanningBackup(db, id, [event('newer')], at(20))).changed).toBe(true)
    expect((await backup.upsertPlanningBackup(db, id, [event('older')], at(10))).changed).toBe(false)
    expect(await storedUid(id)).toBe('newer')
  })

  it('remembers the fetch time when the content is unchanged', async () => {
    const id = ids[0]!
    await backup.upsertPlanningBackup(db, id, [event('same')], at(0))
    const before = await events.getBackupEvents(id)
    expect((await backup.upsertPlanningBackup(db, id, [event('same')], at(20))).changed).toBe(false)
    await backup.upsertPlanningBackup(db, id, [event('older')], at(10))
    expect(await events.getBackupEvents(id)).toEqual(before)
  })

  it('stores events as a jsonb array, without characters jsonb rejects', async () => {
    await backup.upsertPlanningBackup(db, ids[0]!, [event('a\0b\uD800')], at(0))
    const [row] = await client`select jsonb_typeof(events) as type, events->0->>'uid' as uid, signature = md5(events::text) as signed from plannings_backup`
    expect(row).toEqual({ type: 'array', uid: 'ab\uFFFD', signed: true })
  })

  it('migrates events stored as a JSON string', async () => {
    const [valid, rejected] = [ids[0]!, ids[1]!]
    const legacy = JSON.stringify([event('legacy')])
    const unreadable = JSON.stringify([event('a\0b')])
    await client`alter table plannings_backup drop column fetched_at`
    for (const [id, text] of [[valid, legacy], [rejected, unreadable]]) {
      await client`insert into plannings_backup (planning_full_id, events, signature, updated_at)
        values (${id}, to_jsonb(${text}::text), 'old', '2026-01-01')`
    }

    const file = await Bun.file(path.join(API_DIR, 'drizzle/0011_noisy_pyro.sql')).text()
    for (const statement of file.split('--> statement-breakpoint')) await client.unsafe(statement)

    const types = await client`select planning_full_id as id, jsonb_typeof(events) as type from plannings_backup`
    expect(Object.fromEntries(types.map((r: { id: string, type: string }) => [r.id, r.type]))).toEqual({ [valid]: 'array', [rejected]: 'string' })
    expect(await storedUid(valid)).toBe('legacy')
    expect(await storedUid(rejected)).toBe('a\0b')
    // The new signature matches, so the next refresh is not seen as a change.
    expect((await backup.upsertPlanningBackup(db, valid, [event('legacy')], at(0))).changed).toBe(false)
  })
})

describe('refresh queue', () => {
  const http404 = { kind: 'http_4xx', status: 404, code: null, retryAfterMs: null, message: null } as const
  const timeout = { kind: 'timeout', status: null, code: null, retryAfterMs: null, message: null } as const

  async function drainOnce(id: string, maxAttempts: number, duringFetch: () => Promise<never | { events: null, failure: typeof http404 | typeof timeout }>) {
    await backup.enqueuePlanningRefreshBatch([id], 1)
    const stop = new AbortController()
    await queue.drainRefreshQueue(db, {
      async fetchEvents() {
        stop.abort() // one fetch only
        return duringFetch()
      },
      upsertPlanningBackup: backup.upsertPlanningBackup,
      planningUrlById: urlById,
    }, stop.signal, { maxAttempts, pauseMs: 0 })
    const [state] = await client`select disabled_until > now() as disabled from plannings_refresh_state`
    const rows = await client`select attempts, locked_at from plannings_refresh_queue`
    return { disabled: state?.disabled ?? null, rows: [...rows] }
  }

  const cases = [
    ['a permanent HTTP error', 10, async () => ({ events: null, failure: http404 })],
    ['the last attempt', 1, async () => ({ events: null, failure: timeout })],
    ['an exception on the last attempt', 1, async () => { throw new Error('boom') }],
  ] as const

  for (const [name, maxAttempts, fail] of cases) {
    it(`gives up after ${name}`, async () => {
      expect(await drainOnce(ids[0]!, maxAttempts, fail)).toEqual({ disabled: true, rows: [] })
    })

    it(`keeps a refresh requested during ${name}`, async () => {
      const result = await drainOnce(ids[0]!, maxAttempts, async () => {
        await backup.requestPlanningRefresh(ids[0]!, 10)
        return fail()
      })
      expect(result).toEqual({ disabled: null, rows: [{ attempts: 0, locked_at: null }] })
    })

    it(`gives up after ${name}, even when the backfill runs during the fetch`, async () => {
      const result = await drainOnce(ids[0]!, maxAttempts, async () => {
        await backup.enqueuePlanningRefreshBatch([ids[0]!], 1)
        return fail()
      })
      expect(result).toEqual({ disabled: true, rows: [] })
    })
  }
})

describe('Discord sign-in', () => {
  it('does not touch a user matched only by an unverified email', async () => {
    await client`insert into "user" (id, name, email, email_verified, image, created_at, updated_at)
      values ('victim', 'Victim', 'victim@example.test', true, 'original.png', now(), now())`
    await import(Bun.resolveSync('reflect-metadata', API_DIR)) // a dependency of the API only
    const { auth } = await import('@api/utils/auth')
    const discord = (await auth!.$context).socialProviders.find(p => p.id === 'discord')!

    const profile = { id: '1', username: 'other', discriminator: '0', avatar: 'abc', email: 'victim@example.test', verified: false }
    globalThis.fetch = (async () => Response.json(profile)) as unknown as typeof fetch
    try {
      const info = await discord.getUserInfo({ accessToken: 'x' })
      // better-auth still gets the image, and applies it once the account is checked.
      expect(info?.user.image).toContain('/avatars/1/abc')
    } finally {
      globalThis.fetch = originalFetch
    }
    const [user] = await client`select image from "user" where id = 'victim'`
    expect(user.image).toBe('original.png')
  })
})

describe('boot', () => {
  it('lets several instances start together on an empty database', async () => {
    const url = await createDatabase()
    const results = await Promise.all([boot(url), boot(url), boot(url)])
    expect(results.map(r => r.exitCode)).toEqual([0, 0, 0])
  }, 60_000)

  it('refuses to start without plannings, and keeps the backups', async () => {
    await backup.upsertPlanningBackup(db, ids[0]!, [event('kept')], new Date())
    const empty = mkdtempSync(path.join(tmpdir(), 'plannings-'))
    try {
      const { exitCode, stderr } = await boot(databaseUrl, { PLANNINGS_LOCATION: empty })
      expect(exitCode).not.toBe(0)
      expect(stderr).toContain('No plannings found')
    } finally {
      rmSync(empty, { recursive: true })
    }
    expect(await storedUid(ids[0]!)).toBe('kept')
  }, 60_000)
})
