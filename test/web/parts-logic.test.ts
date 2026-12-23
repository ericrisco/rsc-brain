// A long change made readable (spec web-decidir-brain-factory, B1): the title without who wrote it, the operations
// counted, the length of each part, what opens by itself and what the person has looked at.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  changeTitle,
  lineCounts,
  matches,
  opCounts,
  openAtFirst,
  saveSeen,
  seenIn,
  seenKey,
} from '../../web/src/lib/parts.ts'

const memory = () => {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe('a change in a row', () => {
  it('starts with what it is about; who wrote it has its own line', () => {
    assert.equal(
      changeTitle({ title: 'Written directly by "laws writer": Portal: r2026', keyName: 'laws writer' }),
      'Portal: r2026',
    )
    // Another key's words, a title that only looks like it, or nothing after it: as it is.
    for (const c of [
      { title: 'Written directly by "other": Portal', keyName: 'laws writer' },
      { title: 'Written directly by "laws writer": ', keyName: 'laws writer' },
      { title: 'The October numbers', keyName: null },
    ])
      assert.equal(changeTitle(c), c.title)
  })

  it('counts its operations, the most frequent first', () => {
    const pages = [
      { address: 'a', op: 'edit' },
      { address: 'b', op: 'create' },
      { address: 'c', op: 'create' },
      { address: 'd', op: null },
      { address: 'e', op: 'create' },
    ]
    assert.deepEqual(opCounts(pages), [
      { op: 'create', n: 3 },
      { op: 'edit', n: 2 },
    ])
  })
})

describe('the parts of a change', () => {
  it('their length: added and removed lines, not the head of the diff', () => {
    assert.deepEqual(lineCounts('--- a\n+++ b\n@@ -1,2 +1,3 @@\n same\n-old\n+new\n+more'), {
      added: 2,
      removed: 1,
    })
    assert.deepEqual(lineCounts('purged'), { added: 0, removed: 0 })
    // A rule taken away and a line that starts with «++» are lines of the text, not the header of a file.
    assert.deepEqual(lineCounts('@@ -1,2 +1,1 @@\n----\n+++i;'), { added: 1, removed: 1 })
  })

  it('the first ones open while they fit; a very long one stays closed and does not stop the next', () => {
    const p = (part: number, lines: number) => ({ part, lines })
    assert.deepEqual([...openAtFirst([p(0, 10), p(1, 900), p(2, 10), p(3, 900), p(4, 10)])], [0, 2, 4])
    const many = openAtFirst(Array.from({ length: 50 }, (_, i) => p(i, 12)))
    assert.ok(many.size >= 2 && many.size <= 5, String(many.size))
    assert.deepEqual([...openAtFirst([p(0, 5000)])], [0], 'one part alone always opens')
  })

  it('found by words, whatever the accents and the order', () => {
    const page = { address: 'r2026/art-1', title: 'Decret de preus públics' }
    assert.equal(matches('publics decret', page), true)
    assert.equal(matches('art-1', page), true)
    assert.equal(matches('', page), true)
    assert.equal(matches('art-2', page), false)
  })
})

describe('what was looked at', () => {
  const parts = [
    { part: 0, state: 'applied' },
    { part: 1, state: 'applied' },
  ]
  it('is kept per person and change, and starts again when a part changes state', () => {
    const s = memory()
    const key = seenKey('acc_1', 'chg_1', parts)
    saveSeen(s, key, new Set([1, 0]))
    assert.deepEqual([...seenIn(s, key)], [0, 1])
    assert.equal(seenIn(s, seenKey('acc_2', 'chg_1', parts)).size, 0)
    assert.equal(seenIn(s, seenKey('acc_1', 'chg_1', [{ part: 0, state: 'undone' }])).size, 0)
    saveSeen(s, key, new Set())
    assert.equal(s.getItem('rscb.seen'), null)
  })

  it('keeps the last changes only, and lives with a storage that is blocked or spoilt', () => {
    const s = memory()
    for (let i = 0; i < 60; i++) saveSeen(s, `k${i}`, new Set([1]))
    assert.equal(seenIn(s, 'k0').size, 0)
    assert.equal(seenIn(s, 'k59').size, 1)
    s.setItem('rscb.seen', '{"no":1')
    assert.equal(seenIn(s, 'k59').size, 0)
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {},
    }
    saveSeen(blocked, 'k', new Set([1]))
    assert.equal(seenIn(blocked, 'k').size, 0)
    assert.equal(seenIn(null, 'k').size, 0)
  })
})
