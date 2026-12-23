// Spec learning-memory C2 (plan §11.2.4, T019): the daily slot of an account on an item, «one fact of use a day, the same
// for and against». A pure step function, proven by properties: for every sequence of facts (every permutation of every
// multiset up to 6 facts), the net of the lines a slot wrote is +0.5 for when it ends «used», +0.25 against when it ends
// «unused», and the end depends only on the set of facts, not on their order («used» wins). CA-C22, «en cualquier
// orden». RSC_EVIDENCE_SEEDS raises the number of long random sequences (default 2 000).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type SlotFact, type SlotState, slotStep } from '../../src/domain/evidence-slot.ts'

const FACTS: SlotFact[] = ['used', 'useful', 'unused']
const cents = (w: string) => Math.round(Number(w) * 100)

function run(seq: SlotFact[]): { state: SlotState; forC: number; againstC: number; lines: number } {
  let state: SlotState = 'empty'
  let forC = 0
  let againstC = 0
  let lines = 0
  for (const f of seq) {
    const step = slotStep(state, f)
    state = step.state
    for (const l of step.lines) {
      lines += 1
      if (l.side === 'for') forC += cents(l.weight)
      else againstC += cents(l.weight)
    }
  }
  return { state, forC, againstC, lines }
}

// The end and the net the rules give a set of facts, written as the spec says it.
function expected(seq: SlotFact[]): { state: SlotState; forC: number; againstC: number } {
  if (seq.length === 0) return { state: 'empty', forC: 0, againstC: 0 }
  if (seq.some((f) => f !== 'unused')) return { state: 'used', forC: 50, againstC: 0 }
  return { state: 'unused', forC: 0, againstC: 25 }
}

function* sequences(n: number): Generator<SlotFact[]> {
  if (n === 0) {
    yield []
    return
  }
  for (const s of sequences(n - 1)) for (const f of FACTS) yield [...s, f]
}

// Mulberry32: a small seeded generator, so a failing sequence can be replayed by its seed.
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('the daily slot (spec learning-memory C2)', () => {
  it('the table of the plan, row by row', () => {
    assert.deepEqual(slotStep('empty', 'used'), {
      state: 'used',
      lines: [{ fact: 'used', side: 'for', weight: '0.50' }],
    })
    assert.deepEqual(slotStep('empty', 'useful'), {
      state: 'used',
      lines: [{ fact: 'useful', side: 'for', weight: '0.50' }],
    })
    assert.deepEqual(slotStep('empty', 'unused'), {
      state: 'unused',
      lines: [{ fact: 'unused', side: 'against', weight: '0.25' }],
    })
    assert.deepEqual(slotStep('unused', 'used'), {
      state: 'used',
      lines: [
        { fact: 'unused_retracted', side: 'against', weight: '-0.25' },
        { fact: 'used', side: 'for', weight: '0.50' },
      ],
    })
    assert.deepEqual(slotStep('unused', 'unused'), { state: 'unused', lines: [] })
    for (const f of FACTS) assert.deepEqual(slotStep('used', f), { state: 'used', lines: [] })
  })

  it('every sequence of up to 6 facts: the net is a function of the end, and the end of the set', () => {
    let checked = 0
    for (let n = 0; n <= 6; n++) {
      for (const seq of sequences(n)) {
        const got = run(seq)
        const want = expected(seq)
        assert.deepEqual({ state: got.state, forC: got.forC, againstC: got.againstC }, want, seq.join(','))
        // At most a retraction and a use: a slot never writes more than three lines.
        assert.ok(got.lines <= 3, seq.join(','))
        checked += 1
      }
    }
    assert.equal(checked, (3 ** 7 - 1) / 2)
  })

  it('long random sequences, seeded: the same', () => {
    const seeds = Number(process.env.RSC_EVIDENCE_SEEDS ?? 2000)
    for (let seed = 1; seed <= seeds; seed++) {
      const r = rng(seed)
      const seq = Array.from(
        { length: 1 + Math.floor(r() * 40) },
        () => FACTS[Math.floor(r() * 3)] as SlotFact,
      )
      const got = run(seq)
      const want = expected(seq)
      assert.deepEqual({ state: got.state, forC: got.forC, againstC: got.againstC }, want, `seed ${seed}`)
    }
  })
})
