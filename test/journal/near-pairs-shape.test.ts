// Spec learning-memory P7 (plan §11.6.2): the fixed sets are closed before anything is measured against them. This
// test only checks their shape — 100 pairs (50 paraphrases with 2 equal once normalised and 8 that also part in a sign, 50 distinct with 10 that
// keep the wording and change one decisive datum), a tuning set of 20 kept apart, the threshold written down, and the
// test brain of Memory health with every figure of its hand count. Gate B: CA-B2, B3, B15. Gate E: CA-E1, E7.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { ENTRY_TYPES } from '../../src/domain/entries.ts'

const DIR = new URL('../fixtures/near-duplicates/', import.meta.url)
const BRAIN = new URL('../fixtures/memory-brain/', import.meta.url)

type Text = { title: string; content: string }
type Pair = {
  id: string
  type: string
  kind: 'paraphrase' | 'distinct'
  sub: 'normalized-equal' | 'punctuation' | 'decisive' | 'same-topic' | null
  decisive?: 'number' | 'version' | 'negation'
  a: Text
  b: Text
}
type PairSet = { version: number; pairs: Pair[] }

const load = async (name: string): Promise<PairSet> =>
  JSON.parse(await readFile(new URL(name, DIR), 'utf8')) as PairSet
const count = (ps: Pair[], f: (p: Pair) => boolean) => ps.filter(f).length
const text = (t: Text) => `${t.title}\n${t.content}`

// What a reader would call «the same once case, spaces, punctuation and list signs go» — a rough check of the
// fixture only; the product's own normalisation arrives with T022 and is measured against these pairs there.
const rough = (t: Text) =>
  text(t)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*(?:[-*•]|\d+\.)\s+/gm, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function wellFormed(set: PairSet, size: number): void {
  assert.equal(set.version, 1)
  assert.equal(set.pairs.length, size)
  const ids = new Set(set.pairs.map((p) => p.id))
  assert.equal(ids.size, size, 'ids are unique')
  for (const p of set.pairs) {
    assert.ok((ENTRY_TYPES as readonly string[]).includes(p.type), `${p.id}: a type of entry`)
    assert.ok(!['summary', 'correction'].includes(p.type), `${p.id}: never a summary or a correction`)
    assert.ok(['paraphrase', 'distinct'].includes(p.kind), p.id)
    for (const t of [p.a, p.b]) {
      assert.ok(t.title.trim().length > 0 && t.title.length <= 200, `${p.id}: title`)
      assert.ok(t.content.trim().length > 0, `${p.id}: content`)
    }
    assert.notEqual(text(p.a), text(p.b), `${p.id}: the two texts are not identical`)
  }
}

