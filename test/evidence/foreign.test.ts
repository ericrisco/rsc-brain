// What holds the turn of the wiki, or shares it, makes everyone wait: closing with what was used, rating, saving with a
// declaration and purging go through what they touch, never through what other accounts, sessions and items left (last
// security review of learning-memory, W1). Told by the rows the database goes through, not by the clock.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Ctx } from '../../src/domain/context.ts'
import { purgeEntry } from '../../src/domain/curation.ts'
import { saveEntry, summarizeSession } from '../../src/domain/entries.ts'
import { recount } from '../../src/domain/evidence.ts'
import { rate } from '../../src/domain/rate.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey, principalOfSession } from '../helpers/principal.ts'
import { measured } from '../helpers/work.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
// Rows of others in each table. No statement may go through a hundredth of them.
const FOREIGN = 100_000

describe('the turn is not held for what others left (spec learning-memory C2)', { skip: skipPg }, () => {
  let w: World
  let con: { id: string; key: string }
  let me: Ctx
  let boss: Ctx
  const items: string[] = []

  const open = async () =>
    (
      (await w.call(con.key, 'POST', '/v1/brains/fo/sessions', { purpose: 'w' })).body.session as {
        id: string
      }
    ).id
  const see = async (s: string, id: string) =>
    assert.equal((await w.call(con.key, 'GET', `/v1/entries/${id}?session=${s}`)).status, 200)
  const small = async (what: string, ctx: Ctx, work: (c: Ctx) => Promise<unknown>) => {
    const db = measured(ctx.db)
    await work({ ...ctx, db })
    assert.ok(db.each.length > 5, `${what}: nothing was counted`)
    assert.deepEqual(
      db.each.filter((x) => x.rows > FOREIGN / 100),
      [],
      what,
    )
  }

  before(async () => {
    w = await world()
    const cur = await w.person('Cora')
    con = await w.person('Cole')
    const ada = await w.person('Ada', { isAdmin: true })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'fo', purpose: 'Foreign.' })
    await w.member('fo', con.id, 'contributor')
    await w.member('fo', ada.id, 'curator')
    for (let i = 0; i < 6; i++) {
      const r = await w.call(cur.key, 'POST', '/v1/brains/fo/entries', {
        type: 'fact',
        title: `Item ${i}`,
        content: `Number ${i}.`,
      })
      items.push((r.body.receipt as { entryId: string }).entryId)
    }
    w.advance(DAY)
    me = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, con.key) }
    boss = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfSession(w, await w.web(ada.id)) }
    // In the same brain, of other accounts and of the same one, over many days.
    const brain = (await w.db.one("SELECT id FROM brains WHERE slug = 'fo'"))?.id
    const session = (await w.db.one('SELECT id FROM sessions LIMIT 1'))?.id
    const n = `generate_series(1, ${FOREIGN}) n`
    const acc = `CASE n % 4 WHEN 0 THEN '${con.id}' ELSE 'acc_' || (n % 20) END`
    const [item, ses] = ["'ent_f' || (n % 5000)", "'ses_f' || n / 100"]
    const old = "now() - interval '400 days' + n * interval '10 seconds'"
    for (const sql of [
      `evidence_slots (account_id, item_id, day, lane, brain_id, state, unused_line)
       SELECT ${acc}, ${item}, date '2020-01-01' + n / 5000, 'use', '${brain}', 'unused', 1000000000 + n FROM ${n}`,
      `evidence_guards (evidence_key, item_id, lane, brain_id, state, unused_line)
       SELECT ${ses}, ${item}, 'use', '${brain}', 'unused', 1000000000 + n FROM ${n}`,
      `session_marks (evidence_key, item_id, mark, brain_id, at)
       SELECT ${ses}, ${item}, 'rated', '${brain}', now() FROM ${n}`,
      `session_writes (brain_id, evidence_key, item_id) SELECT '${brain}', ${ses}, ${item} FROM ${n}`,
      `session_items (session_id, item_id, brain_id, item_kind, item_type, via, origin, used, closed_at, week)
       SELECT ${ses}, ${item}, '${brain}', 'entry', 'fact', 'words', 'entry', false, now(), '2020-01-06' FROM ${n}`,
      `evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, session_id, account_id, day, cause, at)
       SELECT '${brain}', 'entry', ${item}, 'unused', 'against', 0.25, ${ses}, ${ses}, ${acc}, '2020-01-01', 'f' || n,
              now() FROM ${n}`,
      `trail (id, brain_id, account_id, credential_id, kind, at, result_ids)
       SELECT 1000000 + n, '${brain}', ${acc}, 'crd_f', CASE n % 3 WHEN 0 THEN 'search' ELSE 'context' END, ${old}, ARRAY[${item}] FROM ${n}`,
      `trail_items (trail_id, position, brain_id, account_id, session_id, at, item_kind, item_id, item_type, via, origin,
         shown)
       SELECT 1000000 + n, 1, '${brain}', ${acc}, ${ses}, ${old}, 'entry', ${item}, 'fact', 'words', 'entry', true
         FROM ${n}`,
      `entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, near_hash,
         created_at, updated_at, lapse_from)
       SELECT 'ent_f' || n, '${brain}', '${session}', 'fact', 'f' || n, 'f' || n, '${cur.id}', 'f' || n,
              'f' || n, now(), now(), now() FROM ${n}`,
      `entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, state,
         created_at, updated_at, lapse_from)
       SELECT 'ent_g' || n, '${brain}', '${session}', 'fact', 'g' || n, 'g' || n, 'g' || n, '${cur.id}', 'g' || n,
              'forgotten', now(), now(), now() FROM ${n}`,
      `entry_declarations (entry_id, revision, account_id, credential_id, session_id, used, at)
       SELECT 'ent_f' || n, 1, ${acc}, 'crd_f', ${ses}, ARRAY[${item}], now() FROM ${n}`,
    ]) {
      // All of them went in: with fewer, the tests below would pass for nothing.
      const count = `SELECT count(*)::int AS n FROM ${sql.split(' ', 1)[0]}`
      const was = Number((await w.db.one(count))?.n)
      await w.db.query(`INSERT INTO ${sql} ON CONFLICT DO NOTHING`)
      assert.equal(Number((await w.db.one(count))?.n) - was, FOREIGN, sql)
    }
    await w.db.query('ANALYZE')
  })
  after(async () => w.close())

  it('closing: what was not used, and then what was used after all', async () => {
    const s = await open()
    for (const x of items) await see(s, x)
    await small('unused', me, (c) => summarizeSession(c, s, { content: 'Done.', used: [] }))
    const t = await open()
    for (const x of items) await see(t, x)
    await small('used', me, async (c) => {
      const r = await summarizeSession(c, t, { content: 'Done.', used: items })
      assert.ok(r.closed?.used.every((u) => u.status === 'counted'))
    })
    const back = await w.db.one("SELECT count(*)::int AS n FROM evidence WHERE fact = 'unused_retracted'")
    assert.equal(back?.n, items.length)
    assert.deepEqual(
      (await recount(w.db)).filter((d) => items.includes(d.itemId)),
      [],
    )
  })

  it('rating with a note, and saving with what was used', async () => {
    w.advance(DAY)
    const session = await open()
    for (const x of items) await see(session, x)
    await small('rating', me, (c) =>
      rate(c, 'fo', { item: items[0] as string, verdict: 'misleading', note: 'Wrong.', session }),
    )
    await small('saving', me, (c) =>
      saveEntry(c, 'fo', {
        type: 'learning',
        title: 'Kestrel',
        content: 'Kestrel nests.',
        used: items.slice(1),
        sessionId: session,
      }),
    )
  })

  it('saving under a topic that is new, and under one that was forgotten', async () => {
    const put = (topic: string) => (c: Ctx) =>
      saveEntry(c, 'fo', { type: 'fact', title: topic, topic, content: `About ${topic}.` })
    await small('a new topic', me, put('new'))
    await small('a forgotten topic', me, async (c) =>
      assert.match(JSON.stringify(await put('g7')(c)), /was forgotten; a new one was created/),
    )
  })

  it('closing with lessons looks once for the entries that share words, for the summary whose receipt names them', async () => {
    const session = await open()
    const db = measured(me.db)
    const r = await summarizeSession({ ...me, db }, session, {
      content: 'Kestrel nests again.',
      used: [],
      learnings: [1, 2, 3].map((n) => ({ title: `Kestrel lesson ${n}`, content: `Kestrel nests, ${n}.` })),
    })
    assert.deepEqual(
      r.closed?.learnings.map((l) => l.status),
      ['saved', 'saved', 'saved'],
    )
    assert.ok(r.similar.some((x) => x.title === 'Kestrel' && x.why === 'words'))
    // Each look goes through every entry of the brain that has one of the words.
    assert.equal(db.each.filter((x) => x.sql.includes('to_tsquery')).length, 1)
  })

  it('purging an entry', async () => {
    await small('purging', boss, (c) => purgeEntry(c, items[0] as string, 'Personal data.'))
  })
})
