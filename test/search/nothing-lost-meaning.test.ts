// Spec rsc-brain-search-at-scale «Orden sin extensiones», with search by meaning on: some results are found by words, some
// by meaning, some by both, and reading only part of the table changes nothing. What each search answers is written out:
// comparing the reading of a part with that of everything would not see a mistake that both make.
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

  const ask = async (rows: number, brain: string, kind: string, q: string, limit: number, offset: number) => {
    cut.rows = rows
    m.advance(1000)
    const r = await m.call(
      key,
      'GET',
      `/v1/search?brains=${brain}&in=${kind}&limit=${limit}&offset=${offset}&q=${encodeURIComponent(q)}`,
    )
    assert.equal(r.body.meaning, 'on', r.text)
    const short = (h: { id: string }) => h.id.replace(/^(pg|ent)_[a-z]+_/, '')
    const left = r.body.leftOut as { count: number; best: { id: string }[] } | undefined
    return [
      (r.body.items as { id: string }[]).slice(0, limit).map(short).join(' '),
      left ? `${left.count}: ${left.best.map(short).join(' ')}` : '',
    ]
  }
  // Brain, kind, search, how many, from which; what it answers, and what it says is left out.
  const ANSWERS: [string, string, string, number, number, string, string][] = [
    ['pages', 'pages', 'rhodium supplier audience', 1, 4, 'v/19', ''],
    ['pages', 'pages', 'rhodium supplier audience', 5, 0, 'v/11 v/3 v/23 v/15 v/19', ''],
    ['pages', 'pages', 'rhodium supplier audience', 5, 4, 'v/19 v/20 v/12 v/4 v/24', ''],
    ['pages', 'pages', 'invoice supplier audience', 1, 4, 'v/19', ''],
    ['pages', 'pages', 'invoice supplier audience', 5, 0, 'v/11 v/3 v/23 v/15 v/19', ''],
    ['pages', 'pages', 'invoice supplier audience', 5, 4, 'v/22 v/19 v/6 v/20 v/18', ''],
    ['pages', 'pages', 'rhodium audience', 1, 4, 'r/3', ''],
    ['pages', 'pages', 'rhodium audience', 5, 0, 'v/11 r/1 v/3 r/2 r/3', ''],
    ['pages', 'pages', 'rhodium audience', 5, 4, 'r/3 v/20 r/6 v/12 r/9', ''],
    ['pages', 'entries', 'rhodium supplier audience', 1, 4, 'sup/70', ''],
    ['pages', 'entries', 'rhodium supplier audience', 5, 0, 'r/2 r/1 sup/103 sup/35 sup/70', ''],
    ['pages', 'entries', 'rhodium supplier audience', 5, 4, 'sup/70 sup/105 sup/2 sup/37 sup/72', ''],
    ['pages', 'entries', 'invoice supplier audience', 1, 4, 'sup/111', ''],
    ['pages', 'entries', 'invoice supplier audience', 5, 0, 'sup/105 sup/72 sup/39 sup/6 sup/111', ''],
    ['pages', 'entries', 'invoice supplier audience', 5, 4, 'sup/111 sup/78 sup/45 sup/12 sup/117', ''],
    ['pages', 'entries', 'rhodium audience', 1, 4, 'r/8', ''],
    ['pages', 'entries', 'rhodium audience', 5, 0, 'r/2 r/1 r/4 r/6 r/8', ''],
    ['pages', 'entries', 'rhodium audience', 5, 4, 'r/8 r/3 r/5 r/7 r/9', ''],
    ['entries', 'pages', 'rhodium supplier audience', 1, 4, 'sup/41', ''],
    ['entries', 'pages', 'rhodium supplier audience', 5, 0, 'r/1 r/2 sup/101 sup/71 sup/41', ''],
    ['entries', 'pages', 'rhodium supplier audience', 5, 4, 'sup/41 sup/11 sup/82 sup/52 sup/22', ''],
    ['entries', 'pages', 'invoice supplier audience', 1, 4, 'sup/66', ''],
    ['entries', 'pages', 'invoice supplier audience', 5, 0, 'sup/93 sup/33 sup/3 sup/96 sup/66', ''],
    ['entries', 'pages', 'invoice supplier audience', 5, 4, 'sup/66 sup/36 sup/6 sup/99 sup/69', ''],
    ['entries', 'pages', 'rhodium audience', 1, 4, 'r/9', ''],
    ['entries', 'pages', 'rhodium audience', 5, 0, 'r/1 r/2 r/3 r/6 r/9', ''],
    ['entries', 'pages', 'rhodium audience', 5, 4, 'r/9 r/4 r/5 r/8', '1: r/7'],
    ['entries', 'entries', 'rhodium supplier audience', 1, 4, 'v/19', ''],
    ['entries', 'entries', 'rhodium supplier audience', 5, 0, 'v/3 v/7 v/11 v/15 v/19', ''],
    ['entries', 'entries', 'rhodium supplier audience', 5, 4, 'v/19 v/23 v/4 v/8 v/12', ''],
    ['entries', 'entries', 'invoice supplier audience', 1, 4, 'v/19', ''],
    ['entries', 'entries', 'invoice supplier audience', 5, 0, 'v/3 v/7 v/11 v/15 v/19', ''],
    ['entries', 'entries', 'invoice supplier audience', 5, 4, 'v/2 v/19 v/6 v/23 v/10', ''],
    ['entries', 'entries', 'rhodium audience', 1, 4, 'r/4', ''],
    ['entries', 'entries', 'rhodium audience', 5, 0, 'r/2 v/4 v/8 r/1 r/4', ''],
    ['entries', 'entries', 'rhodium audience', 5, 4, 'r/4 v/12 r/6 v/16 r/8', ''],
    ['few', 'pages', 'rhodium supplier audience', 1, 4, 'v/6', ''],
    ['few', 'pages', 'rhodium supplier audience', 5, 0, 'v/11 v/3 v/12 v/4 v/6', '1: v/7'],
    ['few', 'pages', 'rhodium supplier audience', 5, 4, 'v/6 v/8 v/10 v/2 r/1', ''],
    ['few', 'pages', 'invoice supplier audience', 1, 4, 'v/10', ''],
    ['few', 'pages', 'invoice supplier audience', 5, 0, 'v/11 v/3 v/6 v/12 v/10', ''],
    ['few', 'pages', 'invoice supplier audience', 5, 4, 'v/12 v/2 v/4 v/8 sup/3', '1: v/7'],
    ['few', 'pages', 'rhodium audience', 1, 4, 'r/3', ''],
    ['few', 'pages', 'rhodium audience', 5, 0, 'v/11 r/1 v/3 r/2 r/3', ''],
    ['few', 'pages', 'rhodium audience', 5, 4, 'r/3 v/12 r/6 v/4 r/9', ''],
    ['few', 'entries', 'rhodium supplier audience', 1, 4, 'sup/6', ''],
    ['few', 'entries', 'rhodium supplier audience', 5, 0, 'r/2 r/1 sup/2 sup/4 sup/6', ''],
    ['few', 'entries', 'rhodium supplier audience', 5, 4, 'sup/6 sup/8 sup/10 sup/12 sup/1', ''],
    ['few', 'entries', 'invoice supplier audience', 1, 4, 'sup/2', ''],
    ['few', 'entries', 'invoice supplier audience', 5, 0, 'sup/6 sup/12 sup/3 sup/9 sup/2', ''],
    ['few', 'entries', 'invoice supplier audience', 5, 4, 'sup/2 sup/4 sup/8 sup/10 sup/1', ''],
    ['few', 'entries', 'rhodium audience', 1, 4, 'r/8', ''],
    ['few', 'entries', 'rhodium audience', 5, 0, 'r/2 r/1 r/4 r/6 r/8', ''],
    ['few', 'entries', 'rhodium audience', 5, 4, 'r/8 r/3 r/5 r/7 r/9', ''],
  ]
  it('answers this, whatever is read first', async () => {
    for (const [brain, kind, q, limit, offset, ...is] of ANSWERS)
      for (const rows of [1, 200, Number.POSITIVE_INFINITY])
        assert.deepEqual(
          await ask(rows, brain, kind, q, limit, offset),
          is,
          `${brain}, ${kind}, ${q}, ${limit} from ${offset}, ${rows}`,
        )
  })
})
