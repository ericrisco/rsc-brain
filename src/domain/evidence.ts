// The evidence register (spec learning-memory C2, plan §11.2.4): the one door every fact goes through. Each fact leaves a
// line in a register that is never edited (a trigger refuses it outside the purge), and the count of its item moves in
// the same transaction, so «for = 1 + Σ for» and «against = 1 + Σ against» hold for every item (CA-C14). Weights are exact
// decimals: two facts at once give the same in any order. Items are locked pages first, then entries, each in the order of
// their ids (no deadlocks: wiki/turn.ts).
// The facts of a person (personUndid, takeBackErrors) come from the wiki, not from a session: they enter here too.
// recount() reads the register and says where a count, or a slot, parts from it; it fixes nothing (plan §11.0).
import { conflict } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import type { Ctx } from './context.ts'
import { UNUSED, USE } from './evidence-slot.ts'
import { dayIn, writtenBy } from './sessions.ts'
import { addedBy, type Before, beforeParams, citedAgain, samePlace } from './undone-sources.ts'

export type Fact = 'used' | 'useful' | 'unused' | 'misleading' | 'reinforced'
export type EvidenceSession = { id: string; evidenceKey: string; work: 'task' | 'compile' | 'sleep' }
export type FactInput = {
  brainId: string
  kind: 'entry' | 'page'
  itemId: string
  fact: Fact
  session: EvidenceSession
  note?: string
  // What caused it (close:<session>, save:<entry>:<rev>, rate:<key>:<item>…): the same fact with the same cause is one
  // line, so a retry inside the server adds nothing.
  cause: string
}
// What the agents said (SQL, on lines of the register), and not what a person said by undoing a change: whether agents say
// what they use is not known by that.
export const saidByAgents = (l: string) => `${l}.fact NOT IN ('person_error', 'person_error_retracted')`
export type FactOutcome = {
  itemId: string
  fact: Fact
  status: 'counted' | 'no_evidence' | 'rejected'
  reason?: string
}

type Line = {
  fact: string
  side: 'for' | 'against'
  weight: string
  error?: boolean
  note?: string | null
  retracts?: string | null
  // A retraction is written on the day and under the key of the line it takes back, so every slot and every guard
  // keeps its own net.
  day?: string
  evidenceKey?: string
  cause?: string
}

const cents = (w: string | number) => Math.round(Number(w) * 100)
const money = (c: number) => (c / 100).toFixed(2)

async function writeLines(db: Db, ctx: Ctx, f: FactInput, day: string, lines: Line[]): Promise<string[]> {
  const ids: string[] = []
  for (const l of lines) {
    const r = await db.one<{ id: string }>(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, session_id, account_id,
         credential_id, day, note, cause, retracts, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
      [
        f.brainId,
        f.kind,
        f.itemId,
        l.fact,
        l.side,
        l.weight,
        l.error ?? false,
        l.evidenceKey ?? f.session.evidenceKey,
        f.session.id,
        ctx.who.accountId,
        ctx.who.credential.id,
        l.day ?? day,
        l.note ?? null,
        l.cause ?? f.cause,
        l.retracts ?? null,
        ctx.clock(),
      ],
    )
    ids.push(String(r?.id))
  }
  const sum = (side: 'for' | 'against', error = false) =>
    money(
      lines.filter((l) => l.side === side && (!error || l.error)).reduce((s, l) => s + cents(l.weight), 0),
    )
  const uses = lines.filter((l) => (l.fact === 'used' || l.fact === 'useful') && cents(l.weight) > 0).length
  const marks = lines.filter((l) => l.fact === 'misleading').length
  await db.query(
    `UPDATE ${f.kind === 'entry' ? 'entries' : 'pages'}
        SET ev_for = ev_for + $2, ev_against = ev_against + $3, ev_against_error = ev_against_error + $4,
            ev_used = ev_used + $5, ev_misleading = ev_misleading + $6
      WHERE id = $1`,
    [f.itemId, sum('for'), sum('against'), sum('against', true), uses, marks],
  )
  return ids
}

