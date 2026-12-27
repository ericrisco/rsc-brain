// What a Sleep goes through is not work done with it (spec rsc-brain-sleep, S8): it reads the memory to tidy it, so nothing
// it read counts for or against, whatever it says it used, and the rate of use is as it was. Also when the connection of the
// agent changes its key halfway.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, entry, session, refreshed, cole, cora, fab } = kit

describe('a Sleep is no evidence (S8)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const counts = (b: B) =>
    w.db.query(
      `SELECT id, ev_for::text, ev_against::text, ev_used, ev_misleading, lapse_from FROM entries WHERE brain_id = $1 AND type <> 'summary'
       UNION ALL SELECT id, ev_for::text, ev_against::text, ev_used, ev_misleading, NULL FROM pages WHERE brain_id = $1 ORDER BY id`,
      [b.id],
    )
  const rate = async (b: B) => {
    const r = ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/memory/health`))
    return JSON.stringify([r.usage, r.weeks])
  }
  const read = async (key: string, id: string) => ok(await w.call(key, 'GET', `/v1/entries/${id}`))

  it('what its connection writes with its next key is of the Sleep, and of no key that day', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const first = await w.app(cole.id, [b.id])
    const { sleep } = await open(b, first)
    ok(await kit.propose(b, await refreshed(first), [kit.edit('p/0', 1)]))
    const by = await w.db.query(
      'SELECT s.evidence_key AS k FROM session_writes s JOIN pages p ON p.id = s.item_id WHERE p.brain_id = $1',
      [b.id],
    )
    assert.deepEqual(
      by.map((r) => r.k),
      [sleep.session],
    )
  })

  it('S8: 200 things read and said to be used, one marked as misleading, some searched: no count moves, nor the rate', async () => {
    const b = await brain()
    const ids: string[] = []
    for (let i = 0; i < 200; i++) ids.push(await entry(b, cora.key, `Thing ${i} of harbours`))
    await kit.byHand(b, kit.create('p/a'))
    // An ordinary session, so there is a rate.
    const plain = await session(b, cora.key)
    for (const id of ids.slice(0, 4)) ok(await w.call(cora.key, 'GET', `/v1/entries/${id}?session=${plain}`))
    ok(await w.call(cora.key, 'POST', `/v1/sessions/${plain}/summary`, { content: 'Done.', used: [ids[0]] }))
    w.advance(HOUR)
    const [was, wasRate] = [await counts(b), await rate(b)]

    const { sleep } = await open(b, cole.key)
    for (const id of ids) await read(cole.key, id)
    ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/pages/p/a`))
    ok(await w.call(cole.key, 'GET', `/v1/search?q=harbours&brains=${b.slug}`))
    ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/context`))
    const rated = ok(
      await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/ratings`, { item: ids[5], verdict: 'useful' }),
    )
    assert.equal(rated.evidence, 'maintenance session')
    const saved = ok(
      await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, {
        type: 'note',
        title: 'Seen',
        content: 'Seen.',
        used: ids.slice(10, 20),
      }),
    ).receipt as { entryId: string; used: { status: string }[] }
    assert.deepEqual([...new Set(saved.used.map((u) => u.status))], ['no_evidence'])
    const closed = ok(
      await w.call(cole.key, 'POST', `/v1/sessions/${sleep.session}/summary`, {
        content: 'Done.',
        used: ids.slice(0, 100),
        misleading: [{ id: ids[150], note: 'It is old.' }],
      }),
    ).closed as { used: { status: string }[]; misleading: { status: string }[] }
    assert.deepEqual(
      [...new Set([...closed.used, ...closed.misleading].map((u) => u.status))],
      ['no_evidence'],
    )
    assert.equal((await kit.row(sleep.id)).state, 'closed')

    assert.deepEqual(
      (await counts(b)).filter((r) => r.id !== saved.entryId),
      was,
    )
    assert.equal(await rate(b), wasRate)
    assert.deepEqual(await recount(w.db), [])
    // Every read of it is the Sleep's.
    const reads = await w.db.query(
      'SELECT DISTINCT session_id AS s FROM trail WHERE brain_id = $1 AND account_id = $2',
      [b.id, cole.id],
    )
    assert.deepEqual(
      reads.map((r) => r.s),
      [sleep.session],
    )
  })

  it('S8: the agent’s connection changes its key halfway: what it reads and saves after is still of the Sleep', async () => {
    const b = await brain()
    const one = await entry(b, cora.key, 'One')
    const was = await counts(b)
    const first = await w.app(cole.id, [b.id])
    const { sleep } = await open(b, first)
    const second = await refreshed(first)
    await read(second, one)
    const saved = await w.call(second, 'POST', `/v1/brains/${b.slug}/entries`, {
      type: 'note',
      title: 'Seen',
      content: 'Seen.',
      used: [one],
    })
    const receipt = ok(saved).receipt as Json & { entryId: string }
    assert.equal(await kit.sessionOf(receipt.entryId), sleep.session)
    assert.deepEqual(receipt.used, [{ id: one, status: 'no_evidence', reason: 'maintenance session' }])
    const again = await open(b, second)
    assert.deepEqual([again.sleep.id, again.resumed], [sleep.id, true])
    const at = await w.db.query('SELECT DISTINCT session_id AS s FROM trail WHERE $1 = ANY(result_ids)', [
      one,
    ])
    assert.deepEqual(
      at.map((r) => r.s),
      [sleep.session],
    )
    assert.deepEqual(
      (await counts(b)).filter((r) => r.id !== receipt.entryId),
      was,
    )
    await done(sleep.id, second)
  })

  const readIn = async (id: string, account: string) =>
    (
      await w.db.one(
        'SELECT session_id AS s FROM trail WHERE $1 = ANY(result_ids) AND account_id = $2 ORDER BY id DESC LIMIT 1',
        [id, account],
      )
    )?.s

  it('what another key reads and saves meanwhile is not of the Sleep', async () => {
    const b = await brain()
    const one = await entry(b, cora.key, 'One')
    await open(b, cole.key)
    const theirs = await session(b, fab.key)
    await read(fab.key, one)
    assert.equal(await readIn(one, fab.id), theirs)
    assert.equal(await kit.sessionOf(await entry(b, fab.key, 'Two')), theirs)
    // Another key of the same person, too.
    const other = await w.token(cole.id)
    const second = await session(b, other)
    assert.equal(await kit.sessionOf(await entry(b, other, 'Three')), second)
  })

  it('one that is closed takes in nothing of the 2 hours it had left', async () => {
    const b = await brain()
    const one = await entry(b, cora.key, 'One')
    await done((await open(b, cole.key)).sleep.id, cole.key)
    await read(cole.key, one)
    assert.equal(await readIn(one, cole.id), null)
    const mine = await session(b, cole.key)
    await done((await open(b, cole.key)).sleep.id, cole.key)
    await read(cole.key, one)
    assert.equal(await readIn(one, cole.id), mine)
    assert.equal(await kit.sessionOf(await entry(b, cole.key, 'Two')), mine)
  })

  // The evidence keys a page is written by.
  const writers = async (b: B, address: string) =>
    (
      await w.db.query(
        `SELECT s.evidence_key AS k FROM session_writes s JOIN pages p ON p.id = s.item_id
          WHERE p.brain_id = $1 AND p.address = $2 ORDER BY 1`,
        [b.id, address],
      )
    ).map((r) => String(r.k))

  it('a page is written by the session the write names; with none, by the Sleep and by the other that is open', async () => {
    const b = await brain()
    await kit.pages(b, 4)
    const mine = await session(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const write = async (i: number, o: Json = {}) =>
      ok(await kit.propose(b, cole.key, [kit.edit(`p/${i}`, 1)], o))
    await write(0, { session: mine })
    await write(1, { session: sleep.session })
    await write(2)
    assert.deepEqual(await writers(b, 'p/0'), [mine])
    assert.deepEqual(await writers(b, 'p/1'), [sleep.session])
    assert.deepEqual(await writers(b, 'p/2'), [mine, sleep.session].sort())
    // So the other session gives no evidence to what may be its own work.
    const page = ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/pages/p/2?session=${mine}`))
      .page as Json
    const closed = ok(
      await w.call(cole.key, 'POST', `/v1/sessions/${mine}/summary`, { content: 'Done.', used: [page.id] }),
    ).closed as { used: Json[] }
    assert.deepEqual(closed.used, [{ id: page.id, status: 'no_evidence', reason: 'written in this session' }])
    // One that is over, or is of somebody else, is not named at all.
    const theirs = await session(b, cora.key)
    ok(await kit.propose(b, cole.key, [kit.edit('p/3', 1)], { session: theirs }))
    ok(await kit.propose(b, cole.key, [kit.edit('p/3', 2)], { session: mine }))
    assert.deepEqual(await writers(b, 'p/3'), [sleep.session])
  })

  it('with a session of the day open too, the page is of the key that day as well', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const day = await kit.sessionOf(await entry(b, cole.key, 'One'))
    const { sleep } = await open(b, cole.key)
    ok(await kit.propose(b, cole.key, [kit.edit('p/0', 1)]))
    const { credential } = (await kit.ctxOf(cole.key)).who
    assert.deepEqual(
      await writers(b, 'p/0'),
      [day, sleep.session, `key:${credential.id}:${w.clock().toISOString().slice(0, 10)}`].sort(),
    )
  })

  it('what the same key reads once its 2 hours are over is ordinary work again', async () => {
    const b = await brain()
    const one = await entry(b, cora.key, 'One')
    await open(b, cole.key)
    w.advance(2 * HOUR)
    await read(cole.key, one)
    const at = await w.db.one('SELECT session_id AS s FROM trail WHERE $1 = ANY(result_ids)', [one])
    assert.equal(at?.s, null)
  })
})
