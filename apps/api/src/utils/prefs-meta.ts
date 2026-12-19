import type { Database } from '@api/db'
import { user } from '@api/db/schemas/auth'
import { sql } from 'drizzle-orm'

/**
 * Merges preference timestamps into the stored `prefs_meta`, keeping the newest value per key.
 * One UPDATE statement, so concurrent requests cannot overwrite each other's stamps.
 * `incoming` is the JSON string `prefsMetaInput` returns. It is cast through text: Bun SQL
 * would otherwise send a JS string bound to jsonb as a JSON string, not an object.
 */
export async function mergePrefsMeta(db: Database, userId: string, incoming: string) {
  await db.execute(sql`
    update ${user} set prefs_meta = (
      select coalesce(jsonb_object_agg(e.key, e.ts), '{}'::jsonb)::text
      from (
        select entries.key, max((entries.value #>> '{}')::numeric) as ts
        from (
          select stored.key, stored.value
          from jsonb_each(
            case when jsonb_typeof(coalesce(nullif(${user.prefsMeta}, ''), '{}')::jsonb) = 'object'
              then coalesce(nullif(${user.prefsMeta}, ''), '{}')::jsonb
              else '{}'::jsonb
            end
          ) as stored
          union all
          select added.key, added.value from jsonb_each(${incoming}::text::jsonb) as added
        ) as entries
        where jsonb_typeof(entries.value) = 'number'
        group by entries.key
      ) as e
    )
    where ${user.id} = ${userId}
  `)
}

export interface HookContext { context: { session?: { user?: { id?: string } } | null } }

/**
 * better-auth user update hooks for `prefsMeta`. `before` takes it out of the row update,
 * and `after` merges it only once that update has succeeded, so a stamp never gets ahead of its value.
 */
export function createPrefsMetaHooks(merge: (userId: string, incoming: string) => Promise<void>) {
  const pending = new WeakMap<object, { userId: string, incoming: string }>()

  return {
    async before(data: Record<string, unknown>, ctx: HookContext | null): Promise<{ data: Record<string, unknown> } | undefined> {
      const userId = ctx?.context.session?.user?.id
      if (!ctx || !userId || typeof data.prefsMeta !== 'string') return
      pending.set(ctx, { userId, incoming: data.prefsMeta })
      // better-auth spreads this over the original data, so the key must be set, not omitted.
      return { data: { ...data, prefsMeta: undefined } }
    },
    async after(_user: unknown, ctx: HookContext | null) {
      const job = ctx ? pending.get(ctx) : undefined
      if (!ctx || !job) return
      pending.delete(ctx)
      await merge(job.userId, job.incoming)
    },
  }
}
