// How a search ranks with nothing but PostgreSQL (spec rsc-brain-search-at-scale «Orden sin extensiones»). Each word
// weighs by how rare it is in the brains searched; what it adds to a result depends on where it is there (the title most)
// and grows little when it is repeated, so having more of the words wins over saying one many times.
//
// In a large brain a common word is in most pages, and reading them all to rank them is slow. So what is ranked is what
// has one of the rarest words, or one of the others in its title. Then it is known what a row has to score to go among
// the results asked for, and which words it needs for that (`reaching`): the text index alone says which rows have them,
// and only those are read. So the results are always the ones that ranking everything would give.
import type { Db } from '../db/db.ts'
import { askedIn, numberPairs, partsOf, plain, searchWords, wordsOf } from './search-words.ts'

export type Table = 'pages' | 'entries'
// What has been read of a table: the rows with any of `any`, and those with any of `top` in their title, their address
// (or topic) or their tags.
export type Read = { any: string[]; top: string[] }
export type Ranking = {
  // What each word weighs in the summary or the text, and at the top (the title, the address or topic, the tags): a word
  // most pages say, but few in their title, says what those few are about.
  words: { word: string; weight: number; top: number }[]
  pairs: { pair: string; weight: number }[]
  phrases: string[]
  // In how many rows of this table each word is, and in how many at the top.
  rows: Map<string, { any: number; top: number }>
}

// About how many rows are read before knowing what they score; and with how many words it may be said what the others
// need: more of them leave out more rows, and cost more in each one the index looks at. Only the time depends on these,
// never the results.
export const cut = { rows: 500, said: 80 }
// What a word adds in the text, the summary, the address or the tags, and the title.
const PLACES = [0.2, 0.3, 0.5, 1]
// Above 1, so that a word in three pages, in their text, goes before one in ten thousand, in their title.
const RARE = 1.5
// The parts of a number with signs inside, next to the number itself.
const PART = 0.5
// Of the way from how rare a word is anywhere to how rare it is at the top, how much counts there. All of it puts a
// common word that is in few titles before a rare one in a text.
const TOP = 0.25
// What is said around a question, next to the question.
const ASIDE = 0.5
// A phrase, next to words that weigh from 0 to some 35.
const PHRASE = 10
// What adds to the score of each row: the rarest words, and the pairs of the rarest. The other words still find what has
// them; in a search of so many, the common ones no longer tell one row from another, and each one costs in every row.
const MAX_SCORED = 24
const MAX_PAIRS = 5
// Every phrase asked for has to be there, but only these add to the score: each one is looked for in every row, and past
// a few they no longer tell one row from another.
const MAX_PHRASES = 5

