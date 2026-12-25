// What the first screen draws of every brain of the caller (spec home-brains): a portrait made of its largest areas and
// the links between them, how much it was used in the last 7 days, and the latest changes in all of them. The brains are
// those the key reaches (listBrains) and the use goes by pack rule 7, as in the overview of a brain (charts.ts): in a
// brain they do not curate, a person gets only what their own keys did, and an agent's short key only what it did itself.
import type { Role } from '../auth/can.ts'
import { redact } from '../privacy/redact.ts'
import { listBrains } from './brains.ts'
import { zoneOf } from './charts.ts'
import type { Ctx } from './context.ts'
import { type EventRow, labelFor, newestChanges } from './events.ts'
import { EMPTY, type Portrait, portraits } from './portraits.ts'

export const HOME_DAYS = 7
export const HOME_LATEST = 5
// The same one after another count as one line, up to this many; and how many changes of a brain are looked at.
export const LATEST_RUN = 50
export const LATEST_LOOKED = 2000
const LATEST_DAYS = 30

export type HomeBrain = {
  slug: string
  // Whether the use counts only what the caller's own keys did.
  own: boolean
  week: { at: string; uses: number }[]
} & Portrait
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

const lineOf = (e: EventRow, times: number, role: Role): HomeLatest => ({
  brain: e.brain,
  at: e.at.toISOString(),
  kind: e.kind,
  who: e.accountName,
  client: e.client == null ? null : redact(e.client).text,
  onBehalf: e.onBehalf?.name ?? null,
  label: labelFor({ curator: role === 'curator', reader: role === 'reader' }, e),
  to: null,
  times: Math.min(LATEST_RUN, times),
})

// What each line opens: the entry (a forgotten one, only for who curates the brain), the session, the proposal, or the
// page a change to the wiki touched, where it is now: that of the line of the log with its instant and its author. A
// change that touched several opens its proposal, when it has one.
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
            l.address, l.touched
       FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[], $6::boolean[])
              WITH ORDINALITY AS x(brain, kind, target, at, actor, curator, n)
            CROSS JOIN LATERAL (
              SELECT (array_agg(p.address ORDER BY t.place) FILTER (WHERE p.status <> 'retired'))[1] AS address,
                     count(DISTINCT coalesce(p.id, t.address)) AS touched
                FROM wiki_log w CROSS JOIN LATERAL unnest(w.pages) WITH ORDINALITY AS t(address, place)
                     LEFT JOIN page_addresses a ON a.brain_id = w.brain_id AND a.address = t.address
                     LEFT JOIN pages p ON p.id = a.page_id
               WHERE x.kind = 'wiki.changed' AND w.brain_id = x.brain AND w.at = x.at AND w.actor_id = x.actor) l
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
  const roles = new Map(brains.map((b) => [b.id, b.role]))
  const curated = new Set(brains.filter((b) => b.role === 'curator').map((b) => b.id))
  const [drawn, used, newest] = await Promise.all([
    portraits(ctx.db, ctx.clock, ids),
    weeks(
      ctx,
      [...curated],
      ids.filter((id) => !curated.has(id)),
      tz,
    ),
    newestChanges(ctx.db, ids, new Date(ctx.clock().getTime() - LATEST_DAYS * 86_400_000), {
      each: LATEST_LOOKED,
      lines: HOME_LATEST,
    }),
  ])
  const curates = (id: string) => curated.has(id)
  return {
    brains: brains.map((b) => ({
      slug: b.slug,
      own: !curated.has(b.id),
      week: used.get(b.id) ?? [],
      ...(drawn.get(b.id) ?? EMPTY),
    })),
    latest: await withWays(
      ctx,
      newest.map(({ e, times }) => ({ e, line: lineOf(e, times, roles.get(e.brainId) ?? 'reader') })),
      curates,
    ),
  }
}
