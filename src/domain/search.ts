// Searching a brain (spec B3 «Buscar»): journal entries and wiki pages together, by any of the words,
// quoted phrases and excluded words, without accents and in Spanish and English word forms; with
// filters, states to include, several brains, neighbours in the page graph, and a reason per result.
// Forgotten entries only for curators who ask, purged ones never, retired pages never.
import { AppError, invalid } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import { PRIVATE_MARK, redact, SECRET_MARK } from '../privacy/redact.ts'
import { listBrains } from './brains.ts'
import { type Ctx, inBrain } from './context.ts'
import { ENTRY_TYPES } from './entries.ts'
import { keptByUse, type Lifetimes, lifetimesByBrain, notLapsed, notLapsedIn, vigentEntry } from './lapse.ts'
import { MIN_SIMILARITY, meaningMatches, NOTHING_CLOSE } from './meaning.ts'
import { piecesOf } from './pieces.ts'
import {
  ENOUGH,
  enoughOf,
  everything,
  formsOf,
  fullOf,
  inBrains,
  type Needs,
  needsSql,
  type Ranking,
  type Read,
  rankingOf,
  reaching,
  readFirst,
  scoreSql,
  type Table,
  textIndexOnly,
} from './rarity.ts'
import { kept, partsOf, plain, readAs, searchWords, withSigns, wordsOf } from './search-words.ts'
import { ownSession } from './sessions.ts'
import { originOf, type Served, track } from './trail.ts'
import { entryFactors, type Factors, most, pageFactors, short, VALUED } from './value.ts'
import { ADDRESS, LINK_KINDS, PAGE_TYPES, type PageStatus } from './wiki/model.ts'
import { pageNotFound, SEEN } from './wiki/pages.ts'

export const MAX_QUERY = 1000
// Each phrase left out is looked for, word after word, in every row that has any of the words asked for. In 60 000 pages
// four of them add a fifth to a third to the slowest search, five or more a half to all of it again.
export const MAX_LEFT_OUT = 4
export const MAX_OFFSET = 10_000
export const SEARCH_TYPES: readonly string[] = [...new Set<string>([...ENTRY_TYPES, ...PAGE_TYPES])]

export const INCLUDES = ['forgotten', 'superseded', 'expired', 'stale'] as const
export type Include = (typeof INCLUDES)[number]

export type SearchRequest = {
  q: string
  in?: 'entries' | 'pages' | 'both'
  brains?: string[] // slugs; absent: every brain the key can read
  include?: Include[]
  types?: string[]
  tags?: string[]
  prefix?: string // a topic or address and everything under it
  from?: Date
  to?: Date // up to and including
  before?: Date // up to, not including
  author?: string // account id
  client?: string // credential id
  session?: string // entries only
  // The session of whoever searches, when they name it: what they are shown in its brain is of it. It limits nothing.
  inSession?: string
  ref?: string // entries only
  limit?: number
  offset?: number
  neighbours?: boolean
  order?: 'value' | 'date' // date: the newest first, whatever it is worth
}

export type LinkedFrom = {
  pageId: string
  address: string
  title: string
  kind: string
  direction: 'out' | 'in'
}

export type Hit = {
  kind: 'entry' | 'page'
  id: string
  address?: string
  brain: string
  type: string
  state: string
  title: string
  snippet: string
  why: 'words' | 'meaning' | 'words+meaning' | 'recent' | 'link'
  reason: string
  // What it is ordered by, and what that is made of (spec learning-memory R5); none when the order is by date.
  score?: number
  factors?: Factors
  linkedFrom?: LinkedFrom
  at: string
  // Of a page, always false (wiki/pages.ts, SEEN).
  unreviewed?: false
  reviewedByAgent?: false
}

// What a search leaves out by default and says so (spec rsc-brain-search-at-scale, CA8), in the order it is written.
export const LEFT_OUT = ['superseded', 'expired', 'stale'] as const
type Unasked = (typeof LEFT_OUT)[number]
export type LeftOut = {
  count: number // how many would be on this page of results
  states: Partial<Record<Unasked, number>>
  include: string // the "include" that brings them, with what was asked for already
  // The best, by how well they match, three at most.
  best: {
    kind: 'entry' | 'page'
    brain: string
    id: string
    address?: string
    title: string
    state: string
    supersededBy?: { id: string; address?: string; title: string }
  }[]
}

export type SearchResult = {
  items: Hit[]
  leftOut?: LeftOut
  neighbours?: Hit[]
  next: number | null
  note?: string
  meaning?: 'on' | 'unavailable'
}

export type ParsedQuery = {
  text: string // the free words, as they were written
  anyWords: string[]
  phrases: string[]
  excluded: string[]
  excludedPhrases: string[]
}

function leftOutBy(token: string): string[] {
  const parts = wordsOf(token).filter((w) => kept(w) && w.length >= 3)
  return parts.length > 0 ? parts : searchWords(token).filter(kept).slice(0, 1)
}

export function parseQuery(q: string): ParsedQuery {
  const phrases: string[] = []
  const excludedPhrases: string[] = []
  // Any quoted text is a phrase; a minus right before the quote, at the start or after a space, excludes it.
  const rest = q.replace(/((?<=^|\s)-)?"([^"]+)"/g, (_, minus: string | undefined, p: string) => {
    if (p.trim()) (minus ? excludedPhrases : phrases).push(p.trim())
    return ' '
  })
  const excluded: string[] = []
  const free: string[] = []
  for (const token of rest.split(/\s+/)) {
    if (!token) continue
    // One or two characters with a figure first, after a minus, are a number and not something to leave out («-20»).
    if (/^-./u.test(token) && !/^-\p{N}[\p{L}\p{N}]?[^\p{L}\p{N}]*$/u.test(token))
      excluded.push(token.slice(1))
    else free.push(token)
  }
  const text = free.join(' ')
  // The same words in a row are the same phrase, whatever the signs between them.
  const once = (xs: string[]) => [...new Map(xs.map((x) => [wordsOf(x).map(plain).join(' '), x])).values()]
  return {
    text,
    anyWords: searchWords(text),
    // Said twice, a phrase asks for nothing more.
    phrases: once(phrases),
    // Each part of three characters or more is left out («-2019/2020»: 2019 and 2020); with none, the number as it is written.
    excluded: once(excluded.flatMap(leftOutBy)),
    excludedPhrases: once(excludedPhrases),
  }
}

// What closeness in meaning is worth next to the words, from 0 (as close as nothing) to this (the same). Set with half of
// the evaluation set (test/fixtures/relevance).
export const BY_MEANING = { most: 0.5 }

export type Candidate = {
  kind: 'entry' | 'page'
  id: string
  brainSlug: string
  at: Date
  depth: number // how many replacements away from something not superseded (0: not superseded)
  byWords: boolean // false: found by meaning only
  byMeaning: boolean
  piece?: number // of a long text found by meaning, the piece that is closest (pieces.ts)
  score: number // 0 when nothing is scored: an empty search, or one by date
  factors: Factors | null
  // Left out by its state: what has to be asked for to see it.
  needs: Unasked[]
}

export type Target = { id: string; slug: string; curator: boolean }

async function targetsOf(ctx: Ctx, slugs: string[] | undefined): Promise<Target[]> {
  const targets: Target[] = []
  if (slugs && slugs.length > 0) {
    for (const slug of slugs) {
      try {
        const { brain, role } = await inBrain(ctx, { slug })
        if (!targets.some((t) => t.id === brain.id))
          targets.push({ id: brain.id, slug: brain.slug, curator: role === 'curator' })
      } catch (err) {
        // A brain you cannot read is left out without saying so; alone, it answers like a missing one.
        // Any other failure is a real error.
        if (slugs.length === 1 || !(err instanceof AppError) || err.status !== 404) throw err
      }
    }
  } else {
    for (const b of await listBrains(ctx))
      targets.push({ id: b.id, slug: b.slug, curator: b.role === 'curator' })
  }
  return targets
}

// A session that is not theirs, or of a brain they do not see, is as one that does not exist.
async function sessionOfOwn(ctx: Ctx, id: string): Promise<{ id: string; brainId: string }> {
  const { brain } = await ownSession(ctx, id, false)
  return { id, brainId: brain.id }
}

