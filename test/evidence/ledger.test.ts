// Spec learning-memory C2 (plan §11.2.4, T019): every fact enters by one door and leaves a line in a register that is
// never edited; the count of an item is 1 plus the sum of its register (CA-C14), and recount says where it is not,
// without fixing anything. Born at 1 and 1 (CA-C2); a revision by topic keeps the count (CA-C18). The facts of one
// evidence key take the day it first opened (H2), so a run across midnight counts once. Compiling and Sleep give
// nothing; nor does a key to what it wrote. One misleading per key and item, and per account, item and day.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type FactInput, recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'
import { asAccount, record, session } from './helpers.ts'

const LEAK = `ghp_${'a1B2'.repeat(9)}`
const counts = async (w: World, id: string) =>
  w.db.one(
    'SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_used AS u, ev_misleading AS m FROM entries WHERE id = $1',
    [id],
  )

describe('the evidence register (spec learning-memory C2)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let brainId: string
  const entry = async (title: string, topic?: string) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/ev/entries', {
      type: 'learning',
      title,
      content: `About ${title}.`,
      ...(topic ? { topic } : {}),
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const fact = (
    itemId: string,
    s: { id: string; evidenceKey: string; work: 'task' | 'compile' | 'sleep' },
    f: FactInput['fact'],
    cause: string,
    note?: string,
  ): FactInput => ({ brainId, kind: 'entry', itemId, fact: f, session: s, cause, ...(note ? { note } : {}) })

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'ev', purpose: 'Evidence.' })
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'ev'"))?.id)
  })
  after(async () => w.close())

  it('CA-C2: a new item counts 1 and 1; a use adds 0.5 for, with a line', async () => {
    const id = await entry('Birth')
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '1.00', a: '1.00', e: '1.00', u: 0, m: 0 })
    const s = await session(w, { id: 'ses_b1', brainId, accountId: cur.id, at: w.clock() })
    const out = await record(asAccount(w, cur.id), [fact(id, s, 'used', 'test:b1')])
    assert.deepEqual(out, [{ itemId: id, fact: 'used', status: 'counted' }])
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '1.50', a: '1.00', e: '1.00', u: 1, m: 0 })
    const lines = await w.db.query(
      'SELECT fact, side, weight::text, day::text, evidence_key FROM evidence WHERE item_id = $1',
      [id],
    )
    assert.deepEqual(
      lines.map((l) => ({ ...l })),
      [{ fact: 'used', side: 'for', weight: '0.50', day: '2026-10-29', evidence_key: 'ses_b1' }],
    )
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('the same fact with the same cause twice is one line (a retry inside the server)', async () => {
    const id = await entry('Retry')
    const s = await session(w, { id: 'ses_r1', brainId, accountId: cur.id, at: w.clock() })
    await record(asAccount(w, cur.id), [fact(id, s, 'unused', 'close:ses_r1')])
    await record(asAccount(w, cur.id), [fact(id, s, 'unused', 'close:ses_r1')])
    assert.equal((await counts(w, id))?.a, '1.25')
    assert.equal((await w.db.one('SELECT count(*)::int AS n FROM evidence WHERE item_id = $1', [id]))?.n, 1)
  })

  it('CA-C18: an entry at 3 and 1 keeps 3 and 1 when its topic makes a new revision', async () => {
    const id = await entry('Topical', 'style/intro')
    for (const n of [1, 2, 3, 4]) {
      const acc = await w.person(`P${n}`)
      const s = await session(w, { id: `ses_t${n}`, brainId, accountId: acc.id, at: w.clock() })
      await record(asAccount(w, acc.id), [fact(id, s, 'used', `test:t${n}`)])
    }
    assert.equal((await counts(w, id))?.f, '3.00')
    assert.equal(await entry('Topical, revised', 'style/intro'), id)
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '3.00', a: '1.00', e: '1.00', u: 4, m: 0 })
  })

  it('compiling and Sleep give nothing; a key gives nothing to what it wrote', async () => {
    const id = await entry('Policy')
    const compile = await session(w, {
      id: 'ses_c1',
      brainId,
      accountId: cur.id,
      at: w.clock(),
      work: 'compile',
    })
    const sleep = await session(w, { id: 'ses_c2', brainId, accountId: cur.id, at: w.clock(), work: 'sleep' })
    const own = await session(w, { id: 'ses_c3', brainId, accountId: cur.id, at: w.clock() })
    await w.db.query('INSERT INTO session_writes (brain_id, evidence_key, item_id) VALUES ($1, $2, $3)', [
      brainId,
      'ses_c3',
      id,
    ])
    const out = await record(asAccount(w, cur.id), [
      fact(id, compile, 'used', 'test:c1'),
      fact(id, sleep, 'unused', 'test:c2'),
      fact(id, own, 'useful', 'test:c3'),
    ])
    assert.deepEqual(
      out.map((o) => [o.status, o.reason]),
      [
        ['no_evidence', 'maintenance session'],
        ['no_evidence', 'maintenance session'],
        ['no_evidence', 'written in this session'],
      ],
    )
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '1.00', a: '1.00', e: '1.00', u: 0, m: 0 })
  })

  it('misleading: +1 against, of error, with its note redacted; once per key and item, once per account, item and day', async () => {
    const id = await entry('Wrong')
    const s1 = await session(w, { id: 'ses_m1', brainId, accountId: cur.id, at: w.clock() })
    const s2 = await session(w, { id: 'ses_m2', brainId, accountId: cur.id, at: w.clock() })
    const ctx = asAccount(w, cur.id)
    const first = await record(ctx, [fact(id, s1, 'misleading', 'rate:ses_m1', `It is wrong, ${LEAK}`)])
    assert.equal(first[0]?.status, 'counted')
    const again = await record(ctx, [fact(id, s1, 'misleading', 'rate:ses_m1:2', 'Again.')])
    assert.deepEqual(
      again.map((o) => [o.status, o.reason]),
      [['rejected', 'already rated in this session']],
    )
    const sameDay = await record(ctx, [fact(id, s2, 'misleading', 'rate:ses_m2', 'Other session, same day.')])
    assert.deepEqual(
      sameDay.map((o) => [o.status, o.reason]),
      [['no_evidence', 'already counted today']],
    )
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '1.00', a: '2.00', e: '2.00', u: 0, m: 1 })
    const note = await w.db.one<{ note: string; error: boolean }>(
      'SELECT note, error FROM evidence WHERE item_id = $1',
      [id],
    )
    assert.ok(note?.error)
    assert.ok(!note?.note.includes(LEAK) && /\[redacted secret\]/.test(String(note?.note)))
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('a near duplicate reinforces once per account, item and day', async () => {
    const id = await entry('Again and again')
    const s = await session(w, { id: 'ses_n1', brainId, accountId: cur.id, at: w.clock() })
    await record(asAccount(w, cur.id), [
      fact(id, s, 'reinforced', 'reinforce:1'),
      fact(id, s, 'reinforced', 'reinforce:2'),
    ])
    assert.equal((await counts(w, id))?.f, '2.00')
  })

  it('H2 (round 1): a run that crosses midnight is one key: four steps that use the item add 0.5 once', async () => {
    const id = await entry('Midnight')
    w.now = new Date('2026-10-29T23:50:00Z')
    const svc = await w.service('Fab')
    const steps = []
    for (const n of [1, 2, 3, 4]) {
      steps.push(
        await session(w, {
          id: `ses_run${n}`,
          brainId,
          accountId: svc.id,
          at: w.clock(),
          evidenceKey: 'run:r1',
        }),
      )
      w.advance(10 * 60_000)
    }
    // The last two opened after midnight.
    assert.ok(w.clock().toISOString().startsWith('2026-10-30'))
    for (const [i, s] of steps.entries())
      await record(asAccount(w, svc.id), [fact(id, s, 'used', `close:${s.id}:${i}`)])
    assert.deepEqual({ ...(await counts(w, id)) }, { f: '1.50', a: '1.00', e: '1.00', u: 1, m: 0 })
    const days = await w.db.query('SELECT DISTINCT day::text FROM evidence WHERE item_id = $1', [id])
    // The facts were recorded after midnight: the real day of the fact (review round 1, E1), and the run's guard keeps
    // it at one contribution.
    assert.deepEqual(
      days.map((d) => d.day),
      ['2026-10-30'],
    )
    // «unused» of one step retracted by the use of another, the same day of the run.
    const id2 = await entry('Midnight two')
    await record(asAccount(w, svc.id), [fact(id2, steps[0] as never, 'unused', 'close:a')])
    await record(asAccount(w, svc.id), [fact(id2, steps[3] as never, 'used', 'close:b')])
    assert.deepEqual({ ...(await counts(w, id2)) }, { f: '1.50', a: '1.00', e: '1.00', u: 1, m: 0 })
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('recount says where a count and its register part, and fixes nothing', async () => {
    const id = await entry('Tampered')
    const s = await session(w, { id: 'ses_x1', brainId, accountId: cur.id, at: w.clock() })
    await record(asAccount(w, cur.id), [fact(id, s, 'used', 'test:x1')])
    await w.db.query('UPDATE entries SET ev_for = 5 WHERE id = $1', [id])
    assert.deepEqual(await recount(w.db, brainId), [
      { itemId: id, field: 'ev_for', stored: '5.00', ledger: '1.50' },
    ])
    assert.equal((await counts(w, id))?.f, '5.00', 'detected, not repaired')
    await w.db.query('UPDATE entries SET ev_for = 1.5 WHERE id = $1', [id])
    // H3: a line no slot explains (a second use the same day) is found too.
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, cause, at)
       VALUES ($1, 'entry', $2, 'used', 'for', 0.5, 'ses_x1', $3, '2026-10-29', 'rogue', now())`,
      [brainId, id, cur.id],
    )
    await w.db.query('UPDATE entries SET ev_for = 2, ev_used = 2 WHERE id = $1', [id])
    const diffs = await recount(w.db, brainId)
    assert.deepEqual(
      diffs.map((d) => d.field),
      ['slot:use', 'guard:use'],
    )
    assert.equal(diffs[0]?.itemId, id)
  })
})
