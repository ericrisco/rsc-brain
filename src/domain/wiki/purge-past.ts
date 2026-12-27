// What the history of a wiki keeps of its addresses, for a purge (spec rsc-brain-sleep, round 2, E1). An address where a page
// is, or that a link leads to, stops the purge (text_in_address): it is moved away first, by hand. One that is only told of,
// because its page moved, or was undone, or a text mentioned it once, cannot be moved by anybody. So it goes with the text:
//   - of a page: another takes its place everywhere, the same one, made at random, so what is undone later goes back to that.
//   - of a mention: it goes, as the text it was in does not say it any more.
import { randomBytes } from 'node:crypto'
import type { Db } from '../../db/db.ts'
import { mentionsOf } from './model.ts'

type Column = {
  table: string
  scope: string
  column: string
  // The address itself, a list of them, or the links of a page, whose mentions have one.
  holds: 'address' | 'array' | 'json' | 'links'
}
const IN_PAGES = 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)'
const IN_CHANGES = 'change_id IN (SELECT id FROM wiki_changes WHERE brain_id = $1)'
const HERE = 'brain_id = $1'
const parts = (column: string, holds: Column['holds']): Column => ({
  table: 'wiki_change_parts',
  scope: IN_CHANGES,
  column,
  holds,
})
export const PAST: readonly Column[] = [
  { table: 'pages', scope: HERE, column: 'address', holds: 'address' },
  { table: 'page_revisions', scope: IN_PAGES, column: 'address', holds: 'address' },
  parts('address_before', 'address'),
  parts('address_after', 'address'),
  parts('addresses_before', 'json'),
  parts('addresses_added', 'json'),
  parts('addresses_after', 'json'),
  parts('links_out_before', 'links'),
  parts('links_out_after', 'links'),
  { table: 'wiki_log', scope: HERE, column: 'pages', holds: 'array' },
  { table: 'wiki_health_ok', scope: HERE, column: 'to_address', holds: 'address' },
  { table: 'wiki_health_ended', scope: HERE, column: 'to_address', holds: 'address' },
  { table: 'wiki_health_undone', scope: HERE, column: 'to_address', holds: 'address' },
]

// A mention among the links of a part: {kind: 'mentions', address} before it, and 'mentions @address' after it.
const MENTION = `CASE WHEN jsonb_typeof(l) = 'object' THEN l ->> 'address'
                      WHEN l #>> '{}' LIKE 'mentions @%' THEN substr(l #>> '{}', 11) END`
// A list that was not kept is null, and one that is not a list has nothing in it.
const elements = (column: string) =>
  `jsonb_array_elements(CASE WHEN jsonb_typeof(${column}) = 'array' THEN ${column} ELSE '[]' END)`

const listed = ({ table, scope, column, holds }: Column): string =>
  holds === 'address'
    ? `SELECT ${column} AS a FROM ${table} WHERE ${scope} AND ${column} IS NOT NULL`
    : holds === 'array'
      ? `SELECT unnest(${column}) FROM ${table} WHERE ${scope}`
      : `SELECT ${holds === 'json' ? "l #>> '{}'" : MENTION} FROM ${table} CROSS JOIN LATERAL ${elements(column)} l WHERE ${scope}`

// Those that hold what must go. A text with a space, or an accent, is in none: they are not looked at. Only the rows that may
// hold one are taken apart, and only what may be one is brought: a large wiki has hundreds of thousands. They have
// letters, digits, `-` and `/`, which stand for themselves in LIKE (a regular expression takes four times as long, and more
// than bringing them all); what decides is `re`.
export async function pastAddresses(db: Db, brainId: string, re: RegExp, texts: string[]): Promise<string[]> {
  const may = texts.flatMap((t) => (/^[a-z0-9/-]+$/iu.test(t) ? [`%${t.toUpperCase().toLowerCase()}%`] : []))
  if (may.length === 0) return []
  const one = new RegExp(re.source, 'iu')
  const all = await db.query<{ a: string }>(
    `SELECT a FROM (${PAST.map((c) => listed({ ...c, scope: `${c.scope} AND lower(${c.column}::text) LIKE ANY($2)` })).join(' UNION ')}) x
      WHERE lower(a) LIKE ANY($2)`,
    [brainId, may],
  )
  return all.flatMap(({ a }) => (one.test(a) ? [a] : []))
}

