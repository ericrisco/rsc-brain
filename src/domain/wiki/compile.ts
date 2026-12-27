// What a compiling agent receives (spec B2 «Lo que el agente compilador recibe»): the candidates (spec
// learning-memory A5), then the uncompiled entries oldest first, up to a size budget, the people's corrections not yet collected, the map, the
// pages those entries touch, and the brain's compile guide. The server compiles nothing (P2).
// A Sleep is given the same, with more besides (sleep-pack.ts).
import { invalid } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { candidatesOf, waitsToCompile } from '../candidates.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { type Entry, entryOf } from '../entries.ts'
import { inForceIn } from '../lapse.ts'
import { pagesAbout } from '../rarity.ts'
import { mentionsOf } from './model.ts'
import { OP_EXAMPLES } from './op-schema.ts'
import { settingsOf, wikiMap } from './pages.ts'

export const PACK = { default: 60_000, min: 4_000, max: 400_000 }

export type RelatedPage = {
  address: string
  title: string
  summary: string
  type: string
  status: string
  revision: number
  why: 'mentioned' | 'topic' | 'words'
}

export type CompilePack = {
  brain: { slug: string; purpose: string }
  guide: string
  // One example of each operation brain_propose, brain_check and brain_write take.
  operations: typeof OP_EXAMPLES
  // The candidates first; which of them are, by id, in `candidates`.
  entries: Entry[]
  candidates: string[]
  // How many entries did not fit, and how many of those are candidates.
  remaining: number
  remainingCandidates: number
  remainingCorrections: number
  corrections: Entry[]
  map: Awaited<ReturnType<typeof wikiMap>>
  pages: RelatedPage[]
  maxChars: number
}

// What an entry takes besides its title and its text.
const LINE = 200
const size = (e: Entry) => e.title.length + e.content.length + LINE

// Of these entries (SQL that gives them whole, with their place in `nth`), as many as may fit in so many characters, and
// one more: the text of the rest does not leave the database. PostgreSQL counts no more characters than JavaScript does.
// `each`: how much one may count for, for whoever cuts the long ones.
const near = (rows: string, maxChars: string, each: string) =>
  `SELECT * FROM (
     SELECT x.*, sum(x.chars) OVER (ORDER BY x.nth) - x.chars AS ahead
       FROM (SELECT r.*, least(length(r.title) + length(r.content), ${each}::int) + ${LINE} AS chars FROM (${rows}) r) x) y
    WHERE y.ahead <= ${maxChars}::int ORDER BY y.nth`
const most = (maxChars: number) => Math.floor(maxChars / LINE) + 1

// These entries in this order, as many as may fit. Their state is asked again: this reads after whoever listed them, and
// one may have been forgotten or purged in between.
export async function entriesNear(
  db: Db,
  brainId: string,
  ids: string[],
  maxChars: number,
  each = maxChars,
): Promise<Entry[]> {
  const rows = await db.query(
    near(
      `SELECT e.*, array_position($1::text[], e.id) AS nth FROM entries e
        WHERE e.brain_id = $2 AND e.state = 'active' AND e.id = ANY($1)`,
      '$3',
      '$4',
    ),
    [ids.slice(0, most(maxChars)), brainId, maxChars, each],
  )
  return rows.map(entryOf)
}

// What no change gathered and waits to be compiled, oldest first: how much there is, and as much of it as may fit.
// `corrections`: those of people, which go apart, or the rest. `but`: without these entries. `seen`: only those among these
// («id:revision»), or only the others. `inForce`: without what was superseded or lapsed, which waits for who compiles, and has
// nothing to do in a Sleep.
export async function waitingNear(
  db: Db,
  brainId: string,
  now: Date,
  o: { corrections: boolean; but?: string[]; seen?: { keys: string[]; only: boolean }; inForce?: boolean },
  maxChars: number,
  each = maxChars,
): Promise<{ count: number; entries: Entry[] }> {
  const params: unknown[] = [brainId, now, o.but ?? []]
  const param = (v: unknown) => `$${params.push(v)}`
  const inForce = o.inForce ? `AND ${(await inForceIn(db, brainId, now))('e', param)}` : ''
  // Said as its index says it (entries_uncompiled, 0061), so it is not looked for among all the rest.
  const from = `FROM entries e
      WHERE e.brain_id = $1 AND e.state = 'active' AND NOT e.compiled AND e.type <> 'summary'
        AND (e.type = 'correction') = ${o.corrections} AND ${waitsToCompile('e', 'ARRAY[$1]', '$2')}
        AND e.id <> ALL($3::text[])
        ${o.seen ? `AND e.id || ':' || e.revision ${o.seen.only ? '= ANY' : '<> ALL'}(${param(o.seen.keys)}::text[])` : ''} ${inForce}`
  const count = Number((await db.one(`SELECT count(*)::int AS n ${from}`, params))?.n)
  if (count === 0) return { count, entries: [] }
  const rows = await db.query(
    near(
      `SELECT f.*, row_number() OVER (ORDER BY f.created_at, f.id) AS nth
         FROM (SELECT e.* ${from} ORDER BY e.created_at, e.id LIMIT $${params.length + 1}) f`,
      `$${params.length + 2}`,
      `$${params.length + 3}`,
    ),
    [...params, most(maxChars), maxChars, each],
  )
  return { count, entries: rows.map(entryOf) }
}

