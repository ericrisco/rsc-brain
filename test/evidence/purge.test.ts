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
    // Written again since: the page stays when its first revision goes, and so does what agents said of it.
    const edit = await w.callWeb(web, 'POST', '/v1/brains/pg/wiki/changes', {
      op: 'edit',
      address: 'contact',
      baseRevision: 1,
      body: 'Ask the desk for access.',
    })
    assert.equal(edit.status, 201, edit.text)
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

  // A session of Cole that was shown an entry, or the page at an address.
  const shown = async (path: string) => {
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/pg/sessions', { purpose: 'work' })).body.session as {
        id: string
      }
    ).id
    const r = await w.call(con.key, 'GET', `${path}?session=${s}`)
    assert.equal(r.status, 200, r.text)
    return s
  }
  const misled = async (item: string, note: string, session: string) => {
    const r = await w.call(con.key, 'POST', '/v1/brains/pg/ratings', {
      item,
      verdict: 'misleading',
      note,
      session,
    })
    assert.equal(r.status, 201, r.text)
  }
  const noteOf = async (item: string) =>
    (await w.db.query<{ note: string }>('SELECT note FROM evidence WHERE item_id = $1', [item])).map(
      (r) => r.note,
    )
  const page = async (address: string, body: string) => {
    const r = await w.callWeb(await w.web(cur.id), 'POST', '/v1/brains/pg/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title: address,
      summary: '',
      body,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.page as { page: { id: string } }).page.id
  }

  it('a page with no revision left keeps nothing of its use either; one that goes back to an earlier revision does', async () => {
    const web = await w.web(admin.id)
    const purge = async (address: string, revision: number) => {
      const r = await w.callWeb(web, 'POST', '/v1/brains/pg/wiki/purge', {
        address,
        revision,
        text: ['Lola Ruiz'],
        reason: 'personal data',
      })
      assert.equal(r.status, 200, r.text)
    }
    const whole = await page('whole', 'Lola Ruiz has it.')
    const s = await shown('/v1/brains/pg/pages/whole')
    await misled(whole, 'She left in May.', s)
    await purge('whole', 1)
    const none = Object.fromEntries([...TABLES.map(([t]) => [t, 0]), ['declaredIn', 0]])
    assert.deepEqual(await left(whole), none)
    const p = await w.db.one(
      'SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_misleading AS m FROM pages WHERE id = $1',
      [whole],
    )
    assert.deepEqual({ ...p }, { f: '1.00', a: '1.00', e: '1.00', m: 0 })

    const part = await page('part', 'The desk has it.')
    const edit = await w.callWeb(await w.web(cur.id), 'POST', '/v1/brains/pg/wiki/changes', {
      op: 'edit',
      address: 'part',
      baseRevision: 1,
      body: 'Lola Ruiz has it.',
    })
    assert.equal(edit.status, 201, edit.text)
    const t = await shown('/v1/brains/pg/pages/part')
    await misled(part, 'She left in May.', t)
    await purge('part', 2)
    assert.deepEqual(await noteOf(part), ['She left in May.'])
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('a purge of a proposal reaches the use of the correction its undo left, and the notes that quote it', async () => {
    const other = await save(cur.key, { type: 'fact', title: 'Other', content: 'Nothing to do with it.' })
    const p = await w.call(cur.key, 'POST', '/v1/brains/pg/proposals', {
      title: 'About Lola',
      ops: [
        {
          op: 'create',
          address: 'about-lola',
          type: 'topic',
          title: 'About',
          summary: 'S.',
          body: 'B.',
          sources: [{ url: 'https://example.com/a' }],
          reason: 'R.',
        },
      ],
    })
    assert.equal(p.status, 201, p.text)
    const u = await w.callWeb(await w.web(cur.id), 'POST', `/v1/wiki/changes/${p.body.undo}/undo`, {
      comment: 'Lola asked us to never write this about her again.',
    })
    assert.equal(u.status, 200, u.text)
    const correction = String(u.body.correction)
    await misled(correction, 'It is about somebody else.', await shown(`/v1/entries/${correction}`))
    await misled(
      other,
      'It says Lola asked us to never write this, which is old.',
      await shown(`/v1/entries/${other}`),
    )
    const r = await w.callWeb(
      await w.web(admin.id),
      'POST',
      `/v1/proposals/${(p.body.proposal as { id: string }).id}/purge`,
      { reason: 'personal data' },
    )
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(
      await left(correction),
      Object.fromEntries([...TABLES.map(([t]) => [t, 0]), ['declaredIn', 0]]),
    )
    assert.deepEqual(await noteOf(other), [''])
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  // A purge does not stop the reads: one that had the entry in its hands may leave its line just after.
  it('a purged entry that a late read says was shown is not rated, declared, nor counted as unused', async () => {
    const id = await save(cur.key, { type: 'fact', title: 'Late', content: 'Read while it was purged.' })
    const [s, t, u] = [
      await shown(`/v1/entries/${id}`),
      await shown(`/v1/entries/${id}`),
      await shown(`/v1/entries/${id}`),
    ]
    const lines = await w.db.query('SELECT * FROM trail WHERE $1 = ANY(result_ids)', [id])
    const items = await w.db.query('SELECT * FROM trail_items WHERE item_id = $1', [id])
    const p = await w.call(admin.key, 'POST', `/v1/entries/${id}/purge`, { reason: 'personal data' })
    assert.equal(p.status, 200, p.text)
    for (const [table, rows] of [
      ['trail', lines],
      ['trail_items', items],
    ] as const)
      await w.db.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1)`, [
        JSON.stringify(rows),
      ])

    const rated = await w.call(con.key, 'POST', '/v1/brains/pg/ratings', {
      item: id,
      verdict: 'useful',
      session: s,
    })
    assert.deepEqual([rated.status, rated.body.error?.code], [400, 'not_shown'], rated.text)
    const saved = await w.call(con.key, 'POST', '/v1/brains/pg/entries', {
      type: 'learning',
      title: 'After',
      content: 'Written after it.',
      sessionId: s,
      used: [id],
    })
    const rejected = [{ id, status: 'rejected', reason: 'not shown in this session' }]
    assert.deepEqual((saved.body.receipt as { used: unknown }).used, rejected, saved.text)
    const named = await w.call(con.key, 'POST', `/v1/sessions/${t}/summary`, {
      content: 'Done.',
      used: [id],
      misleading: [{ id, note: 'It was not so.' }],
    })
    const closed = named.body.closed as { used: unknown; misleading: unknown; unused: number }
    assert.deepEqual([closed.used, closed.misleading, closed.unused], [rejected, rejected, 0], named.text)
    const silent = await w.call(con.key, 'POST', `/v1/sessions/${u}/summary`, { content: 'Done.', used: [] })
    assert.equal((silent.body.closed as { unused: number }).unused, 0)
    assert.deepEqual(await left(id), {
      ...Object.fromEntries([...TABLES.map(([x]) => [x, 0]), ['declaredIn', 0]]),
      trail_items: 3,
    })
    assert.deepEqual(await recount(w.db, brainId), [])
  })

  it('a deleted brain leaves nothing in the memory of use', async () => {
    const all = async (id: string) => {
      const out: Record<string, number> = {}
      for (const t of [
        'evidence',
        'evidence_slots',
        'evidence_guards',
        'session_marks',
        'session_items',
        'session_writes',
        'trail_items',
        'memory_alerts',
      ])
        out[t] = Number((await w.db.one(`SELECT count(*)::int AS n FROM ${t} WHERE brain_id = $1`, [id]))?.n)
      return out
    }
    const used = await save(cur.key, { type: 'fact', title: 'Used', content: 'It is used.' })
    const s = await shown(`/v1/entries/${used}`)
    const rated = await w.call(con.key, 'POST', '/v1/brains/pg/ratings', {
      item: used,
      verdict: 'useful',
      session: s,
    })
    assert.equal(rated.status, 201, rated.text)
    const was = await all(brainId)
    for (const t of [
      'evidence',
      'evidence_slots',
      'evidence_guards',
      'session_marks',
      'session_writes',
      'trail_items',
    ])
      assert.ok((was[t] ?? 0) > 0, `${t} had something to lose`)
    const r = await w.callWeb(await w.web(admin.id), 'DELETE', '/v1/brains/pg', { confirm: 'pg' })
    assert.ok(r.status < 300, r.text)
    assert.deepEqual(await all(brainId), Object.fromEntries(Object.keys(was).map((t) => [t, 0])))
  })
})
