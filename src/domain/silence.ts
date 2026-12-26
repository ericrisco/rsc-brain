// The silence notice (spec learning-memory E, CA-E4; plan §11.2.9): a brain where sessions of ordinary work kept closing
// for 7 days and not one brought a fact of evidence is not learning from use (agents close without saying what they
// used). Each of its curators gets a notice, at most once a week, never in the first 7 days after the memory of use was
// switched on. Run by the maintenance sweep.
import type { Clock } from '../core/clock.ts'
import type { Db } from '../db/db.ts'
import { type Outbox, sendAll } from '../mail/mail.ts'
import { saidByAgents } from './evidence.ts'
import { curatorsOf, notify } from './notices.ts'

export async function warnSilence(db: Db, clock: Clock, outbox: Outbox | undefined): Promise<number> {
  const now = clock()
  const brains = await db.query<{ id: string; slug: string }>(
    `SELECT b.id, b.slug FROM brains b
      WHERE b.status = 'active'
        -- 7 days since the memory of use was switched on, and since the brain itself was made (review round 3, H-1).
        AND greatest((SELECT memory_since FROM installation WHERE id = 1), b.created_at) <= $1::timestamptz - interval '7 days'
        AND EXISTS (SELECT 1 FROM sessions s WHERE s.brain_id = b.id AND s.work = 'task' AND s.status <> 'open'
                     AND s.closed_at > $1::timestamptz - interval '7 days')
        AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.brain_id = b.id AND e.at > $1::timestamptz - interval '7 days'
                         AND ${saidByAgents('e')})
      ORDER BY b.id`,
    [now],
  )
  let warned = 0
  for (const b of brains) {
    // Marked first, and only when the last notice is a week old: two sweeps at once send it once. The mark and the
    // notices are one: if they cannot be stored, the next sweep tries again. The mails go once that is saved.
    const letters = await db.tx(async (tx) => {
      const marked = await tx.query(
        `INSERT INTO memory_alerts (brain_id, silence_at) VALUES ($1, $2)
       ON CONFLICT (brain_id) DO UPDATE SET silence_at = EXCLUDED.silence_at
        WHERE memory_alerts.silence_at IS NULL OR memory_alerts.silence_at <= $2::timestamptz - interval '7 days'
       RETURNING 1`,
        [b.id, now],
      )
      if (marked.length === 0) return null
      return notify(tx, clock, await curatorsOf(tx, b.id), {
        kind: 'memory_silence',
        brainId: b.id,
        subject: `rsc-brain: agents in "${b.slug}" have not said what they used for a week`,
        text: `Sessions in "${b.slug}" kept closing for 7 days, and none said what it used or what misled it, so the brain cannot learn what helps. Check that your agents close with the lists: /b/${b.slug}/memory`,
      })
    })
    if (letters === null) continue
    warned += 1
    await sendAll(db, clock, outbox, letters)
  }
  return warned
}
