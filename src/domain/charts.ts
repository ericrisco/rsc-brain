// What the overview of a brain draws (spec overview-charts): how much it is used and by which keys, how the wiki grows,
// what it is made of, its areas and its most read pages, in the last 24 hours or the last 7, 30 or 90 days.
// Pack rule 7: someone who is not a curator never learns about other people's searches and reads, so for them the use
// counts only what their own keys did (`own`), as the trail answers them. The rest any member may see: it is the wiki.
import { invalid } from '../core/errors.ts'
import { CLIENT_SQL } from './clients.ts'
import { type Ctx, inBrain } from './context.ts'
import { TRAIL_DAYS } from './trail.ts'

export const CHART_DAYS = [1, 7, 30, 90] as const
export type ChartDays = (typeof CHART_DAYS)[number]
export const CHART_AREAS = 60
export const CHART_TOP = 8

export type Use = { reads: number; searches: number; contexts: number }
export type Charts = {
  days: ChartDays
  step: 'hour' | 'day'
  // Whether the use counts only what the caller's own keys did.
  own: boolean
  // One point a step, oldest first: `at` is an instant for an hour, a date (YYYY-MM-DD) for a day. `pages` and
  // `entries` are how many there were at its end; `changes`, how many the wiki had in it.
  points: ({ at: string; changes: number; pages: number; entries: number } & Use)[]
  // The same length of time just before, up to the same moment; null when the brain is newer or it is not kept.
  before: { uses: number; changes: number } | null
  keys: ({ name: string; who: string; lastAt: string } & Use)[]
  keysLeft: { keys: number; uses: number }
  types: { type: string; current: number; stale: number; superseded: number }[]
  links: number
  areas: { area: string; title: string | null; count: number; current: number }[]
  areasLeft: { areas: number; pages: number }
  read: { address: string; title: string; type: string; reads: number }[]
}

function zoneOf(tz: string | undefined, fallback: string): string {
  if (!tz) return fallback
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz }).resolvedOptions().timeZone
  } catch {
    throw invalid('"tz" is not a time zone.', 'Send a name such as Europe/Madrid, or leave it out.')
  }
}

