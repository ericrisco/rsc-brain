// Sleep (spec rsc-brain-sleep): the pass an agent makes over the memory of a brain, in a session of its own. There is one
// at a time in each brain. It has 2 hours, after which another key may begin one, and a limit of pages and changes; what it changes is
// kept together (`sleep_id`), so a person undoes it whole.
//
// A cleanup with permission (spec rsc-brain-cleanup-with-permission; wiki/permit.ts) is kept in the same way, and there is one
// of the two at a time: its `kind` is what tells them apart. It changes more, and it is no Sleep: its hours do not start again.
//
// Opening one and ending one take the turn of the wiki (wiki/turn.ts): two that open go one after the other, and neither
// crosses a write. After the turn and the brain, the session is locked before the Sleep, as the sweep of the idle ones
// does without the turn.
import { mayStillPropose } from '../auth/principal.ts'
import { AppError, conflict, denied, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import type { Db, Row } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import { allow, brainWith, type Ctx, inBrain, ok, personInWeb } from './context.ts'
import { LIMITS, type Receipt, summarizeSession } from './entries.ts'
import { emit } from './events.ts'
import { newSession, ownSession, ownsSession, sleeperOf } from './sessions.ts'
import { lookAt, seenOf, together } from './sleep-due.ts'
import { leavePairs } from './suspects.ts'
import { nameInMessage } from './wiki/labels.ts'
import { settingsOf } from './wiki/pages.ts'
import { inTurn } from './wiki/turn.ts'
import { keyName } from './wiki/writers.ts'

// `changes`: undoing it holds the turn of the wiki, and takes the longer the more there are. As many undos of its own, apart.
// `joined`: the entries it says that another supersedes; each is written, and told, when it is undone.
export const SLEEP = { ms: 2 * 3_600_000, pages: 20, changes: 40, joined: 200 }
// `writes`: undoing one takes as long as pages were written in it, one by one in each change, and it must be under 5 seconds
// with 80,000 pages (test/stress/sleep-size.test.ts). As many as a Sleep has with every change over every page.
export const CLEANUP = { ...SLEEP, pages: 100, changes: 100, writes: SLEEP.pages * SLEEP.changes }
export type Kind = 'sleep' | 'cleanup'
const limitsOf = (kind: unknown) => (kind === 'cleanup' ? CLEANUP : SLEEP)
export const LEFT_MAX = 2000
// What the summary of each is called: nobody wrote it, so a purge does not look for it (curation.ts).
export const TITLES: Record<Kind, string> = { sleep: 'Sleep', cleanup: 'Cleanup' }
// How each is called in what an agent reads.
export const named = (kind: unknown) => (kind === 'cleanup' ? 'cleanup' : 'Sleep')

export type Sleep = {
  id: string
  // Only of a cleanup with permission.
  kind?: 'cleanup'
  session: string
  state: 'open' | 'closed' | 'left'
  by: { id: string; name: string }
  key: string
  openedAt: string
  // Until when nobody else can begin one.
  until: string
  endedAt: string | null
  pages: { changed: number; left: number }
  // What it leaves for a person, one thing a line.
  left: string | null
  // When it was last undone, whole or what could be, and by whom.
  undoneAt: string | null
  undoneBy: { id: string; name: string } | null
}

export async function sleepView(db: Db, id: string): Promise<Sleep> {
  return viewOf(
    (await db.one(
      `SELECT p.*, a.name AS account_name, u.name AS undone_name FROM sleeps p JOIN accounts a ON a.id = p.account_id
         LEFT JOIN accounts u ON u.id = p.undone_by WHERE p.id = $1`,
      [id],
    )) as Row,
  )
}

// Of its row, with the names of whoever did it and whoever undid it.
export function viewOf(r: Row): Sleep {
  const changed = (r.page_ids as string[]).length
  return {
    id: String(r.id),
    ...(r.kind === 'cleanup' ? { kind: 'cleanup' as const } : {}),
    session: String(r.session_id),
    state: r.state as Sleep['state'],
    by: { id: String(r.account_id), name: String(r.account_name) },
    key: String(r.key_name),
    openedAt: (r.opened_at as Date).toISOString(),
    until: (r.ends_at as Date).toISOString(),
    endedAt: r.ended_at == null ? null : (r.ended_at as Date).toISOString(),
    pages: { changed, left: limitsOf(r.kind).pages - changed },
    left: r.left_note == null ? null : String(r.left_note),
    undoneAt: r.undone_at == null ? null : (r.undone_at as Date).toISOString(),
    undoneBy: r.undone_by == null ? null : { id: String(r.undone_by), name: String(r.undone_name ?? '') },
  }
}

// Told to whoever goes on with one that ended. When a person stopped it, that is what the agent is told: it does not begin
// again what they did not want.
export async function sleepEnded(db: Db, sessionId: string): Promise<AppError> {
  const r = await db.one<{ kind: Kind; undone: boolean; by: string | null }>(
    `SELECT p.kind, p.undone_at IS NOT NULL AS undone, a.name AS by FROM sleeps p LEFT JOIN accounts a ON a.id = p.stopped_by
      WHERE p.session_id = $1`,
    [sessionId],
  )
  if (r?.by != null) return conflict('sleep_ended', stoppedBy(r.kind, r.by, r.undone), TELL_THEM)
  if (r?.undone)
    return conflict(
      'sleep_ended',
      `That ${named(r.kind)} ended half done, and it was undone, whole or in part.`,
      'Leave its session out. Start another only if the person asks for it.',
    )
  return conflict(
    'sleep_ended',
    `That ${named(r?.kind)} ended half done. What it changed is kept, all together.`,
    r?.kind === 'cleanup'
      ? 'Leave its session out. The permission ended with it: to go on, list what is blocked again, show it to the person and ask.'
      : 'Leave its session out. To go on, start another Sleep.',
  )
}
const stoppedBy = (kind: unknown, name: string, undone: boolean) =>
  `${nameInMessage(name)} stopped that ${named(kind)}${undone ? ' and undid it, whole or in part.' : '. Anything it changed is kept.'}`
// The same words wherever an agent reads of it: here, in the tool and in the prompt (src/mcp) and in the guide (sleep-pack.ts).
export const NO_OTHER = 'start no other unless the person asks for one after that: then send "again": true.'
export const IF_STOPPED = `If a person stops it (sleep_ended, sleep_stopped), do not go on with it, tell them, and ${NO_OTHER}`
const TELL_THEM = `Do not go on with it, nor do what it did again. Tell the person that it was stopped, and ${NO_OTHER}`

// The state of the Sleep a session is of; null when it is of none, which never changes: both are made at once.
export const sleepStateOf = async (db: Db, sessionId: string): Promise<Sleep['state'] | null> =>
  (await db.one<{ state: Sleep['state'] }>('SELECT state FROM sleeps WHERE session_id = $1', [sessionId]))
    ?.state ?? null

// The Sleep a call belongs to: by default, the one its key is doing, so an agent that forgets to name the session is held
// to its limits too. Not when the call names another open session of the caller's: a person may work in a second window
// with the same key. One that ran out of time is over for whoever does not name it. A session that is not the caller's, or
// is closed, says nothing.
export async function sleepOf(ctx: Ctx, brainId: string, session = ctx.session): Promise<Row | null> {
  const { db, who } = ctx
  if (who.credential.kind === 'web') return null
  if (session !== undefined) {
    const s = await db.one('SELECT * FROM sessions WHERE id = $1 AND brain_id = $2', [session, brainId])
    if (s && (await ownsSession(db, who, s))) {
      const named = await db.one('SELECT * FROM sleeps WHERE session_id = $1', [session])
      if (named?.state === 'left') throw await sleepEnded(db, session)
      if (named?.state === 'open') return named
      if (!named && s.status === 'open') return null
    }
  }
  const own = await db.one(
    "SELECT * FROM sleeps WHERE brain_id = $1 AND state = 'open' AND key_id = $2 AND ends_at > $3",
    [brainId, sleeperOf(who.credential), ctx.clock()],
  )
  return own ?? null
}

// Whether a change `c` of a Sleep, with its line `l` of the log, undid one that the Sleep itself made: what an undo undid, its
// revisions say.
const OWN_UNDO = `(l.kind = 'undo' AND EXISTS (
        SELECT 1 FROM wiki_change_parts x
          JOIN page_revisions r ON r.page_id = x.page_id AND r.revision = x.revision_after
          JOIN wiki_changes u ON u.id = substr(r.note, length('undo of change ') + 1) AND u.sleep_id = c.sleep_id
          JOIN wiki_log ul ON ul.id = u.log_id AND ul.kind <> 'undo'
         WHERE x.change_id = c.id))`

// Counts the pages a change revised in the Sleep it belongs to, if any, and says which; past its limit, the change is
// refused whole. Whoever records a change asks this (wiki/changes.ts), in the turn, so no way in is left out and two at
// once are counted one after the other. Each page counts once, also one it undid later.
//
// And it makes so many changes and no more. Undoing one that it made (`undoes`: the change undone), whole or a part, is counted
// apart, with the same limit; undoing such an undo is a change like any. So it can always undo whole each change it made, which
// is done once, and nobody passes the limit by going round, nor part by part.
export async function countInSleep(
  ctx: Ctx,
  brainId: string,
  revised: { pageId: string; address: string }[],
  undoes?: Row,
): Promise<string | null> {
  const sleep = await sleepOf(ctx, brainId)
  if (!sleep) return null
  const [it, max] = [named(sleep.kind), limitsOf(sleep.kind)]
  const itself =
    undoes?.sleep_id === sleep.id &&
    (await ctx.db.one("SELECT 1 FROM wiki_log WHERE id = $1 AND kind <> 'undo'", [undoes?.log_id]))
  const made = await ctx.db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
      WHERE c.sleep_id = $1 AND $2 = ${OWN_UNDO}`,
    [sleep.id, Boolean(itself)],
  )
  if ((made?.n ?? 0) >= max.changes)
    throw itself
      ? conflict(
          'sleep_full',
          `A ${it} undoes its own changes ${max.changes} times at most, whole or by parts, and this one has. Nothing was undone now.`,
          `Close this ${it} now (brain_sleep_done), and note in "left" what is still to undo: a curator undoes all of it at once in the web.`,
        )
      : conflict(
          'sleep_full',
          `A ${it} makes ${max.changes} changes at most, and this one has made them. Nothing of this one was written; what it changed before stays.`,
          `Close this ${it} now (brain_sleep_done), and note in "left" what is still to do.${sleep.kind === 'cleanup' ? '' : ' What it changed itself you may still undo.'}`,
        )
  if (sleep.kind === 'cleanup' && !itself) {
    // Not what it undid of its own: that it may always do.
    const wrote = await ctx.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id JOIN wiki_log l ON l.id = c.log_id
        WHERE c.sleep_id = $1 AND NOT ${OWN_UNDO}`,
      [sleep.id],
    )
    if ((wrote?.n ?? 0) + revised.length > CLEANUP.writes)
      throw conflict(
        'sleep_full',
        `A cleanup writes pages ${CLEANUP.writes} times at most, all its changes together, and this one did ${wrote?.n}. Nothing of this one was written; what it changed before stays.`,
        `Send ${wrote?.n === CLEANUP.writes ? 'no more changes' : 'fewer pages'}, or close it (brain_sleep_done) and say in "left" what is still to do.`,
      )
  }
  const had = sleep.page_ids as string[]
  const fresh = new Map(revised.filter((r) => !had.includes(r.pageId)).map((r) => [r.pageId, r.address]))
  if (had.length + fresh.size > max.pages) {
    const pages = [...fresh.values()].sort()
    const err = conflict(
      'sleep_full',
      `A ${it} changes ${max.pages} pages at most. This one changed ${had.length}, and this would add ${fresh.size}: ${pages.map((a) => `"${a}"`).join(', ')}. Nothing of it was written; what it changed before stays.`,
      `Send ${had.length < max.pages ? 'fewer pages' : 'only pages it already changed'}, or close it and say in "left" what is still to do.`,
    )
    err.extra = { pages }
    throw err
  }
  if (fresh.size > 0)
    await ctx.db.query('UPDATE sleeps SET page_ids = page_ids || $2::text[] WHERE id = $1', [
      sleep.id,
      [...fresh.keys()],
    ])
  return String(sleep.id)
}

