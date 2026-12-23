// Review round 2 of spec learning-memory tranche 2 (G1–G6): each finding as the request that showed it.
//   G1 a near-duplicate save absorbed from another account declares its own use;
//   G2 one rating per session and item whether given by mem_rate or at close; a misleading mark at close checks shown;
//   G3 rejected ids are never stored raw (receipts kept for retries are redacted);
//   G4 a summary with lessons by someone who does not own the session sends nothing to the meaning provider;
//   G5 purging an entry empties misleading notes anywhere in the brain that quote it;
//   G6 an item the session reinforced (an absorbed lesson) is not unused at its close.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Json = Record<string, unknown>

describe('review round 2 (spec learning-memory C2, C4, C5, rules 1 and 2)', { skip: skipPg }, () => {
  let w: World
  let test: FakeProvider
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let admin: { id: string; key: string }
  const save = async (key: string, body: Json) => {
    const r = await w.call(key, 'POST', '/v1/brains/r2/entries', body)
    assert.equal(r.status, 201, r.text)
    return r.body.receipt as { entryId: string; used?: Json[]; reason?: string }
  }
  const open = async (key: string) =>
    ((await w.call(key, 'POST', '/v1/brains/r2/sessions', { purpose: 'w' })).body.session as { id: string })
      .id
  const show = (key: string, s: string, id: string) => w.call(key, 'GET', `/v1/entries/${id}?session=${s}`)
  const forOf = async (id: string) =>
    String((await w.db.one('SELECT ev_for::text AS f FROM entries WHERE id = $1', [id]))?.f)

  before(async () => {
    test = fakeProvider('test', 'fake-1')
    w = await world({ meaning: { test } })
    cur = await w.person('Cora')
    con = await w.person('Cole')
    admin = await w.person('Ada', { isAdmin: true })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'r2', purpose: 'Round 2.' })
    await w.member('r2', con.id, 'contributor')
    w.advance(DAY)
  })
  after(async () => w.close())

  it('G1: Cora saves L declaring x; the next day Cole, shown x, saves the same L declaring x: x gets his +0.5 too', async () => {
    const x = (await save(cur.key, { type: 'fact', title: 'Gate', content: 'The gate opens at nine.' }))
      .entryId
    w.advance(DAY)
    const s1 = await open(cur.key)
    await show(cur.key, s1, x)
    const l = await save(cur.key, {
      type: 'learning',
      title: 'Early',
      content: 'Come before nine.',
      sessionId: s1,
      used: [x],
    })
    assert.equal(l.used?.[0]?.status, 'counted')
    assert.equal(await forOf(x), '1.50')
    w.advance(DAY)
    const s2 = await open(con.key)
    await show(con.key, s2, x)
    const again = await save(con.key, {
      type: 'learning',
      title: 'Early',
      content: 'Come before nine.',
      sessionId: s2,
      used: [x],
    })
    assert.equal(again.reason, 'near-duplicate')
    assert.equal(again.used?.[0]?.status, 'counted')
    assert.equal(await forOf(x), '2.00')
  })

  it('G2: rated useful, then marked misleading at close → already rated; a misleading mark of what was not shown → not shown', async () => {
    const y = (await save(cur.key, { type: 'fact', title: 'Yard', content: 'The yard closes at six.' }))
      .entryId
    const z = (await save(cur.key, { type: 'fact', title: 'Zone', content: 'The zone is blue.' })).entryId
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, y)
    assert.equal(
      (await w.call(con.key, 'POST', '/v1/brains/r2/ratings', { item: y, verdict: 'useful', session: s }))
        .status,
      201,
    )
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      misleading: [
        { id: y, note: 'Changed my mind.' },
        { id: z, note: 'Never saw it.' },
      ],
    })
    assert.equal(r.status, 201, r.text)
    const mis = (r.body.closed as { misleading: Json[] }).misleading
    assert.deepEqual(mis, [
      { id: y, status: 'rejected', reason: 'already rated in this session' },
      { id: z, status: 'rejected', reason: 'not shown in this session' },
    ])
    const c = await w.db.one<{ m: number }>('SELECT ev_misleading AS m FROM entries WHERE id = $1', [y])
    assert.equal(c?.m, 0)
  })

  it('G3: an id that looks like a secret, declared or marked and rejected, is redacted in the answer and in the stored retry', async () => {
    const secret = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
    const s = await open(con.key)
    const r = await w.call(con.key, 'POST', '/v1/brains/r2/entries', {
      type: 'note',
      title: 'With a bad id',
      content: 'Declares a secret by mistake.',
      sessionId: s,
      used: [secret],
      requestKey: 'g3-save',
    })
    assert.equal(r.status, 201, r.text)
    assert.ok(!r.text.includes(secret), r.text)
    const c = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      used: [secret],
      misleading: [{ id: secret, note: 'x' }],
      requestKey: 'g3-close',
    })
    assert.equal(c.status, 201, c.text)
    assert.ok(!c.text.includes(secret), c.text)
    const stored = await w.db.query<{ receipt: unknown }>('SELECT receipt FROM request_keys')
    assert.ok(!JSON.stringify(stored).includes(secret))
  })

  it('G4: a summary with lessons by someone who does not own the session: the same 404, and nothing sent to the provider', async () => {
    const on = await w.callWeb(await w.web(admin.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
    const s = await open(cur.key)
    const before = test.sent.length
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Not mine.',
      learnings: [{ title: 'Leak', content: 'This lesson must not reach the provider.' }],
    })
    const none = await w.call(con.key, 'POST', '/v1/sessions/ses_000000000000/summary', { content: 'x' })
    assert.equal(r.status, 404, r.text)
    assert.equal(r.text, none.text)
    assert.equal(test.sent.length, before)
    await w.call(cur.key, 'POST', `/v1/sessions/${s}/end`)
  })

  it('G5: purging an entry empties misleading notes anywhere in the brain that quote its text', async () => {
    const p = (await save(cur.key, { type: 'fact', title: 'Phone', content: 'Call Lucía at 600 111 222.' }))
      .entryId
    const q = (await save(cur.key, { type: 'fact', title: 'Other', content: 'Another fact.' })).entryId
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, q)
    const r = await w.call(con.key, 'POST', '/v1/brains/r2/ratings', {
      item: q,
      verdict: 'misleading',
      note: 'It said Call Lucía at 600 111 222. instead.',
      session: s,
    })
    assert.equal(r.status, 201, r.text)
    assert.equal(
      (await w.call(admin.key, 'POST', `/v1/entries/${p}/purge`, { reason: 'personal data' })).status,
      200,
    )
    const notes = await w.db.query<{ note: string }>(
      "SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'",
      [q],
    )
    assert.deepEqual(notes, [{ note: '' }])
  })

  it('G6: a lesson absorbed by an entry the session was shown reinforces it, and it is not unused at the close', async () => {
    const k = (await save(cur.key, { type: 'learning', title: 'Keys', content: 'Rotate keys monthly.' }))
      .entryId
    const other = (await save(cur.key, { type: 'fact', title: 'Kettle', content: 'The kettle is new.' }))
      .entryId
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, k)
    await show(con.key, s, other)
    const c = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      learnings: [{ title: 'Keys', content: 'Rotate keys monthly.' }],
      used: [],
    })
    assert.equal(c.status, 201, c.text)
    const closed = c.body.closed as { learnings: Json[]; unused: number }
    assert.equal(closed.learnings[0]?.status, 'absorbed')
    assert.equal(closed.unused, 1)
    const a = await w.db.one<{ a: string }>('SELECT ev_against::text AS a FROM entries WHERE id = $1', [k])
    assert.equal(a?.a, '1.00')
    const snap = await w.db.one<{ used: boolean }>(
      'SELECT used FROM session_items WHERE session_id = $1 AND item_id = $2',
      [s, k],
    )
    assert.equal(snap?.used, true)
  })
})