// A note written before a purge may quote what it took away (as the comment of an undo: wiki/undo.ts).
export const purgedMeanwhile = () =>
  conflict(
    'purged_meanwhile',
    'Text was purged from this brain while your note waited; nothing was stored.',
    'Look at the item again if it is still there, write the note anew, and send it.',
  )

// The entries and pages a request is about to count on, locked all together before the first of them: pages first, then
// entries, each in the order of their ids, as everyone (wiki/turn.ts). Whoever only cites one of them does not wait.
// Answers those that are there: nothing is counted on what was purged.
export async function lockItems(db: Db, brainId: string, ids: Iterable<string>): Promise<Set<string>> {
  const all = [...new Set(ids)]
  const live = new Set<string>()
  if (all.length === 0) return live
  for (const from of ['pages WHERE', "entries WHERE state <> 'purged' AND"])
    for (const r of await db.query<{ id: string }>(
      `SELECT id FROM ${from} brain_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR NO KEY UPDATE`,
      [brainId, all],
    ))
      live.add(r.id)
  return live
}

type Slot = { state: string; unused_line: string | null }

// A slot (account, item, real day, lane) and a guard (evidence key, item, lane), both created empty and locked.
async function slotOf(db: Db, accountId: string, f: FactInput, day: string, lane: string): Promise<Slot> {
  await db.query(
    `INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state) VALUES ($1, $2, $3, $4, $5, 'empty')
     ON CONFLICT DO NOTHING`,
    [accountId, f.itemId, day, lane, f.brainId],
  )
  return (await db.one(
    'SELECT state, unused_line FROM evidence_slots WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = $4 FOR UPDATE',
    [accountId, f.itemId, day, lane],
  )) as Slot
}
async function guardOf(db: Db, f: FactInput, lane: string): Promise<Slot> {
  await db.query(
    `INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state) VALUES ($1, $2, $3, $4, 'empty')
     ON CONFLICT DO NOTHING`,
    [f.session.evidenceKey, f.itemId, lane, f.brainId],
  )
  return (await db.one(
    'SELECT state, unused_line FROM evidence_guards WHERE evidence_key = $1 AND item_id = $2 AND lane = $3 FOR UPDATE',
    [f.session.evidenceKey, f.itemId, lane],
  )) as Slot
}

