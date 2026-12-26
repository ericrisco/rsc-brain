// What the Sleeps and the sessions of another brain cost to whoever works in this one: nothing (spec rsc-brain-sleep, «What
// it must respect»). Every save and every read asks whether its key is doing a Sleep. Told by the rows that are gone
// through, not by how long it takes, with and without what PostgreSQL knows of the tables.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { getEntry, saveEntry } from '../../src/domain/entries.ts'
import { doneSleep, openSleep } from '../../src/domain/sleep.ts'
import { submitProposal } from '../../src/domain/wiki/proposals.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { sleepKit } from './kit.ts'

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
        propose: await read((c) => submitProposal(c, b.slug, page)),
        sleep: await read(async (c) => {
          const { sleep } = await openSleep(c, b.slug)
          await saveEntry(c, b.slug, note)
          await getEntry(c, one)
          await submitProposal(c, b.slug, page)
          await doneSleep(c, sleep.id, { summary: 'Done.' })
        }),
      }
      for (const [k, n] of Object.entries(rows)) assert.ok(n < 100, `${k}, analyzed: ${analyzed}: ${n} rows`)
    }
  })
})
