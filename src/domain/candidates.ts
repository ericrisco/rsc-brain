// Candidates (spec learning-memory A5): the entries of the journal that use has shown to be worth a page of the wiki. An
// entry is one when its usefulness reaches 1.5, it was used in 3 sessions or more, and it is of a type that is compiled
// (no summaries, no corrections). It does not lapse, and it goes first in what an agent is given to compile, also when it
// was collected before and reached no page. It stops being one when a page in force cites it. It waits for nobody: an
// agent takes it to the wiki like anything else of the journal. Worked out when read; nothing is stored.
import type { Clock } from '../core/clock.ts'
import type { Db } from '../db/db.ts'
import { usefulSql } from './value.ts'

export const CANDIDATE = { usefulness: 1.5, sessions: 3 }

// The types that are compiled into pages (SQL). A summary tells a session; a correction goes apart.
export const isCompiled = (e: string) => `${e}.type NOT IN ('summary', 'correction')`

// Whether a page in force cites it (SQL). Asked of many entries one by one, so it must go by the index whatever the rest is
// like: once most of the sources of the installation are of one entry, of any brain, PostgreSQL expects as many of every
// entry, and goes through the whole table for each. Written as a range, `=` tells it nothing of that; and all its pages are
// asked for, as for the first one alone it would try its luck with the whole table too.
export const citedNow = (e: string) =>
  `(SELECT count(*) > 0 FROM pages lp WHERE lp.status IN ('current', 'stale') AND lp.id = ANY(ARRAY(
              SELECT ls.page_id FROM page_sources ls WHERE ls.entry_id >= ${e}.id AND ls.entry_id <= ${e}.id)))`

// The sessions that used it: the guards of the register (evidence.ts), one per session or whole run. «done» is a session
// that used it when the day had its use counted already: it adds no weight, and it is a session all the same. In the order
// of their index (0060, evidence_guards_uses), so it is always read by it, whatever the other entries have.
const usedIn = (e: string) =>
  `FROM evidence_guards cg WHERE cg.item_id = ${e}.id AND cg.lane = 'use' AND cg.state IN ('used', 'done')`

// What was undone does not come back on its own (CA-A28; undone-sources.ts): the source of an undone change earns it anew,
// with the sessions opened after the undo that used it. The entry holds when it was last undone, so asking costs nothing.
const usedSince = (e: string) => `${usedIn(e)} AND cg.used_at > ${e}.undone_at`
// No more are counted than are needed.
const enough = (from: string) =>
  `(SELECT count(*) FROM (SELECT 1 ${from} ORDER BY cg.used_at LIMIT ${CANDIDATE.sessions}) ce) = ${CANDIDATE.sessions}`

// The usefulness is that of brain_usefulness (migration 0047) where it is above 1.
const useful = (e: string) => `2 * ${e}.ev_for >= ${CANDIDATE.usefulness} * (${e}.ev_for + ${e}.ev_against)`

// Whether use has earned an entry its place (SQL), cited by a page or not: for a few entries, each looked up by itself. In a
// CASE, from what costs least.
export const earned = (e: string) =>
  `(CASE WHEN NOT (${useful(e)}) THEN false
         WHEN NOT (${isCompiled(e)}) THEN false
         WHEN NOT ${enough(usedIn(e))} THEN false
         WHEN ${e}.undone_at IS NOT NULL THEN ${enough(usedSince(e))}
         ELSE true END)`

// What is told or asked of a candidate. It goes along from the first look, so nobody joins the entries again: on tables that
// PostgreSQL has no numbers of yet, that could go through all of the brain for each candidate.
const KEPT =
  `id title type state superseded_by expires_at created_at undone_at ev_for ev_against ev_against_error ev_used
  ev_misleading`.split(/\s+/)
const kept = (e: string) => KEPT.map((c) => `${e}.${c}`).join(', ')