// The Sleep that whoever says that one entry supersedes another is doing, if any: it joins so many, and no more. Asked with
// the lock of whoever says so (relations.ts), so two at once are counted one after the other.
export async function joinInSleep(ctx: Ctx, brainId: string): Promise<void> {
  const sleep = await sleepOf(ctx, brainId)
  if (!sleep) return
  const made = await ctx.db.one<{ n: number }>(
    "SELECT count(*)::int AS n FROM relations WHERE sleep_id = $1 AND kind = 'supersedes' AND status = 'active'",
    [sleep.id],
  )
  if ((made?.n ?? 0) >= SLEEP.joined)
    throw conflict(
      'sleep_full',
      `A ${named(sleep.kind)} joins ${SLEEP.joined} entries at most, and this one has. These two were not joined; what it joined before stays.`,
      `Close this ${named(sleep.kind)} now (brain_sleep_done), and note in "left" the entries that are still to join: the next Sleep goes on.`,
    )
}

// What a Sleep may not do (spec «Límites»): correct, forget, purge. Whoever does it asks this first, after whether the caller
// may at all. It is a brake for the agent and not a fence: with another session, or with no Sleep, the key could.
export async function refuseInSleep(
  ctx: Ctx,
  brainId: string,
  what: string,
  session?: string,
): Promise<void> {
  const sleep = await sleepOf(ctx, brainId, session ?? ctx.session)
  if (!sleep) return
  const it = named(sleep.kind)
  throw new AppError(
    403,
    'sleep_may_not',
    `A ${it} does not ${what}, and your key is doing one in this brain. Nothing was done.`,
    `Say it in "left" when you close the ${it}, for a person to see to. If it is not of the ${it}, name in "session" the other session you opened for it.`,
  )
}

