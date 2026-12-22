// Spec rsc-brain-search-at-scale: search in a large brain, by number and in Catalan. The corpus and its searches were
// fixed before the ranking they measure was written; whoever changes them measures both versions again.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { corpusPage, SLICE, searches } from '../fixtures/company-corpus.ts'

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
