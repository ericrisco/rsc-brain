// What the Activity page draws (spec activity-live): who did what, and where, by quarters of an hour, in the last 24
// hours or in the stretch asked for. Sums, never events: one cell per quarter, doer, place and kind, so a screen can cut
// them by any of the four without asking again.
// Pack rule 7, as the events and the trail answer it: a curator gets everything; anyone else gets every write and change,
// and of the searches and reads only their own (an agent's short key, only what it did itself). What is left out leaves
// nothing behind: no number, no name, no place, no «last time».
import { invalid } from '../core/errors.ts'
import { redact } from '../privacy/redact.ts'
import { FIXED_CLIENT_SQL, NO_PROGRAM_SQL } from './clients.ts'
import { type Ctx, inBrain } from './context.ts'

export const QUARTER_MS = 15 * 60_000
// A day may have 25 hours: the one the clocks go back.
export const PULSE_MAX_MS = 25 * 3_600_000
export const PULSE_WHO = 100
export const PULSE_WHERE = 40
export const RECENT_MINUTES = 5
// What a reader is told instead of the name somebody else gave their key.
export const UNKNOWN_PROGRAM = 'unknown program'
// The areas one search of them brings at most.
export const AREAS_FOUND = 100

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
  // A day the month does not have is refused: the parser would move it on to the next month.
  const day = Date.UTC(Number(v.slice(0, 4)), Number(v.slice(5, 7)) - 1, Number(v.slice(8, 10)))
  const t =
    INSTANT.test(v) && new Date(day).getUTCDate() === Number(v.slice(8, 10)) ? Date.parse(v) : Number.NaN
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

// Whose looks the caller may know of: one rule, for every look that is counted, here only. Null: everybody's.
const mineOf = (ctx: Ctx, own: boolean) =>
  !own ? null : ctx.who.credential.kind === 'short' ? ctx.who.credential.id : ctx.who.accountId
const seen = (ctx: Ctx, own: boolean, param: string) =>
  own
    ? `e.${ctx.who.credential.kind === 'short' ? 'credential_id' : 'account_id'} = ${param}`
    : `${param}::text IS NULL`

// Everything done in the stretch ($1 the brain, $2 to $3 its ends, $4 whose looks), each with its place and the program
// that did it as it was kept then: never the one the key says now, which moves with every later use of it, looks included.
// What was looked at and written comes from the events, so the drawing and the list are the same things. A change to the
// wiki keeps no program: it takes the one of its own event, when every event it could be says the same.
const didSql = (looks: string) => `did AS (
        SELECT e.at, e.account_id, e.credential_id, e.client, true AS kept,
               CASE e.kind WHEN 'read' THEN 'reads' WHEN 'search' THEN 'searches' ELSE 'writes' END AS kind,
               CASE WHEN e.kind <> 'read' THEN 0
                    WHEN e.target_id NOT LIKE 'ent\\_%' AND e.label ~ '^[0-9]{1,9} pages$'
                      THEN split_part(e.label, ' ', 1)::int ELSE 1 END AS pages,
               CASE WHEN e.kind = 'read' THEN e.target_id END AS target,
               CASE WHEN e.kind LIKE 'entry.%' OR e.target_id LIKE 'ent\\_%' THEN 'journal'
                    WHEN e.kind = 'search' OR e.label ~ '^[0-9]{1,9} pages$' THEN 'several' END AS place
          FROM events e
         WHERE e.brain_id = $1 AND e.at >= $2 AND e.at < $3
           AND (e.kind LIKE 'entry.%' OR (e.kind IN ('read', 'search') AND ${looks}))
        UNION ALL
        SELECT l.at, l.actor_id, l.credential_id, w.client, w.client IS NOT NULL, 'wiki', 0, NULL,
               coalesce((SELECT CASE WHEN count(DISTINCT split_part(x, '/', 1)) = 1
                                     THEN 'area:' || min(split_part(x, '/', 1)) END FROM unnest(l.pages) x), 'several')
          FROM wiki_log l LEFT JOIN LATERAL (
                 SELECT CASE WHEN count(DISTINCT coalesce(e.client, '')) = 1 THEN min(e.client) END AS client
                   FROM events e
                  WHERE e.brain_id = $1 AND e.kind = 'wiki.changed' AND e.at >= l.at
                    AND e.at < l.at + interval '1 minute' AND e.credential_id = l.credential_id
                    AND e.account_id = l.actor_id AND e.target_id IS NOT DISTINCT FROM l.proposal_id
                    AND e.label = left(l.summary, 200)) w ON true
         WHERE l.brain_id = $1 AND l.at >= $2 AND l.at < $3),
     placed AS (
        SELECT d.*, coalesce(d.place, 'area:' || split_part(p.address, '/', 1), 'gone') AS put
          FROM did d LEFT JOIN pages p ON p.id = d.target AND p.brain_id = $1 AND d.place IS NULL)`

