// What the Activity page draws (spec activity-live): who did what, and where, by quarters of an hour, in the last 24
// hours or in the stretch asked for. Sums, never events: one cell per quarter, doer, place and kind, so a screen can cut
// them by any of the four without asking again.
// Pack rule 7, as the events and the trail answer it: a curator gets everything; anyone else gets every write and change,
// and of the searches and reads only their own (an agent's short key, only what it did itself). What is left out leaves
// nothing behind: no number, no name, no place, no «last time».
import { invalid } from '../core/errors.ts'
import { redact } from '../privacy/redact.ts'
import { CLIENT_SQL } from './clients.ts'
import { type Ctx, inBrain } from './context.ts'

export const QUARTER_MS = 15 * 60_000
// A day may have 25 hours: the one the clocks go back.
export const PULSE_MAX_MS = 25 * 3_600_000
export const PULSE_WHO = 40
export const PULSE_WHERE = 40
export const RECENT_MINUTES = 5
// A change to more pages than this is said to be in several areas without looking where each one is.
const LOOKED_UP = 50

// The same names as the kinds of the feed (web/src/lib/activity.ts).
export const PULSE_KINDS = ['reads', 'searches', 'writes', 'wiki'] as const
export type PulseKind = (typeof PULSE_KINDS)[number]

// Who did it: a person with one of their programs. `rest`: `keys` of them, the least busy, together.
export type Doer = {
  kind: 'who' | 'rest'
  id: string | null
  name: string | null
  client: string | null
  service: boolean
  lastAt: string
  keys: number
}
// Where: an area of the wiki (the first part of an address), the journal, several areas at once (a search, a copy, a
// change to pages of several), pages that are gone, or the least busy areas together (`areas` of them).
export type Place = {
  kind: 'area' | 'journal' | 'several' | 'gone' | 'rest'
  area: string | null
  title: string | null
  areas: number
}
// The quarter (from `since`), the doer and the place (their positions in `who` and `where`), the kind, how many times,
// and, for reads, how many pages: one copy of the wiki is one time and all its pages.
export type Cell = [
  quarter: number,
  who: number,
  where: number,
  kind: PulseKind,
  times: number,
  pages: number,
]
export type Pulse = {
  now: string
  since: string
  until: string
  // Whether the reads and searches are only the caller's own.
  own: boolean
  // The last of these things there was, however long ago; null when there never was one.
  lastAt: string | null
  recent: { minutes: number } & Record<PulseKind, number>
  who: Doer[]
  where: Place[]
  cells: Cell[]
}

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/

function instantOf(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined
  const t = INSTANT.test(v) ? Date.parse(v) : Number.NaN
  if (Number.isNaN(t))
    throw invalid(`"${name}" is not an instant.`, 'Send one such as 2026-10-29T10:00:00Z, or leave it out.')
  return t
}

const DAY_MS = 24 * 3_600_000
const floor = (t: number) => Math.floor(t / QUARTER_MS) * QUARTER_MS
const ceil = (t: number) => Math.ceil(t / QUARTER_MS) * QUARTER_MS

function stretchOf(now: number, o: { since?: string; until?: string }): { since: Date; until: Date } {
  const from = instantOf('since', o.since)
  const to = instantOf('until', o.until)
  // The running quarter is the last one: it ends after now.
  const until =
    to !== undefined ? ceil(to) : from !== undefined ? floor(from) + DAY_MS : floor(now) + QUARTER_MS
  const since = from !== undefined ? floor(from) : until - DAY_MS
  if (until <= since) throw invalid('"until" is not after "since".', 'Send them the other way round.')
  if (until - since > PULSE_MAX_MS)
    throw invalid('The stretch is longer than 25 hours.', 'Ask for a day at most at a time.')
  return { since: new Date(since), until: new Date(until) }
}