// Made again if what must go is in it by chance, which three letters may be.
function another(re: RegExp): string {
  const one = new RegExp(re.source, 'iu')
  let a = ''
  for (let n = 0; a === '' || (n < 100 && one.test(a)); n++) a = `purged/${randomBytes(8).toString('hex')}`
  return a
}

// Takes them out. Answers those that a Sleep had something to do with, and what each is now. `cut`: the pages whose text, now or
// before, had what must go.
export async function scrubPast(
  db: Db,
  brainId: string,
  re: RegExp,
  texts: string[],
  cut: string[],
): Promise<{ ofSleep: string[]; now: Map<string, string> }> {
  const old = await pastAddresses(db, brainId, re, texts)
  const now = new Map(old.map((a) => [a, another(re)]))
  await mentionsNow(db, [...new Set([...cut, ...(await mentionsLeft(db, brainId, cut))])])
  if (old.length === 0) return { ofSleep: [], now }
  const ofSleep = (
    await db.query<{ a: string }>(
      `SELECT DISTINCT a FROM (${PAST.filter((c) => c.table === 'wiki_change_parts')
        .map((c) =>
          listed({
            ...c,
            scope: 'change_id IN (SELECT id FROM wiki_changes WHERE brain_id = $1 AND sleep_id IS NOT NULL)',
          }),
        )
        .join(' UNION ')}) x WHERE a = ANY($2)`,
      [brainId, old],
    )
  ).map((r) => r.a)
  await scrubReceipts(db, brainId, now)
  // The places where one of them is. Those of a change are kept in order, and compared as they are (undo.ts).
  const put = 'coalesce((SELECT m.now FROM unnest($2::text[], $3::text[]) m(old, now) WHERE m.old = x), x)'
  for (const { table, scope, column, holds } of PAST) {
    const [value, where] = {
      address: [`(SELECT ${put} FROM (SELECT ${column} AS x) o)`, `${column} = ANY($2)`],
      array: [
        `ARRAY(SELECT ${put} FROM unnest(${column}) WITH ORDINALITY o(x, n) ORDER BY n)`,
        `${column} && $2`,
      ],
      json: [
        `(SELECT jsonb_agg(${put} ORDER BY ${put}) FROM (SELECT l #>> '{}' AS x FROM ${elements(column)} l) o)`,
        `EXISTS (SELECT 1 FROM ${elements(column)} l WHERE l #>> '{}' = ANY($2))`,
      ],
      links: [
        `(SELECT coalesce(jsonb_agg(l ORDER BY n), '[]') FROM ${elements(column)} WITH ORDINALITY o(l, n)
           WHERE (${MENTION}) IS NULL OR (${MENTION}) <> ALL($2))`,
        `EXISTS (SELECT 1 FROM ${elements(column)} l WHERE (${MENTION}) = ANY($2))`,
      ],
    }[holds] as [string, string]
    await db.query(
      `UPDATE ${table} SET ${column} = ${value} WHERE ${scope} AND ${where}`,
      holds === 'links' ? [brainId, old] : [brainId, old, old.map((a) => now.get(a))],
    )
  }
  return { ofSleep, now }
}

