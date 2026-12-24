// What a person's live correction points at (spec learning-memory CA-A6; rsc-brain-trust-valid-keys, A1, A2): whatever
// would put text over it waits for a person, by every way in. A correction is about a page when
//   - it names an address the page answers to now ("page:<address>" in its refs), current or old, so it follows its page
//     when it moves or is merged into another;
//   - the page was at that address when the correction was written, though it has let it go since (a move undone);
//   - or the page cites it as a source.
// Read from the corrections in force of the brain, which are few, and not from each page: a log line can touch thousands.
import { type Ctx, personInWeb } from '../context.ts'
import { vigentEntry } from '../lapse.ts'

// `brain` and `now` are placeholders of the query. One row per address a live correction names, or one with none.
const said = (brain: string, now: string) => `said AS MATERIALIZED (
    SELECT e.id, e.created_at, substr(r.ref, 6) AS address
      FROM entries e LEFT JOIN LATERAL (SELECT ref FROM unnest(e.refs) ref WHERE starts_with(ref, 'page:')) r ON true
     WHERE e.brain_id = ${brain} AND e.type = 'correction' AND ${vigentEntry('e', `${now}::timestamptz`)})`

// Which of these pages a person protected, and which a person's live correction points at.
export async function guardedAmong(
  ctx: Ctx,
  brainId: string,
  ids: string[],
): Promise<{ protectedPages: Set<string>; correctedPages: Set<string> }> {
  const rows =
    ids.length === 0
      ? []
      : await ctx.db.query<{ id: string; protected: boolean; corrected: boolean }>(
          `WITH ${said('$3', '$2')},
            about AS MATERIALIZED (
              SELECT a.page_id FROM said JOIN page_addresses a ON a.brain_id = $3 AND a.address = said.address
              UNION SELECT s.page_id FROM said JOIN page_sources s ON s.entry_id = said.id
              UNION SELECT r.page_id FROM said JOIN page_revisions r
                      ON r.address = said.address AND r.page_id = ANY($1) AND r.created_at <= said.created_at
                     WHERE NOT EXISTS (SELECT 1 FROM page_revisions n
                                        WHERE n.page_id = r.page_id AND n.revision > r.revision
                                          AND n.created_at < said.created_at AND n.address <> r.address))
           SELECT p.id, p.protected, p.id IN (SELECT page_id FROM about) AS corrected FROM pages p WHERE p.id = ANY($1)`,
          [ids, ctx.clock(), brainId],
        )
  return {
    protectedPages: new Set(rows.filter((r) => r.protected).map((r) => r.id)),
    correctedPages: new Set(rows.filter((r) => r.corrected).map((r) => r.id)),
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

// The pages an undo by a key would write over a correction, and those a person protected. An undo gives a page back the
// addresses it had, which nobody may have now: a correction that names one of them counts too. Nothing for a person in
// the web, who decides.
export async function guardedInUndo(
  ctx: Ctx,
  brainId: string,
  parts: { pageId: string; addressesBefore: string[] }[],
): Promise<{ protectedPages: Set<string>; correctedPages: Set<string> }> {
  if (personInWeb(ctx)) return { protectedPages: new Set(), correctedPages: new Set() }
  const guarded = await guardedAmong(ctx, brainId, [...new Set(parts.map((p) => p.pageId))])
  const named = await correctedAddresses(ctx, brainId, [...new Set(parts.flatMap((p) => p.addressesBefore))])
  for (const p of parts) if (p.addressesBefore.some((a) => named.has(a))) guarded.correctedPages.add(p.pageId)
  return guarded
}