// The Sleeps of these sessions end half done: their 24 hours do not start again (spec «Uno cada vez»).
// `by`: the person who stopped them, if one did.
export async function leaveHalfDone(
  db: Db,
  sessionIds: string[],
  at: Date,
  by: string | null = null,
): Promise<void> {
  await db.query(
    "UPDATE sleeps SET state = 'left', ended_at = $2, stopped_by = $3 WHERE session_id = ANY($1::text[]) AND state = 'open'",
    [sessionIds, at, by],
  )
}

// Whether whoever has an open Sleep still holds the brain: its time is not over, and the key may still do it. One that was
// revoked, ran out or may not propose any more keeps nobody waiting.
export const stillHeld = async (db: Db, sleep: Row, now: Date): Promise<boolean> =>
  (sleep.ends_at as Date) > now &&
  (await mayStillPropose(db, String(sleep.credential_id), String(sleep.brain_id), now))

// The Sleep somebody is doing now in a brain, if any.
export async function runningIn(
  { db, clock }: Pick<Ctx, 'db' | 'clock'>,
  brainId: string,
): Promise<string | null> {
  const r = await db.one("SELECT * FROM sleeps WHERE brain_id = $1 AND state = 'open'", [brainId])
  return r && (await stillHeld(db, r, clock())) ? String(r.id) : null
}

