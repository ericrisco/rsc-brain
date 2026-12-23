// A purge of a proposal takes away what it and its undos said, and not one row of anybody else (constitution P5: what
// goes, goes because somebody asked for it). Everything here is as alike as it can be: two proposals on two pages with
// the same revision numbers, at the same moment, by the same accounts, undone by the same key; and another brain with
// the same again. Every row of the database is read before and after.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { importTree } from '../../src/ops/import/import.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Of = { proposal: string; change: string; undo: string }

describe('a purge of a proposal leaves everybody else as they were', { skip: skipPg }, () => {
  let w: World
  let web: string
  let factory: { id: string; key: string }
  let hermes: { id: string; key: string }
  let iris: { id: string; key: string }
  const made: Record<string, { one: Of; two: Of; later: string; page: string }> = {}

  const good = <T extends { status: number; text: string }>(r: T): T => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r
  }
  const idOf = async (sql: string, ...p: unknown[]) => String((await w.db.one(sql, p))?.id)

  const fill = async (slug: string) => {
    good(await w.callWeb(web, 'POST', '/v1/brains', { slug, purpose: 'Alike.' }))
    for (const a of [factory, hermes, iris]) await w.member(slug, a.id, 'contributor')
    for (const a of [hermes, iris]) {
      const key = await idOf('SELECT id FROM credentials WHERE account_id = $1', a.id)
      good(await w.callWeb(web, 'PUT', `/v1/brains/${slug}/wiki/writers/${key}`))
    }
    for (const address of ['one', 'two'])
      good(
        await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, {
          op: 'create',
          address,
          type: 'topic',
          title: 'Page',
          summary: 'S.',
          body: 'As it was.',
        }),
      )
    const propose = async (address: string, baseRevision: number, title: string) => {
      const r = good(
        await w.call(factory.key, 'POST', `/v1/brains/${slug}/proposals`, {
          title,
          ops: [
            { op: 'edit', address, baseRevision, body: `${title}, rewritten.`, reason: 'From the docs.' },
          ],
        }),
      )
      return { proposal: (r.body.proposal as { id: string }).id, change: String(r.body.undo) }
    }
    const undone = async (p: { proposal: string; change: string }, comment: string): Promise<Of> => {
      good(await w.call(hermes.key, 'POST', `/v1/wiki/changes/${p.change}/undo`, { comment }))
      // The undo is a change of its own: the one that left the page at the revision it made.
      const undo = await idOf(
        `SELECT y.change_id AS id FROM wiki_change_parts x JOIN wiki_change_parts y
             ON y.page_id = x.page_id AND y.revision_after = x.undo_revision WHERE x.change_id = $1`,
        p.change,
      )
      return { ...p, undo }
    }
    const keep = async (id: string, reason: string) => {
      const { fingerprint } = good(await w.call(iris.key, 'GET', `/v1/wiki/changes/${id}`)).body
      good(await w.call(iris.key, 'POST', `/v1/wiki/changes/${id}/keep`, { fingerprint, reason }))
    }
    const [a, b] = [await propose('one', 1, 'About it'), await propose('two', 1, 'About it too')]
    const [one, two] = [await undone(a, 'Not this one.'), await undone(b, 'Nor this one.')]
    await keep(one.undo, 'As it was before.')
    await keep(two.undo, 'The page is as the docs say.')
    // Somebody wrote the first page again, and an agent kept that too: the page says why.
    const later = (await propose('one', 3, 'Written again')).change
    await keep(later, 'What came later is right.')
    made[slug] = {
      one,
      two,
      later,
      page: await idOf(
        "SELECT p.id FROM pages p JOIN brains x ON x.id = p.brain_id WHERE x.slug = $1 AND p.address = 'one'",
        slug,
      ),
    }
  }

  before(async () => {
    w = await world()
    web = await w.web((await w.person('Cora', { isAdmin: true })).id)
    factory = await w.service('Factory')
    hermes = await w.service('Hermes')
    iris = await w.service('Iris')
    await fill('here')
    await fill('there')
  })
  after(async () => w?.close())

  // Every row of every table with a primary key, by table and key; not what the server notes on its own.
  const everything = async () => {
    const keys = await w.db.query<{ t: string; cols: string[] }>(
      `SELECT c.relname::text AS t, array_agg(a.attname::text ORDER BY a.attnum) AS cols
         FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
        WHERE i.indisprimary AND c.relnamespace = 'public'::regnamespace GROUP BY c.relname`,
    )
    const out = new Map<string, Json>()
    for (const { t, cols } of keys) {
      if (['audit', 'credentials', 'schema_migrations'].includes(t)) continue
      for (const { r } of await w.db.query<{ r: Json }>(`SELECT to_jsonb(x) - 'seq' AS r FROM ${t} x`))
        out.set(`${t} ${cols.map((c) => r[c]).join(' ')}`, r)
    }
    return out
  }

  // Which rows are not as they were.
  const moved = (was: Map<string, Json>, is: Map<string, Json>) =>
    [...new Set([...was.keys(), ...is.keys()])]
      .filter((k) => JSON.stringify(was.get(k)) !== JSON.stringify(is.get(k)))
      .sort()

  it('in a copy of a brain, imported beside it: the notes there name the changes of the first, which stay', async () => {
    const zip = await download(w, { session: web }, '/v1/brains/here/export?format=faithful')
    good(await w.callWeb(web, 'POST', '/v1/brains', { slug: 'copy', purpose: 'Of here.' }))
    await importTree(
      { db: w.db, clock: w.clock, who: await principalOfSession(w, web) },
      'copy',
      treeFromZip(zip.bytes),
      { from: 'here.zip' },
    )
    const copy = await idOf("SELECT id FROM brains WHERE slug = 'copy'")
    const its = await w.db.query("SELECT id FROM proposals WHERE brain_id = $1 AND title = 'About it'", [
      copy,
    ])
    assert.equal(its.length, 1)
    const was = await everything()
    good(await w.callWeb(web, 'POST', `/v1/proposals/${its[0]?.id}/purge`, { reason: 'Personal data.' }))
    const rows = moved(was, await everything())
    const own = new Set(
      (
        await w.db.query(
          `SELECT id FROM pages WHERE brain_id = $1 UNION ALL SELECT id FROM entries WHERE brain_id = $1
           UNION ALL SELECT id FROM proposals WHERE brain_id = $1 UNION ALL SELECT id FROM wiki_log WHERE brain_id = $1
           UNION ALL SELECT $1`,
          [copy],
        )
      ).map((r) => String(r.id)),
    )
    assert.ok(
      rows.some((k) => k.startsWith('entries ')),
      'its correction goes',
    )
    assert.deepEqual(
      rows.filter((k) => !own.has(k.split(' ')[1] as string)),
      [],
    )
  })

  it('no row of the other proposal, of what was written later, nor of the other brain changes', async () => {
    const { one, two, page } = made.here as (typeof made)[string]
    // Lines of the activity of before v0.10 did not say which proposal they were of: they are told by brain, account,
    // moment and words. One is of the first undo; each of the others differs from it in one thing.
    const line = async (over: { [k: string]: string }) => {
      const of: { [k: string]: string } = { target_id: 'NULL', ...over }
      const cols = ['brain_id', 'at', 'kind', 'account_id', 'label', 'target_id']
      return idOf(
        `INSERT INTO events (${cols.join(', ')})
         SELECT ${cols.map((c) => of[c] ?? c).join(', ')} FROM events e
          WHERE e.account_id = '${hermes.id}' AND e.target_id = $1 AND e.kind = 'wiki.changed' RETURNING id`,
        one.proposal,
      )
    }
    const its = [
      await line({}),
      // Less than a minute away, in the minute before and in the one after.
      await line({ at: "date_trunc('minute', at) - interval '1 millisecond'" }),
      await line({ at: "date_trunc('minute', at) + interval '1 minute'" }),
    ]
    // A correction of the other undo that also names the first change is not of the first alone: it stays.
    await w.db.query(
      `UPDATE entry_revisions SET refs = refs || $1::text WHERE entry_id = (SELECT correction_id FROM wiki_changes WHERE id = $2)`,
      [one.change, two.change],
    )
    const others = [
      await line({ brain_id: "(SELECT id FROM brains WHERE slug = 'there')" }),
      await line({ at: "at - interval '2 minutes'" }),
      await line({ at: "at + interval '2 minutes'" }),
      await line({ kind: "'read'" }),
      await line({ account_id: `'${iris.id}'` }),
      await line({ label: "label || ' too'" }),
      await line({ target_id: `'${two.proposal}'` }),
    ]
    const was = await everything()
    for (const id of [...its, ...others]) assert.ok(was.has(`events ${id}`))
    assert.equal(was.get(`pages ${page}`)?.agent_reviewed_reason, 'What came later is right.')
    // They are as alike as they say.
    const parts = [one, two].flatMap((p) =>
      [p.change, p.undo].map(
        (id) => [...was].find(([k, r]) => /^wiki_change_parts/.test(k) && r.change_id === id)?.[1],
      ),
    )
    assert.deepEqual(
      parts.map((p) => [p?.revision_before, p?.revision_after]),
      [
        [1, 2],
        [2, 3],
        [1, 2],
        [2, 3],
      ],
    )

    good(await w.callWeb(web, 'POST', `/v1/proposals/${one.proposal}/purge`, { reason: 'Personal data.' }))

    const is = await everything()
    const taught = String(was.get(`wiki_changes ${one.change}`)?.correction_id)
    const log = [one.change, one.undo].map((id) => was.get(`wiki_changes ${id}`)?.log_id)
    const activity = [...was].filter(([k, r]) => k.startsWith('events ') && r.target_id === one.proposal)
    const ofEntry = [...was].filter(([k, r]) => k.startsWith('events ') && r.target_id === taught)
    const written = [...was.keys()].filter((k) => k.startsWith('session_writes ') && k.endsWith(` ${taught}`))
    assert.ok(activity.length >= 2)
    assert.equal(written.length, 1)
    assert.deepEqual(
      moved(was, is),
      [
        `brains ${(was.get(`pages ${page}`) as Json).brain_id}`,
        `entries ${taught}`,
        `entry_revisions ${taught} 1`,
        ...its.map((id) => `events ${id}`),
        ...activity.map(([k]) => k),
        ...ofEntry.map(([k]) => k),
        `page_revisions ${page} 3`,
        `proposal_ops ${one.proposal} 0`,
        `proposals ${one.proposal}`,
        // What the session of the key wrote: its correction is gone (spec learning-memory C2).
        ...written,
        `wiki_changes ${one.change}`,
        `wiki_changes ${one.undo}`,
        ...log.map((id) => `wiki_log ${id}`),
      ].sort(),
    )
    // And of the brain, only the count of purges.
    const brain = `brains ${(was.get(`pages ${page}`) as Json).brain_id}`
    const { wiki_purges: n, ...rest } = was.get(brain) as Json
    assert.deepEqual(is.get(brain), { ...rest, wiki_purges: Number(n) + 1 })
  })
})
