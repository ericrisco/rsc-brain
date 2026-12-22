// Review round 2 of spec learning-memory tranche 2 (surviving mutants): each test pins one edge a reviewer could change
// without any test failing — recount, the slot invariant, renewal by rating, what counts as shown before a session,
// the snapshot, purging, retries, lapsed entries, runs, the close answer and the normalised key.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { nearNormalize } from '../../src/domain/near.ts'
import { counted } from '../../src/domain/shown.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Json = Record<string, unknown>

describe('the normalised key, literally (review round 2)', () => {
  it('a letter with its accent apart is the same letter; one of another width or a circled number is not', () => {
    assert.equal(nearNormalize('Cafe\u0301'), 'café')
    assert.notEqual(nearNormalize('Ｒｅｌｅａｓｅ ①'), 'release 1')
  })
  it('digits of any system stay as written, and versions whole', () => {
    assert.equal(nearNormalize('Port ٧٠٧١, version ١.٢.'), 'port ٧٠٧١, version ١.٢')
  })
})

describe('surviving mutants of round 2', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let admin: { id: string; key: string }
  let svc: { id: string; key: string }
  let brainId: string
  const save = async (key: string, body: Json) => {
    const r = await w.call(key, 'POST', '/v1/brains/mu/entries', body)
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const open = async (key: string, body: Json = {}) => {
    const r = await w.call(key, 'POST', '/v1/brains/mu/sessions', { purpose: 'w', ...body })
    assert.equal(r.status, 201, r.text)
    return (r.body.session as { id: string }).id
  }
  const show = (key: string, s: string, id: string) => w.call(key, 'GET', `/v1/entries/${id}?session=${s}`)
  const fact = async (n: string) =>
    save(cur.key, { type: 'fact', title: `Fact ${n}`, content: `The fact ${n} holds.` })

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    admin = await w.person('Ada', { isAdmin: true })
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'mu', purpose: 'Mutants.' })
    await w.member('mu', con.id, 'contributor')
    await w.member('mu', svc.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'mu'"))?.id)
    w.advance(DAY)
  })
  after(async () => w.close())

  it('recount reports a tampered «against»', async () => {
    const x = await fact('against')
    await w.db.query('UPDATE entries SET ev_against = ev_against + 1 WHERE id = $1', [x])
    assert.ok((await recount(w.db, brainId)).some((d) => d.itemId === x && d.field === 'ev_against'))
    await w.db.query('UPDATE entries SET ev_against = ev_against - 1 WHERE id = $1', [x])
  })

  it('recount reports a used slot and a used guard that have no line at all (from both sides of the join)', async () => {
    const x = await fact('ghost')
    await w.db.query(
      "INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state) VALUES ($1, $2, '2026-11-01', 'use', $3, 'used')",
      [con.id, x, brainId],
    )
    await w.db.query(
      "INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state) VALUES ('ses_ghost', $1, 'use', $2, 'used')",
      [x, brainId],
    )
    const fields = (await recount(w.db, brainId))
      .filter((d) => d.itemId === x)
      .map((d) => d.field)
      .sort()
    assert.deepEqual(fields, ['guard:use', 'slot:use'])
    await w.db.query('DELETE FROM evidence_slots WHERE item_id = $1', [x])
    await w.db.query('DELETE FROM evidence_guards WHERE item_id = $1', [x])
  })

  it('recount reports an unused slot whose line weighs 0.50 against', async () => {
    const x = await fact('heavy')
    const day = '2026-11-02'
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, day, cause, at)
       VALUES ($1, 'entry', $2, 'unused', 'against', 0.50, false, 'ses_heavy', $3, $4, 'heavy', now())`,
      [brainId, x, con.id, day],
    )
    await w.db.query(
      "INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state) VALUES ($1, $2, $3, 'use', $4, 'unused')",
      [con.id, x, day, brainId],
    )
    await w.db.query(
      "INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state) VALUES ('ses_heavy', $1, 'use', $2, 'unused')",
      [x, brainId],
    )
    await w.db.query('UPDATE entries SET ev_against = ev_against + 0.50 WHERE id = $1', [x])
    const fields = (await recount(w.db, brainId)).filter((d) => d.itemId === x).map((d) => d.field)
    assert.ok(fields.includes('slot:use'), JSON.stringify(fields))
  })

  it('rating an entry useful renews its expiry', async () => {
    const x = await save(cur.key, { type: 'step', title: 'Deployed', content: 'Deployed the worker.' })
    w.advance(5 * DAY)
    const s = await open(con.key)
    await show(con.key, s, x)
    assert.equal(
      (await w.call(con.key, 'POST', '/v1/brains/mu/ratings', { item: x, verdict: 'useful', session: s }))
        .status,
      201,
    )
    const l = await w.db.one<{ l: Date }>('SELECT lapse_from AS l FROM entries WHERE id = $1', [x])
    assert.equal(l?.l.getTime(), w.clock().getTime())
  })

  it('before a session opens, only contexts count: a search with no session by the same person does not', async () => {
    const x = await fact('searched')
    w.advance(DAY)
    const hook = await w.token(cur.id)
    const r = await w.call(hook, 'GET', '/v1/search?q=searched&brains=mu')
    assert.equal(r.status, 200, r.text)
    const line = await w.db.one<{ s: string | null }>(
      "SELECT session_id AS s FROM trail WHERE kind = 'search' ORDER BY id DESC LIMIT 1",
    )
    assert.equal(line?.s, null)
    w.advance(60_000)
    const s = await open(cur.key)
    assert.ok(!(await counted(w.db, s)).some((i) => i.id === x))
    await w.call(cur.key, 'POST', `/v1/sessions/${s}/end`)
  })

  it('the snapshot marks used what was declared at save and what was rated useful; the close answer says how many are unused', async () => {
    const [a, b, c] = [await fact('snap a'), await fact('snap b'), await fact('snap c')]
    w.advance(DAY)
    const s = await open(con.key)
    for (const x of [a, b, c]) await show(con.key, s, x)
    await save(con.key, { type: 'note', title: 'Used a', content: 'Built on a.', sessionId: s, used: [a] })
    await w.call(con.key, 'POST', '/v1/brains/mu/ratings', { item: b, verdict: 'useful', session: s })
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used: [] })
    assert.equal((r.body.closed as { unused: number }).unused, 1)
    const rows = await w.db.query<{ item_id: string; used: boolean }>(
      'SELECT item_id, used FROM session_items WHERE session_id = $1 ORDER BY item_id',
      [s],
    )
    assert.deepEqual(Object.fromEntries(rows.map((x) => [x.item_id, x.used])), {
      [a]: true,
      [b]: true,
      [c]: false,
    })
  })

  it('used again the same day, it adds nothing and is used in the snapshot of both closes', async () => {
    const x = await fact('twice a day')
    w.advance(DAY)
    for (const status of ['counted', 'no_evidence']) {
      const s = await open(con.key)
      await show(con.key, s, x)
      const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used: [x] })
      assert.equal((r.body.closed as { used: { status: string }[] }).used[0]?.status, status, r.text)
      const row = await w.db.one('SELECT used FROM session_items WHERE session_id = $1 AND item_id = $2', [
        s,
        x,
      ])
      assert.equal(row?.used, true, status)
    }
  })

  it('a note of 900 characters at a close is taken, and kept to 500', async () => {
    const x = await fact('long note')
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, x)
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      misleading: [{ id: x, note: 'n'.repeat(900) }],
    })
    assert.equal(r.status, 201, r.text)
    const line = await w.db.one("SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'", [x])
    assert.equal(line?.note, 'n'.repeat(500))
  })

  it('purging x alone takes x out of the declaration of the entry that used it; that entry keeps its row', async () => {
    const x = await fact('to purge')
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, x)
    const y = await save(con.key, {
      type: 'note',
      title: 'Uses x',
      content: 'Built on x.',
      sessionId: s,
      used: [x],
    })
    assert.equal(
      (await w.call(admin.key, 'POST', `/v1/entries/${x}/purge`, { reason: 'personal data' })).status,
      200,
    )
    const d = await w.db.query<{ used: string[] }>(
      'SELECT used FROM entry_declarations WHERE entry_id = $1',
      [y],
    )
    assert.deepEqual(d, [{ used: [] }])
  })

  it('a rating request key reused for another item → 409 request_key_reused', async () => {
    const [a, b] = [await fact('rk a'), await fact('rk b')]
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, a)
    await show(con.key, s, b)
    assert.equal(
      (
        await w.call(con.key, 'POST', '/v1/brains/mu/ratings', {
          item: a,
          verdict: 'useful',
          session: s,
          requestKey: 'rk',
        })
      ).status,
      201,
    )
    const r = await w.call(con.key, 'POST', '/v1/brains/mu/ratings', {
      item: b,
      verdict: 'useful',
      session: s,
      requestKey: 'rk',
    })
    assert.equal(r.status, 409)
    assert.equal((r.body.error as Json).code, 'request_key_reused')
  })

  it('a rating request key reused with another verdict, note or session → 409 too, each by itself', async () => {
    const other = await open(con.key)
    for (const change of [{ verdict: 'useful' }, { note: 'It is the other way.' }, { session: other }]) {
      const what = Object.keys(change)[0]
      const x = await fact(`rk ${what}`)
      const s = await open(con.key)
      await show(con.key, s, x)
      const first = {
        item: x,
        verdict: 'misleading',
        note: 'It is not so.',
        session: s,
        requestKey: `rk ${what}`,
      }
      const rate = (body: Json) => w.call(con.key, 'POST', '/v1/brains/mu/ratings', body)
      assert.equal((await rate(first)).status, 201)
      assert.equal((await rate(first)).status, 201)
      const r = await rate({ ...first, ...change })
      assert.equal(r.status, 409, what)
      assert.equal((r.body.error as Json).code, 'request_key_reused', what)
    }
  })

  it('a lapsed entry does not absorb the same text: a new entry is written', async () => {
    const old = await save(cur.key, {
      type: 'fact',
      title: 'Lapsing',
      content: 'This holds until tomorrow.',
      expiresAt: new Date(w.clock().getTime() + DAY).toISOString(),
    })
    w.advance(2 * DAY)
    const again = await w.call(cur.key, 'POST', '/v1/brains/mu/entries', {
      type: 'fact',
      title: 'Lapsing',
      content: 'This holds until tomorrow.',
    })
    const r = again.body.receipt as { entryId: string; reason?: string }
    assert.notEqual(r.entryId, old)
    assert.equal(r.reason, undefined)
  })

  it('marked misleading at the close of one step of a run, then rated misleading in a later step of the same run → 409', async () => {
    const x = await fact('run item')
    w.advance(DAY)
    const step = async (n: number) => {
      const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
        writeBrain: 'mu',
        ttlMinutes: 60,
        ref: `r7 s${n}`,
        run: 'r7',
      })
      assert.equal(k.status, 201, k.text)
      const key = k.body.key as { id: string; secret: string }
      const sid = await open(svc.key, { forKey: key.id })
      await show(key.secret, sid, x)
      return { sid, secret: key.secret }
    }
    const s1 = await step(1)
    const c = await w.call(svc.key, 'POST', `/v1/sessions/${s1.sid}/summary`, {
      content: 'Step 1.',
      misleading: [{ id: x, note: 'Wrong.' }],
    })
    assert.equal(((c.body.closed as { misleading: Json[] }).misleading[0] as Json).status, 'counted')
    const s2 = await step(2)
    const r = await w.call(s2.secret, 'POST', '/v1/brains/mu/ratings', {
      item: x,
      verdict: 'misleading',
      note: 'Still wrong.',
      session: s2.sid,
    })
    assert.equal(r.status, 409, r.text)
    assert.equal((r.body.error as Json).code, 'already_rated')
  })
})