async function one(db: Db, ctx: Ctx, f: FactInput): Promise<FactOutcome> {
  const out = (status: FactOutcome['status'], reason?: string): FactOutcome => ({
    itemId: f.itemId,
    fact: f.fact,
    status,
    ...(reason ? { reason } : {}),
  })
  // Compiling and Sleep read half the brain to tidy it, not to work with it (spec C2).
  if (f.session.work !== 'task') return out('no_evidence', 'maintenance session')
  const written = await writtenBy(db, ctx, { brainId: f.brainId, session: f.session, ids: [f.itemId] })
  if (written.size > 0) return out('no_evidence', 'written in this session')
  // The item's row, locked: facts on one item go one at a time.
  if (!(await lockItems(db, f.brainId, [f.itemId])).has(f.itemId)) return out('rejected', 'not found')
  const at = ctx.clock()
  // Using renews (spec B2, CA-B7): each accepted use of an entry, in ordinary work, moves its expiry to start now, even
  // when the caps add nothing more. A date set by hand still wins (it is read first).
  if (f.kind === 'entry' && (f.fact === 'used' || f.fact === 'useful'))
    await db.query('UPDATE entries SET lapse_from = greatest(lapse_from, $2) WHERE id = $1', [f.itemId, at])
  const done = await db.one('SELECT 1 FROM evidence WHERE item_id = $1 AND fact = $2 AND cause = $3', [
    f.itemId,
    f.fact,
    f.cause,
  ])
  if (done) return out('counted')
  // Two caps, both applied (review round 1, E1): one fact of use a day per account and item, on the real day of the fact
  // in the installation's zone; and one contribution per evidence key and item in all (a run counts once, across
  // midnight too). The day's cap answers first. A key stopped by it has given its fact all the same, the one the day
  // counts (its guard is «done», or «covered» by the «unused» of the day), so whichever of two keys comes first, that day
  // and the next ones end the same.
  const day = dayIn(ctx.tz ?? 'UTC', ctx.clock())
  const account = ctx.who.accountId

  if (f.fact === 'misleading') {
    const marked = await db.query(
      `INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ($1, $2, 'misleading', $3, $4)
       ON CONFLICT DO NOTHING RETURNING 1`,
      [f.session.evidenceKey, f.itemId, f.brainId, ctx.clock()],
    )
    if (marked.length === 0) return out('rejected', 'already rated in this session')
    const today = await db.one(
      "SELECT 1 FROM evidence WHERE item_id = $1 AND account_id = $2 AND day = $3 AND fact = 'misleading'",
      [f.itemId, account, day],
    )
    if (today) return out('no_evidence', TODAY)
    const note = f.note == null ? null : redact(f.note).text.slice(0, 500)
    await writeLines(db, ctx, f, day, [
      { fact: 'misleading', side: 'against', weight: '1.00', error: true, note },
    ])
    return out('counted')
  }

  if (f.fact === 'reinforced') {
    const slot = await slotOf(db, account, f, day, 'reinforce')
    const guard = await guardOf(db, f, 'reinforce')
    if (guard.state !== 'done')
      await db.query(
        "UPDATE evidence_guards SET state = 'done' WHERE evidence_key = $1 AND item_id = $2 AND lane = 'reinforce'",
        [f.session.evidenceKey, f.itemId],
      )
    if (slot.state === 'done') return out('no_evidence', TODAY)
    if (guard.state === 'done') return out('no_evidence', ONCE)
    await writeLines(db, ctx, f, day, [{ fact: 'reinforced', side: 'for', weight: '1.00' }])
    await db.query(
      "UPDATE evidence_slots SET state = 'done' WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'reinforce'",
      [account, f.itemId, day],
    )
    return out('counted')
  }

  const slot = await slotOf(db, account, f, day, 'use')
  const guard = await guardOf(db, f, 'use')
  // used or useful.
  const today = slot.state === 'used'
  const spent = guard.state === 'used' || guard.state === 'done'
  // When the last session that used it was opened, also when that adds nothing: after an undo, only the sessions opened
  // since count (candidates.ts), and not one that had read it before and says so when it closes. Of a run, the session of
  // that step. Every use is of a session (a rating with none goes to the open one, or that of the day); if it were
  // not there, the use would have no time, and not count after an undo.
  await db.query(
    `UPDATE evidence_guards SET used_at = greatest(used_at, (SELECT s.opened_at FROM sessions s WHERE s.id = $3))
      WHERE evidence_key = $1 AND item_id = $2 AND lane = 'use'`,
    [f.session.evidenceKey, f.itemId, f.session.id],
  )
  if (today && spent) return out('no_evidence', TODAY)
  // A key that gave its use on another day adds nothing more, but the account used it today, so today is not «unused»
  // either (the slot is «done»).
  const counts = !today && !spent
  const lines: Line[] = []
  // Retract the «unused» of this day's slot, and the one this key gave, or was covered by, on another day: what was used
  // is not unused.
  const retract = new Set<string>()
  for (const x of [slot, guard]) if (x.unused_line) retract.add(x.unused_line)
  for (const id of retract) {
    const l = (await db.one('SELECT day::text AS day, evidence_key, account_id FROM evidence WHERE id = $1', [
      id,
    ])) as Row
    lines.push({
      fact: 'unused_retracted',
      side: 'against',
      weight: `-${UNUSED}`,
      retracts: id,
      cause: `${f.cause}:retracts:${id}`,
      day: String(l.day),
      evidenceKey: String(l.evidence_key),
    })
  }
  if (counts) lines.push({ fact: f.fact, side: 'for', weight: USE })
  if (lines.length > 0) await writeLines(db, ctx, f, day, lines)
  for (const id of retract) {
    // The slot and the guards of the line taken back fall back: its slot empties, its keys are «retracted». A line is of
    // one account and one item, and they are looked for by them: no index knows them by their line.
    await db.query(
      `UPDATE evidence_slots SET state = 'empty', unused_line = NULL
        WHERE lane = 'use' AND account_id = $2 AND item_id = $3 AND unused_line = $1 AND day <> $4`,
      [id, account, f.itemId, day],
    )
    await db.query(
      `UPDATE evidence_guards SET state = 'retracted', unused_line = NULL
        WHERE lane = 'use' AND item_id = $3 AND unused_line = $1 AND evidence_key <> $2`,
      [id, f.session.evidenceKey, f.itemId],
    )
  }
  if (!today)
    await db.query(
      "UPDATE evidence_slots SET state = $4, unused_line = NULL WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'use'",
      [account, f.itemId, day, counts ? 'used' : 'done'],
    )
  if (!spent)
    await db.query(
      "UPDATE evidence_guards SET state = $3, unused_line = NULL WHERE evidence_key = $1 AND item_id = $2 AND lane = 'use'",
      [f.session.evidenceKey, f.itemId, counts ? 'used' : 'done'],
    )
  return counts ? out('counted') : out('no_evidence', today ? TODAY : ONCE)
}

