// The portrait of a brain for the first screen (spec home-brains): its largest areas and the links between them. To make
// one is to go through all its pages and links, and every open tab asks twice a minute, so what is heavy is kept here
// for a while, by brain, until something is purged in it. It is the same for everyone in the brain, and nothing of who asks, of the use, nor any words
// of a page are in it: whether a person may see it is settled before, and the titles are read every time, so that what
// is purged is gone at once.
import type { Clock } from '../core/clock.ts'
import type { Db } from '../db/db.ts'

export const HOME_AREAS = 40

export type HomeArea = { area: string; title: string | null; count: number; current: number; stale: number }
export type Portrait = {
  areas: HomeArea[]
  areasLeft: { areas: number; pages: number }
  // The links between two of those areas, either way; `a` and `b` are places in `areas`, a < b.
  between: { a: number; b: number; links: number }[]
}
export const EMPTY: Portrait = { areas: [], areasLeft: { areas: 0, pages: 0 }, between: [] }

// How long one is kept while its wiki does not change; after a change, this much for each page it has: a small brain is
// drawn again at once, and one with 60,000 pages or more, when the five minutes are over.
const KEEP_MS = 5 * 60_000
const PER_PAGE_MS = 5
// `log`: the last line of the log of its wiki when it was made. `purges`: how many times something had been purged from it:
// after another, it stands no longer, for the name of an area may be what was purged. `hold`: how long it stands after any
// other change.
type Kept = { at: number; log: string | null; purges: string; hold: number; portrait: Promise<Portrait> }
const keptOf = new WeakMap<Db, Map<string, Kept>>()

export async function portraits(db: Db, clock: Clock, brainIds: string[]): Promise<Map<string, Portrait>> {
  const kept = keptOf.get(db) ?? new Map<string, Kept>()
  keptOf.set(db, kept)
  const logs = await db.query<{ id: string; log: string | null; purges: string }>(
    `SELECT b.id, b.wiki_purges::text AS purges, (SELECT l.id FROM wiki_log l WHERE l.brain_id = b.id ORDER BY l.at DESC, l.id DESC LIMIT 1) AS log
       FROM brains b WHERE b.id = ANY($1)`,
    [brainIds],
  )
  const now = clock().getTime()
  for (const [id, k] of kept) if (now - k.at >= KEEP_MS) kept.delete(id)
  const missing = logs.filter(({ id, log, purges }) => {
    const k = kept.get(id)
    return !k || k.purges !== purges || (k.log !== log && now - k.at >= k.hold)
  })
  if (missing.length) {
    // Whoever asks meanwhile waits for this one.
    const made = draw(
      db,
      missing.map((x) => x.id),
    )
    const mine = missing.map(({ id, log, purges }): [string, Kept] => [
      id,
      { at: now, log, purges, hold: KEEP_MS, portrait: made.then((m) => m.get(id) ?? EMPTY) },
    ])
    for (const [id, k] of mine) {
      kept.set(id, k)
      k.portrait.then(
        (p) => {
          k.hold = PER_PAGE_MS * (p.areasLeft.pages + p.areas.reduce((n, a) => n + a.count, 0))
        },
        () => {
          if (kept.get(id) === k) kept.delete(id)
        },
      )
    }
  }
  const out = new Map(
    await Promise.all(
      brainIds.map(async (id): Promise<[string, Portrait]> => [id, (await kept.get(id)?.portrait) ?? EMPTY]),
    ),
  )
  return titled(db, out)
}

// The title of each area that is itself a page, as it is now.
async function titled(db: Db, all: Map<string, Portrait>): Promise<Map<string, Portrait>> {
  const pairs = [...all].flatMap(([id, p]) => p.areas.map((a) => [id, a.area] as const))
  if (!pairs.length) return all
  const rows = await db.query(
    `SELECT p.brain_id, p.address, p.title FROM unnest($1::text[], $2::text[]) AS x(brain, area)
       JOIN pages p ON p.brain_id = x.brain AND p.address = x.area WHERE p.status <> 'retired'`,
    [pairs.map((x) => x[0]), pairs.map((x) => x[1])],
  )
  const titles = new Map(rows.map((r) => [`${r.brain_id}/${r.address}`, String(r.title)]))
  return new Map(
    [...all].map(([id, p]) => [
      id,
      { ...p, areas: p.areas.map((a) => ({ ...a, title: titles.get(`${id}/${a.area}`) ?? null })) },
    ]),
  )
}

// In one pass over the pages. A mention names an address, maybe an old one of the page it leads to; one that names an
// address of its own area is taken for a link inside it, unresolved: they are most of them, and none is drawn.
async function draw(db: Db, brainIds: string[]): Promise<Map<string, Portrait>> {
  const rows = await db.query(
    `WITH live AS MATERIALIZED (
        SELECT id, brain_id, split_part(address, '/', 1) COLLATE "C" AS area, status
          FROM pages WHERE brain_id = ANY($1) AND status <> 'retired'),
      ranked AS MATERIALIZED (
        SELECT *, row_number() OVER (PARTITION BY brain_id ORDER BY n DESC, area) AS place,
               count(*) OVER (PARTITION BY brain_id) AS areas, sum(n) OVER (PARTITION BY brain_id) AS pages
          FROM (SELECT brain_id, area, count(*) AS n, count(*) FILTER (WHERE status = 'current') AS current,
                       count(*) FILTER (WHERE status = 'stale') AS stale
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
     SELECT brain_id, place AS a, NULL::bigint AS b, n, area, current, stale, areas, pages FROM top
     UNION ALL
     SELECT d.brain_id, least(e.place, d.place), greatest(e.place, d.place), count(*), NULL, 0, 0, 0, 0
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
      title: null,
      count,
      current: Number(r.current),
      stale: Number(r.stale),
    })
    p.areasLeft = { areas: p.areasLeft.areas - 1, pages: p.areasLeft.pages - count }
  }
  for (const p of out.values()) p.between.sort((x, y) => x.a - y.a || x.b - y.b)
  return out
}
