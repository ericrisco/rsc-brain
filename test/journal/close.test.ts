// Spec learning-memory B3, C2 (plan §11.2.7, T023; CA-B11, B12, C3, C4, C5, C6, C15, C22; H1, H2): a session closes with
// its summary, the lessons it takes, what it used and what misled it. One transaction, partial acceptance: what is wrong
// is rejected with its reason and the rest stays. Only a close that brings "used" (even empty) subtracts, and only from
// what the session was shown; served but not shown never; a session that closes itself never. The snapshot of what the
// session was shown is kept for Memory health.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { closeIdle } from '../../src/domain/sessions.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Closed = {
  declared: boolean
  summary: string
  learnings: { index: number; status: string; entryId?: string; reason?: string }[]
  used: { id: string; status: string; reason?: string }[]
  misleading: { id: string; status: string; reason?: string }[]
  unused: number
}

describe('closing a session with its declaration (spec learning-memory B3)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let svc: { id: string; key: string }
  let brainId: string
  const ids: Record<string, string> = {}

  const save = async (name: string, body: Record<string, unknown>) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/cl/entries', body)
    assert.equal(r.status, 201, r.text)
    ids[name] = (r.body.receipt as { entryId: string }).entryId
  }
  const counts = async (name: string) =>
    (await w.db.one('SELECT ev_for::text AS f, ev_against::text AS a FROM entries WHERE id = $1', [
      ids[name],
    ])) as { f: string; a: string }
  const open = async (key = con.key) => {
    const s = await w.call(key, 'POST', '/v1/brains/cl/sessions', { purpose: 'work' })
    assert.equal(s.status, 201, s.text)
    return (s.body.session as { id: string }).id
  }
  const close = async (sid: string, body: Record<string, unknown>, key = con.key) => {
    const r = await w.call(key, 'POST', `/v1/sessions/${sid}/summary`, {
      content: 'Done for today.',
      ...body,
    })
    assert.equal(r.status, 201, r.text)
    return r.body as { receipt: { entryId: string }; closed: Closed }
  }
  const read = (name: string, key = con.key) => w.call(key, 'GET', `/v1/entries/${ids[name]}`)

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'cl', purpose: 'Closing.' })
    await w.member('cl', con.id, 'contributor')
    await w.member('cl', svc.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'cl'"))?.id)
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
      await save(n, { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` })
    await save('big', { type: 'note', title: 'Big', content: `Long. ${'Filler words here. '.repeat(400)}` })
  })
  after(async () => w.close())

  it('CA-B11: summary, two lessons, three used and one misleading with a note: the answer lists each', async () => {
    const sid = await open()
    for (const n of ['a', 'b', 'c', 'd']) await read(n)
    const r = await close(sid, {
      learnings: [
        { title: 'Warm the cache', content: 'Osprey is slow until warm.' },
        { type: 'decision', title: 'Ship on Tuesdays', content: 'Heron ships on Tuesdays.' },
      ],
      used: [ids.a, ids.b, ids.c],
      misleading: [{ id: ids.d, note: 'It changed last week.' }],
    })
    assert.equal(r.closed.declared, true)
    assert.equal(r.closed.summary, r.receipt.entryId)
    assert.deepEqual(
      r.closed.learnings.map((l) => [l.index, l.status]),
      [
        [0, 'saved'],
        [1, 'saved'],
      ],
    )
    assert.deepEqual(
      r.closed.used.map((u) => u.status),
      ['counted', 'counted', 'counted'],
    )
    assert.deepEqual(r.closed.misleading, [{ id: ids.d, status: 'counted' }])
    assert.equal(r.closed.unused, 0)
    assert.equal((await counts('a')).f, '1.50')
    assert.deepEqual({ ...(await counts('d')) }, { f: '1.00', a: '2.00' })
    const lesson = await w.db.one('SELECT type FROM entries WHERE id = $1', [r.closed.learnings[0]?.entryId])
    assert.equal(lesson?.type, 'learning')
    const s = await w.db.one('SELECT status, declared FROM sessions WHERE id = $1', [sid])
    assert.deepEqual({ ...s }, { status: 'closed', declared: true })
    const snap = await w.db.query(
      'SELECT item_id, item_type, via, origin, used FROM session_items WHERE session_id = $1 ORDER BY item_id',
      [sid],
    )
    assert.equal(snap.length, 4)
    assert.deepEqual(
      Object.fromEntries(
        snap.map((x) => [Object.entries(ids).find(([, v]) => v === x.item_id)?.[0], x.used]),
      ),
      { a: true, b: true, c: true, d: false },
    )
    assert.ok(snap.every((x) => x.via === 'direct' && x.origin === 'entry' && x.item_type === 'fact'))
  })

  it('CA-B12: an id not shown is rejected with its reason; a lesson that is wrong too; the rest is accepted', async () => {
    w.advance(DAY)
    const sid = await open()
    await read('a')
    const r = await close(sid, {
      learnings: [
        { title: '', content: 'No title.' },
        { type: 'correction', title: 'Not mine', content: 'Only people correct.' },
        { title: 'Fine', content: 'A fine lesson.' },
      ],
      used: [ids.a, ids.e],
      misleading: [{ id: ids.a, note: '' }],
    })
    assert.deepEqual(
      r.closed.learnings.map((l) => l.status),
      ['rejected', 'rejected', 'saved'],
    )
    assert.deepEqual(r.closed.used, [
      { id: ids.a, status: 'counted' },
      { id: ids.e, status: 'rejected', reason: 'not shown in this session' },
    ])
    assert.deepEqual(r.closed.misleading, [{ id: ids.a, status: 'rejected', reason: 'a note is required' }])
  })

  it('CA-C4, C5: «used» empty subtracts 0.25 from what was shown and not used; served but not shown, nothing; summary only, nothing', async () => {
    w.advance(DAY)
    const sid = await open()
    const ctx = await w.call(con.key, 'GET', `/v1/brains/cl/context?max=4000&session=${sid}`)
    assert.ok(((ctx.body.omitted as Record<string, number>)['recent entries'] ?? 0) >= 1)
    const before = { e: await counts('e'), big: await counts('big') }
    const r = await close(sid, { used: [] })
    assert.ok(r.closed.unused > 0)
    assert.equal(Number((await counts('e')).a) - Number(before.e.a), 0.25)
    assert.deepEqual(await counts('big'), before.big, 'served, not shown: no change')
    // Summary only: declared false, nothing moves.
    w.advance(DAY)
    const s2 = await open()
    await read('f')
    const f = await counts('f')
    const r2 = await close(s2, {})
    assert.equal(r2.closed.declared, false)
    assert.deepEqual(await counts('f'), f)
    assert.equal(
      (await w.db.one('SELECT count(*)::int AS n FROM session_items WHERE session_id = $1', [s2]))?.n,
      0,
    )
  })

  it('CA-C6: a session that closes itself after 24 hours subtracts nothing', async () => {
    w.advance(DAY)
    const sid = await open()
    await read('g')
    const g = await counts('g')
    w.advance(DAY + 60_000)
    await closeIdle(w.db, w.clock())
    assert.equal(
      (await w.db.one('SELECT status FROM sessions WHERE id = $1', [sid]))?.status,
      'closed_no_summary',
    )
    assert.deepEqual(await counts('g'), g)
  })

  it('CA-C22: five sessions of one account in a day: unused in all is 0.25 once; unused twice then used is 0.5 for and nothing against', async () => {
    w.advance(DAY)
    const b = await counts('b')
    for (let i = 0; i < 5; i++) {
      const sid = await open()
      await read('b')
      await close(sid, { used: [] })
    }
    assert.deepEqual({ ...(await counts('b')) }, { f: b.f, a: (Number(b.a) + 0.25).toFixed(2) })
    w.advance(DAY)
    const c = await counts('c')
    for (const usedIt of [false, false, true]) {
      const sid = await open()
      await read('c')
      await close(sid, { used: usedIt ? [ids.c] : [] })
    }
    assert.deepEqual({ ...(await counts('c')) }, { f: (Number(c.f) + 0.5).toFixed(2), a: c.a })
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('CA-C15: a retry of the close with the same request key answers the same and adds no fact', async () => {
    w.advance(DAY)
    const sid = await open()
    await read('a')
    const body = {
      content: 'Retried close.',
      used: [ids.a],
      requestKey: 'close-1',
      learnings: [{ title: 'Once', content: 'Only once.' }],
    }
    const one = await w.call(con.key, 'POST', `/v1/sessions/${sid}/summary`, body)
    const lines = (await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM evidence'))?.n
    const two = await w.call(con.key, 'POST', `/v1/sessions/${sid}/summary`, body)
    assert.equal(two.status, 201, two.text)
    assert.deepEqual(two.body, one.body)
    assert.equal((await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM evidence'))?.n, lines)
  })

  it('H1: two runs at once: the close of one subtracts only what it was shown', async () => {
    w.advance(DAY)
    const step = async (run: string) => {
      const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
        writeBrain: 'cl',
        ref: run,
        ttlMinutes: 60,
        run,
      })
      const key = k.body.key as { id: string; secret: string }
      const s = await w.call(svc.key, 'POST', '/v1/brains/cl/sessions', { forKey: key.id })
      return { secret: key.secret, id: (s.body.session as { id: string }).id }
    }
    const r1 = await step('h1-r1')
    const r2 = await step('h1-r2')
    await w.call(r1.secret, 'GET', `/v1/entries/${ids.e}`)
    await w.call(r2.secret, 'GET', `/v1/entries/${ids.f}`)
    const f = await counts('f')
    const out = await close(r1.id, { used: [] }, svc.key)
    assert.equal(out.closed.unused, 1)
    assert.deepEqual(await counts('f'), f, 'what the other run saw is untouched')
  })

  it('H2: a run across midnight: «unused» of the first step is retracted by the use of the next, after midnight', async () => {
    w.now = new Date(Math.ceil(w.clock().getTime() / DAY) * DAY + DAY - 10 * 60_000)
    const step = async () => {
      const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
        writeBrain: 'cl',
        ref: 'mid',
        ttlMinutes: 60,
        run: 'h2-r1',
      })
      const key = k.body.key as { id: string; secret: string }
      const s = await w.call(svc.key, 'POST', '/v1/brains/cl/sessions', { forKey: key.id })
      return { secret: key.secret, id: (s.body.session as { id: string }).id }
    }
    const g = await counts('g')
    const s1 = await step()
    await w.call(s1.secret, 'GET', `/v1/entries/${ids.g}`)
    await close(s1.id, { used: [] }, svc.key)
    w.advance(20 * 60_000)
    const s2 = await step()
    await w.call(s2.secret, 'GET', `/v1/entries/${ids.g}`)
    await close(s2.id, { used: [ids.g] }, svc.key)
    assert.deepEqual({ ...(await counts('g')) }, { f: (Number(g.f) + 0.5).toFixed(2), a: g.a })
    assert.deepEqual(await recount(w.db, brainId), [])
  })
})
