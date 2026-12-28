// What the first screen draws of every brain (spec home-brains): the areas and the links of each portrait, how much it
// was used in the last 7 days, and the latest that happened in all of them. The figures are those of the database and of
// the overview of each brain; and nobody gets more than their part (pack rule 7): a brain one is not in never comes, and
// in one a person does not curate the use counts only their own.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Charts } from '../../src/domain/charts.ts'
import { type HomeData, LATEST_RUN } from '../../src/domain/home.ts'
import { HOME_AREAS } from '../../src/domain/portraits.ts'
import { purgeTurn } from '../../src/domain/wiki/turn.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('the first screen: every brain', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let bo: { id: string; key: string }
  const ids: Record<string, string> = {}
  const get = async (key: string, q = '') => {
    const r = await w.call(key, 'GET', `/v1/home${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as HomeData
  }
  const of = (h: HomeData, slug: string) => {
    const b = h.brains.find((x) => x.slug === slug)
    assert.ok(b, slug)
    return b
  }
  const total = (h: HomeData, slug: string) => of(h, slug).week.reduce((n, d) => n + d.uses, 0)
  const track = (slug: string, who: string, at: string, kind = 'read') =>
    w.db.query(
      `INSERT INTO trail (brain_id, at, account_id, credential_id, kind, query)
       SELECT $1, $2, $3, id, $4, 'a secret question' FROM credentials WHERE account_id = $3 ORDER BY id LIMIT 1`,
      [ids[slug], at, who, kind],
    )
  const event = (
    slug: string,
    who: string | null,
    at: string,
    kind: string,
    o: { label?: string; client?: string; target?: string; query?: string } = {},
  ) =>
    w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, label, client, target_id, query)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ids[slug], at, kind, who, o.label ?? null, o.client ?? null, o.target ?? null, o.query ?? null],
    )

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    bo = await w.person('Bo')
    for (const slug of ['law', 'crm', 'empty'])
      assert.equal((await w.call(eric.key, 'POST', '/v1/brains', { slug })).status, 201)
    assert.equal((await w.call(bo.key, 'POST', '/v1/brains', { slug: 'bos' })).status, 201)
    await w.member('law', ana.id, 'contributor')
    for (const r of await w.db.query('SELECT id, slug FROM brains')) ids[String(r.slug)] = String(r.id)
    await w.db.query('DELETE FROM events')
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at) VALUES
         ('p1', $1, 'code', 'source', 'The code', 'current', now(), now()),
         ('p2', $1, 'code/one', 'topic', 'One', 'stale', now(), now()),
         ('p3', $1, 'code/two', 'topic', 'Two', 'superseded', now(), now()),
         ('p4', $1, 'code/gone', 'topic', 'Gone', 'retired', now(), now()),
         ('p5', $1, 'tax/here', 'topic', 'Here', 'current', now(), now()),
         ('p6', $1, 'tax/gone', 'topic', 'Gone', 'retired', now(), now()),
         ('p7', $1, 'work', 'topic', 'Work', 'current', now(), now()),
         ('b1', $2, 'private', 'topic', 'Bo keeps this', 'current', now(), now())`,
      [ids.law, ids.bos],
    )
    await w.db.query(
      `INSERT INTO page_addresses (brain_id, address, page_id, created_at)
         SELECT brain_id, address, id, now() FROM pages`,
    )
    // Where «work» was before it moved: a mention that names its old address still leads to it.
    await w.db.query(
      "INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1, 'jobs/work', 'p7', now())",
      [ids.law],
    )
    await w.db.query(
      `INSERT INTO page_links (brain_id, from_page, to_page, to_address, kind) VALUES
         ($1, 'p2', 'p1', NULL, 'part-of'),
         ($1, 'p2', 'p5', NULL, 'related'),
         ($1, 'p5', NULL, 'code/one', 'mentions'),
         ($1, 'p5', NULL, 'jobs/work', 'mentions'),
         ($1, 'p5', NULL, 'code/gone', 'mentions'),
         ($1, 'p5', NULL, 'work/nowhere', 'mentions'),
         ($1, 'p6', 'p7', NULL, 'related')`,
      [ids.law],
    )
    // Now is 2026-10-29T10:00Z. 23:30 UTC of the 28th is already the 29th in Madrid.
    await track('law', eric.id, '2026-10-29T09:30:00Z')
    await track('law', eric.id, '2026-10-28T23:30:00Z', 'search')
    await track('law', ana.id, '2026-10-29T08:00:00Z', 'context')
    await track('law', ana.id, '2026-10-24T08:00:00Z')
    await track('law', eric.id, '2026-10-22T08:00:00Z')
    await track('bos', bo.id, '2026-10-29T08:00:00Z')
  })
  after(async () => w?.close())

  it('each brain comes with its areas, the largest first, and how up to date they are', async () => {
    const h = await get(eric.key)
    assert.deepEqual(h.brains.map((b) => b.slug).sort(), ['crm', 'empty', 'law'])
    assert.deepEqual(of(h, 'law').areas, [
      { area: 'code', title: 'The code', count: 3, current: 1, stale: 1 },
      { area: 'tax', title: null, count: 1, current: 1, stale: 0 },
      { area: 'work', title: 'Work', count: 1, current: 1, stale: 0 },
    ])
    assert.deepEqual(of(h, 'law').areasLeft, { areas: 0, pages: 0 })
    assert.deepEqual(of(h, 'empty').areas, [])
  })

  it('the old name of an area is gone once something is purged in its brain, however soon it is asked again', async () => {
    const made = await w.call(eric.key, 'POST', '/v1/brains', { slug: 'moved' })
    assert.equal(made.status, 201, made.text)
    const id = String((await w.db.one("SELECT id FROM brains WHERE slug = 'moved'"))?.id)
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
       SELECT 'mv' || n, $1, 'old-secret/p' || n, 'topic', 'Page', 'current', now(), now() FROM generate_series(1, 3) n`,
      [id],
    )
    const areas = async () => of(await get(eric.key), 'moved').areas.map((a) => a.area)
    assert.deepEqual(await areas(), ['old-secret'])
    await w.db.query(
      "UPDATE pages SET address = replace(address, 'old-secret', 'named') WHERE brain_id = $1",
      [id],
    )
    // Kept for a while: nothing says yet that it is another.
    assert.deepEqual(await areas(), ['old-secret'])
    await w.db.tx((db) => purgeTurn(db, id))
    assert.deepEqual(await areas(), ['named'])
  })

  it('the links between areas count only between live pages, a mention by where its address leads now', async () => {
    // code–tax: p2 related p5, and p5 mentions code/one. tax–work: the old address of «work». Not those of a retired
    // page, to one, to nowhere, nor inside an area.
    assert.deepEqual(of(await get(eric.key), 'law').between, [
      { a: 0, b: 1, links: 2 },
      { a: 1, b: 2, links: 1 },
    ])
  })

  it('the use of 7 days is that of the overview of the brain, in the days of the time zone asked for', async () => {
    for (const tz of ['', '?tz=Europe/Madrid']) {
      const h = await get(eric.key, tz)
      const c = (await w.call(eric.key, 'GET', `/v1/brains/law/charts${tz}`)).body as unknown as Charts
      assert.deepEqual(
        of(h, 'law').week,
        c.points.map((p) => ({ at: p.at, uses: p.reads + p.searches + p.contexts })),
      )
      assert.equal(of(h, 'law').own, false)
      assert.deepEqual(
        of(h, 'law').areas.map((a) => [a.area, a.title, a.count, a.current]),
        c.areas.map((a) => [a.area, a.title, a.count, a.current]),
      )
    }
    assert.equal(of(await get(eric.key), 'law').week.at(-1)?.uses, 2)
    assert.equal(of(await get(eric.key, '?tz=Europe/Madrid'), 'law').week.at(-1)?.uses, 3)
    assert.equal(total(await get(eric.key), 'crm'), 0)
    assert.equal(of(await get(eric.key), 'crm').week.length, 7)
    assert.equal((await w.call(eric.key, 'GET', '/v1/home?tz=Moon/Sea')).status, 400)
  })

  it('each use falls on its own day when the clocks changed that week, from the first hour of the oldest', async () => {
    // In Madrid the clocks went back on the 25th: two hours ahead before it, one after.
    await track('crm', eric.id, '2026-10-22T21:59:59Z')
    await track('crm', eric.id, '2026-10-22T22:00:00Z')
    await track('crm', eric.id, '2026-10-23T22:30:00Z')
    assert.deepEqual(
      of(await get(eric.key, '?tz=Europe/Madrid'), 'crm').week.map((d) => [d.at, d.uses]),
      [
        ['2026-10-23', 1],
        ['2026-10-24', 1],
        ['2026-10-25', 0],
        ['2026-10-26', 0],
        ['2026-10-27', 0],
        ['2026-10-28', 0],
        ['2026-10-29', 0],
      ],
    )
    await w.db.query('DELETE FROM trail WHERE brain_id = $1', [ids.crm])
  })

  it('a contributor gets only their own use, and no brain they are not in', async () => {
    const h = await get(ana.key)
    assert.deepEqual(
      h.brains.map((b) => b.slug),
      ['law'],
    )
    assert.equal(of(h, 'law').own, true)
    assert.equal(total(h, 'law'), 2)
    assert.equal(total(await get(eric.key), 'law'), 4)
    assert.ok(!JSON.stringify(h).includes('Bo keeps this'))
    assert.deepEqual((await get((await w.person('Cy')).key)).brains, [])
  })

  it('a key for some brains gets only those, and the short key of an agent only what it did itself', async () => {
    const some = await w.token(eric.id, { brainIds: [ids.crm as string] })
    assert.deepEqual(
      (await get(some)).brains.map((b) => b.slug),
      ['crm'],
    )
    const service = await w.service('Factory')
    await w.member('law', service.id, 'contributor')
    await w.member('crm', service.id, 'contributor')
    await track('law', service.id, '2026-10-29T07:00:00Z')
    assert.equal(total(await get(service.key), 'law'), 1)
    const short = await w.call(service.key, 'POST', '/v1/keys/short', {
      writeBrain: 'law',
      ref: 'r_1',
      ttlMinutes: 60,
    })
    assert.equal(short.status, 201, short.text)
    const h = await get((short.body.key as { secret: string }).secret)
    assert.deepEqual(
      h.brains.map((b) => b.slug),
      ['law'],
    )
    assert.equal(of(h, 'law').own, true)
    assert.equal(total(h, 'law'), 0, 'what another key of its service did is not its own')
  })

  describe('the latest', () => {
    before(async () => {
      for (let i = 0; i < 3; i++)
        await event('law', eric.id, `2026-10-29T09:0${i}:00Z`, 'wiki.changed', {
          label: `Direct edit: code/${i}`,
          client: 'Claude Code',
        })
      await event('law', ana.id, '2026-10-29T08:00:00Z', 'entry.saved', { label: 'We raise the price' })
      await event('law', ana.id, '2026-10-29T09:30:00Z', 'search', { query: 'a secret question' })
      await event('law', eric.id, '2026-10-29T09:31:00Z', 'read', { label: 'code/one' })
      await event('law', eric.id, '2026-10-29T09:32:00Z', 'brain.exported', { label: 'docs' })
      await event('crm', eric.id, '2026-10-29T08:30:00Z', 'proposal.submitted', { label: 'Two prices' })
      await event('crm', eric.id, '2026-08-01T08:30:00Z', 'entry.saved', { label: 'Long ago' })
      await event('bos', bo.id, '2026-10-29T09:59:00Z', 'entry.saved', { label: 'Only for Bo' })
    })

    it('says who did what and where, the newest first, a run of the same as one', async () => {
      const h = await get(eric.key)
      assert.deepEqual(
        h.latest.map((l) => [l.at, l.brain, l.kind, l.who, l.client, l.label, l.times]),
        [
          [
            '2026-10-29T09:02:00.000Z',
            'law',
            'wiki.changed',
            'Eric',
            'Claude Code',
            'Direct edit: code/2',
            3,
          ],
          ['2026-10-29T08:30:00.000Z', 'crm', 'proposal.submitted', 'Eric', null, 'Two prices', 1],
          ['2026-10-29T08:00:00.000Z', 'law', 'entry.saved', 'Ana', null, 'We raise the price', 1],
        ],
      )
    })

    it('never tells anyone what was searched, read or exported, nor of a brain they are not in', async () => {
      for (const key of [eric.key, ana.key]) {
        const all = JSON.stringify(await get(key))
        assert.ok(!all.includes('secret question') && !all.includes('Only for Bo'), all)
        assert.ok(!/"(search|read|brain\.exported)"/.test(all), all)
      }
      assert.deepEqual([...new Set((await get(ana.key)).latest.map((l) => l.brain))], ['law'])
    })

    it('the title of a forgotten entry goes only to who curates the brain', async () => {
      const r = await w.call(eric.key, 'POST', '/v1/brains/law/entries', {
        type: 'learning',
        title: 'Better not said',
        content: 'What nobody should remember.',
      })
      const id = (r.body.receipt as { entryId: string }).entryId
      await w.db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [id])
      assert.ok(JSON.stringify((await get(eric.key)).latest).includes('Better not said'))
      assert.ok(!JSON.stringify((await get(ana.key)).latest).includes('Better not said'))
      await w.db.query('DELETE FROM events WHERE target_id = $1', [id])
    })

    it('names what each line opens, and only what its reader may open', async () => {
      await w.db.query('DELETE FROM events')
      const save = async (title: string) =>
        (
          (
            await w.call(eric.key, 'POST', '/v1/brains/law/entries', {
              type: 'learning',
              title,
              content: `${title}: what we saw.`,
            })
          ).body.receipt as { entryId: string }
        ).entryId
      const kept = await save('Kept in the journal')
      const gone = await save('Forgotten since')
      await w.db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [gone])
      const session = String(
        (await w.db.one('SELECT session_id FROM entries WHERE id = $1', [kept]))?.session_id,
      )
      await w.db.query('DELETE FROM events')
      const change = async (at: string, label: string, pages: string[], actor = eric.id) => {
        await w.db.query(
          "INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages) VALUES ($1, $2, $3, $4, 'direct', $5, $6)",
          [`wlg_${at}`, ids.law, at, actor, label, pages],
        )
        await event('law', actor, at, 'wiki.changed', { label })
      }
      await event('law', eric.id, '2026-10-29T09:10:00Z', 'entry.saved', { label: 'Kept', target: kept })
      await event('law', ana.id, '2026-10-29T09:11:00Z', 'entry.saved', { label: 'Gone', target: gone })
      await event('law', eric.id, '2026-10-29T09:12:00Z', 'session.closed', { label: 'S', target: session })
      // The page has moved since: it opens where it is now. A retired one opens nothing.
      await change('2026-10-29T09:13:00Z', 'Direct edit: jobs/work', ['jobs/work'])
      await change('2026-10-29T09:14:00Z', 'Direct retire: code/gone', ['code/gone'], ana.id)
      const opens = async (key: string) => (await get(key)).latest.map((l) => l.to)
      assert.deepEqual(await opens(eric.key), [
        null,
        { kind: 'page', id: 'work' },
        { kind: 'session', id: session },
        { kind: 'entry', id: gone },
        { kind: 'entry', id: kept },
      ])
      assert.deepEqual((await opens(ana.key))[3], null, 'a forgotten entry opens only for a curator')
      // Everything it offers opens with the same key.
      const paths = {
        entry: '/v1/entries/',
        session: '/v1/sessions/',
        page: '/v1/brains/law/pages/',
        proposal: '/v1/proposals/',
      }
      for (const key of [eric.key, ana.key])
        for (const to of await opens(key))
          if (to) assert.equal((await w.call(key, 'GET', paths[to.kind] + to.id)).status, 200, to.kind)
      await w.db.query('DELETE FROM events')
    })

    it('at most five, and a run is counted up to its limit', async () => {
      for (let i = 0; i < 6; i++)
        await event('crm', i % 2 ? eric.id : null, `2026-10-29T09:4${i}:00Z`, 'session.closed', {
          label: `S${i}`,
        })
      await w.db.query(
        `INSERT INTO events (brain_id, at, kind, account_id, label)
           SELECT $1, '2026-10-29T09:50:00Z'::timestamptz + i * interval '1 second', 'entry.saved', $2, 'E' || i
             FROM generate_series(1, $3::int) i`,
        [ids.law, eric.id, LATEST_RUN + 5],
      )
      const { latest } = await get(eric.key)
      assert.equal(latest.length, 5)
      assert.deepEqual([latest[0]?.label, latest[0]?.times], [`E${LATEST_RUN + 5}`, LATEST_RUN])
    })
  })

  it('two brains with the same addresses keep their own titles and links', async () => {
    const dee = await w.person('Dee')
    for (const slug of ['one', 'two']) {
      assert.equal((await w.call(dee.key, 'POST', '/v1/brains', { slug })).status, 201)
      const id = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
           SELECT $2 || '-' || a, $1, a, 'topic', a || ' of ' || $2, 'current', now(), now()
             FROM unnest('{plans,people,money}'::text[]) a`,
        [id, slug],
      )
      await w.db.query(
        `INSERT INTO page_addresses (brain_id, address, page_id, created_at)
           SELECT brain_id, address, id, now() FROM pages WHERE brain_id = $1`,
        [id],
      )
    }
    // In the first, plans leads to people, by its address and by its page; in the second, money does.
    await w.db.query(
      `INSERT INTO page_links (brain_id, from_page, to_page, to_address, kind)
         SELECT p.brain_id, p.id, x.page, x.address, x.kind
           FROM (VALUES ('one-plans', 'one-people', NULL, 'related'), ('one-plans', NULL, 'people', 'mentions'),
                        ('two-money', NULL, 'people', 'mentions')) AS x(id, page, address, kind)
                JOIN pages p ON p.id = x.id`,
    )
    // Asked for together, as they are drawn in one go.
    const h = await get(dee.key)
    const seen = (slug: string) => {
      const { areas, between } = of(h, slug)
      return {
        areas: areas.map((a) => [a.area, a.title, a.count]),
        between: between.map((l) => [areas[l.a]?.area, areas[l.b]?.area, l.links]),
      }
    }
    assert.deepEqual(seen('one'), {
      areas: ['money', 'people', 'plans'].map((a) => [a, `${a} of one`, 1]),
      between: [['people', 'plans', 2]],
    })
    assert.deepEqual(seen('two'), {
      areas: ['money', 'people', 'plans'].map((a) => [a, `${a} of two`, 1]),
      between: [['money', 'people', 1]],
    })
  })

  it(`draws at most the ${HOME_AREAS} largest areas and says how many are left`, async () => {
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
         SELECT 'm' || i || '-' || j, $1, 'area-' || lpad(i::text, 2, '0') || '/' || j, 'topic', 'x', 'current', now(), now()
           FROM generate_series(1, $2::int) i, generate_series(1, CASE WHEN i <= 2 THEN 1 ELSE 2 END) j`,
      [ids.crm, HOME_AREAS + 2],
    )
    // Written past the log: what is kept of the portrait stands for some minutes.
    w.advance(6 * 60_000)
    const b = of(await get(eric.key), 'crm')
    assert.equal(b.areas.length, HOME_AREAS)
    assert.equal(b.areas[0]?.area, 'area-03')
    assert.deepEqual(b.areasLeft, { areas: 2, pages: 2 })
  })
})
