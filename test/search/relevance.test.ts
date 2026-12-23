// Spec learning-memory CA-D17 and CA-U4: the order by value finds, among the first five, at least as many of the answers of
// the closed set (test/fixtures/relevance) as rsc-brain 0.13.2 did, in each half, with search by meaning on and off.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { measure, relevanceBrain, sum } from '../fixtures/relevance/measure.ts'
import { DOCS, QUERIES } from '../fixtures/relevance/set.ts'
import { skipPg, TEST_SEARCH } from '../helpers/pg.ts'

const BASE = JSON.parse(
  readFileSync(new URL('../fixtures/relevance/baseline.json', import.meta.url), 'utf8'),
) as Record<'words' | 'meaning', Record<string, number>>

describe('the evaluation set of the order by value', { skip: skipPg, timeout: 600_000 }, () => {
  it('is whole: 60 searches, 15 of each kind, and each has its answer in the brain', () => {
    assert.equal(QUERIES.length, 60)
    for (const g of ['words', 'meaning', 'mixed', 'long'])
      assert.equal(QUERIES.filter((x) => x.group === g).length, 15, g)
    assert.ok(QUERIES.every((x) => DOCS.some((d) => d.id === x.answer)))
    assert.equal(new Set(QUERIES.map((x) => x.q)).size, 60)
  })

  // What was measured is the ranking of rsc-brain itself, without pg_search.
  for (const how of ['words', 'meaning'] as const)
    it(`${how}: as many answers among the first five as before`, {
      skip: TEST_SEARCH === 'bm25',
    }, async (t) => {
      const { w, key } = await relevanceBrain({ meaning: how === 'meaning' })
      try {
        const now = await measure(w, key)
        for (const half of ['tune', 'test'] as const) {
          const [is, was] = [sum(now, half), sum({ places: BASE[how] }, half)]
          t.diagnostic(
            `${how}, ${half}: ${is.hits} of ${is.of} (${is.mrr}); before, ${was.hits} (${was.mrr})`,
          )
          assert.ok(is.hits >= was.hits, `${half}: ${is.hits}, and before ${was.hits}`)
        }
      } finally {
        await w.close()
      }
    })
})