export async function search(ctx: Ctx, r: SearchRequest): Promise<SearchResult> {
  if (r.q.length > MAX_QUERY) {
    throw invalid(`A search has at most ${MAX_QUERY} characters.`, 'Search with the key words only.')
  }
  // Prefixes are topics or addresses; "style" and "style/" both mean "style" and everything under it.
  const prefix = r.prefix?.replace(/\/+$/, '')
  if (prefix !== undefined && !ADDRESS.test(prefix)) {
    throw invalid(
      '"prefix" must be a topic or an address, like "style/intros".',
      'Use lowercase words joined by "/".',
    )
  }
  const bad = r.types?.find((t) => !SEARCH_TYPES.includes(t))
  if (bad) throw invalid(`Unknown type "${bad}".`, `Use any of: ${SEARCH_TYPES.join(', ')}.`)
  const include = new Set(r.include ?? [])
  const limit = r.limit ?? 10
  const offset = r.offset ?? 0
  const targets = await targetsOf(ctx, r.brains)
  const named = r.inSession === undefined ? null : await sessionOfOwn(ctx, r.inSession)
  if (targets.length === 0) return { items: [], next: null, note: noteFor(r, include) }

  const query = parseQuery(r.q)
  // A phrase with nothing to search for ("!!!") is no phrase.
  query.phrases = query.phrases.filter((x) => /[\p{L}\p{N}]/u.test(x))
  query.excludedPhrases = query.excludedPhrases.filter((x) => /[\p{L}\p{N}]/u.test(x))
  // Never fewer in silence: what was asked to be left out would be shown.
  if (query.excludedPhrases.length > MAX_LEFT_OUT) {
    throw invalid(
      `A search leaves out at most ${MAX_LEFT_OUT} phrases (-"…"); this one has ${query.excludedPhrases.length}.`,
      'Keep the ones that matter most, or leave out single words (-word), which have no such limit.',
    )
  }
  const byDate = r.order === 'date'
  const found = await ranked(ctx, {
    r,
    query,
    targets,
    include,
    want: offset + limit + 1,
    prefix,
    told: true,
  })
  const { candidates, out, asked, meaning } = found
  // The page of results as it would be with nothing left out, by how well each matches: what replaced something goes
  // before it only among results, and here it is said what there is.
  const missing =
    out.length === 0
      ? []
      : [...candidates, ...out]
          .map((c) => ({ ...c, depth: 0 }))
          .sort(inOrder)
          .slice(offset, offset + limit)
          .filter((c) => c.needs.length > 0)
  const ordered = candidates.sort(inOrder)
  const slice = ordered.slice(offset, offset + limit)
  const words = [...query.anyWords, ...query.phrases.flatMap(wordsOf)]
  const items = await describe(ctx.db, ctx.clock(), slice, asked, found.empty || byDate, words, query.phrases)
  const leftOut =
    missing.length > 0 ? await leftOutOf(ctx, missing, include, asked, words, query.phrases) : undefined

  const result: SearchResult = {
    items,
    next: ordered.length > offset + limit && offset + limit <= MAX_OFFSET ? offset + limit : null,
  }
  if (r.neighbours) {
    const firstPages = items.filter((h) => h.kind === 'page').slice(0, 5)
    const statuses = pageStatuses(include)
    result.neighbours = (
      await neighboursOf(
        ctx.db,
        firstPages.map((h) => h.id),
        { hops: 1, direction: 'both', statuses },
      )
    )
      .filter((n) => !items.some((h) => h.kind === 'page' && h.id === n.id))
      .map((n) => broughtBy(n, firstPages))
      .map((n) =>
        n.factors && n.score !== undefined
          ? { ...n, score: short(n.score), factors: shortened(n.factors) }
          : n,
      )
  }
  // In all of them or in none: who searches again because one is gone is written down once.
  await ctx.db.tx(async (db) => {
    for (const t of targets) {
      // What is named as left out is shown too: who searched can open it, and use it.
      const mine = [...items, ...(result.neighbours ?? []), ...(leftOut?.best ?? [])].filter(
        (h) => h.brain === t.slug,
      )
      await track(db, ctx, {
        brainId: t.id,
        kind: 'search',
        query: r.q,
        ...(named?.brainId === t.id ? { session: named.id } : {}),
        resultIds: mine.map((h) => h.id),
        // Every result is shown (spec learning-memory C1); found by words, meaning, both, as recent, or by a link.
        items: mine.map(
          (h): Served => ({
            kind: h.kind,
            id: h.id,
            type: h.type,
            via: h.why,
            origin: originOf(h.kind),
            shown: true,
          }),
        ),
      })
    }
  })
  if (meaning !== 'off') result.meaning = meaning
  const notes: string[] = []
  if (meaning === 'unavailable') notes.push('Meaning search unavailable: results are by words only.')
  if (items.length === 0) notes.push(noteFor(r, include))
  if (leftOut) {
    const { best, ...said } = leftOut
    result.leftOut = {
      ...said,
      best: best.map((h) => ({
        kind: h.kind,
        brain: h.brain,
        id: h.id,
        ...(h.address === undefined ? {} : { address: h.address }),
        title: h.title,
        state: h.state,
        ...(h.supersededBy ? { supersededBy: h.supersededBy } : {}),
      })),
    }
    const each = LEFT_OUT.filter((s) => said.states[s]).map((s) => `${said.states[s]} ${s}`)
    notes.push(
      `Left out of these results by their state: ${each.join(', ')}. "leftOut" names the best; to have them all, search with include=${said.include} (what is superseded comes after what is in force).`,
    )
  }
  if (notes.length > 0) result.note = notes.join(' ')
  return result
}

// A text with what is secret taken out, and no mark in its place.
export const withoutSecrets = (text: string) =>
  redact(text).text.replaceAll(SECRET_MARK, ' ').replaceAll(PRIVATE_MARK, ' ')

