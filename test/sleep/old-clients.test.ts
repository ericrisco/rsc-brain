// Whoever opens no Sleep works as in v0.23.0 (spec rsc-brain-sleep, S14): the kind of work «sleep» of a session is only a
// label, a session named where it said nothing says nothing, and there are no limits of pages nor on what may be done.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, ok, session, entry, cole, fab } = kit

describe('whoever opens no Sleep (S14)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('a session of the kind «sleep», as many as they like: it opens no Sleep and stands in nobody’s way', async () => {
    const b = await brain()
    const mine = [
      await session(b, cole.key, { work: 'sleep' }),
      await session(b, cole.key, { work: 'sleep' }),
    ]
    await session(b, fab.key, { work: 'sleep' })
    assert.deepEqual(await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [b.id]), [])
    // It takes what its key writes, as always, and may forget.
    const e = await entry(b, cole.key, 'One')
    assert.ok(mine.includes(await kit.sessionOf(e)))
    ok(await w.call(cole.key, 'POST', `/v1/entries/${e}/forget`, { reason: 'Not so.' }))
    assert.equal((await open(b, fab.key)).resumed, false)
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${mine[0]}/summary`, { content: 'Done.' }))
  })

  it('it compiles and cares for the wiki past 20 pages, and nothing it does is of a Sleep, though another key does one', async () => {
    const b = await brain()
    await open(b, fab.key)
    const ops = Array.from({ length: 25 }, (_, i) => kit.create(`p/${i}`))
    const out = ok(await kit.propose(b, cole.key, ops, { maintenance: true, session: 'ses_000000000000' }))
    assert.equal((out.pages as Json[]).length, 25)
    // Whatever it said in "session", which these took no notice of, is no mistake now.
    for (const [i, session] of ['mine', 'x'.repeat(300), 42, null, { id: 1 }].entries())
      ok(await kit.propose(b, cole.key, [kit.edit(`p/${i}`, 1)], { session }))
    const e = await entry(b, cole.key, 'Two')
    ok(await w.call(cole.key, 'POST', `/v1/entries/${e}/forget`, { reason: 'Not so.' }))
    const of = await w.db.one(
      `SELECT (SELECT count(*)::int FROM wiki_changes WHERE brain_id = $1 AND sleep_id IS NULL) AS free,
              (SELECT count(*)::int FROM wiki_changes WHERE brain_id = $1) AS all`,
      [b.id],
    )
    assert.deepEqual({ ...of }, { free: 6, all: 6 })
  })
})
