// Spec learning-memory C5, C2 (plan §11.2.6, T024; R4, CA-C11, C12, C20, C21, C24, C26): a key rates an item its
// session was shown as useful or misleading. Checked in this order: a note for «misleading», then shown, then once per
// evidence key. «Useful» is the same fact as «used» (one slot), and a rated item is not «unused» at close.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Err = { error: { code: string; message: string } }

describe('rating a shown item (spec learning-memory C5)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let rea: { id: string; key: string }
  let out: { id: string; key: string }
  const ids: Record<string, string> = {}

  const save = async (body: Record<string, unknown>) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/rt/entries', body)
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const counts = async (id: string) =>
    (await w.db.one<{ f: string; a: string; e: string; m: number }>(
      'SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_misleading AS m FROM entries WHERE id = $1',
      [id],
    )) as { f: string; a: string; e: string; m: number }
  const open = async (key: string) => {
    const s = await w.call(key, 'POST', '/v1/brains/rt/sessions', { purpose: 'work' })
    assert.equal(s.status, 201, s.text)
    return (s.body.session as { id: string }).id
  }
  const show = (key: string, session: string, id: string) =>
    w.call(key, 'GET', `/v1/entries/${id}?session=${session}`)
  const rate = (key: string, body: Record<string, unknown>) =>
    w.call(key, 'POST', '/v1/brains/rt/ratings', body)

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    rea = await w.person('Rita')
    out = await w.person('Otto')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'rt', purpose: 'Ratings.' })
    await w.call(out.key, 'POST', '/v1/brains', { slug: 'other', purpose: 'Not theirs.' })
    await w.member('rt', con.id, 'contributor')
    await w.member('rt', rea.id, 'reader')
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f'])
      ids[n] = await save({ type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` })
    w.advance(2 * DAY)
  })
  after(async () => w.close())

  it('R4: rating a shown item useful counts it once (+0.5); a second rating of it in the session is already_rated', async () => {
    const s = await open(con.key)
    await show(con.key, s, ids.a as string)
    const r = await rate(con.key, { item: ids.a, verdict: 'useful', session: s })
    assert.equal(r.status, 201, r.text)
    assert.deepEqual(r.body, { rated: true, item: ids.a, verdict: 'useful', evidence: 'counted' })
    assert.equal((await counts(ids.a as string)).f, '1.50')
    const again = await rate(con.key, { item: ids.a, verdict: 'misleading', note: 'Wrong.', session: s })
    assert.equal(again.status, 409, again.text)
    assert.equal((again.body as Err).error.code, 'already_rated')
    assert.equal((again.body as Err).error.message, 'already rated in this session')
    assert.deepEqual(await counts(ids.a as string), { f: '1.50', a: '1.00', e: '1.00', m: 0 })
  })

  it('not shown is not_shown, the same whether the item exists or not; misleading without a note is note_required first', async () => {
    const s = await open(con.key)
    for (const item of [ids.b, 'ent_doesnotexist']) {
      const r = await rate(con.key, { item, verdict: 'useful', session: s })
      assert.equal(r.status, 400, r.text)
      assert.equal((r.body as Err).error.code, 'not_shown')
      assert.equal((r.body as Err).error.message, 'not shown in this session')
    }
    // No note, not shown either: the note is asked first, and nothing changes.
    const n = await rate(con.key, { item: ids.b, verdict: 'misleading', session: s })
    assert.equal(n.status, 400, n.text)
    assert.equal((n.body as Err).error.code, 'note_required')
    assert.equal((n.body as Err).error.message, 'a note is required')
    await show(con.key, s, ids.b as string)
    const blank = await rate(con.key, { item: ids.b, verdict: 'misleading', note: '   ', session: s })
    assert.equal((blank.body as Err).error.code, 'note_required')
    assert.deepEqual(await counts(ids.b as string), { f: '1.00', a: '1.00', e: '1.00', m: 0 })
  })

  it('misleading with a note counts one against as an error; a secret in the note is redacted', async () => {
    const s = await open(con.key)
    await show(con.key, s, ids.c as string)
    // Built at run time, so no secret-looking literal sits in the source.
    const secret = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
    const r = await rate(con.key, {
      item: ids.c,
      verdict: 'misleading',
      note: `Old token ${secret} no longer works.`,
      session: s,
    })
    assert.equal(r.status, 201, r.text)
    assert.deepEqual(r.body, { rated: true, item: ids.c, verdict: 'misleading', evidence: 'counted' })
    assert.deepEqual(await counts(ids.c as string), { f: '1.00', a: '2.00', e: '2.00', m: 1 })
    const note = await w.db.one<{ note: string }>(
      "SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'",
      [ids.c],
    )
    assert.ok(!note?.note.includes(secret), note?.note)
  })

  it('CA-C21: used at save and rated useful in the same session add 0.5, not 1', async () => {
    const s = await open(con.key)
    await show(con.key, s, ids.d as string)
    const r = await w.call(con.key, 'POST', '/v1/brains/rt/entries', {
      type: 'fact',
      title: 'Built on d',
      content: 'Something that used fact d.',
      sessionId: s,
      used: [ids.d],
    })
    assert.equal(r.status, 201, r.text)
    const rated = await rate(con.key, { item: ids.d, verdict: 'useful', session: s })
    assert.equal(rated.status, 201, rated.text)
    assert.equal(rated.body.evidence, 'already counted today')
    assert.equal((await counts(ids.d as string)).f, '1.50')
  })

  it('CA-C26: rated useful and not declared used, the close with a declaration does not count it unused', async () => {
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, ids.e as string)
    await show(con.key, s, ids.f as string)
    assert.equal((await rate(con.key, { item: ids.e, verdict: 'useful', session: s })).status, 201)
    const close = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used: [] })
    assert.equal(close.status, 201, close.text)
    assert.equal((close.body.closed as { unused: number }).unused, 1)
    assert.deepEqual(await counts(ids.e as string), { f: '1.50', a: '1.00', e: '1.00', m: 0 })
    assert.equal((await counts(ids.f as string)).a, '1.25')
  })

  it('a retry with the same request key answers the same and adds nothing', async () => {
    w.advance(DAY)
    const s = await open(con.key)
    await show(con.key, s, ids.b as string)
    const body = { item: ids.b, verdict: 'useful', session: s, requestKey: 'rk-rate-1' }
    const one = await rate(con.key, body)
    const two = await rate(con.key, body)
    assert.equal(one.status, 201, one.text)
    assert.equal(two.status, 201, two.text)
    assert.deepEqual(two.body, one.body)
    assert.equal((await counts(ids.b as string)).f, '1.50')
    const other = await rate(con.key, { ...body, verdict: 'misleading', note: 'x' })
    assert.equal(other.status, 409)
    assert.equal((other.body as Err).error.code, 'request_key_reused')
  })

  it('a reader is refused with 403; a brain that is not theirs answers 404 without saying more', async () => {
    const r = await rate(rea.key, { item: ids.a, verdict: 'useful' })
    assert.equal(r.status, 403, r.text)
    const o = await w.call(out.key, 'POST', '/v1/brains/rt/ratings', { item: ids.a, verdict: 'useful' })
    assert.equal(o.status, 404, o.text)
    assert.equal((o.body as Err).error.code, 'brain_not_found')
    const bad = await rate(con.key, { item: ids.a, verdict: 'great' })
    assert.equal(bad.status, 400, bad.text)
  })
})
