// Sessions group the work of a client in a brain (spec B1 «Sesiones»). A client is the key it writes
// with. Without an open session, entries go to the key's implicit session for the day; a service
// can open the session of one of its short keys, and what that key writes lands there.
import { type Principal, roleIn } from '../auth/principal.ts'
import { conflict, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import type { Db, Row } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import { clientNow } from './clients.ts'
import { allow, brainWith, type Ctx, type InBrain, inBrain } from './context.ts'
import { emit } from './events.ts'
import { WORKS, type Work } from './keys.ts'
import { leaveHalfDone, sleepEnded, sleepStateOf } from './sleep.ts'
import { inTurn } from './wiki/turn.ts'

export const IDLE_MS = 24 * 60 * 60 * 1000

export type Session = {
  id: string
  brainId: string
  accountId: string
  credentialId: string
  bound: boolean
  purpose: string
  ref: string | null
  status: 'open' | 'closed' | 'closed_no_summary'
  summaryEntryId: string | null
  openedAt: string
  lastActivityAt: string
  closedAt: string | null
  // The kind of work and the evidence key (spec learning-memory C2): the run when the session is a step of one.
  work: Work
  evidenceKey: string
}

export const sessionOf = (r: Row): Session => ({
  id: String(r.id),
  brainId: String(r.brain_id),
  accountId: String(r.account_id),
  credentialId: String(r.credential_id),
  bound: Boolean(r.bound),
  purpose: String(r.purpose),
  ref: r.ref == null ? null : String(r.ref),
  status: r.status as Session['status'],
  summaryEntryId: r.summary_entry_id == null ? null : String(r.summary_entry_id),
  openedAt: (r.opened_at as Date).toISOString(),
  lastActivityAt: (r.last_activity_at as Date).toISOString(),
  closedAt: r.closed_at == null ? null : (r.closed_at as Date).toISOString(),
  work: (r.work ?? 'task') as Work,
  evidenceKey: String(r.evidence_key ?? r.id),
})

// The evidence key of a session: the run of the key it works for, scoped to its account (review round 1, E2: another
// account naming the same run never shares its marks, writes or caps), else the session itself (CA-C23).
const keyOfRun = (accountId: string, run: unknown) => (run == null ? null : `run:${accountId}:${String(run)}`)

// A session's day as the database gives it (pg reads a date as local midnight) in ISO form, 2026-10-29.
export function dayText(v: unknown): string | null {
  if (v == null) return null
  if (!(v instanceof Date)) return String(v)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`
}

export function dayIn(tz: string, at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at)
}

// Sessions with no activity for 24 hours close themselves, without a summary. Whoever follows the
// brain learns it (an event by the installation itself, with no account or key).
export async function closeIdle(db: Db, now: Date): Promise<number> {
  return db.tx(async (tx) => {
    // The brains before what is under them, as everyone (the order of locks: wiki/turn.ts).
    await tx.query(
      `SELECT 1 FROM brains WHERE id IN (SELECT brain_id FROM sessions
          WHERE status = 'open' AND last_activity_at <= $1::timestamptz - interval '24 hours')
        ORDER BY id FOR KEY SHARE`,
      [now],
    )
    const rows = await tx.query(
      `UPDATE sessions SET status = 'closed_no_summary', closed_at = $1
        WHERE status = 'open' AND last_activity_at <= $1::timestamptz - interval '24 hours'
          -- Not during maintenance (spec B7 C12): the sweep waits for the next round.
          AND NOT EXISTS (SELECT 1 FROM installation WHERE maintenance_until > $1)
        RETURNING id, brain_id`,
      [now],
    )
    await leaveHalfDone(
      tx,
      rows.map((r) => String(r.id)),
      now,
    )
    for (const r of rows) {
      await emit(
        tx,
        { clock: () => now, who: null },
        {
          brainId: String(r.brain_id),
          kind: 'session.closed',
          targetId: String(r.id),
          label: 'idle for 24 hours',
        },
      )
    }
    return rows.length
  })
}

// Who may close or write into a session: the key that owns it, another key of the same person, or
// the service account that minted the short key it is bound to.
async function owns(db: Db, who: Principal, s: Row): Promise<boolean> {
  if (s.credential_id === who.credential.id) return true
  if (s.account_id !== who.accountId) return false
  if (who.kind === 'person') return true
  // A service: its main key manages the sessions of the short keys it minted.
  if (who.credential.kind !== 'main') return false
  const k = await db.one('SELECT parent_id FROM credentials WHERE id = $1', [s.credential_id])
  return k?.parent_id === who.credential.id || s.credential_id === who.credential.id
}

export async function openSession(
  ctx: Ctx,
  slug: string,
  o: { purpose?: string; ref?: string; forKey?: string; work?: string },
): Promise<Session> {
  if (o.work !== undefined && !(WORKS as readonly string[]).includes(o.work))
    throw invalid(`"work" is one of: ${WORKS.join(', ')}.`, 'Leave it out for ordinary work ("task").')
  // Everything stored is redacted first (pack rule 1), session purpose and reference included.
  const purpose = redact((o.purpose ?? '').trim()).text
  if (purpose.length > 500) throw invalid('The purpose is longer than 500 characters.', 'Shorten it.')
  const ref = o.ref?.trim() ? redact(o.ref.trim()).text : null
  if (ref && ref.length > 200) throw invalid('The reference is longer than 200 characters.', 'Shorten it.')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    await allow(c, 'journal.write', { role, brainStatus: brain.status }, brain.id)
    let credentialId = ctx.who.credential.id
    let bound = false
    let sessionRef = ref
    let work: string = o.work ?? 'task'
    let runRef: string | null = null
    if (o.forKey) {
      // A service opens the session of one of its short keys; the key's own reference wins. The key row
      // is locked so two openings at once give one session and one 409, never a unique-index 500.
      const k = await db.one(
        `SELECT id, ref, write_brain_id, run_ref, work FROM credentials
          WHERE id = $1 AND kind = 'short' AND parent_id = $2 AND revoked_at IS NULL FOR UPDATE`,
        [o.forKey, ctx.who.credential.id],
      )
      if (!k || ctx.who.credential.kind !== 'main') throw notFound('short key')
      if (k.write_brain_id !== brain.id) {
        throw invalid(
          'That short key writes in another brain.',
          'Open the session in the brain the key writes to.',
        )
      }
      const open = await db.one(
        "SELECT id FROM sessions WHERE credential_id = $1 AND bound AND status = 'open'",
        [k.id],
      )
      if (open)
        throw conflict('session_open', 'That key already has an open session.', `Use session ${open.id}.`)
      credentialId = String(k.id)
      bound = true
      sessionRef = k.ref == null ? null : String(k.ref)
      // The key says its run and its work; they are the session's (spec learning-memory C2).
      runRef = k.run_ref == null ? null : String(k.run_ref)
      work = String(k.work)
    } else if (ctx.who.credential.kind === 'short') {
      sessionRef = ctx.who.credential.ref
      const k = await db.one('SELECT run_ref, work FROM credentials WHERE id = $1', [ctx.who.credential.id])
      runRef = k?.run_ref == null ? null : String(k.run_ref)
      work = String(k?.work ?? work)
    }
    return newSession(c, brain.id, { purpose, work, credentialId, bound, ref: sessionRef, runRef })
  })
}

// Opens a session in a brain where the caller may, inside their transaction: with their key, or with the one said.
export async function newSession(
  ctx: Ctx,
  brainId: string,
  o: {
    purpose: string
    work: string
    credentialId?: string
    bound?: boolean
    ref?: string | null
    runRef?: string | null
  },
): Promise<Session> {
  const { db, who } = ctx
  const credentialId = o.credentialId ?? who.credential.id
  // The client it is for, named now (that of the short key, when a service opens one's session).
  const client = await clientNow(db, who, credentialId)
  const row = await db.one(
    `INSERT INTO sessions (id, brain_id, account_id, credential_id, bound, purpose, ref, opened_at, last_activity_at, client,
       run_ref, work, evidence_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12) RETURNING *`,
    [
      newId('ses'),
      brainId,
      who.accountId,
      credentialId,
      o.bound ?? false,
      o.purpose,
      o.ref ?? null,
      ctx.clock(),
      client,
      o.runRef ?? null,
      o.work,
      keyOfRun(who.accountId, o.runRef),
    ],
  )
  const s = sessionOf(row as Row)
  await emit(db, ctx, { brainId, kind: 'session.opened', targetId: s.id, label: o.purpose || null })
  return s
}

// The key that does a Sleep, and the writer of what it writes with no session: every key a refresh hands out is of one
// connection. A short key is itself, not its service, or every step of every run would be of one Sleep.
export const sleeperOf = (c: { id: string; grantId?: string | null }) => c.grantId ?? c.id

// The open session the work of a key goes to when it names none (SQL; null: none): that of the Sleep it is doing, else the
// newest it opened, else its own of the day. That of a Sleep that ran out of time takes in nothing: it may stay open for a
// day, and what comes after is ordinary work.
type Now = { brain: string; credential: string; sleeper: string; now: string; day: string }
const ofItsSleep = (o: Now) => `(SELECT p.session_id FROM sleeps p
      WHERE p.brain_id = ${o.brain} AND p.state = 'open' AND p.key_id = ${o.sleeper} AND p.ends_at > ${o.now}::timestamptz)`
const ofItsOwn = (o: Now) => `(SELECT o.id FROM sessions o
      WHERE o.credential_id = ${o.credential} AND o.brain_id = ${o.brain} AND o.status = 'open'
        AND (o.day IS NULL OR o.day = ${o.day}::date) AND NOT EXISTS (SELECT 1 FROM sleeps p WHERE p.session_id = o.id)
      ORDER BY (o.day IS NULL) DESC, o.opened_at DESC, o.id DESC LIMIT 1)`
export const sessionNow = (o: Now) => `coalesce(
    ${ofItsSleep(o)},
    ${ofItsOwn(o)})`

// The session an entry goes to: the one named (if the caller may write there), else the open session
// bound to this key, else the key's implicit session for today.
export async function sessionFor(db: Db, ctx: Ctx, brainId: string, sessionId?: string): Promise<string> {
  const now = ctx.clock()
  if (sessionId) {
    const s = await db.one('SELECT * FROM sessions WHERE id = $1 FOR UPDATE', [sessionId])
    if (!s || s.brain_id !== brainId || !(await owns(db, ctx.who, s))) throw notFound('session')
    if (s.status !== 'open') {
      if ((await sleepStateOf(db, sessionId)) === 'left') throw await sleepEnded(db, sessionId)
      throw conflict('session_closed', 'That session is closed.', 'Open a new session, or write without one.')
    }
    return String(s.id)
  }
  // Locked, so a summary, an end or the idle sweep closing it meanwhile makes this write move on to the
  // implicit session instead of landing in a closed one.
  const own = await db.one(
    `SELECT id FROM sessions WHERE status = 'open' AND id =
        ${sessionNow({ credential: '$1', brain: '$2', sleeper: '$3', now: '$4', day: 'NULL' })} FOR UPDATE`,
    [ctx.who.credential.id, brainId, sleeperOf(ctx.who.credential), now],
  )
  if (own) return String(own.id)
  const day = dayIn(ctx.tz ?? 'UTC', now)
  const ref = ctx.who.credential.kind === 'short' ? ctx.who.credential.ref : null
  // An implicit session of a short key takes the key's run and work, like one opened for it.
  const k = await db.one('SELECT run_ref, work FROM credentials WHERE id = $1', [ctx.who.credential.id])
  const run = k?.run_ref == null ? null : String(k.run_ref)
  const row = await db.one(
    `INSERT INTO sessions (id, brain_id, account_id, credential_id, purpose, ref, day, opened_at, last_activity_at, client,
       run_ref, work, evidence_key)
     VALUES ($1, $2, $3, $4, 'implicit', $5, $6, $7, $7, $8, $9, $10, $11)
     ON CONFLICT (credential_id, brain_id, day) WHERE day IS NOT NULL AND status = 'open'
     DO UPDATE SET last_activity_at = EXCLUDED.last_activity_at RETURNING id`,
    [
      newId('ses'),
      brainId,
      ctx.who.accountId,
      ctx.who.credential.id,
      ref,
      day,
      now,
      await clientNow(db, ctx.who),
      run,
      String(k?.work ?? 'task'),
      keyOfRun(ctx.who.accountId, run),
    ],
  )
  return String(row?.id)
}

// The session evidence is given from (spec learning-memory C2, plan §11.2.2): resolved as sessionFor resolves where an
// entry goes — the one named (the caller may write in it, it is open), else the key's own open session, else its
// implicit session of the day.
export type EvidenceSessionRow = {
  id: string
  evidenceKey: string
  work: Work
  openedAt: Date
  closedAt: Date | null
}

export async function evidenceSessionOf(
  db: Db,
  ctx: Ctx,
  brainId: string,
  sessionId?: string,
): Promise<EvidenceSessionRow> {
  const id = await sessionFor(db, ctx, brainId, sessionId)
  const r = (await db.one('SELECT id, evidence_key, work, opened_at, closed_at FROM sessions WHERE id = $1', [
    id,
  ])) as Row
  return {
    id: String(r.id),
    evidenceKey: String(r.evidence_key),
    work: r.work as Work,
    openedAt: r.opened_at as Date,
    closedAt: (r.closed_at as Date | null) ?? null,
  }
}

// What an evidence key wrote (spec learning-memory C2, CA-B4, C13): written when it writes, never worked out later.
export async function noteWrite(
  db: Db,
  o: { brainId: string; evidenceKey: string; itemId: string },
): Promise<void> {
  await db.query(
    'INSERT INTO session_writes (brain_id, evidence_key, item_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [o.brainId, o.evidenceKey, o.itemId],
  )
}

// A key itself, as the writer of what it writes one day with no session it opened.
const keyAsWriter = (c: { id: string; grantId?: string | null }) => `key:${sleeperOf(c)}`

// Who writes when a key writes to the wiki, which opens no session: the open session it names; else the one it opened, if it
// is open, and that of the Sleep it is doing, both, as nobody knows of which of the two it is; else the key
// that day, so no session it opens later that day gives evidence to it, with its run and its session of the day if there
// are. (On another day it is a page like any other: the hand count of test/fixtures/memory-brain, P3.) A person in the
// web is not a key that says what it used.
export async function noteWikiWrite(db: Db, ctx: Ctx, brainId: string, itemIds: string[]): Promise<void> {
  const { credential } = ctx.who
  const day = dayIn(ctx.tz ?? 'UTC', ctx.clock())
  const its: Now = { credential: '$1', brain: '$2', sleeper: '$3', now: '$4', day: '$5' }
  const named = ctx.session
    ? await db.one("SELECT * FROM sessions WHERE id = $1 AND brain_id = $2 AND status = 'open'", [
        ctx.session,
        brainId,
      ])
    : undefined
  const of =
    named && (await owns(db, ctx.who, named))
      ? [named]
      : await db.query(
          `SELECT evidence_key, day FROM sessions WHERE id IN (${ofItsSleep(its)}, ${ofItsOwn(its)})`,
          [credential.id, brainId, sleeperOf(credential), ctx.clock(), day],
        )
  const keys = new Set(of.map((s) => String(s.evidence_key)))
  if (!(of.length > 0 && of.every((s) => s.day == null)) && credential.kind !== 'web') {
    keys.add(`${keyAsWriter(credential)}:${day}`)
    const k = await db.one('SELECT run_ref FROM credentials WHERE id = $1', [credential.id])
    const run = keyOfRun(ctx.who.accountId, k?.run_ref)
    if (run) keys.add(run)
  }
  for (const evidenceKey of keys)
    for (const itemId of new Set(itemIds)) await noteWrite(db, { brainId, evidenceKey, itemId })
}

// What a session wrote, which it gives no evidence to: what its evidence key wrote, and what was written the day it was
// opened, with no session open, by the key it is of or by the one that speaks for it now. `ids`: only of these.
export async function writtenBy(
  db: Db,
  ctx: Ctx,
  o: { brainId: string; session: { id: string; evidenceKey: string }; ids?: string[] },
): Promise<Set<string>> {
  const rows = await db.query<{ item_id: string }>(
    `SELECT DISTINCT item_id FROM session_writes
      WHERE brain_id = $1 AND ($5::text[] IS NULL OR item_id = ANY($5))
        AND evidence_key = ANY(ARRAY(
          SELECT $2 UNION ALL
          SELECT k || to_char(s.opened_at AT TIME ZONE $6, ':YYYY-MM-DD')
            FROM sessions s LEFT JOIN credentials c ON c.id = s.credential_id
            CROSS JOIN LATERAL unnest(ARRAY[$3, 'key:' || coalesce(c.grant_id, c.id)]) k
           WHERE s.id = $4))`,
    [
      o.brainId,
      o.session.evidenceKey,
      keyAsWriter(ctx.who.credential),
      o.session.id,
      o.ids ?? null,
      ctx.tz ?? 'UTC',
    ],
  )
  return new Set(rows.map((r) => r.item_id))
}

export async function touch(db: Db, sessionId: string, at: Date): Promise<void> {
  await db.query('UPDATE sessions SET last_activity_at = $2 WHERE id = $1', [sessionId, at])
}

export async function loadSession(ctx: Ctx, id: string): Promise<{ session: Session; row: Row }> {
  const row = await ctx.db.one('SELECT * FROM sessions WHERE id = $1', [id])
  if (!row) throw notFound('session')
  await brainWith(ctx, 'session', row.brain_id)
  return { session: sessionOf(row), row }
}

// Closing without a summary: the owner of the session, or the service that opened it for a key.
export async function endSession(ctx: Ctx, id: string): Promise<Session> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const may = async (lock: boolean) => {
      const at = await ownSession(c, id, lock)
      await allow(c, 'journal.write', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    }
    // One of a Sleep ends in the turn of the wiki, as it was opened (sleep.ts).
    const ofSleep = (await sleepStateOf(db, id)) !== null
    const { s } = ofSleep ? await inTurn(c, may) : await may(true)
    if (s.status !== 'open') return sessionOf(s)
    if (ofSleep) await leaveHalfDone(db, [id], ctx.clock())
    const row = await db.one(
      "UPDATE sessions SET status = 'closed_no_summary', closed_at = $2 WHERE id = $1 RETURNING *",
      [id, ctx.clock()],
    )
    await emit(db, c, {
      brainId: String(s.brain_id),
      kind: 'session.closed',
      targetId: id,
      label: 'without summary',
    })
    return sessionOf(row as Row)
  })
}

export { owns as ownsSession }

// A session the caller may write in or close, locked, with its brain: the brain first, as everyone (the order of locks:
// wiki/turn.ts). `lock`: false to ask whether they may, before a wait.
export async function ownSession(ctx: Ctx, id: string, lock = true): Promise<InBrain & { s: Row }> {
  const { db } = ctx
  const of = await db.one<{ brain_id: string }>('SELECT brain_id FROM sessions WHERE id = $1', [id])
  if (!of) throw notFound('session')
  const at = await brainWith(ctx, 'session', of.brain_id, lock ? 'share' : null)
  const s = await db.one(`SELECT * FROM sessions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!s || !(await owns(db, ctx.who, s))) throw notFound('session')
  return { ...at, s }
}

