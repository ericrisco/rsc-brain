// The close of a session with its declaration (spec learning-memory B3, C2, plan §11.2.7): what it used and what misled
// it go through the one door of the evidence; «unused» goes to what the session was counted as shown (H1) and neither
// used, nor rated, nor written by it, only when the close brings "used"; then the snapshot Memory health reads.
import type { Db, Row } from '../db/db.ts'
import type { Ctx } from './context.ts'
import { type FactOutcome, recordFacts } from './evidence.ts'
import type { Work } from './keys.ts'
import { dayIn } from './sessions.ts'
import { acceptable, type CountedItem, classifyDeclared, NOT_SHOWN, refusedId } from './shown.ts'

export type ItemOutcome = { id: string; status: 'counted' | 'no_evidence' | 'rejected'; reason?: string }

const outcomeOf = (id: string, o: FactOutcome | undefined, fallback: ItemOutcome): ItemOutcome =>
  o ? { id, status: o.status, ...(o.reason ? { reason: o.reason } : {}) } : fallback

// `rated`: to rate them, which what was forgotten since no longer is (as rate.ts says).
async function kindsOf(
  db: Db,
  brainId: string,
  ids: string[],
  o: { rated?: boolean } = {},
): Promise<Map<string, 'entry' | 'page'>> {
  const rows = await db.query<{ id: string; kind: 'entry' | 'page' }>(
    `SELECT id, 'entry' AS kind FROM entries WHERE brain_id = $1 AND id = ANY($2::text[]) AND state ${o.rated ? "= 'active'" : "<> 'purged'"}
     UNION ALL SELECT id, 'page' FROM pages WHERE brain_id = $1 AND id = ANY($2::text[])`,
    [brainId, ids],
  )
  return new Map(rows.map((r) => [r.id, r.kind]))
}

// The Monday of the week a day falls in (ISO weeks), as a date.
export function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10)
}

export async function declareAtClose(
  ctx: Ctx,
  db: Db,
  s: Row,
  // `shown`: what the session was counted as shown, locked with what it declares.
  o: { used?: string[]; misleading?: { id: string; note?: string }[]; shown: CountedItem[] },
): Promise<{ used: ItemOutcome[]; misleading: ItemOutcome[]; unused: number }> {
  const brainId = String(s.brain_id)
  const session = { id: String(s.id), evidenceKey: String(s.evidence_key), work: s.work as Work }
  const window = {
    brainId,
    accountId: ctx.who.accountId,
    openedAt: s.opened_at as Date,
    closedAt: null,
  }
  const written = async (ids: string[]) =>
    new Set(
      (
        await db.query<{ item_id: string }>(
          'SELECT item_id FROM session_writes WHERE brain_id = $1 AND evidence_key = $2 AND item_id = ANY($3::text[])',
          [brainId, session.evidenceKey, ids],
        )
      ).map((r) => r.item_id),
    )
  const cause = `close:${session.id}`

  // What it used.
  const usedIds = [...new Set(o.used ?? [])]
  const shownUsed = await acceptable(db, window, usedIds)
  const c = classifyDeclared(usedIds, {
    acceptable: shownUsed,
    written: await written(usedIds),
    work: session.work,
  })
  const kinds = await kindsOf(db, brainId, c.counted)
  const usedOut = await recordFacts(
    db,
    ctx,
    c.counted
      .filter((id) => kinds.has(id))
      .map((id) => ({
        brainId,
        kind: kinds.get(id) as 'entry' | 'page',
        itemId: id,
        fact: 'used' as const,
        session,
        cause,
      })),
  )
  const byUsed = new Map(usedOut.map((x) => [x.itemId, x]))
  const reasons = new Map<string, ItemOutcome>([
    ...c.rejected.map((x): [string, ItemOutcome] => [
      x.id,
      { id: x.id, status: 'rejected', reason: x.reason },
    ]),
    ...c.noEvidence.map((x): [string, ItemOutcome] => [
      x.id,
      { id: x.id, status: 'no_evidence', reason: x.reason },
    ]),
  ])
  const used = usedIds.map((id) =>
    outcomeOf(id, byUsed.get(id), reasons.get(id) ?? { id, status: 'rejected', reason: NOT_SHOWN }),
  )

  // What misled it: a note first (CA-C20), then shown, then once per key (in recordFacts).
  const misleading: ItemOutcome[] = []
  const marks = o.misleading ?? []
  const shownMis = await acceptable(
    db,
    window,
    marks.map((m) => m.id),
  )
  const misKinds = await kindsOf(
    db,
    brainId,
    marks.map((m) => m.id),
    { rated: true },
  )
  for (const m of marks) {
    if (!m.note?.trim()) misleading.push({ id: m.id, status: 'rejected', reason: 'a note is required' })
    else if (!shownMis.has(m.id) || !misKinds.has(m.id))
      misleading.push({ id: m.id, status: 'rejected', reason: NOT_SHOWN })
    else if (
      // One rating per session and item, by mem_rate or here, whatever the verdict (review round 2, G2; CA-C11).
      (
        await db.query(
          `INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ($1, $2, 'rated', $3, $4)
           ON CONFLICT DO NOTHING RETURNING 1`,
          [session.evidenceKey, m.id, brainId, ctx.clock()],
        )
      ).length === 0
    )
      misleading.push({ id: m.id, status: 'rejected', reason: 'already rated in this session' })
    else {
      const [x] = await recordFacts(db, ctx, [
        {
          brainId,
          kind: misKinds.get(m.id) as 'entry' | 'page',
          itemId: m.id,
          fact: 'misleading',
          session,
          note: m.note,
          cause: `${cause}:misleading`,
        },
      ])
      misleading.push(outcomeOf(m.id, x, { id: m.id, status: 'rejected', reason: NOT_SHOWN }))
    }
  }

  // Unused: only with a declaration (even empty), to what it was counted as shown, minus what it used (declared now or
  // when saving in this session), rated or marked, or wrote (CA-C4, C5, C26).
  let unused = 0
  if (o.used !== undefined) {
    const { shown } = o
    const declaredAtSave = await usedAtSave(db, session.id)
    const marked = new Set(
      (
        await db.query<{ item_id: string }>('SELECT item_id FROM session_marks WHERE evidence_key = $1', [
          session.evidenceKey,
        ])
      ).map((r) => r.item_id),
    )
    const mine = await written(shown.map((x) => x.id))
    const left = shown.filter(
      (x) => !usedIds.includes(x.id) && !declaredAtSave.has(x.id) && !marked.has(x.id) && !mine.has(x.id),
    )
    unused = left.length
    await recordFacts(
      db,
      ctx,
      left.map((x) => ({ brainId, kind: x.kind, itemId: x.id, fact: 'unused' as const, session, cause })),
    )
  }
  return { used: used.map(refusedId), misleading: misleading.map(refusedId), unused }
}

