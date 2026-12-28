// The pairs of entries that may say the same, for a Sleep to go through (spec rsc-brain-sleep, S5; plan §6): found by their
// words with no model, or close in meaning when that search is on. Never looked for while somebody saves, and never said to
// be the same: the agent reads both and decides.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { scrubEntry } from '../../src/domain/curation.ts'
import {
  bandsOf,
  compareRound,
  compareSome,
  leavePairs,
  openPairs,
  SUSPECTS,
} from '../../src/domain/suspects.ts'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, entry, cole, ok } = kit

const HARBOUR =
  'The gates of the harbour stay shut from nine in the evening until dawn, and the guard keeps both keys.'

describe('the sketch of a text', () => {
  // Two texts of `size` words each that have in common the part said.
  const two = (n: number, size: number, alike: number) => {
    const common = Math.round((2 * size * alike) / (1 + alike))
    const w = (kind: string, from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `${kind}${n}x${from + i}`)
    const shared = w('same', 0, common)
    return [
      new Set([...shared, ...w('left', common, size)]),
      new Set([...shared, ...w('right', common, size)]),
    ] as const
  }
  const found = (alike: number) => {
    let hits = 0
    for (let n = 0; n < 500; n++) {
      const [a, b] = two(n, 60, alike)
      const of = new Set(bandsOf('note', a))
      if (bandsOf('note', b).some((x) => of.has(x))) hits++
    }
    return hits / 500
  }

  it('finds almost all of those that are much alike, and few of those that are not', () => {
    // 1 - (1 - x³)¹²: 94 % at 0.6, 80 % at 0.5, 9 % at 0.2.
    assert.ok(Math.abs(found(0.6) - 0.946) < 0.05, `${found(0.6)}`)
    assert.ok(Math.abs(found(0.5) - 0.8) < 0.06, `${found(0.5)}`)
    assert.ok(found(0.2) < 0.17, `${found(0.2)}`)
    assert.equal(found(0.9), 1)
  })

  it('is the same for the same words in any order, of its type, and there is none of a few words', () => {
    const ws = 'alpha bravo charlie delta echo foxtrot'.split(' ')
    assert.equal(bandsOf('note', new Set(ws)).length, SUSPECTS.bands)
    assert.deepEqual(bandsOf('note', new Set(ws)), bandsOf('note', new Set([...ws].reverse())))
    const other = new Set(bandsOf('decision', new Set(ws)))
    assert.ok(bandsOf('note', new Set(ws)).every((x) => !other.has(x)))
    assert.deepEqual(bandsOf('note', new Set(ws.slice(0, SUSPECTS.words - 1))), [])
  })
})

