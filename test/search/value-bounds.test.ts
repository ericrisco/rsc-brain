// Spec learning-memory D1 and D2, case by case: each one is an entry or a page that would be lost, or shown where it should not,
// with one of the factors, one of the bounds of what is read, or one of the rules of the start context left out. They come
// from the review of 0.14.0, which found each of them unproven.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { limitSearchFeatures } from '../../src/db/extensions.ts'
import { embedRound } from '../../src/domain/meaning.ts'
import { cut } from '../../src/domain/rarity.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Item = {
  id: string
  address?: string
  title: string
  section?: string
  why: string
  score: number
  factors: {
    relevance: number
    age: number
    confidence: number
    usefulness: number
    pinned: number
    capped_by?: string
  }
}
type Found = { items: Item[]; neighbours: Item[]; leftOut?: { count: number; best: { id: string }[] } }
type Context = Found & {
  text: string
  included: Record<string, number>
  omitted: Record<string, number>
  taskCut?: true
}
type Row = Record<string, unknown> & { id: string; title: string; text: string }

describe('the order by value, case by case', { skip: skipPg, timeout: 600_000 }, () => {
  const was = cut.rows
  const test = fakeProvider('test', 'fake-1')
  let w: World
  let ada: { id: string; key: string }

  const brain = async (slug: string) => {
    await w.call(ada.key, 'POST', '/v1/brains', { slug, purpose: 'V.' })
    await w.call(ada.key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'x' })
    // A cleanup of the wiki, offered to the first who reads, would take a part of the answer.
    await w.db.query(
      'INSERT INTO wiki_cleanup (brain_id, checked_at) SELECT id, $1 FROM brains WHERE slug = $2',
      [w.now, slug],
    )
  }
  const entries = (slug: string, rows: Row[]) =>
    w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, applies_to, pinned, lapse_from, created_at, updated_at, ev_for, ev_against, ev_against_error, ev_used)
       SELECT 'ent_' || b.slug || '_' || x.id, b.id, s.id, coalesce(x.type, 'fact'), CASE WHEN x.type = 'correction' THEN NULL ELSE 'e/' || x.id END, x.title, x.text,
              s.account_id, x.id, x.to, coalesce(x.pinned, false), d.at, d.at, d.at, coalesce(x.for, 1 + coalesce(x.used, 0) * 0.5), coalesce(x.against, 1), coalesce(x.error, 1), coalesce(x.used, 0)
         FROM brains b JOIN sessions s ON s.brain_id = b.id,
              jsonb_to_recordset($2::jsonb) AS x(id text, type text, title text, text text, "to" text, days numeric, pinned boolean, used int, "for" numeric, against numeric, error numeric),
              LATERAL (SELECT $1::timestamptz - make_interval(secs => coalesce(x.days, 0) * 86400) AS at) d WHERE b.slug = $3`,
      [w.now, JSON.stringify(rows), slug],
    )
  const pages = (slug: string, rows: Row[]) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at, ev_for, ev_used)
       SELECT 'pg_' || b.slug || '_' || x.id, b.id, 'p/' || x.id, 'topic', x.title, '', x.text, coalesce(x.status, 'current'), d.at, d.at,
              1 + coalesce(x.used, 0) * 0.5, coalesce(x.used, 0)
         FROM brains b, jsonb_to_recordset($2::jsonb) AS x(id text, title text, text text, status text, used int, days numeric),
              LATERAL (SELECT $1::timestamptz - make_interval(secs => coalesce(x.days, 0) * 86400) AS at) d WHERE b.slug = $3`,
      [w.now, JSON.stringify(rows), slug],
    )
  const many = (n: number, id: string, title: string, more: Record<string, unknown> = {}): Row[] =>
    Array.from({ length: n }, (_, i) => ({ id: `${id}${i}`, title, text: 'x', ...more }))
  const get = async (path: string) => {
    const r = await w.call(ada.key, 'GET', path)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Context
  }
  const context = (slug: string, o: Record<string, string> = {}) =>
    get(`/v1/brains/${slug}/context?${new URLSearchParams(o)}`)
  const bare = (i: { id: string }) => i.id.replace(/^(pg|ent)_[a-z0-9]+_/, '')
  // The first of one result, read in two times and all at once.
  const first = async (query: string, is: string) => {
    for (const rows of [1, Number.POSITIVE_INFINITY]) {
      cut.rows = rows
      const f = await get(`/v1/search?limit=1&${query}`)
      assert.equal(f.items[0]?.id, is, `${rows} rows`)
    }
    cut.rows = was
  }

  before(async () => {
    w = await world({ meaning: { test } })
    // These are about the order of rarity.ts, also in a database that has pg_search.
    limitSearchFeatures(w.db, { bm25: false })
    ada = await w.person('Ada', { isAdmin: true })
  })
  after(async () => {
    cut.rows = was
    await w.close()
  })

  describe('one that is worth more is never lost for reading a part', () => {
    const rare = 'Rhodium '.repeat(20)
    const zinc = 'Zinc '.repeat(20)

    it('an entry that is pinned and much used; one that is only pinned; a fact among notes', async () => {
      await brain('pin')
      await entries('pin', [
        ...many(5, 'a', rare),
        ...many(60, 'b', 'Zinc'),
        { id: 'best', title: zinc, text: 'x', pinned: true, used: 60 },
        ...many(900, 'o', 'Other'),
      ])
      await first('brains=pin&in=entries&q=rhodium%20zinc', 'ent_pin_best')
      await brain('only')
      await entries('only', [
        ...many(5, 'a', rare),
        ...many(7, 'b', zinc),
        { id: 'best', title: zinc, text: 'x', pinned: true },
        ...many(900, 'o', 'Other'),
      ])
      await first('brains=only&in=entries&q=rhodium%20zinc', 'ent_only_best')
      await brain('fact')
      await entries('fact', [
        ...many(5, 'a', rare, { type: 'note' }),
        ...many(7, 'b', zinc, { type: 'note' }),
        { id: 'best', title: zinc, text: 'x' },
        ...many(900, 'o', 'Other'),
      ])
      await first('brains=fact&in=entries&q=rhodium%20zinc', 'ent_fact_best')
    })

    it('a page used a little; a much used one of the second brain', async () => {
      await brain('some')
      await pages('some', [
        ...many(5, 'a', rare),
        ...many(7, 'b', zinc),
        { id: 'best', title: zinc, text: 'x', used: 2 },
        ...many(900, 'o', 'Other'),
      ])
      await first('brains=some&in=pages&q=rhodium%20zinc', 'pg_some_best')
      await brain('one')
      await brain('two')
      await pages('one', [...many(5, 'a', 'Rhodium'), ...many(15, 'b', 'Zinc'), ...many(500, 'o', 'Other')])
      await pages('two', [
        { id: 'best', title: 'Zinc', text: 'x', used: 60 },
        ...many(15, 'b', 'Zinc'),
        ...many(400, 'o', 'Other'),
      ])
      for (const brains of ['one,two', 'two,one'])
        await first(`brains=${brains}&in=pages&q=rhodium%20zinc`, 'pg_two_best')
    })

    it('a much used stale page, and one that is close in meaning, are said to be left out', async () => {
      await brain('out')
      await pages('out', [
        // Rarer than zinc, so read first; not so much that a stale page cannot be worth more.
        ...many(12, 'a', rare),
        ...many(28, 'b', 'Zinc'),
        { id: 'best', title: zinc, text: 'x', used: 60, status: 'stale' },
        ...many(900, 'o', 'Other'),
      ])
      const on = await w.callWeb(await w.web(ada.id), 'PUT', '/v1/admin/meaning', {
        provider: 'test',
        accept: true,
      })
      assert.equal(on.status, 200, on.text)
      await brain('near')
      await pages('near', [
        ...many(4, 'v', 'Note', { text: 'viewers logo' }),
        { id: 'old', title: 'Note', text: 'viewers', status: 'stale' },
        { id: 'q', title: 'Quartz', text: 'x' },
        ...many(194, 'z', 'Note', { text: 'zinc here' }),
        ...many(200, 'o', 'Note', { text: 'nothing' }),
      ])
      await brain('only2')
      await pages('only2', [
        { id: 'z', title: 'Zinc', text: 'zinc' },
        ...many(5, 'd', 'Doc', { text: 'zinc of something long' }),
      ])
      await entries('only2', [
        { id: 'new', title: 'New', text: 'zz' },
        { id: 'old', title: 'Viewers', text: 'viewers' },
        ...many(5, 'q', 'Other'),
      ])
      await w.db.query(
        "UPDATE entries SET superseded_by = 'ent_only2_new', topic = NULL WHERE id = 'ent_only2_old'",
      )
      while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
      for (const rows of [1, 200, Number.POSITIVE_INFINITY]) {
        cut.rows = rows
        for (const [q, is] of [
          ['brains=out&in=pages&limit=1&q=rhodium%20zinc', 'pg_out_best'],
          ['brains=near&limit=2&q=zinc%20quartz%20audience', 'pg_near_old'],
          // Nothing in its table has a word of what is asked.
          ['brains=only2&limit=2&q=audience%20zinc', 'ent_only2_old'],
        ] as const)
          assert.deepEqual(
            (await get(`/v1/search?${q}`)).leftOut?.best.map((h) => h.id),
            [is],
            `${q}, ${rows}`,
          )
      }
      cut.rows = was
      const off = await w.callWeb(await w.web(ada.id), 'DELETE', '/v1/admin/meaning')
      assert.ok(off.status < 300, off.text)
    })
  })

  describe('the factors', () => {
    it('a correction does not age, and is trusted as a decision; one corrected and much used is worth 1 at most', async () => {
      await brain('cor')
      await entries('cor', [
        { id: 'fix', type: 'correction', title: 'Zinc', text: 'x', days: 50 },
        { id: 'learn', type: 'learning', title: 'Zinc', text: 'x', days: 50 },
        { id: 'both', title: 'Zinc', text: 'x', for: 3.5, against: 5, error: 2, used: 5 },
      ])
      const of = new Map((await get('/v1/search?brains=cor&q=zinc')).items.map((i) => [bare(i), i]))
      assert.deepEqual([of.get('fix')?.factors.age, of.get('fix')?.factors.confidence], [1, 1])
      assert.ok(Number(of.get('fix')?.score) > Number(of.get('learn')?.score))
      assert.equal(of.get('both')?.factors.usefulness, 1)
    })

    it('what ages is worth half after each half-life, and half of that after the next', async () => {
      await brain('old')
      await entries('old', [
        { id: 'a', type: 'learning', title: 'Zinc', text: 'x', days: 90 },
        { id: 'b', type: 'learning', title: 'Zinc', text: 'x', days: 270 },
      ])
      const of = new Map(
        (await get('/v1/search?brains=old&q=zinc&include=expired')).items.map((i) => [bare(i), i]),
      )
      assert.deepEqual([of.get('a')?.factors.age, of.get('b')?.factors.age], [0.5, 0.125])
    })

    it('a word that every text says and no title has is what there is to find', async () => {
      await brain('every')
      await entries('every', many(40, 'e', 'Rule', { text: 'The clinic opens.' }))
      const [is] = (await get('/v1/search?brains=every&q=clinic')).items
      assert.ok(Number(is?.factors.relevance) > 0.3, `${is?.factors.relevance}`)
    })

    it('a decision of 76 days goes before a step of today that says the same (CA-D4)', async () => {
      await brain('days')
      await entries('days', [
        { id: 'decision', type: 'decision', title: 'Zinc', text: 'x', days: 76 },
        { id: 'step', type: 'step', title: 'Zinc', text: 'x' },
      ])
      assert.deepEqual((await get('/v1/search?brains=days&q=zinc')).items.map(bare), ['decision', 'step'])
    })

    it('relevance is from 0 to 1 for a phrase and for a number and its word', async () => {
      await brain('phrase')
      await entries('phrase', [
        { id: 'a', title: 'Payment deadline', text: 'payment deadline' },
        { id: 'n', title: 'Article 12', text: 'article 12' },
        ...many(30, 'o', 'Other'),
      ])
      for (const q of ['"payment deadline"', 'article 12', '"payment deadline" payment']) {
        const [is] = (await get(`/v1/search?brains=phrase&q=${encodeURIComponent(q)}`)).items
        assert.ok(
          is && is.factors.relevance > 0.2 && is.factors.relevance <= 1,
          `${q}: ${is?.factors.relevance}`,
        )
      }
    })

    it('by date is by date, also with what was superseded (CA-D20)', async () => {
      await brain('dates')
      await entries('dates', [
        { id: 'a', title: 'Zinc zinc', text: 'zinc', days: 5 },
        { id: 'b', title: 'Note', text: 'zinc once', days: 1 },
        { id: 'c', title: 'Zinc', text: 'x', days: 3 },
      ])
      assert.deepEqual((await get('/v1/search?brains=dates&q=zinc&order=date')).items.map(bare), [
        'b',
        'c',
        'a',
      ])
      await w.db.query("UPDATE entries SET superseded_by = 'ent_dates_a' WHERE id = 'ent_dates_b'")
      const all = await get('/v1/search?brains=dates&q=zinc&order=date&include=superseded')
      assert.deepEqual(all.items.map(bare), ['b', 'c', 'a'])
    })

    it('an agent asks for the newest first, or for what is worth most, with its tool (CA-D20)', async () => {
      const ask = async (more: Record<string, unknown>) => {
        const res = await fetch(`${w.base}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ada.key}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'mem_search', arguments: { q: 'zinc', brains: ['mcp'], ...more } },
          }),
        })
        const { result } = (await res.json()) as { result: { content: { text: string }[] } }
        return (JSON.parse(result.content[0]?.text ?? '') as Found).items.map(bare)
      }
      await brain('mcp')
      await entries('mcp', [
        { id: 'a', title: 'Zinc zinc', text: 'zinc', days: 5 },
        { id: 'b', title: 'Note', text: 'zinc once', days: 1 },
      ])
      assert.deepEqual(await ask({ order: 'date' }), ['b', 'a'])
      assert.deepEqual(await ask({ order: 'value' }), ['a', 'b'])
      assert.deepEqual(await ask({}), ['a', 'b'])
    })

    it('a page there for a link is as relevant as the one that brought it, and never above it (CA-D15)', async () => {
      await brain('dep')
      await pages('dep', [
        { id: 'src', title: 'Walrus', text: 'The walrus process.', days: 2 },
        { id: 'base', title: 'Base', text: 'What all rests on.', used: 4 },
        { id: 'low', title: 'Low', text: 'Stale.', status: 'stale' },
      ])
      await w.db.query(
        "INSERT INTO page_links (brain_id, from_page, to_page, kind) SELECT id, 'pg_dep_src', x, 'depends-on' FROM brains, unnest(ARRAY['pg_dep_base', 'pg_dep_low']) x WHERE slug = 'dep'",
      )
      const f = await get('/v1/search?brains=dep&q=walrus&neighbours=1&include=stale')
      const src = f.items[0] as Item
      const c = await context('dep', { task: 'walrus' })
      for (const [where, items] of [
        ['search', f.neighbours],
        ['context', c.items.slice(1)],
      ] as const) {
        const [base, low] = ['base', 'low'].map((x) => items.find((i) => bare(i) === x) as Item)
        assert.ok(base && low, where)
        assert.deepEqual(
          [base.score, base.factors.capped_by, base.factors.relevance],
          [src.score, src.id, src.factors.relevance],
          where,
        )
        assert.ok(
          base.factors.relevance * base.factors.confidence * base.factors.usefulness > src.score * 1.2,
          where,
        )
        // Under it, it is worth what it is worth.
        assert.equal(low.factors.capped_by, undefined, where)
        assert.ok(Math.abs(low.score - src.factors.relevance * 1.2) < 0.001, `${where}: ${low.score}`)
      }
      assert.deepEqual(c.items.map(bare), ['src', 'base', 'low'])
    })
  })

  describe('the start context', () => {
    it('a much used entry that has a word of the task, and is not about it, stays out (CA-D2)', async () => {
      await brain('low')
      await entries('low', [
        { id: 'loved', title: 'Coffee', text: 'The coffee machine by the harbour leaks.', used: 60 },
        { id: 'plain', title: 'Harbour cranes', text: 'The harbour cranes are greased on Mondays.' },
        ...many(60, 'h', 'Note', { text: 'harbour' }),
        ...many(30, 'o', 'Other'),
      ])
      const task = 'grease the harbour cranes'
      const found = (await get(`/v1/search?brains=low&limit=50&q=${encodeURIComponent(task)}`)).items.map(
        bare,
      )
      assert.deepEqual(found.slice(0, 2), ['plain', 'loved'])
      assert.deepEqual((await context('low', { task })).items.map(bare), ['plain'])
    })

    it('the gate is of the relevance, not of what it is worth: being used does not open it (CA-D2)', async () => {
      const near: number[] = []
      for (const n of [10, 14, 18, 22, 26, 30, 36]) {
        await brain(`gate${n}`)
        await entries(`gate${n}`, [
          { id: 'loved', title: 'Coffee', text: 'The coffee machine by the harbour leaks.', used: 60 },
          { id: 'plain', title: 'Harbour cranes', text: 'The harbour cranes are greased on Mondays.' },
          ...many(n, 'h', 'Note', { text: 'harbour' }),
          ...many(30, 'o', 'Other'),
        ])
        const task = 'grease the harbour cranes'
        const all = (await get(`/v1/search?brains=gate${n}&limit=50&q=${encodeURIComponent(task)}`)).items
        const loved = all.find((i) => bare(i) === 'loved') as Item
        const inside = (await context(`gate${n}`, { task })).items.some((i) => bare(i) === 'loved')
        assert.equal(inside, loved.factors.relevance >= 0.03, `${n}: ${loved.factors.relevance}`)
        if (!inside && loved.score >= 0.03) near.push(loved.factors.relevance)
      }
      assert.ok(near.length > 0)
    })

    it('a word that only a stale page has, or only an entry, is asked for; one that only what was replaced has, is not', async () => {
      const cranes = many(30, 'l', 'Rule', { type: 'decision', text: 'the cranes are greased on Monday' })
      const task = 'zircon tungsten beryllium osmium iridium gallium cranes'
      const said = { title: 'zircon tungsten beryllium osmium iridium gallium', text: 'x' }
      const ids = async (slug: string) => (await context(slug, { task, max: '128000' })).items.map(bare)
      await brain('inpage')
      await entries('inpage', [...cranes, ...many(400, 'o', 'Other')])
      await pages('inpage', [{ id: 'p', ...said, status: 'stale' }])
      assert.deepEqual(await ids('inpage'), ['p'])
      await brain('inentry')
      await entries('inentry', [...cranes, { id: 'e', ...said }, ...many(400, 'o', 'Other')])
      await pages('inentry', [{ id: 'x', title: 'Other', text: 'x' }])
      assert.deepEqual(await ids('inentry'), ['e'])
      await w.db.query("UPDATE entries SET superseded_by = 'ent_inentry_o1' WHERE id = 'ent_inentry_e'")
      assert.equal((await ids('inentry')).length, 30)
    })

    it('words that all the brain says still find what is about them', async () => {
      await brain('clinic')
      await entries(
        'clinic',
        ['opens at nine', 'takes cards', 'closes on Sundays', 'has two doors'].map((x, i) => ({
          id: `d${i}`,
          type: 'decision',
          title: `Rule ${i}`,
          text: `The clinic ${x}.`,
        })),
      )
      for (const task of ['clinic', 'write a page about the clinic'])
        assert.equal((await context('clinic', { task })).items.length, 4, task)
    })

    it('of a long task a title with one of its words is enough, and a word of it in a text is not', async () => {
      await brain('share')
      const letters = 'abcdefghijklmnopqrstuvwxyz'
      const word = (i: number) => `mat${letters[i % 26]}${letters[Math.floor(i / 26)]}q`
      const words = Array.from({ length: 22 }, (_, i) => word(i))
      await entries('share', [
        { id: 'titled', title: 'Cranes', text: 'Greased on Mondays.' },
        { id: 'said', title: 'Note', text: 'About cranes.' },
        ...words.map((x, i) => ({ id: `m${i}`, title: x, text: x })),
      ])
      const c = await context('share', { task: `cranes ${words.join(' ')}`, max: '128000' })
      const got = c.items.map(bare)
      const relevance = c.items.find((i) => bare(i) === 'titled')?.factors.relevance ?? 1
      assert.ok(relevance < 0.03, `${relevance}`)
      assert.ok(got.includes('titled') && !got.includes('said'), got.join())
    })

    it('only the first 2 000 characters of a task count, and exactly so many are not a cut', async () => {
      await brain('cut')
      await entries('cut', [
        { id: 'coffee', title: 'Coffee', text: 'x' },
        { id: 'cranes', title: 'Cranes', text: 'x' },
        ...many(5, 'o', 'Other'),
      ])
      const long = await context('cut', { task: `coffee ${'and '.repeat(600)} cranes` })
      assert.deepEqual([long.items.map(bare), long.taskCut], [['coffee'], true])
      const exact = `${`coffee ${'and '.repeat(600)}`.slice(0, 1993)} `
      assert.equal(`${exact}cranes`.length, 2000)
      const whole = await context('cut', { task: `${exact}cranes` })
      assert.deepEqual([whole.items.map(bare).sort(), whole.taskCut], [['coffee', 'cranes'], undefined])
    })

    it('a correction for another agent does not go in by what it is worth; stale pages about the task do', async () => {
      await brain('other')
      await entries('other', [
        { id: 'logo', type: 'correction', title: 'Logo', text: 'Use the blue logo.', to: 'designer' },
        { id: 'f', title: 'Fact', text: 'x' },
      ])
      assert.deepEqual((await context('other', { agent: 'narrator' })).items.map(bare), ['f'])
      await brain('stale')
      await pages('stale', [
        { id: 'old', title: 'Walrus', text: 'x', status: 'stale' },
        ...many(5, 'o', 'Other'),
      ])
      assert.deepEqual((await context('stale', { task: 'walrus' })).items.map(bare), ['old'])
    })

    it('many good pages do not hide the entries, nor the correction, whatever is read first (CA-D7)', async () => {
      await brain('crowd')
      await pages('crowd', many(210, 'h', 'Harbour crane gantry'))
      await entries('crowd', [
        {
          id: 'fix',
          type: 'correction',
          title: 'When',
          text: 'The gantry crane is greased on Tuesday, not Monday.',
          to: 'marketing',
        },
        { id: 'said', type: 'decision', title: 'Out of order', text: 'The big gantry crane does not work.' },
        ...many(600, 'n', 'Run', { type: 'step', text: 'crane checked', days: 5 }),
        ...many(600, 'g', 'Run', { type: 'step', text: 'gantry checked', days: 5 }),
        ...many(250, 'm', 'Tide', { type: 'step', text: 'harbour closed', days: 5 }),
        ...many(3000, 'o', 'Other'),
      ])
      const read = async (rows: number, max: string) => {
        cut.rows = rows
        const c = await context('crowd', { task: 'harbour crane gantry', max })
        cut.rows = was
        assert.ok(c.text.includes('greased on Tuesday'), `${rows}, ${max}`)
        return [c.included, c.omitted, c.items.map((i) => i.id)]
      }
      for (const max of ['4000', '16000'])
        assert.deepEqual(await read(was, max), await read(Number.POSITIVE_INFINITY, max), max)
    })

    it('words that only expired steps have do not close it, however many the steps are', async () => {
      const gone = 'zircon tungsten beryllium osmium iridium gallium indium cadmium'
      await brain('steps')
      await entries('steps', [
        ...many(120, 'g', gone, { type: 'step', days: 100 }),
        ...many(30, 'l', 'Rule', { type: 'decision', text: 'the cranes are greased on Monday' }),
        ...many(400, 'o', 'Other'),
      ])
      for (const task of [`${gone} cranes`, `${gone.split(' ').slice(0, 5).join(' ')} cranes`])
        assert.equal((await context('steps', { task })).items.length, 30, task)
    })

    it('nor when many steps of a finished job share the word of the task that weighs most', async () => {
      await brain('job')
      await entries('job', [
        ...many(51, 'm', 'Migration', { type: 'step', days: 900 }),
        ...many(400, 'c', 'Rule', { type: 'decision', text: 'The clinic decided.' }),
        ...many(200, 'o', 'Other', { type: 'decision' }),
      ])
      assert.ok((await context('job', { task: 'clinic migration' })).items.length > 100)
    })

    it('of many words, the ones that weigh most say what a long task asks for', async () => {
      const common = ['harbour', 'yard', 'office', 'supplier', 'invoice', 'monday']
      const rare = ['rhodium', 'zircon', 'tungsten', 'osmium', 'iridium', 'gallium']
      await brain('heavy')
      await entries('heavy', [
        ...rare.map((x) => ({ id: x, title: x, text: 'x' })),
        ...common.flatMap((x) => many(60, x, 'Note', { text: `about ${x}` })),
        ...many(200, 'o', 'Other'),
      ])
      const c = await context('heavy', { task: [...common, ...rare].join(' '), max: '128000' })
      assert.deepEqual(c.items.map(bare).sort(), [...rare].sort())
    })

    it('titles full of quotes do not take the answer of the tool over its limit; more room never gives less', async () => {
      await brain('quoted')
      await entries('quoted', many(450, 'e', 'Crane'))
      await pages('quoted', many(2000, 'p', 'The "plan" for "the" "crane" of the "yard"'))
      const ask = async (max: number) => {
        const res = await fetch(`${w.base}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ada.key}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'mem_context', arguments: { brain: 'quoted', max, task: 'crane' } },
          }),
        })
        const { result } = (await res.json()) as { result: { content: { text: string }[] } }
        const text = result.content[0]?.text ?? ''
        assert.ok(text.startsWith('{') && text.endsWith('}'), text.slice(-120))
        return JSON.parse(text) as Context
      }
      const [some, more] = [await ask(90_000), await ask(128_000)]
      // A few items less may go in, for the map has its eighth of more room.
      assert.ok(more.items.length > some.items.length * 0.9, `${more.items.length}, ${some.items.length}`)
      assert.ok(more.text.length >= some.text.length, `${more.text.length}, ${some.text.length}`)
      const map = /<<<map [^>]*>>>\n([\s\S]*?)<<<end>>>/.exec(more.text)?.[1] ?? ''
      assert.ok(map.length >= 128_000 / 8, `the map has its eighth: ${map.length}`)
    })

    it('with very many short things about the task the answer is still whole', async () => {
      await brain('short')
      await entries('short', many(450, 'e', 'Crane'))
      await pages('short', many(450, 'p', 'Crane'))
      const c = await context('short', { task: 'crane', max: '128000' })
      assert.ok(typeof c.text === 'string' && c.items.length > 300, JSON.stringify(c).slice(0, 200))
      assert.equal(c.items.length + (c.omitted['about your task'] ?? 0), 800)
      assert.ok((c.included.map ?? 0) > 0)
    })

    it('the last summary is that of the same agent, whichever key of the service asks (CA-D25)', async () => {
      const f = await w.service('Factory')
      await brain('ag')
      await w.member('ag', f.id, 'contributor')
      for (const agent of ['writer', 'designer']) {
        const k = await w.call(f.key, 'POST', '/v1/keys/short', {
          writeBrain: 'ag',
          ref: 'run 1',
          agent,
          ttlMinutes: 60,
        })
        assert.ok(k.status < 300, k.text)
        const secret = (k.body.key as { secret: string }).secret
        const r = await w.call(secret, 'POST', '/v1/brains/ag/entries', {
          type: 'summary',
          title: `Of the ${agent}`,
          content: 'What was done.',
        })
        assert.equal(r.status, 201, r.text)
        w.advance(60_000)
        const own = await w.call(secret, 'GET', '/v1/brains/ag/context')
        assert.equal((own.body.items as Item[])[0]?.title, `Of the ${agent}`)
      }
      const by = async (more: string) => {
        const r = await w.call(f.key, 'GET', `/v1/brains/ag/context?task=other${more}`)
        assert.equal(r.status, 200, r.text)
        return (r.body.items as Item[]).map((i) => [i.title, i.section])
      }
      assert.deepEqual(await by('&agent=writer'), [['Of the writer', 'last summary']])
      assert.deepEqual(await by('&agent=nobody'), [])
      assert.deepEqual(await by(''), [['Of the designer', 'last summary']])
    })
  })
})
