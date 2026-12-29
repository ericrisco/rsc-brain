// A very large brain, for the tests of what takes long in one: 80,000 pages and 80,000 entries, with some of all that the
// health of the wiki and a Sleep look for. Written at once, from its first entry (`first`), with facts of an account (`by`).
import type { World } from '../helpers/world.ts'
import type { B } from '../sleep/kit.ts'

export const MANY = 80_000

// How many times slower the machine is now than a quiet one, 1 at least: the limits of time are of a quiet one. By the best
// of a few of something that asks nothing of what is tested, measured beside it.
const QUIET_MS = 180
export async function slower(w: World): Promise<number> {
  let ms = Number.POSITIVE_INFINITY
  for (let i = 0; i < 4; i++) {
    const from = performance.now()
    await w.db.query('SELECT count(md5(i::text)) FROM generate_series(1, 400000) i')
    ms = Math.min(ms, performance.now() - from)
  }
  return Math.max(1, ms / QUIET_MS)
}

export async function fill(w: World, b: B, first: string, by: string): Promise<void> {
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
    [by, w.clock()],
  )
  // Pairs that were found already, and nothing that waits to be compared.
  await w.db.query('UPDATE entry_sketches SET compared_at = $1', [w.clock()])
  await w.db.query(
    `INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why)
     SELECT $1, 'ent_' || lpad(i::text, 12, '0'), 'ent_' || lpad((i + 1)::text, 12, '0'), 1, 1, 0.8, 'words' FROM generate_series(2, 16000, 8) i`,
    [b.id],
  )
}