// What the session declared used when saving entries in it (spec C4).
async function usedAtSave(db: Db, sessionId: string): Promise<Set<string>> {
  const rows = await db.query<{ id: string }>(
    'SELECT DISTINCT unnest(used) AS id FROM entry_declarations WHERE session_id = $1',
    [sessionId],
  )
  return new Set(rows.map((r) => r.id))
}

// The snapshot of a declared close (spec E, plan §11.2.8): one row per item the session was counted as shown and did
// not write, with its type, the way of the first time, its origin, and whether it was used (declared, at close or when
// saving, or rated useful).
export async function snapshot(
  ctx: Ctx,
  db: Db,
  s: Row,
  shown: CountedItem[],
  usedNow: string[],
  closedAt: Date,
): Promise<void> {
  if (shown.length === 0) return
  const written = new Set(
    (
      await db.query<{ item_id: string }>(
        'SELECT item_id FROM session_writes WHERE brain_id = $1 AND evidence_key = $2',
        [s.brain_id, s.evidence_key],
      )
    ).map((r) => r.item_id),
  )
  const atSave = await usedAtSave(db, String(s.id))
  const marks = await db.query<{ item_id: string; mark: string }>(
    'SELECT item_id, mark FROM session_marks WHERE evidence_key = $1',
    [s.evidence_key],
  )
  const misled = new Set(marks.filter((m) => m.mark === 'misleading').map((m) => m.item_id))
  // Rated useful (a rating that is not a misleading mark), or repeated by the session (G6).
  const useful = new Set(
    marks
      .filter((m) => (m.mark === 'rated' && !misled.has(m.item_id)) || m.mark === 'reinforced')
      .map((m) => m.item_id),
  )
  const week = weekOf(dayIn(ctx.tz ?? 'UTC', closedAt))
  const kept = shown.filter((x) => !written.has(x.id))
  await db.query(
    `INSERT INTO session_items (session_id, item_id, brain_id, item_kind, item_type, via, origin, used, closed_at, week)
     SELECT $1, x.id, $2, x.kind, x.type, x.via, x.origin, x.used, $3, $4
       FROM unnest($5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::boolean[])
         AS x(id, kind, type, via, origin, used)
     ON CONFLICT DO NOTHING`,
    [
      s.id,
      s.brain_id,
      closedAt,
      week,
      kept.map((x) => x.id),
      kept.map((x) => x.kind),
      kept.map((x) => x.type),
      kept.map((x) => x.via),
      kept.map((x) => x.origin),
      kept.map((x) => usedNow.includes(x.id) || atSave.has(x.id) || useful.has(x.id)),
    ],
  )
}