// A purge may break a mention without its address being what goes («See [[people/ana]]» whole). What a change kept of the
// mentions of a page is what an undo compares the page with, and puts back: only those that its text still says. All the
// changes of a Sleep are looked at, for a purge before may have left some, and those of any other of the pages cut now.
// Answers the pages of which something was taken off.
async function mentionsLeft(db: Db, brainId: string, cut: string[]): Promise<Set<string>> {
  type Links = (string | { kind: string; address?: string })[]
  const less = new Set<string>()
  for (const [which, params] of [
    ['c.sleep_id IS NOT NULL', []],
    ['c.sleep_id IS NULL AND x.page_id = ANY($4)', [cut]],
  ] as const) {
    let after: unknown[] = ['', -1]
    for (;;) {
      const rows = await db.query<{
        id: string
        part: number
        page: string
        before: Links | null
        after: Links | null
        had: string | null
        has: string | null
      }>(
        `SELECT x.change_id AS id, x.part, x.page_id AS page, x.links_out_before AS before, x.links_out_after AS after, b.body AS had, a.body AS has
           FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id
           LEFT JOIN page_revisions b ON b.page_id = x.page_id AND b.revision = x.revision_before AND position('[purged]' IN b.body) > 0
           LEFT JOIN page_revisions a ON a.page_id = x.page_id AND a.revision = x.revision_after AND position('[purged]' IN a.body) > 0
          WHERE c.brain_id = $1 AND ${which} AND (b.body IS NOT NULL OR a.body IS NOT NULL)
            AND (x.change_id, x.part) > ($2, $3) ORDER BY x.change_id, x.part LIMIT 100`,
        [brainId, ...after, ...params],
      )
      for (const r of rows) {
        const still = (links: Links | null, body: string | null) => {
          if (links === null || body === null) return links
          const says = new Set(mentionsOf(body))
          const of = (l: Links[number]) =>
            typeof l === 'string' ? (l.startsWith('mentions @') ? l.slice(10) : undefined) : l.address
          return links.filter((l) => {
            const a = of(l)
            return a === undefined || says.has(a)
          })
        }
        const [b, a] = [still(r.before, r.had), still(r.after, r.has)]
        if (b?.length === r.before?.length && a?.length === r.after?.length) continue
        less.add(r.page)
        await db.query(
          'UPDATE wiki_change_parts SET links_out_before = $3, links_out_after = $4 WHERE change_id = $1 AND part = $2',
          [r.id, r.part, b && JSON.stringify(b), a && JSON.stringify(a)],
        )
      }
      if (rows.length < 100) break
      const last = rows.at(-1)
      after = [last?.id, last?.part]
    }
  }
  return less
}

// And those that these pages have now, in the same way: else a page nobody touched would not be as its change left it.
async function mentionsNow(db: Db, pages: string[]): Promise<void> {
  for (let i = 0; i < pages.length; i += 200)
    for (const p of await db.query<{ id: string; body: string; to: string[] }>(
      `SELECT p.id, p.body, array_agg(l.to_address) AS to FROM pages p JOIN page_links l ON l.from_page = p.id
        WHERE p.id = ANY($1) AND l.kind = 'mentions' AND l.to_address IS NOT NULL GROUP BY p.id`,
      [pages.slice(i, i + 200)],
    )) {
      const says = new Set(mentionsOf(p.body))
      const gone = p.to.filter((a) => !says.has(a))
      if (gone.length > 0)
        await db.query(
          "DELETE FROM page_links WHERE from_page = $1 AND kind = 'mentions' AND to_address = ANY($2)",
          [p.id, gone],
        )
    }
}

// What a retry is answered names the pages by their addresses too.
async function scrubReceipts(db: Db, brainId: string, now: Map<string, string>): Promise<void> {
  const put = (v: unknown): unknown =>
    typeof v === 'string'
      ? (now.get(v) ?? v)
      : Array.isArray(v)
        ? v.map(put)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, put(x)]))
          : v
  for (const r of await db.query<{ credential_id: string; key: string; receipt: unknown }>(
    `SELECT credential_id, key, receipt FROM request_keys r
      WHERE EXISTS (SELECT 1 FROM unnest($2::text[]) a WHERE position(to_json(a)::text IN r.receipt::text) > 0)
        AND $1 IN (SELECT brain_id FROM wiki_log WHERE id = r.receipt ->> 'logId'
                   UNION ALL SELECT brain_id FROM proposals WHERE id = r.receipt ->> 'proposalId'
                   UNION ALL SELECT brain_id FROM wiki_changes WHERE id = r.receipt ->> 'changeId'
                   UNION ALL SELECT brain_id FROM sleeps WHERE id = r.receipt ->> 'sleep')`,
    [brainId, [...now.keys()]],
  ))
    await db.query('UPDATE request_keys SET receipt = $3 WHERE credential_id = $1 AND key = $2', [
      r.credential_id,
      r.key,
      JSON.stringify(put(r.receipt)),
    ])
}