// How many rows of each table have each word, in these brains, and what follows from it for each table. `question`: when
// the text is what somebody asks, so the words of the question itself count more than those around it.
export async function rankingOf(
  db: Db,
  tables: Table[],
  brainIds: string[],
  words: string[],
  text: string,
  phrases: string[] = [],
  question?: string,
): Promise<Map<Table, Ranking>> {
  const out = new Map<Table, Ranking>()
  if (tables.length === 0) return out
  const counts = tables.flatMap((t) => [
    `SELECT '${t}' AS t, 0 AS i, false AS top, count(*)::int AS n FROM ${t} WHERE brain_id = ANY($1::text[])`,
    ...words.flatMap((_, i) => [
      `SELECT '${t}', ${i + 1}, false, count(*)::int FROM ${t} WHERE brain_id = ANY($1::text[]) AND search @@ brain_word($${i + 2})`,
      `SELECT '${t}', ${i + 1}, true, count(*)::int FROM ${t} WHERE brain_id = ANY($1::text[]) AND search @@ brain_any('{}', ARRAY[$${i + 2}])`,
    ]),
  ])
  const rows = await db.query<{ t: Table; i: number; top: boolean; n: number }>(counts.join(' UNION ALL '), [
    brainIds,
    ...words,
  ])
  const total = new Array<number>(words.length + 1).fill(0)
  const tops = [...total]
  for (const r of rows) {
    const by = r.top ? tops : total
    by[r.i] = (by[r.i] ?? 0) + r.n
  }
  const all = total[0] ?? 0
  const parts = partsOf(words)
  const rarity = (n: number) => Math.log(1 + (all - n + 0.5) / (n + 0.5)) ** RARE
  const asked = question === undefined ? null : askedIn(question)
  const said = (word: string) => (asked && !asked.has(plain(word)) ? ASIDE : 1)
  const weighed = words.flatMap((word, i) => {
    const n = total[i + 1] ?? 0
    if (n === 0) return []
    const anywhere = rarity(n)
    const top = anywhere + (rarity(tops[i + 1] ?? 0) - anywhere) * TOP
    const share = (parts.has(word) ? PART : 1) * said(word)
    return [{ word, weight: anywhere * share, top: top * share }]
  })
  const weightOf = new Map(words.map((w, i) => [w, rarity(total[i + 1] ?? 0) * said(w)]))
  const pairs = numberPairs(text)
    .map((pair) => ({ pair, weight: pair.split(' ').reduce((s, w) => s + (weightOf.get(w) ?? 0), 0) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_PAIRS)
  for (const w of [...weighed].sort((a, b) => b.top - a.top).slice(MAX_SCORED)) {
    w.weight = 0
    w.top = 0
  }
  for (const t of tables) {
    const n = (i: number, top: boolean) => rows.find((r) => r.t === t && r.i === i && r.top === top)?.n ?? 0
    const by = new Map(words.map((w, i) => [w, { any: n(i + 1, false), top: n(i + 1, true) }]))
    out.set(t, { words: weighed, pairs, phrases: phrases.slice(0, MAX_PHRASES), rows: by })
  }
  return out
}

// The score of a row whose search column is `column`, as SQL (brain_score, migration 0043).
export function scoreSql(column: string, r: Ranking, p: (v: unknown) => string): string {
  const list = (type: string, xs: string[]) => `ARRAY[${xs.join(', ')}]::${type}[]`
  const scored = r.words.filter((w) => w.top > 0)
  // A number written in another way is ranked apart, so the ones written so do not lose for it.
  const number = (w: string) => /^\p{N}+\p{L}{0,2}$/u.test(w)
  const words = scored.map((w) => `brain_word(${p(w.word)}${number(w.word) ? ', false' : ''})`)
  const others = scored.map((w) => (number(w.word) ? `brain_other(${p(w.word)})` : 'NULL'))
  const weights = scored.map((w) => w.top)
  const below = scored.map((w) => w.weight / w.top)
  // Every result has the phrases asked for: what differs is where.
  const runs = [
    ...r.pairs.map((x) => `brain_pair(${p(x.pair)})`),
    ...r.phrases.map((x) => `brain_phrase(${p(x)})`),
  ]
  const heavy = [...r.pairs.map((x) => x.weight), ...r.phrases.map(() => PHRASE)]
  return `brain_score(${column}, ${list('tsquery', words)}, ${list('tsquery', others)}, ${p(weights)}::real[], ${p(below)}::real[], ${list('tsquery', runs)},
                      ${p(heavy)}::real[], ${p(PLACES)}::real[])`
}

// What brain_score gives a word at most, by where it is: ts_rank never goes over the weight of the place, and a title
// of nothing else counts half as much again.
const AT_TOP = 1.5
const BELOW = 0.3 * 1.5

export const everything = (r: Ranking): Read => ({ any: r.words.map((w) => w.word), top: [] })

// What is read first: each time, what adds most to the score for the rows it has, up to about `cut.rows`. With a phrase,
// which makes them few, everything.
export function readFirst(r: Ranking): Read {
  if (r.phrases.length > 0) return everything(r)
  const any = new Set<string>()
  const top = new Set<string>()
  for (let rows = 0; rows < cut.rows; ) {
    let best: { word: string; top: boolean; rows: number; per: number } | undefined
    for (const { word, weight, top: heavy } of r.words) {
      const n = r.rows.get(word)
      if (!n || n.any === 0 || any.has(word)) continue
      const seen = top.has(word) || n.top === 0
      const options = [
        { top: false, rows: n.any - (seen ? n.top : 0), off: seen ? weight * BELOW : heavy * AT_TOP },
        ...(seen ? [] : [{ top: true, rows: n.top, off: heavy * AT_TOP - weight * BELOW }]),
      ]
      for (const o of options) {
        const per = o.off / (o.rows + 1)
        if (!best || per > best.per) best = { word, top: o.top, rows: o.rows, per }
      }
    }
    if (!best) break
    if (best.top) top.add(best.word)
    else any.add(best.word)
    rows += best.rows
  }
  // What has a word anywhere has it at the top too.
  return { any: [...any], top: [...top].filter((w) => !any.has(w)) }
}

// What a row needs to have for its score to be `need` or more, as far as its words tell: some of these words (`any` of them
// anywhere, or `top` of them at the top), all of several things, or one of several. Every row that scores so much has it;
// some that have it score less.
export type Needs = Read | { all: Needs[] } | { one: Needs[] }
type Worth = { word: string; top: number; below: number; rows: { any: number; top: number } }
const DEEPEST = 6

export function reaching(r: Ranking, need: number): Needs | null {
  const rows = new Map([...r.rows].map(([w, n]) => [plain(w), n]))
  const by = new Map<string, Worth>()
  for (const { word, weight, top } of r.words) {
    const n = rows.get(plain(word))
    if (top <= 0 || !n || n.any === 0) continue
    // The same word with an accent and without it is in the same rows, and counts twice.
    const same = by.get(plain(word)) ?? { word, top: 0, below: 0, rows: n }
    by.set(plain(word), { ...same, top: same.top + top * AT_TOP, below: same.below + weight * BELOW })
  }
  // Two neighbours count where the figures of both are: no more than where one of them is, which says it for the two.
  let left = need * 0.9999
  for (const { pair, weight } of r.pairs) {
    const figures = wordsOf(pair).filter((w) => /\p{N}/u.test(w))
    if (figures.some((w) => rows.get(plain(w))?.any === 0)) continue
    const one = figures.flatMap((w) => by.get(plain(w)) ?? []).sort((a, b) => a.rows.any - b.rows.any)[0]
    if (one) {
      one.top += weight * AT_TOP
      one.below += weight * BELOW
    } else left -= weight * AT_TOP
  }
  if (left <= 0) return everything(r)
  const worth = [...by.values()].sort((a, b) => mostOf(b) - mostOf(a))
  let out = needs(worth, left, 0)
  for (let deep = 1; deep <= DEEPEST; deep++) {
    const more = needs(worth, left, deep)
    if (typeof more === 'boolean' || said(more) > cut.said) break
    out = more
  }
  return out === true ? everything(r) : out === false ? null : out
}

const mostOf = (w: Worth) => (w.rows.top > 0 ? w.top : w.below)
const said = (n: Needs): number =>
  'any' in n ? n.any.length + n.top.length : ('all' in n ? n.all : n.one).reduce((s, x) => s + said(x), 0)

// With the word worth most at the top, below it or without it, what the others have to add; and so on, `deep` words. Then
// just some of those without which the rest do not add up to it, the ones in fewest rows.
function needs(worth: Worth[], need: number, deep: number): Needs | boolean {
  if (need <= 0) return true
  const [first, ...rest] = worth
  if (!first || worth.reduce((s, w) => s + mostOf(w), 0) < need) return false
  if (deep === 0) return someOf(worth, need)
  const has = (at: Read, then: Needs | boolean): Needs | boolean =>
    typeof then === 'boolean' ? then && at : { all: [at, then] }
  const ways = [
    first.rows.top > 0 && has({ any: [], top: [first.word] }, needs(rest, need - first.top, deep - 1)),
    has({ any: [first.word], top: [] }, needs(rest, need - first.below, deep - 1)),
    needs(rest, need, deep - 1),
  ]
  if (ways.includes(true)) return true
  const some = ways.filter((x) => typeof x !== 'boolean')
  const bare = some.filter((x) => 'any' in x)
  const other = some.filter((x) => !('any' in x))
  const one = [...(bare.length > 0 ? [bare.reduce(both)] : []), ...other]
  return one.length === 0 ? false : one.length === 1 ? (one[0] as Needs) : { one }
}

function someOf(worth: Worth[], need: number): Read {
  const any = new Set<Worth>()
  const top = new Set<Worth>()
  const left = () => worth.reduce((s, w) => s + (any.has(w) ? 0 : top.has(w) ? w.below : mostOf(w)), 0)
  while (left() >= need) {
    let best: { w: Worth; top: boolean; per: number } | undefined
    for (const w of worth) {
      if (any.has(w)) continue
      const seen = top.has(w) || w.rows.top === 0
      const per = seen ? w.below / (w.rows.any - w.rows.top + 1) : w.top / (w.rows.any + 1)
      if (!best || per > best.per) best = { w, top: false, per }
      const atTop = (w.top - w.below) / (w.rows.top + 1)
      if (!seen && atTop > best.per) best = { w, top: true, per: atTop }
    }
    if (!best) break
    if (best.top) top.add(best.w)
    else any.add(best.w)
  }
  const words = (xs: Iterable<Worth>) => [...xs].map((w) => w.word)
  return { any: words(any), top: words([...top].filter((w) => !any.has(w))) }
}

const both = (a: Read, b: Read): Read => ({
  any: [...new Set([...a.any, ...b.any])],
  top: [...new Set([...a.top, ...b.top])],
})

// The rows that have what `n` says and were not in `not`, as SQL: one question to the text index, which answers it alone.
export function needsSql(column: string, n: Needs, not: Read | undefined, p: (v: unknown) => string): string {
  const words = (x: Read) => `brain_any(${p(x.any)}::text[], ${p(x.top)}::text[])`
  const query = (x: Needs): string =>
    'any' in x ? words(x) : `(${('all' in x ? x.all : x.one).map(query).join('all' in x ? ' && ' : ' || ')})`
  const left = not && not.any.length + not.top.length > 0 ? ` && !! ${words(not)}` : ''
  const none = 'any' in n && n.any.length + n.top.length === 0
  return none ? 'false' : `${column} @@ (${query(n)}${left})`
}

// Inside a transaction: the text index and never a walk through the table. The planner does not know what it costs to
// read the words of each row, which are stored apart. Nor is the query compiled first (jit): what it is thought to cost
// asks for it, and it takes longer than what it saves.
export const textIndexOnly = (tx: Db) =>
  tx.query("SELECT set_config('enable_seqscan', 'off', true), set_config('jit', 'off', true)")

// The rows of one brain a text is about, best first, for what is not a search but looks for pages or entries by words
// (the start context, the pack to compile). `where` is about the row (`p` for a page, `e` for an entry),
// with its own parameters from $1.
export async function rowsAbout(
  db: Db,
  table: Table,
  brainId: string,
  text: string,
  o: { where: string; params: unknown[]; limit: number; question?: boolean },
): Promise<string[]> {
  const words = searchWords(text)
  if (words.length === 0) return []
  const x = table === 'pages' ? 'p' : 'e'
  return db.tx(async (tx) => {
    await textIndexOnly(tx)
    const r = (await rankingOf(tx, [table], [brainId], words, text, [], o.question ? text : undefined)).get(
      table,
    )
    if (!r) return []
    const found: { id: string; score: number; updated_at: Date }[] = []
    const pass = async (read: Needs, not?: Read) => {
      const params = [...o.params]
      const p = (v: unknown) => {
        params.push(v)
        return `$${params.length}`
      }
      const rows = await tx.query<{ id: string; score: number; updated_at: Date }>(
        `SELECT * FROM (SELECT ${x}.id, ${x}.updated_at, ${scoreSql(`${x}.search`, r, p)} AS score FROM ${table} ${x}
          WHERE ${x}.brain_id = ${p(brainId)} AND ${o.where} AND ${needsSql(`${x}.search`, read, not, p)}
          OFFSET 0) k ORDER BY score DESC, updated_at DESC, id LIMIT ${p(o.limit)}`,
        params,
      )
      found.push(...rows)
    }
    const first = readFirst(r)
    await pass(first)
    const more = reaching(r, found[o.limit - 1]?.score ?? 0)
    if (more) await pass(more, first)
    return found
      .sort(
        (a, b) =>
          b.score - a.score || b.updated_at.getTime() - a.updated_at.getTime() || (a.id < b.id ? -1 : 1),
      )
      .slice(0, o.limit)
      .map((r) => r.id)
  })
}
