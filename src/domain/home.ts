// What the first screen draws of every brain of the caller (spec home-brains): a portrait made of its largest areas and
// the links between them, how much it was used in the last 7 days, and the latest changes in all of them. The brains are
// those the key reaches (listBrains) and the use goes by pack rule 7, as in the overview of a brain (charts.ts): in a
// brain they do not curate, a person gets only what their own keys did, and an agent's short key only what it did itself.
import { redact } from '../privacy/redact.ts'
import { listBrains } from './brains.ts'
import { zoneOf } from './charts.ts'
import type { Ctx } from './context.ts'
import { type EventRow, labelFor, newestChanges } from './events.ts'

export const HOME_AREAS = 40
export const HOME_DAYS = 7
export const HOME_LATEST = 5
// How many changes of a brain are looked at: the same one after another count as one line, up to this many.
export const LATEST_RUN = 50
const LATEST_DAYS = 30

export type HomeArea = { area: string; title: string | null; count: number; current: number; stale: number }
export type HomeBrain = {
  slug: string
  // Whether the use counts only what the caller's own keys did.
  own: boolean
  week: { at: string; uses: number }[]
  areas: HomeArea[]
  areasLeft: { areas: number; pages: number }
  // The links between two of those areas, either way; `a` and `b` are places in `areas`, a < b.
  between: { a: number; b: number; links: number }[]
}
export type HomeLatest = {
  brain: string
  at: string
  kind: string
  who: string | null
  client: string | null
  onBehalf: string | null
  label: string | null
  // What it opens, when this reader may open it.
  to: { kind: 'entry' | 'session' | 'proposal' | 'page'; id: string } | null
  times: number
}
export type HomeData = { brains: HomeBrain[]; latest: HomeLatest[] }

type Portrait = Pick<HomeBrain, 'areas' | 'areasLeft' | 'between'>

// The areas of every brain and the links between them, in one pass over the pages. A mention names an address, maybe an
// old one of the page it leads to; one that names an address of its own area is taken for a link inside it, unresolved:
// they are most of them, and none is drawn.
async function portraits(ctx: Ctx, brainIds: string[]): Promise<Map<string, Portrait>> {
  const rows = await ctx.db.query(
    `WITH live AS MATERIALIZED (
        SELECT id, brain_id, split_part(address, '/', 1) COLLATE "C" AS area, status,
               CASE WHEN position('/' in address) = 0 THEN title END AS title
          FROM pages WHERE brain_id = ANY($1) AND status <> 'retired'),
      ranked AS MATERIALIZED (
        SELECT *, row_number() OVER (PARTITION BY brain_id ORDER BY n DESC, area) AS place,
               count(*) OVER (PARTITION BY brain_id) AS areas, sum(n) OVER (PARTITION BY brain_id) AS pages
          FROM (SELECT brain_id, area, count(*) AS n, count(*) FILTER (WHERE status = 'current') AS current,
                       count(*) FILTER (WHERE status = 'stale') AS stale, max(title) AS title
                  FROM live GROUP BY 1, 2) a),
      top AS MATERIALIZED (SELECT * FROM ranked WHERE place <= $2),
      drawn AS MATERIALIZED (
        SELECT l.id, l.brain_id, l.area, t.place FROM live l JOIN top t USING (brain_id, area)),
      leaving AS MATERIALIZED (
        SELECT d.brain_id, d.place, l.to_page, l.to_address FROM drawn d JOIN page_links l ON l.from_page = d.id
         WHERE l.to_page IS NOT NULL OR split_part(l.to_address, '/', 1) COLLATE "C" <> d.area),
      ends AS (
        SELECT place, to_page AS page FROM leaving WHERE to_page IS NOT NULL
        UNION ALL
        SELECT place, (SELECT a.page_id FROM page_addresses a
                        WHERE a.brain_id = l.brain_id AND a.address = l.to_address)
          FROM leaving l WHERE to_address IS NOT NULL)
     SELECT brain_id, place AS a, NULL::bigint AS b, n, area, title, current, stale, areas, pages FROM top
     UNION ALL
     SELECT d.brain_id, least(e.place, d.place), greatest(e.place, d.place), count(*), NULL, NULL, 0, 0, 0, 0
       FROM ends e JOIN drawn d ON d.id = e.page WHERE d.place <> e.place GROUP BY 1, 2, 3
      ORDER BY 1, 3 NULLS FIRST, 2`,
    [brainIds, HOME_AREAS],
  )
  const out = new Map<string, Portrait>()
  for (const r of rows) {
    const id = String(r.brain_id)
    let p = out.get(id)
    if (!p) {
      p = { areas: [], areasLeft: { areas: Number(r.areas), pages: Number(r.pages) }, between: [] }
      out.set(id, p)
    }
    if (r.b != null) {
      p.between.push({ a: Number(r.a) - 1, b: Number(r.b) - 1, links: Number(r.n) })
      continue
    }
    const count = Number(r.n)
    p.areas.push({
      area: String(r.area),
      title: r.title == null ? null : String(r.title),
      count,
      current: Number(r.current),
      stale: Number(r.stale),
    })
    p.areasLeft = { areas: p.areasLeft.areas - 1, pages: p.areasLeft.pages - count }
  }
  for (const p of out.values()) p.between.sort((x, y) => x.a - y.a || x.b - y.b)
  return out
}