export async function brainCharts(
  ctx: Ctx,
  slug: string,
  o: { days?: number; tz?: string },
): Promise<Charts> {
  const days = (o.days ?? 7) as ChartDays
  if (!CHART_DAYS.includes(days))
    throw invalid(`"days" is one of ${CHART_DAYS.join(', ')}.`, 'Correct "days", or leave it out for 7.')
  const { brain, role } = await inBrain(ctx, { slug })
  const { db } = ctx
  const now = ctx.clock()
  const tz = zoneOf(o.tz, ctx.tz ?? 'UTC')
  const step = days === 1 ? 'hour' : 'day'
  const own = role !== 'curator'
  const mine = own
    ? ctx.who.credential.kind === 'short'
      ? { sql: ' AND t.credential_id = $5', id: ctx.who.credential.id }
      : { sql: ' AND t.account_id = $5', id: ctx.who.accountId }
    : { sql: ' AND $5::text IS NULL', id: null }

  // The steps: whole hours, or whole days of the person's time zone, the running one last.
  const steps = `steps AS (
    SELECT s AS lo, s + $4::interval AS hi FROM generate_series(
      date_trunc('${step}', $2::timestamptz AT TIME ZONE $3) - $4::interval * ${step === 'hour' ? 23 : days - 1},
      date_trunc('${step}', $2::timestamptz AT TIME ZONE $3), $4::interval) s)`
  const args = [brain.id, now, tz, `1 ${step}`]
  const points = await db.query(
    `WITH ${steps},
      use AS (SELECT date_trunc('${step}', t.at AT TIME ZONE $3) AS lo,
                count(*) FILTER (WHERE t.kind = 'read')::int AS reads,
                count(*) FILTER (WHERE t.kind = 'search')::int AS searches,
                count(*) FILTER (WHERE t.kind = 'context')::int AS contexts
           FROM trail t WHERE t.brain_id = $1 AND t.at >= (SELECT min(lo) FROM steps) AT TIME ZONE $3
            AND t.at <= $2${mine.sql} GROUP BY 1),
      changed AS (SELECT date_trunc('${step}', l.at AT TIME ZONE $3) AS lo, count(*)::int AS n FROM wiki_log l
          WHERE l.brain_id = $1 AND l.at >= (SELECT min(lo) FROM steps) AT TIME ZONE $3 AND l.at <= $2 GROUP BY 1),
      born AS (SELECT greatest(date_trunc('${step}', p.created_at AT TIME ZONE $3), (SELECT min(lo) FROM steps)) AS lo,
                 count(*)::int AS n FROM pages p WHERE p.brain_id = $1 AND p.status <> 'retired' GROUP BY 1),
      written AS (SELECT greatest(date_trunc('${step}', e.created_at AT TIME ZONE $3), (SELECT min(lo) FROM steps)) AS lo,
                 count(*)::int AS n FROM entries e WHERE e.brain_id = $1 AND e.state = 'active' GROUP BY 1)
     SELECT ${step === 'hour' ? 'to_char((s.lo AT TIME ZONE $3) AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS"Z"\')' : "to_char(s.lo, 'YYYY-MM-DD')"} AS at,
            coalesce(u.reads, 0) AS reads, coalesce(u.searches, 0) AS searches, coalesce(u.contexts, 0) AS contexts,
            coalesce(c.n, 0) AS changes,
            (sum(coalesce(b.n, 0)) OVER (ORDER BY s.lo))::int AS pages,
            (sum(coalesce(w.n, 0)) OVER (ORDER BY s.lo))::int AS entries
       FROM steps s LEFT JOIN use u USING (lo) LEFT JOIN changed c USING (lo) LEFT JOIN born b USING (lo)
            LEFT JOIN written w USING (lo) ORDER BY s.lo`,
    [...args, mine.id],
  )
  // Compared with the same stretch before it, when it is still kept and the brain already existed.
  const span = `$4::interval * ${step === 'hour' ? 24 : days}`
  const before =
    days * 2 > TRAIL_DAYS
      ? null
      : await db.one<{ existed: boolean; uses: number; changes: number }>(
          `WITH ${steps}, was AS (SELECT (min(lo) - ${span}) AT TIME ZONE $3 AS lo,
                (($2::timestamptz AT TIME ZONE $3) - ${span}) AT TIME ZONE $3 AS hi FROM steps)
           SELECT (SELECT b.created_at <= was.lo FROM brains b WHERE b.id = $1) AS existed,
                  (SELECT count(*)::int FROM trail t WHERE t.brain_id = $1 AND t.at >= was.lo AND t.at <= was.hi${mine.sql})
                    AS uses,
                  (SELECT count(*)::int FROM wiki_log l WHERE l.brain_id = $1 AND l.at >= was.lo AND l.at <= was.hi)
                    AS changes
             FROM was`,
          [...args, mine.id],
        )
  const keys = await db.query(
    `WITH ${steps}
     SELECT coalesce(${CLIENT_SQL}, 'key') AS name, a.name AS who, max(t.at) AS last_at,
            count(*) FILTER (WHERE t.kind = 'read')::int AS reads,
            count(*) FILTER (WHERE t.kind = 'search')::int AS searches,
            count(*) FILTER (WHERE t.kind = 'context')::int AS contexts
       FROM trail t LEFT JOIN credentials c ON c.id = t.credential_id LEFT JOIN oauth_grants g ON g.id = c.grant_id
            JOIN accounts a ON a.id = t.account_id
      WHERE t.brain_id = $1 AND t.at >= (SELECT min(lo) FROM steps) AT TIME ZONE $3 AND t.at <= $2${mine.sql}
      GROUP BY 1, 2 ORDER BY count(*) DESC, 1, 2`,
    [...args, mine.id],
  )
  const read = await db.query(
    `WITH ${steps}
     SELECT p.address, p.title, p.type, r.n FROM (
        SELECT x.id, count(*)::int AS n FROM trail t CROSS JOIN LATERAL unnest(t.result_ids) AS x(id)
         WHERE t.brain_id = $1 AND t.kind = 'read' AND t.at >= (SELECT min(lo) FROM steps) AT TIME ZONE $3
           AND t.at <= $2${mine.sql} GROUP BY 1) r
       JOIN pages p ON p.id = r.id AND p.brain_id = $1 AND p.status <> 'retired'
      ORDER BY r.n DESC, p.address LIMIT ${CHART_TOP}`,
    [...args, mine.id],
  )
  const parts = await db.query(
    `SELECT split_part(address, '/', 1) AS area, type, status, count(*)::int AS n,
            max(title) FILTER (WHERE position('/' in address) = 0) AS title
       FROM pages WHERE brain_id = $1 AND status <> 'retired' GROUP BY 1, 2, 3`,
    [brain.id],
  )
  const links = await db.one<{ n: number }>('SELECT count(*)::int AS n FROM page_links WHERE brain_id = $1', [
    brain.id,
  ])

  const types = new Map<string, Charts['types'][number]>()
  const areas = new Map<string, Charts['areas'][number]>()
  for (const r of parts) {
    const n = Number(r.n)
    const status = String(r.status) as 'current' | 'stale' | 'superseded'
    const t = types.get(String(r.type)) ?? { type: String(r.type), current: 0, stale: 0, superseded: 0 }
    t[status] += n
    types.set(t.type, t)
    const a = areas.get(String(r.area)) ?? { area: String(r.area), title: null, count: 0, current: 0 }
    a.count += n
    if (status === 'current') a.current += n
    if (r.title != null) a.title = String(r.title)
    areas.set(a.area, a)
  }
  const all = (t: Charts['types'][number]) => t.current + t.stale + t.superseded
  const biggest = [...areas.values()].sort((x, y) => y.count - x.count || (x.area < y.area ? -1 : 1))
  const rest = biggest.slice(CHART_AREAS)
  const useOf = (r: Record<string, unknown>): Use => ({
    reads: Number(r.reads),
    searches: Number(r.searches),
    contexts: Number(r.contexts),
  })
  const uses = (u: Use) => u.reads + u.searches + u.contexts
  const others = keys.slice(CHART_TOP).map(useOf)
  return {
    days,
    step,
    own,
    points: points.map((r) => ({
      at: String(r.at),
      ...useOf(r),
      changes: Number(r.changes),
      pages: Number(r.pages),
      entries: Number(r.entries),
    })),
    before: before?.existed ? { uses: Number(before.uses), changes: Number(before.changes) } : null,
    keys: keys.slice(0, CHART_TOP).map((r) => ({
      name: String(r.name),
      who: String(r.who),
      lastAt: (r.last_at as Date).toISOString(),
      ...useOf(r),
    })),
    keysLeft: { keys: others.length, uses: others.reduce((n, u) => n + uses(u), 0) },
    types: [...types.values()].sort((x, y) => all(y) - all(x) || (x.type < y.type ? -1 : 1)),
    links: links?.n ?? 0,
    areas: biggest.slice(0, CHART_AREAS),
    areasLeft: { areas: rest.length, pages: rest.reduce((n, a) => n + a.count, 0) },
    read: read.map((r) => ({
      address: String(r.address),
      title: String(r.title),
      type: String(r.type),
      reads: Number(r.n),
    })),
  }
}
