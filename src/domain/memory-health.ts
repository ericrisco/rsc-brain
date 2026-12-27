// Memory health (spec learning-memory E, plan §11.2.8): how much of what the brain shows its agents is used, cut by
// type, way and origin; the weekly series; the sessions that did not say; what moved from neutral; the most used and the
// most useful; the candidates to a page of the wiki; what misled with its note; what lapses soon; the last
// Sleep; and the silence. One function for the web and the API (CA-E2); curators only
// (CA-E3). The evidence of one item (CA-C19): everything for a curator, only one's own facts and no counts for others.
import { denied, invalid, notFound } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import { type CandidateLine, candidatesOf } from './candidates.ts'
import { type Ctx, inBrain } from './context.ts'
import { saidByAgents } from './evidence.ts'
import { lapsesAt, vigentEntry } from './lapse.ts'
import { dayIn } from './sessions.ts'
import { lastSleep, type SleepTold } from './sleep-told.ts'
import { short, usefulSql } from './value.ts'

export type Cut = { key: string; used: number; shown: number; rate: number | null }
export type MemoryHealth = {
  window: { from: string; to: string; weeks: number }
  usage: { rate: number | null; used: number; shown: number; byType: Cut[]; byVia: Cut[]; byOrigin: Cut[] }
  sessions: { declared: number; undeclared: number }
  weeks: {
    week: string
    used: number
    shown: number
    rate: number | null
    declared: number
    undeclared: number
    facts: number
  }[]
  moved: { entries: number; pages: number }
  // A page also says its address, where the web opens it (usability T2, U-1).
  mostUsed: {
    kind: 'entry' | 'page'
    id: string
    title: string
    for: string
    against: string
    address?: string
  }[]
  // The entries in force and the pages worth more than neutral for what use says of them (C3), up to 10.
  mostUseful: {
    kind: 'entry' | 'page'
    id: string
    title: string
    for: string
    against: string
    address?: string
    usefulness: number
  }[]
  misleading: {
    kind: 'entry' | 'page'
    id: string
    title: string
    note: string
    at: string
    links: { correct: string; edit: string; forget: string }
    // Who marked it (the account, and the session or run), and what became of it since (usability T2, U-4).
    by: { name: string; session: string }
    state: 'open' | 'corrected' | 'forgotten'
  }[]
  expiringSoon: { id: string; title: string; type: string; lapsesAt: string }[]
  awaitingReview: 0 // no change waits for a review; for the clients that read it
  // The entries use has earned a page for (candidates.ts), the most useful first: how many, and up to 20 of them.
  candidates: {
    count: number
    items: CandidateLine[]
  }
  // The last there was; whether one is due is asked apart (sleep-due.ts).
  sleep: SleepTold | null
  // What a later version brings: nothing now.
  availableFrom: Record<string, never>
  silence: { lastFactAt: string | null; alert: boolean }
}

const DAY = 86_400_000
const rate = (used: number, shown: number) => (shown === 0 ? null : used / shown)
const plusDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const mondayOf = (day: string) => plusDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString())
// Only curators read the panel; anyone else who can read the brain is told so (CA-E3).
const curatorsOnly = () => denied('Only curators see Memory use.', 'Ask a curator of the brain.')

export function weeksOf(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 12
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 52)
    throw invalid('"weeks" is a whole number from 1 to 52.', 'Send weeks=12, or leave it out.')
  return n
}

export type Misled = {
  // Its line of evidence.
  key: string
  kind: 'entry' | 'page'
  id: string
  title: string
  // Of a page; '' of an entry.
  address: string
  note: string
  at: Date
  // Who said it: the name of the account, and the session or run.
  by: string
  session: string
  // What became of it since: a person corrected it, or it was forgotten.
  state: 'open' | 'corrected' | 'forgotten'
  // Neither superseded, forgotten nor retired.
  inForce: boolean
}