// How many times each brain was used on each of the last 7 days of the time zone, the running one last.
async function weeks(
  ctx: Ctx,
  curated: string[],
  others: string[],
  tz: string,
): Promise<Map<string, HomeBrain['week']>> {
  const short = ctx.who.credential.kind === 'short'
  const rows = await ctx.db.query(
    `WITH days AS (
        SELECT d FROM generate_series(date_trunc('day', $3::timestamptz AT TIME ZONE $4) - interval '1 day' * ($6::int - 1),
                                      date_trunc('day', $3::timestamptz AT TIME ZONE $4), interval '1 day') d),
      use AS (
        SELECT t.brain_id, date_trunc('day', t.at AT TIME ZONE $4) AS d, count(*)::int AS n FROM trail t
         WHERE t.brain_id = ANY($1::text[] || $2::text[])
           AND t.at >= (SELECT min(d) FROM days) AT TIME ZONE $4 AND t.at <= $3
           AND (t.brain_id = ANY($1::text[]) OR ${short ? 't.credential_id' : 't.account_id'} = $5)
         GROUP BY 1, 2)
     SELECT b.id, to_char(days.d, 'YYYY-MM-DD') AS at, coalesce(use.n, 0) AS n
       FROM unnest($1::text[] || $2::text[]) AS b(id) CROSS JOIN days
            LEFT JOIN use ON use.brain_id = b.id AND use.d = days.d ORDER BY 1, 2`,
    [curated, others, ctx.clock(), tz, short ? ctx.who.credential.id : ctx.who.accountId, HOME_DAYS],
  )
  const out = new Map<string, HomeBrain['week']>()
  for (const r of rows) {
    const id = String(r.id)
    out.set(id, [...(out.get(id) ?? []), { at: String(r.at), uses: Number(r.n) }])
  }
  return out
}

type Told = { line: HomeLatest; e: EventRow }

// The newest changes, each run of the same (who, with what, what kind) in a brain as one with how many.
function latestOf(rows: readonly EventRow[], curates: (brainId: string) => boolean): Told[] {
  const out: Told[] = []
  const open = new Map<string, { of: string; line: HomeLatest }>()
  for (const e of rows) {
    const of = JSON.stringify([e.accountId, e.client, e.kind, e.onBehalf?.id])
    const run = open.get(e.brainId)
    if (run?.of === of) {
      run.line.times += 1
      continue
    }
    const line: HomeLatest = {
      brain: e.brain,
      at: e.at.toISOString(),
      kind: e.kind,
      who: e.accountName,
      client: e.client == null ? null : redact(e.client).text,
      onBehalf: e.onBehalf?.name ?? null,
      label: labelFor({ curator: curates(e.brainId) }, e),
      to: null,
      times: 1,
    }
    open.set(e.brainId, { of, line })
    out.push({ line, e })
  }
  return out.slice(0, HOME_LATEST)
}

