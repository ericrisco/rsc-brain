// What the marks of undone changes, the uses and the sources cost to whoever reads something else (spec
// rsc-brain-memory-candidates; review of its second round): nothing. Two hundred requests in one brain, undoing pages that
// cite one entry, must not slow down the lists of another. Told by what is read, not by how long it takes.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { earnedIn, waitsToCompile } from '../../src/domain/candidates.ts'
import { lapsesAt, notLapsed } from '../../src/domain/lapse.ts'
import { outside, skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, candidateKit, DAY, type Json } from './candidate-kit.ts'

const kit = candidateKit()
const { cora, brain, save, uses, page, propose, undo } = kit

// In a database of its own: what other tests leave changes how PostgreSQL goes about it.
describe('what is undone, used or cited elsewhere costs a reader nothing', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w.close())

  const web = async () => w.web(cora.id)
  const worth = (id: string, f: number) => w.db.query('UPDATE entries SET ev_for = $2 WHERE id = $1', [id, f])
  const strong = async (b: B, title: string) => {
    const id = await save(b, title)
    await uses(b, id, 3, { sameDay: true })
    await worth(id, 9)
    return id
  }

  // Every list, search and context of a brain.
  const readings = async (b: B, id: string) => {
    const of = `/v1/brains/${b.slug}`
    const asked = [
      '/v1/brains',
      '/v1/home',
      `${of}/overview`,
      `${of}/uncompiled`,
      `${of}/sessions?uncompiled=1`,
    ]
    const more = [`${of}/wiki/compile`, `${of}/context`, `${of}/context?task=costly`, `${of}/memory/health`]
    const found = [
      `/v1/search?q=costly&brains=${b.slug}`,
      `/v1/search?q=costly&brains=${b.slug}&include=expired`,
    ]
    const s = await web()
    return [...asked, ...more, ...found, `/v1/entries/${id}`].map((path) => async () => {
      const r = await w.callWeb(s, 'GET', path)
      return r.status === 200 ? '' : `${path}: ${r.text}`
    })
  }

  it('nothing that lists, searches or gives context reads the marks: how many there are costs it nothing', async () => {
    const b = await brain()
    const id = await strong(b, 'Costly')
    await undo((await propose(b, [page('costly', [id])])).undo)
    await w.db.query('UPDATE entries SET compiled = false WHERE id = $1', [id])
    const all = await readings(b, id)
    // With the table shut, whoever reads it waits.
    const waited = await w.db.tx(async (tx) => {
      await tx.query('LOCK TABLE undone_sources IN ACCESS EXCLUSIVE MODE')
      return outside(() =>
        Promise.race([
          (async () => {
            const said: string[] = []
            for (const f of all) said.push(await f())
            return said.filter((x) => x !== '')
          })(),
          new Promise<string[]>((r) => setTimeout(r, 20_000, ['somebody waits for the marks']).unref()),
        ]),
      )
    })
    assert.deepEqual(waited, [])
  })

  it('nor goes through all the uses, or all the sources, because an entry of another brain has most of them', async () => {
    const [a, b] = [await brain(), await brain()]
    const loud = await save(a, 'Loud')
    const quiet: string[] = []
    for (let i = 0; i < 6; i++) quiet.push(await strong(b, `Quiet ${i}`))
    // Useful, and never used: whoever looks for its uses finds none.
    for (let i = 0; i < 6; i++) {
      quiet.push(await save(b, `Never used ${i}`))
      await worth(String(quiet.at(-1)), 9)
    }
    await undo((await propose(b, [page('q', [String(quiet[0])])])).undo)
    await w.db.query(
      'UPDATE entries SET compiled = i.n > 2 FROM unnest($1::text[]) WITH ORDINALITY i(id, n) WHERE i.id = entries.id',
      [quiet],
    )
    await w.db.query(
      `INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state, used_at)
       SELECT 'loud' || i, $1, 'use', $2, 'used', $3 FROM generate_series(1, 4000) i`,
      [loud, a.id, w.clock()],
    )
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_loud' || i, $1, 'loud/' || i, 'topic', 'L', 's', 'b', $2, $2 FROM generate_series(1, 4000) i`,
      [a.id, w.clock()],
    )
    await w.db.query(
      "INSERT INTO page_sources (page_id, entry_id) SELECT 'pg_loud' || i, $1 FROM generate_series(1, 4000) i",
      [loud],
    )
    // The worst there is: nothing else is cited, so PostgreSQL expects every entry to be cited as often.
    await w.db.query('DELETE FROM page_sources WHERE entry_id <> $1', [loud])
    // The rows that PostgreSQL goes through, whole tables too, and not how long it takes.
    const gone = async (sql: string, params: unknown[]) => {
      const [r] = (await w.db.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params)) as [Json]
      type Node = Json & { Plans?: Node[] }
      const sum = (n: Node): number =>
        (['evidence_guards', 'page_sources', 'pages'].includes(String(n['Relation Name']))
          ? (Number(n['Actual Rows']) + Number(n['Rows Removed by Filter'] ?? 0)) * Number(n['Actual Loops'])
          : 0) + (n.Plans ?? []).reduce((x, y) => x + sum(y), 0)
      return sum(((r['QUERY PLAN'] as { Plan: Node }[])[0] as { Plan: Node }).Plan)
    }
    const now = w.clock()
    for (const analyzed of [false, true]) {
      if (analyzed) await w.db.query('ANALYZE')
      const read = {
        waits: await gone(
          `SELECT e.id FROM entries e WHERE e.brain_id = $1 AND ${waitsToCompile('e', 'ARRAY[$1]', '$2')}`,
          [b.id, now],
        ),
        earned: await gone(`SELECT id FROM ${earnedIn('ARRAY[$1]')} x`, [b.id]),
        lapses: await gone(`SELECT ${lapsesAt('e')} FROM entries e WHERE e.brain_id = $1`, [b.id]),
        inForce: await gone(`SELECT 1 FROM entries e WHERE e.brain_id = $1 AND ${notLapsed('e', '$2')}`, [
          b.id,
          new Date(now.getTime() + 90 * DAY),
        ]),
      }
      // Once through a table of 4 000 is fine. Once for each entry is not: a dozen of them would be 48 000.
      for (const [k, n] of Object.entries(read)) assert.ok(n < 4400, `${k}, analyzed: ${analyzed}: ${n} rows`)
    }
  })
})
