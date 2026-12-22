// The evidence register (spec learning-memory C2, plan §11.2.4): the one door every fact goes through. Each fact leaves a
// line in a register that is never edited (a trigger refuses it outside the purge), and the count of its item moves in
// the same transaction, so «for = 1 + Σ for» and «against = 1 + Σ against» hold for every item (CA-C14). Weights are exact
// decimals: two facts at once give the same in any order. Items are locked pages first, then entries, each in the order of
// their ids (no deadlocks: wiki/turn.ts).
// recount() reads the register and says where a count, or a slot, parts from it; it fixes nothing (plan §11.0).
import { conflict } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import type { Ctx } from './context.ts'
import { UNUSED, USE } from './evidence-slot.ts'
import { dayIn } from './sessions.ts'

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
  const written = await db.one(
    'SELECT 1 FROM session_writes WHERE brain_id = $1 AND evidence_key = $2 AND item_id = $3',
    [f.brainId, f.session.evidenceKey, f.itemId],
  )
  if (written) return out('no_evidence', 'written in this session')
  // The item's row, locked: facts on one item go one at a time.
  if (!(await lockItems(db, f.brainId, [f.itemId])).has(f.itemId)) return out('rejected', 'not found')
  // Using renews (spec B2, CA-B7): each accepted use of an entry, in ordinary work, moves its expiry to start now, even
  // when the caps add nothing more. A date set by hand still wins (it is read first).
  if (f.kind === 'entry' && (f.fact === 'used' || f.fact === 'useful'))
    await db.query('UPDATE entries SET lapse_from = greatest(lapse_from, $2) WHERE id = $1', [
      f.itemId,
      ctx.clock(),
    ])
  const done = await db.one('SELECT 1 FROM evidence WHERE item_id = $1 AND fact = $2 AND cause = $3', [
    f.itemId,
    f.fact,
    f.cause,
  ])
  if (done) return out('counted')
  // Two caps, both applied (review round 1, E1): one fact of use a day per account and item, on the real day of the fact
  // in the installation's zone; and one contribution per evidence key and item in all (a run counts once, across
  // midnight too). The day's cap answers first.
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
    if (slot.state === 'done') return out('no_evidence', TODAY)
    const guard = await guardOf(db, f, 'reinforce')
    if (guard.state === 'done') return out('no_evidence', ONCE)
    await writeLines(db, ctx, f, day, [{ fact: 'reinforced', side: 'for', weight: '1.00' }])
    await db.query(
      "UPDATE evidence_slots SET state = 'done' WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'reinforce'",
      [account, f.itemId, day],
    )
    await db.query(
      "UPDATE evidence_guards SET state = 'done' WHERE evidence_key = $1 AND item_id = $2 AND lane = 'reinforce'",
      [f.session.evidenceKey, f.itemId],
    )
    return out('counted')
  }

  const slot = await slotOf(db, account, f, day, 'use')
  const guard = await guardOf(db, f, 'use')
  if (f.fact === 'unused') {
    if (slot.state !== 'empty') return out('no_evidence', TODAY)
    if (guard.state !== 'empty' && guard.state !== 'retracted') return out('no_evidence', ONCE)
    const [line] = await writeLines(db, ctx, f, day, [{ fact: 'unused', side: 'against', weight: UNUSED }])
    await setSlot(db, account, f.itemId, day, 'unused', line ?? null)
    await setGuard(db, f.session.evidenceKey, f.itemId, 'unused', line ?? null)
    return out('counted')
  }
  // used or useful.
  if (slot.state === 'used') return out('no_evidence', TODAY)
  if (guard.state === 'used') return out('no_evidence', ONCE)
  const lines: Line[] = []
  // Retract the «unused» of this day's slot, and the one this key gave on another day: what was used is not unused.
  const retract = new Set<string>()
  if (slot.state === 'unused' && slot.unused_line) retract.add(slot.unused_line)
  if (guard.state === 'unused' && guard.unused_line) retract.add(guard.unused_line)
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
  lines.push({ fact: f.fact, side: 'for', weight: USE })
  await writeLines(db, ctx, f, day, lines)
  for (const id of retract) {
    // The slot and the guard of the line taken back fall back: its slot empties, its key is «retracted».
    await db.query(
      `UPDATE evidence_slots SET state = 'empty', unused_line = NULL
        WHERE lane = 'use' AND unused_line = $1 AND NOT (account_id = $2 AND item_id = $3 AND day = $4)`,
      [id, account, f.itemId, day],
    )
    await db.query(
      `UPDATE evidence_guards SET state = 'retracted', unused_line = NULL
        WHERE lane = 'use' AND unused_line = $1 AND evidence_key <> $2`,
      [id, f.session.evidenceKey],
    )
  }
  await setSlot(db, account, f.itemId, day, 'used', null)
  await setGuard(db, f.session.evidenceKey, f.itemId, 'used', null)
  return out('counted')
}

const TODAY = 'already counted today'
const ONCE = 'already counted in this session'

async function setSlot(
  db: Db,
  accountId: string,
  itemId: string,
  day: string,
  state: string,
  line: string | null,
) {
  await db.query(
    "UPDATE evidence_slots SET state = $4, unused_line = $5 WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'use'",
    [accountId, itemId, day, state, line],
  )
}
async function setGuard(db: Db, key: string, itemId: string, state: string, line: string | null) {
  await db.query(
    "UPDATE evidence_guards SET state = $3, unused_line = $4 WHERE evidence_key = $1 AND item_id = $2 AND lane = 'use'",
    [key, itemId, state, line],
  )
}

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
  for (const { f, i } of order) out[i] = await one(tx, ctx, f)
  return out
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
       OR (${state} IN ('empty', 'retracted') AND coalesce(n.f, 0) = 0 AND coalesce(n.a, 0) = 0))`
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
