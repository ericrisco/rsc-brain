// The one way the server talks to PostgreSQL: parameterised queries ($1, $2…) and transactions.
// A transaction hands its callback a Db bound to one connection; nested tx() calls reuse it.
//
// THE RULE of connections (review of v0.10.0): nothing asks the pool for a second connection while its transaction is
// open. The transaction may hold a lock the others wait for, each with a connection of its own; with the pool empty, it
// waits for one of theirs and they for it, for ever. What has to be written whatever happens to the transaction (a
// refusal, in the audit) goes in `after`. The tests open the pool `strict`, which refuses a second connection.
//
// AND ITS OTHER HALF: whoever is answered `busy` is told that nothing was done, and sends it again. So a change and all
// that its answer needs (what it is now, who to tell) go in one transaction. What can only come later, such as a mail,
// goes in `afterwards`: it cannot turn a saved change into an error.
import { AsyncLocalStorage } from 'node:async_hooks'
import pg from 'pg'
import { AppError, brainNotFound } from '../core/errors.ts'
import { failureFields, type Log, stdoutLog } from '../core/log.ts'

export type Params = readonly unknown[]
export type Row = Record<string, unknown>

export type Db = {
  query<T extends Row = Row>(text: string, params?: Params): Promise<T[]>
  one<T extends Row = Row>(text: string, params?: Params): Promise<T | undefined>
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>
  // Runs `fn` once no transaction is open: now, outside one; inside one, when it has ended — committed or rolled back
  // — and given its connection back. Whoever waits for the transaction waits for it too. If it fails, the others left
  // for after still run, and what the transaction did, or the error it ended with, stands: the failure goes to the log.
  after(fn: (db: Db) => Promise<void>): Promise<void>
}

// `session` hands one connection of its own to `fn`, outside any transaction (its tx() runs on that same
// connection), for work that holds a session-level lock across several transactions. The connection is closed
// afterwards, never given back to the pool, so whatever it held (an advisory lock) ends with it.
export type Pool = Db & { close(): Promise<void>; session<T>(fn: (db: Db) => Promise<T>): Promise<T> }

// What comes after a change that is already saved, or after a refusal. If it fails, that is said in the log and the
// change, or the refusal, stands.
export async function afterwards(fn: () => Promise<unknown>, log: Log = stdoutLog): Promise<void> {
  try {
    await fn()
  } catch (err) {
    log.warn('afterwards_failed', failureFields(err))
  }
}

type Later = (db: Db) => Promise<void>
type Queryable = { query(text: string, params?: unknown[]): Promise<pg.QueryResult> }

function over(q: Queryable, tx: Db['tx'], after: (db: Db, fn: Later) => Promise<void>): Db {
  const db: Db = {
    async query<T extends Row>(text: string, params: Params = []) {
      const res = await q.query(text, [...params])
      return res.rows as T[]
    },
    async one<T extends Row>(text: string, params: Params = []) {
      const res = await q.query(text, [...params])
      return res.rows[0] as T | undefined
    },
    tx,
    after: (fn) => after(db, fn),
  }
  return db
}

// How long a request waits for a free connection. Every one of them is busy only when something is very slow or stuck:
// it is said, instead of leaving everyone waiting.
export const CONNECTION_WAIT_MS = 20_000

// The server could not do it now, and nothing was done: too many at once, or two that waited for each other.
export const busy = (
  cause: unknown,
  message = 'The server is busy with other changes and could not take this one; nothing was done.',
) => {
  const err = new AppError(
    503,
    'busy',
    message,
    'Try again in a few seconds. If it keeps happening, tell an administrator of this installation.',
  )
  err.headers = { 'retry-after': '5' }
  err.cause = cause
  return err
}
// No free connection in time (pg-pool says it only in words), a lock not had in time, two that waited for each other.
const translated = (err: unknown): unknown => {
  const e = err as { code?: string; message?: string; constraint?: string }
  // What it was going to add to a brain (a line of the trail, an entry) waited for that brain to be deleted.
  if (e?.code === '23503' && e.constraint?.endsWith('_brain_id_fkey')) {
    const none = brainNotFound()
    none.cause = err
    return none
  }
  return e?.message === 'timeout exceeded when trying to connect' ||
    e?.code === '55P03' ||
    e?.code === '40P01'
    ? busy(err)
    : err
}

export function openPool(
  url: string,
  o: { max?: number; waitMs?: number; strict?: boolean; log?: Log } = {},
): Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: o.max ?? 10,
    connectionTimeoutMillis: o.waitMs ?? CONNECTION_WAIT_MS,
  })
  // An idle client that errors (server restart) must not crash the process; the next query retries.
  pool.on('error', () => {})
  // Whether this call is inside an open transaction of this pool.
  const inside = new AsyncLocalStorage<{ open: boolean }>()
  const only = () => {
    if (o.strict && inside.getStore()?.open)
      throw new Error(
        'A second connection was asked for inside a transaction (db.ts, the rule of connections).',
      )
  }
  const fail = (err: unknown): never => {
    throw translated(err)
  }
  const connect = async (): Promise<pg.PoolClient> => {
    only()
    return pool.connect().catch(fail)
  }
  const any: Queryable = {
    async query(text, params) {
      only()
      return pool.query(text, params).catch(fail)
    },
  }
  const now = (db: Db, fn: Later) => afterwards(() => fn(db), o.log)
  // One transaction on `client`. What it left for after is given to whoever opened it.
  const txOn = async <T>(client: pg.PoolClient, fn: (db: Db) => Promise<T>, later: Later[]): Promise<T> => {
    const here = { open: true }
    const work = async () => {
      await client.query('BEGIN')
      const inner: Db = over(
        client,
        (f) => f(inner),
        async (_, f) => {
          later.push(f)
        },
      )
      const out = await fn(inner)
      await client.query('COMMIT')
      return out
    }
    try {
      return await (o.strict ? inside.run(here, work) : work())
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw translated(err)
    } finally {
      here.open = false
    }
  }
  const tx = async <T>(fn: (db: Db) => Promise<T>): Promise<T> => {
    const later: Later[] = []
    const client = await connect()
    try {
      return await txOn(client, fn, later).finally(() => client.release())
    } finally {
      for (const f of later) await now(outside, f)
    }
  }
  const outside = over(any, tx, now)
  const session = async <T>(fn: (db: Db) => Promise<T>): Promise<T> => {
    const client = await connect()
    try {
      const own: Db = over(
        client,
        async (f) => {
          const later: Later[] = []
          try {
            return await txOn(client, f, later)
          } finally {
            for (const g of later) await now(own, g)
          }
        },
        now,
      )
      return await fn(own)
    } finally {
      // Closed, not reused: a lock it may still hold goes with it.
      client.release(true)
    }
  }
  return { ...outside, close: () => pool.end(), session }
}
