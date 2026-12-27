// Undoing a Sleep while others work (spec rsc-brain-sleep, S9; the order of locks: src/domain/wiki/turn.ts). It writes in many
// pages and many entries, and whoever relates two entries, or saves saying what they used, takes no turn: nobody waits for
// somebody who waits for them.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { closeIdle } from '../../src/domain/sessions.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, pages, propose, edit, create, entry, relate, undoSleep, cole, cora, fab } = kit

describe('undoing a Sleep while others work', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start({ pool: 10 })
  })
  after(async () => w?.close())

  const cites = (...ids: (string | undefined)[]) => ids.map((entryId) => ({ entryId }))
  const some = async (b: B, many: number) => {
    const out: string[] = []
    for (let i = 0; i < many; i++) out.push(await entry(b, cora.key, `Note ${i} of ${b.slug}`))
    return out.sort()
  }

  it('it takes all the entries it will write in at once and in order: while it waits for the first, it holds none', async () => {
    const b = await brain()
    await pages(b, 3)
    const [first, second, third, fourth] = (await some(b, 4)) as [string, string, string, string]
    const { sleep } = await open(b, cole.key)
    // The last change, which goes first, cites the last ones.
    await propose(b, cole.key, [{ ...edit('p/0', 1), sources: cites(first) }])
    await propose(b, cole.key, [{ ...edit('p/1', 1), sources: cites(third) }])
    ok(await relate(b, cole.key, fourth, second))
    await done(sleep.id, cole.key)
    const { going } = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [first])
      const going = outside(() => undoSleep(sleep.id))
      assert.ok(await waitsFor(db, going))
      for (const id of [second, third, fourth])
        await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [id])
      return { going }
    })
    assert.equal((ok(await going).undone as Json[]).length, 2)
    // The two that it joined are among them.
    const other = (await open(b, cole.key)).sleep
    ok(await propose(b, cole.key, [{ ...edit('p/2', 1), sources: cites(fourth) }]))
    ok(await relate(b, cole.key, first, second))
    await done(other.id, cole.key)
    const again = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [second])
      const going = outside(() => undoSleep(other.id))
      assert.ok(await waitsFor(db, going))
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [fourth])
      return { going }
    })
    ok(await again.going)
  })

  it('crossed with whoever relates, saves, proposes and closes, many times over the same entries, nobody waits for ever', async () => {
    const b = await brain()
    const e = await some(b, 8)
    await kit.letWrite(b, fab.key)
    const failed: string[] = []
    const check = (what: string) => (r: Call) => {
      // Told what is not as they saw it is an answer; that the server could not, is not.
      if (r.status >= 500) failed.push(`${what}: ${r.status} ${r.text}`)
      return r
    }
    let undone = 0
    for (let i = 0; i < 15; i++) {
      w.advance(61_000)
      const [x, y, z, v] = [0, 1, 2, 3].map((k) => e[(i * 3 + k * 5) % 8]) as [string, string, string, string]
      await kit.byHand(b, create(`q/${i}`, { sources: cites(z) }))
      const { sleep } = await open(b, cole.key)
      ok(await propose(b, cole.key, [{ ...edit(`q/${i}`, 1), sources: cites(x, y) }]))
      ok(await propose(b, cole.key, [create(`n/${i}`, { sources: cites(v, z) })]))
      await relate(b, cole.key, x, y)
      await relate(b, cole.key, z, v)
      await done(sleep.id, cole.key)
      const next = (await open(b, cole.key)).sleep
      const save = (key: string, used: string[]) =>
        w.call(key, 'POST', `/v1/brains/${b.slug}/entries`, {
          type: 'note',
          title: `Seen ${i} by ${key.slice(-4)}`,
          content: `Seen ${i}, ${key.slice(-4)}.`,
          used,
        })
      const undo =
        i % 3 === 2 ? w.call(fab.key, 'POST', `/v1/sleeps/${sleep.id}/undo`, {}) : undoSleep(sleep.id)
      const [r] = await Promise.all([
        undo.then(check('undo')),
        relate(b, cora.key, y, x, { kind: 'contradicts' }).then(check('relate')),
        relate(b, cora.key, v, x).then(check('relate')),
        relate(b, fab.key, z, y).then(check('relate')),
        save(cora.key, [v, y, x]).then(check('save')),
        save(fab.key, [x, z]).then(check('save')),
        propose(b, fab.key, [create(`m/${i}`, { sources: cites(y, v) })]).then(check('propose')),
        kit.tryDone(next.id, cole.key).then(check('close')),
        closeIdle(w.db, w.clock()),
      ])
      if (r?.status === 200) undone += 1
      // No entry supersedes itself, through however many.
      const loop = await w.db.query(
        `WITH RECURSIVE c(id, at) AS (SELECT id, superseded_by FROM entries WHERE brain_id = $1 AND superseded_by IS NOT NULL
           UNION SELECT c.id, e.superseded_by FROM c JOIN entries e ON e.id = c.at WHERE e.superseded_by IS NOT NULL)
         SELECT id FROM c WHERE id = at`,
        [b.id],
      )
      assert.deepEqual(loop, [])
    }
    assert.deepEqual(failed, [])
    assert.ok(undone > 11, `${undone} undone`)
    await w.db.query('SELECT pg_stat_force_next_flush()')
    const n = await outside(() =>
      w.db.one<{ n: number }>(
        'SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()',
      ),
    )
    assert.equal(n?.n, 0)
  })
})
