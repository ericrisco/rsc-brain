// Review round 3 of spec learning-memory tranche 2: H-2 through a real purge (both ways) and H-3 (the evidence of a
// forgotten entry answers like the entry itself).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
const LONG = `${'The release train leaves every Tuesday at noon and nobody boards late. '.repeat(4)}The staging cluster for lynx was rebuilt in October with three nodes behind the old balancer. ${'Ask the platform team before you change anything in the balancer or its certificates. '.repeat(4)}`

describe('review round 3 (spec learning-memory C2, rules 2 and 7)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let admin: { id: string; key: string }
  const save = async (body: Record<string, unknown>) =>
    ((await w.call(cur.key, 'POST', '/v1/brains/r3/entries', body)).body.receipt as { entryId: string })
      .entryId
  const misleadingNote = async (item: string, note: string) => {
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/r3/sessions', { purpose: 'w' })).body.session as {
        id: string
      }
    ).id
    await w.call(con.key, 'GET', `/v1/entries/${item}?session=${s}`)
    const r = await w.call(con.key, 'POST', '/v1/brains/r3/ratings', {
      item,
      verdict: 'misleading',
      note,
      session: s,
    })
    assert.equal(r.status, 201, r.text)
  }
  const noteOf = async (item: string) =>
    (
      await w.db.one<{ note: string }>(
        "SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'",
        [item],
      )
    )?.note

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    admin = await w.person('Ada', { isAdmin: true })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'r3', purpose: 'Round 3.' })
    await w.member('r3', con.id, 'contributor')
    w.advance(DAY)
  })
  after(async () => w.close())

  it('H-2: purging a long entry empties a note that quotes one of its sentences; purging «Deploy» leaves a note that only uses the word', async () => {
    const infra = await save({ type: 'note', title: 'Infra notes', content: LONG })
    const deploy = await save({ type: 'fact', title: 'Deploy', content: 'Deploy on Fridays.' })
    const [a, b] = [
      await save({ type: 'fact', title: 'A', content: 'Fact a.' }),
      await save({ type: 'fact', title: 'B', content: 'Fact b.' }),
    ]
    w.advance(DAY)
    await misleadingNote(a, 'It said the staging cluster for lynx was rebuilt in October, which is false.')
    await misleadingNote(b, 'Deploy failed today because of the balancer.')
    for (const id of [infra, deploy])
      assert.equal(
        (await w.call(admin.key, 'POST', `/v1/entries/${id}/purge`, { reason: 'personal data' })).status,
        200,
      )
    assert.equal(await noteOf(a), '')
    assert.equal(await noteOf(b), 'Deploy failed today because of the balancer.')
  })

  // The closing review (T2-R1) asked for the very 404 of an id that does not exist on this route, rather than the 404
  // of reading the entry, which named it an entry.
  it('H-3: the evidence of a forgotten entry gives a non-curator a 404, as reading the entry does', async () => {
    const x = await save({ type: 'fact', title: 'Old', content: 'Out of date.' })
    assert.equal((await w.call(cur.key, 'POST', `/v1/entries/${x}/forget`, { reason: 'wrong' })).status, 200)
    const read = await w.call(con.key, 'GET', `/v1/entries/${x}`)
    const ev = await w.call(con.key, 'GET', `/v1/brains/r3/items/${x}/evidence`)
    const missing = await w.call(con.key, 'GET', '/v1/brains/r3/items/ent_missing/evidence')
    assert.equal(read.status, 404)
    assert.equal(ev.status, 404)
    assert.equal(ev.text, missing.text)
    // A curator still reads it.
    assert.equal((await w.call(cur.key, 'GET', `/v1/brains/r3/items/${x}/evidence`)).status, 200)
  })

  it('U-4: a misleading item says who marked it, and turns «corrected» after a correction about it, «forgotten» once forgotten', async () => {
    const [c1, c2] = [
      await save({ type: 'fact', title: 'C one', content: 'First claim.' }),
      await save({ type: 'fact', title: 'C two', content: 'Second claim.' }),
    ]
    w.advance(DAY)
    await misleadingNote(c1, 'Wrong claim one.')
    await misleadingNote(c2, 'Wrong claim two.')
    const web = await w.web(cur.id)
    const fix = await w.callWeb(web, 'POST', '/v1/brains/r3/corrections', {
      title: 'Right claim',
      content: 'The first claim is wrong.',
      entry: c1,
    })
    assert.equal(fix.status, 201, fix.text)
    assert.equal((await w.call(cur.key, 'POST', `/v1/entries/${c2}/forget`, { reason: 'wrong' })).status, 200)
    const h = await w.callWeb(web, 'GET', '/v1/brains/r3/memory/health')
    const mis = (h.body.misleading as { id: string; state: string; by: { name: string } }[]).filter((x) =>
      [c1, c2].includes(x.id),
    )
    assert.deepEqual(
      mis.map((x) => [x.id, x.state, x.by.name]),
      [
        [c1, 'corrected', 'Cole'],
        [c2, 'forgotten', 'Cole'],
      ],
    )
  })
})