// The first `want` entries and pages of some brains for what is asked, by what they are worth, and those that their state
// leaves out (`told`). What a search and the start context of a task have in common.
export async function ranked(
  ctx: Ctx,
  o: {
    r: Pick<SearchRequest, 'in' | 'order' | 'session' | 'ref'> & Partial<SearchRequest>
    query: ParsedQuery
    targets: Target[]
    include: Set<Include>
    want: number
    wantPages?: number // when not so many pages as entries are
    prefix?: string | undefined
    told?: boolean
    gate?: number
    kept?: Kept
  },
): Promise<{
  candidates: Candidate[]
  out: Candidate[]
  asked: string | null // what is asked for, as a query
  empty: boolean
  meaning: 'off' | 'on' | 'unavailable'
  enough: number // the relevance from which something is about what is asked, given `gate`
}> {
  const { r, query, targets, include, want, prefix } = o
  const kept = o.kept ?? keptOnce(ctx.clock())
  const wantOf = (kind: Candidate['kind']) => (kind === 'page' ? (o.wantPages ?? want) : want)
  const empty = query.anyWords.length === 0 && query.phrases.length === 0
  const byDate = r.order === 'date'
  // The words as queries, and all that is asked for as one (what brain_query gives), worked out once.
  const forms = await formsOf(ctx.db, query.anyWords)
  const asked =
    query.phrases.length === 0
      ? [...forms.values()].flatMap((f) => f.any ?? []).join(' | ') || null
      : ((
          await ctx.db.one<{ q: string | null }>(
            "SELECT brain_query($1::text[], $2::text[], '{}'::text[])::text AS q",
            [query.anyWords, query.phrases],
          )
        )?.q ?? null)
  const scope = r.in ?? 'both'
  // A session or a reference belongs to the journal: with either, pages are left out.
  const entriesToo = scope !== 'pages'
  const pagesToo = scope !== 'entries' && r.session === undefined && r.ref === undefined
  // Close in meaning, when meaning search is on: never for an empty search, nor with an exact phrase
  // (it asks for those words, not for their meaning), nor by date (the newest of what is only close would go first).
  // Only the words searched for are sent, not the excluded ones.
  // And without the secrets, as it is kept (trail.ts): a task may bring them.
  const clean = searchWords(withoutSecrets(query.text))
  const parts = partsOf(clean)
  const meaning =
    empty || byDate || query.phrases.length > 0 || clean.length === 0
      ? { status: 'off' as const, entries: NOTHING_CLOSE, pages: NOTHING_CLOSE }
      : await meaningMatches(
          ctx,
          targets.map((t) => t.id),
          clean.filter((w) => !parts.has(w)).join(' '),
          [...(entriesToo ? ['entry' as const] : []), ...(pagesToo ? ['page' as const] : [])],
        )
  const kinds: Table[] = [
    ...(entriesToo ? ['entries' as const] : []),
    ...(pagesToo ? ['pages' as const] : []),
  ]
  // What a table is read for: what of it, and what of that was read before.
  type Pass = { read: Needs; valued?: Needs | null; not?: Read }
  const gather = async (
    db: Db,
    by: Map<Table, Ranking> | null,
    leftOut = false,
    passes?: Map<Table, Pass>,
  ): Promise<Candidate[]> => {
    const out: Candidate[] = []
    for (const kind of kinds) {
      const pass = passes?.get(kind)
      if (passes && !pass) continue
      const first = wantOf(kind === 'pages' ? 'page' : 'entry')
      const c = {
        r,
        targets,
        include,
        query,
        empty,
        byDate,
        prefix,
        want: first,
        ranked: by?.get(kind) ?? null,
        kept,
        leftOut,
        ...pass,
      }
      out.push(
        ...(kind === 'entries'
          ? await entryCandidates({ ...ctx, db }, { ...c, near: meaning.entries })
          : await pageCandidates({ ...ctx, db }, { ...c, near: meaning.pages })),
      )
    }
    return out
  }
  // What the states not asked for leave out. An empty search looks for nothing, so nothing is missing from it.
  const told = o.told && !empty && LEFT_OUT.some((s) => !include.has(s))
  const out: Candidate[] = []
  let enough = o.gate ?? 0
  // What the rarest words find, and then whatever else could go among the results asked for (rarity.ts). With
  // superseded results everything at once: what replaced one goes before it, whatever words each has.
  const byRarity = () =>
    ctx.db.tx(async (db) => {
      await textIndexOnly(db)
      const ranking = await rankingOf(
        db,
        kinds,
        targets.map((t) => t.id),
        query.anyWords,
        query.text,
        query.phrases,
        query.text,
        forms,
        include.has('forgotten') ? curated(targets) : [],
      )
      const [any] = ranking.values()
      if (o.gate !== undefined && any)
        enough = enoughOf(any, o.gate, await heaviestOf(db, ranking, targets, ctx.clock()))
      const nearOf = (kind: Table) => (kind === 'pages' ? meaning.pages : meaning.entries).ids.length > 0
      const once = byDate || include.has('superseded') || query.phrases.length > 0
      const first = new Map([...ranking].map(([k, by]) => [k, once ? everything(by) : readFirst(by)]))
      const worth = once ? null : await worthOf(db, kinds, targets)
      // With `found`, what is asked for, already read: only what may go among it.
      const best = async (leftOut: boolean, found?: Candidate[]) => {
        const passes = new Map<Table, Pass>([...first].map(([k, read]) => [k, { read }]))
        const some = found ?? (await gather(db, ranking, leftOut, passes))
        if (once && !found) return some
        // What a row has to be worth to go among the results asked for, and so, with what its other factors can be at most,
        // what its words have to add up to. What is close in meaning is all read already, or is read whatever it says.
        const rest = new Map<Table, Pass>()
        for (const [kind, by] of ranking) {
          // For the context, which has the first of each kind, among its own: many pages would leave entries unread.
          const own = kind === 'pages' ? 'page' : 'entry'
          const least =
            o.gate === undefined
              ? leastScore(some, want)
              : leastScore(
                  some.filter((c) => c.kind === own),
                  wantOf(own),
                )
          const to = (at: number) => reaching(by, (least / at) * fullOf(by))
          const at = worth?.get(kind)
          // What a phrase adds is not in what the words need: with one, what has it is read whole.
          const read = at ? to(at.plain) : everything(by)
          const valued = at?.valued ? to(at.valued) : null
          // Of what is left out, what is close in meaning is told too, though nothing there has a word of what is asked.
          if (!read && !valued && !(found && nearOf(kind))) continue
          const pass = { read: read ?? { any: [], top: [] }, valued }
          rest.set(kind, found ? pass : { ...pass, not: first.get(kind) as Read })
        }
        // While pages are saved, the text index may give again what it was told to leave out.
        const seen = new Set(some.map((c) => c.id))
        const more = (await gather(db, ranking, leftOut, rest)).filter((c) => !seen.has(c.id))
        return found ? more : [...some, ...more]
      }
      const found = await best(false)
      if (told) out.push(...(await best(true, found)))
      return found
    })
  const candidates = empty ? await gather(ctx.db, null) : await byRarity()
  // The first so many of each kind: read in two times, there may be more, and then there would be what one reading of
  // everything does not give.
  const firsts = (['page', 'entry'] as const).flatMap((k) =>
    candidates
      .filter((c) => c.kind === k)
      .sort(inOrder)
      .slice(0, wantOf(k)),
  )
  const closest = new Map(
    [meaning.entries, meaning.pages].flatMap((m) => m.ids.map((id, i) => [id, m.pieces[i] ?? 0] as const)),
  )
  for (const c of [...firsts, ...out]) if (c.byMeaning) c.piece = closest.get(c.id) ?? 0
  return { candidates: firsts, out, asked, empty, meaning: meaning.status, enough }
}

// What a row is worth, at least, to go among the first `want` with these: 0 when there are not so many.
const leastScore = (found: Candidate[], want: number): number =>
  [...found].sort(inOrder)[want - 1]?.score ?? 0

// The heaviest words, the heaviest first, that something in force has: no more than count for the gate. The others are
// only in what was replaced, withdrawn, forgotten or expired.
async function heaviestOf(db: Db, ranking: Map<Table, Ranking>, targets: Target[], now: Date) {
  const [any] = ranking.values()
  const left = (any?.words ?? []).filter((w) => w.most > 0).sort((a, b) => b.most - a.most)
  const inForce = { pages: "x.status IN ('current', 'stale')", entries: vigentEntry('x', '$2') }
  const out: Ranking['words'] = []
  while (left.length > 0 && out.length < ENOUGH) {
    const some = left.splice(0, ENOUGH)
    const has = some.map((_, i) =>
      [...ranking]
        .map(
          ([t, by]) =>
            `EXISTS (SELECT 1 FROM ${t} x WHERE ${inBrains('x.brain_id = ANY($1::text[])', by)} AND x.search @@ $${i + 3}::tsquery AND ${inForce[t]})`,
        )
        .join(' OR '),
    )
    const row = await db.one<{ has: boolean[] }>(
      `SELECT ARRAY[${has.join(', ')}] AS has, $2::timestamptz AS now`,
      [targets.map((t) => t.id), now, ...some.map((w) => any?.forms.get(w.word)?.any ?? null)],
    )
    out.push(...some.filter((_, i) => row?.has[i]))
  }
  return out.slice(0, ENOUGH)
}

// How much a row of each table can be worth in these brains, whatever its words.
async function worthOf(db: Db, kinds: Table[], targets: Target[]) {
  const is = (table: Table, x: string) =>
    `EXISTS (SELECT 1 FROM ${table} x WHERE x.brain_id = ANY($1::text[]) AND ${x})`
  const has = await db.one<{ pages: boolean; entries: boolean }>(
    `SELECT ${is('pages', VALUED.pages('x'))} AS pages, ${is('entries', VALUED.entries('x'))} AS entries`,
    [targets.map((t) => t.id)],
  )
  return new Map(kinds.map((k) => [k, most(k, has?.[k] === true)]))
}

// A page that is there because one of the results links to it: as relevant as that one, and never above it (CA-D15).
export function broughtBy<T extends Hit>(n: T, from: Hit[]): T {
  const by = from.find((h) => h.kind === 'page' && h.id === n.linkedFrom?.pageId)
  if (!by?.factors || by.score === undefined || !n.factors) {
    const { factors: _, ...bare } = n
    return bare as T
  }
  const factors: Factors = { ...n.factors, relevance: by.factors.relevance }
  const score = product(factors)
  return score > by.score
    ? { ...n, factors: { ...factors, capped_by: by.id }, score: by.score }
    : { ...n, factors, score }
}
const product = (f: Factors) => (f.relevance ?? 1) * f.age * f.confidence * f.usefulness * f.pinned

