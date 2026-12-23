// A close that was shown a lot (spec learning-memory C2, plan §11.2.7): its «unused» are written all together, so it
// holds the turn of the wiki, which edits and purges wait for, about as long with ten thousand items as with ten. The
// same lines, slots, guards, counts and answers as one by one, whatever each item had before.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db, Row } from '../../src/db/db.ts'
import { summarizeSession } from '../../src/domain/entries.ts'
import { type FactInput, type FactOutcome, recordFacts, recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
import { measured } from '../helpers/work.ts'
import { type World, world } from '../helpers/world.ts'
import { asAccount, record, session } from './helpers.ts'

const DAY = 86_400_000

// A Db that counts the statements sent through it, inside its transactions too.
function counting(db: Db, n = { sent: 0 }): Db & { n: { sent: number } } {
  return {
    n,
    query: (text, params) => {
      n.sent += 1
      return db.query(text, params)
    },
    one: (text, params) => {
      n.sent += 1
      return db.one(text, params)
    },
    tx: (fn) => db.tx((t) => fn(counting(t, n))),
    after: (fn) => db.after(fn),
  }
}

describe('«unused» all together (spec learning-memory C2)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let brainId: string
  const save = async (title: string) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/bk/entries', {
      type: 'fact',
      title,
      content: `About ${title}.`,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'bk', purpose: 'Bulk.' })
    await w.member('bk', con.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'bk'"))?.id)
  })
  after(async () => w.close())

  it('the same as one by one, whatever each item had before', async () => {
    const names = [
      'fresh',
      'fresh too',
      'used today',
      'unused today',
      'used by another account',
      'unused by this key yesterday',
      'used by this key yesterday',
      'taken back yesterday',
      'written by this key',
      'marked misleading',
      'told twice',
      'purged',
    ]
    const id: Record<string, string> = {}
    for (const n of names) id[n] = await save(n)
    const web = await w.web(cur.id)
    const page = await w.callWeb(web, 'POST', '/v1/brains/bk/wiki/changes', {
      op: 'create',
      address: 'bulk',
      type: 'topic',
      title: 'Bulk',
      summary: '',
      body: 'A page.',
      links: [],
    })
    id.page = (page.body.page as { page: { id: string } }).page.id
    const kind = (n: string) => (n === 'page' ? ('page' as const) : ('entry' as const))
    const me = asAccount(w, con.id)
    const mine = await session(w, { id: 'ses_bulk', brainId, accountId: con.id, at: w.now })
    const other = await session(w, { id: 'ses_other', brainId, accountId: con.id, at: w.now })
    const theirs = await session(w, { id: 'ses_theirs', brainId, accountId: cur.id, at: w.now })
    const f = (n: string, fact: FactInput['fact'], s: FactInput['session'], cause: string): FactInput => ({
      brainId,
      kind: kind(n),
      itemId: id[n] as string,
      fact,
      session: s,
      cause,
      ...(fact === 'misleading' ? { note: 'Wrong.' } : {}),
    })
    await record(me, [
      f('unused by this key yesterday', 'unused', mine, 'y1'),
      f('used by this key yesterday', 'used', mine, 'y2'),
      f('taken back yesterday', 'unused', mine, 'y3'),
    ])
    await record(me, [f('taken back yesterday', 'used', other, 'y4')])
    w.advance(DAY)
    await record(me, [
      f('used today', 'used', other, 't1'),
      f('unused today', 'unused', other, 't2'),
      f('marked misleading', 'misleading', mine, 't3'),
      f('told twice', 'unused', mine, 'close:ses_bulk'),
    ])
    await record(asAccount(w, cur.id), [f('used by another account', 'used', theirs, 't4')])
    await w.db.query('INSERT INTO session_writes (brain_id, evidence_key, item_id) VALUES ($1, $2, $3)', [
      brainId,
      mine.evidenceKey,
      id['written by this key'],
    ])
    await w.db.query("UPDATE entries SET state = 'purged' WHERE id = $1", [id.purged])

    // What a way of writing them leaves, undone afterwards. The ids of the lines are read as their order.
    class Undo extends Error {}
    const leaves = async (write: (db: Db) => Promise<FactOutcome[]>) => {
      let left: { out: FactOutcome[]; tables: Row[][] } | undefined
      await assert.rejects(
        w.db.tx(async (db) => {
          const out = await write(db)
          const of = 'FROM evidence x WHERE x.id'
          const tables = []
          for (const q of [
            `SELECT item_id, item_kind, fact, side, weight::text AS weight, error, evidence_key, session_id, account_id,
                    credential_id, day::text AS day, note, cause, at FROM evidence ORDER BY id`,
            `SELECT account_id, item_id, day::text AS day, lane, brain_id, state,
                    (SELECT x.cause || x.item_id ${of} = unused_line) AS line FROM evidence_slots ORDER BY 1, 2, 3, 4`,
            `SELECT evidence_key, item_id, lane, brain_id, state,
                    (SELECT x.cause || x.item_id ${of} = unused_line) AS line FROM evidence_guards ORDER BY 1, 2, 3`,
            `SELECT id, ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_used, ev_misleading,
                    lapse_from FROM entries ORDER BY id`,
            `SELECT id, ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_used, ev_misleading
               FROM pages ORDER BY id`,
          ])
            tables.push((await db.query(q)).map((r) => ({ ...r })))
          assert.deepEqual(
            (await recount(db, brainId)).filter((d) => d.itemId !== id.purged),
            [],
          )
          left = { out, tables }
          throw new Undo()
        }),
        Undo,
      )
      return left as { out: FactOutcome[]; tables: Row[][] }
    }
    const facts = [...names, 'page'].map((n) => f(n, 'unused', mine, 'close:ses_bulk'))
    const ctx = (db: Db) => ({ ...me, db })
    const together = await leaves((db) => recordFacts(db, ctx(db), facts))
    // One by one, in the order they are locked: the pages, then the entries by their ids.
    const alone = await leaves(async (db) => {
      const out: FactOutcome[] = []
      const order = facts
        .map((x, i) => ({ x, i }))
        .sort((a, b) =>
          a.x.kind !== b.x.kind ? (a.x.kind === 'page' ? -1 : 1) : a.x.itemId < b.x.itemId ? -1 : 1,
        )
      for (const { x, i } of order) out[i] = (await recordFacts(db, ctx(db), [x]))[0] as FactOutcome
      return out
    })
    assert.deepEqual(together, alone)
    assert.deepEqual(
      Object.fromEntries(
        [...names, 'page'].map((n, i) => [n, together.out[i]?.reason ?? together.out[i]?.status]),
      ),
      {
        fresh: 'counted',
        'fresh too': 'counted',
        'used today': 'already counted today',
        'unused today': 'already counted today',
        'used by another account': 'counted',
        'unused by this key yesterday': 'already counted in this session',
        'used by this key yesterday': 'already counted in this session',
        'taken back yesterday': 'counted',
        'written by this key': 'written in this session',
        'marked misleading': 'counted',
        'told twice': 'counted',
        purged: 'not found',
        page: 'counted',
      },
    )
  })

  it('maintenance gives none, together too', async () => {
    const s = await session(w, { id: 'ses_sleep', brainId, accountId: con.id, at: w.now, work: 'sleep' })
    const one = await save('slept over')
    const out = await record(
      asAccount(w, con.id),
      [one, brainId].map((itemId) => ({
        brainId,
        kind: 'entry' as const,
        itemId,
        fact: 'unused' as const,
        session: s,
        cause: 'z',
      })),
    )
    assert.deepEqual(
      out.map((o) => o.reason),
      ['maintenance session', 'maintenance session'],
    )
  })

  // Closes with n items shown, all unused; `tag` names them, and `by` the Db it goes through.
  const close = async <D extends Db>(n: number, tag: string, by: (db: Db) => D): Promise<[D, string]> => {
    const who = await principalOfKey(w, con.key)
    const shown: string[] = []
    for (let i = 0; i < n; i++) shown.push(`ent_${tag}${String(i).padStart(4, '0')}`)
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash,
           created_at, updated_at, lapse_from)
         SELECT x, $2, (SELECT id FROM sessions WHERE brain_id = $2 LIMIT 1), 'fact', x, x, $3, $4, x, $5, $5, $5
           FROM unnest($1::text[]) AS x ON CONFLICT DO NOTHING`,
      [shown, brainId, cur.id, `crd_${cur.id}`, w.now],
    )
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/bk/sessions', { purpose: tag })).body.session as {
        id: string
      }
    ).id
    const trail = await w.db.one<{ id: string }>(
      `INSERT INTO trail (brain_id, account_id, credential_id, session_id, kind, at)
         VALUES ($1, $2, $3, $4, 'search', $5) RETURNING id`,
      [brainId, con.id, who.credential.id, s, w.now],
    )
    await w.db.query(
      `INSERT INTO trail_items (trail_id, position, brain_id, account_id, session_id, at, item_kind, item_id, item_type,
           via, origin, shown)
         SELECT $1, o, $2, $3, $4, $5, 'entry', x, 'fact', 'words', 'entry', true
           FROM unnest($6::text[]) WITH ORDINALITY AS u(x, o)`,
      [trail?.id, brainId, con.id, s, w.now, shown],
    )
    const db = by(w.db)
    const r = await summarizeSession({ db, clock: w.clock, tz: 'UTC', who }, s, {
      content: 'Done.',
      used: [],
    })
    assert.equal(r.closed?.unused, n)
    return [db, s]
  }

  it('a close sends as many statements with 400 items shown as with 4', async () => {
    const sent = async (n: number, tag: string) => {
      const [db, s] = await close(n, tag, (d) => counting(d))
      const kept = await w.db.one<{ lines: number; items: number; against: string }>(
        `SELECT (SELECT count(*)::int FROM evidence WHERE session_id = $1 AND fact = 'unused') AS lines,
                (SELECT count(*)::int FROM session_items WHERE session_id = $1 AND NOT used) AS items,
                (SELECT sum(ev_against)::text FROM entries WHERE starts_with(id, $2)) AS against`,
        [s, `ent_${tag}`],
      )
      assert.deepEqual({ ...kept }, { lines: n, items: n, against: (n * 1.25).toFixed(2) })
      return db.n.sent
    }
    assert.equal(await sent(400, 'many'), await sent(4, 'few'))
  })

  it('a close goes through each item a few times, though the database thinks its tables nearly empty', async () => {
    // Twice the same day: the first gives the «unused» of all, which stands for the second too.
    for (const state of ['unused', 'covered']) {
      const [db, s] = await close(3_000, 'lots', (d) => measured(d))
      assert.deepEqual(
        db.each.filter((x) => x.rows > 20 * 3_000),
        [],
        state,
      )
      const guards = await w.db.one(
        `SELECT count(*)::int AS n FROM evidence_guards g JOIN evidence e ON e.id = g.unused_line AND e.item_id = g.item_id
          WHERE g.evidence_key = $1 AND g.state = $2`,
        [s, state],
      )
      assert.equal(guards?.n, 3_000)
    }
  })
})