export async function brainPulse(
  ctx: Ctx,
  slug: string,
  o: { since?: string; until?: string } = {},
): Promise<Pulse> {
  const now = ctx.clock()
  const { since, until } = stretchOf(now.getTime(), o)
  const { brain, role } = await inBrain(ctx, { slug })
  const { db } = ctx
  const own = role !== 'curator'
  const short = ctx.who.credential.kind === 'short'
  // One rule for every look that is counted, here only.
  const seen = (param: string) =>
    own ? `t.${short ? 'credential_id' : 'account_id'} = ${param}` : `${param}::text IS NULL`
  const mine = own ? (short ? ctx.who.credential.id : ctx.who.accountId) : null

  const rows = await db.query(
    `WITH did AS (
        SELECT t.at, t.account_id, t.credential_id, NULL::text AS client,
               CASE t.kind WHEN 'read' THEN 'reads' ELSE 'searches' END AS kind,
               CASE WHEN t.kind = 'read' THEN cardinality(t.result_ids) ELSE 0 END AS pages,
               CASE WHEN t.kind = 'read' AND cardinality(t.result_ids) = 1 THEN t.result_ids[1] END AS target,
               CASE WHEN t.kind = 'read' AND cardinality(t.result_ids) = 1 THEN NULL ELSE 'several' END AS place
          FROM trail t
         WHERE t.brain_id = $1 AND t.at >= $2 AND t.at < $3 AND t.kind IN ('read', 'search') AND ${seen('$4')}
        UNION ALL
        SELECT e.at, e.account_id, e.credential_id, e.client, 'writes', 0, NULL, 'journal'
          FROM events e
         WHERE e.brain_id = $1 AND e.at >= $2 AND e.at < $3 AND e.kind LIKE 'entry.%'
        UNION ALL
        SELECT l.at, l.actor_id, l.credential_id, NULL, 'wiki', 0, NULL,
               coalesce(CASE WHEN cardinality(l.pages) <= ${LOOKED_UP} THEN
                 (SELECT CASE WHEN count(DISTINCT split_part(p.address, '/', 1)) = 1
                              THEN 'area:' || min(split_part(p.address, '/', 1)) END
                    FROM pages p WHERE p.id = ANY(l.pages) AND p.brain_id = $1) END, 'several')
          FROM wiki_log l
         WHERE l.brain_id = $1 AND l.at >= $2 AND l.at < $3)
     SELECT floor(extract(epoch FROM d.at - $2) / ${QUARTER_MS / 1000})::int AS quarter,
            d.account_id, a.name, a.kind = 'service' AS service, coalesce(${CLIENT_SQL}, d.client) AS client,
            coalesce(d.place, CASE WHEN d.target LIKE 'ent\\_%' THEN 'journal'
                                   ELSE coalesce('area:' || split_part(p.address, '/', 1), 'gone') END) AS place,
            d.kind, count(*)::int AS times, sum(d.pages)::int AS pages, max(d.at) AS last_at,
            count(*) FILTER (WHERE d.at > $5::timestamptz - interval '${RECENT_MINUTES} minutes' AND d.at <= $5)::int
              AS recent
       FROM did d LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN credentials c ON c.id = d.credential_id
            LEFT JOIN oauth_grants g ON g.id = c.grant_id LEFT JOIN pages p ON p.id = d.target AND p.brain_id = $1
      GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2, 5, 6, 7`,
    [brain.id, since, until, mine, now],
  )
  const last = await db.one<{ at: Date | null }>(
    `SELECT greatest(
        (SELECT t.at FROM trail t WHERE t.brain_id = $1 AND t.kind IN ('read', 'search') AND ${seen('$2')}
          ORDER BY t.at DESC LIMIT 1),
        (SELECT e.at FROM events e WHERE e.brain_id = $1 AND e.kind LIKE 'entry.%' ORDER BY e.at DESC LIMIT 1),
        (SELECT l.at FROM wiki_log l WHERE l.brain_id = $1 ORDER BY l.at DESC LIMIT 1)) AS at`,
    [brain.id, mine],
  )

  const recent = { minutes: RECENT_MINUTES, reads: 0, searches: 0, writes: 0, wiki: 0 }
  // What a key stored before its names were cleaned on the way in is cleaned on the way out (domain/clients.ts).
  const clean = new Map<string, string>()
  const nameOf = (v: unknown): string | null => {
    if (v == null) return null
    const raw = String(v)
    const known = clean.get(raw) ?? redact(raw).text.slice(0, 200)
    clean.set(raw, known)
    return known
  }
  type Did = { quarter: number; who: string; place: string; kind: PulseKind; times: number; pages: number }
  const dids: Did[] = []
  const doers = new Map<string, Doer & { times: number }>()
  const places = new Map<string, number>()
  for (const r of rows) {
    const id = r.account_id == null ? null : String(r.account_id)
    const client = nameOf(r.client)
    const who = JSON.stringify([id, client])
    const at = (r.last_at as Date).toISOString()
    const d = {
      quarter: Number(r.quarter),
      who,
      place: String(r.place),
      kind: r.kind as PulseKind,
      times: Number(r.times),
      pages: Number(r.pages),
    }
    dids.push(d)
    recent[d.kind] += Number(r.recent)
    places.set(d.place, (places.get(d.place) ?? 0) + d.times)
    const known = doers.get(who)
    if (known) {
      known.times += d.times
      if (at > known.lastAt) known.lastAt = at
    } else
      doers.set(who, {
        kind: 'who',
        id,
        name: r.name == null ? null : String(r.name),
        client,
        service: r.service === true,
        lastAt: at,
        keys: 1,
        times: d.times,
      })
  }

  // The busiest keep their own place; the rest are added up in one, the last.
  const byUse = [...doers].sort(([a, x], [b, y]) => y.times - x.times || (a < b ? -1 : 1))
  const restWho = byUse.slice(PULSE_WHO)
  const who: Doer[] = byUse.slice(0, PULSE_WHO).map(([, { times: _, ...d }]) => d)
  const whoAt = new Map(byUse.slice(0, PULSE_WHO).map(([k], i) => [k, i]))
  if (restWho.length)
    who.push({
      kind: 'rest',
      id: null,
      name: null,
      client: null,
      service: false,
      lastAt: restWho
        .map(([, d]) => d.lastAt)
        .sort()
        .at(-1) as string,
      keys: restWho.length,
    })
  const used = [...places].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
  const areas = used.filter(([k]) => k.startsWith('area:'))
  const kept = new Set(areas.slice(0, PULSE_WHERE).map(([k]) => k))
  const shown = used.filter(([k]) => !k.startsWith('area:') || kept.has(k))
  const names = [...kept].map((k) => k.slice(5))
  const titles = new Map(
    (names.length
      ? await db.query(
          "SELECT address, title FROM pages WHERE brain_id = $1 AND address = ANY($2) AND status <> 'retired'",
          [brain.id, names],
        )
      : []
    ).map((r) => [String(r.address), String(r.title)]),
  )
  const where: Place[] = shown.map(([k]) =>
    k.startsWith('area:')
      ? { kind: 'area', area: k.slice(5), title: titles.get(k.slice(5)) ?? null, areas: 1 }
      : { kind: k as Place['kind'], area: null, title: null, areas: 0 },
  )
  const whereAt = new Map(shown.map(([k], i) => [k, i]))
  if (areas.length > PULSE_WHERE)
    where.push({ kind: 'rest', area: null, title: null, areas: areas.length - PULSE_WHERE })

  const cells = new Map<string, Cell>()
  for (const d of dids) {
    const a = whoAt.get(d.who) ?? PULSE_WHO
    const b = whereAt.get(d.place) ?? where.length - 1
    const k = `${d.quarter} ${a} ${b} ${d.kind}`
    const c = cells.get(k)
    if (c) {
      c[4] += d.times
      c[5] += d.pages
    } else cells.set(k, [d.quarter, a, b, d.kind, d.times, d.pages])
  }
  return {
    now: now.toISOString(),
    since: since.toISOString(),
    until: until.toISOString(),
    own,
    lastAt: last?.at ? new Date(last.at).toISOString() : null,
    recent,
    who,
    where,
    cells: [...cells.values()],
  }
}
