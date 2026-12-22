// Rating an item as useful or misleading (spec learning-memory C5, C2, R4; plan §11.2.6): a contributor or more rates
// what its session was shown. Checked in this order: a note for «misleading» (CA-C20), then shown (CA-C12, one answer
// whether the item exists or not), then once per evidence key and item (CA-C11). «Useful» is the fact «used»: the same
// slot, so used and useful in one session add 0.5 once (CA-C21), and a rated item is not «unused» at close (CA-C26).
import { createHash } from 'node:crypto'
import { AppError, conflict, invalid } from '../core/errors.ts'
import { redact } from '../privacy/redact.ts'
import { allow, type Ctx, inBrain } from './context.ts'
import { lockItems, purgedMeanwhile, recordFacts } from './evidence.ts'
import { evidenceSessionOf, touch } from './sessions.ts'
import { acceptable, NOT_SHOWN } from './shown.ts'
import { sharedTurn } from './wiki/turn.ts'

export type Verdict = 'useful' | 'misleading'
export type RateInput = {
  item: string
  verdict: Verdict
  note?: string
  session?: string
  requestKey?: string
}
export type Rated = { rated: true; item: string; verdict: Verdict; evidence: string }

const ALREADY = 'already rated in this session'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const alreadyRated = () =>
  conflict(
    'already_rated',
    ALREADY,
    'Each item is rated once per session; open a new session to rate it again.',
  )

export async function rate(ctx: Ctx, slug: string, input: RateInput): Promise<Rated> {
  if (input.verdict !== 'useful' && input.verdict !== 'misleading')
    throw invalid('"verdict" is useful or misleading.', 'Send {"item": "…", "verdict": "useful"}.')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const note = input.note?.trim() ? redact(input.note).text.slice(0, 500) : undefined
    // It counts on a page or an entry, so it shares the turn of the wiki; nobody waits to be told no (wiki/turn.ts).
    const { brain, purged } = await sharedTurn(
      c,
      async (lock) => {
        const at = await inBrain(c, { slug }, lock ? 'share' : null)
        await allow(c, 'journal.write', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
        if (input.verdict === 'misleading' && !note)
          throw new AppError(
            400,
            'note_required',
            'a note is required',
            'Say in a note why it misled you, then rate it again.',
          )
        return at
      },
      { notes: note !== undefined },
    )

    // Same key, same request: the same answer (only the key's hash is kept, as when saving).
    let keyHash: string | null = null
    let requestHash: string | null = null
    if (input.requestKey !== undefined) {
      if (!input.requestKey.trim() || input.requestKey.length > 200)
        throw invalid(
          'A request key has 1 to 200 characters.',
          'Use a fresh random id per request, e.g. a UUID.',
        )
      keyHash = sha(input.requestKey)
      requestHash = sha(
        JSON.stringify(['rate', brain.id, input.item, input.verdict, note ?? null, input.session ?? null]),
      )
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${ctx.who.credential.id}:${keyHash}`,
      ])
      const seen = await db.one<{ request_hash: string; receipt: Rated }>(
        'SELECT request_hash, receipt FROM request_keys WHERE credential_id = $1 AND key = $2',
        [ctx.who.credential.id, keyHash],
      )
      if (seen) {
        if (seen.request_hash === requestHash) return answer(seen.receipt)
        throw conflict(
          'request_key_reused',
          'This request key was already used for a different request.',
          'Use a new request key for a new rating; reuse a key only to retry the very same request.',
        )
      }
    }

    if (purged) throw purgedMeanwhile()
    const s = await evidenceSessionOf(db, c, brain.id, input.session)
    const there = await lockItems(db, brain.id, [input.item])
    // What was forgotten since answers as what was purged: nobody learns which of the two an id is.
    const kind = await db.one<{ kind: 'entry' | 'page' }>(
      `SELECT 'entry' AS kind FROM entries WHERE brain_id = $1 AND id = $2 AND state = 'active'
       UNION ALL SELECT 'page' FROM pages WHERE brain_id = $1 AND id = $2`,
      [brain.id, input.item],
    )
    const shown = await acceptable(
      db,
      { brainId: brain.id, accountId: ctx.who.accountId, openedAt: s.openedAt, closedAt: s.closedAt },
      [input.item],
    )
    if (!kind || !there.has(input.item) || !shown.has(input.item))
      throw new AppError(
        400,
        'not_shown',
        NOT_SHOWN,
        'Rate only what this session was shown: read it first, then rate it.',
      )
    const marked = await db.query(
      `INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ($1, $2, 'rated', $3, $4)
       ON CONFLICT DO NOTHING RETURNING 1`,
      [s.evidenceKey, input.item, brain.id, ctx.clock()],
    )
    if (marked.length === 0) throw alreadyRated()
    const [o] = await recordFacts(db, c, [
      {
        brainId: brain.id,
        kind: kind.kind,
        itemId: input.item,
        fact: input.verdict === 'useful' ? 'useful' : 'misleading',
        session: { id: s.id, evidenceKey: s.evidenceKey, work: s.work },
        ...(note ? { note } : {}),
        cause: `rate:${s.evidenceKey}:${input.item}`,
      },
    ])
    // Marked misleading at a close of the same key before: one rating per session all the same.
    if (o?.status === 'rejected') throw alreadyRated()
    await touch(db, s.id, ctx.clock())
    const out: Rated = {
      rated: true,
      item: input.item,
      verdict: input.verdict,
      evidence: o?.status === 'counted' ? 'counted' : (o?.reason ?? 'counted'),
    }
    if (keyHash && requestHash)
      await db.query(
        'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
        [ctx.who.credential.id, keyHash, requestHash, JSON.stringify(out), ctx.clock()],
      )
    return out
  })
}

// The same answer, field for field and in the same order, fresh or replayed (stored as jsonb, which sorts keys).
const answer = (r: Rated): Rated => ({ rated: true, item: r.item, verdict: r.verdict, evidence: r.evidence })