describe('the pairs that may say the same (S5)', { skip: skipPg }, () => {
  let w: World
  let meaning: FakeProvider
  let ada: string
  before(async () => {
    meaning = fakeProvider()
    w = await kit.start({ meaning: { test: meaning } })
    ada = (await w.person('Ada', { isAdmin: true })).id
  })
  after(async () => w?.close())

  const save = (b: B, title: string, content: string, o = {}) => entry(b, cole.key, title, { content, ...o })
  const all = { entries: 1000, ms: 60_000 }
  const compare = (b: B) => compareSome(w.db, w.clock, b.id, all)
  const pairs = async (b: B) => (await openPairs(w.db, b.id, w.clock())).map((p) => [p.a, p.b].join(' '))
  const pair = (...ids: string[]) => ids.sort().join(' ')
  const queued = async (b: B) =>
    (
      await w.db.query(
        'SELECT entry_id AS id FROM entry_sketches WHERE brain_id = $1 AND compared_at IS NULL',
        [b.id],
      )
    ).map((r) => String(r.id))
  const alike = async (b: B): Promise<[string, string]> => [
    await save(b, 'Harbour gates', HARBOUR),
    await save(b, 'The harbour gates', `${HARBOUR} Ask him.`),
  ]

  it('two entries of a type with half of their words in common or more are one, and no others', async () => {
    const b = await brain()
    const [x, y] = await alike(b)
    await save(
      b,
      'Lighthouse',
      'The lamp of the lighthouse turns twice a minute and is cleaned on Mondays by the crew.',
    )
    await save(b, 'Harbour gates!', `${HARBOUR} Somebody decided it.`, { type: 'decision' })
    // Some words in common, less than half.
    await save(
      b,
      'Harbour dues',
      'The harbour charges boats by length, and the guard keeps the book of what was paid.',
    )
    await save(b, 'So', 'Yes no.')
    await save(b, 'So!', 'Yes no.')
    assert.deepEqual(await pairs(b), [], 'nothing is looked for while somebody saves')
    assert.equal((await queued(b)).length, 7)
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, y)])
    assert.deepEqual(await queued(b), [])
    const [p] = await openPairs(w.db, b.id, w.clock())
    assert.ok(p && p.why === 'words' && p.score >= SUSPECTS.alike && p.score < 1, JSON.stringify(p))
  })

  it('with less than half in common they are none, though they share a band', async () => {
    const b = await brain()
    const ws = (kind: string, n: number) => Array.from({ length: n }, (_, i) => `${kind}word${i}`)
    await save(b, 'Base', ws('base', 20).join(' '))
    // 11 of its words each, and 9 of their own: 0.38 of those that either says.
    for (let i = 0; i < 6; i++)
      await save(b, 'Other', [...ws('base', 20).slice(i, i + 11), ...ws(`own${i}x`, 9)].join(' '))
    await compare(b)
    const shared = await w.db.query(
      `SELECT 1 FROM entry_bands x JOIN entry_bands y ON y.brain_id = x.brain_id AND y.band = x.band AND y.entry_id < x.entry_id
        WHERE x.brain_id = $1`,
      [b.id],
    )
    assert.ok(shared.length > 0)
    assert.deepEqual(await pairs(b), [])
  })

  it('nor a summary, a correction, or an entry of another brain', async () => {
    const [b, c] = [await brain(), await brain()]
    await save(b, 'Harbour gates', HARBOUR)
    await save(c, 'The harbour gates', HARBOUR)
    const s = await kit.session(b, cole.key)
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${s}/summary`, { title: 'Harbour', content: HARBOUR }))
    ok(
      await w.callWeb(kit.cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, {
        title: 'Harbour gates',
        content: HARBOUR,
      }),
    )
    assert.equal((await queued(b)).length, 1)
    for (const x of [b, c]) {
      await compare(x)
      assert.deepEqual(await pairs(x), [])
    }
  })

  it('what was compared later finds what was compared before', async () => {
    const b = await brain()
    const x = await save(b, 'Harbour gates', HARBOUR)
    await compare(b)
    const y = await save(b, 'The harbour gates', `${HARBOUR} Ask him.`)
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, y)])
  })

  it('one that a Sleep left does not come back, until either of the two says something else', async () => {
    const b = await brain()
    const x = await save(b, 'Harbour gates', HARBOUR, { topic: 'harbour' })
    const y = await save(b, 'The harbour gates', `${HARBOUR} Ask him.`)
    await compare(b)
    const [p] = await openPairs(w.db, b.id, w.clock())
    assert.ok(p)
    await leavePairs(w.db, b.id, [p.key], w.clock())
    assert.deepEqual(await pairs(b), [])
    // Compared again with the same text (it was forgotten and brought back): it is still left.
    ok(await w.call(cole.key, 'POST', `/v1/entries/${y}/forget`, { reason: 'No.' }))
    ok(await w.callWeb(kit.cora.web, 'POST', `/v1/entries/${y}/recover`, {}))
    assert.deepEqual(await queued(b), [y])
    await compare(b)
    assert.deepEqual(await pairs(b), [])
    // A text the Sleep did not see is not what it left.
    await save(b, 'Harbour gates', `${HARBOUR} Ask her.`, { topic: 'harbour' })
    assert.deepEqual(await pairs(b), [], 'not compared yet')
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, y)])
    await leavePairs(w.db, b.id, [p.key], w.clock())
    assert.deepEqual(await pairs(b), [pair(x, y)])
  })

  it('one whose text changed since it was compared is not one until it is again, and may be no more', async () => {
    const b = await brain()
    await save(b, 'Harbour gates', HARBOUR, { topic: 'harbour' })
    await save(b, 'The harbour gates', `${HARBOUR} Ask him.`)
    await compare(b)
    assert.equal((await pairs(b)).length, 1)
    await save(b, 'Lamp', 'The lamp of the lighthouse turns twice a minute and is cleaned on Mondays.', {
      topic: 'harbour',
    })
    assert.deepEqual(await pairs(b), [])
    await compare(b)
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_suspects WHERE brain_id = $1', [b.id]), [])
  })

  it('nor one with a relation between the two, or with one side superseded, forgotten or lapsed', async () => {
    const relate = async (b: B, from: string, to: string, kind: string) =>
      ok(await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/relations`, { from, to, kind }))
    for (const kind of ['contradicts', 'not_related', 'supersedes'] as const) {
      const b = await brain()
      const [x, y] = await alike(b)
      await compare(b)
      assert.equal((await pairs(b)).length, 1)
      await relate(b, x, y, kind)
      assert.deepEqual(await pairs(b), [], kind)
    }
    const b = await brain()
    const [x, y] = await alike(b)
    const z = await save(b, 'Harbour gates again', `${HARBOUR} So.`)
    await compare(b)
    assert.equal((await pairs(b)).length, 3)
    const said = await save(b, 'Nobody holds the keys', 'They were lost at sea.')
    await relate(b, said, x, 'supersedes')
    assert.deepEqual(await pairs(b), [pair(y, z)])
    ok(await w.call(cole.key, 'POST', `/v1/entries/${y}/forget`, { reason: 'No.' }))
    assert.deepEqual(await pairs(b), [])
    const c = await brain()
    await alike(c)
    await compare(c)
    w.advance(61 * 86_400_000)
    assert.deepEqual(await pairs(c), [])
  })

  it('five for each entry at most, the most alike', async () => {
    const b = await brain()
    const ids: string[] = []
    for (let i = 0; i < 9; i++)
      ids.push(
        await save(
          b,
          'Harbour gates',
          `${HARBOUR} ${Array.from({ length: i }, (_, k) => `more${i}k${k}`).join(' ')}`,
        ),
      )
    // All but the first, and then the first.
    await w.db.query('UPDATE entry_sketches SET compared_at = $2 WHERE entry_id = $1', [ids[0], w.clock()])
    await compare(b)
    await w.db.query('DELETE FROM entry_suspects WHERE brain_id = $1', [b.id])
    await w.db.query('UPDATE entry_sketches SET compared_at = NULL WHERE entry_id = $1', [ids[0]])
    await compare(b)
    assert.deepEqual(
      (await pairs(b)).sort(),
      ids
        .slice(1, 6)
        .map((x) => pair(String(ids[0]), x))
        .sort(),
    )
  })

  it('the newest first, as many as asked, and a round of the sweep does the brains that have something', async () => {
    const [b, c] = [await brain(), await brain()]
    const ids: string[] = []
    for (let i = 0; i < 12; i++) {
      ids.push(await save(b, `Note ${i}`, `What was seen on day ${i}.`))
      w.advance(1000)
    }
    const one = await save(c, 'Note', 'Something else.')
    await compareSome(w.db, w.clock, b.id, { entries: 5, ms: 60_000 })
    assert.deepEqual((await queued(b)).sort(), ids.slice(0, 7).sort())
    assert.deepEqual(await queued(c), [one])
    ok(await w.call(kit.cora.key, 'POST', `/v1/brains/${c.slug}/archive`))
    await compareRound(w.db, w.clock, 60_000)
    assert.deepEqual(await queued(b), [])
    assert.deepEqual(await queued(c), [one], 'nothing changes in an archived one')
  })

  it('a brain that cannot be compared does not stop the round of the others', async () => {
    const those = [await brain(), await brain(), await brain()]
    for (const b of those) await alike(b)
    const bad = those[1] as B
    await w.db.query(
      `ALTER TABLE entry_bands ADD CONSTRAINT test_no CHECK (brain_id <> '${bad.id}') NOT VALID`,
    )
    const errs: unknown[] = []
    try {
      await compareRound(w.db, w.clock, 60_000, (e) => errs.push(e))
    } finally {
      await w.db.query('ALTER TABLE entry_bands DROP CONSTRAINT test_no')
    }
    assert.equal(errs.length, 1)
    for (const b of those) assert.equal((await pairs(b)).length, b === bad ? 0 : 1, b.slug)
    // It waits for the next round.
    assert.equal((await queued(bad)).length, 2)
    await compareRound(w.db, w.clock, 60_000)
    assert.equal((await pairs(bad)).length, 1)
  })

  it('what is not in force takes no place in the bands: twenty that were forgotten or superseded hide nobody', async () => {
    const b = await brain()
    const same = async (i: number) => save(b, 'Harbour gates', `${HARBOUR} So said number ${i}.`)
    const old: string[] = []
    for (let i = 0; i < 24; i++) old.push(await same(i))
    await compare(b)
    const inBands = async () =>
      (await w.db.query('SELECT DISTINCT entry_id AS id FROM entry_bands WHERE brain_id = $1', [b.id])).length
    assert.equal(await inBands(), 24)
    // They go before any other in the order of the bands.
    const lamp = await save(b, 'Lamp', 'The lamp of the lighthouse turns twice a minute.')
    for (const [i, id] of old.entries())
      if (i % 2) ok(await w.call(cole.key, 'POST', `/v1/entries/${id}/forget`, { reason: 'No.' }))
      else ok(await kit.relate(b, cole.key, lamp, id))
    assert.equal(await inBands(), 0)
    await w.db.query('DELETE FROM entry_suspects WHERE brain_id = $1', [b.id])
    const x = await same(100)
    await compare(b)
    const y = await same(101)
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, y)])
    // One that is in force again is found again.
    ok(await w.callWeb(await w.web(kit.cora.id), 'POST', `/v1/entries/${old[1]}/recover`, {}))
    await compare(b)
    assert.deepEqual(
      (await pairs(b)).sort(),
      [pair(x, y), pair(x, old[1] as string), pair(y, old[1] as string)].sort(),
    )
  })

  it('what an entry said before does not take the place of another among those that are read', async () => {
    const b = await brain()
    const ws = (kind: string, many: number) =>
      Array.from({ length: many }, (_, i) => `${kind}word${i}`).join(' ')
    const x = await save(b, 'Base', ws('base', 20))
    // As alike as they come, and it shares one band only, as one that is less alike may.
    const z = await save(b, 'Base', `${ws('base', 20)} more`)
    const y = await save(b, 'Other', ws('base', 20), { topic: 'other' })
    // As many as are read of one, less one. Their words are others: they share the bands as they are written here.
    const rest = SUSPECTS.read - 1
    for (let i = 0; i < rest; i++) await save(b, `Lamp ${i}`, ws(`lamp${i}x`, 8))
    await compare(b)
    const bands = bandsOf('learning', new Set(['base', ...ws('base', 20).split(' ')]))
    await w.db.query('DELETE FROM entry_bands WHERE brain_id = $1 AND entry_id NOT IN ($2, $3)', [b.id, x, y])
    await w.db.query('INSERT INTO entry_bands (brain_id, band, entry_id) VALUES ($1, $2, $3)', [
      b.id,
      bands[11],
      z,
    ])
    await w.db.query(
      `INSERT INTO entry_bands (brain_id, band, entry_id)
       SELECT $1, ($2::bigint[])[1 + ((n - 1) * 2 + k) % 10], id FROM (
         SELECT id, row_number() OVER (ORDER BY id) AS n FROM entries WHERE brain_id = $1 AND title LIKE 'Lamp%') e, generate_series(0, 1) k`,
      [b.id, bands],
    )
    await w.db.query('DELETE FROM entry_suspects WHERE brain_id = $1', [b.id])
    // The two are compared at once: one says what it said, and the other something else.
    await save(b, 'Other', ws('new', 20), { topic: 'other' })
    await w.db.query('UPDATE entry_sketches SET compared_at = NULL WHERE entry_id = $1', [x])
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, z)])
  })

  it('a purge that comes meanwhile leaves nothing worked out from the text', async () => {
    const b = await brain()
    const [x] = await alike(b)
    // The purge has the entry and is not over: whoever compares waits, and then sees that it is gone.
    const doing = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [x])
      const comparing = outside(() => compare(b))
      assert.ok(await waitsFor(db, comparing))
      await db.query("UPDATE entries SET state = 'purged', title = '[purged]', content = '' WHERE id = $1", [
        x,
      ])
      await db.query('DELETE FROM entry_sketches WHERE entry_id = $1', [x])
      return { comparing }
    })
    await doing.comparing
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_bands WHERE entry_id = $1', [x]), [])
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_suspects WHERE brain_id = $1', [b.id]), [])
    // And the real one, of what was compared.
    const [y] = await alike(b)
    await compare(b)
    assert.ok((await w.db.query('SELECT 1 FROM entry_bands WHERE entry_id = $1', [y])).length > 0)
    ok(await w.callWeb(await w.web(ada), 'POST', `/v1/entries/${y}/purge`, { reason: 'Private.' }))
    await compare(b)
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_bands WHERE entry_id = $1', [y]), [])
  })

  it('one that is forgotten while it is compared again does not wait for ever, nor stays in the bands', async () => {
    const b = await brain()
    const [x] = await alike(b)
    await compare(b)
    await w.db.query('UPDATE entry_sketches SET compared_at = NULL WHERE entry_id = $1', [x])
    // Whoever forgets it has the entry, and takes it out of the bands; whoever compares waits for the entry.
    const { comparing } = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [x])
      const comparing = outside(() => compare(b))
      assert.ok(await waitsFor(db, comparing))
      await db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [x])
      return { comparing }
    })
    await comparing
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_bands WHERE entry_id = $1', [x]), [])
    assert.deepEqual(await pairs(b), [])
  })

  it('one that was forgotten when its text was to be read, and is brought back meanwhile, still waits', async () => {
    for (const later of [true, false]) {
      const b = await brain()
      const [x, y] = [...(await alike(b))].sort() as [string, string]
      // The one that is held, and the one that is brought back, whichever of the two is locked first.
      const [held, back] = later ? [x, y] : [y, x]
      await w.db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [back])
      const { comparing, bringing } = await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [held])
        const comparing = outside(() => compare(b))
        assert.ok(await waitsFor(db, comparing))
        // It ends now, or waits for whoever compares.
        const bringing = outside(() =>
          w.db.query("UPDATE entries SET state = 'active' WHERE id = $1", [back]),
        )
        await Promise.race([bringing, new Promise((r) => setTimeout(r, 200))])
        return { comparing, bringing }
      })
      await Promise.all([comparing, bringing])
      await compare(b)
      assert.equal((await pairs(b)).length, 1, later ? 'after' : 'before')
    }
  })

  it('an entry that says something else leaves the bands of what it said', async () => {
    const b = await brain()
    const text = (k: string) => Array.from({ length: 12 }, (_, i) => `${k}word${i}`).join(' ')
    const id = await entry(b, cole.key, 'One', { content: text('old') })
    const bands = async () =>
      (await w.db.query('SELECT band::text FROM entry_bands WHERE entry_id = $1', [id])).map((r) => r.band)
    await compare(b)
    const old = await bands()
    assert.equal(old.length, 12)
    ok(await w.call(cole.key, 'PATCH', `/v1/entries/${id}`, { baseRevision: 1, content: text('new') }))
    await compare(b)
    const now = await bands()
    assert.deepEqual([now.length, now.filter((x) => old.includes(x))], [12, []])
  })

  it('half of the words in common is enough, and less is not', async () => {
    // Two texts with so many words in common, and as many of their own each, that share a band.
    const two = (common: number, own: number): string[][] => {
      for (let t = 0; ; t++) {
        const both = Array.from({ length: common }, (_, i) => `c${t}w${i}z`)
        const [x, y] = ['l', 'r'].map((s) => [
          ...both,
          ...Array.from({ length: own }, (_, i) => `${s}${t}w${i}z`),
        ]) as [string[], string[]]
        const of = new Set(bandsOf('learning', new Set(x)))
        if (bandsOf('learning', new Set(y)).some((q) => of.has(q))) return [x, y]
      }
    }
    for (const [common, own, want] of [
      [10, 5, 1],
      [11, 6, 0],
    ] as const) {
      const b = await brain()
      for (const words of two(common, own))
        await save(b, words.slice(0, 2).join(' '), words.slice(2).join(' '))
      await compare(b)
      assert.equal((await pairs(b)).length, want, `${common} and ${own}`)
    }
    // Five words are enough to be compared.
    assert.equal(SUSPECTS.words, 5)
    assert.equal(bandsOf('note', new Set('aaa bbb ccc ddd eee'.split(' '))).length, SUSPECTS.bands)
  })

  it('a text that is revised while it is compared waits to be compared again', async () => {
    const b = await brain()
    const x = await save(b, 'Harbour gates', HARBOUR)
    const { comparing } = await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [x])
      const comparing = outside(() => compareSome(w.db, w.clock, b.id, { entries: 1, ms: 60_000 }))
      assert.ok(await waitsFor(db, comparing))
      await db.query("UPDATE entries SET revision = 2, content = 'Another thing.' WHERE id = $1", [x])
      return { comparing }
    })
    await comparing
    assert.deepEqual(await queued(b), [x])
    assert.deepEqual(await w.db.query('SELECT 1 FROM entry_bands WHERE entry_id = $1', [x]), [])
  })

  it('while somebody compares in a brain, nobody else does', async () => {
    const [b, c] = [await brain(), await brain()]
    const x = await save(b, 'Harbour gates', HARBOUR)
    await save(c, 'Harbour gates', HARBOUR)
    await w.db.tx(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`suspects:${b.id}`])
      await outside(async () => {
        await compare(b)
        await compare(c)
      })
    })
    assert.deepEqual([await queued(b), await queued(c)], [[x], []])
  })

  it('one that a Sleep left comes back when either side says something else: each side in its turn', async () => {
    for (const side of [0, 1]) {
      const b = await brain()
      const topics = ['one', 'two']
      const made = [
        await save(b, 'Harbour gates', HARBOUR, { topic: 'one' }),
        await save(b, 'The harbour gates', `${HARBOUR} Ask him.`, { topic: 'two' }),
      ]
      await compare(b)
      const [p] = await openPairs(w.db, b.id, w.clock())
      await leavePairs(w.db, b.id, [String(p?.key)], w.clock())
      assert.deepEqual(await pairs(b), [])
      const id = [...made].sort()[side] as string
      await save(b, 'Harbour gates', `${HARBOUR} Ask her.`, { topic: topics[made.indexOf(id)] })
      await compare(b)
      assert.deepEqual(await pairs(b), [pair(...made)], `side ${side}`)
    }
  })

  it('one forgotten while it waited waits no more; with no time left nothing is compared', async () => {
    const b = await brain()
    const x = await save(b, 'Harbour gates', HARBOUR)
    await compareSome(w.db, w.clock, b.id, { entries: 50, ms: 0 })
    await compareRound(w.db, w.clock, 0)
    assert.deepEqual(await queued(b), [x])
    ok(await w.call(cole.key, 'POST', `/v1/entries/${x}/forget`, { reason: 'No.' }))
    await compare(b)
    assert.deepEqual(await queued(b), [])
  })

  it('the most alike first, and none while either side has a text that was not compared', async () => {
    const b = await brain()
    await w.db.query('ALTER TABLE entries DISABLE TRIGGER entries_to_compare')
    try {
      const e = [await save(b, 'A', 'a'), await save(b, 'B', 'b'), await save(b, 'C', 'c')].sort()
      for (const [x, y, score] of [
        [0, 1, 0.6],
        [0, 2, 0.9],
        [1, 2, 0.7],
      ] as const)
        await w.db.query(
          "INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why) VALUES ($1, $2, $3, 1, 1, $4, 'words')",
          [b.id, e[x], e[y], score],
        )
      const got = async () =>
        (await openPairs(w.db, b.id, w.clock())).map((p) => `${e.indexOf(p.a)}${e.indexOf(p.b)}`)
      assert.deepEqual(await got(), ['02', '12', '01'])
      for (const [i, left] of ['12', '02', '01'].entries()) {
        await w.db.query('UPDATE entries SET revision = 2 WHERE id = $1', [e[i]])
        assert.deepEqual(await got(), [left])
        await w.db.query('UPDATE entries SET revision = 1 WHERE id = $1', [e[i]])
      }
    } finally {
      await w.db.query('ALTER TABLE entries ENABLE TRIGGER entries_to_compare')
    }
  })

  it('what use and compiling change in an entry does not put it to be compared again; what puts it back in force does', async () => {
    const b = await brain()
    const [x, y] = [await save(b, 'One', HARBOUR), await save(b, 'Two', 'Another thing altogether.')]
    await compare(b)
    await w.db.query(
      'UPDATE entries SET ev_for = 9, compiled = true, pinned = true, lapse_from = $2, repeat_count = 3 WHERE id = $1',
      [x, w.clock()],
    )
    assert.deepEqual(await queued(b), [])
    ok(await kit.relate(b, cole.key, y, x))
    assert.deepEqual(await queued(b), [])
    await w.db.query('UPDATE entries SET superseded_by = NULL WHERE id = $1', [x])
    assert.deepEqual(await queued(b), [x])
    await compare(b)
    await w.db.query('UPDATE entries SET revision = 2 WHERE id = $1', [x])
    assert.deepEqual(await queued(b), [x])
  })

  it('two that compare at once do not repeat the work nor stop each other', async () => {
    const b = await brain()
    const [x, y] = await alike(b)
    await Promise.all([compare(b), compare(b), compare(b)])
    await compare(b)
    assert.deepEqual(await pairs(b), [pair(x, y)])
  })

  it('with search by meaning, the ones close in meaning are pairs too, and one that fails to be kept fails no save', async () => {
    const turn = async (on: boolean) =>
      ok(
        await w.callWeb(
          await w.web(ada),
          on ? 'PUT' : 'DELETE',
          '/v1/admin/meaning',
          on ? { provider: 'test', accept: true } : undefined,
        ),
      )
    const b = await brain()
    await turn(true)
    try {
      const x = await save(b, 'Voice', 'The narrator.')
      const y = await save(b, 'Voices', 'Voz.')
      await save(b, 'Logo', 'Of the brand.')
      const [p] = await openPairs(w.db, b.id, w.clock())
      assert.deepEqual([p?.why, await pairs(b)], ['meaning', [pair(x, y)]])
      await compare(b)
      assert.deepEqual(await pairs(b), [pair(x, y)], 'comparing their words takes it for nothing')
      await w.db.query("ALTER TABLE entry_suspects ADD CONSTRAINT test_no CHECK (why <> 'meaning') NOT VALID")
      const z = await save(b, 'Voces', 'Narrator again.')
      assert.match(z, /^ent_/)
      assert.deepEqual(await pairs(b), [pair(x, y)])
    } finally {
      await w.db.query('ALTER TABLE entry_suspects DROP CONSTRAINT IF EXISTS test_no')
      await turn(false)
    }
    const c = await brain()
    await save(c, 'Voice', 'The narrator.')
    await save(c, 'Voices', 'Voz.')
    assert.deepEqual(await pairs(c), [])
  })

  it('with search by meaning, they are pairs from 0.87 on, and not with less', async () => {
    const turn = async (on: boolean) =>
      ok(
        await w.callWeb(
          await w.web(ada),
          on ? 'PUT' : 'DELETE',
          '/v1/admin/meaning',
          on ? { provider: 'test', accept: true } : undefined,
        ),
      )
    await turn(true)
    try {
      // The cosine of (1, 0) with (7, 4) is 0.868, and with (9, 5), 0.874.
      for (const [voices, brands, want] of [
        [7, 4, 0],
        [9, 5, 1],
      ] as const) {
        const b = await brain()
        await save(b, 'Voice', 'Voice.')
        await save(b, 'Voice', [...Array(voices - 1).fill('voice'), ...Array(brands).fill('brand')].join(' '))
        const got = await openPairs(w.db, b.id, w.clock())
        assert.equal(got.length, want, `${voices} and ${brands}`)
        if (want) assert.ok((got[0]?.score ?? 0) > 0.87 && (got[0]?.score ?? 0) < 0.88, `${got[0]?.score}`)
      }
    } finally {
      await turn(false)
    }
  })
})