// How many are left out, in which states, how to ask for them, and the best three, each with what replaced it while
// that can be read.
async function leftOutOf(
  ctx: Ctx,
  missing: Candidate[],
  include: Set<Include>,
  asked: string | null,
  words: string[],
  phrases: string[],
) {
  const states: LeftOut['states'] = {}
  const ask = new Set<Include>(include)
  for (const c of missing) {
    const [state] = c.needs
    if (state) states[state] = (states[state] ?? 0) + 1
    for (const n of c.needs) ask.add(n)
  }
  const best = await describe(ctx.db, ctx.clock(), missing.slice(0, 3), asked, false, words, phrases)
  // The end of the chain, what is in force now. When the end cannot be read, or there is none (a loop), nothing is named:
  // what is in between was replaced too.
  const last = (table: Table, address: string, inForce: string) =>
    `(WITH RECURSIVE chain(of, id) AS (
        SELECT o.id, o.superseded_by FROM ${table} o WHERE o.id = ANY($1::text[]) AND o.superseded_by IS NOT NULL
        UNION
        SELECT c.of, n.superseded_by FROM chain c JOIN ${table} n ON n.id = c.id WHERE n.superseded_by IS NOT NULL)
      SELECT c.of, n.id, ${address} AS address, n.title
        FROM chain c JOIN ${table} o ON o.id = c.of JOIN ${table} n ON n.id = c.id AND n.brain_id = o.brain_id
       WHERE n.superseded_by IS NULL AND ${inForce})`
  const by = await ctx.db.query<{ of: string; id: string; address: string | null; title: string }>(
    `${last('entries', 'NULL', "n.state = 'active'")} UNION ALL
     ${last('pages', 'n.address', "n.status IN ('current', 'stale')")}`,
    [best.map((h) => h.id)],
  )
  return {
    count: missing.length,
    states,
    include: INCLUDES_ASKED.filter((x) => ask.has(x)).join(','),
    best: best.map((h) => {
      const n = by.find((x) => x.of === h.id)
      return {
        ...h,
        ...(n
          ? {
              supersededBy: {
                id: n.id,
                ...(n.address === null ? {} : { address: n.address }),
                title: n.title,
              },
            }
          : {}),
      }
    }),
  }
}
const INCLUDES_ASKED: Include[] = [...LEFT_OUT, 'forgotten']

function noteFor(r: SearchRequest, include: Set<Include>): string {
  const filtered =
    (r.brains?.length ?? 0) > 0 ||
    (r.types?.length ?? 0) > 0 ||
    (r.tags?.length ?? 0) > 0 ||
    include.size > 0 ||
    [r.prefix, r.from, r.to, r.before, r.author, r.client, r.session, r.ref].some((v) => v !== undefined) ||
    (r.in !== undefined && r.in !== 'both')
  return filtered ? 'No results. Try without filters, or in all your brains.' : 'No results. Try other words.'
}

function pageStatuses(include: Set<Include>): PageStatus[] {
  const s: PageStatus[] = ['current']
  if (include.has('stale')) s.push('stale')
  if (include.has('superseded')) s.push('superseded')
  return s
}

// Each value becomes a parameter only where the SQL uses it: PostgreSQL cannot type an unused one.
function paramList() {
  const params: unknown[] = []
  const p = (v: unknown) => {
    params.push(v)
    return `$${params.length}`
  }
  return { params, p }
}

type Near = { ids: string[]; sims: number[] }
// The entries past their days that their use keeps (lapse.ts), read once for a whole search, on whatever connection it is
// at when it first needs them.
export type Kept = (db: Db, lifetimes: Map<string, Lifetimes>) => Promise<string[]>
export const keptOnce = (now: Date): Kept => {
  let ids: Promise<string[]> | undefined
  return (db, lifetimes) => {
    ids ??= keptByUse(db, now, lifetimes)
    return ids
  }
}
// What the candidates of one kind are chosen with. `ranked`: by how rare the words are (rarity.ts), or, for an
// empty search, by nothing.
type Choice = {
  r: Partial<SearchRequest>
  targets: Target[]
  include: Set<Include>
  query: ParsedQuery
  empty: boolean
  byDate: boolean
  prefix: string | undefined
  want: number
  near: Near
  ranked: Ranking | null
  read?: Needs // by how rare the words are: what is read of the table
  valued?: Needs | null // and of its rows that are worth more than the rest
  not?: Read // and what was read of it before
  kept: Kept
  leftOut: boolean // what the states not asked for leave out, instead of what is asked for
}

// How relevant what is found in two ways is, each from 0 to 1.
const both = (a: string, b: string) => `(1 - (1 - ${a}) * (1 - ${b}))`

// The match and the score of a search over one kind. With results close in meaning, a result matches by
// words or by meaning; `byWords` says which.
type Text = {
  byWords: string
  byMeaning: string
  relevance: string // from 0 to 1
}
function textConditions(
  alias: string,
  o: Choice,
  scope: string,
  valued: string,
  p: (v: unknown) => string,
  conditions: string[],
): Text {
  const { query: q, near, ranked } = o
  const col = `${alias}.search`
  const idCol = `${alias}.id`
  // Exclusions apply on their own, also with nothing else asked: a result with any excluded word, in
  // any of the three word forms, or with an excluded phrase, is left out.
  if (q.excluded.length > 0) {
    conditions.push(
      `coalesce(${col} @@ brain_query('{}'::text[], '{}'::text[], ${p(q.excluded)}::text[]), true)`,
    )
  }
  for (const phrase of q.excludedPhrases) {
    conditions.push(
      `NOT coalesce(${col} @@ brain_query('{}'::text[], ${p([phrase])}::text[], '{}'::text[]), false)`,
    )
  }
  const all = { byWords: 'true', byMeaning: 'false' }
  if (o.empty || ranked === null) return { ...all, relevance: 'NULL::double precision' }
  const matching = (words: string[]) =>
    `${col} @@ brain_query(${p(words)}::text[], ${p(q.phrases)}::text[], '{}'::text[])`
  // A bare match, so the text index can serve it. With a phrase, all the words asked for: it has to have one of them too;
  // the index finds what has the words of the phrase, and only there it is looked for as a phrase.
  const first =
    q.phrases.length > 0
      ? `(${col} @@ brain_may(${p(q.anyWords)}::text[], ${p(q.phrases)}::text[]) AND (${matching(q.anyWords)}) IS TRUE)`
      : !o.read
        ? matching(q.anyWords)
        : o.valued
          ? `(${needsSql(col, ranked, o.read, o.not, p)}
              OR (${alias}.brain_id = ANY(${scope}) AND ${valued} AND ${needsSql(col, ranked, o.valued, o.not, p)}))`
          : needsSql(col, ranked, o.read, o.not, p)
  if (o.byDate) {
    conditions.push(first)
    return { ...all, relevance: 'NULL::double precision' }
  }
  const rank = `${scoreSql(col, ranked, p)}::double precision / ${p(fullOf(ranked))}::double precision`
  if (o.not) {
    conditions.push(first)
    if (near.ids.length > 0) conditions.push(`${idCol} <> ALL(${p(near.ids)}::text[])`)
    // Worked out as in the first reading, to the last decimal: two that are worth the same go by their dates.
    return { ...all, relevance: near.ids.length > 0 ? both(rank, '0') : `(${rank})` }
  }
  if (near.ids.length === 0) {
    conditions.push(first)
    return { ...all, relevance: `(${rank})` }
  }
  const words = matching(q.anyWords)
  const ids = p(near.ids)
  // Found by both, it is worth more than by one of them, and never above 1 (spec learning-memory D5).
  const close = `(SELECT ${BY_MEANING.most} * greatest(0, u.s - ${MIN_SIMILARITY}) / ${1 - MIN_SIMILARITY} FROM unnest(${ids}::text[], ${p(near.sims)}::real[]) AS u(i, s) WHERE u.i = ${idCol})::double precision`
  conditions.push(`(${first} OR ${idCol} = ANY(${ids}::text[]))`)
  return {
    byWords: `coalesce(${words}, false)`,
    byMeaning: `${idCol} = ANY(${ids}::text[])`,
    relevance: both(`CASE WHEN ${words} THEN ${rank} ELSE 0 END`, `coalesce(${close}, 0)`),
  }
}