const TODAY = 'already counted today'
const ONCE = 'already counted in this session'

// «Unused», for all the items a session was shown and did not use, together: a close may bring thousands, and it holds the
// turn of the wiki meanwhile (wiki/turn.ts), so what it sends does not grow with them. The rules are those of `one`, in
// the same order: maintenance, what the session wrote, what is gone, the same cause twice, the cap of the day (the slot),
// the cap of the evidence key (the guard). `facts`: of one session and one cause, in the order items are locked.
async function unusedOf(db: Db, ctx: Ctx, facts: FactInput[]): Promise<FactOutcome[]> {
  const { brainId, session, cause } = facts[0] as FactInput
  const why = new Map<string, [FactOutcome['status'], string?]>()
  const outcomes = () =>
    facts.map((f): FactOutcome => {
      const [status, reason] = why.get(f.itemId) ?? ['counted']
      return { itemId: f.itemId, fact: f.fact, status, ...(reason ? { reason } : {}) }
    })
  let left = [...new Map(facts.map((f) => [f.itemId, f.kind]))].map(([id, kind]) => ({ id, kind }))
  const ids = () => left.map((x) => x.id)
  // Those that go no further, and why; the rest stay.
  const settle = (no: (id: string) => [FactOutcome['status'], string?] | undefined) => {
    left = left.filter(({ id }) => {
      const x = no(id)
      if (x) why.set(id, x)
      return !x
    })
  }
  if (session.work !== 'task') settle(() => ['no_evidence', 'maintenance session'])
  if (left.length === 0) return outcomes()
  const idsOf = async (sql: string, params: unknown[]) =>
    new Set((await db.query<{ item_id: string }>(sql, params)).map((r) => r.item_id))
  const written = await writtenBy(db, ctx, { brainId, session, ids: ids() })
  settle((id) => (written.has(id) ? ['no_evidence', 'written in this session'] : undefined))
  const live = await lockItems(db, brainId, ids())
  settle((id) => (live.has(id) ? undefined : ['rejected', 'not found']))
  const done = await idsOf(
    "SELECT item_id FROM evidence WHERE item_id = ANY($1::text[]) AND fact = 'unused' AND cause = $2",
    [ids(), cause],
  )
  settle((id) => (done.has(id) ? ['counted'] : undefined))

  // Each item's slot of the day and its guard, created empty and locked (the items are locked already).
  const day = dayIn(ctx.tz ?? 'UTC', ctx.clock())
  const account = ctx.who.accountId
  await db.query(
    `INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state)
     SELECT $1, x, $2, 'use', $3, 'empty' FROM unnest($4::text[]) AS x ON CONFLICT DO NOTHING`,
    [account, day, brainId, ids()],
  )
  await db.query(
    `INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state)
     SELECT $1, x, 'use', $2, 'empty' FROM unnest($3::text[]) AS x ON CONFLICT DO NOTHING`,
    [session.evidenceKey, brainId, ids()],
  )
  const slots = await db.query<{ item_id: string; state: string; unused_line: string | null }>(
    `SELECT item_id, state, unused_line FROM evidence_slots
      WHERE account_id = $1 AND item_id = ANY($3::text[]) AND day = $2 AND lane = 'use' FOR UPDATE`,
    [account, day, ids()],
  )
  const taken = new Set(slots.filter((s) => s.state !== 'empty').map((s) => s.item_id))
  const once = await idsOf(
    `SELECT item_id FROM (SELECT item_id, state FROM evidence_guards
        WHERE evidence_key = $1 AND item_id = ANY($2::text[]) AND lane = 'use' FOR UPDATE) g
      WHERE state NOT IN ('empty', 'retracted')`,
    [session.evidenceKey, ids()],
  )
  // Those the «unused» another key gave today stands for: if one of them uses it later, that line is taken back.
  // Its line is the one just read, not looked for again: joining both tables could go through all of one for each of the
  // other.
  const given = slots.filter((s) => s.state === 'unused')
  if (given.length > 0)
    await db.query(
      `UPDATE evidence_guards g SET state = 'covered', unused_line = s.line
         FROM unnest($2::text[], $3::bigint[]) AS s(item, line)
        WHERE g.evidence_key = $1 AND g.item_id = s.item AND g.lane = 'use' AND g.state IN ('empty', 'retracted')`,
      [session.evidenceKey, given.map((s) => s.item_id), given.map((s) => s.unused_line)],
    )
  settle((id) => (taken.has(id) ? ['no_evidence', TODAY] : once.has(id) ? ['no_evidence', ONCE] : undefined))
  if (left.length === 0) return outcomes()

  // The lines, in the order of the items, with the slot and the guard that hold each; then the counts.
  await db.query(
    `WITH line AS (
       INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, session_id, account_id,
         credential_id, day, cause, at)
       SELECT $1, kind, id, 'unused', 'against', $2, $3, $4, $5, $6, $7, $8, $9
         FROM unnest($10::text[], $11::text[]) WITH ORDINALITY AS x(id, kind, o) ORDER BY o
       RETURNING id, item_id),
     slot AS (
       UPDATE evidence_slots s SET state = 'unused', unused_line = line.id FROM line
        WHERE s.account_id = $5 AND s.item_id = line.item_id AND s.day = $7 AND s.lane = 'use')
     UPDATE evidence_guards g SET state = 'unused', unused_line = line.id FROM line
      WHERE g.evidence_key = $3 AND g.item_id = line.item_id AND g.lane = 'use'`,
    [
      brainId,
      UNUSED,
      session.evidenceKey,
      session.id,
      account,
      ctx.who.credential.id,
      day,
      cause,
      ctx.clock(),
      ids(),
      left.map((x) => x.kind),
    ],
  )
  for (const [table, kind] of [
    ['pages', 'page'],
    ['entries', 'entry'],
  ])
    await db.query(`UPDATE ${table} SET ev_against = ev_against + $2 WHERE id = ANY($1::text[])`, [
      left.filter((x) => x.kind === kind).map((x) => x.id),
      UNUSED,
    ])
  return outcomes()
}