// Ends an open one that its key did not close: it is half done, and its session is over. In the turn; the session first.
// `stops`: whoever calls wants it to end, and is told of by name when it is a person; not whoever takes the place of one that
// nobody goes on with.
export async function takeAway(c: Ctx, sleep: Row, stops = false): Promise<void> {
  const now = c.clock()
  const s = await c.db.one(
    `UPDATE sessions SET status = 'closed_no_summary', closed_at = $2 WHERE id = $1 AND status = 'open' RETURNING id`,
    [sleep.session_id, now],
  )
  await leaveHalfDone(c.db, [String(sleep.session_id)], now, stops && personInWeb(c) ? c.who.accountId : null)
  if (s)
    await emit(c.db, c, {
      brainId: String(sleep.brain_id),
      kind: 'session.closed',
      targetId: String(s.id),
      label: `${TITLES[sleep.kind as Kind]} left half done`,
    })
}

// A curator ends the Sleep of somebody else, by its id or that of its session: another may begin at once. One that is over
// already stays as it is.
export async function endSleep(ctx: Ctx, id: string): Promise<{ sleep: Sleep }> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { sleep } = await inTurn(c, async (lock) => {
      const row = await db.one('SELECT * FROM sleeps WHERE id = $1 OR session_id = $1', [id])
      if (!row) throw notFound('Sleep')
      const at = await brainWith(c, 'Sleep', row.brain_id, lock ? 'share' : null)
      await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return { ...at, sleep: row }
    })
    if (sleep.state === 'open') {
      await takeAway(c, sleep, true)
      await ok(c, 'sleep.end', String(sleep.brain_id), String(sleep.id))
    }
    return { sleep: await sleepView(db, String(sleep.id)) }
  })
}

