// What the Sleeps and the sessions of another brain cost to whoever works in this one: nothing (spec rsc-brain-sleep, «What
// it must respect»). Every save and every read asks whether its key is doing a Sleep. Told by the rows that are gone
// through, not by how long it takes, with and without what PostgreSQL knows of the tables.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { getEntry, saveEntry } from '../../src/domain/entries.ts'
import { endSession } from '../../src/domain/sessions.ts'
import { doneSleep, endSleep, openSleep } from '../../src/domain/sleep.ts'
import { openMarks, sleepStatus } from '../../src/domain/sleep-due.ts'
import { beginSleep } from '../../src/domain/sleep-pack.ts'
import { waitingNear } from '../../src/domain/wiki/compile.ts'
import { problemsNow } from '../../src/domain/wiki/health.ts'
import { submitProposal } from '../../src/domain/wiki/proposals.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { HOUR, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, entry, cole } = kit

// In a database of its own: what other tests leave changes how PostgreSQL goes about it.
describe('what another brain has costs a Sleep, a save and a read nothing', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('though the same key has thousands of open sessions there, and most of the Sleeps there are', async () => {
    const [loud, b] = [await brain(), await brain()]
    const one = await entry(b, cole.key, 'One')
    const ctx = await kit.ctxOf(cole.key)
    const [theirs, curator] = [await kit.ctxOf(kit.fab.key), await kit.ctxOf(kit.cora.key)]
    const { id: key } = ctx.who.credential
    const many = 4000
    await w.db.query(
      `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at, work)
       SELECT 'ses_loud' || i, $1, $2, $3, $4, $4, 'sleep' FROM generate_series(1, $5::int) i`,
      [loud.id, cole.id, key, w.clock(), many],
    )
    await w.db.query(
      `INSERT INTO sleeps (id, brain_id, session_id, account_id, credential_id, key_id, key_name, state, opened_at, ends_at, ended_at)
       SELECT 'slp_loud' || i, $1, 'ses_loud' || i, $2, $3, $3, 'test', CASE i WHEN 1 THEN 'open' ELSE 'left' END, $4,
              $4::timestamptz + interval '2 hours', CASE i WHEN 1 THEN NULL ELSE $4::timestamptz END
         FROM generate_series(1, $5::int) i`,
      [loud.id, cole.id, key, w.clock(), many],
    )
    // The rows of both tables that `f` goes through, all of it put back.
    const back = new Error('put back')
    const read = async (f: (c: typeof ctx) => Promise<unknown>) => {
      let n = 0
      await w.db
        .tx(async (db) => {
          const rows = async () =>
            Number(
              (
                await db.one(
                  "SELECT sum(seq_tup_read + coalesce(idx_tup_fetch, 0))::text AS n FROM pg_stat_xact_user_tables WHERE relname IN ('sessions', 'sleeps')",
                )
              )?.n,
            )
          const was = await rows()
          await f({ ...ctx, db })
          n = (await rows()) - was
          throw back
        })
        .catch((err) => assert.equal(err, back))
      return n
    }
    const note = { type: 'note', title: 'Seen', content: 'Seen.' }
    const page = { title: 'A page', ops: [kit.create('p/a')] }
    for (const analyzed of [false, true]) {
      if (analyzed) await w.db.query('ANALYZE')
      const rows = {
        save: await read((c) => saveEntry(c, b.slug, note)),
        read: await read((c) => getEntry(c, one)),
        // How it is, with the last one there was.
        status: await read((c) => sleepStatus({ ...curator, db: c.db }, b.slug)),
        propose: await read((c) => submitProposal(c, b.slug, page)),
        sleep: await read(async (c) => {
          const { sleep } = await openSleep(c, b.slug)
          await saveEntry(c, b.slug, note)
          await getEntry(c, one)
          await submitProposal(c, b.slug, page)
          await doneSleep(c, sleep.id, { summary: 'Done.' })
        }),
        end: await read(async (c) => endSession(c, (await openSleep(c, b.slug)).sleep.session)),
        takeOver: await read(async (c) => {
          await openSleep(c, b.slug)
          await openSleep(
            { ...theirs, db: c.db, clock: () => new Date(w.clock().getTime() + 3 * HOUR) },
            b.slug,
          )
        }),
        takeAway: await read(async (c) => {
          const { sleep } = await openSleep(c, b.slug)
          await endSleep({ ...curator, db: c.db }, sleep.id)
        }),
      }
      for (const [k, n] of Object.entries(rows)) assert.ok(n < 100, `${k}, analyzed: ${analyzed}: ${n} rows`)
    }
  })
})

