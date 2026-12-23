// Spec rsc-brain-search-at-scale «Orden sin extensiones» and learning-memory D5, with search by meaning on: some results are
// found by words, some by meaning, some by both, and reading only part of the table changes nothing. What each one is worth is
// worked out here apart: how relevant it is by its words, as a search says it with meaning off, how close it is, from its
// vector, and the spec's sum of the two. Comparing the reading of a part with that of everything would not see a mistake
// that both make.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { embedRound } from '../../src/domain/meaning.ts'
import { cut } from '../../src/domain/rarity.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

// Many about invoices and suppliers, nine about rhodium, and, close in meaning to «audience», those about viewers, with
// none, one or two of the words.
const PLAIN = `SELECT 'inv/' || i AS a, 'Invoice' AS t, 'rules' AS b, i FROM generate_series(1, 90) i
  UNION ALL SELECT 'sup/' || i, 'Supplier', 'rules' || CASE WHEN i % 3 = 0 THEN ' invoice' ELSE '' END, i FROM generate_series(1, 120) i
  UNION ALL SELECT 'r/' || i, CASE WHEN i <= 2 THEN 'Rhodium' ELSE 'Note' END, 'rhodium', i FROM generate_series(1, 9) i
  UNION ALL SELECT 'o/' || i, 'Note', 'nothing here', i FROM generate_series(1, 300) i`
const NEAR = `SELECT 'v/' || i AS a, (ARRAY['How long people wait', 'Note', 'Invoice of a supplier', 'Supplier'])[1 + i % 4] AS t,
    (ARRAY['viewers. Said by the supplier', 'viewers viewers logo', 'viewers logo', 'viewers and an invoice'])[1 + i % 4] AS b, i
  FROM generate_series(1, 24) i`