describe('the fixed sets of gate B (spec learning-memory B1, plan §11.6.2)', () => {
  it('12 pairs that say the opposite, each of one type', async () => {
    const set = await load('opposites.json')
    wellFormed(set, 12)
    assert.ok(set.pairs.every((p) => p.kind === 'distinct'))
  })

  it('100 pairs: 50 paraphrases (2 equal once normalised, 8 that part in a sign) and 50 distinct (10 decisive, 10 on the same topic)', async () => {
    const { pairs } = await load('pairs.json')
    wellFormed({ version: 1, pairs }, 100)
    const para = pairs.filter((p) => p.kind === 'paraphrase')
    const dist = pairs.filter((p) => p.kind === 'distinct')
    assert.equal(para.length, 50)
    assert.equal(dist.length, 50)
    assert.equal(
      count(para, (p) => p.sub === 'normalized-equal'),
      2,
    )
    assert.equal(
      count(para, (p) => p.sub === 'punctuation'),
      8,
    )
    assert.equal(
      count(para, (p) => p.sub === null),
      40,
    )
    assert.equal(
      count(dist, (p) => p.sub === 'decisive'),
      10,
    )
    assert.equal(
      count(dist, (p) => p.sub === 'same-topic'),
      10,
    )
    assert.equal(
      count(dist, (p) => p.sub === null),
      30,
    )
    const decisive = dist.filter((p) => p.sub === 'decisive')
    assert.equal(
      count(decisive, (p) => p.decisive === 'number'),
      4,
    )
    assert.equal(
      count(decisive, (p) => p.decisive === 'version'),
      3,
    )
    assert.equal(
      count(decisive, (p) => p.decisive === 'negation'),
      3,
    )
  })

  it('the normalised-equal pairs are equal once normalised, and no other pair is', async () => {
    const { pairs } = await load('pairs.json')
    for (const p of pairs) {
      const same = rough(p.a) === rough(p.b)
      assert.equal(
        same,
        p.sub === 'normalized-equal' || p.sub === 'punctuation',
        `${p.id}: ${rough(p.a)} | ${rough(p.b)}`,
      )
    }
  })

  it('a decisive pair keeps the wording: the texts differ in very few words', async () => {
    const { pairs } = await load('pairs.json')
    for (const p of pairs.filter((x) => x.sub === 'decisive')) {
      const a = rough(p.a).split(' ')
      const b = rough(p.b).split(' ')
      const onlyA = a.filter((w) => !b.includes(w))
      const onlyB = b.filter((w) => !a.includes(w))
      assert.ok(onlyA.length + onlyB.length <= 4, `${p.id}: ${onlyA} / ${onlyB}`)
    }
  })

  it('the types are spread over learning, decision, fact, note and step; English and Spanish both appear', async () => {
    const { pairs } = await load('pairs.json')
    for (const t of ['learning', 'decision', 'fact', 'note', 'step']) {
      assert.ok(count(pairs, (p) => p.type === t) >= 10, `at least 10 pairs of ${t}`)
    }
    const spanish = count(pairs, (p) => /[áéíóúñ¿¡]|\b(?:el|los|las|que|para)\b/i.test(text(p.a)))
    assert.ok(spanish >= 15 && spanish <= 85, `Spanish pairs: ${spanish}`)
  })

  it('a tuning set of 20 (10 and 10) kept apart: no pair, and no text, of it is in the 100', async () => {
    const tuning = await load('tuning.json')
    wellFormed(tuning, 20)
    assert.equal(
      count(tuning.pairs, (p) => p.kind === 'paraphrase'),
      10,
    )
    assert.equal(
      count(tuning.pairs, (p) => p.kind === 'distinct'),
      10,
    )
    const { pairs } = await load('pairs.json')
    const ids = new Set(pairs.map((p) => p.id))
    const texts = new Set(pairs.flatMap((p) => [rough(p.a), rough(p.b)]))
    for (const p of tuning.pairs) {
      assert.ok(!ids.has(p.id), `${p.id} is in both`)
      assert.ok(!texts.has(rough(p.a)) && !texts.has(rough(p.b)), `${p.id}: a text of the 100`)
    }
  })

  it('the threshold, its model, its date and its command are written down', async () => {
    const readme = await readFile(new URL('README.md', DIR), 'utf8')
    assert.match(readme, /NEAR_SIMILARITY = 0\.\d{2}\b/)
    assert.match(readme, /nomic-embed-text/)
    assert.match(readme, /20\d\d-\d\d-\d\d/)
    assert.match(readme, /scripts\/usage\/t2-tune-near\.ts/)
  })
})

// The answer of GET /v1/brains/:slug/memory/health (plan §11.8.1, T026), every key with its hand-counted value.
const HEALTH_KEYS = [
  'window',
  'usage',
  'sessions',
  'weeks',
  'moved',
  'mostUsed',
  'misleading',
  'expiringSoon',
  'awaitingReview',
  'candidates',
  'sleep',
  'availableFrom',
  'silence',
]

type Cut = { key: string; used: number; shown: number; rate: number | null }

describe('the test brain of gate E (spec learning-memory E, plan §11.6.2)', () => {
  it('expected.json holds every figure of Memory health, and each cut adds up to the total', async () => {
    const e = JSON.parse(await readFile(new URL('expected.json', BRAIN), 'utf8')) as Record<string, unknown>
    assert.deepEqual(Object.keys(e.health as object).sort(), [...HEALTH_KEYS].sort())
    const h = e.health as Record<string, unknown>
    const usage = h.usage as {
      used: number
      shown: number
      rate: unknown
      byType: Cut[]
      byVia: Cut[]
      byOrigin: Cut[]
    }
    for (const k of ['rate', 'used', 'shown', 'byType', 'byVia', 'byOrigin'])
      assert.ok(k in usage, `usage.${k}`)
    for (const k of ['declared', 'undeclared']) assert.ok(k in (h.sessions as object), `sessions.${k}`)
    assert.equal((h.weeks as unknown[]).length, 3, 'three weeks of clock')
    assert.equal(h.candidates, null)
    assert.equal(h.sleep, null)
    assert.deepEqual(h.availableFrom, { candidates: 'tranche 3', sleep: 'tranche 4' })
    for (const cut of [usage.byType, usage.byVia, usage.byOrigin]) {
      assert.equal(
        cut.reduce((s, c) => s + c.used, 0),
        usage.used,
      )
      assert.equal(
        cut.reduce((s, c) => s + c.shown, 0),
        usage.shown,
      )
    }
  })

  it('the build script and the hand count, line by line, are there', async () => {
    const build = await readFile(new URL('build.ts', BRAIN), 'utf8')
    assert.match(build, /export async function build\(/)
    const readme = await readFile(new URL('README.md', BRAIN), 'utf8')
    for (const k of ['Usage rate', 'session_items', 'Week', 'Moved', 'Misleading', 'Expiring soon'])
      assert.ok(readme.includes(k), `the hand count speaks of ${k}`)
  })
})