// The pages in force at these addresses. The addresses are looked for first, by themselves: asked for together with the pages,
// PostgreSQL goes through those of every brain.
const AT_ADDRESSES = `SELECT p.* FROM pages p WHERE p.status <> 'retired' AND p.id = ANY(ARRAY(
    SELECT a.page_id FROM page_addresses a WHERE a.brain_id = $1 AND a.address = ANY($2))) ORDER BY p.id`

// The pages about the titles of these entries, by their words, the best first (meaning search comes with B3).
export const pagesAboutTitles = (db: Db, brainId: string, all: { title: string }[]): Promise<string[]> =>
  pagesAbout(db, brainId, all.map((e) => e.title).join('. '), {
    where: "p.status <> 'retired'",
    params: [],
    limit: 15,
  })

// The pages these entries touch, up to 40: those they name, those at their topic, and those about their titles.
export async function relatedPages(
  db: Db,
  brainId: string,
  all: Pick<Entry, 'title' | 'content' | 'topic'>[],
  // The pages about their titles, when they were looked for already.
  about?: string[],
): Promise<RelatedPage[]> {
  const related = new Map<string, RelatedPage>()
  const add = (r: Row, why: RelatedPage['why']) => {
    const a = String(r.address)
    if (related.has(a) || related.size >= 40) return
    related.set(a, {
      address: a,
      title: String(r.title),
      summary: String(r.summary),
      type: String(r.type),
      status: String(r.status),
      revision: Number(r.revision),
      why,
    })
  }
  // 1. Pages the entries name: [[address]] or a bare address in the text.
  const named = new Set<string>()
  for (const e of all) {
    for (const m of mentionsOf(e.content)) named.add(m)
    for (const m of `${e.title} ${e.content}`.matchAll(
      /\b[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*\b/g,
    )) {
      named.add(m[0])
    }
  }
  if (named.size > 0) {
    for (const r of await db.query(AT_ADDRESSES, [brainId, [...named].slice(0, 200)])) {
      add(r, 'mentioned')
    }
  }
  // 2. Pages whose address is an entry's topic.
  const topics = [...new Set(all.map((e) => e.topic).filter((t): t is string => t !== null))]
  if (topics.length > 0) {
    for (const r of await db.query(AT_ADDRESSES, [brainId, topics])) {
      add(r, 'topic')
    }
  }
  // 3. Pages about the entries' titles.
  const found = about ?? (await pagesAboutTitles(db, brainId, all))
  if (found.length > 0) {
    for (const r of await db.query(
      'SELECT p.* FROM pages p WHERE p.brain_id = $1 AND p.id = ANY($2) ORDER BY array_position($2::text[], p.id)',
      [brainId, found],
    )) {
      add(r, 'words')
    }
  }
  return [...related.values()]
}

export async function compilePack(
  ctx: Ctx,
  slug: string,
  o: { maxChars?: number } = {},
): Promise<CompilePack> {
  const { brain, role } = await inBrain(ctx, { slug })
  // Compiling ends in a proposal, so the pack is for those who may propose.
  await allow(ctx, 'wiki.propose', { role, brainStatus: brain.status }, brain.id)
  const maxChars = o.maxChars ?? PACK.default
  if (!Number.isSafeInteger(maxChars) || maxChars < PACK.min || maxChars > PACK.max) {
    throw invalid(`"maxChars" goes from ${PACK.min} to ${PACK.max}.`, `Ask for ${PACK.default}, the default.`)
  }
  const now = ctx.clock()
  const candidates = (await candidatesOf(ctx.db, brain.id, now)).map((e) => e.id)
  const promising = await entriesNear(ctx.db, brain.id, candidates, maxChars)
  const rest = await waitingNear(ctx.db, brain.id, now, { corrections: false, but: candidates }, maxChars)
  const said = await waitingNear(ctx.db, brain.id, now, { corrections: true }, maxChars)
  // People's corrections first, up to half the budget; then the candidates, up to half of what is left while other
  // entries wait; then those, oldest first, with the rest: corrections never collected, and candidates nobody takes to
  // a page, cannot starve the entries. One item of each always goes, even over
  // its share, so an item larger than the budget can still be compiled.
  let used = 0
  const take = <T extends Entry>(list: T[], limit: number): T[] => {
    const out: T[] = []
    for (const e of list) {
      if (out.length > 0 && used + size(e) > limit) break
      out.push(e)
      used += size(e)
    }
    return out
  }
  const corrections = take(said.entries, Math.floor(maxChars / 2))
  const promoted = take(promising, rest.count > 0 ? used + Math.floor((maxChars - used) / 2) : maxChars)
  const entries = [...promoted, ...take(rest.entries, maxChars)]
  const settings = await settingsOf(ctx.db, brain.id)
  return {
    brain: { slug: brain.slug, purpose: brain.purpose },
    guide: settings.guide,
    operations: OP_EXAMPLES,
    entries,
    candidates: promoted.map((e) => e.id),
    remaining: candidates.length + rest.count - entries.length,
    remainingCandidates: candidates.length - promoted.length,
    remainingCorrections: said.count - corrections.length,
    corrections,
    map: await wikiMap(ctx, slug),
    pages: await relatedPages(ctx.db, brain.id, [...corrections, ...entries]),
    maxChars,
  }
}

export async function getGuide(ctx: Ctx, slug: string): Promise<{ guide: string; custom: boolean }> {
  const { brain } = await inBrain(ctx, { slug })
  const s = await settingsOf(ctx.db, brain.id)
  return { guide: s.guide, custom: s.customGuide }
}
