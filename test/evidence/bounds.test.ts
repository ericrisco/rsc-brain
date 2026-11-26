// Review round 1 of spec learning-memory C2 (surviving mutants): the edges of «shown in a session» — served but not shown,
// the 24 hours before opening, the contexts after opening — renewal on each use, and every check of recount.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { acceptable, counted } from '../../src/domain/shown.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'
import { asAccount, record, session } from './helpers.ts'

const HOUR = 3_600_000

describe('the edges of what was shown, renewal and recount (review round 1)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let brainId: string
  const ids: Record<string, string> = {}
  const save = async (name: string, body: Record<string, unknown>) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/bd/entries', body)
    ids[name] = (r.body.receipt as { entryId: string }).entryId
  }
  const openSession = async (key = cur.key) => {
    const s = await w.call(key, 'POST', '/v1/brains/bd/sessions', { purpose: 'x' })
    const sid = (s.body.session as { id: string }).id
    const row = await w.db.one<{ opened_at: Date }>('SELECT opened_at FROM sessions WHERE id = $1', [sid])
    return { sid, openedAt: row?.opened_at as Date }
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'bd', purpose: 'Bounds.' })
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'bd'"))?.id)
    await save('small', { type: 'fact', title: 'Small', content: 'Short.' })
    await save('big', { type: 'note', title: 'Big', content: `Long. ${'Filler words here. '.repeat(400)}` })
  })
  after(async () => w.close())

  it('served but not shown: neither acceptable nor counted', async () => {
    const hook = await w.token(cur.id)
    await w.call(hook, 'GET', '/v1/brains/bd/context?max=4000')
    w.advance(HOUR)
    const s = await openSession()
    const ok = await acceptable(w.db, { brainId, accountId: cur.id, openedAt: s.openedAt, closedAt: null }, [
      ids.small as string,
      ids.big as string,
    ])
    assert.deepEqual([...ok], [ids.small])
    assert.deepEqual(
      (await counted(w.db, s.sid)).map((x) => x.id),
      [ids.small],
    )
    await w.call(cur.key, 'POST', `/v1/sessions/${s.sid}/end`)
    // The same inside a session: a context asked for it serves the big entry without showing it.
    w.advance(3 * 24 * HOUR)
    const t = await openSession()
    await w.call(cur.key, 'GET', `/v1/brains/bd/context?max=4000&session=${t.sid}`)
    assert.deepEqual(
      (await counted(w.db, t.sid)).map((x) => x.id),
      [ids.small],
    )
    await w.call(cur.key, 'POST', `/v1/sessions/${t.sid}/end`)
  })

  it('the 24 hours before opening: 23 hours is in, 25 is out', async () => {
    const hook = await w.token(cur.id)
    w.advance(3 * 24 * HOUR)
    await w.call(hook, 'GET', `/v1/entries/${ids.small}`)
    w.advance(23 * HOUR)
    let s = await openSession()
    assert.equal(
      (
        await acceptable(w.db, { brainId, accountId: cur.id, openedAt: s.openedAt, closedAt: null }, [
          ids.small as string,
        ])
      ).size,
      1,
    )
    await w.call(cur.key, 'POST', `/v1/sessions/${s.sid}/end`)
    w.advance(2 * HOUR)
    s = await openSession()
    assert.equal(
      (
        await acceptable(w.db, { brainId, accountId: cur.id, openedAt: s.openedAt, closedAt: null }, [
          ids.small as string,
        ])
      ).size,
      0,
    )
    await w.call(cur.key, 'POST', `/v1/sessions/${s.sid}/end`)
  })

  it('a context with no session asked after the session opened is not counted for it', async () => {
    w.advance(3 * 24 * HOUR)
    const s = await openSession()
    w.advance(60_000)
    const hook = await w.token(cur.id)
    await w.call(hook, 'GET', '/v1/brains/bd/context?max=4000')
    assert.deepEqual(await counted(w.db, s.sid), [])
    await w.call(cur.key, 'POST', `/v1/sessions/${s.sid}/end`)
  })

  it('a second use the same day renews the expiry again, though it adds no evidence', async () => {
    w.advance(3 * 24 * HOUR)
    const lapse = async () =>
      (
        await w.db.one<{ l: Date }>('SELECT lapse_from AS l FROM entries WHERE id = $1', [ids.big])
      )?.l.getTime()
    const s1 = await session(w, { id: 'ses_r1', brainId, accountId: cur.id, at: w.clock() })
    await record(asAccount(w, cur.id), [
      { brainId, kind: 'entry', itemId: ids.big as string, fact: 'used', session: s1, cause: 'r1' },
    ])
    const first = await lapse()
    w.advance(HOUR)
    const s2 = await session(w, { id: 'ses_r2', brainId, accountId: cur.id, at: w.clock() })
    const out = await record(asAccount(w, cur.id), [
      { brainId, kind: 'entry', itemId: ids.big as string, fact: 'used', session: s2, cause: 'r2' },
    ])
    assert.equal(out[0]?.status, 'no_evidence')
    assert.equal(await lapse(), (first ?? 0) + HOUR)
  })

  it('recount reports a second reinforcement or misleading of a day, a used slot with a line against, and every count tampered', async () => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/bd/entries', {
      type: 'fact',
      title: 'Tamper',
      content: 'Tamper me.',
    })
    const id = (r.body.receipt as { entryId: string }).entryId
    const s = await session(w, { id: 'ses_t', brainId, accountId: cur.id, at: w.clock() })
    await record(asAccount(w, cur.id), [
      { brainId, kind: 'entry', itemId: id, fact: 'used', session: s, cause: 't1' },
      { brainId, kind: 'entry', itemId: id, fact: 'reinforced', session: s, cause: 't2' },
      { brainId, kind: 'entry', itemId: id, fact: 'misleading', session: s, cause: 't3', note: 'x' },
    ])
    assert.deepEqual(await recount(w.db, brainId), [])
    const day = (await w.db.one<{ d: string }>("SELECT day::text AS d FROM evidence WHERE cause = 't1'"))?.d
    const rogue = (fact: string, side: string, weight: string, cause: string, error = false) =>
      w.db.query(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, day, cause, at)
         VALUES ($1, 'entry', $2, $3, $4, $5, $6, 'ses_t', $7, $8, $9, now())`,
        [brainId, id, fact, side, weight, error, cur.id, day, cause],
      )
    await rogue('reinforced', 'for', '1', 'x1')
    await rogue('misleading', 'against', '1', 'x2', true)
    await rogue('unused', 'against', '0.25', 'x3')
    // Keep the counts equal to the register, so only the daily and slot checks speak.
    await w.db.query(
      'UPDATE entries SET ev_for = ev_for + 1, ev_against = ev_against + 1.25, ev_against_error = ev_against_error + 1, ev_misleading = ev_misleading + 1 WHERE id = $1',
      [id],
    )
    const fields = (await recount(w.db, brainId)).map((d) => d.field).sort()
    assert.deepEqual(fields, ['daily:misleading', 'daily:reinforced', 'guard:use', 'slot:use'])
    for (const col of ['ev_used', 'ev_against_error', 'ev_misleading']) {
      await w.db.query(`UPDATE entries SET ${col} = ${col} + 1 WHERE id = $1`, [id])
      assert.ok(
        (await recount(w.db, brainId)).some((d) => d.field === col),
        col,
      )
      await w.db.query(`UPDATE entries SET ${col} = ${col} - 1 WHERE id = $1`, [id])
    }
  })
})
