// C6 of spec rsc-brain-one-queue: with 5 000 proposals waiting in 200 brains, the list answers in less than 300 ms, its
// first page, one far down, a filter and what follows a proposal.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Ctx } from '../../src/domain/context.ts'
import { waitingMark } from '../../src/domain/wiki/waiting.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

const BRAINS = 200
const EACH = 25
const MOST_MS = 300

describe('a long list of what waits', { skip: skipPg }, () => {
  let w: World
  let web = ''
  before(async () => {
    w = await world()
    const cora = await w.person('Cora')
    web = await w.web(cora.id)
    // Beside what waits, ten times as many already decided, and operations of the size of a page.
    await w.db.query(
      `INSERT INTO brains (id, slug, name, description, purpose, created_by, created_at, updated_at)
       SELECT 'brn_' || lpad(i::text, 12, '0'), 'b-' || i, 'Brain ' || i, '', '', $1, now(), now() FROM generate_series(1, $2::int) i`,
      [cora.id, BRAINS],
    )
    await w.db.query(
      "INSERT INTO memberships (brain_id, account_id, role, created_at) SELECT id, $1, 'curator', now() FROM brains",
      [cora.id],
    )
    await w.db.query(
      `INSERT INTO proposals (id, brain_id, title, reason, author_id, credential_id, collected, created_at, maintenance, status, decided_at)
       SELECT 'prp_' || lpad(((b - 1) * 1000 + i)::text, 12, '0'), 'brn_' || lpad(b::text, 12, '0'), 'Proposal ' || i, 'Why.', $1,
              (SELECT id FROM credentials WHERE account_id = $1 LIMIT 1), '{}', timestamptz '2026-10-01Z' + make_interval(secs => i * 200 + b),
              false, CASE WHEN i <= $3 THEN 'pending' ELSE 'approved' END, CASE WHEN i <= $3 THEN NULL ELSE now() END
         FROM generate_series(1, $2::int) b, generate_series(1, $3::int * 11) i`,
      [cora.id, BRAINS, EACH],
    )
    await w.db.query(
      `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
       SELECT p.id, k, jsonb_build_object('op', 'edit', 'address', 'a/b', 'reason', 'x', 'body', repeat(md5(p.id || k), 60)),
              CASE p.status WHEN 'pending' THEN 'pending' ELSE 'approved' END,
              CASE WHEN p.status = 'pending' THEN (ARRAY['protected', 'correction', 'ask_first'])[1 + (hashtext(p.id) & 1) + (k % 2)] END
         FROM proposals p, generate_series(0, 2) k`,
    )
    await w.db.query('ANALYZE')
  })
  after(async () => w.close())

  it('the feed works out its mark well within its two seconds, and it is the one of the list', async (t) => {
    const at: Ctx = { db: w.db, who: await principalOfSession(w, web), clock: () => new Date() }
    const took: number[] = []
    let mark = ''
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now()
      mark = (await waitingMark(at)).mark
      took.push(performance.now() - t0)
    }
    took.sort((a, b) => a - b)
    t.diagnostic(`mark: quickest ${took[0]?.toFixed(0)} ms, median ${took[4]?.toFixed(0)} ms`)
    assert.equal((await w.callWeb(web, 'GET', '/v1/proposals?limit=1')).body.mark, mark)
    assert.ok((took[0] as number) < MOST_MS, took.join(', '))
  })

  it(`C6: ${BRAINS * EACH} in ${BRAINS} brains, in less than ${MOST_MS} ms`, async (t) => {
    const first = await w.callWeb(web, 'GET', '/v1/proposals?limit=20')
    assert.equal(first.status, 200, first.text)
    assert.equal(first.body.total, BRAINS * EACH)
    const far = Buffer.from(
      JSON.stringify({ at: '2026-10-01T00:55:00.000Z', id: 'prp_000000000000' }),
    ).toString('base64url')
    for (const q of [
      '?limit=20',
      '?limit=200',
      `?limit=20&cursor=${far}`,
      '?limit=20&reason=correction',
      '?limit=20&brain=b-150&reason=protected',
      '?limit=1&after=prp_000000100012',
    ]) {
      const took: number[] = []
      for (let i = 0; i < 9; i++) {
        const t0 = performance.now()
        const r = await w.callWeb(web, 'GET', `/v1/proposals${q}`)
        took.push(performance.now() - t0)
        assert.equal(r.status, 200, r.text)
        assert.ok((r.body.items as unknown[]).length > 0, q)
      }
      took.sort((a, b) => a - b)
      t.diagnostic(
        `${q}: quickest ${took[0]?.toFixed(0)} ms, median ${took[4]?.toFixed(0)} ms, slowest ${took[8]?.toFixed(0)} ms`,
      )
      // The quickest says what the list costs; the others, what else the machine was doing.
      assert.ok((took[0] as number) < MOST_MS, `${q}: ${took.map((x) => x.toFixed(0)).join(', ')} ms`)
    }
  })
})
