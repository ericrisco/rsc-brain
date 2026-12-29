// Spec rsc-brain-cleanup-with-permission: in a wiki of 80,000 pages where 1,000 proposals wait, and where 5,000 do, what is
// blocked is listed in under 2 seconds, the first time and going on after a list; and a cleanup is opened with a list of 100
// things, and a proposal approved in it. How long these two take is said, with a wide limit: others wait for the turn meanwhile.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { cleanupKit, type Listed, type Opened } from '../cleanup/kit.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { fill, slower } from './large.ts'

const kit = cleanupKit()
const { brain, cole, cora, edit, entry, ok, review } = kit
const LIMIT_MS = 2000
// Of what is done in the turn: others wait 15 seconds for it at most.
const IN_TURN_MS = 5000

describe('what is blocked in a very large brain', { skip: skipPg }, () => {
  let w: World
  let b: B
  let model: string
  let first: string
  before(async () => {
    w = await kit.start()
    b = await brain()
    first = await entry(b, cole.key, 'First')
    await fill(w, b, first, cole.id)
    // One page in 50 is protected, and 300 are corrected.
    await w.db.query(
      'UPDATE pages SET protected = true, protected_by = $1, protected_at = $2 WHERE substr(id, 2)::int % 50 = 3',
      [cora.id, w.clock()],
    )
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at, refs)
       SELECT 'ent_c' || i, brain_id, session_id, 'correction', 'Correction ' || i, 'It is not so.', $2, credential_id, 'c' || i,
              created_at, updated_at, ARRAY['page:' || (SELECT address FROM pages WHERE id = 'l' || (i * 100 + 7))]
         FROM entries CROSS JOIN generate_series(1, 300) i WHERE id = $1`,
      [first, cora.id],
    )
    // The titles of this wiki are so alike that the answer to a proposal is cut: its id is read apart.
    ok(await kit.propose(b, cole.key, [edit('l40/art-13', 1)], { title: 'The model' }))
    model = String((await w.db.one('SELECT id FROM proposals WHERE brain_id = $1', [b.id]))?.id)
    await w.db.query('DELETE FROM proposal_ops WHERE proposal_id = $1', [model])
    await w.db.query('VACUUM ANALYZE')
  })
  after(async () => w?.close())

  // So many proposals that wait, of two parts each, in protected pages: some of them in one page.
  const fillWaiting = async (n: number) => {
    await w.db.query(
      `INSERT INTO proposals SELECT (jsonb_populate_record(p, jsonb_build_object('id', 'prp_' || lpad(i::text, 6, '0'),
           'title', 'Hours of the boats ' || i, 'created_at', p.created_at + i * interval '1 second'))).*
         FROM proposals p CROSS JOIN generate_series(1, $2::int) i WHERE p.id = $1 ON CONFLICT DO NOTHING`,
      [model, n],
    )
    await w.db.query(
      `WITH at AS (SELECT address, row_number() OVER (ORDER BY id) - 1 AS k, count(*) OVER () AS n FROM pages WHERE protected)
       INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
       SELECT 'prp_' || lpad(i::text, 6, '0'), j, CASE j WHEN 0
                THEN jsonb_build_object('op', 'edit', 'address', x.address, 'baseRevision', 1, 'reason', 'New.',
                                        'body', repeat('What is known of the boats now. ', 60))
                ELSE jsonb_build_object('op', 'link', 'address', x.address, 'kind', 'related', 'to', 'l40', 'reason', 'So.') END,
              'pending', 'protected'
         FROM generate_series(1, $1::int) i CROSS JOIN generate_series(0, 1) j JOIN at x ON x.k = (i * 7 + j) % x.n
       ON CONFLICT DO NOTHING`,
      [n],
    )
    await w.db.query('VACUUM ANALYZE proposals')
    await w.db.query('VACUUM ANALYZE proposal_ops')
  }
  const timed = async <T>(f: () => Promise<T>): Promise<[T, number]> => {
    const from = performance.now()
    return [await f(), Math.round(performance.now() - from)]
  }
  // The best of a few: the machine of the tests runs other things too.
  const best = async <T>(f: () => Promise<T>): Promise<[T, number]> => {
    let out = await timed(f)
    for (let i = 0; i < 3; i++) {
      const next = await timed(f)
      out = [next[0], Math.min(out[1], next[1])]
    }
    return out
  }
  const path = () => `/v1/brains/${b.slug}/cleanup`

  for (const n of [1000, 5000])
    it(`with ${n} proposals that wait`, async (t) => {
      await fillWaiting(n)
      const [one, listed] = await best(
        async () => ok(await w.call(cora.key, 'GET', path())) as unknown as Listed,
      )
      assert.equal(one.proposals.length + one.pages.length, 100)
      // Each goes on after the one before, as an agent would.
      let list = one.list.id
      const [two, went] = await best(async () => {
        const l = ok(await w.call(cora.key, 'GET', `${path()}?after=${list}`)) as unknown as Listed
        list = l.list.id
        return l
      })
      assert.ok(two.list.total >= n && two.proposals.length > 0)
      const then = await slower(w)
      const [s, opened] = await timed(
        async () => ok(await kit.tryClean(b, { list, items: 'all' })) as unknown as Opened,
      )
      assert.equal(s.permit.proposals.length + s.permit.pages.length, 100)
      const did: number[] = []
      for (const id of s.permit.proposals.slice(0, 5)) {
        const { fingerprint } = ok(await review(id)) as Json
        const [r, ms] = await timed(() =>
          w.call(cora.key, 'POST', `/v1/proposals/${id}/approve`, { fingerprint, session: s.sleep.session }),
        )
        ok(r)
        did.push(ms)
      }
      await kit.done(s.sleep.id, cora.key)
      const approved = Math.min(...did)
      // To the end: each list is told apart from more and more that was shown, and from how it was.
      const walk: number[] = []
      for (let left = 1; left > 0 && walk.length < 60; ) {
        const [l, ms] = await timed(
          async () => ok(await w.call(cora.key, 'GET', `${path()}?after=${list}`)) as unknown as Listed,
        )
        list = l.list.id
        left = l.list.remaining
        walk.push(ms)
      }
      const last = Math.min(...walk.slice(-4))
      const times = Math.max(then, await slower(w))
      t.diagnostic(
        `${n} wait: the list ${listed} ms, after another ${went} ms, opening with 100 things ${opened} ms, approving one ${did.join(', ')} ms; to the end, ${walk.length} lists, the last ones ${walk.slice(-4).join(', ')} ms; the machine, ${times.toFixed(1)} times slower than when quiet`,
      )
      assert.ok(listed < LIMIT_MS * times, `the list: ${listed} ms`)
      assert.ok(went < LIMIT_MS * times, `the list after another: ${went} ms`)
      assert.ok(walk.length < 60 && last < LIMIT_MS * times, `the last list: ${last} ms`)
      assert.ok(opened < IN_TURN_MS * times, `opening: ${opened} ms`)
      assert.ok(approved < IN_TURN_MS * times, `approving: ${approved} ms`)
    })
})
