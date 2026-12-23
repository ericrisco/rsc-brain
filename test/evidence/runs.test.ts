// Spec learning-memory C2, «Sesión» (plan §11.2.2, T020; CA-C23 on Brain's side, C13 base): a short key says which run of
// its service it belongs to and what kind of work it does; the session opened for it carries both, and its evidence key
// is the run, so four steps of one run are one session for the evidence. A key without a run is its own session.
// Compiling and Sleep give nothing. Each session lists what it wrote (entries, and pages written through its key).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recordFacts } from '../../src/domain/evidence.ts'
import { evidenceSessionOf } from '../../src/domain/sessions.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

describe('runs, kinds of work and what a session wrote (spec learning-memory C2)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let svc: { id: string; key: string }
  let brainId: string
  let item: string

  const mint = async (body: Record<string, unknown>) => {
    const r = await w.call(svc.key, 'POST', '/v1/keys/short', { writeBrain: 'rn', ttlMinutes: 60, ...body })
    return r
  }
  const step = async (n: number, extra: Record<string, unknown>) => {
    const k = await mint({ ref: `run r1 step ${n}`, ...extra })
    assert.equal(k.status, 201, k.text)
    const key = k.body.key as { id: string; secret: string }
    const s = await w.call(svc.key, 'POST', '/v1/brains/rn/sessions', { forKey: key.id })
    assert.equal(s.status, 201, s.text)
    return { key, session: s.body.session as { id: string; work: string; evidenceKey: string } }
  }
  // A declaration of use by a step, through the one door, as the routes of T021 will do it.
  const use = async (secret: string, sessionId: string, cause: string) => {
    const who = await principalOfKey(w, secret)
    const ctx = { db: w.db, clock: w.clock, who, tz: 'UTC' }
    return w.db.tx(async (tx) => {
      const s = await evidenceSessionOf(tx, { ...ctx, db: tx }, brainId, sessionId)
      return recordFacts(tx, { ...ctx, db: tx }, [
        { brainId, kind: 'entry', itemId: item, fact: 'used', session: s, cause },
      ])
    })
  }
  const forOf = async () =>
    (await w.db.one<{ f: string }>('SELECT ev_for::text AS f FROM entries WHERE id = $1', [item]))?.f

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'rn', purpose: 'Runs.' })
    await w.member('rn', svc.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'rn'"))?.id)
    const r = await w.call(cur.key, 'POST', '/v1/brains/rn/entries', {
      type: 'fact',
      title: 'Used item',
      content: 'A fact.',
    })
    item = (r.body.receipt as { entryId: string }).entryId
  })
  after(async () => w.close())

  it('a short key takes a run and a kind of work, checked; the run is redacted', async () => {
    const leak = `ghp_${'a1B2'.repeat(9)}`
    const k = await mint({ ref: 'x', run: `r ${leak}`, work: 'compile' })
    assert.equal(k.status, 201, k.text)
    const row = await w.db.one('SELECT run_ref, work FROM credentials WHERE id = $1', [
      (k.body.key as { id: string }).id,
    ])
    assert.equal(row?.work, 'compile')
    assert.ok(!String(row?.run_ref).includes(leak))
    assert.equal((await mint({ ref: 'x', work: 'play' })).status, 400)
    assert.equal((await mint({ ref: 'x', run: '' })).status, 400)
    assert.equal((await mint({ ref: 'x', run: 'r'.repeat(201) })).status, 400)
    const plain = await mint({ ref: 'x' })
    const p = await w.db.one('SELECT run_ref, work FROM credentials WHERE id = $1', [
      (plain.body.key as { id: string }).id,
    ])
    assert.deepEqual({ ...p }, { run_ref: null, work: 'task' })
  })

  it('CA-C23: four steps of one run are one evidence key; declaring the same item in all four adds 0.5 once', async () => {
    const before = await forOf()
    const steps = []
    for (const n of [1, 2, 3, 4]) steps.push(await step(n, { run: 'r1' }))
    for (const s of steps) {
      assert.equal(s.session.evidenceKey, `run:${svc.id}:r1`)
      assert.equal(s.session.work, 'task')
    }
    for (const [i, s] of steps.entries()) await use(s.key.secret, s.session.id, `close:${s.session.id}:${i}`)
    assert.equal(Number(await forOf()) - Number(before), 0.5)
  })

  it('a key without a run: each step is its own session (an older Factory)', async () => {
    const sessions = []
    for (const n of [5, 6]) sessions.push(await step(n, {}))
    assert.deepEqual(
      sessions.map((s) => s.session.evidenceKey),
      sessions.map((s) => s.session.id),
    )
  })

  it('a compiler step gives no evidence', async () => {
    const s = await step(7, { run: 'r2', work: 'compile' })
    assert.equal(s.session.work, 'compile')
    const out = await use(s.key.secret, s.session.id, 'close:c')
    assert.deepEqual(
      out.map((o) => [o.status, o.reason]),
      [['no_evidence', 'maintenance session']],
    )
  })

  it('the key says the work of its session, not the request: one of compiling gives nothing though it says «task»', async () => {
    const k = await mint({ ref: 'c 1', run: 'r9', work: 'compile' })
    const own = await w.call((k.body.key as { secret: string }).secret, 'POST', '/v1/brains/rn/sessions', {
      purpose: 'x',
      work: 'task',
    })
    assert.equal((own.body.session as { work: string }).work, 'compile', own.text)
    const k2 = await mint({ ref: 'c 2', run: 'r9', work: 'compile' })
    const opened = await w.call(svc.key, 'POST', '/v1/brains/rn/sessions', {
      forKey: (k2.body.key as { id: string }).id,
      work: 'task',
    })
    assert.equal((opened.body.session as { work: string }).work, 'compile', opened.text)
  })

  it('a session of one’s own may say its work; an implicit session of a short key takes its run and work', async () => {
    const s = await w.call(cur.key, 'POST', '/v1/brains/rn/sessions', { purpose: 'tidy', work: 'sleep' })
    assert.equal(s.status, 201, s.text)
    assert.equal((s.body.session as { work: string }).work, 'sleep')
    assert.equal((await w.call(cur.key, 'POST', '/v1/brains/rn/sessions', { work: 'nap' })).status, 400)
    const k = await mint({ ref: 'run r3 step 1', run: 'r3', work: 'task' })
    const key = k.body.key as { secret: string }
    const e = await w.call(key.secret, 'POST', '/v1/brains/rn/entries', {
      type: 'step',
      title: 'Did it',
      content: 'Done.',
    })
    assert.equal(e.status, 201, e.text)
    const row = await w.db.one(
      'SELECT s.evidence_key, s.work, s.run_ref FROM entries e JOIN sessions s ON s.id = e.session_id WHERE e.id = $1',
      [(e.body.receipt as { entryId: string }).entryId],
    )
    assert.deepEqual({ ...row }, { evidence_key: `run:${svc.id}:r3`, work: 'task', run_ref: 'r3' })
  })

  it('C13: what a session writes is listed under its evidence key — entries saved, and pages written through its key', async () => {
    const s = await step(8, { run: 'r4' })
    const e = await w.call(s.key.secret, 'POST', '/v1/brains/rn/entries', {
      type: 'step',
      title: 'Wrote',
      content: 'Wrote it.',
    })
    const entryId = (e.body.receipt as { entryId: string }).entryId
    const p = await w.call(s.key.secret, 'POST', '/v1/brains/rn/proposals', {
      title: 'A page',
      ops: [
        {
          op: 'create',
          address: 'from-run',
          type: 'topic',
          title: 'From the run',
          summary: '',
          body: 'Body.',
          sources: [{ entryId }],
          reason: 'Run.',
        },
      ],
    })
    assert.equal(p.status, 201, p.text)
    const pageId = String((await w.db.one("SELECT id FROM pages WHERE address = 'from-run'"))?.id)
    const listed = await w.db.query(
      'SELECT item_id FROM session_writes WHERE evidence_key = $1 ORDER BY item_id',
      [`run:${svc.id}:r4`],
    )
    assert.deepEqual(listed.map((r) => r.item_id).sort(), [entryId, pageId].sort())
    // And so the run gives no evidence to what it wrote, from any of its steps.
    const other = await step(9, { run: 'r4' })
    const who = await principalOfKey(w, other.key.secret)
    const ctx = { db: w.db, clock: w.clock, who, tz: 'UTC' }
    const out = await w.db.tx(async (tx) => {
      const es = await evidenceSessionOf(tx, { ...ctx, db: tx }, brainId, other.session.id)
      return recordFacts(tx, { ...ctx, db: tx }, [
        { brainId, kind: 'page', itemId: pageId, fact: 'used', session: es, cause: 'x' },
      ])
    })
    assert.deepEqual(
      out.map((o) => o.reason),
      ['written in this session'],
    )
  })

  it('evidenceSessionOf: the session named, or the one the key writes in; someone else’s answers as missing', async () => {
    const s = await w.call(cur.key, 'POST', '/v1/brains/rn/sessions', { purpose: 'mine' })
    const sid = (s.body.session as { id: string }).id
    const mine = await principalOfKey(w, cur.key)
    const got = await w.db.tx((tx) =>
      evidenceSessionOf(tx, { db: tx, clock: w.clock, who: mine, tz: 'UTC' }, brainId, sid),
    )
    assert.deepEqual(
      { id: got.id, evidenceKey: got.evidenceKey, work: got.work, closedAt: got.closedAt },
      { id: sid, evidenceKey: sid, work: 'task', closedAt: null },
    )
    const svcWho = await principalOfKey(w, svc.key)
    await assert.rejects(
      w.db.tx((tx) =>
        evidenceSessionOf(tx, { db: tx, clock: w.clock, who: svcWho, tz: 'UTC' }, brainId, sid),
      ),
      /session/,
    )
  })
})
