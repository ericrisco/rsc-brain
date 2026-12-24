// Real-PostgreSQL tests: each caller gets its own fresh database on the server in RSC_BRAIN_PG_URL,
// dropped when it is done. Without that variable the PostgreSQL tests are skipped (as in CI).
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { type Db, openPool, type Pool } from '../../src/db/db.ts'
import { limitSearchFeatures } from '../../src/db/extensions.ts'

export const PG_URL = process.env.RSC_BRAIN_PG_URL
export const skipPg = !PG_URL

// Runs `fn` as if from outside any transaction: what a test sends to the server, or asks with another connection, while
// it holds a lock itself (the pool of the tests refuses a second connection inside a transaction: src/db/db.ts).
export const outside: <T>(fn: () => T) => T = AsyncLocalStorage.snapshot()

// Runs `fn` while the line of the audit about `action` cannot be written: what a full or broken database does to whatever
// comes after something already done.
export async function withoutAudit<T>(db: Pool, action: string, fn: () => Promise<T>): Promise<T> {
  await db.query(`
    CREATE FUNCTION test_no_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'no room for this line of the audit';
    END $$;
    CREATE TRIGGER test_no_audit BEFORE INSERT ON audit FOR EACH ROW WHEN (NEW.action = '${action}')
      EXECUTE FUNCTION test_no_audit();`)
  try {
    return await fn()
  } finally {
    await db.query('DROP TRIGGER test_no_audit ON audit; DROP FUNCTION test_no_audit();')
  }
}

// Spec v0.6: the same tests run on three databases. RSC_BRAIN_PG_EXTENSIONS lists the optional extensions each
// fresh database gets ("none", "pg_search", "pg_search,vector"), created as the superuser of the tests the way an
// administrator would; unset, a database is whatever the server's template gives. RSC_BRAIN_TEST_SEARCH=bm25
// tells the app not to use pgvector even when it is there (pg_search 0.26 cannot be installed without it).
export const PG_EXTENSIONS = process.env.RSC_BRAIN_PG_EXTENSIONS
export const TEST_SEARCH = process.env.RSC_BRAIN_TEST_SEARCH

export type TestDb = { url: string; db: Pool; drop(): Promise<void> }

function withDatabase(url: string, name: string): string {
  const u = new URL(url)
  u.pathname = `/${name}`
  return u.toString()
}

// `max`: the connections of the pool, when a test is about running out of them (the server has 10).
export async function freshDatabase(o: { max?: number } = {}): Promise<TestDb> {
  if (!PG_URL) throw new Error('RSC_BRAIN_PG_URL is not set')
  const name = `brain_t_${randomBytes(6).toString('hex')}`
  const admin = new pg.Client({ connectionString: PG_URL })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE ${name}${PG_EXTENSIONS ? ' TEMPLATE template0' : ''}`)
  } finally {
    await admin.end()
  }
  const url = withDatabase(PG_URL, name)
  const wanted = (PG_EXTENSIONS ?? '').split(',').filter((x) => x && x !== 'none')
  if (wanted.length) {
    const c = new pg.Client({ connectionString: url })
    await c.connect()
    try {
      for (const x of wanted) await c.query(`CREATE EXTENSION IF NOT EXISTS ${x} CASCADE`)
    } finally {
      await c.end()
    }
  }
  // Small: the test files run side by side (one per processor), each with its own pool, and together they
  // must stay well under PostgreSQL's max_connections (100 by default), with room for anything else.
  const db = openPool(url, { max: o.max ?? 4, strict: true })
  if (TEST_SEARCH === 'bm25') limitSearchFeatures(db, { vector: false })
  return {
    url,
    db,
    async drop() {
      await db.close()
      const a = new pg.Client({ connectionString: PG_URL })
      await a.connect()
      try {
        await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      } finally {
        await a.end()
      }
    },
  }
}

// Inside a transaction: whether someone comes to wait for what it holds (true, as soon as they do) before `coming` is over
// (false). `many`: how many wait, when others do already. The locks are read as they are; pg_stat_activity would be as it was when this transaction first looked.
export async function waitsFor(db: Db, coming: Promise<unknown>, many = 1): Promise<boolean> {
  let over = false
  const done = () => {
    over = true
  }
  void coming.then(done, done)
  for (const end = Date.now() + 10_000; ; ) {
    const n = await db.one<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
    )
    if ((n?.n ?? 0) >= many) return true
    if (over) return false
    if (Date.now() > end) throw new Error('it neither waits for this transaction nor ends')
    await new Promise((r) => setTimeout(r, 10))
  }
}
