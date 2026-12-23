// Closing review of spec learning-memory tranche 2: T2-R1 (a forgotten entry's evidence answers a non-curator byte for
// byte as an id that does not exist), T2-R3 (a purge empties notes that quote any revision of the entry, not only the
// last), T2-R4 (a misleading page carries its address) and T2-T2 (the corrected and forgotten states, each condition).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000

type Mis = { id: string; state: string; address?: string }

describe('closing review of tranche 2 (spec learning-memory C2, C17, C19, E5)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let admin: { id: string; key: string }
  const save = async (body: Record<string, unknown>) => {
    const r = await w.call(cur.key, 'POST', '/v1/brains/cl/entries', body)
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const page = async (address: string) => {
    const web = await w.web(cur.id)
    const p = await w.callWeb(web, 'POST', '/v1/brains/cl/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title: address,
      summary: '',
      body: `About ${address}.`,
      links: [],
    })
    assert.equal(p.status, 201, p.text)
    return (p.body.page as { page: { id: string } }).page.id
  }
  // Cole is shown the item in a session of his and marks it misleading.
  const mislead = async (item: string, note: string, address?: string) => {
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/cl/sessions', { purpose: 'w' })).body.session as {
        id: string
      }
    ).id
    await w.call(
      con.key,
      'GET',
      address ? `/v1/brains/cl/pages/${address}?session=${s}` : `/v1/entries/${item}?session=${s}`,
    )
    const r = await w.call(con.key, 'POST', '/v1/brains/cl/ratings', {
      item,
      verdict: 'misleading',
      note,
      session: s,
    })
    assert.equal(r.status, 201, r.text)
  }
  const correct = async (about: { entry?: string; page?: string }) => {
    const web = await w.web(cur.id)
    const r = await w.callWeb(web, 'POST', '/v1/brains/cl/corrections', {
      title: 'Right',
      content: 'This is the right claim.',
      ...about,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const states = async (ids: string[]) => {
    const h = await w.call(cur.key, 'GET', '/v1/brains/cl/memory/health')
    assert.equal(h.status, 200, h.text)
    return Object.fromEntries(
      (h.body.misleading as Mis[]).filter((x) => ids.includes(x.id)).map((x) => [x.id, x.state]),
    )
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    admin = await w.person('Ada', { isAdmin: true })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'cl', purpose: 'Closing.' })
    await w.member('cl', con.id, 'contributor')
    w.advance(DAY)
  })
  after(async () => w.close())

  it('T2-R1: the evidence of a forgotten entry answers a non-curator byte for byte as an id that does not exist', async () => {
    const x = await save({ type: 'fact', title: 'Old', content: 'Out of date.' })
    assert.equal((await w.call(cur.key, 'POST', `/v1/entries/${x}/forget`, { reason: 'wrong' })).status, 200)
    const forgotten = await w.call(con.key, 'GET', `/v1/brains/cl/items/${x}/evidence`)
    const missing = await w.call(con.key, 'GET', '/v1/brains/cl/items/ent_doesnotexist/evidence')
    assert.equal(forgotten.status, 404)
    assert.equal(missing.status, 404)
    assert.equal(forgotten.text, missing.text)
  })

  it('T2-R3: purging an entry empties a note that quotes an earlier revision of it', async () => {
    const e = await save({
      type: 'fact',
      title: 'Ports',
      content: 'The staging database for marten listens on port 5433 behind the bastion.',
    })
    const other = await save({ type: 'fact', title: 'Other', content: 'Another fact.' })
    w.advance(DAY)
    await mislead(
      other,
      'It repeated that the staging database for marten listens on port 5433, which is false.',
    )
    const up = await w.call(cur.key, 'PATCH', `/v1/entries/${e}`, {
      baseRevision: 1,
      content: 'The marten database moved; ask the platform team.',
    })
    assert.equal(up.status, 200, up.text)
    assert.equal(
      (await w.call(admin.key, 'POST', `/v1/entries/${e}/purge`, { reason: 'personal data' })).status,
      200,
    )
    const n = await w.db.one<{ note: string }>(
      "SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'",
      [other],
    )
    assert.equal(n?.note, '')
  })

  it('T2-R4: a misleading page carries its address', async () => {
    const id = await page('runbook-r4')
    w.advance(DAY)
    await mislead(id, 'The runbook is stale.', 'runbook-r4')
    const h = await w.call(cur.key, 'GET', '/v1/brains/cl/memory/health')
    const row = (h.body.misleading as Mis[]).find((x) => x.id === id)
    assert.equal(row?.address, 'runbook-r4')
  })

  it('T2-T2: a correction made before the mark does not count; a forgotten correction does not count; one about another item does not count', async () => {
    const [early, gone, elsewhere, target] = [
      await save({ type: 'fact', title: 'Early', content: 'Early claim.' }),
      await save({ type: 'fact', title: 'Gone', content: 'Gone claim.' }),
      await save({ type: 'fact', title: 'Elsewhere', content: 'Elsewhere claim.' }),
      await save({ type: 'fact', title: 'Target', content: 'Target claim.' }),
    ]
    await correct({ entry: early })
    w.advance(DAY)
    for (const x of [early, gone, elsewhere]) await mislead(x, 'Wrong.')
    w.advance(60_000)
    const fix = await correct({ entry: gone })
    // A correction is forgotten by a person in the web.
    const web = await w.web(cur.id)
    assert.equal(
      (await w.callWeb(web, 'POST', `/v1/entries/${fix}/forget`, { reason: 'mistake' })).status,
      200,
    )
    await correct({ entry: target })
    assert.deepEqual(await states([early, gone, elsewhere]), {
      [early]: 'open',
      [gone]: 'open',
      [elsewhere]: 'open',
    })
  })

  it('T2-T2: forgotten wins over corrected, and a page is corrected by a correction about its address', async () => {
    const both = await save({ type: 'fact', title: 'Both', content: 'Both claim.' })
    const pid = await page('runbook-t2')
    w.advance(DAY)
    await mislead(both, 'Wrong.')
    await mislead(pid, 'Stale.', 'runbook-t2')
    w.advance(60_000)
    await correct({ entry: both })
    await correct({ page: 'runbook-t2' })
    assert.equal(
      (await w.call(cur.key, 'POST', `/v1/entries/${both}/forget`, { reason: 'wrong' })).status,
      200,
    )
    assert.deepEqual(await states([both, pid]), { [both]: 'forgotten', [pid]: 'corrected' })
  })

  it('T2-T2: only a correction, and only of this brain; marked again after it, the new mark is open', async () => {
    const x = await save({ type: 'fact', title: 'Again', content: 'Again claim.' })
    w.advance(DAY)
    await mislead(x, 'Wrong.')
    w.advance(60_000)
    await save({ type: 'note', title: 'About it', content: 'A note about it.', refs: [`entry:${x}`] })
    // The same reference in a correction of another brain.
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'cl2', purpose: 'Another.' })
    const web = await w.web(cur.id)
    const there = await w.callWeb(web, 'POST', '/v1/brains/cl2/corrections', { title: 'R', content: 'C.' })
    assert.equal(there.status, 201, there.text)
    await w.db.query('UPDATE entries SET refs = ARRAY[$2] WHERE id = $1', [
      (there.body.receipt as { entryId: string }).entryId,
      `entry:${x}`,
    ])
    assert.deepEqual(await states([x]), { [x]: 'open' })
    await correct({ entry: x })
    assert.deepEqual(await states([x]), { [x]: 'corrected' })
    w.advance(DAY)
    await mislead(x, 'Wrong again.')
    const h = await w.call(cur.key, 'GET', '/v1/brains/cl/memory/health')
    assert.deepEqual(
      (h.body.misleading as Mis[]).filter((m) => m.id === x).map((m) => m.state),
      ['corrected', 'open'],
    )
  })
})
