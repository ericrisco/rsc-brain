// How a search ranks with nothing but PostgreSQL (spec rsc-brain-search-at-scale «Orden sin extensiones»). Each word
// weighs by how rare it is in the brains searched; what it adds to a result depends on where it is there (the title most)
// and grows little when it is repeated, so having more of the words wins over saying one many times.
//
// In a large brain a common word is in most pages, and reading them all to rank them is slow. So what is ranked is what
// has one of the rarest words, or one of the others in its title. The most a row with none of those can score is known
// (`most`): when it could still go among the results asked for, what is missing is read too, so the results are always
// the ones that ranking everything would give.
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

// About how many rows are read before knowing what they score. Only the time depends on it, never the results.
export const cut = { rows: 4000 }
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

// The rows of `read`, as SQL. Bare, so the text index can serve it.
export const readSql = (column: string, read: Read, p: (v: unknown) => string): string =>
  read.any.length + read.top.length === 0
    ? 'false'
    : `${column} @@ brain_any(${p(read.any)}::text[], ${p(read.top)}::text[])`

// What brain_score gives a word at most, by where it is: ts_rank never goes over the weight of the place, and a title
// of nothing else counts half as much again.
const AT_TOP = 1.5
const BELOW = 0.3 * 1.5

// The most a row of this table can score when it is not in `read`.
export function most(r: Ranking, read: Read): number {
  const any = new Set(read.any.map(plain))
  const top = new Set(read.top.map(plain))
  const rows = new Map([...r.rows].map(([w, n]) => [plain(w), n]))
  const place = (w: string) => {
    const n = rows.get(plain(w))
    if (any.has(plain(w)) || n?.any === 0) return 0
    return top.has(plain(w)) || n?.top === 0 ? BELOW : AT_TOP
  }
  const words = r.words.reduce((s, w) => {
    const at = place(w.word)
    return s + at * (at === AT_TOP ? w.top : w.weight)
  }, 0)
  // Two neighbours need the figures of both, at the top to count as there (a word that a language passes over may miss).
  const pairs = r.pairs.reduce(
    (s, x) =>
      s +
      x.weight *
        Math.min(
          ...wordsOf(x.pair)
            .filter((w) => /\p{N}/u.test(w))
            .map(place),
        ),
    0,
  )
  // As it is kept, a score has some seven figures.
  return (words + pairs) * 1.0001
}

export const everything = (r: Ranking): Read => ({ any: r.words.map((w) => w.word), top: [] })

// What to read next, besides `read`: each time, what takes most off the score of the rest for the rows it has.
// Until `enough`, which is given the most the rest can score and how many rows there are so far.
export function readMore(r: Ranking, read: Read, enough: (rest: number, rows: number) => boolean): Read {
  const any = new Set(read.any)
  const top = new Set(read.top)
  const more: Read = { any: [], top: [] }
  let rows = 0
  while (!enough(most(r, { any: [...any], top: [...top] }), rows)) {
    let best: { word: string; top: boolean; rows: number; worth: number } | undefined
    for (const { word, weight, top: heavy } of r.words) {
      const n = r.rows.get(word)
      if (!n || n.any === 0 || any.has(word)) continue
      const seen = top.has(word) || n.top === 0
      const options = [
        { top: false, rows: n.any - (seen ? n.top : 0), off: seen ? weight * BELOW : heavy * AT_TOP },
        ...(seen ? [] : [{ top: true, rows: n.top, off: heavy * AT_TOP - weight * BELOW }]),
      ]
      for (const o of options) {
        const worth = o.off / (o.rows + 1)
        if (!best || worth > best.worth) best = { word, top: o.top, rows: o.rows, worth }
      }
    }
    if (!best) break
    if (best.top) {
      top.add(best.word)
      more.top.push(best.word)
    } else {
      any.add(best.word)
      more.any.push(best.word)
    }
    rows += best.rows
  }
  // What has a word anywhere has it at the top too.
  return { any: more.any, top: more.top.filter((w) => !any.has(w)) }
}

// What is read first: the rarest, up to about `cut.rows`. With a phrase, which makes them few, everything.
export const readFirst = (r: Ranking): Read =>
  r.phrases.length > 0 ? everything(r) : readMore(r, { any: [], top: [] }, (_, rows) => rows >= cut.rows)

export const both = (a: Read, b: Read): Read => ({ any: [...a.any, ...b.any], top: [...a.top, ...b.top] })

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
    const pass = async (read: Read, not?: Read) => {
      if (read.any.length + read.top.length === 0) return
      const params = [...o.params]
      const p = (v: unknown) => {
        params.push(v)
        return `$${params.length}`
      }
      const rows = await tx.query<{ id: string; score: number; updated_at: Date }>(
        `SELECT * FROM (SELECT ${x}.id, ${x}.updated_at, ${scoreSql(`${x}.search`, r, p)} AS score FROM ${table} ${x}
          WHERE ${x}.brain_id = ${p(brainId)} AND ${o.where} AND ${readSql(`${x}.search`, read, p)}
            ${not ? `AND NOT ${readSql(`${x}.search`, not, p)}` : ''}
          OFFSET 0) k ORDER BY score DESC, updated_at DESC, id LIMIT ${p(o.limit)}`,
        params,
      )
      found.push(...rows)
    }
    const first = readFirst(r)
    await pass(first)
    const least = found[o.limit - 1]?.score ?? 0
    await pass(
      readMore(r, first, (rest) => rest < least),
      first,
    )
    return found
      .sort(
        (a, b) =>
          b.score - a.score || b.updated_at.getTime() - a.updated_at.getTime() || (a.id < b.id ? -1 : 1),
      )
      .slice(0, o.limit)
      .map((r) => r.id)
  })
}
