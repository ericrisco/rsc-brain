// Spec rsc-brain-health-for-agents: what is marked as fine travels in a copy of the installation, in the faithful export
// and its import (also under new ids), and passes with its page through a purge.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { backup } from '../../src/ops/backup/backup.ts'
import { restore } from '../../src/ops/backup/restore.ts'
import { importTree } from '../../src/ops/import/import.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { filesOf } from '../helpers/unzip.ts'
import { TEST_SECRET, type World, world } from '../helpers/world.ts'

type Mark = { kind: string; address: string; other: string | null; by: string; reason: string; at: string }
type Health = { counts: Record<string, number>; marked: { count: number; items: Mark[] } }

describe('the marks of the health in copies, exports and purges', { skip: skipPg }, () => {
  let w: World
  let web: string
  let key: string
  const health = async (slug: string) =>
    (await w.call(key, 'GET', `/v1/brains/${slug}/wiki/health`)).body as unknown as Health
  const said = (h: Health) =>
    h.marked.items.map((m) => [m.kind, m.address, m.other, m.reason, m.at]).sort() as unknown[][]
  const make = async (address: string, title: string, extra: object = {}) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/out/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title,
      summary: '',
      body: 'x',
      ...extra,
    })
    assert.equal(r.status, 201, r.text)
  }

  before(async () => {
    w = await world()
    const eric = await w.person('Eric')
    key = eric.key
    await w.call(key, 'POST', '/v1/brains', { slug: 'out', purpose: 'Leaves.' })
    await w.call(key, 'POST', '/v1/brains', { slug: 'in', purpose: 'Arrives.' })
    web = await w.web(eric.id)
    await make('law/z', 'Law 8 of 2013 about the banks', { body: 'See [[law/planned]].' })
    // Enough pairs for new ids to come in another order.
    for (const i of ['a', 'b', 'c']) await make(`law/${i}`, 'Law 9 of 2013 about the banks')
    await make('law/long', 'Code', {
      body: 'x'.repeat(20_500),
      links: [{ kind: 'contradicts', to: 'law/z' }],
    })
    await make('alone', 'Parking')
    const h = (await w.call(key, 'GET', '/v1/brains/out/wiki/health')).body.counts as Record<string, number>
    assert.deepEqual([h.similarTitles, h.long, h.conflicts, h.broken], [6, 1, 1, 1])
    for (const [kind, count] of Object.entries(h)) {
      if (!count) continue
      const r = await w.callWeb(web, 'POST', '/v1/brains/out/wiki/health/ok', {
        kind,
        ok: true,
        all: true,
        count,
        reason: `Fine, says Quimeta (${kind}).`,
      })
      assert.equal(r.body.changed, count, r.text)
    }
    // One taken off, which leaves its trace, and what an agent left for a person.
    const items = [{ address: 'alone' }]
    const path = '/v1/brains/out/wiki/health'
    for (const body of [
      { kind: 'orphans', ok: false, items },
      { kind: 'orphans', ok: true, items, reason: 'Fine, says Quimeta (orphans).' },
    ])
      assert.equal((await w.callWeb(web, 'POST', `${path}/ok`, body)).body.changed, 1)
    assert.equal(
      (
        await w.call(key, 'POST', `${path}/done`, {
          note: 'Ask Quimeta.',
          checkedAt: (await w.call(key, 'GET', path)).body.checkedAt,
        })
      ).status,
      200,
    )
    await w.db.query(
      `INSERT INTO wiki_health_undone (brain_id, kind, page_id, other_page, comment, undone_by, undone_at)
       SELECT brain_id, kind, page_id, other_page, 'Not so, says Quimeta.', marked_by, marked_at FROM wiki_health_ok
        WHERE kind IN ('long', 'similarTitles')`,
    )
  })
  // What a person undid, on a page alone and on a pair.
  const undone = async (slug: string) =>
    (
      await w.db.query(
        `SELECT t.kind, least(p.address, q.address) AS a, greatest(p.address, q.address) AS b, t.comment, t.undone_at, a.name AS by
           FROM wiki_health_undone t JOIN pages p ON p.id = t.page_id LEFT JOIN pages q ON q.id = t.other_page
           JOIN brains x ON x.id = t.brain_id JOIN accounts a ON a.id = t.undone_by WHERE x.slug = $1 ORDER BY 1, 2, 3`,
        [slug],
      )
    ).map((r) => ({ ...r }))
  const ended = async (slug: string) =>
    (
      await w.db.query(
        `SELECT t.kind, p.address, t.reason, t.why, t.marked_at, t.ended_at, a.name AS by, b.name AS ended_by
           FROM wiki_health_ended t JOIN pages p ON p.id = t.page_id JOIN brains x ON x.id = t.brain_id
           JOIN accounts a ON a.id = t.marked_by LEFT JOIN accounts b ON b.id = t.ended_by WHERE x.slug = $1`,
        [slug],
      )
    ).map((r) => ({ ...r }))
  after(async () => w.close())

  it('the faithful export takes them, and an import under new ids has them all, with their dates', async () => {
    const was = await health('out')
    assert.ok(was.marked.count >= 9)
    const d = await download(w, { session: web }, '/v1/brains/out/export?format=faithful')
    const files = filesOf(d.bytes)
    assert.match(String(files.get('wiki_health_ok.ndjson')), /Quimeta/)
    // The same installation already has these ids: every one is made anew.
    await importTree(
      { db: w.db, clock: w.clock, who: await principalOfSession(w, web) },
      'in',
      treeFromZip(d.bytes),
      {
        from: 'out.zip',
      },
    )
    const now = await health('in')
    assert.deepEqual(said(now), said(was))
    assert.deepEqual(now.counts, was.counts)
    assert.equal((await ended('out')).length, 1)
    assert.deepEqual(await ended('in'), await ended('out'))
    assert.equal((await undone('out')).length, 7)
    assert.deepEqual(await undone('in'), await undone('out'))
    // A pair is kept as this database orders its new ids: the health looks for it that way.
    const turned = await w.db.query(
      'SELECT 1 FROM wiki_health_undone WHERE other_page IS NOT NULL AND page_id > other_page',
    )
    assert.deepEqual(turned, [])
    assert.equal(
      Object.values(now.counts).reduce((x, y) => x + y, 0),
      0,
    )
  })

  it('a copy of the installation restores them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brain-health-ok-'))
    try {
      const made = await backup.create(w.db, { dir, secret: TEST_SECRET, reason: 'manual', clock: w.clock })
      const t = await freshDatabase()
      try {
        await restore(t.db, {
          file: join(dir, made.file),
          key: TEST_SECRET,
          targetSecret: TEST_SECRET,
          keepKeys: false,
          clock: w.clock,
        })
        for (const table of [
          'wiki_health_ok',
          'wiki_debates',
          'wiki_health_ended',
          'wiki_health_undone',
          'wiki_cleanup',
        ]) {
          const rows = (db: typeof w.db) =>
            db.query(`SELECT to_jsonb(x) AS r FROM ${table} x ORDER BY to_jsonb(x)::text`)
          assert.ok((await rows(w.db)).length)
          assert.deepEqual(await rows(t.db), await rows(w.db))
        }
      } finally {
        await t.drop()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a purge takes the words out of why it was fine', async () => {
    const ada = await w.web((await w.person('Ada', { isAdmin: true })).id)
    await make('about', 'About', { body: 'Quimeta wrote it.' })
    const r = await w.callWeb(ada, 'POST', '/v1/brains/out/wiki/purge', {
      address: 'about',
      revision: 1,
      text: ['Quimeta'],
      reason: 'A private name.',
    })
    assert.equal(r.status, 200, r.text)
    const items = (await health('out')).marked.items
    assert.ok(items.length >= 9)
    for (const m of items) assert.match(m.reason, /^Fine, says \[purged\] \(/)
    assert.match(String((await ended('out'))[0]?.reason), /^Fine, says \[purged\] \(/)
    for (const u of await undone('out')) assert.equal(u.comment, 'Not so, says [purged].')
    const left = await w.db.one('SELECT note FROM wiki_cleanup WHERE looked_at IS NOT NULL')
    assert.equal(left?.note, 'Ask [purged].')
  })

  it('titles that were purged leave nothing of themselves in the mark of their pair; one that is still kept does', async () => {
    const ada = await w.web((await w.person('Bea', { isAdmin: true })).id)
    const path = '/v1/brains/out/wiki'
    const edit = async (address: string, title: string, baseRevision: number) => {
      const r = await w.callWeb(web, 'POST', `${path}/changes`, { op: 'edit', address, title, baseRevision })
      assert.equal(r.status, 201, r.text)
    }
    const digest = async (address: string) =>
      (
        await w.db.query(
          `SELECT m.titles FROM wiki_health_ok m JOIN pages p ON p.id IN (m.page_id, m.other_page)
            WHERE p.address = $1 AND m.kind = 'similarTitles'`,
          [address],
        )
      ).map((r) => String(r.titles))
    for (const [a, b, title] of [
      ['rent/a', 'rent/b', 'Rent of Ferran Mascarell for the year'],
      ['tax/a', 'tax/b', 'Tax of the country for the year'],
    ] as const) {
      for (const x of [a, b]) await make(x, title)
      const r = await w.callWeb(web, 'POST', `${path}/health/ok`, {
        kind: 'similarTitles',
        ok: true,
        items: [{ address: a, other: b }],
        reason: 'Two of them.',
      })
      assert.equal(r.body.changed, 1, r.text)
      // The titles moved on: what the mark judged is in the history only.
      await edit(a, `Another thing, ${a.slice(0, 3)}`, 1)
    }
    assert.match(String(await digest('rent/a')), /^[0-9a-f]{32}$/)
    const r = await w.callWeb(ada, 'POST', `${path}/purge`, {
      address: 'rent/a',
      revision: 1,
      text: ['Ferran Mascarell'],
      reason: 'A private name.',
    })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(await digest('rent/a'), [''])
    assert.match(String(await digest('tax/a')), /^[0-9a-f]{32}$/)
  })

  it('what a person undid goes on waiting in the copy, though the import signs every revision as its own; what one wrote in since, not', async () => {
    for (const slug of ['from', 'to']) await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'A copy.' })
    const settings = await w.callWeb(web, 'PUT', '/v1/brains/from/wiki/settings', { staleDays: 10 })
    assert.equal(settings.status, 200, settings.text)
    const change = async (op: object) => {
      const r = await w.callWeb(web, 'POST', '/v1/brains/from/wiki/changes', op)
      assert.equal(r.status, 201, r.text)
    }
    const part = [{ kind: 'part-of', to: 'hub' }]
    const about = (address: string, body: string, links = part) =>
      change({ op: 'create', address, type: 'topic', title: `On ${address}`, summary: '', body, links })
    await about('hub', 'x', [])
    for (const x of ['kept', 'written']) await about(x, 'See [[nowhere]].')
    await about('old', 'As it was.')
    w.advance(86_400_000)
    const news = { type: 'fact', title: 'News', content: 'More of [[old]].' }
    assert.equal((await w.call(key, 'POST', '/v1/brains/from/entries', news)).status, 201)
    w.advance(10 * 86_400_000)
    const propose = async (address: string, baseRevision: number, more: object) => {
      const ops = [{ op: 'edit', address, baseRevision, reason: 'x', ...more }]
      const r = await w.call(key, 'POST', '/v1/brains/from/proposals', { title: 'Tidy', ops })
      assert.equal(r.body.status, 'applied', r.text)
      return String(r.body.undo)
    }
    for (const address of ['kept', 'written', 'old']) {
      const id = await propose(address, 1, { body: 'See nothing.' })
      w.advance(1000)
      const u = await w.callWeb(web, 'POST', `/v1/wiki/changes/${id}/undo`, { comment: 'No.' })
      assert.equal(u.status, 200, u.text)
    }
    w.advance(1000)
    // An agent writes something else there: that is not a person who changed it.
    await propose('kept', 3, { summary: 'Of nothing.' })
    await change({ op: 'edit', address: 'written', baseRevision: 3, summary: 'Mine.' })
    const d = await download(w, { session: web }, '/v1/brains/from/export?format=faithful')
    w.advance(1000)
    const who = await principalOfSession(w, web)
    await importTree({ db: w.db, clock: w.clock, who }, 'to', treeFromZip(d.bytes), { from: 'x.zip' })
    type Item = { from?: string; address?: string; updatedAt?: string; waits?: true; undone?: { by: string } }
    for (const slug of ['from', 'to']) {
      const h = (await w.call(key, 'GET', `/v1/brains/${slug}/wiki/health`)).body as {
        broken: Item[]
        stale: Item[]
      }
      assert.deepEqual(
        h.broken.map((x) => [x.from, x.undone?.by]).sort(),
        [
          ['kept', 'Eric'],
          ['written', undefined],
        ],
        slug,
      )
      assert.deepEqual(
        h.stale.map((x) => [x.address, x.undone?.by]),
        [['old', 'Eric']],
        slug,
      )
    }
    // Written by a person in the copy, it is an agent's again.
    w.advance(1000)
    const mine = { op: 'edit', address: 'kept', baseRevision: 4, summary: 'So.' }
    assert.equal((await w.callWeb(web, 'POST', '/v1/brains/to/wiki/changes', mine)).status, 201)
    const h = (await w.call(key, 'GET', '/v1/brains/to/wiki/health')).body as { broken: Item[] }
    assert.equal(h.broken.find((x) => x.from === 'kept')?.waits, undefined)
  })

  it('a copy that says something was marked, or read, in the future is taken as of the moment it is imported', async () => {
    await w.call(key, 'POST', '/v1/brains', { slug: 'ahead', purpose: 'From tomorrow.' })
    const far = new Date(w.clock().getTime() + 400 * 86_400_000)
    await w.db.query('UPDATE wiki_health_ok SET covers = $1, marked_at = $1', [far])
    await w.db.query('UPDATE wiki_debates SET acknowledged_at = $1', [far])
    await w.db.query(
      "UPDATE wiki_health_undone SET undone_at = $1, since = CASE WHEN kind = 'stale' THEN $1::timestamptz END",
      [far],
    )
    await w.db.query('UPDATE wiki_health_ended SET ended_at = $1, marked_at = $1', [far])
    const d = await download(w, { session: web }, '/v1/brains/out/export?format=faithful')
    const who = await principalOfSession(w, web)
    await importTree({ db: w.db, clock: w.clock, who }, 'ahead', treeFromZip(d.bytes), { from: 'out.zip' })
    const rows = await w.db.query(
      `SELECT max(x.at) AS last, count(*)::int AS n FROM brains b CROSS JOIN LATERAL (
         SELECT covers AS at FROM wiki_health_ok WHERE brain_id = b.id
         UNION ALL SELECT marked_at FROM wiki_health_ok WHERE brain_id = b.id
         UNION ALL SELECT acknowledged_at FROM wiki_debates WHERE brain_id = b.id
         UNION ALL SELECT greatest(undone_at, since) FROM wiki_health_undone WHERE brain_id = b.id
         UNION ALL SELECT greatest(marked_at, ended_at) FROM wiki_health_ended WHERE brain_id = b.id) x
        WHERE b.slug = 'ahead'`,
    )
    assert.ok(Number(rows[0]?.n) > 10)
    assert.ok((rows[0]?.last as Date) <= w.clock(), String(rows[0]?.last))
  })
})
