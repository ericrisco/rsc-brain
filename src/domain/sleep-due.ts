// When a Sleep is due in a brain (spec rsc-brain-sleep, «Cuándo toca»; plan §2). Its hours are over since the last one that
// was closed, and there is something new: a candidate, enough entries that wait to be compiled, something marked as
// misleading, or a problem of the health of the wiki. What the ones before were given and left is not new: sleep_state
// keeps it (`seen`), and it is read whole, by the key of the brain, and given to each question as a list. A row for each
// thing seen, joined, would have PostgreSQL plan for a small brain with the numbers of a large one.
//
// Nobody waits for this while saving. The sweep of the server looks (sleepRound), and whoever asks how it is.
import type { Clock } from '../core/clock.ts'
import type { Db, Row } from '../db/db.ts'
import { candidateKeys, entryKey, waitsToCompile } from './candidates.ts'
import { allow, type Ctx, inBrain } from './context.ts'
import { inForceIn, vigentEntry } from './lapse.ts'
import { markedMisleading } from './memory-health.ts'
import { runningIn, type Sleep, sleepView } from './sleep.ts'
import { forgetKeepers, type Keeper, keeperView } from './sleep-keeper.ts'
import { lastSleep, type SleepTold, tellSleeps } from './sleep-told.ts'
import { compareRound } from './suspects.ts'
import { problemsNow } from './wiki/health.ts'
import { settingsOf } from './wiki/pages.ts'

// Entries and candidates by «id:revision», as a new text is new; marks by their line of evidence; health by the digest of
// each problem. A candidate is apart: use may make one of an entry that was seen among the rest.
export const SEEN = ['candidates', 'entries', 'marks', 'health'] as const
export type Seen = Record<(typeof SEEN)[number], string[]>

export const REASONS = ['candidates', 'entries', 'misleading', 'health'] as const
export type Counts = Record<(typeof REASONS)[number], number>

type At = { db: Db; clock: Clock }
const HOUR = 3_600_000
// How long what was found out of the health stands, if nothing is written in the wiki meanwhile.
const FRESH_MS = 10 * 60_000

export const seenOf = (v: unknown): Seen => {
  const o = (v ?? {}) as Partial<Seen>
  return Object.fromEntries(SEEN.map((k) => [k, o[k] ?? []])) as Seen
}
export const together = (a: Seen, b: Seen): Seen =>
  Object.fromEntries(SEEN.map((k) => [k, [...new Set([...a[k], ...b[k]])]])) as Seen

// The marks of misleading that nobody saw to, of what is in force still: with something in its place, or lapsed, it misleads
// nobody.
export async function openMarks({ db, clock }: At, brainId: string) {
  const open = (await markedMisleading(db, brainId)).filter((m) => m.state === 'open' && m.inForce)
  const ids = [...new Set(open.flatMap((m) => (m.kind === 'entry' ? [m.id] : [])))]
  if (ids.length === 0) return open
  const vigent = new Set(
    (
      await db.query<{ id: string }>(
        `SELECT e.id FROM entries e WHERE e.id = ANY($1) AND ${vigentEntry('e', '$2::timestamptz')}`,
        [ids, clock()],
      )
    ).map((r) => r.id),
  )
  return open.filter((m) => m.kind === 'page' || vigent.has(m.id))
}

type State = {
  // Its hours are over from then on.
  from: Date
  enabled: boolean
  // Not when it is archived.
  active: boolean
  enough: number
  lastId: string | null
  seen: Seen
  since: Date | null
  why: Partial<Counts>
  // The last look of the sweep, over in time or not.
  checkedAt: Date | null
  // How many problems of the health were new, and when that was found out. Null: not known.
  healthNew: number | null
  healthAt: Date | null
}
async function stateOf(db: Db, brainId: string): Promise<State | null> {
  const r = await db.one<Row>(
    `SELECT b.status, b.imported_at, coalesce(s.last_closed_at, s.since, b.created_at) AS base, s.last_sleep_id, s.seen,
            s.due_since, s.due_why, s.checked_at, s.health_new, s.health_at
       FROM brains b LEFT JOIN sleep_state s ON s.brain_id = b.id WHERE b.id = $1`,
    [brainId],
  )
  if (!r) return null
  const s = await settingsOf(db, brainId)
  const base = Math.max((r.base as Date).getTime(), (r.imported_at as Date | null)?.getTime() ?? 0)
  return {
    from: new Date(base + s.sleepHours * HOUR),
    enabled: s.sleepEnabled,
    active: r.status === 'active',
    enough: s.sleepEntries,
    lastId: r.last_sleep_id == null ? null : String(r.last_sleep_id),
    seen: seenOf(r.seen),
    since: r.due_since as Date | null,
    why: (r.due_why as Partial<Counts> | null) ?? {},
    checkedAt: r.checked_at as Date | null,
    healthNew: r.health_new as number | null,
    healthAt: r.health_at as Date | null,
  }
}

