// The evidence register (spec learning-memory C2, plan §11.2.4): the one door every fact goes through. Each fact leaves a
// line in a register that is never edited (a trigger refuses it outside the purge), and the count of its item moves in
// the same transaction, so «for = 1 + Σ for» and «against = 1 + Σ against» hold for every item (CA-C14). Weights are exact
// decimals: two facts at once give the same in any order. Items are locked in the order of their ids (no deadlocks).
// recount() reads the register and says where a count, or a slot, parts from it; it fixes nothing (plan §11.0).
import type { Db, Row } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import type { Ctx } from './context.ts'
import { type SlotFact, type SlotState, slotStep } from './evidence-slot.ts'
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
}

const cents = (w: string | number) => Math.round(Number(w) * 100)
const money = (c: number) => (c / 100).toFixed(2)

// The day of an evidence key: the day its first session opened, in the installation's zone (H2). Every fact of a run
// lands on that day, so a run that crosses midnight is one day of one key.
async function keyDay(db: Db, ctx: Ctx, brainId: string, evidenceKey: string): Promise<string> {
  const r = await db.one<{ at: Date | null }>(
    'SELECT min(opened_at) AS at FROM sessions WHERE brain_id = $1 AND evidence_key = $2',
    [brainId, evidenceKey],
  )
  return dayIn(ctx.tz ?? 'UTC', r?.at ?? ctx.clock())
}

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
        f.session.evidenceKey,
        f.session.id,
        ctx.who.accountId,
        ctx.who.credential.id,
        day,
        l.note ?? null,
        f.cause,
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
  const item = await db.one(
    `SELECT id FROM ${f.kind === 'entry' ? 'entries' : 'pages'} WHERE id = $1 AND brain_id = $2 FOR UPDATE`,
    [f.itemId, f.brainId],
  )
  if (!item) return out('rejected', 'not found')
  // Using renews (spec B2, CA-B7): each accepted use of an entry, in ordinary work, moves its expiry to start now, even
  // when the day's slot adds nothing more. A date set by hand still wins (it is read first).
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
  const day = await keyDay(db, ctx, f.brainId, f.session.evidenceKey)

  if (f.fact === 'misleading') {
    const marked = await db.query(
      `INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ($1, $2, 'misleading', $3, $4)
       ON CONFLICT DO NOTHING RETURNING 1`,
      [f.session.evidenceKey, f.itemId, f.brainId, ctx.clock()],
    )
    if (marked.length === 0) return out('rejected', 'already rated in this session')
    // One misleading per account, item and day (clarify, autopilot).
    const today = await db.one(
      "SELECT 1 FROM evidence WHERE item_id = $1 AND account_id = $2 AND day = $3 AND fact = 'misleading'",
      [f.itemId, ctx.who.accountId, day],
    )
    if (today) return out('no_evidence', 'already counted today')
    const note = f.note == null ? null : redact(f.note).text.slice(0, 500)
    await writeLines(db, ctx, f, day, [
      { fact: 'misleading', side: 'against', weight: '1.00', error: true, note },
    ])
    return out('counted')
  }

  const lane = f.fact === 'reinforced' ? 'reinforce' : 'use'
  await db.query(
    `INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state)
     VALUES ($1, $2, $3, $4, $5, 'empty') ON CONFLICT DO NOTHING`,
    [ctx.who.accountId, f.itemId, day, lane, f.brainId],
  )
  const slot = (await db.one(
    'SELECT state, unused_line FROM evidence_slots WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = $4 FOR UPDATE',
    [ctx.who.accountId, f.itemId, day, lane],
  )) as Row

  if (lane === 'reinforce') {
    if (slot.state === 'done') return out('no_evidence', 'already counted today')
    await writeLines(db, ctx, f, day, [{ fact: 'reinforced', side: 'for', weight: '1.00' }])
    await db.query(
      "UPDATE evidence_slots SET state = 'done' WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'reinforce'",
      [ctx.who.accountId, f.itemId, day],
    )
    return out('counted')
  }

  const step = slotStep(slot.state as SlotState, f.fact as SlotFact)
  if (step.lines.length === 0) {
    await setSlot(
      db,
      ctx,
      f.itemId,
      day,
      step.state,
      slot.unused_line == null ? null : String(slot.unused_line),
    )
    return out('no_evidence', 'already counted today')
  }
  const lines: Line[] = step.lines.map((l) => ({
    ...l,
    ...(l.fact === 'unused_retracted'
      ? { retracts: slot.unused_line == null ? null : String(slot.unused_line) }
      : {}),
  }))
  const ids = await writeLines(db, ctx, f, day, lines)
  const unusedLine = step.state === 'unused' ? (ids[0] ?? null) : null
  await setSlot(db, ctx, f.itemId, day, step.state, unusedLine)
  return out('counted')
}

async function setSlot(
  db: Db,
  ctx: Ctx,
  itemId: string,
  day: string,
  state: string,
  unusedLine: string | null,
) {
  await db.query(
    "UPDATE evidence_slots SET state = $4, unused_line = $5 WHERE account_id = $1 AND item_id = $2 AND day = $3 AND lane = 'use'",
    [ctx.who.accountId, itemId, day, state, unusedLine],
  )
}

// Every fact of a request, inside the caller's transaction, items in the order of their ids. Refusals by policy come
// back with their reason; nothing is thrown for them.
export async function recordFacts(tx: Db, ctx: Ctx, facts: FactInput[]): Promise<FactOutcome[]> {
  const order = facts
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.itemId < b.f.itemId ? -1 : a.f.itemId > b.f.itemId ? 1 : a.i - b.i))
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
  // The slots of use: the net of their lines against their state.
  const slots = await db.query(
    `WITH n AS (
       SELECT account_id, item_id, day,
              coalesce(sum(weight) FILTER (WHERE side = 'for'), 0) AS f,
              coalesce(sum(weight) FILTER (WHERE side = 'against'), 0) AS a
         FROM evidence ${where ? `${where} AND` : 'WHERE'} fact IN ('used', 'useful', 'unused', 'unused_retracted')
        GROUP BY account_id, item_id, day)
     SELECT n.item_id, n.account_id, n.day::text AS day, n.f::text AS f, n.a::text AS a, s.state
       FROM n LEFT JOIN evidence_slots s
         ON s.account_id = n.account_id AND s.item_id = n.item_id AND s.day = n.day AND s.lane = 'use'
      -- A line with no slot is a slot «empty» (three-valued logic would hide it otherwise).
      WHERE NOT ((coalesce(s.state, 'empty') = 'used' AND n.f = 0.5 AND n.a = 0)
                 OR (coalesce(s.state, 'empty') = 'unused' AND n.f = 0 AND n.a = 0.25)
                 OR (coalesce(s.state, 'empty') = 'empty' AND n.f = 0 AND n.a = 0))
      ORDER BY n.item_id, n.account_id, n.day`,
    params,
  )
  for (const r of slots)
    out.push({
      itemId: String(r.item_id),
      field: 'slot:use',
      stored: `${r.state ?? 'empty'} ${r.account_id} ${r.day}`,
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
