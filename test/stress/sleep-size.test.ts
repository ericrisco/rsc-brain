// Spec rsc-brain-sleep, S16: with 80,000 entries and 80,000 pages, what to go through in a Sleep comes in under 2 seconds, and
// so does whether one is due. And undoing the largest Sleep there may be asks the database no more questions than what it did
// calls for, however large the brain. How long they take is said, not asserted: it is the machine's.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db, Params, Pool, Row } from '../../src/db/db.ts'
import { CLEANUP, SLEEP } from '../../src/domain/sleep.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, type Sleep, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, entry, ok, cole, cora } = kit
const MANY = 80_000
const LIMIT_MS = 2000

// What the server asks its database, counted.
let asked = 0
function counting<D extends Pool>(db: D): D {
  const over = <X extends Db>(d: X): X =>
    ({
      ...d,
      query: <T extends Row>(text: string, params: Params = []) => {
        asked++
        return d.query<T>(text, params)
      },
      tx: (fn: (x: Db) => Promise<unknown>) => d.tx((x) => fn(over(x))),
    }) as X
  return Object.assign(db, over({ ...db }))
}

describe('a Sleep in a very large brain (S16)', { skip: skipPg }, () => {
  let w: World
  let b: B
  before(async () => {
    w = await kit.start({ serve: counting })
    b = await brain()
    const first = await entry(b, cole.key, 'First')
    // The words a search looks in are worked out as each is written, which takes minutes here and has nothing to do with this.
    for (const r of await w.db.query(
      "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_name IN ('pages', 'entries') AND is_generated = 'ALWAYS'",
    ))
      await w.db.query(`ALTER TABLE ${r.t} ALTER COLUMN ${r.c} DROP EXPRESSION`)
    const old = new Date(w.clock().getTime() - 200 * 86_400_000)
    // An area every 40 pages; one in 40 hangs from nothing, some lead nowhere, some contradict the next, and some are long.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'l' || i, $1, CASE WHEN i % 40 = 0 THEN 'l' || i ELSE 'l' || (i / 40 * 40) || '/art-' || (i % 40) END, 'topic',
              'Article ' || (i % 40) || ' of the regulation ' || (i / 40) || ' of the harbour and its boats', 'What it says.',
              CASE WHEN i % 350 = 0 THEN repeat('The text of it. ', 1400) ELSE 'The text of it.' END, $2, $2
         FROM generate_series(40, $3::int + 39) i`,
      [b.id, old, MANY],
    )
    await w.db.query(
      'INSERT INTO page_addresses (brain_id, address, page_id, created_at) SELECT brain_id, address, id, created_at FROM pages',
    )
    await w.db.query(
      `INSERT INTO page_links (brain_id, from_page, kind, to_page)
       SELECT brain_id, id, 'part-of', 'l' || (substr(id, 2)::int / 40 * 40) FROM pages WHERE substr(id, 2)::int % 40 NOT IN (0, 7)
       UNION ALL SELECT brain_id, id, 'contradicts', 'l' || (substr(id, 2)::int + 1) FROM pages WHERE substr(id, 2)::int % 1000 = 5`,
    )
    await w.db.query(
      `INSERT INTO page_links (brain_id, from_page, kind, to_address)
       SELECT brain_id, id, 'mentions', 'nowhere/' || id FROM pages WHERE substr(id, 2)::int % 100 = 0`,
    )
    await w.db.query(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id, credential_id, created_at)
       SELECT p.id, 1, p.address, p.type, p.title, p.summary, p.body, '{}', p.status, 'direct', e.author_id, e.credential_id, p.created_at
         FROM pages p JOIN entries e ON e.id = $1`,
      [first],
    )
    // Three in four wait; one in 160 has earned a page, one in 250 misled somebody, one in 40 names an old page.
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, compiled, author_id, credential_id, norm_hash, created_at, updated_at, ev_for)
       SELECT 'ent_' || lpad(i::text, 12, '0'), brain_id, session_id, type, 'Note ' || i || ' of the boats',
              repeat('What we know of the boat ' || i || ' and its crew. ', 12) || CASE WHEN i % 40 = 0 THEN 'See [[l' || (i % 2000) * 40 + 40 || '/art-3]].' ELSE '' END,
              i % 4 = 1, author_id, credential_id, 'n' || i, created_at, updated_at, CASE WHEN i % 160 = 2 THEN 9 ELSE 1 END
         FROM entries CROSS JOIN generate_series(1, $2::int) i WHERE id = $1`,
      [first, MANY],
    )
    await w.db.query(
      `INSERT INTO entry_revisions (entry_id, revision, type, title, content, author_id, credential_id, created_at)
       SELECT id, 1, type, title, content, author_id, credential_id, created_at FROM entries WHERE id <> $1`,
      [first],
    )
    await w.db.query(
      `INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state, used_at)
       SELECT 'k' || j, id, 'use', brain_id, 'used', $1 FROM entries CROSS JOIN generate_series(1, 3) j WHERE ev_for = 9`,
      [w.clock()],
    )
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
       SELECT brain_id, 'entry', id, CASE WHEN right(id, 3) IN ('011', '211', '411', '611') THEN 'misleading' ELSE 'used' END, 'for', 1, 'k', $1,
              $2::timestamptz::date, 'It is not so.', 'c', $2::timestamptz FROM entries`,
      [cole.id, w.clock()],
    )
    // Pairs that were found already, and nothing that waits to be compared.
    await w.db.query('UPDATE entry_sketches SET compared_at = $1', [w.clock()])
    await w.db.query(
      `INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why)
       SELECT $1, 'ent_' || lpad(i::text, 12, '0'), 'ent_' || lpad((i + 1)::text, 12, '0'), 1, 1, 0.8, 'words' FROM generate_series(2, 16000, 8) i`,
      [b.id],
    )
    await w.db.query('VACUUM ANALYZE')
    w.advance(25 * 3_600_000)
  })
  after(async () => w?.close())

  // The best of a few: the machine of the tests runs other things too.
  const best = async (
    times: number,
    f: () => Promise<unknown>,
    first: () => Promise<unknown> = async () => {},
  ) => {
    let ms = Number.POSITIVE_INFINITY
    for (let i = 0; i < times; i++) {
      await first()
      const from = performance.now()
      await f()
      ms = Math.min(ms, performance.now() - from)
    }
    return Math.round(ms)
  }

  it('says whether one is due, and gives what to go through, in under 2 seconds', async (t) => {
    const due = async () => ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/sleep`))
    const why = (await due()).why
    assert.deepEqual(why, ['candidates', 'entries', 'misleading', 'health'])
    const status = await best(4, due, () =>
      w.db.query('UPDATE sleep_state SET health_at = NULL, health_new = NULL'),
    )
    let pack: Json = {}
    const given = await best(
      4,
      async () => {
        pack = await kit.open(b, cole.key)
      },
      () => w.db.query("UPDATE sleeps SET shown = '{}'"),
    )
    t.diagnostic(
      `whether it is due: ${status} ms; the package: ${given} ms, ${JSON.stringify(pack).length} characters`,
    )
    for (const k of ['candidates', 'misleading', 'suspects', 'wiki', 'entries'])
      assert.ok(
        (pack[k] as Json[]).length > 0 && ((pack.remaining as Record<string, number>)[k] ?? 0) > 100,
        k,
      )
    assert.ok(status < LIMIT_MS, `whether it is due: ${status} ms`)
    assert.ok(given < LIMIT_MS, `the package: ${given} ms`)
  })

  it('and the largest there may be is undone with as many questions as what it did', async (t) => {
    const { sleep } = (await kit.open(b, cole.key)) as { sleep: Sleep }
    const addresses = Array.from({ length: SLEEP.pages }, (_, i) => `l40040/art-${i + 8}`)
    for (let n = 1; n <= SLEEP.changes; n++)
      ok(
        await kit.propose(
          b,
          cole.key,
          addresses.map((a, i) =>
            kit.edit(a, n, `Said ${n}. See [[${addresses[(i + 1) % addresses.length]}]].`),
          ),
        ),
      )
    const id = (i: number) => `ent_${String(40_000 + i).padStart(12, '0')}`
    for (let i = 0; i < SLEEP.joined; i++) ok(await kit.relate(b, cole.key, id(2 * i), id(2 * i + 1)))
    await kit.done(sleep.id, cole.key)
    asked = 0
    const from = performance.now()
    const out = ok(await kit.undoSleep(sleep.id)) as { undone: Json[]; separated: Json[]; notUndone: Json[] }
    const ms = Math.round(performance.now() - from)
    t.diagnostic(
      `undoing ${SLEEP.changes} changes of ${SLEEP.pages} pages and ${SLEEP.joined} joined entries: ${ms} ms, ${asked} queries`,
    )
    assert.deepEqual(
      [out.undone.length, out.separated.length, out.notUndone.length],
      [SLEEP.pages, SLEEP.joined, 0],
    )
    // Thirteen for each time a page changed, two for each entry, and a few hundred for all.
    assert.ok(asked < 16 * SLEEP.changes * SLEEP.pages + 3 * SLEEP.joined, `${asked} queries`)
  })

  // Spec rsc-brain-cleanup-with-permission: a cleanup changes 100 pages with 100 changes. What takes long is each page that
  // was written, so those are what has a limit too: 100 changes of 50 pages, which would be let through without it, took
  // three times as long as the most there may be, and others wait 15 seconds at most for the turn of the wiki.
  for (const [what, each] of [
    ['of a page each', 1],
    ['with as many pages written as there may be', CLEANUP.writes / CLEANUP.changes],
  ] as const)
    it(`and so is the largest cleanup, with a bound on its queries for each page written: ${what}`, async (t) => {
      const { sleep } = (await kit.open(b, cole.key)) as { sleep: Sleep }
      await w.db.query("UPDATE sleeps SET kind = 'cleanup' WHERE id = $1", [sleep.id])
      const at = (i: number) => `l${50_040 + Math.floor(i / 25) * 40}/art-${(i % 25) + 8}`
      const rows = await w.db.query<{ address: string; revision: number }>(
        'SELECT address, revision FROM pages WHERE brain_id = $1 AND address = ANY($2)',
        [b.id, Array.from({ length: CLEANUP.pages }, (_, i) => at(i))],
      )
      const revision = new Map(rows.map((r) => [r.address, Number(r.revision)]))
      let next = 0
      for (let n = 1; n <= CLEANUP.changes; n++)
        ok(
          await kit.propose(
            b,
            cole.key,
            Array.from({ length: each }, () => {
              const i = next++ % CLEANUP.pages
              const was = revision.get(at(i)) as number
              revision.set(at(i), was + 1)
              return kit.edit(at(i), was, `Said ${n}, ${what}. See [[${at((i + 1) % CLEANUP.pages)}]].`)
            }),
          ),
        )
      await kit.done(sleep.id, cole.key)
      asked = 0
      const from = performance.now()
      const out = ok(await kit.undoSleep(sleep.id)) as { undone: Json[]; notUndone: Json[] }
      const ms = Math.round(performance.now() - from)
      const writes = CLEANUP.changes * each
      t.diagnostic(
        `undoing ${CLEANUP.changes} changes of ${CLEANUP.pages} pages, ${writes} pages written: ${ms} ms, ${asked} queries`,
      )
      assert.deepEqual([out.undone.length, out.notUndone.length], [CLEANUP.pages, 0])
      // Thirteen for each page written, thirty for each change, and a few for all.
      assert.ok(asked < 16 * writes + 40 * CLEANUP.changes, `${asked} queries`)
    })

  // The same size, with the permission of a person: half of it approves proposals that waited, and half changes protected
  // pages, and takes off what a person said of them; and ten proposals are returned.
  it('and with covered pages changed, proposals approved and returned, and marks taken off, no more queries', async (t) => {
    const at = (i: number) => `l${60_040 + Math.floor(i / 25) * 40}/art-${(i % 25) + 8}`
    const all = Array.from({ length: CLEANUP.pages }, (_, i) => at(i))
    const mine = all.slice(0, 40)
    const each = CLEANUP.writes / CLEANUP.changes
    await w.db.query(
      'UPDATE pages SET protected = true, protected_by = $3, protected_at = $4 WHERE brain_id = $1 AND address = ANY($2)',
      [b.id, all, cora.id, w.clock()],
    )
    for (let i = 0; i < mine.length; i += 2) {
      const [from, to] = [mine[i], mine[i + 1]] as [string, string]
      await w.db.query(
        `INSERT INTO page_links (brain_id, from_page, kind, to_page)
         SELECT $1, p.id, 'contradicts', q.id FROM pages p, pages q WHERE p.brain_id = $1 AND q.brain_id = $1 AND p.address = $2 AND q.address = $3`,
        [b.id, from, to],
      )
      ok(
        await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/debates`, {
          a: from,
          b: to,
          known: true,
        }),
      )
    }
    const marks = () =>
      w.db.query('SELECT to_jsonb(d) AS d FROM wiki_debates d WHERE brain_id = $1 ORDER BY page_a, page_b', [
        b.id,
      ])
    const was = await marks()
    // The titles of this wiki are so alike that the answer to a proposal is cut: what became of it is read apart.
    const sent = async (key: string, ops: Json[], status: string, o: Json = {}) => {
      w.advance(1)
      const title = `Change ${++titles}`
      ok(await kit.propose(b, key, ops, { title, ...o }))
      const p = await w.db.one('SELECT id, status FROM proposals WHERE brain_id = $1 AND title = $2', [
        b.id,
        title,
      ])
      assert.equal(p?.status, status)
      return { id: String(p?.id) }
    }
    let titles = 0
    const waiting: string[] = []
    for (let n = 0; n < 60; n++) {
      const ops = Array.from({ length: each }, (_, k) => ({
        op: 'link',
        address: at(40 + ((n * each + k) % 60)),
        kind: 'related',
        to: at(40 + ((n * each + k + (n % 59) + 1) % 60)),
        reason: 'So.',
      }))
      waiting.push((await sent(cole.key, ops, 'pending')).id)
    }
    const path = `/v1/brains/${b.slug}/cleanup`
    let sleep = {} as Sleep
    for (const pages of [mine.slice(0, 20), mine.slice(20)]) {
      const l = ok(await w.call(cora.key, 'GET', `${path}?pages=${pages.join(',')}`)) as {
        list: { id: string }
        proposals: { id: string }[]
        pages: { id: string; address: string }[]
      }
      const items = [
        ...l.pages.filter((p) => pages.includes(p.address)).map((p) => p.id),
        ...l.proposals.map((p) => p.id),
      ]
      assert.equal(items.length, 20 + waiting.length)
      sleep = ok(await w.call(cora.key, 'POST', path, { list: l.list.id, items, words: 'Clean it all.' }))
        .sleep as unknown as Sleep
    }
    const { session } = sleep
    for (const [n, id] of waiting.entries()) {
      const { fingerprint } = ok(await w.call(cora.key, 'GET', `/v1/proposals/${id}/review?view=compact`))
      ok(
        n < 50
          ? await w.call(cora.key, 'POST', `/v1/proposals/${id}/approve`, {
              fingerprint,
              session,
            })
          : await w.call(cora.key, 'POST', `/v1/proposals/${id}/return`, {
              fingerprint,
              session,
              comment: 'No.',
            }),
      )
    }
    const revision = new Map(mine.map((a) => [a, 1]))
    let next = 0
    for (let n = 0; n < 50; n++) {
      const edits = Array.from({ length: n < 20 ? each - 1 : each }, () => {
        const a = mine[next++ % mine.length] as string
        const r = revision.get(a) as number
        revision.set(a, r + 1)
        return kit.edit(a, r, `Mine ${n}.`)
      })
      const unlink = {
        op: 'unlink',
        address: mine[2 * n],
        kind: 'contradicts',
        to: mine[2 * n + 1],
        reason: 'No.',
      }
      await sent(cora.key, n < 20 ? [...edits, unlink] : edits, 'applied', { session })
      if (n < 20) revision.set(mine[2 * n] as string, Number(await kit.revision(b, mine[2 * n] as string)))
    }
    assert.equal((await marks()).length, was.length - 20)
    await kit.done(sleep.id, cora.key)
    asked = 0
    const from = performance.now()
    const out = ok(await kit.undoSleep(sleep.id)) as Json & { undone: Json[]; waitingAgain: string[] }
    const ms = Math.round(performance.now() - from)
    const wrote = await w.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id WHERE c.sleep_id = $1`,
      [sleep.id],
    )
    t.diagnostic(
      `undoing 50 approved, 10 returned and 50 covered changes, 20 marks, ${wrote?.n} pages written: ${ms} ms, ${asked} queries`,
    )
    assert.deepEqual(
      [out.undone.length, out.notUndone, out.waitingAgain],
      [CLEANUP.pages, [], waiting.slice(50)],
    )
    assert.deepEqual(await marks(), was)
    assert.ok(asked < 16 * CLEANUP.writes + 40 * CLEANUP.changes, `${asked} queries`)
  })
})
