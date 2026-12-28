// What a person's live correction points at (spec learning-memory CA-A6; rsc-brain-trust-valid-keys, A1, A2): whatever
// would put text over it waits for a person, by every way in. A correction is about a page when
//   - it names an address the page answers to now ("page:<address>" in its refs), current or old, so it follows its page
//     when it moves or is merged into another;
//   - the page was at that address when the correction was written, though it has let it go since (a move undone);
//   - or the page cites it as a source.
// Read from the corrections in force of the brain, which are few, and not from each page: a log line can touch thousands.
import type { Db, Row } from '../../db/db.ts'
import { type Ctx, personInWeb } from '../context.ts'
import { vigentEntry } from '../lapse.ts'
import { linksPutBack, type RestoreOp } from './apply.ts'

// `brain` and `now` are placeholders of the query. One row per address a live correction names, or one with none.
const said = (brain: string, now: string) => `said AS MATERIALIZED (
    SELECT e.id, e.revision, e.created_at, substr(r.ref, 6) AS address
      FROM entries e LEFT JOIN LATERAL (SELECT ref FROM unnest(e.refs) ref WHERE starts_with(ref, 'page:')) r ON true
     WHERE e.brain_id = ${brain} AND e.type = 'correction' AND ${vigentEntry('e', `${now}::timestamptz`)})`

// The pages those corrections are about, in "about". `among`: a condition on the pages looked at, when they are known.
// `which`: what else of each correction, for who asks which ones they are.
const about = (brain: string, now: string, among = '', which = '') => `${said(brain, now)},
            about AS MATERIALIZED (
              SELECT a.page_id${which} FROM said JOIN page_addresses a ON a.brain_id = ${brain} AND a.address = said.address
              UNION SELECT s.page_id${which} FROM said JOIN page_sources s ON s.entry_id = said.id
              UNION SELECT r.page_id${which} FROM said JOIN page_revisions r
                      ON r.address = said.address AND r.created_at <= said.created_at ${among}
                    JOIN pages p ON p.id = r.page_id AND p.brain_id = ${brain}
                     WHERE NOT EXISTS (SELECT 1 FROM page_revisions n
                                        WHERE n.page_id = r.page_id AND n.revision > r.revision
                                          AND n.created_at < said.created_at AND n.address <> r.address))`

// Every page of the brain a person's live correction is about, or those among these: for who looks at the wiki, or at
// what a change touched, and not at one page.
export async function correctedPages(db: Db, brainId: string, now: Date, ids?: string[]): Promise<string[]> {
  if (ids?.length === 0) return []
  const rows = await db.query<{ page_id: string }>(
    `WITH ${about('$1', '$2', ids && 'AND r.page_id = ANY($3)')}
     SELECT page_id FROM about ${ids ? 'WHERE page_id = ANY($3)' : ''}`,
    ids ? [brainId, now, ids] : [brainId, now],
  )
  return rows.map((r) => r.page_id)
}

// Which of these pages a person protected, and which a person's live correction points at.
export async function guardedAmong(
  ctx: Ctx,
  brainId: string,
  ids: string[],
): Promise<{ protectedPages: Set<string>; correctedPages: Set<string>; addressOf: Map<string, string> }> {
  const rows =
    ids.length === 0
      ? []
      : await ctx.db.query<{ id: string; address: string; protected: boolean; corrected: boolean }>(
          `WITH ${about('$3', '$2', 'AND r.page_id = ANY($1)')}
           SELECT p.id, p.address, p.protected, p.id IN (SELECT page_id FROM about) AS corrected FROM pages p WHERE p.id = ANY($1)`,
          [ids, ctx.clock(), brainId],
        )
  return {
    protectedPages: new Set(rows.filter((r) => r.protected).map((r) => r.id)),
    correctedPages: new Set(rows.filter((r) => r.corrected).map((r) => r.id)),
    addressOf: new Map(rows.map((r) => [r.id, r.address])),
  }
}

// Which of these addresses a live correction names, whether a page answers to them now or not.
export async function correctedAddresses(
  ctx: Ctx,
  brainId: string,
  addresses: string[],
): Promise<Set<string>> {
  if (addresses.length === 0) return new Set()
  const rows = await ctx.db.query<{ address: string }>(
    `WITH ${said('$1', '$2')} SELECT DISTINCT address FROM said WHERE address = ANY($3)`,
    [brainId, ctx.clock(), addresses],
  )
  return new Set(rows.map((r) => r.address))
}