// What was marked as misleading in a brain, the first first. `only`: SQL about the mark (`e`), with its parameters from $2.
// What people corrected is gathered once, and not looked for among the entries of the brain for each mark.
export async function markedMisleading(
  db: Db,
  brainId: string,
  only: { sql: string; params: unknown[] } = { sql: 'true', params: [] },
): Promise<Misled[]> {
  const rows = await db.query<Row>(
    `WITH said AS MATERIALIZED (
       SELECT r.ref, max(c.created_at) AS at FROM entries c CROSS JOIN LATERAL unnest(c.refs) r(ref)
        WHERE c.brain_id = $1 AND c.type = 'correction' AND c.state = 'active' GROUP BY r.ref)
     SELECT e.id, e.item_kind, e.item_id, e.note, e.at, coalesce(n.title, g.title) AS title, g.address, a.name AS by_name,
            e.evidence_key, n.state AS entry_state, coalesce(se.at >= e.at, false) OR coalesce(sp.at >= e.at, false) AS corrected,
            coalesce(n.state = 'active' AND n.superseded_by IS NULL, g.status IN ('current', 'stale'), false) AS in_force
       FROM evidence e
       JOIN accounts a ON a.id = e.account_id
       LEFT JOIN entries n ON e.item_kind = 'entry' AND n.id = e.item_id
       LEFT JOIN pages g ON e.item_kind = 'page' AND g.id = e.item_id
       LEFT JOIN said se ON se.ref = 'entry:' || e.item_id
       LEFT JOIN said sp ON sp.ref = 'page:' || g.address
      WHERE e.brain_id = $1 AND e.fact = 'misleading' AND ${only.sql}
      ORDER BY e.at, e.id`,
    [brainId, ...only.params],
  )
  return rows.map((r) => ({
    key: String(r.id),
    kind: r.item_kind as Misled['kind'],
    id: String(r.item_id),
    title: String(r.title ?? ''),
    address: String(r.address ?? ''),
    note: String(r.note ?? ''),
    at: r.at as Date,
    by: String(r.by_name),
    session: String(r.evidence_key),
    state: r.entry_state === 'forgotten' ? 'forgotten' : r.corrected ? 'corrected' : 'open',
    inForce: Boolean(r.in_force),
  }))
}