// A superseded result never goes before what replaced it (spec B3 «El orden», CA17b): results are
// ordered first by how many replacements away they are from something current, so a successor always
// comes before what it replaced, a chain keeps its order, and the key is the row's own (pages of
// results are stable). Chains longer than 20, or loops, stop counting at 20.
const depthOf = (table: 'entries' | 'pages', alias: string) =>
  `CASE WHEN ${alias}.superseded_by IS NULL THEN 0 ELSE (
     WITH RECURSIVE chain(id, d) AS (
       SELECT ${alias}.superseded_by, 1
       UNION ALL
       SELECT x.superseded_by, h.d + 1 FROM chain h JOIN ${table} x ON x.id = h.id
        WHERE x.superseded_by IS NOT NULL AND h.d < 20)
     SELECT max(d) FROM chain) END`

const curated = (targets: Target[]) => targets.filter((t) => t.curator).map((t) => t.id)

async function entryCandidates(ctx: Ctx, o: Choice): Promise<Candidate[]> {
  const { r, targets, include, prefix, want } = o
  const scored = !o.empty && !o.byDate
  const { params, p } = paramList()
  const scope = p(targets.map((t) => t.id))
  const conditions = [inBrains(`e.brain_id = ANY(${scope})`, o.ranked), "e.state <> 'purged'"]
  conditions.push(
    include.has('forgotten') && !o.leftOut
      ? `(e.state = 'active' OR e.brain_id = ANY(${p(curated(targets))}::text[]))`
      : "e.state = 'active'",
  )
  const current: Partial<Record<Unasked, string>> = {}
  if (!include.has('superseded')) current.superseded = 'e.superseded_by IS NULL'
  // Spec learning-memory B2: lapsed by its type's lifetime or a date set by hand (CA-B6, B9).
  if (!include.has('expired')) {
    const lifetimes = await lifetimesByBrain(
      ctx.db,
      targets.map((t) => t.id),
    )
    current.expired = notLapsedIn('e', ctx.clock(), lifetimes, await o.kept(ctx.db, lifetimes), p)
  }
  const inForce = Object.values(current)
  if (!o.leftOut) conditions.push(...inForce)
  else if (inForce.length === 0) return []
  else conditions.push(`NOT (${inForce.join(' AND ')})`)
  const needs = Object.entries(current).map(([state, is]) => `CASE WHEN NOT (${is}) THEN '${state}' END`)
  if (r.types?.length) conditions.push(`e.type = ANY(${p(r.types)}::text[])`)
  if (r.tags?.length) conditions.push(`e.tags @> ${p(r.tags)}::text[]`)
  if (prefix !== undefined) {
    const x = p(prefix)
    conditions.push(`(e.topic = ${x} OR left(e.topic, length(${x}) + 1) = ${x} || '/')`)
  }
  if (r.from) conditions.push(`e.created_at >= ${p(r.from)}`)
  if (r.to) conditions.push(`e.created_at <= ${p(r.to)}`)
  if (r.before) conditions.push(`e.created_at < ${p(r.before)}`)
  if (r.author) conditions.push(`e.author_id = ${p(r.author)}`)
  if (r.client) conditions.push(`e.credential_id = ${p(r.client)}`)
  if (r.session) conditions.push(`e.session_id = ${p(r.session)}`)
  // An entry belongs to a job's reference if any of its revisions was written under it (spec B1).
  if (r.ref) {
    conditions.push(
      `EXISTS (SELECT 1 FROM entry_revisions rv WHERE rv.entry_id = e.id AND rv.stamped_ref = ${p(r.ref)})`,
    )
  }
  const x = textConditions('e', o, scope, VALUED.entries('e'), p, conditions)
  const rows = await ctx.db.query<Row>(
    chosen(
      `SELECT e.id, b.slug, e.created_at AS at, ${o.leftOut ? `array_remove(ARRAY[${needs.join(', ')}], NULL) AS needs` : 'NULL AS needs'}, e.superseded_by, ${x.byWords} AS by_words, ${x.byMeaning} AS by_meaning,
              ${x.relevance} AS relevance, ${scored ? factorsSql(entryFactors('e', p(ctx.clock()))) : UNSCORED}
         FROM entries e JOIN brains b ON b.id = e.brain_id
        WHERE ${conditions.join(' AND ')}`,
      o.leftOut || o.byDate ? '0' : depthOf('entries', 'c'),
      p(want),
      scored,
    ),
    params,
  )
  return rows.map((x) => candidate('entry', x, scored))
}

async function pageCandidates(ctx: Ctx, o: Choice): Promise<Candidate[]> {
  const { r, targets, include, prefix, want } = o
  const scored = !o.empty && !o.byDate
  const { params, p } = paramList()
  const scope = p(targets.map((t) => t.id))
  const statuses = o.leftOut
    ? (['superseded', 'stale'] as const).filter((s) => !include.has(s))
    : pageStatuses(include)
  if (statuses.length === 0) return []
  const conditions = [
    inBrains(`p.brain_id = ANY(${scope})`, o.ranked),
    `p.status = ANY(${p(statuses)}::text[])`,
  ]
  if (r.types?.length) conditions.push(`p.type = ANY(${p(r.types)}::text[])`)
  if (r.tags?.length) conditions.push(`p.tags @> ${p(r.tags)}::text[]`)
  if (prefix !== undefined) {
    const x = p(prefix)
    conditions.push(`(p.address = ${x} OR left(p.address, length(${x}) + 1) = ${x} || '/')`)
  }
  if (r.from) conditions.push(`p.updated_at >= ${p(r.from)}`)
  if (r.to) conditions.push(`p.updated_at <= ${p(r.to)}`)
  if (r.before) conditions.push(`p.updated_at < ${p(r.before)}`)
  // A page is by an author or a client if any of its revisions is.
  if (r.author) {
    conditions.push(
      `EXISTS (SELECT 1 FROM page_revisions rv WHERE rv.page_id = p.id AND rv.author_id = ${p(r.author)})`,
    )
  }
  if (r.client) {
    conditions.push(
      `EXISTS (SELECT 1 FROM page_revisions rv WHERE rv.page_id = p.id AND rv.credential_id = ${p(r.client)})`,
    )
  }
  const x = textConditions('p', o, scope, VALUED.pages('p'), p, conditions)
  const rows = await ctx.db.query<Row>(
    chosen(
      `SELECT p.id, b.slug, p.updated_at AS at, ${o.leftOut ? 'ARRAY[p.status] AS needs' : 'NULL AS needs'}, p.superseded_by, ${x.byWords} AS by_words, ${x.byMeaning} AS by_meaning,
              ${x.relevance} AS relevance, ${scored ? factorsSql(pageFactors('p')) : UNSCORED}
         FROM pages p JOIN brains b ON b.id = p.brain_id
        WHERE ${conditions.join(' AND ')}`,
      o.leftOut || o.byDate ? '0' : depthOf('pages', 'c'),
      p(want),
      scored,
    ),
    params,
  )
  return rows.map((x) => candidate('page', x, scored))
}

export const factorsSql = (f: { age: string; confidence: string; usefulness: string; pinned: string }) =>
  Object.entries(f)
    .map(([name, is]) => `${is} AS ${name}`)
    .join(', ')

const UNSCORED = 'NULL AS age, NULL AS confidence, NULL AS usefulness, NULL AS pinned'

const factorsOf = (x: Row, relevance: number | null): Factors => ({
  relevance,
  age: Number(x.age),
  confidence: Number(x.confidence),
  usefulness: Number(x.usefulness),
  pinned: Number(x.pinned),
})

const candidate = (kind: Candidate['kind'], x: Row, scored: boolean): Candidate => ({
  kind,
  id: String(x.id),
  brainSlug: String(x.slug),
  at: x.at as Date,
  depth: Number(x.depth),
  byWords: x.by_words !== false,
  byMeaning: x.by_meaning === true,
  score: scored ? Number(x.score) : 0,
  factors: scored ? factorsOf(x, Number(x.relevance)) : null,
  needs: (x.needs as Unasked[] | undefined) ?? [],
})

