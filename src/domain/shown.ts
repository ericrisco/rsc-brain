// «Shown in a session» (spec learning-memory, vocabulary; plan §11.2.3), with its two uses and a rule for each:
//   - acceptable(): to ACCEPT a declaration or a rating — shown to the same account, in that brain, from 24 hours before
//     the session opened until it closed (or now). It covers the start hook's context asked with another key of the
//     same person (CA-C27), and Factory's context asked by its main key (the same service account).
//   - counted(): to COUNT «unused» and the usage rate — narrower on purpose: what was shown in retrievals attributed to
//     the session, plus the contexts the same account received with no session (trail.session_id IS NULL) from a key
//     of ordinary work in the 24 hours before it opened (H1). A service runs many runs at once: with the wide rule each
//     close would subtract what the others saw.

import type { Db } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import type { Via } from './trail.ts'

export const NOT_SHOWN = 'not shown in this session'

// An id that was refused is said back as the caller sent it, but redacted: it may be anything, even a secret, and the
// answer is kept for retries (pack rule 1; review round 2, G3).
export const refusedId = <T extends { id: string; status: string }>(o: T): T =>
  o.status === 'rejected' ? { ...o, id: redact(o.id).text } : o

export async function acceptable(
  db: Db,
  s: { brainId: string; accountId: string; openedAt: Date; closedAt: Date | null },
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db.query<{ item_id: string }>(
    `SELECT DISTINCT item_id FROM trail_items
      WHERE brain_id = $1 AND account_id = $2 AND shown AND item_id = ANY($3::text[])
        AND at >= $4::timestamptz - interval '24 hours' AND ($5::timestamptz IS NULL OR at <= $5)`,
    [s.brainId, s.accountId, ids, s.openedAt, s.closedAt],
  )
  return new Set(rows.map((r) => r.item_id))
}

export type CountedItem = { kind: 'entry' | 'page'; id: string; type: string; via: Via; origin: string }

export async function counted(db: Db, sessionId: string): Promise<CountedItem[]> {
  const rows = await db.query<{
    item_kind: string
    item_id: string
    item_type: string
    via: string
    origin: string
  }>(
    `WITH s AS (SELECT id, brain_id, account_id, opened_at FROM sessions WHERE id = $1),
     x AS (
       SELECT ti.item_kind, ti.item_id, ti.item_type, ti.via, ti.origin, ti.at, ti.trail_id, ti.position
         FROM trail_items ti JOIN s ON ti.session_id = s.id
        WHERE ti.shown
       UNION ALL
       SELECT ti.item_kind, ti.item_id, ti.item_type, ti.via, ti.origin, ti.at, ti.trail_id, ti.position
         FROM trail_items ti
         JOIN s ON ti.brain_id = s.brain_id AND ti.account_id = s.account_id
         JOIN trail t ON t.id = ti.trail_id
         LEFT JOIN credentials c ON c.id = t.credential_id
        WHERE ti.shown AND t.kind = 'context' AND t.session_id IS NULL AND coalesce(c.work, 'task') = 'task'
          AND ti.at >= s.opened_at - interval '24 hours' AND ti.at < s.opened_at)
     SELECT DISTINCT ON (item_id) item_kind, item_id, item_type, via, origin
       FROM x ORDER BY item_id, at, trail_id, position`,
    [sessionId],
  )
  return rows.map((r) => ({
    kind: r.item_kind as 'entry' | 'page',
    id: r.item_id,
    type: r.item_type,
    via: r.via as Via,
    origin: r.origin,
  }))
}

// A declaration, id by id (pure): what was not shown is rejected first, with one reason whether the id exists elsewhere
// or not (P4); then what the session wrote, and work that is not a task, give no evidence; the rest counts.
export function classifyDeclared(
  ids: string[],
  o: { acceptable: Set<string>; written: Set<string>; work: string },
): {
  counted: string[]
  noEvidence: { id: string; reason: string }[]
  rejected: { id: string; reason: typeof NOT_SHOWN }[]
} {
  const out = {
    counted: [] as string[],
    noEvidence: [] as { id: string; reason: string }[],
    rejected: [] as { id: string; reason: typeof NOT_SHOWN }[],
  }
  for (const id of [...new Set(ids)]) {
    if (!o.acceptable.has(id)) out.rejected.push({ id, reason: NOT_SHOWN })
    else if (o.written.has(id)) out.noEvidence.push({ id, reason: 'written in this session' })
    else if (o.work !== 'task') out.noEvidence.push({ id, reason: 'maintenance session' })
    else out.counted.push(id)
  }
  return out
}