const taken = (sleep: Sleep, slug: string): AppError => {
  const err = conflict(
    'sleep_taken',
    `${nameInMessage(sleep.by.name)}, with the key ${nameInMessage(sleep.key)}, is doing ${sleep.kind === 'cleanup' ? 'a cleanup' : 'Sleep'} in "${slug}" since ${sleep.openedAt}.`,
    `Leave it to them. If they do not finish, you can start one from ${sleep.until}.`,
  )
  err.extra = { by: sleep.by, key: sleep.key, since: sleep.openedAt, until: sleep.until }
  return err
}

// Opens one, or goes on with the one this key is doing. A person asks for it whether it is due or not, or off. The agent asks
// for the next part of its Sleep in the same way, so when a person stopped it that is what it is told, until the 2 hours of
// that one are over; `again`: the person asked for another after that.
export async function openSleep(
  ctx: Ctx,
  slug: string,
  again = false,
): Promise<{ sleep: Sleep; resumed: boolean }> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      await allow(c, 'wiki.propose', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      // What a curator writes in the web is no change of its own, so it could not be kept with the rest nor counted.
      if (ctx.who.credential.kind === 'web')
        throw denied(
          'A Sleep is done by an agent, with its key.',
          'Ask your agent to do Sleep in this brain.',
        )
      return at
    })
    return groupFor(c, brain, 'sleep', again)
  })
}