// The candidates of one kind: the first `want` in the order shown (inOrder). What a row is worth is said by the row and by
// what was asked, never by how many are asked for: so the pages of results follow one another.
// The rows come first with their factors, worked out once each (what OFFSET 0 keeps so) and by several processes when
// they are many: that is why how deep each one is, which only one process can follow, comes after.
function chosen(rows: string, depth: string, want: string, scored: boolean): string {
  const score = scored
    ? 'c.relevance * c.age * c.confidence * c.usefulness * c.pinned'
    : '0::double precision'
  return `SELECT * FROM (SELECT c.*, ${depth} AS depth, ${score} AS score FROM (${rows} OFFSET 0) c) c
           ORDER BY depth, score DESC, at DESC, id LIMIT ${want}`
}

export function inOrder(a: Candidate, b: Candidate): number {
  return (
    a.depth - b.depth ||
    b.score - a.score ||
    b.at.getTime() - a.at.getTime() ||
    (a.kind === b.kind ? 0 : a.kind === 'page' ? -1 : 1) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

const HEADLINE = "'StartSel=«,StopSel=»,MaxWords=30,MinWords=8,MaxFragments=2,FragmentDelimiter= … '"

// A fragment with what matched marked. The words are read as plain words first, then as Spanish, as English and as
// Catalan, so a form of the word ("claras" for "claro") is marked too. Only the start of a long
// text is read (a page body can hold 120 000 characters), so the cost of a page of results is bounded.
// PostgreSQL reads «18/2026» as one word, and in some locales «l’article» too, but they are searched by their parts: the
// parts are set apart for it with a character no text uses, which is taken off what it gives back.
export const SNIPPET_WINDOW = 8000
const APART = "E'\\uE000'"
// The point of «l·l» is a letter in some locales and parts the word in others: here it is read as «ĸ» (U+0138), which is a
// letter in all of them and never comes between two l, and given back as it was.
const DOT = "E'\\u0138'"
// The Catalan stems of a text read so: there «col·lecció» is «colĸlec», and «novel·la», «novelĸ»; in what is asked they are
// «collec» and «novel» (migration 0043).
const CATALAN = (() => {
  const q = "replace(w.q::text, '''~', '''')"
  return `(${q}::tsquery || replace(${q}, 'll', 'l' || ${DOT} || 'l')::tsquery || replace(${q}, 'l''', 'l' || ${DOT} || '''')::tsquery)`
})()
// `phrases`: those asked for in quotes that may be read in another way, as a parameter (asTheText). What is asked has them
// without accents, and there the stem of a word may be another one; so they are read as they were written too, and that is
// given only when it marks more.
const headline = (text: string, tsq: string, phrases?: string) => {
  const read = (as: string, q = 'w.q') => `ts_headline('${as}', w.t, ${q}, ${HEADLINE})`
  // One way of reading after another, and only until something is marked.
  let marked = `SELECT h FROM (SELECT ${read('simple')} AS h
                                       UNION ALL SELECT ${read('spanish')}
                                       UNION ALL SELECT ${read('english')}
                                       UNION ALL SELECT ${read('catalan', CATALAN)}) v
                         WHERE position('«' IN h) > 0 LIMIT 1`
  if (phrases !== undefined) {
    // One of nothing but words that are not read («de la») asks for nothing.
    const written = (as: string) =>
      `(SELECT w.q || coalesce(string_agg(y::text, ' | ')::tsquery, ''::tsquery)
          FROM (SELECT phraseto_tsquery('${as}', x) AS y FROM unnest(${phrases}::text[]) x) z WHERE numnode(y) > 0)`
    marked = `SELECT h FROM (SELECT (${marked}) AS h, 0 AS n
                             UNION ALL SELECT ${read('spanish', written('spanish'))}, 1
                             UNION ALL SELECT ${read('catalan', written('catalan'))}, 2) u
               WHERE h IS NOT NULL ORDER BY length(h) - length(replace(h, '«', '')) DESC, n LIMIT 1`
  }
  return `(SELECT regexp_replace(replace(replace(regexp_replace(
              coalesce((${marked}), ${read('simple')}),
              '» ' || ${APART} || '(.)' || ${APART} || ' «', '\\1', 'g'),
            ' ' || ${APART}, ''), ${APART} || ' ', ''), '([lL])' || ${DOT} || '(?=[lL])', '\\1·', 'g')
      FROM (SELECT regexp_replace(replace(regexp_replace(left(${text}, ${SNIPPET_WINDOW}),
                     '([0-9])([-/.:,_])(?=[0-9a-zA-Z])|([a-zA-Z])([-/.:,_])(?=[0-9])',
                     '\\1\\3 ' || ${APART} || '\\2\\4' || ${APART} || ' ', 'g'), '’', '’' || ${APART} || ' '),
                     '([lL])·(?=[lL])', '\\1' || ${DOT}, 'g') AS t,
                   ${tsq} AS q OFFSET 0) w)`
}

// Those of the phrases that may be read in another way: with an accent, or with the «l·l» that who asks may write «ll». A few,
// and none as long as a paragraph: each one is looked for in the whole of the text shown.
const READ_AS_WRITTEN = { most: 3, words: 8 }
const asTheText = (phrases: string[]): string[] | undefined => {
  const of = phrases
    .filter((x) => /[^\0-\x7f]|ll/i.test(x) && wordsOf(x).length <= READ_AS_WRITTEN.words)
    .slice(0, READ_AS_WRITTEN.most)
    .flatMap((x) => {
      const read = x.replace(/([lL])·(?=[lL])/g, '$1\u0138')
      return [...new Set([read, read.replace(/(?<=[aeiou])(l)(?=l[aeiouàèéíòóú])/gi, '$1\u0138')])]
    })
  return of.length > 0 ? of : undefined
}

// The visible part of each chosen result, with what matched marked. Only for the page of results, so
// the costly part runs on ten rows, not on every candidate.
async function describe(
  db: Db,
  now: Date,
  slice: Candidate[],
  asked: string | null, // what was searched for, as a query
  recent: boolean, // in the order of their dates
  words: string[],
  phrases: string[],
): Promise<Hit[]> {
  const entryIds = slice.filter((c) => c.kind === 'entry').map((c) => c.id)
  const pageIds = slice.filter((c) => c.kind === 'page').map((c) => c.id)
  const { params, p } = paramList()
  const empty = asked === null
  const tsq = empty ? '' : `${p(asked)}::tsquery`
  const written = empty ? undefined : asTheText(phrases)
  const quoted = written && p(written)
  const ids = p(entryIds)
  const pids = p(pageIds)
  const at = p(now)
  const rows = await db.query<Row>(
    `SELECT 'entry' AS kind, e.id, NULL AS address, e.type, e.title, b.slug,
            CASE WHEN e.state = 'forgotten' THEN 'forgotten'
                 WHEN e.superseded_by IS NOT NULL THEN 'superseded'
                 WHEN NOT ${notLapsed('e', at)} THEN 'expired'
                 ELSE 'active' END AS state,
            ${empty ? 'left(e.content, 200)' : headline("e.title || ' — ' || e.content", tsq, quoted)} AS snippet,
            length(e.title) + length(e.content) AS size
       FROM entries e JOIN brains b ON b.id = e.brain_id WHERE e.id = ANY(${ids}::text[])
     UNION ALL
     SELECT 'page', p.id, p.address, p.type, p.title, b.slug, p.status,
            ${
              empty
                ? "left(CASE WHEN p.summary <> '' THEN p.summary ELSE p.body END, 200)"
                : headline("concat_ws(' — ', p.title, nullif(p.summary, ''), p.body)", tsq, quoted)
            },
            length(p.title) + length(p.summary) + length(p.body)
       FROM pages p JOIN brains b ON b.id = p.brain_id WHERE p.id = ANY(${pids}::text[])`,
    params,
  )
  const byKey = new Map(rows.map((x) => [`${x.kind}:${x.id}`, x]))
  if (asked !== null && !recent)
    for (const [key, snippet] of await deepSnippets(db, slice, byKey, asked, words, phrases)) {
      const x = byKey.get(key)
      if (x) x.snippet = snippet
    }
  const out: Hit[] = []
  for (const c of slice) {
    const x = byKey.get(`${c.kind}:${c.id}`)
    if (!x) continue
    const hit: Hit = {
      kind: c.kind,
      id: c.id,
      brain: String(x.slug),
      type: String(x.type),
      state: String(x.state),
      title: String(x.title),
      snippet: String(x.snippet),
      why: recent ? 'recent' : c.byWords && c.byMeaning ? 'words+meaning' : c.byWords ? 'words' : 'meaning',
      reason: recent
        ? 'most recent'
        : c.byWords && c.byMeaning
          ? 'matched by words and meaning'
          : c.byWords
            ? 'matched by words'
            : 'matched by meaning',
      ...(c.factors ? { score: short(c.score), factors: shortened(c.factors) } : {}),
      at: c.at.toISOString(),
    }
    if (c.kind === 'page') {
      hit.address = String(x.address)
      Object.assign(hit, SEEN)
    }
    out.push(hit)
  }
  return out
}

// How much a quoted phrase says of a piece, next to each word. How many words the database is asked about to choose the pieces
// of one answer, and how much text it reads, at most, to find the phrases in it: reading costs as much as saving it did.
const QUOTED = 100
const ASKED_ABOUT = 1500
const READ_AGAIN = 60_000
// How much of a piece is looked at once it is normalised, when a character may become eighteen: one in Korean, whose
// syllables become three letters, whole.
const LOOKED_AT = 6000
// How many milliseconds in a row the choice of what to show may take from the others the server attends to.
const SLICE = 5

// To call between one step and the next: by the time they take, and not by what was read, so whatever a text is made of the
// others wait this long at most.
function givingWay(): () => Promise<void> {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < SLICE) return
    await new Promise((ok) => setImmediate(ok))
    since = performance.now()
  }
}