// In a database of its own: what other tests leave changes how PostgreSQL goes about it.
describe('what another brain has costs the pairs of this one nothing', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('though a band that this one has too is in thousands of entries there, and so are the pairs, with or without numbers of the tables', async () => {
    const [loud, b] = [await brain(), await brain()]
    const said = (i: number) => ({ content: `${HARBOUR} So said number ${i}.` })
    const first = await entry(loud, cole.key, 'Harbour gates', said(0))
    const mine: string[] = []
    for (let i = 0; i < 4; i++) mine.push(await entry(b, cole.key, 'Harbour gates', said(i)))
    await compareSome(w.db, w.clock, loud.id, { entries: 10, ms: 60_000 })
    const many = 6000
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at)
       SELECT 'ent_loud' || lpad(i::text, 8, '0'), brain_id, session_id, type, title, content, author_id, credential_id, 'l' || i,
              created_at, updated_at FROM entries CROSS JOIN generate_series(1, $2::int) i WHERE id = $1`,
      [first, many],
    )
    await w.db.query(
      `INSERT INTO entry_bands (brain_id, band, entry_id)
       SELECT x.brain_id, x.band, e.id FROM entry_bands x CROSS JOIN entries e WHERE x.entry_id = $1 AND e.id LIKE 'ent_loud%'`,
      [first],
    )
    await w.db.query(
      `INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why)
       SELECT $1, 'ent_loud' || lpad(i::text, 8, '0'), 'ent_loud' || lpad((i + j)::text, 8, '0'), 1, 1, 1, 'words'
         FROM generate_series(1, $2::int - 5) i CROSS JOIN generate_series(1, 5) j`,
      [loud.id, many],
    )
    // Half of them were compared.
    await w.db.query(
      "UPDATE entry_sketches SET compared_at = now() WHERE entry_id LIKE 'ent_loud%' AND entry_id < 'ent_loud00003000'",
    )
    const back = new Error('put back')
    // The rows that are gone through, whole tables too; all that was done is put back.
    const read = async (f: (db: World['db']) => Promise<unknown>) => {
      let n = 0
      await w.db
        .tx(async (db) => {
          const rows = async () =>
            Number(
              (
                await db.one(
                  `SELECT sum(seq_tup_read + coalesce(idx_tup_fetch, 0))::text AS n FROM pg_stat_xact_user_tables
                    WHERE relname IN ('entries', 'entry_bands', 'entry_sketches', 'entry_suspects', 'relations')`,
                )
              )?.n,
            )
          const was = await rows()
          await f(db as World['db'])
          n = (await rows()) - was
          throw back
        })
        .catch((err) => assert.equal(err, back))
      return n
    }
    for (const analyzed of [false, true]) {
      if (analyzed) await w.db.query('ANALYZE')
      const rows = await read(async (db) => {
        await compareSome(db, w.clock, b.id, { entries: 50, ms: 60_000 })
        assert.equal((await openPairs(db, b.id, w.clock())).length, 6)
      })
      assert.ok(rows > 0 && rows < 700, `${rows} rows, analyzed: ${analyzed}`)
      // Nor does it go through all of a band there, though it is of its own: twelve bands of 6 000, for each entry.
      const own = await read((db) => compareSome(db, w.clock, loud.id, { entries: 1, ms: 60_000 }))
      assert.ok(own > 0 && own < 1500, `${own} rows of its own, analyzed: ${analyzed}`)
      // Nor does whoever forgets or purges one of this one go through the bands and the pairs of there.
      const ctx = await kit.ctxOf(cole.key)
      const gone = await read(async (db) => {
        await db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [mine[0]])
        await scrubEntry({ ...ctx, db }, mine[1] as string, 'Private.')
      })
      assert.ok(gone > 0 && gone < 100, `${gone} rows to forget and purge, analyzed: ${analyzed}`)
    }
  })
})
