// The rows the database goes through for some work, counted and not timed: what it takes from tables and from indexes,
// kept or refused, by every statement sent through `db`, its transactions too. A busy machine changes nothing.
import type { Db } from '../../src/db/db.ts'

export type Work = { sql: string; rows: number }

// `each`: what every statement took, in the order they were sent.
export function measured(db: Db, each: Work[] = [], inTx = false): Db & { each: Work[] } {
  const taken = async () =>
    Number(
      (
        await db.one(
          `SELECT sum(pg_stat_get_xact_tuples_returned(oid)
                      + CASE relkind WHEN 'r' THEN pg_stat_get_xact_tuples_fetched(oid) ELSE 0 END) AS n
             FROM pg_class WHERE relkind IN ('r', 'i') AND relnamespace = 'public'::regnamespace`,
        )
      )?.n,
    )
  // Outside a transaction there is nothing to count: what is sent holds nothing of anybody.
  const send = async <T>(sql: string, run: () => Promise<T>): Promise<T> => {
    if (!inTx) return run()
    const was = await taken()
    const out = await run()
    each.push({ sql: sql.replace(/\s+/g, ' ').trim(), rows: (await taken()) - was })
    return out
  }
  return {
    each,
    query: (sql, params) => send(sql, () => db.query(sql, params)),
    one: (sql, params) => send(sql, () => db.one(sql, params)),
    tx: (fn) => db.tx((t) => fn(measured(t, each, true))),
    after: (fn) => db.after(fn),
  }
}
