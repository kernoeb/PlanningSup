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