// What each line opens: the entry (a forgotten one, only for who curates the brain), the session, the proposal, or the
// page a change to the wiki touched, where it is now. A change that touched several opens its proposal, when it has one.
async function withWays(
  ctx: Ctx,
  told: Told[],
  curates: (brainId: string) => boolean,
): Promise<HomeLatest[]> {
  if (!told.length) return []
  const of = <T>(f: (e: EventRow) => T) => told.map((t) => f(t.e))
  const rows = await ctx.db.query(
    `SELECT EXISTS (SELECT 1 FROM entries e WHERE e.id = x.target AND e.brain_id = x.brain
                      AND (e.state = 'active' OR (e.state = 'forgotten' AND x.curator))) AS entry,
            EXISTS (SELECT 1 FROM sessions s WHERE s.id = x.target AND s.brain_id = x.brain) AS session,
            EXISTS (SELECT 1 FROM proposals p WHERE p.id = x.target AND p.brain_id = x.brain) AS proposal,
            l.address, coalesce(l.touched, 0) AS touched
       FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[], $6::boolean[])
              WITH ORDINALITY AS x(brain, kind, target, at, actor, curator, n)
            LEFT JOIN LATERAL (
              SELECT p.address, cardinality(w.pages) AS touched
                FROM wiki_log w CROSS JOIN LATERAL unnest(w.pages) WITH ORDINALITY AS t(address, place)
                     JOIN page_addresses a ON a.brain_id = w.brain_id AND a.address = t.address
                     JOIN pages p ON p.id = a.page_id AND p.status <> 'retired'
               WHERE x.kind = 'wiki.changed' AND w.brain_id = x.brain AND w.at = x.at AND w.actor_id = x.actor
               ORDER BY t.place LIMIT 1) l ON true
      ORDER BY x.n`,
    [
      of((e) => e.brainId),
      of((e) => e.kind),
      of((e) => e.targetId),
      of((e) => e.at),
      of((e) => e.accountId),
      of((e) => curates(e.brainId)),
    ],
  )
  return told.map(({ line, e }, i) => {
    const r = rows[i] ?? {}
    const id = e.targetId ?? ''
    const page = r.address == null ? null : ({ kind: 'page', id: String(r.address) } as const)
    const to: HomeLatest['to'] =
      e.kind.startsWith('entry.') && r.entry
        ? { kind: 'entry', id }
        : e.kind.startsWith('session.') && r.session
          ? { kind: 'session', id }
          : r.proposal && !(page && Number(r.touched) === 1)
            ? { kind: 'proposal', id }
            : page
    return { ...line, to }
  })
}

export async function homeOf(ctx: Ctx, o: { tz?: string } = {}): Promise<HomeData> {
  const tz = zoneOf(o.tz, ctx.tz ?? 'UTC')
  const brains = await listBrains(ctx)
  if (brains.length === 0) return { brains: [], latest: [] }
  const ids = brains.map((b) => b.id)
  const curated = new Set(brains.filter((b) => b.role === 'curator').map((b) => b.id))
  const [drawn, used, newest] = await Promise.all([
    portraits(ctx, ids),
    weeks(
      ctx,
      [...curated],
      ids.filter((id) => !curated.has(id)),
      tz,
    ),
    newestChanges(ctx.db, ids, new Date(ctx.clock().getTime() - LATEST_DAYS * 86_400_000), LATEST_RUN),
  ])
  const curates = (id: string) => curated.has(id)
  return {
    brains: brains.map((b) => ({
      slug: b.slug,
      own: !curated.has(b.id),
      week: used.get(b.id) ?? [],
      ...(drawn.get(b.id) ?? { areas: [], areasLeft: { areas: 0, pages: 0 }, between: [] }),
    })),
    latest: await withWays(ctx, latestOf(newest, curates), curates),
  }
}