// `counts`: null when it was not looked at.
export type Due = { since: Date | null; counts: Counts | null }

const reasonsOf = (c: Counts, enough: number) => REASONS.filter((k) => c[k] >= (k === 'entries' ? enough : 1))

// Looks at what is new in a brain and keeps whether a Sleep is due, and since when. And of what was seen it forgets what is
// there no more: it is new if it comes back. `health`: how many problems are new, when it was found out a moment ago; it is
// what takes longest. `write`: not during maintenance.
//
// `skip`: what there was no time to find out, the health or all of it. Not to know is not to have none. What was known stands:
// it is as due as it was, and nothing that was seen is forgotten. And the second time in a row that the health is not found
// out, it is a reason: a wiki so large that its look is never over in time would not be due ever. If there turns out to be
// nothing, whoever asks how it is finds out, with no limit of time.
export async function lookAt(
  at: At,
  brainId: string,
  o: { health?: number; skip?: 'health' | 'all'; write?: boolean } = {},
): Promise<Due> {
  const { db } = at
  const now = at.clock()
  const s = await stateOf(db, brainId)
  if (!s) return { since: null, counts: null }
  const { counts, still, health } =
    o.skip === 'all'
      ? {
          counts: { candidates: 0, entries: 0, misleading: 0, ...s.why, health: 0 },
          still: s.seen,
          health: false,
        }
      : await newIn(at, brainId, s, o)
  if (o.skip) {
    const again = s.checkedAt !== null && s.checkedAt >= s.from && !(s.healthAt && s.healthAt >= s.checkedAt)
    counts.health = s.why.health ?? (again ? 1 : 0)
  }
  const reasons = reasonsOf(counts, s.enough)
  const why = Object.fromEntries(reasons.map((k) => [k, counts[k]]))
  const due = s.enabled && s.active && now >= s.from && reasons.length > 0
  if (o.write === false) return { since: due ? (s.since ?? now) : null, counts }
  // Not over a Sleep that closed meanwhile: what this looked at is from before.
  const kept = await db.one<{ due_since: Date | null }>(
    `INSERT INTO sleep_state AS s (brain_id, since, seen, due_since, due_why, checked_at, health_new, health_at)
     SELECT id, created_at, $2, $3, $4, $5, $6, $7 FROM brains WHERE id = $1
     ON CONFLICT (brain_id) DO UPDATE SET seen = EXCLUDED.seen, due_why = EXCLUDED.due_why,
         due_since = CASE WHEN EXCLUDED.due_since IS NOT NULL THEN coalesce(s.due_since, EXCLUDED.due_since) END,
         checked_at = coalesce(EXCLUDED.checked_at, s.checked_at),
         health_new = coalesce(EXCLUDED.health_new, s.health_new), health_at = coalesce(EXCLUDED.health_at, s.health_at)
       WHERE s.last_sleep_id IS NOT DISTINCT FROM $8
     RETURNING due_since`,
    [
      brainId,
      JSON.stringify(still),
      due ? now : null,
      due ? JSON.stringify(why) : null,
      health || o.skip ? now : null,
      health ? counts.health : null,
      health ? now : null,
      s.lastId,
    ],
  )
  return { since: kept?.due_since ?? null, counts }
}