// The same for whole brains, worked out once: those entries (KEPT), with the sessions that count for each.
// `brains`: SQL that holds their ids (an array); `only`: what else is asked of the entry. «ev_for > ev_against» is what the
// index of those worth more says (0047). Step by step, each over the few the one before leaves: every search asks it, and
// all together PostgreSQL would go through every session even when there is no candidate.
export const earnedIn = (brains: string, only: (e: string) => string = () => 'true') =>
  `(WITH strong AS MATERIALIZED (
      SELECT ${kept('ca')} FROM entries ca
       WHERE ca.brain_id = ANY(${brains}::text[]) AND ca.ev_for > ca.ev_against AND ${useful('ca')}
         AND ${isCompiled('ca')} AND ${only('ca')}),
    often AS MATERIALIZED (
      SELECT cb.* FROM strong cb
       WHERE CASE WHEN cb.undone_at IS NULL THEN ${enough(usedIn('cb'))} ELSE ${enough(usedSince('cb'))} END)
    SELECT ${kept('co')}, (SELECT count(*) FROM (SELECT 1 ${usedIn('co')} AND (co.undone_at IS NULL OR cg.used_at > co.undone_at)
                                ORDER BY cg.used_at) cu)::int AS sessions
      FROM often co)`

// Whether an entry is a candidate at `now`, of those that use has earned a place (SQL). A date set by hand wins, as over a
// pin (CA-B9).
const stillOne = (e: string, now: string) =>
  `(${e}.state = 'active' AND ${e}.superseded_by IS NULL AND (${e}.expires_at IS NULL OR ${e}.expires_at > ${now}::timestamptz)
        AND NOT ${citedNow(e)})`

// The candidates of these brains (SQL), as above.
const candidatesIn = (brains: string, now: string) =>
  `(SELECT s.* FROM ${earnedIn(brains)} s WHERE ${stillOne('s', now)})`

// Of the entries of these brains whose source is an undone change, and that no change gathered since, those that a page in
// force cites (SQL). All at once: there may be as many as entries.
const undoneAndCited = (brains: string) =>
  `(SELECT uc.id FROM entries uc JOIN page_sources us ON us.entry_id = uc.id JOIN pages up ON up.id = us.page_id
     WHERE uc.brain_id = ANY(${brains}::text[]) AND uc.undone_at IS NOT NULL AND NOT uc.compiled
       AND up.status IN ('current', 'stale'))`

// What waits to be compiled in these brains (SQL): what the pack gives (wiki/compile.ts), and what does not fit in it.
// Whatever counts it or lists it asks this, so nobody is told of work that cannot be had. Of what no change gathered, the
// source of an undone change does not wait, though its text was revised since, until it earns it anew, or unless a page in
// force cites it, which would be left behind; a correction is a person's, and waits always. Of what one gathered, the
// candidates.
export const waitsToCompile = (e: string, brains: string, now: string) =>
  `(${e}.state = 'active' AND CASE WHEN ${e}.compiled
        THEN ${e}.id IN (SELECT wc.id FROM ${candidatesIn(brains, now)} wc)
        ELSE ${e}.type <> 'summary' AND (${e}.undone_at IS NULL OR ${e}.type = 'correction'
             OR ${e}.id IN ${undoneAndCited(brains)} OR ${e}.id IN (SELECT we.id FROM ${earnedIn(brains)} we)) END)`

export type CandidateLine = {
  id: string
  title: string
  type: string
  for: string
  against: string
  usefulness: number
  // The sessions that used it: after the undo, for the source of an undone change.
  sessions: number
}

// The candidates of a brain, the most useful first, without their text.
export async function candidatesOf(db: Db, brainId: string, now: Date): Promise<CandidateLine[]> {
  return db.query<CandidateLine>(
    `SELECT e.id, e.title, e.type, e.ev_for::text AS for, e.ev_against::text AS against, ${usefulSql('e')} AS usefulness,
            e.sessions
       FROM ${candidatesIn('ARRAY[$1]', '$2')} e
      ORDER BY usefulness DESC, e.created_at, e.id`,
    [brainId, now],
  )
}

// An entry as it is now: a new text is new.
export const entryKey = (e: { id: string; revision: number }) => `${e.id}:${e.revision}`

// The candidates of a brain, the most useful first, with the key each is seen by.
export async function candidateKeys({ db, clock }: { db: Db; clock: Clock }, brainId: string) {
  const list = await candidatesOf(db, brainId, clock())
  if (list.length === 0) return []
  const revision = new Map(
    (
      await db.query<{ id: string; revision: number }>(
        'SELECT id, revision FROM entries WHERE id = ANY($1)',
        [list.map((c) => c.id)],
      )
    ).map((r) => [r.id, r.revision]),
  )
  return list.map((c) => ({ ...c, key: entryKey({ id: c.id, revision: revision.get(c.id) ?? 0 }) }))
}