const together = (a: FactInput, b: FactInput) =>
  b.fact === 'unused' &&
  a.brainId === b.brainId &&
  a.cause === b.cause &&
  a.session.id === b.session.id &&
  a.session.evidenceKey === b.session.evidenceKey &&
  a.session.work === b.session.work

// Every fact of a request, inside the caller's transaction, items in the order they are locked. Refusals by policy come
// back with their reason; nothing is thrown for them.
export async function recordFacts(tx: Db, ctx: Ctx, facts: FactInput[]): Promise<FactOutcome[]> {
  const order = facts
    .map((f, i) => ({ f, i }))
    .sort((a, b) =>
      a.f.kind !== b.f.kind
        ? a.f.kind === 'page'
          ? -1
          : 1
        : a.f.itemId < b.f.itemId
          ? -1
          : a.f.itemId > b.f.itemId
            ? 1
            : a.i - b.i,
    )
  const out: FactOutcome[] = new Array(facts.length)
  for (let at = 0; at < order.length; ) {
    const { f, i } = order[at] as { f: FactInput; i: number }
    if (f.fact !== 'unused') {
      out[i] = await one(tx, ctx, f)
      at += 1
      continue
    }
    // The «unused» that follow it, of the same session and cause, go with it.
    let end = at + 1
    while (end < order.length && together(f, order[end]?.f as FactInput)) end += 1
    const run = order.slice(at, end)
    const did = await unusedOf(
      tx,
      ctx,
      run.map((x) => x.f),
    )
    for (const [k, x] of run.entries()) out[x.i] = did[k] as FactOutcome
    at = end
  }
  return out
}