// The one this key is doing in a brain, or a new one, in the turn. A permission joins whichever its key is doing (wiki/permit.ts);
// a Sleep does not join a cleanup, which has nothing to go through nor counts as one.
export async function groupFor(
  c: Ctx,
  brain: { id: string; slug: string },
  kind: Kind,
  again: boolean,
): Promise<{ sleep: Sleep; resumed: boolean }> {
  const { db } = c
  const now = c.clock()
  const keyId = sleeperOf(c.who.credential)
  const there = await db.one("SELECT * FROM sleeps WHERE brain_id = $1 AND state = 'open'", [brain.id])
  if (there && (await stillHeld(db, there, now))) {
    const sleep = await sleepView(db, String(there.id))
    if (there.key_id !== keyId) throw taken(sleep, brain.slug)
    if (kind === 'sleep' && there.kind === 'cleanup')
      throw conflict(
        'cleanup_open',
        `Your key is doing a cleanup in "${brain.slug}", with the permission of a person, and a Sleep is apart from it.`,
        'Close the cleanup first (brain_sleep_done, with its session), then ask for the Sleep again.',
      )
    return { sleep, resumed: true }
  }
  const last = (which: string, of: string) =>
    db.one(
      `SELECT p.kind, p.stopped_by, p.ends_at, p.undone_at, a.name FROM sleeps p LEFT JOIN accounts a ON a.id = p.stopped_by
        WHERE p.brain_id = $1 AND ${which} ORDER BY p.opened_at DESC, p.stopped_by IS NULL DESC LIMIT 1`,
      [brain.id, of],
    )
  const its = await last('p.key_id = $2', keyId)
  // The permission is of the person and not of the key: a cleanup that was stopped is so for all of theirs, until they ask one
  // of them for another.
  const before =
    kind === 'cleanup'
      ? [
          await last("p.account_id = $2 AND p.kind = 'cleanup'", c.who.accountId),
          its?.kind === 'sleep' ? its : undefined,
        ]
      : [its]
  const stopped = before.find((r) => r?.stopped_by != null && (r.ends_at as Date) > now)
  if (!again && stopped)
    throw conflict(
      'sleep_stopped',
      stoppedBy(stopped.kind, String(stopped.name), stopped.undone_at != null),
      TELL_THEM,
    )
  if (there) await takeAway(c, there)
  // Of a step of a run, it is of that run, as any session of its key.
  const key = await db.one<{ run_ref: string | null }>('SELECT run_ref FROM credentials WHERE id = $1', [
    c.who.credential.id,
  ])
  const session = await newSession(c, brain.id, {
    purpose: TITLES[kind],
    work: 'sleep',
    ref: c.who.credential.ref,
    runRef: key?.run_ref ?? null,
  })
  const id = newId('slp')
  await db.query(
    `INSERT INTO sleeps (id, brain_id, session_id, account_id, credential_id, key_id, key_name, opened_at, ends_at, kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      brain.id,
      session.id,
      c.who.accountId,
      c.who.credential.id,
      keyId,
      (await keyName(db, c)).slice(0, 200),
      now,
      new Date(now.getTime() + SLEEP.ms),
      kind,
    ],
  )
  return { sleep: await sleepView(db, id), resumed: false }
}

// Closes one with its summary and what it leaves for a person. `id`: its own, or that of its session.
export async function doneSleep(
  ctx: Ctx,
  id: string,
  input: { summary: string; left?: string; requestKey?: string },
): Promise<{ sleep: Sleep; receipt: Receipt; waiting: string[]; nextFrom: string | null }> {
  return ctx.db.tx(async (db) => {
    const at = await db.one(
      'SELECT id, brain_id, session_id, kind FROM sleeps WHERE id = $1 OR session_id = $1',
      [id],
    )
    if (!at) throw notFound('session')
    // Whose it is before what is said of it: whoever may not know of it learns nothing.
    await ownSession({ ...ctx, db }, String(at.session_id), false)
    // Said by its name here: to the journal it is the content of a note.
    if (!input.summary.trim())
      throw invalid('"summary" is empty.', 'Say in "summary", in a few lines, what you did in the Sleep.')
    if (input.summary.length > LIMITS.content)
      throw invalid(`"summary" is longer than ${LIMITS.content} characters.`, 'Say it shorter.')
    const left = redact((input.left ?? '').trim()).text
    if (left.length > LEFT_MAX)
      throw invalid(`"left" is longer than ${LEFT_MAX} characters.`, 'Say it shorter, one thing a line.')
    const { closed: _, ...receipt } = await summarizeSession({ ...ctx, db }, String(at.session_id), {
      title: TITLES[at.kind as Kind],
      content: input.summary,
      left,
      ...(input.requestKey === undefined ? {} : { requestKey: input.requestKey }),
    })
    const sleep = await sleepView(db, String(at.id))
    const s = await settingsOf(db, String(at.brain_id))
    // When there may be another, if there is something new by then.
    const next = new Date(new Date(String(sleep.endedAt)).getTime() + s.sleepHours * 3_600_000)
    // Its proposals that still wait for a person.
    const waiting = await db.query<{ id: string }>(
      "SELECT id FROM proposals WHERE sleep_id = $1 AND status IN ('pending', 'partially_applied') ORDER BY created_at, id",
      [at.id],
    )
    return {
      sleep,
      receipt,
      waiting: waiting.map((p) => p.id),
      nextFrom: s.sleepEnabled && at.kind === 'sleep' ? next.toISOString() : null,
    }
  })
}

// The session of a Sleep closed with its summary (entries.ts), in the turn: it is done, and its hours start again. Not those of
// a cleanup: it was given nothing to go through, so what is new for a Sleep is new still.
export async function sleepClosed(ctx: Ctx, brainId: string, sessionId: string, left: string): Promise<void> {
  const now = ctx.clock()
  const s = await ctx.db.one<{ id: string; kind: Kind; shown: unknown }>(
    "UPDATE sleeps SET state = 'closed', ended_at = $2, left_note = $3 WHERE session_id = $1 RETURNING id, kind, shown",
    [sessionId, now, left || null],
  )
  if (s?.kind === 'cleanup') return
  // What it was given, with what those before left, is not new for the next one.
  const before = await ctx.db.one('SELECT seen FROM sleep_state WHERE brain_id = $1 FOR UPDATE', [brainId])
  await ctx.db.query(
    `INSERT INTO sleep_state (brain_id, since, last_closed_at, last_sleep_id, seen)
     SELECT id, created_at, $2, $3, $4 FROM brains WHERE id = $1
     ON CONFLICT (brain_id) DO UPDATE SET last_closed_at = EXCLUDED.last_closed_at, last_sleep_id = EXCLUDED.last_sleep_id,
       seen = EXCLUDED.seen, due_since = NULL, due_why = NULL, health_new = NULL, health_at = NULL`,
    [brainId, now, s?.id, JSON.stringify(together(seenOf(before?.seen), seenOf(s?.shown)))],
  )
  await leavePairs(ctx.db, brainId, (s?.shown as { pairs?: string[] } | undefined)?.pairs ?? [], now)
  // Once it is over, and without the turn: what it repaired is new if it breaks again.
  await ctx.db.after((db) => lookAt({ db, clock: ctx.clock }, brainId).then(() => {}))
}
