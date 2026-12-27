// The columns of any table where a word is, any case: what a purge, or a deletion, must leave empty.
import type { Db } from '../../src/db/db.ts'

export async function anywhere(db: Db, word: string): Promise<string[]> {
  const tables = await db.query<{ t: string }>(
    `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
  )
  const out: string[] = []
  for (const { t } of tables)
    for (const r of await db.query<{ c: string }>(
      `SELECT DISTINCT c.key AS c FROM "${t}" x CROSS JOIN LATERAL jsonb_each_text(to_jsonb(x)) c
        WHERE position(lower($1) IN lower(c.value)) > 0 ORDER BY 1`,
      [word],
    ))
      out.push(`${t}.${r.c}`)
  return out
}
