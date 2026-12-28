// What the overview of a brain draws (spec overview-charts): how much it is used and by which keys, how the wiki grows,
// what it is made of, its areas and its most read pages, in the last 24 hours or the last 7, 30 or 90 days.
// Pack rule 7: someone who is not a curator never learns about other people's searches and reads, so for them the use
// counts only what their own keys did (`own`), as the trail answers them. The rest any member may see: it is the wiki.
import { invalid } from '../core/errors.ts'
import { redact } from '../privacy/redact.ts'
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
  // What came in that time and is still there.
  added: { pages: number; entries: number }
  keys: ({ name: string; who: string; lastAt: string } & Use)[]
  keysLeft: { keys: number; uses: number }
  types: { type: string; current: number; stale: number; superseded: number }[]
  links: number
  areas: { area: string; title: string | null; count: number; current: number }[]
  areasLeft: { areas: number; pages: number }
  read: { address: string; title: string; type: string; reads: number }[]
}

export function zoneOf(tz: string | undefined, fallback: string): string {
  if (!tz) return fallback
  try {
    // An offset is not a zone: PostgreSQL reads its sign the other way round.
    if (/^(?:etc\/)?(?:gmt|utc)?[+-]/i.test(tz) && !/^etc\//i.test(tz)) throw new Error('an offset')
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

  // The steps: whole hours, or whole days of the person's time zone, the running one last. `lo` is always an instant,
  // so the day the clocks change has each of its hours once, and as many of them as it lasts.
  const stepOf = (at: string) => `date_trunc('${step}', ${at}, $3)`
  const steps =
    step === 'hour'
      ? `steps AS (SELECT lo FROM generate_series(${stepOf('$2::timestamptz')} - $4::interval * 23,
           ${stepOf('$2::timestamptz')}, $4::interval) lo)`
      : `steps AS (SELECT d AT TIME ZONE $3 AS lo FROM generate_series(
           date_trunc('day', $2::timestamptz AT TIME ZONE $3) - $4::interval * ${days - 1},
           date_trunc('day', $2::timestamptz AT TIME ZONE $3), $4::interval) d)`
  const args = [brain.id, now, tz, `1 ${step}`]
  // What the wiki holds and how it was used are asked for at once: neither waits for the other.
  const parts = db.query(
    `SELECT split_part(address, '/', 1) AS area, type, status, count(*)::int AS n,
            max(title) FILTER (WHERE position('/' in address) = 0) AS title
       FROM pages WHERE brain_id = $1 AND status <> 'retired' GROUP BY 1, 2, 3`,
    [brain.id],
  )
  // Links that lead somewhere: both pages still there; a mention counts when its address leads to one. Two pages linked in
  // two ways count twice: telling pairs apart costs over a second in a wiki with 400 000 links.
  const links = db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM page_links l JOIN pages f ON f.id = l.from_page
       LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
       JOIN pages t ON t.id = coalesce(l.to_page, a.page_id)
      WHERE l.brain_id = $1 AND f.status <> 'retired' AND t.status <> 'retired' AND t.id <> f.id`,
    [brain.id],
  )
  const added = db.one<{ pages: number; entries: number }>(
    `WITH ${steps}, since AS (SELECT min(lo) AS lo FROM steps WHERE $4::interval IS NOT NULL)
     SELECT (SELECT count(*)::int FROM pages p, since WHERE p.brain_id = $1 AND p.status <> 'retired'
               AND p.created_at >= since.lo) AS pages,
            (SELECT count(*)::int FROM entries e, since WHERE e.brain_id = $1 AND e.state = 'active'
               AND e.created_at >= since.lo) AS entries`,
    args,
  )
  const wiki = Promise.all([parts, links, added])
  // Refused here only when it is waited for, below.
  wiki.catch(() => {})

  const points = await db.query(
    `WITH ${steps},
      use AS (SELECT ${stepOf('t.at')} AS lo,
                count(*) FILTER (WHERE t.kind = 'read')::int AS reads,
                count(*) FILTER (WHERE t.kind = 'search')::int AS searches,
                count(*) FILTER (WHERE t.kind = 'context')::int AS contexts
           FROM trail t WHERE t.brain_id = $1 AND t.at >= (SELECT min(lo) FROM steps)
            AND t.at <= $2${mine.sql} GROUP BY 1),
      changed AS (SELECT ${stepOf('l.at')} AS lo, count(*)::int AS n FROM wiki_log l
          WHERE l.brain_id = $1 AND l.at >= (SELECT min(lo) FROM steps) AND l.at <= $2 GROUP BY 1),
      born AS (SELECT greatest(${stepOf('p.created_at')}, (SELECT min(lo) FROM steps)) AS lo,
                 count(*)::int AS n FROM pages p WHERE p.brain_id = $1 AND p.status <> 'retired' GROUP BY 1),
      written AS (SELECT greatest(${stepOf('e.created_at')}, (SELECT min(lo) FROM steps)) AS lo,
                 count(*)::int AS n FROM entries e WHERE e.brain_id = $1 AND e.state = 'active' GROUP BY 1)
     SELECT ${step === 'hour' ? `to_char(s.lo AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')` : "to_char(s.lo AT TIME ZONE $3, 'YYYY-MM-DD')"} AS at,
            coalesce(u.reads, 0) AS reads, coalesce(u.searches, 0) AS searches, coalesce(u.contexts, 0) AS contexts,
            coalesce(c.n, 0) AS changes,
            (sum(coalesce(b.n, 0)) OVER (ORDER BY s.lo))::int AS pages,
            (sum(coalesce(w.n, 0)) OVER (ORDER BY s.lo))::int AS entries
       FROM steps s LEFT JOIN use u USING (lo) LEFT JOIN changed c USING (lo) LEFT JOIN born b USING (lo)
            LEFT JOIN written w USING (lo) ORDER BY s.lo`,
    [...args, mine.id],
  )
  // Compared with the same stretch before it, when it is still kept and the brain already existed.
  const back = (at: string) =>
    step === 'hour'
      ? `${at} - $4::interval * 24`
      : `((${at} AT TIME ZONE $3) - $4::interval * ${days}) AT TIME ZONE $3`
  const before =
    days * 2 > TRAIL_DAYS
      ? null
      : await db.one<{ existed: boolean; uses: number; changes: number }>(
          `WITH ${steps}, was AS (SELECT ${back('min(lo)')} AS lo, ${back('$2::timestamptz')} AS hi FROM steps)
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
      WHERE t.brain_id = $1 AND t.at >= (SELECT min(lo) FROM steps) AND t.at <= $2${mine.sql}
      GROUP BY 1, a.id, a.name ORDER BY count(*) DESC, 1, 2, a.id`,
    [...args, mine.id],
  )
  const read = await db.query(
    `WITH ${steps}
     SELECT p.address, p.title, p.type, r.n FROM (
        SELECT x.id, count(*)::int AS n FROM trail t CROSS JOIN LATERAL unnest(t.result_ids) AS x(id)
         WHERE t.brain_id = $1 AND t.kind = 'read' AND t.at >= (SELECT min(lo) FROM steps)
           AND t.at <= $2${mine.sql} GROUP BY 1) r
       JOIN pages p ON p.id = r.id AND p.brain_id = $1 AND p.status <> 'retired'
      ORDER BY r.n DESC, p.address LIMIT ${CHART_TOP}`,
    [...args, mine.id],
  )
  const [made, linked, grown] = await wiki
  const types = new Map<string, Charts['types'][number]>()
  const areas = new Map<string, Charts['areas'][number]>()
  for (const r of made) {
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
    added: { pages: Number(grown?.pages ?? 0), entries: Number(grown?.entries ?? 0) },
    keys: keys.slice(0, CHART_TOP).map((r) => ({
      // Names kept before they were cleaned on the way in are cleaned on the way out, as in clients.ts.
      name: redact(String(r.name)).text.slice(0, 200),
      who: String(r.who),
      lastAt: (r.last_at as Date).toISOString(),
      ...useOf(r),
    })),
    keysLeft: { keys: others.length, uses: others.reduce((n, u) => n + uses(u), 0) },
    types: [...types.values()].sort((x, y) => all(y) - all(x) || (x.type < y.type ? -1 : 1)),
    links: linked?.n ?? 0,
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
