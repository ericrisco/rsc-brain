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
      // Also when they are not among the largest given: the last by their name of all those of two pages.
      await w.db.query(
        "UPDATE pages SET updated_at = now() + interval '1 hour' WHERE address LIKE 'law-99/%' OR address LIKE 'law-98/%'",
      )
      const later = await get<Areas>('map?areas=top')
      for (const a of ['law-98', 'law-99'])
        assert.ok(!later.areas.some((x) => x.area === a), `${a} is not among the largest given`)
      assert.deepEqual(
        later.recent?.slice(0, 2).map((x) => x.area),
        ['law-98', 'law-99'],
      )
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

  it('with a tag, a status and several words, the total and each count are those of the lists they lead to', async () => {
    await page('people/tagged', { type: 'topic', title: 'Tipo de Ana', tags: ['a'], status: 'superseded' })
    await page('lone', { type: 'topic', title: 'Suelta', summary: 'Un tipo general', tags: ['a', 'b'] })
    await page('people/plain', { type: 'guide', title: 'Tipo general', tags: ['c'], status: 'retired' })
    const listed = async (q: Record<string, string>) => {
      const ask = new URLSearchParams({ limit: '200', ...q })
      const r = await get<Listing>(`pages?${ask}`)
      assert.equal(r.items.length, r.total, `${ask}`)
      return r.total
    }
    const count = (n: Record<string, number>, k: string) => n[k] ?? 0
    try {
      for (const q of [
        { tag: 'a' },
        { status: 'superseded' },
        { status: 'current,superseded', tag: 'a' },
        { tag: 'a', type: 'topic', prefix: 'taxes' },
        { q: 'tipo general', words: '1' },
        { q: 'general  TIPO', words: '1', tag: 'b' },
        { q: 'tipo ana', words: '1', tag: 'a', status: 'superseded', type: 'topic' },
        { q: 'tipo', words: '1', loose: 'all', status: 'current' },
      ] as Record<string, string>[]) {
        const r = await get<Listing>(`pages?${new URLSearchParams({ ...q, facets: '1' })}`)
        const where = JSON.stringify(q)
        const f = r.facets as Facets
        assert.ok(r.total > 0, where)
        assert.equal(r.total, await listed(q), where)
        const without = (k: string) => Object.fromEntries(Object.entries(q).filter(([x]) => x !== k))
        for (const type of ['topic', 'entity', 'decision', 'overview', 'guide'])
          assert.equal(count(f.types, type), await listed({ ...q, type }), `${where} ${type}`)
        for (const status of ['current', 'superseded', 'retired', 'stale'])
          assert.equal(count(f.statuses, status), await listed({ ...q, status }), `${where} ${status}`)
        const anywhere = without('loose')
        delete anywhere.prefix
        for (const area of ['taxes', 'people'])
          assert.equal(
            f.areas.find((a) => a.area === area)?.count ?? 0,
            await listed({ ...anywhere, prefix: area }),
            `${where} ${area}`,
          )
        assert.equal(f.loose, await listed({ ...anywhere, loose: 'all' }), `${where} with no area`)
        // Of the tags, as if none were chosen only for the types and the rest: here they are those of the pages listed.
        const tags = Object.fromEntries(f.tags.map((t) => [t.tag, t.count]))
        for (const tag of ['a', 'b', 'c'])
          if (!q.tag) assert.equal(count(tags, tag), await listed({ ...q, tag }), `${where} #${tag}`)
      }
    } finally {
      await w.db.query("DELETE FROM pages WHERE address IN ('people/tagged', 'lone', 'people/plain')")
    }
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

  // One person asks for one thing many times at once. Those that run are held at their first question about the pages, for as long
  // as it takes to see that they are four, and that another person is answered meanwhile.
  for (const path of [
    'pages?q=a+e+i&words=1&facets=1&sort=best',
    'pages?sort=-in',
    'list',
    'map',
    'map?areas=top',
    'graph',
    'health',
    'index',
  ])
    it(`one person asking for ${path} many times at once leaves room for the others`, async () => {
      const db = w.db as unknown as { query: (...a: unknown[]) => Promise<unknown> }
      const real = db.query
      let open = () => {}
      const gate = new Promise<void>((done) => {
        open = done
      })
      let held = 0
      let holds = true
      db.query = async function (this: unknown, ...a: unknown[]) {
        if (holds && /\b(FROM|JOIN) (pages|page_links)\b/.test(String(a[0]))) {
          held += 1
          await gate
        }
        return real.apply(this, a)
      }
      try {
        const hers = Array.from({ length: 12 }, () => w.call(rita.key, 'GET', `/v1/brains/lib/wiki/${path}`))
        const until = Date.now() + 5000
        while (held < 4 && Date.now() < until) await new Promise((done) => setTimeout(done, 5))
        await new Promise((done) => setTimeout(done, 60))
        assert.equal(held, 4, 'hers that run')
        // What another person asks is not held: only a turn could stop it.
        holds = false
        const his = await Promise.race([
          w.call(eric.key, 'GET', `/v1/brains/lib/wiki/${path}`).then((r) => r.status),
          new Promise((done) => setTimeout(() => done('waiting behind hers'), 3000)),
        ])
        assert.equal(his, 200)
        open()
        assert.deepEqual([...new Set((await Promise.all(hers)).map((r) => r.status))], [200])
      } finally {
        open()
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

  it('another brain with the same addresses: its titles, its counts and its areas are its own', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'secret', purpose: 'Only his.' })
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, tags, status, created_at, updated_at)
       SELECT 'sec_' || x.a, b.id, x.a, 'guide', 'Reserved ' || x.a, 'iva', '', '{hidden}', 'stale', now(), now()
         FROM brains b, unnest(ARRAY['taxes', 'taxes/vat', 'people/ana', 'notes', 'notes/one', 'hidden/one']) AS x(a) WHERE b.slug = 'secret'`,
    )
    await w.db.query(
      `INSERT INTO page_addresses (brain_id, address, page_id, created_at)
       SELECT brain_id, address, id, now() FROM pages WHERE id LIKE 'sec_%'`,
    )
    await w.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages)
       SELECT 'log_lib_2', id, now() + interval '1 day', $1, 'direct', 'Edited', ARRAY['taxes/vat', 'hidden/one', 'taxes']
         FROM brains WHERE slug = 'lib'`,
      [eric.id],
    )
    try {
      const log = await get<{ items: { named: unknown }[] }>('log?limit=1', rita.key)
      assert.deepEqual(log.items[0]?.named, [
        { address: 'taxes/vat', title: 'El IVA' },
        { address: 'taxes', title: 'Impuestos' },
      ])
      const r = await get<Listing>('pages?facets=1&q=iva&words=1', rita.key)
      assert.deepEqual(
        [r.total, r.facets?.areas, r.facets?.statuses, r.facets?.tags],
        [
          // «Iván» has it too.
          3,
          [
            { area: 'taxes', title: 'Impuestos', count: 2 },
            { area: 'people', title: null, count: 1 },
          ],
          { current: 2, superseded: 1 },
          [
            { tag: 'b', count: 2 },
            { tag: 'a', count: 1 },
          ],
        ],
      )
      const all = await get<Listing>('pages?facets=1&sort=-in', rita.key)
      // «notes» is an area in the other one, and not here.
      assert.deepEqual([all.total, all.facets?.loose, all.facets?.types.guide], [7, 1, undefined])
      const m = await get<Areas>('map?areas=top', rita.key)
      assert.deepEqual([m.count, m.areas.map((a) => a.title), m.loose.count], [7, ['Impuestos', null], 1])
      // The line of the log says the address it touched, which is of this brain; never the other's title for it.
      assert.doesNotMatch(JSON.stringify(log), /Reserved/)
      for (const x of [r, all, m]) assert.doesNotMatch(JSON.stringify(x), /Reserved|hidden/)
    } finally {
      await w.db.query("DELETE FROM wiki_log WHERE id = 'log_lib_2'")
      await w.db.query("DELETE FROM pages WHERE id LIKE 'sec_%'")
    }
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
