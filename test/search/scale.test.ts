// Spec rsc-brain-search-at-scale: search in a large brain, by number and in Catalan. The corpus and its searches were
// fixed before the ranking they measure was written; whoever changes them measures both versions again.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { textIndexOnly } from '../../src/domain/rarity.ts'
import { corpusPage, GROUPS, type Group, SLICE, searches } from '../fixtures/company-corpus.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('the made-up company of the measurements', () => {
  it('is the one the figures were taken with, and every search looks for a page of the slice', () => {
    const pages = Array.from({ length: SLICE }, (_, i) => corpusPage(i))
    const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 12)
    assert.deepEqual([digest(searches()), digest(pages)], ['7646e2f9792d', '568b7f9c2fe7'])
    const there = new Set(pages.map((p) => p.address))
    assert.deepEqual(
      searches().filter((s) => !there.has(s.expected)),
      [],
    )
  })
})

// How many of the forty searches of each group gave their page among the first five in v0.11.0, over the slice
// (scripts/search-quality.ts with BENCH_PAGES=3000), and the least they must give now: more, and in no group fewer. The
// figures at 60 000 pages, with their times, are in the changelog; that run is outside CI.
const BEFORE: Record<Group, number> = {
  number: 8,
  form: 34,
  rare: 1,
  title: 34,
  question: 31,
  plain: 29,
  long: 3,
}
const NOW: Record<Group, number> = {
  number: 39,
  form: 39,
  rare: 37,
  title: 39,
  question: 34,
  plain: 33,
  long: 27,
}

describe('the fixed searches over the slice (CA7)', { skip: skipPg }, () => {
  let w: World
  let key: string

  before(async () => {
    w = await world()
    key = (await w.person('Eric')).key
    await w.call(key, 'POST', '/v1/brains', { slug: 'company', purpose: 'A made-up company.' })
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5(j->>'address'), b.id, j->>'address', j->>'type', j->>'title', j->>'summary', j->>'body',
              $2::timestamptz - ((j->>'age') || ' minutes')::interval, $2::timestamptz - ((j->>'age') || ' minutes')::interval
         FROM brains b, jsonb_array_elements($1::jsonb) j WHERE b.slug = 'company'`,
      [JSON.stringify(Array.from({ length: SLICE }, (_, i) => corpusPage(i))), w.now],
    )
  })
  after(async () => w.close())

  for (const g of GROUPS)
    it(`${g}: at least ${NOW[g]} of 40 among the first five (${BEFORE[g]} before)`, async (t) => {
      assert.ok(NOW[g] > BEFORE[g])
      const missed: string[] = []
      for (const s of searches().filter((x) => x.group === g)) {
        const r = await w.call(key, 'GET', `/v1/search?in=pages&limit=5&q=${encodeURIComponent(s.q)}`)
        assert.equal(r.status, 200, r.text)
        if (!(r.body.items as { address: string }[]).some((h) => h.address === s.expected))
          missed.push(`${s.q} → ${s.expected}`)
      }
      t.diagnostic(`${g}: ${40 - missed.length} of 40`)
      assert.ok(40 - missed.length >= NOW[g], missed.join('\n'))
    })

  it('is not compiled by the server, which would take longer than the search, and only the search says so', async () => {
    const jit = "SELECT current_setting('jit') AS jit, current_setting('enable_seqscan') AS walks"
    await w.db.tx(async (tx) => {
      await tx.query('SET LOCAL jit = on')
      await textIndexOnly(tx)
      assert.deepEqual(await tx.query(jit), [{ jit: 'off', walks: 'off' }])
    })
    assert.equal((await w.db.query<{ walks: string }>(jit))[0]?.walks, 'on')
  })
})