// One that was taken back, as the change was there again, is said again when it is undone again with its Sleep.
// The error a person says by undoing a change of the wiki (spec C2, A2; CA-A15): 1 against, of error, for each entry the
// parts undone had added as a source of their pages. Once for each entry and change, however many pages cited it and
// however many times the change is undone by parts. The undo of an undo puts the change back, and says nothing of its
// sources. Known before the undo (`errorsOfUndo`), and written after it.
export type Undid = { id: string; part: number }[]
export async function errorsOfUndo(db: Db, u: { changeId: string; parts: number[] }): Promise<Undid> {
  return db.query<{ id: string; part: number }>(
    `SELECT a.id, min(a.part)::int AS part FROM ${addedBy} a
      WHERE NOT EXISTS (SELECT 1 FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.id = $1 AND l.kind = 'undo')
        AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.item_id = a.id AND e.fact = 'person_error'
                           AND starts_with(e.cause, $3) AND NOT ${takenBack('e')})
      GROUP BY a.id`,
    [u.changeId, u.parts, causeOf(u.changeId)],
  )
}
export async function personUndid(
  db: Db,
  ctx: Ctx,
  u: { brainId: string; changeId: string },
  rows: Undid,
): Promise<void> {
  const live = await lockItems(
    db,
    u.brainId,
    rows.map((r) => r.id),
  )
  const all = rows.filter((r) => live.has(r.id))
  if (all.length === 0) return
  await db.query(
    `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, credential_id,
       day, cause, at)
     SELECT $1, 'entry', x.id, 'person_error', 'against', 1, true, $2, $3, $4, $5,
            $6 || x.part || (SELECT CASE WHEN count(*) > 0 THEN ':' || count(*) + 1 ELSE '' END FROM evidence e
                              WHERE e.item_id = x.id AND e.fact = 'person_error' AND starts_with(e.cause, $6)), $7
       FROM unnest($8::text[], $9::int[]) AS x(id, part) ORDER BY x.id`,
    [
      u.brainId,
      `change:${u.changeId}`,
      ctx.who.accountId,
      ctx.who.credential.id,
      dayIn(ctx.tz ?? 'UTC', ctx.clock()),
      causeOf(u.changeId),
      ctx.clock(),
      all.map((r) => r.id),
      all.map((r) => r.part),
    ],
  )
  await db.query(
    `UPDATE entries SET ev_against = ev_against + 1, ev_against_error = ev_against_error + 1 WHERE id = ANY($1::text[])`,
    [all.map((r) => r.id)],
  )
}
const causeOf = (changeId: string) => `undo:${changeId}:`
const takenBack = (e: string) => `EXISTS (SELECT 1 FROM evidence t WHERE t.retracts = ${e}.id)`