// How much is new of each thing, and what of the seen is there still. `health`: whether it was gone through now.
async function newIn(
  at: At,
  brainId: string,
  s: State,
  o: { health?: number; skip?: 'health' | 'all' },
): Promise<{ counts: Counts; still: Seen; health: boolean }> {
  const { db } = at
  const now = at.clock()
  const { seen } = s
  const has = (k: keyof Seen) => {
    const set = new Set(seen[k])
    return (x: string) => set.has(x)
  }
  const candidates = (await candidateKeys(at, brainId)).map((c) => c.key)
  const marks = (await openMarks(at, brainId)).map((m) => m.key)
  const health = o.health === undefined && !o.skip ? await problemsNow(at, brainId) : null
  // No more are counted than are enough, and only what is in force: a Sleep is given no other (sleep-pack.ts).
  const params: unknown[] = [brainId, now, [...seen.entries, ...seen.candidates], s.enough]
  const inForce = (await inForceIn(db, brainId, now))('e', (v) => `$${params.push(v)}`)
  const entries = Number(
    (
      await db.one(
        `SELECT count(*)::int AS n FROM (
           SELECT 1 FROM entries e WHERE e.brain_id = $1 AND e.state = 'active' AND NOT e.compiled AND e.type <> 'summary'
              AND ${waitsToCompile('e', 'ARRAY[$1]', '$2')} AND e.id || ':' || e.revision <> ALL($3::text[])
              AND ${inForce} LIMIT $4) x`,
        params,
      )
    )?.n,
  )
  const waiting = seen.entries.length
    ? await db.query<{ id: string; revision: number }>(
        `SELECT id, revision FROM entries WHERE id = ANY($1) AND state = 'active' AND NOT compiled`,
        [seen.entries.map((k) => k.split(':')[0])],
      )
    : []
  const isNew = (k: keyof Seen, list: string[]) => {
    const was = has(k)
    return list.filter((x) => !was(x)).length
  }
  const counts: Counts = {
    candidates: isNew('candidates', candidates),
    entries,
    misleading: isNew('marks', marks),
    health: health
      ? isNew(
          'health',
          health.filter((p) => !p.waits).map((p) => p.key),
        )
      : (o.health ?? 0),
  }
  const still: Seen = {
    candidates: candidates.filter(has('candidates')),
    entries: waiting.map(entryKey).filter(has('entries')),
    marks: marks.filter(has('marks')),
    health: health ? health.map((p) => p.key).filter(has('health')) : seen.health,
  }
  return { counts, still, health: health !== null }
}

export type SleepStatus = {
  enabled: boolean
  due: boolean
  // Null too for who is not a curator, as what made it due may be what somebody marked, and that has no moment (sleep-pack.ts).
  since: string | null
  why: string[]
  // Who is doing one, or a cleanup with permission (`kind`), and until when nobody else can begin another.
  running: { kind?: 'cleanup'; by: Sleep['by']; key: string; since: string; until: string } | null
  // For curators only: how much is new of each, no more entries than are enough (null until its hours are over); from when it
  // may be due; the last one that is over, closed or half done.
  counts?: Counts | null
  nextFrom?: string | null
  last?: SleepTold | null
  // The one that somebody is doing now, with what it has changed so far; a cleanup too, for the curators to stop it.
  current?: SleepTold | null
  // Who is in charge of doing it: for the curators, and for whoever is.
  keeper?: Keeper | null
}

