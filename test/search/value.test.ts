// Spec learning-memory, tranche 3 (C3, D1, D3): what a search orders by. The numbers of the spec are written here again,
// apart from those of the product (src/domain/value.ts), and the order is worked out again from them.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { cut } from '../../src/domain/rarity.ts'
import { type Counts, usefulness } from '../../src/domain/value.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const counts = (o: Partial<Counts>): Counts => ({
  for: 1,
  against: 1,
  error: 1,
  used: 0,
  misleading: 0,
  ...o,
})
const about = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.005, `${a}, not ${b}`)

describe('how useful something has proved to be (C3)', () => {
  it('new, it is neutral (CA-C2); not used forty times, too (CA-C7)', () => {
    assert.equal(usefulness(counts({})), 1)
    assert.equal(usefulness(counts({ against: 11 })), 1)
  })
  it('and then said to be misleading, 0.67; and never below 0.5 (CA-C8)', () => {
    about(usefulness(counts({ against: 12, error: 2, misleading: 1 })), 0.67)
    assert.equal(usefulness(counts({ against: 40, error: 30, misleading: 29 })), 0.5)
  })
  it('two uses and one misleading take nothing off (CA-C9), nor one and one (CA-C28)', () => {
    assert.equal(usefulness(counts({ for: 2, against: 2, error: 2, used: 2, misleading: 1 })), 1)
    assert.equal(usefulness(counts({ for: 1.5, against: 2, error: 2, used: 1, misleading: 1 })), 1)
  })
  it('a person correcting it is enough, whatever its uses', () => {
    about(usefulness(counts({ for: 1.5, against: 2, error: 2, used: 1 })), 0.86)
  })
  it('with a lot for it, never above 2 (CA-C10)', () => {
    const much = usefulness(counts({ for: 5000, used: 9998 }))
    assert.ok(much > 1.99 && much <= 2, String(much))
  })
})