// A person brought back what they undid (CA-A15): a page, or one at its address, cites again by their hand an entry that
// the undone change had added there, so what the undo said of it is taken back. `before`: the pages they wrote and the
// revision each was at.
type TakenBack = { id: string; item_id: string }
export const errorsBroughtBack = (db: Db, brainId: string, before: Before): Promise<TakenBack[]> =>
  db.query<TakenBack>(
    `SELECT DISTINCT l.id, l.item_id FROM ${citedAgain('$2', '$3')}
       JOIN evidence l ON l.brain_id = $1 AND l.item_id = s.entry_id AND l.fact = 'person_error' AND NOT ${takenBack('l')}
       JOIN wiki_change_parts x ON x.change_id = split_part(l.cause, ':', 2) AND x.undone_by_person
        AND x.sources_added ? s.entry_id AND ${samePlace}`,
    [brainId, ...beforeParams(before)],
  )
// The caller has locked their entries.
export async function takeBackErrors(db: Db, ctx: Ctx, rows: TakenBack[]): Promise<void> {
  if (rows.length === 0) return
  // On the day and under the key of the line it takes back, as every retraction.
  await db.query(
    `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, credential_id,
       day, cause, retracts, at)
     SELECT brain_id, item_kind, item_id, 'person_error_retracted', side, -weight, true, evidence_key, $2, $3, day,
            cause || ':retracts:' || id, id, $4
       FROM evidence WHERE id = ANY($1::bigint[]) ORDER BY id`,
    [rows.map((r) => r.id), ctx.who.accountId, ctx.who.credential.id, ctx.clock()],
  )
  await db.query(
    `UPDATE entries e SET ev_against = e.ev_against - x.n, ev_against_error = e.ev_against_error - x.n
       FROM (SELECT i AS id, count(*) AS n FROM unnest($1::text[]) i GROUP BY i) x WHERE e.id = x.id`,
    [rows.map((r) => r.item_id)],
  )
}

export type Difference = { itemId: string; field: string; stored: string; ledger: string }