// How it is, for whoever may propose changes: whether one is due, why and who is doing it. The figures and what was done
// are of the curators, also once the brain is archived.
export async function sleepStatus(ctx: Ctx, slug: string): Promise<SleepStatus> {
  const { brain, role } = await inBrain(ctx, { slug })
  await allow(ctx, 'wiki.propose', { role, brainStatus: 'active' }, brain.id)
  const { db } = ctx
  const now = ctx.clock()
  const s = (await stateOf(db, brain.id)) as State
  const on = s.enabled && s.active
  let look: Due = { since: null, counts: null }
  if (on && now >= s.from) {
    const log = await db.one<{ at: Date }>(
      'SELECT at FROM wiki_log WHERE brain_id = $1 ORDER BY at DESC, id DESC LIMIT 1',
      [brain.id],
    )
    const fresh =
      s.healthNew !== null &&
      s.healthAt !== null &&
      now.getTime() - s.healthAt.getTime() < FRESH_MS &&
      !(log && log.at >= s.healthAt)
    look = await lookAt(ctx, brain.id, {
      ...(fresh ? { health: s.healthNew as number } : {}),
      write: !ctx.who.maintenance,
    })
  }
  const due = look.since !== null
  const keeper = await keeperView(ctx, brain.id, on ? look.since : null)
  const open = await runningIn(ctx, brain.id)
  const running = open === null ? null : await sleepView(db, open)
  return {
    enabled: s.enabled,
    due,
    since: role === 'curator' ? (look.since?.toISOString() ?? null) : null,
    why: due ? reasonsOf(look.counts as Counts, s.enough) : [],
    running: running && {
      ...(running.kind ? { kind: running.kind } : {}),
      by: running.by,
      key: running.key,
      since: running.openedAt,
      until: running.until,
    },
    ...(role === 'curator'
      ? {
          counts: look.counts,
          nextFrom: on ? s.from.toISOString() : null,
          last: await lastSleep(ctx, brain, role),
          current: open === null ? null : ((await tellSleeps(ctx, brain, role, [open])).get(open) ?? null),
        }
      : {}),
    ...(role === 'curator' || keeper?.by.id === ctx.who.accountId ? { keeper } : {}),
  }
}

// A round of the sweep of the server: compares entries that wait for it (suspects.ts), and looks at each brain whose hours
// are over, once an hour at most, one after another. One that fails, or takes too long, waits for its next hour.
//
// It looks before its hours are over too, where something of the health was seen and the wiki changed since: what was
// repaired is forgotten, so it is new if it breaks again. What is repaired and breaks again between two looks escapes: nobody
// saw that it was gone, it has the same digest, and it is taken for what the last Sleep left. So does what an entry
// repairs with no change in the wiki (a source that is brought back and forgotten again).
export async function sleepRound(
  db: Db,
  clock: Clock,
  o: { compareMs?: number; checkMs?: number; failed?: (err: unknown) => void } = {},
): Promise<void> {
  const failed = o.failed ?? (() => {})
  await compareRound(db, clock, o.compareMs ?? 5000, failed).catch(failed)
  // Off, or archived, it is due no more: when it is on again, it counts from then.
  await db.query(
    `UPDATE sleep_state s SET due_since = NULL, due_why = NULL FROM brains b LEFT JOIN wiki_settings w ON w.brain_id = b.id
      WHERE b.id = s.brain_id AND s.due_since IS NOT NULL AND (b.status <> 'active' OR NOT coalesce(w.sleep_enabled, true))`,
  )
  await forgetKeepers(db, clock()).catch(failed)
  // As soon as its hours are over, though it was looked at a moment before.
  const brains = await db.query<{ id: string }>(
    `SELECT b.id FROM brains b LEFT JOIN sleep_state s ON s.brain_id = b.id LEFT JOIN wiki_settings w ON w.brain_id = b.id
       CROSS JOIN LATERAL (SELECT greatest(coalesce(s.last_closed_at, s.since, b.created_at), b.imported_at)
                                    + make_interval(hours => coalesce(w.sleep_hours, 24)) AS due) f
      WHERE b.status = 'active' AND coalesce(w.sleep_enabled, true)
        AND (s.checked_at IS NULL OR s.checked_at <= $1::timestamptz - interval '1 hour'
             OR (s.checked_at < f.due AND f.due <= $1::timestamptz))
        AND (f.due <= $1::timestamptz
             OR (jsonb_array_length(coalesce(s.seen -> 'health', '[]')) > 0
                 AND (s.health_at IS NULL
                      OR EXISTS (SELECT 1 FROM wiki_log l WHERE l.brain_id = b.id AND l.at >= s.health_at))))
      ORDER BY s.checked_at NULLS FIRST, b.id`,
    [clock()],
  )
  // Of what takes too long, what can be found out without it: the health is what takes longest.
  for (const { id } of brains)
    for (const skip of [undefined, 'health', 'all'] as const)
      try {
        await db.tx(async (tx) => {
          await tx.query("SELECT set_config('statement_timeout', $1, true)", [String(o.checkMs ?? 5000)])
          await lookAt({ db: tx, clock }, id, skip ? { skip } : {})
        })
        break
      } catch (err) {
        failed(err)
      }
}