describe('the order by value (D1, D3)', { skip: skipPg, timeout: 600_000 }, () => {
  const was = cut.rows
  let w: World
  let key: string
  type Item = {
    id: string
    kind: string
    score?: number
    why: string
    factors?: Record<string, number | string | null>
    at: string
  }
  type Found = { items: Item[]; next: number | null; neighbours?: Item[] }

  const find = async (brain: string, q: string, more = ''): Promise<Found> => {
    const r = await w.call(key, 'GET', `/v1/search?brains=${brain}&q=${encodeURIComponent(q)}${more}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Found
  }
  const bare = (id: string) => id.replace(/^(pg|ent)_[a-z]+_/, '')

  // As the spec has them.
  const HALF: Record<string, number> = { step: 7, attempt: 14, summary: 14, note: 30, learning: 90 }
  const TRUST: Record<string, number> = { note: 0.8, summary: 0.7, attempt: 0.7, step: 0.5 }
  const TYPES = ['decision', 'fact', 'preference', 'learning', 'note', 'attempt', 'step', 'summary']

  // The same texts in two brains: in «even» every page and entry is worth the same; in «worth» each has its own type, age,
  // review, counts and pin. What each scores in the first says how relevant it is; the rest, the table above.
  const N = 700
  const typeOf = (i: number) => TYPES[i % TYPES.length] as string
  const daysOf = (i: number) => (i * 13) % 6
  const evidence = (i: number) =>
    i % 11 === 0
      ? { f: 1 + (i % 9) / 2, a: 1, e: 1, used: i % 9, bad: 0 }
      : i % 17 === 0
        ? { f: 1, a: 3, e: 3, used: 0, bad: 2 }
        : { f: 1, a: 1 + (i % 5) / 4, e: 1, used: 0, bad: 0 }

  before(async () => {
    w = await world()
    const ada = await w.person('Ada')
    key = ada.key
    for (const slug of ['even', 'worth']) {
      await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'Value.' })
      await w.call(key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'x' })
      const own = slug === 'worth'
      const rows = Array.from({ length: N }, (_, i) => ({
        i,
        title: ['Contract', 'Supplier', 'Contract with the supplier', 'Note'][i % 4],
        text: `${['quince', 'papaya', 'lychee'][i % 3]} ${i % 5 === 0 ? 'deadline ' : ''}${'x '.repeat(i % 7)}`,
        type: own ? typeOf(i) : 'fact',
        days: own ? daysOf(i) : 0,
        // Seen by a person as it was before, or as it is.
        pinned: own && i % 23 === 0,
        ...(own ? evidence(i) : evidence(1)),
      }))
      const x =
        'jsonb_to_recordset($2::jsonb) AS x(i int, title text, text text, type text, days int, pinned boolean, f numeric, a numeric, e numeric, used int, bad int)'
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, revision, created_at, updated_at,
                            ev_for, ev_against, ev_against_error, ev_used, ev_misleading)
         SELECT 'pg_' || b.slug || '_' || x.i, b.id, 'p/' || x.i, 'topic', x.title, '', x.text, 2, $1, $1, x.f, x.a, x.e, x.used, x.bad
           FROM brains b, ${x} WHERE b.slug = $3`,
        [w.now, JSON.stringify(rows), slug],
      )
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, pinned, lapse_from, created_at, updated_at,
                              ev_for, ev_against, ev_against_error, ev_used, ev_misleading)
         SELECT 'ent_' || b.slug || '_' || x.i, b.id, s.id, x.type, 'e/' || x.i, x.title, x.text, s.account_id, x.i::text, x.pinned,
                $1::timestamptz - make_interval(days => x.days), $1, $1, x.f, x.a, x.e, x.used, x.bad
           FROM brains b JOIN sessions s ON s.brain_id = b.id, ${x} WHERE b.slug = $3`,
        [w.now, JSON.stringify(rows), slug],
      )
    }
    // A cleanup of the wiki, offered to the first who reads, would take a part of the answer.
    await w.db.query('INSERT INTO wiki_cleanup (brain_id, checked_at) SELECT id, $1 FROM brains', [w.now])
    await w.db.query('ANALYZE')
  })
  after(async () => {
    cut.rows = was
    await w.close()
  })

  const factorsOf = (kind: string, i: number) => {
    const { f, a, e, used, bad } = evidence(i)
    const wrong = e - 1 - bad > 0 || bad > used
    const usefulness = f >= a ? Math.min(2, (2 * f) / (f + a)) : wrong ? Math.max(0.5, (2 * f) / (f + e)) : 1
    const type = typeOf(i)
    return kind === 'page'
      ? // Whether somebody had looked at the page as it is moves nothing (spec rsc-brain-trust-valid-keys, D7).
        { age: 1, confidence: 1.5, usefulness, pinned: 1 }
      : {
          age: HALF[type] ? 0.5 ** (daysOf(i) / HALF[type]) : 1,
          confidence: TRUST[type] ?? 1,
          usefulness,
          pinned: i % 23 === 0 ? 1.5 : 1,
        }
  }

  it('is relevance × age × confidence × usefulness × pinned, whatever is read first (CA-D1, D3, D5, D10)', async () => {
    for (const q of ['contract supplier', 'deadline papaya', 'quince contract deadline'])
      for (const kind of ['pages', 'entries'] as const) {
        cut.rows = Number.POSITIVE_INFINITY
        const relevance = new Map<string, number>()
        for (let offset: number | null = 0; offset !== null; ) {
          const f: Found = await find('even', q, `&in=${kind}&limit=50&offset=${offset}`)
          for (const h of f.items) relevance.set(bare(h.id), Number(h.factors?.relevance))
          offset = f.next
        }
        assert.ok(relevance.size > 100)
        const expected = [...relevance]
          .map(([i, r]) => {
            const f = factorsOf(kind === 'pages' ? 'page' : 'entry', Number(i))
            return { i, score: r * f.age * f.confidence * f.usefulness * f.pinned }
          })
          .sort((a, b) => b.score - a.score)
        for (const rows of [1, 200, Number.POSITIVE_INFINITY]) {
          cut.rows = rows
          const got = (await find('worth', q, `&in=${kind}&limit=40`)).items
          for (const [n, h] of got.entries()) {
            const own = expected.find((x) => x.i === bare(h.id))
            // At its place, one that is worth the same: those that tie are told apart by their date and their id.
            for (const is of [own?.score, h.score])
              assert.ok(
                Math.abs(Number(is) / Number(expected[n]?.score) - 1) < 0.002,
                `${q}, ${kind}, ${rows}: ${h.id}, the ${n + 1}th, is worth ${is}, and ${expected[n]?.score} is the ${n + 1}th`,
              )
            const f = h.factors as {
              relevance: number
              age: number
              confidence: number
              usefulness: number
              pinned: number
            }
            const made = f.relevance * f.age * f.confidence * f.usefulness * f.pinned
            assert.ok(Math.abs(made / Number(h.score) - 1) < 0.002, `${made}, ${h.score}`)
          }
        }
      }
  })

  it('the pages of results follow one another: nothing twice, nothing lost', async () => {
    for (const rows of [1, 200])
      for (const q of ['contract supplier', 'deadline papaya']) {
        cut.rows = rows
        const all = (await find('worth', q, '&limit=42')).items.map((h) => h.id)
        for (const limit of [1, 6]) {
          const got: string[] = []
          for (let offset = 0; offset < 42; offset += limit)
            got.push(...(await find('worth', q, `&limit=${limit}&offset=${offset}`)).items.map((h) => h.id))
          assert.deepEqual(got, all, `${q}, ${limit} at a time, ${rows}`)
        }
      }
  })

  it('the start context of a task has the same, whatever is read first', async () => {
    for (const task of ['contract supplier', 'deadline papaya', 'quince contract deadline']) {
      const of = async (rows: number) => {
        cut.rows = rows
        const r = await w.call(
          key,
          'GET',
          `/v1/brains/worth/context?max=8000&task=${encodeURIComponent(task)}`,
        )
        assert.equal(r.status, 200, r.text)
        return r.body.items as Item[]
      }
      const all = await of(Number.POSITIVE_INFINITY)
      assert.ok(all.length > 5)
      assert.deepEqual(await of(1), all, task)
    }
  })

  it('an entry of any date breaks no search nor context: it is only worth very little', async () => {
    await w.call(key, 'POST', '/v1/brains', { slug: 'old', purpose: 'Brought from elsewhere.' })
    await w.call(key, 'POST', '/v1/brains/old/sessions', { purpose: 'x' })
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, pinned, lapse_from, created_at, updated_at)
       SELECT 'ent_old_' || x.n, b.id, s.id, x.type, 'o/' || x.n, 'Quagga', 'quagga', s.account_id, x.n::text, x.pinned, x.at, x.at, x.at
         FROM brains b JOIN sessions s ON s.brain_id = b.id, (VALUES
           (1, 'step', true, '1990-01-01'::timestamptz), (2, 'step', true, '0001-01-01'), (3, 'note', true, '1500-01-01'),
           (4, 'decision', false, '1990-01-01'), (5, 'step', true, '9999-01-01')) x(n, type, pinned, at) WHERE b.slug = 'old'`,
    )
    const items = (await find('old', 'quagga', '&include=expired')).items
    assert.equal(items.length, 5)
    assert.deepEqual(items.map((h) => bare(h.id)).slice(0, 2), ['4', '5'])
    for (const h of items) assert.ok(Number(h.score) > 0 && Number.isFinite(h.score), JSON.stringify(h))
    for (const task of ['', '?task=quagga', '?task=other'])
      assert.equal((await w.call(key, 'GET', `/v1/brains/old/context${task}`)).status, 200)
  })

  it('by date, only the date counts, and nothing is scored (CA-D20)', async () => {
    const f = await find('worth', 'contract', '&limit=30&order=date&in=entries')
    const at = f.items.map((h) => h.at)
    assert.equal(at.length, 30)
    assert.deepEqual(at, [...at].sort().reverse())
    assert.ok(f.items.every((h) => h.why === 'recent' && h.score === undefined && h.factors === undefined))
    const bad = await w.call(key, 'GET', '/v1/search?brains=worth&q=contract&order=size')
    assert.equal(bad.status, 400)
  })

  it('the database and the code say the same of any counts', async () => {
    const all: Counts[] = []
    for (let i = 0; i < 4000; i++) {
      const used = (i * 7) % 6
      const misleading = (i * 5) % 4
      const people = i % 9 === 0 ? 1 + (i % 2) : 0
      all.push({
        for: 1 + used / 2 + (i % 13 === 0 ? 1 : 0),
        against: 1 + ((i * 3) % 10) / 4 + misleading + people,
        error: 1 + misleading + people,
        used,
        misleading,
      })
    }
    const rows = await w.db.query<{ u: number }>(
      `SELECT public.brain_usefulness(f, a, e, used, bad) AS u
         FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (f numeric, a numeric, e numeric, used int, bad int)) WITH ORDINALITY
                AS x(f, a, e, used, bad, n) ORDER BY n`,
      [
        JSON.stringify(
          all.map((c) => ({ f: c.for, a: c.against, e: c.error, used: c.used, bad: c.misleading })),
        ),
      ],
    )
    for (const [i, c] of all.entries())
      assert.ok(Math.abs(Number(rows[i]?.u) - usefulness(c)) < 1e-9, JSON.stringify([c, rows[i]]))
  })
})