// Another database, never analyzed until this says so.
describe('nor does what is in the memory of another brain', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('to look at whether one is due here, to be given what to go through and to close it', async () => {
    const [loud, b] = [await brain(), await brain()]
    const fill = async (to: string, many: number) => {
      const first = await entry({ slug: to, id: '' }, cole.key, `First of ${to}`)
      // Entries that wait; one in four, a candidate, used in three sessions; one in four marked as misleading.
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at, ev_for)
         SELECT 'ent_' || $2 || i, brain_id, session_id, type, 'Note ' || i, 'About [[p/' || i || ']], word' || i, author_id, credential_id,
                $2 || i, created_at, updated_at, CASE WHEN i % 4 = 0 THEN 9 ELSE 1 END
           FROM entries CROSS JOIN generate_series(1, $3::int) i WHERE id = $1`,
        [first, to, many],
      )
      const id = `(SELECT id FROM brains WHERE slug = '${to}')`
      await w.db.query(
        `INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state, used_at)
         SELECT 'k' || j, 'ent_' || $1 || i, 'use', ${id}, 'used', $3 FROM generate_series(4, $2::int, 4) i CROSS JOIN generate_series(1, 3) j`,
        [to, many, w.clock()],
      )
      await w.db.query(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
         SELECT ${id}, 'entry', 'ent_' || $1 || i, CASE i % 4 WHEN 1 THEN 'misleading' ELSE 'used' END, 'for', 1, 'k', $3, $4::timestamptz::date, 'So.', 'c' || i, $4::timestamptz
           FROM generate_series(1, $2::int) i`,
        [to, many, cole.id, w.clock()],
      )
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
         SELECT 'pg_' || $1 || i, ${id}, 'p/' || i, 'topic', 'Subject' || i, 's', 'b', $3, $3 FROM generate_series(1, $2::int) i`,
        [to, many, w.clock()],
      )
      await w.db.query(
        `INSERT INTO page_addresses (brain_id, address, page_id, created_at) SELECT brain_id, address, id, created_at FROM pages WHERE brain_id = ${id}`,
      )
      await w.db.query(
        `INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why)
         SELECT ${id}, least(x, y), greatest(x, y), 1, 1, 1, 'words' FROM (
           SELECT 'ent_' || $1 || i AS x, 'ent_' || $1 || i + 1 AS y FROM generate_series(1, $2::int - 1) i) z`,
        [to, many],
      )
    }
    // What PostgreSQL knows of the tables is what this test says, and not when it cleans them.
    for (const t of [
      'entries',
      'evidence',
      'evidence_guards',
      'pages',
      'page_addresses',
      'entry_suspects',
      'entry_sketches',
    ])
      await w.db.query(`ALTER TABLE ${t} SET (autovacuum_enabled = false)`)
    await fill(loud.slug, 20_000)
    await fill(b.slug, 12)
    await w.db.query('UPDATE entry_sketches SET compared_at = $1', [w.clock()])
    w.advance(24 * HOUR)
    const ctx = await kit.ctxOf(cole.key)
    const back = new Error('put back')
    // The rows of each table that `f` goes through. What the connection did before may still be counted with them.
    const read = async (f: (c: typeof ctx) => Promise<unknown>) => {
      const out: Record<string, number> = {}
      await w.db
        .tx(async (db) => {
          const now = async () =>
            db.query<{ t: string; n: number }>(
              `SELECT relname AS t, (seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n FROM pg_stat_xact_user_tables
                WHERE relname NOT IN ('accounts', 'credentials', 'brains')`,
            )
          const was = new Map((await now()).map((r) => [r.t, r.n]))
          await f({ ...ctx, db })
          for (const { t, n } of await now()) out[t] = n - (was.get(t) ?? 0)
          throw back
        })
        .catch((err) => assert.equal(err, back))
      return out
    }
    for (const analyzed of [false, true]) {
      if (analyzed) await w.db.query('ANALYZE')
      const rows = {
        due: await read(async (c) => assert.equal((await sleepStatus(c, b.slug)).why.length, 3)),
        sleep: await read(async (c) => {
          const p = await beginSleep(c, b.slug)
          assert.deepEqual([p.candidates.length, p.misleading.length, p.suspects.length], [3, 3, 11])
          assert.ok(p.wiki.length > 0 && p.entries.length > 0)
          await doneSleep(c, p.sleep.id, { summary: 'Done.' })
        }),
      }
      for (const [k, list] of Object.entries(rows))
        for (const [t, n] of Object.entries(list))
          assert.ok(n < 5000, `${k}, analyzed: ${analyzed}: ${n} rows of ${t}`)
    }
  })
})

// S16: the health is most of what a Sleep waits for, and it goes through the whole journal.
describe('the health of a wiki whose journal is long', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('looks for when an entry was written only if it names an old page, and for the oldest page once', async () => {
    const b = await brain()
    const first = await entry(b, cole.key, 'First')
    const old = new Date(w.clock().getTime() - 200 * 24 * HOUR)
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || i, $1, 'p/' || i, 'topic', 'Subject' || i, 's', 'b', $2, $2 FROM generate_series(1, 300) i`,
      [b.id, old],
    )
    await w.db.query(
      'INSERT INTO page_addresses (brain_id, address, page_id, created_at) SELECT brain_id, address, id, created_at FROM pages',
    )
    // One in a hundred names a page; the rest have words with the same signs.
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at)
       SELECT 'ent_' || i, brain_id, session_id, type, 'Note ' || i, CASE WHEN i % 100 = 0 THEN 'See [[p/' || i / 100 || ']].' ELSE 'Half-done, and/or so.' END,
              author_id, credential_id, 'n' || i, created_at, updated_at FROM entries CROSS JOIN generate_series(1, 3500) i WHERE id = $1`,
      [first],
    )
    await w.db.query(
      `INSERT INTO entry_revisions (entry_id, revision, type, title, content, author_id, credential_id, created_at)
       SELECT id, 1, type, title, content, author_id, credential_id, created_at FROM entries WHERE id <> $1`,
      [first],
    )
    await w.db.query('ANALYZE')
    let rows: Record<string, number> = {}
    const back = new Error('put back')
    await w.db
      .tx(async (db) => {
        const now = async () =>
          Object.fromEntries(
            (
              await db.query(
                'SELECT relname AS t, (seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n FROM pg_stat_xact_user_tables',
              )
            ).map((r) => [String(r.t), Number(r.n)]),
          )
        const was = await now()
        const found = await problemsNow({ db, clock: w.clock }, b.id)
        assert.equal(found.filter((p) => p.kind === 'stale').length, 35)
        rows = Object.fromEntries(Object.entries(await now()).map(([t, n]) => [t, n - (was[t] ?? 0)]))
        throw back
      })
      .catch((err) => assert.equal(err, back))
    assert.ok((rows.entry_revisions ?? 0) <= 200, `${rows.entry_revisions} revisions`)
    // Each kind of problem goes through the pages; the journal, in four parts, does not add its own each time.
    assert.ok((rows.pages ?? 0) < 3100, `${rows.pages} pages`)
  })
})

// What a brain has behind it: thousands of entries that a page has, and of facts that say they were used.
describe('what a brain did long ago costs its Sleep nothing', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('the few that wait, the few marks and the journal in parts are read by themselves, and not among all the rest', async () => {
    const b = await brain()
    const first = await entry(b, cole.key, 'First')
    const many = 6000
    await w.db.query('ALTER TABLE entries DISABLE TRIGGER entries_to_compare')
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at, compiled)
       SELECT 'ent_' || md5(i::text), brain_id, session_id, type, 'Note ' || i, 'So.', author_id, credential_id, 'n' || i,
              created_at + i * interval '1 second', updated_at, i % 1000 <> 0
         FROM entries CROSS JOIN generate_series(1, $2::int) i WHERE id = $1`,
      [first, many],
    )
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
       SELECT $1, 'entry', 'ent_' || md5(i::text), CASE WHEN i % 1000 = 0 THEN 'misleading' ELSE 'used' END, 'for', 1, 'k', $2,
              $3::timestamptz::date, 'So.', 'c' || i, $3::timestamptz FROM generate_series(1, $4::int) i`,
      [b.id, cole.id, w.clock(), many],
    )
    // A page older than all of them, so that its health goes through the journal.
    await kit.byHand(b, kit.create('old'))
    await w.db.query(
      "UPDATE pages SET created_at = created_at - interval '200 days', updated_at = updated_at - interval '200 days'",
    )
    const back = new Error('put back')
    const read = async (table: string, f: (db: Parameters<typeof waitingNear>[0]) => Promise<unknown>) => {
      let n = 0
      await w.db
        .tx(async (db) => {
          const rows = async () =>
            Number(
              (
                await db.one(
                  'SELECT (seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n FROM pg_stat_xact_user_tables WHERE relname = $1',
                  [table],
                )
              )?.n,
            )
          const was = await rows()
          await f(db)
          n = (await rows()) - was
          throw back
        })
        .catch((err) => assert.equal(err, back))
      return n
    }
    await w.db.query('ANALYZE')
    const rows = {
      waiting: await read('entries', async (db) => {
        const o = { corrections: false, inForce: true }
        assert.equal((await waitingNear(db, b.id, w.clock(), o, 10_000)).count, 7)
      }),
      marks: await read('evidence', async (db) =>
        assert.equal((await openMarks({ db, clock: w.clock }, b.id)).length, 6),
      ),
      journal: await read('entries', (db) => problemsNow({ db, clock: w.clock }, b.id)),
    }
    assert.ok(rows.waiting > 0 && rows.waiting < 200, `${rows.waiting} entries for the 7 that wait`)
    assert.ok(rows.marks > 0 && rows.marks < 100, `${rows.marks} facts for 6 marks`)
    // Once each, in seven parts; and not all that is left in each part.
    assert.ok(rows.journal >= many && rows.journal < 1.5 * many, `${rows.journal} entries of ${many}`)
  })
})
