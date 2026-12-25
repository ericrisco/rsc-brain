// Candidates (spec learning-memory A5): the entries of the journal that use has shown to be worth a page of the wiki. An
// entry is one when its usefulness reaches 1.5, it was used in 3 sessions or more, and it is of a type that is compiled
// (no summaries, no corrections). It does not lapse, and it goes first in what an agent is given to compile, also when it
// was collected before and reached no page. It stops being one when a page in force cites it. It waits for nobody: an
// agent takes it to the wiki like anything else of the journal. Worked out when read; nothing is stored.
import type { Db } from '../db/db.ts'
import { usefulSql } from './value.ts'

export const CANDIDATE = { usefulness: 1.5, sessions: 3 }

// The types that are compiled into pages (SQL). A summary tells a session; a correction goes apart.
export const isCompiled = (e: string) => `${e}.type NOT IN ('summary', 'correction')`

// Whether a page in force cites it (SQL).
export const citedNow = (e: string) =>
  `EXISTS (SELECT 1 FROM page_sources ls JOIN pages lp ON lp.id = ls.page_id
                       WHERE ls.entry_id = ${e}.id AND lp.status IN ('current', 'stale'))`

// The sessions that used it: the guards of the register (evidence.ts), one per session or whole run. «done» is a session
// that used it when the day had its use counted already: it adds no weight, and it is a session all the same.
const usedIn = (e: string) =>
  `FROM evidence_guards cg WHERE cg.item_id = ${e}.id AND cg.lane = 'use' AND cg.state IN ('used', 'done')`

// What was undone does not come back on its own (A2, CA-A28), or an agent would write the same page again and a person
// undo it, for ever: the source of an undone change earns it anew, with the sessions opened after the undo. The first look
// is over the undone parts of all changes, which PostgreSQL reads once, by their index, and only if some entry gets there.
const undoneOnce = (e: string) =>
  `${e}.id IN (SELECT jsonb_array_elements_text(cu.sources_added) FROM wiki_change_parts cu
                WHERE cu.undo_revision IS NOT NULL AND cu.state = 'undone')`
const usedSince = (e: string) =>
  `${usedIn(e)} AND EXISTS (SELECT 1 FROM sessions cs WHERE cs.brain_id = ${e}.brain_id AND cs.evidence_key = cg.evidence_key
     AND cs.opened_at > (SELECT max(cr.created_at) FROM wiki_change_parts cx
       JOIN page_revisions cr ON cr.page_id = cx.page_id AND cr.revision = cx.undo_revision
      WHERE cx.undo_revision IS NOT NULL AND cx.state = 'undone' AND cx.sources_added ? ${e}.id))`
// No more are counted than are needed.
const enough = (from: string) =>
  `(SELECT count(*) FROM (SELECT 1 ${from} LIMIT ${CANDIDATE.sessions}) ce) = ${CANDIDATE.sessions}`

// The usefulness is that of brain_usefulness (migration 0047) where it is above 1.
const useful = (e: string) => `2 * ${e}.ev_for >= ${CANDIDATE.usefulness} * (${e}.ev_for + ${e}.ev_against)`

// Whether use has earned an entry its place (SQL), cited by a page or not: for a few entries, each looked up by itself. In a
// CASE, from what costs least.
export const earned = (e: string) =>
  `(CASE WHEN NOT (${useful(e)}) THEN false
         WHEN NOT (${isCompiled(e)}) THEN false
         WHEN NOT ${enough(usedIn(e))} THEN false
         WHEN ${undoneOnce(e)} THEN ${enough(usedSince(e))}
         ELSE true END)`

// The same for whole brains, worked out once: the ids of those entries, with the sessions that count for each.
// `brains`: SQL that holds their ids (an array); `only`: what else is asked of the entry. «ev_for > ev_against» is what the
// index of those worth more says (0047). Step by step, each over the few the one before leaves: every search asks it, and
// all together PostgreSQL would go through every session and every undone change even when there is no candidate.
export const earnedIn = (brains: string, only: (e: string) => string = () => 'true') =>
  `(WITH strong AS MATERIALIZED (
      SELECT ca.id, ca.brain_id FROM entries ca
       WHERE ca.brain_id = ANY(${brains}::text[]) AND ca.ev_for > ca.ev_against AND ${useful('ca')}
         AND ${isCompiled('ca')} AND ${only('ca')}),
    often AS MATERIALIZED (SELECT cb.id, cb.brain_id FROM strong cb WHERE ${enough(usedIn('cb'))}),
    gone AS MATERIALIZED (
      SELECT cs.id, cx.page_id, cx.undo_revision FROM wiki_change_parts cx
       CROSS JOIN LATERAL jsonb_array_elements_text(cx.sources_added) cs(id)
       WHERE EXISTS (SELECT 1 FROM often) AND cx.undo_revision IS NOT NULL AND cx.state = 'undone'
         AND cs.id = ANY(ARRAY(SELECT co.id FROM often co))),
    undone AS (
      SELECT cu.id, max(cr.created_at) AS at FROM gone cu
        JOIN page_revisions cr ON cr.page_id = cu.page_id AND cr.revision = cu.undo_revision GROUP BY cu.id),
    counted AS (
      SELECT co.id, (CASE WHEN cu.at IS NULL THEN (SELECT count(*) ${usedIn('co')})
                          ELSE (SELECT count(*) ${usedIn('co')} AND EXISTS (
                            SELECT 1 FROM sessions cs WHERE cs.brain_id = co.brain_id AND cs.evidence_key = cg.evidence_key
                               AND cs.opened_at > cu.at)) END)::int AS sessions
        FROM often co LEFT JOIN undone cu ON cu.id = co.id)
    SELECT id, sessions FROM counted WHERE sessions >= ${CANDIDATE.sessions})`

export type CandidateLine = {
  id: string
  title: string
  type: string
  for: string
  against: string
  usefulness: number
  // The sessions that used it: since the undo, for the source of an undone change.
  sessions: number
}

// The candidates of a brain, the most useful first, without their text. A date set by hand wins, as over a pin (CA-B9).
export async function candidatesOf(db: Db, brainId: string, now: Date): Promise<CandidateLine[]> {
  return db.query<CandidateLine>(
    `SELECT e.id, e.title, e.type, e.ev_for::text AS for, e.ev_against::text AS against, ${usefulSql('e')} AS usefulness,
            s.sessions
       FROM ${earnedIn('ARRAY[$1]')} s JOIN entries e ON e.id = s.id
      WHERE e.state = 'active' AND e.superseded_by IS NULL AND (e.expires_at IS NULL OR e.expires_at > $2::timestamptz)
        AND NOT ${citedNow('e')}
      ORDER BY usefulness DESC, e.created_at, e.id`,
    [brainId, now],
  )
}
