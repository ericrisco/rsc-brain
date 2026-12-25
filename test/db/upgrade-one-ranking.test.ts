// Spec rsc-brain-one-ranking, CA2: migration 0050 on what 0.17.0 left. The two indexes rsc-brain made for pg_search go, and
// the two functions they were made with; a database without them updates the same; what an administrator made is not touched.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import pg from 'pg'
import { type Db, openPool } from '../../src/db/db.ts'
import { migrate } from '../../src/db/migrate.ts'
import { freshDatabase, PG_URL, skipPg } from '../helpers/pg.ts'
import { AT, migrateTo014 } from '../helpers/v014.ts'

const PAGE_TEXT = 'public.brain_page_text(address, summary, body, tags)'
const ENTRY_TEXT = 'public.brain_entry_text(topic, content, tags)'

// 0.17.0, with a page in it.
async function at017(db: Db): Promise<void> {
  await migrateTo014(db, '0050')
  await addPage(db, 'before')
}
const addPage = (db: Db, address: string) =>
  db.query(
    `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
     VALUES ('pg_' || $2, 'brn_old000000', $2, 'topic', 'Louvain', '', 'Groups of pages.', $1, $1)`,
    [AT, address],
  )
const left = async (db: Db) => ({
  ...(await db.one(
    `SELECT to_regclass('pages_bm25')::text AS pages, to_regclass('entries_bm25')::text AS entries,
            to_regproc('public.brain_page_text')::text AS page_text, to_regproc('public.brain_entry_text')::text AS entry_text`,
  )),
})
const NOTHING = { pages: null, entries: null, page_text: null, entry_text: null }

describe('the update to one ranking (migration 0050)', { skip: skipPg }, () => {
  it('the indexes made for pg_search go, with their functions', async () => {
    const t = await freshDatabase()
    try {
      await at017(t.db)
      // An ordinary index with the name is enough: what goes is found by its name.
      await t.db.query(`CREATE INDEX pages_bm25 ON pages (md5(${PAGE_TEXT}))`)
      await t.db.query(`CREATE INDEX entries_bm25 ON entries (md5(${ENTRY_TEXT}))`)
      assert.ok((await migrate(t.db)).includes('0050_one_ranking'))
      assert.deepEqual(await left(t.db), NOTHING)
      await addPage(t.db, 'after')
      assert.deepEqual(await migrate(t.db), [], 'once')
    } finally {
      await t.drop()
    }
  })

  it('without them it updates the same', async () => {
    const t = await freshDatabase()
    try {
      await at017(t.db)
      assert.ok((await migrate(t.db)).includes('0050_one_ranking'))
      assert.deepEqual(await left(t.db), NOTHING)
    } finally {
      await t.drop()
    }
  })

  it('what an administrator made with one of the functions stays, and so does the function', async () => {
    const t = await freshDatabase()
    try {
      await at017(t.db)
      await t.db.query(`CREATE INDEX pages_bm25 ON pages (md5(${PAGE_TEXT}))`)
      await t.db.query(`CREATE INDEX of_the_administrator ON pages (md5(${PAGE_TEXT}))`)
      assert.ok((await migrate(t.db)).includes('0050_one_ranking'))
      const { page_text, ...rest } = await left(t.db)
      assert.ok(page_text)
      assert.deepEqual(rest, { pages: null, entries: null, entry_text: null })
      assert.ok((await t.db.one("SELECT to_regclass('of_the_administrator')::text AS i"))?.i)
      await addPage(t.db, 'after')
    } finally {
      await t.drop()
    }
  })

  it('what belongs to another role stays, and it goes on; run where there is nothing of it, it says nothing', async () => {
    const t = await freshDatabase()
    const role = `plain_${randomBytes(4).toString('hex')}`
    const sql = readFileSync(new URL('../../migrations/0050_one_ranking.sql', import.meta.url), 'utf8')
    try {
      await at017(t.db)
      await t.db.query(`CREATE INDEX pages_bm25 ON pages (md5(${PAGE_TEXT}))`)
      await t.db.query(`CREATE ROLE ${role}`)
      const had = await left(t.db)
      await t.db.tx(async (tx) => {
        await tx.query(`SET LOCAL ROLE ${role}`)
        await tx.query(sql)
      })
      assert.deepEqual(await left(t.db), had)
      for (const _ of [1, 2]) await t.db.query(sql)
      assert.deepEqual(await left(t.db), NOTHING)
    } finally {
      await t.db.query(`DROP ROLE IF EXISTS ${role}`)
      await t.drop()
    }
  })
})

// As it runs in production: the extension made by a superuser, rsc-brain connected as a plain role that owns its database.
describe('the same update with the real indexes of pg_search', { skip: skipPg }, () => {
  const name = `rscb_app_${randomBytes(4).toString('hex')}`
  let available = false

  async function asAdmin<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const u = new URL(PG_URL as string)
    u.pathname = `/${database}`
    const c = new pg.Client({ connectionString: u.toString() })
    await c.connect()
    try {
      return await fn(c)
    } finally {
      await c.end()
    }
  }
  // As 0.17.0 made them: the title and the text, each read three ways.
  const fields = (text: string) =>
    [
      ['', ''],
      ['_es', ", 'stemmer=spanish'"],
      ['_en', ", 'stemmer=english'"],
    ].flatMap(([suffix, stem]) => [
      `(title::pdb.simple('alias=title${suffix}', 'ascii_folding=true'${stem}))`,
      `(${text}::pdb.simple('alias=text${suffix}', 'ascii_folding=true'${stem}))`,
    ])

  before(async () => {
    available = await asAdmin('postgres', async (c) =>
      Boolean((await c.query("SELECT 1 FROM pg_available_extensions WHERE name = 'pg_search'")).rowCount),
    )
  })
  after(async () => {
    await asAdmin('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await c.query(`DROP ROLE IF EXISTS ${name}`)
    })
  })

  it('a plain role removes them, and the extension stays', async (t) => {
    if (!available) return t.skip('pg_search is not available on this server')
    await asAdmin('postgres', async (c) => {
      await c.query(`CREATE ROLE ${name} LOGIN PASSWORD '${name}' NOSUPERUSER NOCREATEDB NOCREATEROLE`)
      await c.query(`CREATE DATABASE ${name} OWNER ${name} TEMPLATE template0`)
    })
    await asAdmin(name, (c) => c.query('CREATE EXTENSION pg_search CASCADE'))
    const u = new URL(PG_URL as string)
    u.username = name
    u.password = name
    u.pathname = `/${name}`
    const db = openPool(u.toString(), { max: 2 })
    try {
      await at017(db)
      await db.query(`CREATE INDEX pages_bm25 ON pages USING bm25 (id, ${fields(PAGE_TEXT).join(', ')})`)
      await db.query(`CREATE INDEX entries_bm25 ON entries USING bm25 (id, ${fields(ENTRY_TEXT).join(', ')})`)
      await addPage(db, 'indexed')
      assert.ok((await migrate(db)).includes('0050_one_ranking'))
      assert.deepEqual(await left(db), NOTHING)
      await addPage(db, 'after')
      assert.ok(await db.one("SELECT 1 AS there FROM pg_extension WHERE extname = 'pg_search'"))
    } finally {
      await db.close()
    }
  })
})