describe('with search by meaning on, what is found by words is not lost either', {
  skip: skipPg,
  timeout: 1_200_000,
}, () => {
  const test = fakeProvider('test', 'fake-1')
  const was = cut.rows
  let m: World
  let key: string
  const SEARCHES = [
    'rhodium supplier audience',
    'invoice supplier audience',
    'rhodium audience',
    'note audience supplier',
  ]
  // How relevant each is by its words.
  const byWords = new Map<string, Map<string, number>>()
  type Hit = { id: string; why: string; score: number; factors: { relevance: number } }
  const search = async (brain: string, kind: string, q: string, limit: number, offset: number) => {
    m.advance(1000)
    const r = await m.call(
      key,
      'GET',
      `/v1/search?brains=${brain}&in=${kind}&limit=${limit}&offset=${offset}&q=${encodeURIComponent(q)}`,
    )
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as { items: Hit[]; next: number | null; meaning?: string }
  }

  before(async () => {
    m = await world({ meaning: { test } })
    const ada = await m.person('Ada', { isAdmin: true })
    key = ada.key
    // Those about viewers are pages, or entries; and a brain of a few rows of each.
    for (const [slug, near, most] of [
      ['pages', 'pages', 300],
      ['entries', 'entries', 300],
      ['few', 'pages', 12],
    ] as const) {
      await m.call(key, 'POST', '/v1/brains', { slug, purpose: 'Meaning.' })
      await m.call(key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'x' })
      const rows = (kind: string) =>
        `(SELECT * FROM (${PLAIN}${kind === near ? ` UNION ALL ${NEAR}` : ''}) y WHERE y.i <= ${most}) x`
      await m.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
         SELECT 'pg_' || b.slug || '_' || x.a, b.id, x.a, 'topic', x.t, '', x.b, CASE WHEN x.i % 7 = 0 THEN 'stale' ELSE 'current' END, d.at, d.at
           FROM brains b, ${rows('pages')}, LATERAL (SELECT $1::timestamptz - make_interval(mins => (x.i * 37) % 101) AS at) d WHERE b.slug = $2`,
        [m.now, slug],
      )
      await m.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, created_at, updated_at)
         SELECT 'ent_' || b.slug || '_' || x.a, b.id, s.id, 'fact', x.a, x.t, x.b, s.account_id, x.a, d.at, d.at
           FROM brains b JOIN sessions s ON s.brain_id = b.id, ${rows('entries')},
                LATERAL (SELECT $1::timestamptz - make_interval(mins => (x.i * 53) % 103) AS at) d WHERE b.slug = $2`,
        [m.now, slug],
      )
    }
    cut.rows = Number.POSITIVE_INFINITY
    for (const brain of ['pages', 'entries', 'few'])
      for (const kind of ['pages', 'entries'])
        for (const q of SEARCHES) {
          const own = new Map<string, number>()
          for (let offset: number | null = 0; offset !== null; ) {
            const r = await search(brain, kind, q, 50, offset)
            for (const h of r.items) own.set(h.id, Number(h.factors.relevance))
            offset = r.next
          }
          byWords.set(`${brain} ${kind} ${q}`, own)
        }
    const on = await m.callWeb(await m.web(ada.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200)
    while ((await embedRound(m.db, { test }, m.clock)) > 0) {}
    await m.db.query('ANALYZE')
  })
  after(async () => {
    cut.rows = was
    await m.close()
  })

  it('gives them in the order of what they are worth, whatever is read first', async () => {
    const vector = async (text: string) =>
      (await test.embed([text], { signal: new AbortController().signal }))[0] as number[]
    let both = 0
    let near = 0
    for (const brain of ['pages', 'entries', 'few'])
      for (const kind of ['pages', 'entries'])
        for (const q of SEARCHES) {
          const words = byWords.get(`${brain} ${kind} ${q}`) as Map<string, number>
          const asked = await vector(q)
          const rows = await m.db.query<{ id: string; text: string }>(
            kind === 'pages'
              ? `SELECT p.id, p.title || E'\\n' || p.summary || E'\\n' || p.body AS text FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 AND p.status = 'current'`
              : `SELECT e.id, e.title || E'\\n' || e.content AS text FROM entries e JOIN brains b ON b.id = e.brain_id WHERE b.slug = $1`,
            [brain],
          )
          const worth: number[] = []
          const of = new Map<string, { score: number; why: string }>()
          for (const { id, text } of rows) {
            const v = await vector(text)
            const close = v.reduce((s, x, i) => s + x * (asked[i] as number), 0)
            const w = words.get(id)
            const c = close >= 0.3 ? (0.5 * (close - 0.3)) / 0.7 : undefined
            if (w === undefined && c === undefined) continue
            if (w !== undefined && c !== undefined) both += 1
            if (w === undefined) near += 1
            // 1.2: no person has seen these pages.
            const score = (1 - (1 - (w ?? 0)) * (1 - (c ?? 0))) * (kind === 'pages' ? 1.2 : 1)
            of.set(id, {
              score,
              why: w === undefined ? 'meaning' : c === undefined ? 'words' : 'words+meaning',
            })
            worth.push(score)
          }
          worth.sort((a, b) => b - a)
          for (const some of [1, 200, Number.POSITIVE_INFINITY]) {
            cut.rows = some
            for (const [limit, offset] of [
              [5, 0],
              [5, 4],
              [1, 4],
              [50, 0],
            ] as const) {
              const got = await search(brain, kind, q, limit, offset)
              assert.equal(got.meaning, 'on')
              assert.equal(got.items.length, Math.min(limit, worth.length - offset))
              for (const [n, h] of got.items.entries()) {
                const own = of.get(h.id)
                const at = `${brain}, ${kind}, ${q}, ${some}: ${h.id}, the ${offset + n + 1}th`
                assert.equal(h.why, own?.why, at)
                for (const is of [own?.score, h.score])
                  assert.ok(
                    Math.abs(Number(is) - Number(worth[offset + n])) < 0.001,
                    `${at}: ${is}, ${worth[offset + n]}`,
                  )
              }
            }
          }
        }
    assert.ok(both > 50 && near > 10, `${both} found both ways, ${near} only close`)
  })
})