export async function memoryHealth(
  ctx: Ctx,
  slug: string,
  o: { weeks?: number | string | undefined } = {},
): Promise<MemoryHealth> {
  const { brain, role } = await inBrain(ctx, { slug })
  if (role !== 'curator') throw curatorsOnly()
  const db = ctx.db
  const tz = ctx.tz ?? 'UTC'
  const now = ctx.clock()
  // Checked once the caller may read the panel: a non-member gets the 404 of a brain, whatever it asked.
  const weeks = typeof o.weeks === 'number' ? o.weeks : weeksOf(o.weeks)
  const current = mondayOf(dayIn(tz, now))
  const from = plusDays(current, -7 * (weeks - 1))
  const to = plusDays(current, 6)
  const p = [brain.id, from, to, tz]
  // A session counts in the week it closed, in the installation's zone; compiling and Sleep never count.
  const closedWeek = "date_trunc('week', (s.closed_at AT TIME ZONE $4))::date"
  const items = await db.query<{
    week: string
    item_type: string
    via: string
    origin: string
    used: boolean
  }>(
    // Before v0.16 a page also said here whether a person had seen it.
    `SELECT ${closedWeek}::text AS week, i.item_type, i.via, i.used,
            CASE i.item_kind WHEN 'page' THEN 'page_reviewed' ELSE i.origin END AS origin
       FROM session_items i JOIN sessions s ON s.id = i.session_id
      WHERE i.brain_id = $1 AND s.work = 'task' AND s.declared AND ${closedWeek} BETWEEN $2::date AND $3::date`,
    p,
  )
  const cut = (k: 'item_type' | 'via' | 'origin'): Cut[] => {
    const m = new Map<string, { used: number; shown: number }>()
    for (const r of items) {
      const c = m.get(r[k]) ?? { used: 0, shown: 0 }
      c.shown += 1
      if (r.used) c.used += 1
      m.set(r[k], c)
    }
    return [...m]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, c]) => ({ key, used: c.used, shown: c.shown, rate: rate(c.used, c.shown) }))
  }
  const used = items.filter((r) => r.used).length
  const sessions = await db.query<{ week: string; declared: boolean; n: number }>(
    `SELECT ${closedWeek}::text AS week, s.declared, count(*)::int AS n FROM sessions s
      WHERE s.brain_id = $1 AND s.work = 'task' AND s.status <> 'open' AND s.closed_at IS NOT NULL
        AND ${closedWeek} BETWEEN $2::date AND $3::date
      GROUP BY 1, 2`,
    p,
  )
  const facts = await db.query<{ week: string; n: number }>(
    `SELECT date_trunc('week', (at AT TIME ZONE $4))::date::text AS week, count(*)::int AS n FROM evidence e
      WHERE ${saidByAgents('e')} AND brain_id = $1 AND date_trunc('week', (at AT TIME ZONE $4))::date BETWEEN $2::date AND $3::date GROUP BY 1`,
    p,
  )
  const series = Array.from({ length: weeks }, (_, i) => {
    const week = plusDays(from, 7 * i)
    const these = items.filter((r) => r.week === week)
    const u = these.filter((r) => r.used).length
    const sum = (declared: boolean) =>
      sessions.filter((s) => s.week === week && s.declared === declared).reduce((a, s) => a + s.n, 0)
    return {
      week,
      used: u,
      shown: these.length,
      rate: rate(u, these.length),
      declared: sum(true),
      undeclared: sum(false),
      facts: facts.find((f) => f.week === week)?.n ?? 0,
    }
  })

  const moved = await db.one<{ entries: number; pages: number }>(
    `SELECT (SELECT count(*)::int FROM entries WHERE brain_id = $1 AND (ev_for <> 1 OR ev_against <> 1)) AS entries,
            (SELECT count(*)::int FROM pages WHERE brain_id = $1 AND (ev_for <> 1 OR ev_against <> 1)) AS pages`,
    [brain.id],
  )
  const mostUsed = await db.query<{
    kind: 'entry' | 'page'
    id: string
    title: string
    for: string
    against: string
    address: string | null
  }>(
    `SELECT kind, id, title, f AS for, a AS against, address FROM (
       SELECT 'entry' AS kind, id, title, ev_for AS n, ev_for::text AS f, ev_against::text AS a, NULL::text AS address
         FROM entries WHERE brain_id = $1 AND ev_for > 1 AND state <> 'purged'
       UNION ALL
       SELECT 'page', id, title, ev_for, ev_for::text, ev_against::text, address FROM pages WHERE brain_id = $1 AND ev_for > 1
     ) x ORDER BY n DESC, id LIMIT 10`,
    [brain.id],
  )
  const mostUseful = await db.query<{
    kind: 'entry' | 'page'
    id: string
    title: string
    for: string
    against: string
    address: string | null
    usefulness: number
  }>(
    `SELECT kind, id, title, f::text AS for, a::text AS against, address, usefulness FROM (
       SELECT 'entry' AS kind, e.id, e.title, e.ev_for AS f, e.ev_against AS a, NULL::text AS address, ${usefulSql('e')} AS usefulness
         FROM entries e WHERE e.brain_id = $1 AND e.ev_for > e.ev_against AND ${vigentEntry('e', '$2::timestamptz')}
       UNION ALL
       SELECT 'page', p.id, p.title, p.ev_for, p.ev_against, p.address, ${usefulSql('p')}
         FROM pages p WHERE p.brain_id = $1 AND p.ev_for > p.ev_against AND p.status IN ('current', 'stale')
     ) x ORDER BY usefulness DESC, f DESC, id LIMIT 10`,
    [brain.id, now],
  )
  const candidates = await candidatesOf(db, brain.id, now)
  const misleading = (
    await markedMisleading(db, brain.id, {
      sql: '(e.at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date',
      params: [from, to, tz],
    })
  ).map((m) => {
    const { kind, id, address } = m
    const base = `/b/${brain.slug}`
    const links =
      kind === 'entry'
        ? {
            correct: `${base}/journal/correct?entry=${id}`,
            edit: `${base}/journal/entries/${id}`,
            forget: `${base}/journal/entries/${id}`,
          }
        : {
            correct: `${base}/journal/correct?page=${encodeURIComponent(address)}`,
            edit: `${base}/pages/${address}`,
            forget: `${base}/pages/${address}`,
          }
    return {
      kind,
      id,
      title: m.title,
      // A page's address, for the web to open it (closing review T2-R4).
      ...(kind === 'page' ? { address } : {}),
      note: m.note,
      at: iso(m.at),
      links,
      by: { name: m.by, session: m.session },
      state: m.state,
    }
  })
  const expiringSoon = (
    await db.query<Row>(
      `SELECT * FROM (SELECT e.id, e.title, e.type, ${lapsesAt('e')} AS lapses FROM entries e
         WHERE e.brain_id = $1 AND ${vigentEntry('e', '$2::timestamptz')}) x
        WHERE lapses > $2::timestamptz AND lapses <= $2::timestamptz + interval '7 days'
        ORDER BY lapses, id`,
      [brain.id, now],
    )
  ).map((r) => ({ id: String(r.id), title: String(r.title), type: String(r.type), lapsesAt: iso(r.lapses) }))
  const silence = await db.one<{ last: Date | null; alert: boolean }>(
    `SELECT (SELECT max(at) FROM evidence e WHERE brain_id = $1 AND ${saidByAgents('e')}) AS last,
            coalesce((SELECT silence_at > $2::timestamptz - interval '7 days' FROM memory_alerts WHERE brain_id = $1), false) AS alert`,
    [brain.id, now],
  )
  return {
    window: { from, to, weeks },
    usage: {
      rate: rate(used, items.length),
      used,
      shown: items.length,
      byType: cut('item_type'),
      byVia: cut('via'),
      byOrigin: cut('origin'),
    },
    sessions: {
      declared: sessions.filter((s) => s.declared).reduce((a, s) => a + s.n, 0),
      undeclared: sessions.filter((s) => !s.declared).reduce((a, s) => a + s.n, 0),
    },
    weeks: series,
    moved: { entries: moved?.entries ?? 0, pages: moved?.pages ?? 0 },
    mostUsed: mostUsed.map((r) => ({
      kind: r.kind,
      id: r.id,
      title: r.title,
      for: r.for,
      against: r.against,
      ...(r.address ? { address: r.address } : {}),
    })),
    mostUseful: mostUseful.map(({ address, usefulness, ...r }) => ({
      ...r,
      ...(address ? { address } : {}),
      usefulness: short(usefulness),
    })),
    misleading,
    expiringSoon,
    awaitingReview: 0,
    candidates: {
      count: candidates.length,
      items: candidates.slice(0, 20).map((x) => ({ ...x, usefulness: short(x.usefulness) })),
    },
    sleep: await lastSleep(ctx, brain, role),
    availableFrom: {},
    silence: { lastFactAt: silence?.last ? iso(silence.last) : null, alert: Boolean(silence?.alert) },
  }
}