// Which live corrections are about each of these pages, and which name each of these addresses, as «id:revision»: whoever
// was shown one of them was shown what was said of it then.
export async function correctionsOf(
  db: Db,
  brainId: string,
  now: Date,
  ids: string[],
  addresses: string[] = [],
): Promise<{ pages: Map<string, string[]>; addresses: Map<string, string[]> }> {
  const gather = (rows: { at: string; which: string }[]) => {
    const out = new Map<string, string[]>()
    for (const r of rows) out.set(r.at, [...(out.get(r.at) ?? []), r.which])
    return out
  }
  return {
    pages: gather(
      ids.length
        ? await db.query(
            `WITH ${about('$1', '$2', 'AND r.page_id = ANY($3)', ", said.id || ':' || said.revision AS which")}
             SELECT page_id AS at, which FROM about WHERE page_id = ANY($3) ORDER BY 1, 2`,
            [brainId, now, ids],
          )
        : [],
    ),
    addresses: gather(
      addresses.length
        ? await db.query(
            `WITH ${said('$1', '$2')} SELECT DISTINCT address AS at, id || ':' || revision AS which FROM said
              WHERE address = ANY($3) ORDER BY 1, 2`,
            [brainId, now, addresses],
          )
        : [],
    ),
  }
}

// The live corrections that each page cites among its sources, for the pages of the brain that cite one.
export async function citedCorrections(
  db: Db,
  brainId: string,
  now: Date,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>()
  for (const r of await db.query<{ page_id: string; id: string }>(
    `WITH ${said('$1', '$2')} SELECT DISTINCT s.page_id, said.id FROM said JOIN page_sources s ON s.entry_id = said.id`,
    [brainId, now],
  ))
    out.set(r.page_id, (out.get(r.page_id) ?? new Set()).add(r.id))
  return out
}

// A part of a change, as its row keeps it, and the pages of other parts of it.
export type PartOfChange = { pageId: string; row: Row; changePages: ReadonlySet<string> }

// The pages outside a change whose links undoing this part writes: a merge had moved them, and its undo moves them back.
// A page the change created is only taken away: the links into it stay.
export function linksWrittenBy(p: PartOfChange): string[] {
  if (p.row.created) return []
  const { gone, again } = linksPutBack(
    p.pageId,
    (p.row.links_in_before as RestoreOp['linksInBefore'] | null) ?? [],
    (p.row.links_in_after as RestoreOp['linksInAfter']) ?? null,
    p.changePages,
  )
  return [...new Set([...gone, ...again].map((l) => l.fromPage))]
}

// The pages an undo by a key would write over a correction, and those a person protected. An undo gives a page back the
// addresses it had, which nobody may have now: a correction that names one of them counts too. And it writes the links of
// other pages (`outside`): those a correction points at, by part. One of them that is protected is not said: an undo writes
// its links only when they are exactly as the change left them, and such an undo is a key's on a protected page too.
// Nothing for a person in the web, who decides.
export async function guardedInUndo<P extends PartOfChange>(
  ctx: Ctx,
  brainId: string,
  parts: P[],
): Promise<{
  protectedPages: Set<string>
  correctedPages: Set<string>
  // The parts whose page a correction points at, now or by an address it would have again: of many changes of one page, not all.
  correctedParts: Set<P>
  outside: Map<P, { pageId: string; address: string }[]>
}> {
  if (personInWeb(ctx))
    return {
      protectedPages: new Set(),
      correctedPages: new Set(),
      correctedParts: new Set(),
      outside: new Map(),
    }
  const addressesOf = (p: P) => (p.row.addresses_before as string[] | null) ?? []
  const linked = new Map(parts.map((p) => [p, linksWrittenBy(p)]))
  const { protectedPages, correctedPages, addressOf } = await guardedAmong(ctx, brainId, [
    ...new Set([...parts.map((p) => p.pageId), ...[...linked.values()].flat()]),
  ])
  const outside = new Map(
    [...linked].map(([p, ids]) => [
      p,
      ids
        .filter((id) => correctedPages.has(id))
        .map((id) => ({ pageId: id, address: addressOf.get(id) ?? id })),
    ]),
  )
  const named = await correctedAddresses(ctx, brainId, [...new Set(parts.flatMap(addressesOf))])
  const correctedParts = new Set(
    parts.filter((p) => correctedPages.has(p.pageId) || addressesOf(p).some((a) => named.has(a))),
  )
  return { protectedPages, correctedPages, correctedParts, outside }
}