// Recounts from the register and says what differs; changes nothing (plan §11.0, «detect, not repair»). Per item: the
// five counts. Per slot (H3): the net of its use lines is 0, +0.5 for or +0.25 against and matches its state; at most
// one reinforcement and one misleading per account, item and day.
export async function recount(db: Db, brainId?: string): Promise<Difference[]> {
  const where = brainId ? 'WHERE brain_id = $1' : ''
  const params = brainId ? [brainId] : []
  const items = await db.query(
    `WITH l AS (
       SELECT item_id,
              sum(weight) FILTER (WHERE side = 'for') AS f,
              sum(weight) FILTER (WHERE side = 'against') AS a,
              sum(weight) FILTER (WHERE side = 'against' AND error) AS e,
              count(*) FILTER (WHERE fact IN ('used', 'useful') AND weight > 0) AS u,
              count(*) FILTER (WHERE fact = 'misleading') AS m
         FROM evidence ${where} GROUP BY item_id),
     i AS (SELECT id, ev_for, ev_against, ev_against_error, ev_used, ev_misleading FROM entries ${where}
           UNION ALL SELECT id, ev_for, ev_against, ev_against_error, ev_used, ev_misleading FROM pages ${where})
     SELECT i.id,
            i.ev_for::text AS s_for, (1 + coalesce(l.f, 0))::numeric(12,2)::text AS l_for,
            i.ev_against::text AS s_against, (1 + coalesce(l.a, 0))::numeric(12,2)::text AS l_against,
            i.ev_against_error::text AS s_error, (1 + coalesce(l.e, 0))::numeric(12,2)::text AS l_error,
            i.ev_used::text AS s_used, coalesce(l.u, 0)::text AS l_used,
            i.ev_misleading::text AS s_mis, coalesce(l.m, 0)::text AS l_mis
       FROM i LEFT JOIN l ON l.item_id = i.id
      ORDER BY i.id`,
    params,
  )
  const out: Difference[] = []
  for (const r of items) {
    for (const [field, s, l] of [
      ['ev_for', r.s_for, r.l_for],
      ['ev_against', r.s_against, r.l_against],
      ['ev_against_error', r.s_error, r.l_error],
      ['ev_used', r.s_used, r.l_used],
      ['ev_misleading', r.s_mis, r.l_mis],
    ] as const)
      if (s !== l) out.push({ itemId: String(r.id), field, stored: String(s), ledger: String(l) })
  }
  // The slots of use and the guards of evidence keys (H3, review round 1 E5): from both sides, so a slot or a guard with
  // no line, and lines with no slot or guard, are seen. Each net is 0, +0.5 for or +0.25 against and matches its state.
  const and = where ? `${where} AND` : 'WHERE'
  const ok = (state: string) => `((${state} = 'used' AND coalesce(n.f, 0) = 0.5 AND coalesce(n.a, 0) = 0)
       OR (${state} = 'unused' AND coalesce(n.f, 0) = 0 AND coalesce(n.a, 0) = 0.25)
       OR (${state} IN ('empty', 'retracted', 'covered', 'done') AND coalesce(n.f, 0) = 0 AND coalesce(n.a, 0) = 0))`
  const USE_FACTS = "fact IN ('used', 'useful', 'unused', 'unused_retracted')"
  const slots = await db.query(
    `WITH n AS (
       SELECT account_id, item_id, day, sum(weight) FILTER (WHERE side = 'for') AS f,
              sum(weight) FILTER (WHERE side = 'against') AS a
         FROM evidence ${and} ${USE_FACTS} GROUP BY account_id, item_id, day),
     s AS (SELECT * FROM evidence_slots ${and} lane = 'use')
     SELECT coalesce(n.item_id, s.item_id) AS item_id, coalesce(n.account_id, s.account_id) AS account_id,
            coalesce(n.day, s.day)::text AS day, coalesce(n.f, 0)::text AS f, coalesce(n.a, 0)::text AS a, s.state
       FROM n FULL JOIN s ON s.account_id = n.account_id AND s.item_id = n.item_id AND s.day = n.day
      WHERE NOT ${ok("coalesce(s.state, 'empty')")}
      ORDER BY 1, 2, 3`,
    params,
  )
  for (const r of slots)
    out.push({
      itemId: String(r.item_id),
      field: 'slot:use',
      stored: `${r.state ?? 'none'} ${r.account_id} ${r.day}`,
      ledger: `for ${r.f} against ${r.a}`,
    })
  const guards = await db.query(
    `WITH n AS (
       SELECT evidence_key, item_id, sum(weight) FILTER (WHERE side = 'for') AS f,
              sum(weight) FILTER (WHERE side = 'against') AS a
         FROM evidence ${and} ${USE_FACTS} GROUP BY evidence_key, item_id),
     g AS (SELECT * FROM evidence_guards ${and} lane = 'use')
     SELECT coalesce(n.item_id, g.item_id) AS item_id, coalesce(n.evidence_key, g.evidence_key) AS key,
            coalesce(n.f, 0)::text AS f, coalesce(n.a, 0)::text AS a, g.state
       FROM n FULL JOIN g ON g.evidence_key = n.evidence_key AND g.item_id = n.item_id
      WHERE NOT ${ok("coalesce(g.state, 'empty')")}
      ORDER BY 1, 2`,
    params,
  )
  for (const r of guards)
    out.push({
      itemId: String(r.item_id),
      field: 'guard:use',
      stored: `${r.state ?? 'none'} ${r.key}`,
      ledger: `for ${r.f} against ${r.a}`,
    })
  const twice = await db.query(
    `SELECT item_id, account_id, day::text AS day, fact, count(*)::text AS n
       FROM evidence ${where ? `${where} AND` : 'WHERE'} fact IN ('reinforced', 'misleading')
      GROUP BY item_id, account_id, day, fact HAVING count(*) > 1 ORDER BY item_id, fact`,
    params,
  )
  for (const r of twice)
    out.push({ itemId: String(r.item_id), field: `daily:${r.fact}`, stored: String(r.n), ledger: '1' })
  return out
}