// The open sessions behind the asking key, with the brain each is in (spec B5, the reminder at the end
// of an agent's session: is there work without a summary?). A person's key sees all of that person's
// open sessions: an agent connected with the standard sign-in writes with its own connection key, and
// the reminder runs with a token. A service's key sees only its own (its agents work for others). Only
// brains the key can still see count.
export async function openSessionsOfKey(ctx: Ctx): Promise<Array<Session & { brain: string }>> {
  await closeIdle(ctx.db, ctx.clock())
  const person = ctx.who.kind === 'person'
  const rows = await ctx.db.query(
    `SELECT s.*, b.slug FROM sessions s JOIN brains b ON b.id = s.brain_id
      WHERE ${person ? 's.account_id = $1' : 's.credential_id = $1'} AND s.status = 'open'
      ORDER BY s.opened_at DESC, s.id DESC LIMIT 500`,
    [person ? ctx.who.accountId : ctx.who.credential.id],
  )
  const out: Array<Session & { brain: string }> = []
  // The brains the key cannot see are left out before the list is cut, so they never crowd it.
  for (const r of rows) {
    if (out.length >= 50) break
    if (await roleIn(ctx.db, ctx.who, String(r.brain_id)))
      out.push({ ...sessionOf(r), brain: String(r.slug) })
  }
  return out
}
