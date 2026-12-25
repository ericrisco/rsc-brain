// What the library of the wiki asks for (spec rsc-brain-wiki-library, D5): the areas of any wiki with their size, their
// types and what changed today; the list with summaries, how its matches spread and the best match first; the pages that
// change most linked to, fast; and the log with the titles of what it touched. Only fields are added to the answers.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Area = {
  area: string
  title: string | null
  count: number
  byType: Record<string, number>
  updatedAt: string
}
type Areas = {
  intro: string
  count: number
  changedToday: number
  areas: Area[]
  areasLeft: { areas: number; pages: number }
  recent?: { area: string; count: number }[]
  byType: Record<string, number>
  loose: { count: number; byType: Record<string, number>; updatedAt: string | null }
}
type Item = { address: string; title: string; summary: string; in: number; out: number }
type Facets = {
  areas: { area: string; title: string | null; count: number }[]
  areasLeft: number
  loose: number
  types: Record<string, number>
  statuses: Record<string, number>
  tags: { tag: string; count: number }[]
}
type Listing = { items: Item[]; total: number; next: string | null; facets?: Facets }

describe('the library of a wiki', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let rita: { id: string; key: string }
  let stranger: { id: string; key: string }

  const page = (address: string, o: Partial<Record<string, unknown>> = {}) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, tags, status, created_at, updated_at)
       SELECT 'pg_' || $1::text, id, $1, $2, $3, $4, '', $5, $6, $7, $7 FROM brains WHERE slug = 'lib'`,
      [
        address,
        o.type ?? 'topic',
        o.title ?? address,
        o.summary ?? '',
        o.tags ?? [],
        o.status ?? 'current',
        o.at ?? '2026-10-20T10:00:00.000Z',
      ],
    )
  const named = (address: string, of = address) =>
    w.db.query(
      `INSERT INTO page_addresses (brain_id, address, page_id, created_at)
       SELECT id, $1, 'pg_' || $2::text, now() FROM brains WHERE slug = 'lib'`,
      [address, of],
    )
  const link = (from: string, to: string, kind = 'related') =>
    w.db.query(
      `INSERT INTO page_links (brain_id, from_page, kind, to_page, to_address)
       SELECT id, 'pg_' || $1::text, $3, CASE WHEN $3 = 'mentions' THEN NULL ELSE 'pg_' || $2::text END,
              CASE WHEN $3 = 'mentions' THEN $2 END FROM brains WHERE slug = 'lib'`,
      [from, to, kind],
    )
  const get = async <T>(path: string, key = eric.key) => {
    const r = await w.call(key, 'GET', `/v1/brains/lib/wiki/${path}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as T
  }

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    rita = await w.person('Rita')
    stranger = await w.person('Stranger')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'lib', purpose: 'Pages.' })
    await w.member('lib', rita.id, 'reader')
    // The clock of these tests is 2026-10-29T10:00Z.
    await page('taxes', { type: 'overview', title: 'Impuestos', tags: ['a'] })
    await page('taxes/vat', { title: 'El IVA', summary: 'Tipo reducido y general.', tags: ['a', 'b'] })
    await page('taxes/income', { title: 'Ámbito de la renta', at: '2026-10-29T00:30:00.000Z' })
    await page('taxes/old', { type: 'decision', title: 'Plazo del IVA', status: 'superseded' })
    await page('people/ana', { type: 'entity', title: 'Ana', at: '2026-10-29T09:00:00.000Z' })
    await page('people/ivan', { type: 'entity', title: 'Iván Ruiz', tags: ['b'] })
    await page('notes', { title: 'Notas sueltas', at: '2026-10-28T23:30:00.000Z' })
    for (const a of ['taxes', 'taxes/vat', 'taxes/income', 'taxes/old', 'people/ana', 'people/ivan', 'notes'])
      await named(a)
  })
  after(async () => w?.close())

  it('gives the areas of any wiki, the largest first, each with how many pages of each type', async () => {
    const m = await get<Areas>('map?areas=top')
    assert.equal(m.count, 7)
    assert.deepEqual(
      m.areas.map((a) => [a.area, a.title, a.count, a.byType]),
      [
        ['taxes', 'Impuestos', 4, { overview: 1, topic: 2, decision: 1 }],
        ['people', null, 2, { entity: 2 }],
      ],
    )
    assert.equal(m.areas[0]?.updatedAt, '2026-10-29T00:30:00.000Z')
    assert.deepEqual(m.byType, { overview: 1, topic: 3, decision: 1, entity: 2 })
    assert.deepEqual(m.areasLeft, { areas: 0, pages: 0 })
    // A page alone at the top is no area of one page: they go together.
    assert.deepEqual(m.loose, { count: 1, byType: { topic: 1 }, updatedAt: '2026-10-28T23:30:00.000Z' })
  })

  it('counts what changed today where the person is', async () => {
    assert.equal((await get<Areas>('map?areas=top')).changedToday, 2)
    assert.equal((await get<Areas>('map?areas=top&tz=Europe/Madrid')).changedToday, 3)
    assert.equal((await get<Areas>('map?areas=top&tz=America/New_York')).changedToday, 1)
    const bad = await w.call(eric.key, 'GET', '/v1/brains/lib/wiki/map?areas=top&tz=Nowhere/City')
    assert.equal(bad.status, 400)
  })

  it('of a wiki with hundreds of areas gives the largest and how much is left, or all of them when asked', async () => {
    await w.db.query(`INSERT INTO pages (id, brain_id, address, type, title, created_at, updated_at)
      SELECT 'many' || i || '_' || k, b.id, 'law-' || i || '/art-' || k, 'topic', 'Art ' || k, now(), now()
        FROM brains b, generate_series(1, 260) i, generate_series(1, 2) k WHERE b.slug = 'lib'`)
    try {
      const m = await get<Areas>('map?areas=top')
      assert.equal(m.areas.length, 200)
      assert.equal(m.areas[0]?.area, 'taxes')
      assert.deepEqual(m.areasLeft, { areas: 62, pages: 124 })
      assert.equal(m.count, 7 + 520)
      // And, of all of them, the ones written last: with sizes that say little, they are what to show.
      assert.equal(m.recent?.length, 14)
      assert.ok(m.recent?.every((a) => a.area.startsWith('law-') && a.count === 2))
      const all = await get<Areas>('map?areas=all')
      assert.equal(all.areas.length, 262)
      assert.deepEqual(all.areasLeft, { areas: 0, pages: 0 })
      assert.equal(all.recent, undefined)
    } finally {
      await w.db.query("DELETE FROM pages WHERE id LIKE 'many%'")
    }
  })

  it('an empty wiki has no area, and the map without «areas» is as it was', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'none', purpose: 'Nothing.' })
    const r = await w.call(eric.key, 'GET', '/v1/brains/none/wiki/map?areas=top')
    assert.deepEqual(
      [r.body.count, r.body.areas, r.body.loose],
      [0, [], { count: 0, byType: {}, updatedAt: null }],
    )
    const whole = await get<Record<string, unknown>>('map?status=all')
    assert.deepEqual(Object.keys(whole).sort(), ['count', 'groups', 'intro'])
  })

  it('a row says what its page is about', async () => {
    const r = await get<Listing>('pages?prefix=taxes/vat')
    assert.equal(r.items[0]?.summary, 'Tipo reducido y general.')
    assert.equal(r.facets, undefined, 'only when asked')
  })

  it('looks for each word, in any order and in the summary too, when asked', async () => {
    assert.equal((await get<Listing>('pages?q=reducido')).total, 0)
    assert.equal((await get<Listing>('pages?q=iva tipo')).total, 0)
    for (const q of ['REDUCIDO', 'iva tipo', 'general iva', 'gen%C3%A9ral  taxes/']) {
      const r = await get<Listing>(`pages?q=${q}&words=1`)
      assert.deepEqual(
        r.items.map((x) => x.address),
        ['taxes/vat'],
        q,
      )
    }
    assert.equal((await get<Listing>('pages?q=iva nada&words=1')).total, 0)
  })

  it('puts the best match first: the title itself, then what starts with the words, then a word of it, then the rest', async () => {
    await page('people/iva', { title: 'IVA' })
    await page('people/derivative', { title: 'Derivados' })
    await page('people/iva-rates', { title: 'IVA: los tipos' })
    try {
      const r = await get<Listing>('pages?q=iva&sort=best')
      assert.deepEqual(
        r.items.map((x) => x.title),
        ['IVA', 'IVA: los tipos', 'Iván Ruiz', 'El IVA', 'Plazo del IVA', 'Derivados'],
      )
      const first = await get<Listing>('pages?q=iva&sort=best&limit=2')
      const next = await get<Listing>(`pages?q=iva&sort=best&limit=2&cursor=${first.next}`)
      assert.deepEqual(
        [...first.items, ...next.items].map((x) => x.title),
        ['IVA', 'IVA: los tipos', 'Iván Ruiz', 'El IVA'],
      )
    } finally {
      await w.db.query(
        "DELETE FROM pages WHERE address IN ('people/iva', 'people/derivative', 'people/iva-rates')",
      )
    }
  })

  it('sorts titles as a person reads them, whatever their accents and their case', async () => {
    const r = await get<Listing>('pages?sort=title')
    assert.deepEqual(
      r.items.map((x) => x.title),
      ['Ámbito de la renta', 'Ana', 'El IVA', 'Impuestos', 'Iván Ruiz', 'Notas sueltas', 'Plazo del IVA'],
    )
  })

  it('says how the matches spread: each part counted without its own filter', async () => {
    const r = await get<Listing>('pages?q=iv&facets=1&type=entity')
    assert.equal(r.total, 1)
    const f = r.facets as Facets
    assert.deepEqual(f.types, { topic: 1, decision: 1, entity: 1 }, 'the other types, as if none were chosen')
    assert.deepEqual(f.areas, [{ area: 'people', title: null, count: 1 }])
    assert.deepEqual(f.statuses, { current: 1 })
    const all = (await get<Listing>('pages?facets=1&prefix=taxes')).facets as Facets
    assert.deepEqual(all.areas, [
      { area: 'taxes', title: 'Impuestos', count: 4 },
      { area: 'people', title: null, count: 2 },
    ])
    assert.equal(all.loose, 1, 'a page alone at the top is in no area')
    assert.deepEqual(all.statuses, { current: 3, superseded: 1 })
    assert.deepEqual(all.tags, [
      { tag: 'a', count: 2 },
      { tag: 'b', count: 1 },
    ])
  })

  it('orders by links in the same way whether it counts a few or all of them', async () => {
    // 90 pages with fewer and fewer links in; some linked twice by the same page, by a mention or by a retired one.
    for (let i = 0; i < 90; i++) {
      const a = `rank/p-${String(i).padStart(2, '0')}`
      await page(a)
      await named(a)
    }
    const at = (i: number) => `rank/p-${String(i).padStart(2, '0')}`
    for (let i = 0; i < 90; i++)
      for (let k = 0; k < Math.floor((90 - i) / 6); k++) {
        const from = at((i + 7 * k + 1) % 90)
        if (from === at(i)) continue
        await link(from, at(i))
        if (k % 2) await link(from, at(i), 'depends-on')
        if (k % 3 === 0) await link(from, at(i), 'mentions')
      }
    await w.db.query("UPDATE pages SET status = 'retired' WHERE address IN ('rank/p-08', 'rank/p-15')")
    try {
      for (const more of ['', '&prefix=rank', '&q=p-1', '&status=current']) {
        const every: Item[] = (await get<Listing>(`pages?limit=200${more}`)).items
        const want = [...every]
          .sort((a, b) => b.in - a.in || (a.address < b.address ? -1 : 1))
          .map((x) => [x.address, x.in, x.out])
        const got: unknown[] = []
        for (let cursor: string | null = ''; cursor !== null; ) {
          const r: Listing = await get<Listing>(
            `pages?sort=-in&limit=6${more}${cursor ? `&cursor=${cursor}` : ''}`,
          )
          got.push(...r.items.map((x) => [x.address, x.in, x.out]))
          cursor = r.next
        }
        assert.deepEqual(got, want, more)
      }
    } finally {
      await w.db.query("DELETE FROM pages WHERE address LIKE 'rank/%'")
    }
  })

  it('the best match first, with no words to match, is the order of always', async () => {
    const plain = (await get<Listing>('pages?facets=1')).items.map((x) => x.address)
    for (const q of ['', '&q=', '&q=%20%20', '&words=1&q=%20']) {
      const r = await get<Listing>(`pages?sort=best&facets=1${q}`)
      assert.deepEqual(
        r.items.map((x) => x.address),
        plain,
        q,
      )
    }
    const first = await get<Listing>('pages?sort=best&limit=3')
    const next = await get<Listing>(`pages?sort=best&limit=200&cursor=${first.next}`)
    assert.deepEqual(
      [...first.items, ...next.items].map((x) => x.address),
      plain,
    )
  })

  // What the areas, the pages with none and how a list spreads say, against the lists each number leads to.
  const agree = async (where: string) => {
    const m = await get<Areas>('map?areas=all')
    const f = (await get<Listing>('pages?facets=1&limit=1')).facets as Facets
    const listed = async (q: string) => (await get<Listing>(`pages?limit=200${q}`)).total
    for (const a of m.areas) assert.equal(await listed(`&prefix=${a.area}`), a.count, `${where}: ${a.area}`)
    const alone = await get<Listing>('pages?limit=200&loose=all')
    assert.equal(alone.total, m.loose.count, `${where}: the pages with no area`)
    assert.equal(f.loose, m.loose.count, `${where}: the explorer's pages with no area`)
    assert.deepEqual(
      f.areas.map((a) => [a.area, a.title, a.count]),
      m.areas.map((a) => [a.area, a.title, a.count]),
      `${where}: the same areas in both`,
    )
    assert.equal(
      m.areas.reduce((n, a) => n + a.count, 0) + m.loose.count,
      m.count,
      `${where}: each page in one place`,
    )
    // Narrowed, too: what the column says is what the list has.
    for (const more of ['&status=current', '&status=retired', '&q=a&words=1', '&type=topic']) {
      const n = (await get<Listing>(`pages?facets=1&limit=1${more}`)).facets as Facets
      for (const a of n.areas)
        assert.equal(await listed(`${more}&prefix=${a.area}`), a.count, `${where}: ${a.area}${more}`)
      assert.equal(await listed(`${more}&loose=all`), n.loose, `${where}: with no area${more}`)
    }
  }

  it('what an area is has one answer: the front page, the column of the list and the list each opens', async () => {
    await agree('as it is')
    await page('notas', { title: 'Notas' })
    await page('notas/vieja', { status: 'retired' })
    await page('suelta', { title: 'Suelta' })
    try {
      await agree('with a retired page under one')
      const m = await get<Areas>('map?areas=all')
      assert.equal(m.areas.find((a) => a.area === 'notas')?.count, 2)
      assert.equal(m.loose.count, 2)
      let seed = 11
      const rnd = (n: number) => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return (seed >> 8) % n
      }
      for (let i = 0; i < 60; i++) {
        const top = `r${rnd(25)}`
        const a = rnd(3) ? (rnd(4) ? `${top}/x${i}` : `${top}/y/z${i}`) : `s${i}`
        await page(a, { status: rnd(3) ? 'current' : 'retired', type: rnd(2) ? 'topic' : 'guide' })
        if (rnd(4) === 0) await page(`t${i}`, { status: rnd(2) ? 'current' : 'retired' })
      }
      await agree('with many lone and retired pages')
    } finally {
      await w.db.query("DELETE FROM pages WHERE address ~ '^(notas|suelta|[rst][0-9])'")
    }
  })

  it('one person asking for many lists and maps at once leaves room for the others', async () => {
    let most = 0
    let running = 0
    const db = w.db as unknown as { query: (...a: unknown[]) => Promise<unknown> }
    const real = db.query
    db.query = async function (this: unknown, ...a: unknown[]) {
      const heavy = /FROM pages p WHERE|GROUP BY 1, 2 ORDER BY/.test(String(a[0]))
      if (heavy) most = Math.max(most, ++running)
      try {
        return await real.apply(this, a)
      } finally {
        if (heavy) running -= 1
      }
    }
    try {
      const all = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          w.call(
            rita.key,
            'GET',
            i % 3
              ? `/v1/brains/lib/wiki/pages?q=a+e+i&words=1&facets=1&sort=best&limit=${i + 1}`
              : '/v1/brains/lib/wiki/map?areas=top',
          ),
        ),
      )
      assert.ok(all.every((r) => r.status === 200))
      assert.ok(most > 1 && most <= 4, `${most} at once`)
    } finally {
      db.query = real
    }
  })

  for (const [path, first] of [
    ['graph', /SELECT address, title, type, status, tags FROM pages/],
    ['health', /./],
    ['index', /WITH p AS MATERIALIZED/],
  ] as const)
    it(`the ${path} of a wiki, asked for many times at once by one person, leaves room for the others too`, async () => {
      // Every question of the requests of one person that may run at once is held a moment, to see how many there are.
      const db = w.db as unknown as { query: (...a: unknown[]) => Promise<unknown> }
      const real = db.query
      let most = 0
      let running = 0
      db.query = async function (this: unknown, ...a: unknown[]) {
        const its = /\b(pages|page_links)\b/.test(String(a[0])) && first.test(String(a[0]))
        if (its) most = Math.max(most, ++running)
        try {
          if (its) await new Promise((done) => setTimeout(done, 5))
          return await real.apply(this, a)
        } finally {
          if (its) running -= 1
        }
      }
      try {
        const all = await Promise.all(
          Array.from({ length: 20 }, () => w.call(rita.key, 'GET', `/v1/brains/lib/wiki/${path}`)),
        )
        assert.deepEqual([...new Set(all.map((r) => r.status))], [200])
        assert.ok(most > 1 && most <= 4, `${most} at once`)
      } finally {
        db.query = real
      }
    })

  it('a place far down the most linked says there is nothing there, without counting every link', async () => {
    const cursor = Buffer.from('#9999999').toString('base64url')
    const asked: string[] = []
    const db = w.db as unknown as { query: (...a: unknown[]) => Promise<unknown> }
    const real = db.query
    db.query = function (this: unknown, ...a: unknown[]) {
      asked.push(String(a[0]))
      return real.apply(this, a)
    }
    try {
      const r = await get<Listing>(`pages?sort=-in&cursor=${cursor}`)
      assert.deepEqual([r.items, r.total, r.next], [[], 7, null])
      assert.ok(!asked.some((q) => /page_links/.test(q)), 'no link is read')
    } finally {
      db.query = real
    }
  })

  it('a line of the log says the title of the pages it touched, as they are now', async () => {
    await w.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages)
       SELECT 'log_lib_1', id, now(), $1, 'direct', 'Edited', ARRAY['taxes/was-vat', 'gone', 'people/ana', 'notes', 'taxes']
         FROM brains WHERE slug = 'lib'`,
      [eric.id],
    )
    await named('taxes/was-vat', 'taxes/vat')
    const r = await get<{ items: { pages: string[]; named: { address: string; title: string }[] }[] }>('log')
    assert.equal(r.items[0]?.pages.length, 5)
    assert.deepEqual(r.items[0]?.named, [
      { address: 'taxes/vat', title: 'El IVA' },
      { address: 'people/ana', title: 'Ana' },
      { address: 'notes', title: 'Notas sueltas' },
    ])
  })

  it('any member reads it; to anyone else the brain does not exist', async () => {
    assert.equal((await get<Areas>('map?areas=top', rita.key)).count, 7)
    for (const path of ['map?areas=top', 'map?areas=all', 'pages?facets=1&q=iva&words=1&sort=best', 'log']) {
      const no = await w.call(stranger.key, 'GET', `/v1/brains/lib/wiki/${path}`)
      const none = await w.call(stranger.key, 'GET', `/v1/brains/nowhere/wiki/${path}`)
      assert.deepEqual([no.status, no.body], [404, none.body])
    }
  })
})