export async function brainPulse(
  ctx: Ctx,
  slug: string,
  // `area`: one that is there whatever its use, when something was done in it.
  o: { since?: string; until?: string; area?: string } = {},
): Promise<Pulse> {
  const now = ctx.clock()
  const { since, until } = stretchOf(now.getTime(), o)
  const { brain, role } = await inBrain(ctx, { slug })
  const { db } = ctx
  const own = role !== 'curator'
  const mine = mineOf(ctx, own)

  const rows = await db.query(
    `WITH ${didSql(seen(ctx, own, '$4'))}
     SELECT floor(extract(epoch FROM d.at - $2) / ${QUARTER_MS / 1000})::int AS quarter,
            d.account_id, a.name, a.kind = 'service' AS service,
            CASE WHEN d.kept THEN d.client ELSE ${FIXED_CLIENT_SQL} END AS client,
            CASE WHEN c.kind <> 'web' AND ${NO_PROGRAM_SQL} THEN c.name END AS key_name, d.put AS place,
            d.kind, count(*)::int AS times, sum(d.pages)::int AS pages, max(d.at) AS last_at,
            count(*) FILTER (WHERE d.at > $5::timestamptz - interval '${RECENT_MINUTES} minutes' AND d.at <= $5)::int
              AS recent
       FROM placed d LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN credentials c ON c.id = d.credential_id
            LEFT JOIN oauth_grants g ON g.id = c.grant_id
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8 ORDER BY 1, 2, 5, 7, 8, 6`,
    [brain.id, since, until, mine, now],
  )
  const last = await db.one<{ at: Date | null }>(
    `SELECT greatest(
        (SELECT e.at FROM events e WHERE e.brain_id = $1 AND e.kind IN ('read', 'search') AND ${seen(ctx, own, '$2')}
          ORDER BY e.at DESC LIMIT 1),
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
    // The name someone gave their key is for them and for who curates: to anyone else, a program unknown.
    const client =
      own && id !== ctx.who.accountId && r.key_name != null && nameOf(r.client) === nameOf(r.key_name)
        ? UNKNOWN_PROGRAM
        : nameOf(r.client)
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
  if (o.area && places.has(`area:${o.area}`)) kept.add(`area:${o.area}`)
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
  if (areas.length > kept.size)
    where.push({ kind: 'rest', area: null, title: null, areas: areas.length - kept.size })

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

export type FoundAreas = { total: number; items: { area: string; title: string | null; times: number }[] }

const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// Every area something was done in, the busiest first, or the ones whose name or address holds the words: to choose one
// that the drawing has no room for. Counted by the same rule as the drawing.
export async function pulseAreas(
  ctx: Ctx,
  slug: string,
  o: { since?: string; until?: string; q?: string } = {},
): Promise<FoundAreas> {
  const { since, until } = stretchOf(ctx.clock().getTime(), o)
  const { brain, role } = await inBrain(ctx, { slug })
  const own = role !== 'curator'
  const rows = await ctx.db.query(
    `WITH ${didSql(seen(ctx, own, '$4'))},
     used AS (SELECT substr(put, 6) AS area, count(*)::int AS times FROM placed WHERE put LIKE 'area:%' GROUP BY 1)
     SELECT u.area, u.times, p.title FROM used u
       LEFT JOIN pages p ON p.brain_id = $1 AND p.address = u.area AND p.status <> 'retired'
      ORDER BY u.times DESC, u.area`,
    [brain.id, since, until, mineOf(ctx, own)],
  )
  const words = plain(o.q ?? '')
    .split(/\s+/)
    .filter(Boolean)
  const found = rows
    .map((r) => ({
      area: String(r.area),
      title: r.title == null ? null : String(r.title),
      times: Number(r.times),
    }))
    .filter((a) => {
      const said = plain(`${a.title ?? ''} ${a.area}`)
      return words.every((x) => said.includes(x))
    })
  return { total: found.length, items: found.slice(0, AREAS_FOUND) }
}