// How much of what was asked each piece has, by its text and its number: the words, and above them the phrases. Only the
// database knows all the forms of a word, but it is not given the pieces to read, which may be hundreds: it is given the
// words in them that begin like those asked for, each one once, and says of which they are a form.
async function saidIn(
  db: Db,
  texts: { key: string; pieces: { text: string }[] }[],
  words: string[],
  phrases: string[],
): Promise<Map<string, number>> {
  const has = new Map<string, number>()
  const forms = await formsOf(db, words)
  const asked = [...forms].flatMap(([w, f]) =>
    f.any == null ? [] : [{ word: plain(readAs(w)), form: f.any }],
  )
  const begins = [...new Set(asked.map((x) => x.word.slice(0, x.word.length > 5 ? 3 : 2)))]
  if (begins.length === 0) return has
  // With their accents, which tell one word from another («té», «te»), each one after its letter.
  const begun = begins.map((x) => [...x].map((c) => `${literal(c)}\\p{M}*`).join(''))
  const any = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${begun.join('|')})[\\p{L}\\p{M}\\p{N}]*`, 'gu')
  const withThem = asked.filter((x) => withSigns(x.word)).map((x) => ({ ...x, said: spaced(x.word) }))
  const quoted = phrases.map((x) => ({
    said: spaced(plain(readAs(x))),
    words: wordsOf(x)
      .filter((w) => forms.get(w)?.any != null)
      .map((w) => plain(w)),
  }))
  type Said = { key: string; text: string; words: Set<string>; also: string[]; literal: number }
  const read: Said[][] = []
  // The words found, by how far they are from the nearest one asked for.
  const found: string[][] = []
  const seen = new Set<string>()
  const pause = givingWay()
  for (const t of texts) {
    const pieces: Said[] = []
    for (const [n, p] of t.pieces.entries()) {
      await pause()
      const text = readAs(p.text).normalize('NFKD').slice(0, LOOKED_AT)
      const bare = withThem.length + quoted.length > 0 ? spaced(plain(text)) : ''
      const words = new Set(text.match(any))
      pieces.push({
        key: `${t.key} ${n}`,
        text: p.text,
        words,
        also: withThem.filter((x) => apartIn(bare, x.said)).map((x) => x.word),
        literal: quoted.filter((q) => apartIn(bare, q.said)).length,
      })
      for (const x of words) {
        if (seen.has(x) || x.length > 200) continue
        await pause()
        seen.add(x)
        const bare = plain(x)
        const far = asked.reduce((least, a) => Math.min(least, apart(bare, a.word)), bare.length + 1)
        found[far] ??= []
        found[far].push(x)
      }
    }
    read.push(pieces)
  }
  // Those most like a word that was asked for first, should there be too many.
  const some: string[] = []
  for (const xs of found) {
    if (some.length >= ASKED_ABOUT) break
    some.push(...(xs ?? []).slice(0, ASKED_ABOUT - some.length))
  }
  // Of each word in the pieces, the ones asked for that it is a form of, and how like them it is, up to 1.
  const formOf = new Map<string, [string, number][]>()
  if (some.length > 0)
    for (const r of await db.query<{ said: string; words: string[] }>(
      `SELECT x.said, array_agg(q.word) AS words
         FROM (SELECT w AS said, brain_tsv(w) AS v FROM unnest($1::text[]) w OFFSET 0) x
         JOIN unnest($2::text[], $3::text[]) AS q(word, form) ON x.v @@ q.form::tsquery GROUP BY 1`,
      [some.map((x) => x.normalize('NFC')), asked.map((x) => x.word), asked.map((x) => x.form)],
    )) {
      const said = r.said.normalize('NFKD')
      formOf.set(
        said,
        r.words.map((w) => [w, 1 / (1 + apart(plain(said), w))]),
      )
    }
  const doubts: { key: string; text: string; rank: number; n: number }[] = []
  for (const pieces of read) {
    const counts: { p: Said; n: number; may: number }[] = []
    for (const p of pieces) {
      await pause()
      const there = new Map<string, number>(p.also.map((w) => [w, 1]))
      for (const x of p.words)
        for (const [w, like] of formOf.get(x) ?? []) there.set(w, Math.max(like, there.get(w) ?? 0))
      // As many words, but more as they were asked: «mesa», and not «mes», which some reading takes for a form of it.
      const n = there.size + [...there.values()].reduce((s, like) => s + like, 0) / 100
      has.set(p.key, n + QUOTED * p.literal)
      // A phrase may be there in other forms of its words, when all of them are: to know it, it has to be read.
      const may = quoted.filter((q) => q.words.every((w) => there.has(w))).length
      counts.push({ p, n, may })
    }
    const best = Math.max(0, ...pieces.map((p) => p.literal))
    counts
      .filter((x) => x.may > best)
      .sort((x, y) => y.may - x.may || y.n - x.n)
      .forEach(({ p, n }, rank) => {
        doubts.push({ key: p.key, text: p.text, rank, n })
      })
  }
  // The likeliest of each text, then the second of each, while there is room.
  let room = READ_AGAIN
  const again = doubts
    .sort((x, y) => x.rank - y.rank)
    .filter((x) => {
      room -= x.text.length
      return room >= 0
    })
  if (again.length === 0) return has
  const rows = await db.query<{ key: string; n: number }>(
    `WITH quoted AS MATERIALIZED (SELECT brain_phrase(f) AS q FROM unnest($3::text[]) f)
     SELECT x.key, (SELECT count(*) FROM quoted WHERE x.said @@ quoted.q)::int AS n
       FROM (SELECT key, brain_tsv(text) AS said FROM unnest($1::text[], $2::text[]) AS u(key, text) OFFSET 0) x`,
    [again.map((x) => x.key), again.map((x) => x.text), phrases],
  )
  const without = new Map(again.map((x) => [x.key, x.n]))
  for (const r of rows) has.set(r.key, (without.get(r.key) ?? 0) + QUOTED * r.n)
  return has
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const spaced = (s: string) => s.replace(/\s+/g, ' ').trim()

// Whether a text has this as it is, and not as a part of a longer word. Both with one space where there were some. Not with
// an expression made of what is asked: on a text made for it, one may go back over it again and again.
function apartIn(text: string, said: string): boolean {
  if (said === '') return false
  const letter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c)
  for (let at = text.indexOf(said); at !== -1; at = text.indexOf(said, at + said.length))
    if (!letter(text[at - 1]) && !letter(text[at + said.length])) return true
  return false
}

// How many letters two words do not share, from where they part.
function apart(a: string, b: string): number {
  let same = 0
  while (same < a.length && a[same] === b[same]) same++
  return a.length + b.length - 2 * same
}

// Of a long text, what is shown is the piece that says why it is there, and not how it begins (CA-D11): the one with most of
// the words, after its title and its summary, which may be what has them; and, when it is there only for its meaning, the
// closest one. The first of them, when several do.
async function deepSnippets(
  db: Db,
  slice: Candidate[],
  rows: Map<string, Row>,
  asked: string,
  words: string[],
  phrases: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const deep = slice.filter((c) =>
    c.byWords ? Number(rows.get(`${c.kind}:${c.id}`)?.size) > SNIPPET_WINDOW : (c.piece ?? 0) > 0,
  )
  if (deep.length === 0) return out
  const idsOf = (kind: Candidate['kind']) => deep.filter((c) => c.kind === kind).map((c) => c.id)
  const texts = await db.query<{ key: string; title: string; summary: string; body: string }>(
    `SELECT 'entry:' || id AS key, title, '' AS summary, content AS body FROM entries WHERE id = ANY($1::text[])
     UNION ALL SELECT 'page:' || id, title, summary, body FROM pages WHERE id = ANY($2::text[])`,
    [idsOf('entry'), idsOf('page')],
  )
  const pause = givingWay()
  const cutUp: ((typeof texts)[number] & { pieces: ReturnType<typeof piecesOf> })[] = []
  for (const t of texts) {
    await pause()
    cutUp.push({ ...t, pieces: piecesOf(t.body) })
  }
  const has = deep.some((c) => c.byWords)
    ? await saidIn(
        db,
        cutUp.filter((t) => deep.some((c) => c.byWords && `${c.kind}:${c.id}` === t.key)),
        words,
        phrases,
      )
    : new Map<string, number>()
  const said: { key: string; text: string }[] = []
  for (const t of cutUp) {
    const c = deep.find((x) => `${x.kind}:${x.id}` === t.key)
    // The closest one, unless another has more of the words.
    let at = Math.min(c?.piece ?? 0, t.pieces.length - 1)
    if (c?.byWords) {
      // How the words are written says less than what is close in meaning.
      const of = (n: number) => {
        const x = has.get(`${t.key} ${n}`) ?? 0
        return c.byMeaning ? Math.floor(x) : x
      }
      for (const n of t.pieces.keys()) if (of(n) > of(at)) at = n
    }
    const best = t.pieces[at]
    if (best)
      said.push({
        key: t.key,
        text: [t.title, ...(c?.byWords && t.summary ? [t.summary] : []), best.text].join(' — '),
      })
  }
  const written = asTheText(phrases)
  const found = await db.query<{ key: string; snippet: string }>(
    `SELECT x.key, ${headline('x.text', '$3::tsquery', written && '$4')} AS snippet FROM unnest($1::text[], $2::text[]) AS x(key, text)`,
    [said.map((x) => x.key), said.map((x) => x.text), asked, ...(written ? [written] : [])],
  )
  for (const x of found) out.set(x.key, x.snippet)
  return out
}

export const shortened = (f: Factors): Factors => ({
  relevance: f.relevance === null ? null : short(f.relevance),
  age: short(f.age),
  confidence: short(f.confidence),
  usefulness: short(f.usefulness),
  pinned: short(f.pinned),
  ...(f.capped_by === undefined ? {} : { capped_by: f.capped_by }),
})

export type NeighbourOptions = {
  hops: 1 | 2
  direction: 'out' | 'in' | 'both'
  kinds?: string[]
  statuses: PageStatus[]
  max?: number
}

// The pages linked to the given ones, one or two links away, each marked with the link it came by.
// A typed link points at a page; a mention points at an address, read through its current owner.
export async function neighboursOf(db: Db, from: string[], o: NeighbourOptions): Promise<Hit[]> {
  const max = o.max ?? 50
  const seen = new Set(from)
  const out: Hit[] = []
  let frontier = from
  for (let hop = 0; hop < o.hops && frontier.length > 0 && out.length < max; hop++) {
    const { params, p } = paramList()
    const f = p(frontier)
    const parts: string[] = []
    if (o.direction !== 'in') {
      parts.push(`SELECT l.from_page AS src, coalesce(l.to_page, a.page_id) AS dst, l.kind, 'out' AS direction
                    FROM page_links l
                    LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
                   WHERE l.from_page = ANY(${f}::text[])`)
    }
    if (o.direction !== 'out') {
      parts.push(
        `SELECT l.to_page AS src, l.from_page AS dst, l.kind, 'in' AS direction FROM page_links l WHERE l.to_page = ANY(${f}::text[])`,
      )
      parts.push(`SELECT a.page_id AS src, l.from_page AS dst, l.kind, 'in' AS direction
                    FROM page_links l
                    JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
                   WHERE a.page_id = ANY(${f}::text[])`)
    }
    const kinds = o.kinds?.length ? ` AND x.kind = ANY(${p(o.kinds)}::text[])` : ''
    const rows = await db.query<Row>(
      `SELECT DISTINCT ON (n.id) n.id, n.address, n.type, n.title, n.status, n.updated_at, b.slug,
              ${factorsSql(pageFactors('n'))},
              x.kind, x.direction, s.id AS src_id, s.address AS src_address, s.title AS src_title
         FROM (${parts.join(' UNION ALL ')}) x
         JOIN pages n ON n.id = x.dst
         JOIN pages s ON s.id = x.src AND s.brain_id = n.brain_id
         JOIN brains b ON b.id = n.brain_id
        WHERE x.dst <> x.src AND n.id <> ALL(${p([...seen])}::text[])
          AND n.status = ANY(${p(o.statuses)}::text[])${kinds}
        ORDER BY n.id, x.direction DESC, x.kind
        LIMIT ${p(max - out.length)}`,
      params,
    )
    const next: string[] = []
    for (const x of rows) {
      const id = String(x.id)
      seen.add(id)
      next.push(id)
      const direction = x.direction as 'out' | 'in'
      const linkedFrom: LinkedFrom = {
        pageId: String(x.src_id),
        address: String(x.src_address),
        title: String(x.src_title),
        kind: String(x.kind),
        direction,
      }
      out.push({
        kind: 'page',
        id,
        address: String(x.address),
        brain: String(x.slug),
        type: String(x.type),
        state: String(x.status),
        title: String(x.title),
        snippet: '',
        why: 'link',
        reason:
          direction === 'out'
            ? `linked from ${linkedFrom.title} via ${linkedFrom.kind}`
            : `links to ${linkedFrom.title} via ${linkedFrom.kind}`,
        linkedFrom,
        at: (x.updated_at as Date).toISOString(),
        ...SEEN,
        factors: factorsOf(x, null),
      })
    }
    frontier = next
  }
  return out
}

// The neighbours of one page (spec B3 «Vecinos en el grafo»): any member of the brain can ask.
export async function pageNeighbours(
  ctx: Ctx,
  slug: string,
  address: string,
  o: { hops: 1 | 2; direction: 'out' | 'in' | 'both'; kinds?: string[] },
): Promise<{ page: { id: string; address: string }; items: Hit[] }> {
  const bad = o.kinds?.find((k) => !(LINK_KINDS as readonly string[]).includes(k))
  if (bad) throw invalid(`Unknown link kind "${bad}".`, `Use any of: ${LINK_KINDS.join(', ')}.`)
  const { brain } = await inBrain(ctx, { slug })
  const row = await ctx.db.one<Row>(
    `SELECT p.id, p.address FROM page_addresses a JOIN pages p ON p.id = a.page_id
      WHERE a.brain_id = $1 AND a.address = $2`,
    [brain.id, address],
  )
  if (!row) throw pageNotFound(address)
  const found = await neighboursOf(ctx.db, [String(row.id)], {
    ...o,
    statuses: ['current', 'stale', 'superseded'],
  })
  // Nothing was asked here but what is linked: there is nothing to order them by.
  const items = found.map(({ factors: _, ...h }) => h)
  return { page: { id: String(row.id), address: String(row.address) }, items }
}
