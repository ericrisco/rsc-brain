// A cleanup with permission is kept as a Sleep is, and it is not one (spec rsc-brain-cleanup-with-permission; plan §2.6, §2.7):
// there is one of the two at a time, it changes more, a person stops it in the same way, and the hours and the news of the
// Sleep do not move with it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { CLEANUP, SLEEP } from '../../src/domain/sleep.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, edit, entry, ok, pages, propose, refused, tryDone, tryOpen, undoSleep, cole, cora, fab } = kit

describe('a cleanup is no Sleep', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const cleanup = async (b: B) => {
    const { sleep } = await kit.open(b, cole.key)
    await w.db.query("UPDATE sleeps SET kind = 'cleanup' WHERE id = $1", [sleep.id])
    return sleep
  }
  const status = async (b: B) => ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/sleep`)) as Json
  const end = (id: string) => w.callWeb(cora.web, 'POST', `/v1/sleeps/${id}/end`, {})

  it('L14: closing it moves neither the 24 hours, nor what was seen, nor since when a Sleep is due', async () => {
    const b = await brain()
    await kit.done((await kit.open(b, cole.key)).sleep.id, cole.key)
    for (let i = 0; i < 20; i++) await entry(b, cole.key, `Note ${i} of the harbour ${i * 7}`)
    w.advance(25 * HOUR)
    const was = await status(b)
    assert.equal(was.due, true)
    const [state, last] = [await kit.stateOf(b), was.last as Json]
    const it = await cleanup(b)
    const out = ok(await tryDone(it.id, cole.key)) as { sleep: Json; nextFrom: string | null }
    assert.deepEqual([out.sleep.kind, out.sleep.state, out.nextFrom], ['cleanup', 'closed', null])
    assert.deepEqual(await kit.stateOf(b), state)
    const now = await status(b)
    assert.deepEqual([now.due, now.since, now.last], [true, was.since, last])
    const memory = ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/memory/health`)) as Json
    assert.equal((memory.sleep as Json).id, last.id)
    const summary = await w.db.one(
      'SELECT e.title FROM entries e JOIN sleeps s ON s.session_id = e.session_id WHERE s.id = $1',
      [it.id],
    )
    assert.equal(summary?.title, 'Cleanup')
  })

  it('there is one of the two at a time, and whoever asks is told which', async () => {
    const b = await brain()
    const it = await cleanup(b)
    const other = refused(await tryOpen(b, fab.key), 409, 'sleep_taken')
    assert.match(other.message, /^"Cole", with the key .*, is doing a cleanup in "/)
    const own = refused(await tryOpen(b, cole.key), 409, 'cleanup_open')
    assert.match(own.howToProceed, /brain_sleep_done/)
    // The curators see it, so that they can stop it before it has changed anything.
    const now = await status(b)
    assert.deepEqual(
      [now.running, now.current].map((x) => (x as Json).kind),
      ['cleanup', 'cleanup'],
    )
    assert.equal((now.current as Json).id, it.id)
    await kit.done(it.id, cole.key)
    assert.equal('kind' in (await kit.open(b, cole.key)).sleep, false)
  })

  it('a person stops it as a Sleep: its agent is told, and begins neither unless the person asks', async () => {
    const b = await brain()
    await pages(b, 1)
    const it = await cleanup(b)
    ok(await propose(b, cole.key, [edit('p/0', 1)]))
    ok(await undoSleep(it.id))
    const e = refused(await tryDone(it.id, cole.key), 409, 'sleep_ended')
    assert.match(e.message, /^"Cora" stopped that cleanup and undid it/)
    assert.match(refused(await tryOpen(b, cole.key), 409, 'sleep_stopped').message, /stopped that cleanup/)
    ok(await end((await kit.open(b, cole.key, { again: true })).sleep.id))
  })

  it('one that ran out of time says that the permission ended with it', async () => {
    const b = await brain()
    const it = await cleanup(b)
    w.advance(2 * HOUR + 1)
    ok(await tryOpen(b, fab.key))
    const e = refused(await tryDone(it.id, cole.key), 409, 'sleep_ended')
    assert.match(e.message, /^That cleanup ended half done/)
    assert.match(e.howToProceed, /permission ended.*list what is blocked again/)
  })

  it('it changes 100 pages, a Sleep 20; and it corrects, forgets and purges nothing either', async () => {
    const b = await brain()
    await pages(b, 2)
    assert.equal((await kit.open(b, cole.key)).sleep.pages.left, SLEEP.pages)
    const it = await cleanup(b)
    ok(await propose(b, cole.key, [edit('p/0', 1)]))
    // As if it had changed 99 others.
    await w.db.query(
      "UPDATE sleeps SET page_ids = page_ids || ARRAY(SELECT 'x' || i FROM generate_series(1, 99) i) WHERE id = $1",
      [it.id],
    )
    const e = refused(await propose(b, cole.key, [edit('p/1', 1)]), 409, 'sleep_full')
    assert.match(e.message, /^A cleanup changes 100 pages at most/)
    assert.deepEqual(e.pages, ['p/1'])
    ok(await propose(b, cole.key, [edit('p/0', 2)]))
    const own = await entry(b, cole.key, 'Mine')
    const no = refused(
      await w.call(cole.key, 'POST', `/v1/entries/${own}/forget`, { reason: 'Old.' }),
      403,
      'sleep_may_not',
    )
    assert.match(no.message, /^A cleanup does not forget/)
  })

  // Many changes as one that was made, each writing as many pages.
  const as = async (sleep: string, changes: number, writes: number) => {
    const [c] = await w.db.query('SELECT id FROM wiki_changes WHERE sleep_id = $1', [sleep])
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order)
       SELECT id || '-' || i, brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, i + 1
         FROM wiki_changes, generate_series(1, $2::int) i WHERE id = $1`,
      [c?.id, changes - 1],
    )
    const cols = (
      await w.db.query(
        "SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'wiki_change_parts' AND column_name NOT IN ('change_id', 'part')",
      )
    ).map((r) => String(r.c))
    await w.db.query(
      `INSERT INTO wiki_change_parts (change_id, part, ${cols.join(', ')})
       SELECT x.change_id, i, ${cols.map((n) => `x.${n}`).join(', ')} FROM wiki_change_parts x, generate_series(1, $2::int) i WHERE x.change_id = $1`,
      [c?.id, writes - 1],
    )
  }

  it('it makes 100 changes, and no more; what it made it may still undo', async () => {
    const b = await brain()
    await pages(b, 2)
    await kit.letWrite(b, cole.key)
    const it = await cleanup(b)
    const { undo } = ok(await propose(b, cole.key, [edit('p/0', 1)])) as Json
    await as(it.id, CLEANUP.changes - 1, 1)
    ok(await propose(b, cole.key, [edit('p/1', 1)]))
    const e = refused(await propose(b, cole.key, [edit('p/1', 2)]), 409, 'sleep_full')
    assert.match(e.message, /^A cleanup makes 100 changes at most/)
    // Without the standing permission a key undoes nothing, so it is not told that it may.
    assert.doesNotMatch(e.howToProceed, /undo/)
    ok(await kit.undoChange(undo, cole.key))
  })

  it('and it writes pages 800 times, all its changes together, so that undoing it does not take long', async () => {
    const b = await brain()
    await pages(b, 3)
    await kit.letWrite(b, cole.key)
    const it = await cleanup(b)
    const { undo } = ok(await propose(b, cole.key, [edit('p/0', 1)])) as Json
    await as(it.id, 1, CLEANUP.writes - 1)
    const e = refused(await propose(b, cole.key, [edit('p/1', 1), edit('p/2', 1)]), 409, 'sleep_full')
    assert.match(e.message, /^A cleanup writes pages 800 times at most.*did 799/)
    assert.equal(await kit.revision(b, 'p/1'), 1)
    ok(await propose(b, cole.key, [edit('p/1', 1)]))
    refused(await propose(b, cole.key, [edit('p/2', 1)]), 409, 'sleep_full')
    // Full, it may still undo each change it made.
    const [last] = await w.db.query(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC',
      [it.id],
    )
    ok(await kit.undoChange(String(last?.id), cole.key))
    refused(await propose(b, cole.key, [edit('p/2', 1)]), 409, 'sleep_full')
    await w.db.query('DELETE FROM wiki_change_parts WHERE change_id = $1 AND part > 0', [undo])
    ok(await kit.undoChange(undo, cole.key))
  })

  it('what it writes by undoing an undo of its own counts as any change', async () => {
    const b = await brain()
    await pages(b, 3)
    await kit.letWrite(b, cole.key)
    const it = await cleanup(b)
    const newest = async () =>
      String(
        (
          await w.db.one(
            'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
            [it.id],
          )
        )?.id,
      )
    ok(await propose(b, cole.key, [edit('p/0', 1)]))
    ok(await kit.undoChange(await newest(), cole.key))
    ok(await kit.undoChange(await newest(), cole.key))
    // As if doing it again had written in all the pages there may be but the first.
    const redone = await newest()
    const cols = (
      await w.db.query(
        "SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'wiki_change_parts' AND column_name NOT IN ('change_id', 'part')",
      )
    ).map((r) => String(r.c))
    await w.db.query(
      `INSERT INTO wiki_change_parts (change_id, part, ${cols.join(', ')})
       SELECT x.change_id, i, ${cols.map((n) => `x.${n}`).join(', ')} FROM wiki_change_parts x, generate_series(1, $2::int) i WHERE x.change_id = $1`,
      [redone, CLEANUP.writes - 2],
    )
    assert.match(refused(await propose(b, cole.key, [edit('p/1', 1)]), 409, 'sleep_full').message, /did 800/)
    // And that redo it may undo, for it is of a change of its own.
    await w.db.query('DELETE FROM wiki_change_parts WHERE change_id = $1 AND part > 0', [redone])
    ok(await propose(b, cole.key, [edit('p/1', 1)]))
  })

  it('the correction of an undone cleanup, and what stands in its way, call it a cleanup', async () => {
    const b = await brain()
    await pages(b, 1)
    const it = await cleanup(b)
    ok(await propose(b, cole.key, [edit('p/0', 1)]))
    await kit.byHand(b, edit('p/0', 2, 'By hand.'))
    const no = refused(await undoSleep(it.id), 409, 'undo_conflict')
    assert.match(no.message, /after this cleanup/)
    assert.doesNotMatch(`${no.message} ${no.howToProceed}`, /Sleep/)
    ok(await undoSleep(it.id, { overwrite: ['p/0'], comment: 'Not so.' }))
    const said = await w.db.one("SELECT title FROM entries WHERE brain_id = $1 AND type = 'correction'", [
      b.id,
    ])
    assert.equal(said?.title, 'Undone: Cleanup')
  })
})
