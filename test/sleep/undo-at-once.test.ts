// Undoing a Sleep while others work (spec rsc-brain-sleep, S9; the order of locks: src/domain/wiki/turn.ts). It writes in many
// pages and many entries, and whoever relates two entries, or saves saying what they used, takes no turn: nobody waits for
// somebody who waits for them.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type Db, openPool, type Pool } from '../../src/db/db.ts'
import { closeIdle } from '../../src/domain/sessions.ts'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { MODERN } from '../../src/mcp/server.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const {
  brain,
  open,
  done,
  ok,
  pages,
  propose,
  edit,
  create,
  entry,
  relate,
  undoSleep,
  cole,
  cora,
  fab,
  rita,
} = kit

describe('undoing a Sleep while others work', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start({ pool: 10 })
  })
  after(async () => w?.close())

  // Until so many wait for a lock in this database, and not for more than 10 seconds.
  const blocked = (many: number) =>
    outside(async () => {
      for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
        const rows = await w.db.query(
          'SELECT DISTINCT l.pid FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = current_database()',
        )
        if (rows.length >= many) return
      }
      throw new Error(`${many} do not wait`)
    })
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

  it('the entries that its pages cited before it are taken with them, in the same order', async () => {
    const b = await brain()
    const [before, now] = (await some(b, 2)) as [string, string]
    await kit.byHand(b, create('p/0', { sources: cites(before) }))
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [{ ...edit('p/0', 1), sources: cites(now) }]))
    await done(sleep.id, cole.key)
    const { going } = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [before])
      const going = outside(() => undoSleep(sleep.id))
      assert.ok(await waitsFor(db, going))
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [now])
      return { going }
    })
    ok(await going)
  })

  it('text purged while it waited: nothing is undone nor ended, when it has a comment also if it was of an entry', async () => {
    for (const [what, comment, stops] of [
      ['page', undefined, true],
      ['page', 'It quotes.', true],
      ['entry', 'It quotes.', true],
      ['entry', undefined, false],
    ] as const) {
      const b = await brain()
      await pages(b, 1)
      const { sleep } = await open(b, cole.key)
      ok(await propose(b, cole.key, [edit('p/0', 1)]))
      const e = await entry(b, cora.key, `Private ${b.slug}`)
      const { going } = await w.db.tx(async (db) => {
        await wikiTurn(db, b.id)
        const going = outside(() => undoSleep(sleep.id, comment ? { comment } : {}))
        assert.ok(await waitsFor(db, going))
        if (what === 'page')
          await db.query('UPDATE brains SET wiki_purges = wiki_purges + 1 WHERE id = $1', [b.id])
        else await db.query("UPDATE entries SET state = 'purged' WHERE id = $1", [e])
        return { going }
      })
      const r = await going
      const where = `${what}, ${comment}`
      if (stops) kit.refused(r, 409, 'purged_meanwhile')
      else ok(r)
      assert.equal(await kit.revision(b, 'p/0'), stops ? 2 : 3, where)
      assert.equal((await kit.row(sleep.id)).state, stops ? 'open' : 'left', where)
    }
  })

  it('one still open, and the sweep of the idle sessions or its own close at once: it ends once, and nobody waits for ever', async () => {
    for (const other of ['sweep', 'close'])
      for (const first of ['undo', other]) {
        const b = await brain()
        await pages(b, 1)
        const { sleep } = await open(b, cole.key)
        ok(await propose(b, cole.key, [edit('p/0', 1)]))
        if (other === 'sweep') w.advance(24 * HOUR)
        const calls: (() => Promise<unknown>)[] = [
          () => undoSleep(sleep.id),
          () => (other === 'sweep' ? closeIdle(w.db, w.clock()) : kit.tryDone(sleep.id, cole.key)),
        ]
        if (first !== 'undo') calls.reverse()
        const { going } = await w.db.tx(async (db) => {
          // Both come to the session, or to the turn, one behind the other.
          if (other === 'close') await wikiTurn(db, b.id)
          else await db.query('SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE', [sleep.session])
          const going: Promise<unknown>[] = []
          for (const call of calls) {
            const one = outside(call)
            going.push(one)
            if (other === 'close') assert.ok(await waitsFor(db, one, going.length))
            else await blocked(going.length)
          }
          return { going }
        })
        const out = await Promise.all(going)
        const where = `${other}, ${first} first`
        assert.equal((out[calls.length === 2 && first === 'undo' ? 0 : 1] as Call).status, 200, where)
        assert.equal(await kit.revision(b, 'p/0'), 3, where)
        const state = other === 'close' && first !== 'undo' ? 'closed' : 'left'
        assert.equal((await kit.row(sleep.id)).state, state, where)
        const said = await w.db.query(
          "SELECT 1 FROM events WHERE kind = 'session.closed' AND target_id = $1",
          [sleep.session],
        )
        assert.equal(said.length, 1, where)
      }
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

// One caller has four of the connections of everybody at most (src/http/turns.ts), as with the searches: undoing a Sleep takes
// long, also when it is refused, and those who wait for it wait with a connection.
describe('undoing Sleeps over and over', { skip: skipPg }, () => {
  let w: World
  let holder: Pool
  before(async () => {
    w = await kit.start({ pool: 5 })
    holder = openPool(w.url, { max: 2 })
  })
  after(async () => {
    await holder?.close()
    await w?.close()
  })

  const mcp = (key: string, name: string, args: Json) =>
    w.raw('POST', '/mcp', {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      },
      headers: {
        authorization: `Bearer ${key}`,
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
    })

  it('a key that asks for it many times at once, by HTTP and by MCP, leaves the other brains answered', async () => {
    const [b, other] = [await brain(), await brain()]
    await pages(b, 1)
    await pages(other, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const change = ok(await propose(b, cole.key, [edit('p/0', 1)])).undo as string
    const undo = `/v1/sleeps/${sleep.id}/undo`
    const asked = [
      () => w.call(cole.key, 'POST', undo, {}),
      () => mcp(cole.key, 'brain_undo', { id: sleep.id }),
      () => w.call(cole.key, 'POST', `/v1/wiki/changes/${change}/undo`, {}),
      () => mcp(cole.key, 'brain_undo', { id: change }),
      () => w.call(cole.key, 'POST', `/v1/sleeps/${sleep.id}/done`, { summary: 'So.' }),
    ]
    const count = async (db: Db) =>
      Number(
        (
          await db.one(
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          )
        )?.n,
      )
    // Each kind by itself, and then all together: while somebody else has the turn, none of them ends.
    const end = () => w.call(cora.key, 'POST', `/v1/sleeps/${sleep.id}/end`, {})
    for (const some of [...asked.map((one) => [one]), asked, [end]]) {
      const { going } = await holder.tx(async (db) => {
        await wikiTurn(db, b.id)
        const going = outside(() => Array.from({ length: 12 }, (_, i) => some[i % some.length]?.()))
        let most = 0
        for (let quiet = 0; quiet < 30; quiet++) {
          const n = await outside(() => count(holder))
          if (n > most) [most, quiet] = [n, 0]
          await new Promise((r) => setTimeout(r, 10))
        }
        assert.equal(most, 4)
        const read = await outside(() => w.call(rita.key, 'GET', `/v1/brains/${other.slug}/pages/p/0`))
        assert.equal(read.status, 200, read.text)
        return { going }
      })
      for (const r of await Promise.all(going)) assert.ok((r?.status ?? 500) < 500, r?.text)
    }
  })
})
