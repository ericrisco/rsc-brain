// Spec learning-memory C2, pack rule 2 (plan T025; CA-C17): a purged entry leaves nothing of its own in the memory of
// use — no evidence line (nor its note), no slot, no guard, no session mark, no snapshot row, no «written by», no
// retrieval row (served but not shown included), no declaration — its counts go back to the start and its keys of
// «almost the same» are cleared. A wiki purge empties a misleading note that holds the purged text.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
const TABLES: [string, string][] = [
  ['evidence', 'item_id'],
  ['evidence_slots', 'item_id'],
  ['evidence_guards', 'item_id'],
  ['session_marks', 'item_id'],
  ['session_items', 'item_id'],
  ['session_writes', 'item_id'],
  ['trail_items', 'item_id'],
  ['entry_declarations', 'entry_id'],
]

describe('purging reaches the memory of use (spec learning-memory C2, CA-C17)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let admin: { id: string; key: string }
  let brainId: string
  const ids: Record<string, string> = {}
  const save = async (key: string, body: Record<string, unknown>) => {
    const r = await w.call(key, 'POST', '/v1/brains/pg/entries', body)
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const left = async (id: string) => {
    const out: Record<string, number> = {}
    for (const [t, c] of TABLES)
      out[t] = Number((await w.db.one(`SELECT count(*)::int AS n FROM ${t} WHERE ${c} = $1`, [id]))?.n)
    out.declaredIn = Number(
      (await w.db.one('SELECT count(*)::int AS n FROM entry_declarations WHERE $1 = ANY(used)', [id]))?.n,
    )
    return out
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    admin = await w.person('Ada', { isAdmin: true })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'pg', purpose: 'Purge.' })
    await w.member('pg', con.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'pg'"))?.id)
    ids.x = await save(cur.key, { type: 'fact', title: 'Port', content: 'The queue listens on port 7071.' })
    ids.big = await save(cur.key, {
      type: 'note',
      title: 'Big',
      content: `Long. ${'Filler words here. '.repeat(400)}`,
    })
    w.advance(2 * DAY)
  })
  after(async () => w.close())

  it('a purged entry leaves no row of its own in the memory of use; counts back to 1/1, keys cleared; recount empty', async () => {
    // Cole is shown x (and served big without being shown), writes w declaring x used, rates x misleading, closes.
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/pg/sessions', { purpose: 'work' })).body.session as {
        id: string
      }
    ).id
    await w.call(con.key, 'GET', `/v1/brains/pg/context?max=4000&session=${s}`)
    await w.call(con.key, 'GET', `/v1/entries/${ids.x}?session=${s}`)
    ids.w = await save(con.key, {
      type: 'learning',
      title: 'Moved',
      content: 'Moved the queue.',
      sessionId: s,
      used: [ids.x],
    })
    const r = await w.call(con.key, 'POST', '/v1/brains/pg/ratings', {
      item: ids.x,
      verdict: 'misleading',
      note: 'The queue listens on port 7071 no more.',
      session: s,
    })
    assert.equal(r.status, 201, r.text)
    assert.equal(
      (await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used: [] })).status,
      201,
    )
    // Cora repeats x: absorbed, a reinforcement.
    w.advance(DAY)
    await save(cur.key, { type: 'fact', title: 'Port', content: 'The queue listens on port 7071.' })
    const before = await left(ids.x as string)
    assert.ok(
      (before.evidence ?? 0) >= 3 &&
        (before.session_marks ?? 0) >= 1 &&
        before.session_items === 1 &&
        before.declaredIn === 1,
      JSON.stringify(before),
    )
    assert.ok(((await left(ids.big as string)).trail_items ?? 0) >= 1)
    assert.equal((await left(ids.w as string)).session_writes, 1)

    for (const id of [ids.x, ids.w, ids.big]) {
      const p = await w.call(admin.key, 'POST', `/v1/entries/${id}/purge`, { reason: 'personal data' })
      assert.equal(p.status, 200, p.text)
    }
    const zero = Object.fromEntries([...TABLES.map(([t]) => [t, 0]), ['declaredIn', 0]])
    for (const id of [ids.x, ids.w, ids.big]) assert.deepEqual(await left(id as string), zero, id)
    for (const id of [ids.x, ids.w, ids.big]) {
      const e = await w.db.one(
        `SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_used AS u, ev_misleading AS m,
                near_hash, norm_hash FROM entries WHERE id = $1`,
        [id],
      )
      assert.deepEqual(e, { f: '1.00', a: '1.00', e: '1.00', u: 0, m: 0, near_hash: null, norm_hash: '' }, id)
    }
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('a wiki purge empties a misleading note that holds the purged text', async () => {
    const web = await w.web(cur.id)
    const p = await w.callWeb(web, 'POST', '/v1/brains/pg/wiki/changes', {
      op: 'create',
      address: 'contact',
      type: 'topic',
      title: 'Contact',
      summary: '',
      body: 'Ask Paco Pérez for access.',
      links: [],
    })
    assert.equal(p.status, 201, p.text)
    const pageId = (p.body.page as { page: { id: string } }).page.id
    w.advance(DAY)
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/pg/sessions', { purpose: 'work' })).body.session as {
        id: string
      }
    ).id
    await w.call(con.key, 'GET', `/v1/brains/pg/pages/contact?session=${s}`)
    const r = await w.call(con.key, 'POST', '/v1/brains/pg/ratings', {
      item: pageId,
      verdict: 'misleading',
      note: 'Paco Pérez left; ask someone else.',
      session: s,
    })
    assert.equal(r.status, 201, r.text)
    const purge = await w.callWeb(await w.web(admin.id), 'POST', '/v1/brains/pg/wiki/purge', {
      address: 'contact',
      revision: 1,
      text: ['Paco Pérez'],
      reason: 'personal data',
    })
    assert.equal(purge.status, 200, purge.text)
    const notes = await w.db.query<{ note: string | null }>(
      "SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'",
      [pageId],
    )
    assert.deepEqual(notes, [{ note: '' }])
  })
})
