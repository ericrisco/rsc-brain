// What a compiling agent receives (spec B2 «Lo que el agente compilador recibe»): the candidates (spec
// learning-memory A5), then the uncompiled entries oldest first, up to a size budget, the people's corrections not yet collected, the map, the
// pages those entries touch, and the brain's compile guide. The server compiles nothing (P2).
import { invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import { candidatesOf, waitsToCompile } from '../candidates.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { type Entry, entryOf } from '../entries.ts'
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
  const candidates = (await candidatesOf(ctx.db, brain.id, ctx.clock())).map((e) => e.id)
  const first = new Set(candidates)
  // The text only of as many as could fit, one more to see that no more do. Their state is asked again: this reads after
  // the list, and one may have been forgotten or purged in between.
  const near = (
    await ctx.db.query(
      `SELECT * FROM entries WHERE brain_id = $2 AND state = 'active' AND id = ANY($1)
        ORDER BY array_position($1::text[], id)`,
      [candidates.slice(0, Math.floor(maxChars / LINE) + 1), brain.id],
    )
  ).map(entryOf)
  const rest = (
    await ctx.db.query(
      `SELECT * FROM entries e WHERE brain_id = $1 AND type <> 'correction' AND NOT compiled
          AND ${waitsToCompile('e', 'ARRAY[$1]', '$2')} ORDER BY created_at, id`,
      [brain.id, ctx.clock()],
    )
  )
    .filter((r) => !first.has(String(r.id)))
    .map(entryOf)
  const allCorrections = (
    await ctx.db.query(
      `SELECT * FROM entries WHERE brain_id = $1 AND state = 'active' AND NOT compiled AND type = 'correction'
        ORDER BY created_at, id`,
      [brain.id],
    )
  ).map(entryOf)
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
  const corrections = take(allCorrections, Math.floor(maxChars / 2))
  const promoted = take(near, rest.length > 0 ? used + Math.floor((maxChars - used) / 2) : maxChars)
  const entries = [...promoted, ...take(rest, maxChars)]
  const all = [...corrections, ...entries]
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
    for (const r of await ctx.db.query(
      `SELECT DISTINCT p.* FROM page_addresses a JOIN pages p ON p.id = a.page_id
        WHERE a.brain_id = $1 AND a.address = ANY($2) AND p.status <> 'retired'`,
      [brain.id, [...named].slice(0, 200)],
    )) {
      add(r, 'mentioned')
    }
  }
  // 2. Pages whose address is an entry's topic.
  const topics = [...new Set(all.map((e) => e.topic).filter((t): t is string => t !== null))]
  if (topics.length > 0) {
    for (const r of await ctx.db.query(
      `SELECT DISTINCT p.* FROM page_addresses a JOIN pages p ON p.id = a.page_id
        WHERE a.brain_id = $1 AND a.address = ANY($2) AND p.status <> 'retired'`,
      [brain.id, topics],
    )) {
      add(r, 'topic')
    }
  }
  // 3. Pages found by the words of the entries' titles (meaning search comes with B3).
  const found = await pagesAbout(ctx.db, brain.id, all.map((e) => e.title).join('. '), {
    where: "p.status <> 'retired'",
    params: [],
    limit: 15,
  })
  if (found.length > 0) {
    for (const r of await ctx.db.query(
      'SELECT p.* FROM pages p WHERE p.brain_id = $1 AND p.id = ANY($2) ORDER BY array_position($2::text[], p.id)',
      [brain.id, found],
    )) {
      add(r, 'words')
    }
  }
  const settings = await settingsOf(ctx.db, brain.id)
  return {
    brain: { slug: brain.slug, purpose: brain.purpose },
    guide: settings.guide,
    operations: OP_EXAMPLES,
    entries,
    candidates: promoted.map((e) => e.id),
    remaining: candidates.length + rest.length - entries.length,
    remainingCandidates: candidates.length - promoted.length,
    remainingCorrections: allCorrections.length - corrections.length,
    corrections,
    map: await wikiMap(ctx, slug),
    pages: [...related.values()],
    maxChars,
  }
}

export async function getGuide(ctx: Ctx, slug: string): Promise<{ guide: string; custom: boolean }> {
  const { brain } = await inBrain(ctx, { slug })
  const s = await settingsOf(ctx.db, brain.id)
  return { guide: s.guide, custom: s.customGuide }
}