export type ItemEvidence = {
  counts: { for: string; against: string; againstError: string } | null
  facts: {
    fact: string
    side: 'for' | 'against'
    weight: string
    error: boolean
    at: string
    session: string
    note?: string
  }[]
}

// The evidence of one entry or page of a brain (CA-C19, pack rule 7): a curator sees every line and the counts; anyone
// else who can read the brain only the lines of their own sessions (a short key: its own credential's; else the
// account's) and no counts, which would tell what others did.
export async function itemEvidence(ctx: Ctx, slug: string, id: string): Promise<ItemEvidence> {
  const { brain, role } = await inBrain(ctx, { slug })
  const db = ctx.db
  const item = await db.one<{ f: string; a: string; e: string; state: string | null }>(
    `SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, state FROM entries
      WHERE id = $2 AND brain_id = $1 AND state <> 'purged'
     UNION ALL SELECT ev_for::text, ev_against::text, ev_against_error::text, NULL FROM pages WHERE id = $2 AND brain_id = $1`,
    [brain.id, id],
  )
  if (!item) throw notFound('entry or page')
  // A forgotten entry answers a non-curator byte for byte as an id that does not exist (review round 3, H-3; closing
  // review T2-R1): no one learns which ids are forgotten entries.
  if (item.state === 'forgotten' && role !== 'curator') throw notFound('entry or page')
  const curator = role === 'curator'
  const params: unknown[] = [brain.id, id]
  let mine = ''
  if (!curator) {
    if (ctx.who.credential.kind === 'short') {
      // What it gave, and what its service gave closing its session; never by the run, which it shares with other keys.
      // Nor the line that takes back an «unused» of another key: it would tell that the other did not use it.
      const own = (l: string) =>
        `(${l}.credential_id = $3 OR ${l}.session_id IN (SELECT id FROM sessions WHERE credential_id = $3))`
      params.push(ctx.who.credential.id)
      mine = `AND ${own('f')} AND (f.retracts IS NULL
        OR EXISTS (SELECT 1 FROM evidence r WHERE r.id = f.retracts AND ${own('r')}))`
    } else {
      params.push(ctx.who.accountId)
      mine = 'AND f.account_id = $3'
    }
  }
  const rows = await db.query<Row>(
    `SELECT f.fact, f.side, f.weight::text AS weight, f.error, f.at, f.evidence_key, f.note FROM evidence f
      WHERE f.brain_id = $1 AND f.item_id = $2 ${mine} ORDER BY f.at, f.id`,
    params,
  )
  return {
    counts: curator ? { for: item.f, against: item.a, againstError: item.e } : null,
    facts: rows.map((r) => ({
      fact: String(r.fact),
      side: r.side as 'for' | 'against',
      weight: String(r.weight),
      error: Boolean(r.error),
      at: iso(r.at),
      session: String(r.evidence_key),
      ...(r.note ? { note: String(r.note) } : {}),
    })),
  }
}
