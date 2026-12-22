// How a search ranks with nothing but PostgreSQL (spec rsc-brain-search-at-scale «Orden sin extensiones»). Each word
// weighs by how rare it is in the brains searched; what it adds to a result depends on where it is there (the title most)
// and grows little when it is repeated, so having more of the words wins over saying one many times.
//
// In a large brain a common word is in most pages, and reading them all to rank them is slow. So only what has one of the
// rarest words is ranked with them all (`first`, up to about GATHER rows); what has none of those goes after it
// (`rest`), and is only looked at when the first are not enough to fill the page of results asked for.
import type { Db } from '../db/db.ts'
import { numberPairs, partsOf, searchWords } from './search-words.ts'

export type Table = 'pages' | 'entries'
export type Ranking = {
  words: { word: string; weight: number }[]
  pairs: { pair: string; weight: number }[]
  phrases: string[]
  first: string[]
  rest: string[]
}

// Measured with scripts/search-quality.ts at 60 000 pages: from 8 000 to all of them the results are the same.
export const GATHER = 10_000
// What a word adds in the text, the summary, the address or the tags, and the title.
const PLACES = [0.2, 0.3, 0.5, 1]
// Above 1, so that a word in three pages, in their text, goes before one in ten thousand, in their title.
const RARE = 1.5
// The parts of a number with signs inside, next to the number itself.
const PART = 0.5
// A phrase, next to words that weigh from 0 to some 35.
const PHRASE = 10
// What ts_rank gives a word said once, of what it gives at most: a pair is not counted beyond that.
const ONCE = 0.6

// How many rows of each table have each word, in these brains, and what follows from it for each table. With a
// phrase, which makes them few, all that is found is ranked.
export async function rankingOf(
  db: Db,
  tables: Table[],
  brainIds: string[],
  words: string[],
  text: string,
  phrases: string[] = [],
): Promise<Map<Table, Ranking>> {
  const out = new Map<Table, Ranking>()
  if (tables.length === 0) return out
  const counts = tables.flatMap((t) => [
    `SELECT '${t}' AS t, 0 AS i, count(*)::int AS n FROM ${t} WHERE brain_id = ANY($1::text[])`,
    ...words.map(
      (_, i) =>
        `SELECT '${t}', ${i + 1}, count(*)::int FROM ${t} WHERE brain_id = ANY($1::text[]) AND search @@ brain_word($${i + 2})`,
    ),
  ])
  const rows = await db.query<{ t: Table; i: number; n: number }>(counts.join(' UNION ALL '), [
    brainIds,
    ...words,
  ])
  const total = new Array<number>(words.length + 1).fill(0)
  for (const r of rows) total[r.i] = (total[r.i] ?? 0) + r.n
  const all = total[0] ?? 0
  const parts = partsOf(words)
  const rarity = (n: number) => Math.log(1 + (all - n + 0.5) / (n + 0.5)) ** RARE
  const weighed = words.flatMap((word, i) => {
    const n = total[i + 1] ?? 0
    return n > 0 ? [{ word, weight: rarity(n) * (parts.has(word) ? PART : 1) }] : []
  })
  const weightOf = new Map(words.map((w, i) => [w, rarity(total[i + 1] ?? 0)]))
  const pairs = numberPairs(text).map((pair) => ({
    pair,
    weight: pair.split(' ').reduce((s, w) => s + (weightOf.get(w) ?? 0), 0),
  }))
  for (const t of tables) {
    const mine = rows.filter((r) => r.t === t && r.i > 0 && r.n > 0).sort((a, b) => a.n - b.n || a.i - b.i)
    const first: string[] = []
    let gathered = 0
    for (const r of mine) {
      if (phrases.length === 0 && first.length > 0 && gathered + r.n > GATHER) break
      first.push(words[r.i - 1] as string)
      gathered += r.n
    }
    const rest = mine.slice(first.length).map((r) => words[r.i - 1] as string)
    out.set(t, { words: weighed, pairs, phrases, first, rest })
  }
  return out
}

// The score of a row, `k.score`, and what it is worked out on, to go after the tables of a query: the words of the row
// (`column`) and those of its title, each read from where they are stored once, not once per word of the search.
export function scoring(column: string, r: Ranking, p: (v: unknown) => string): string {
  const [v, title] = ['kv.v', 'kt.v']
  const adds = r.words.map(
    (w) => `${w.weight.toFixed(4)} * ts_rank('{${PLACES}}', ${v}, brain_word(${p(w.word)}))`,
  )
  for (const x of r.pairs) {
    const q = `brain_phrase(${p(x.pair)})`
    adds.push(
      `${x.weight.toFixed(4)} * CASE WHEN NOT ${v} @@ ${q} THEN 0 WHEN ${title} @@ ${q} THEN ${ONCE * (PLACES[3] as number)} ELSE ${ONCE * (PLACES[0] as number)} END`,
    )
  }
  // Every result has the phrases asked for: what differs is where, and how many times.
  for (const x of r.phrases) adds.push(`${PHRASE} * ts_rank('{${PLACES}}', ${v}, brain_phrase(${p(x)}))`)
  // Of two titles with the same words, the one that says nothing else is the page asked for.
  return `CROSS JOIN LATERAL (SELECT ${column} || ''::tsvector AS v OFFSET 0) kv
          CROSS JOIN LATERAL (SELECT ts_filter(${v}, '{a}') AS v OFFSET 0) kt
          CROSS JOIN LATERAL (SELECT (${adds.join(' + ') || '0'}) * (1 + 5.0 / (10 + length(${title}))) AS score OFFSET 0) k`
}

// Inside a transaction: the text index and never a walk through the table. The planner does not know what it costs to
// read the words of each row, which are stored apart.
export const textIndexOnly = (tx: Db) => tx.query('SET LOCAL enable_seqscan = off')

// The rows of one brain a text is about, best first, for what is not a search but looks for pages or entries by words
// (the start context, the pack to compile). `where` is about the row (`p` for a page, `e` for an entry),
// with its own parameters from $1.
export async function rowsAbout(
  db: Db,
  table: Table,
  brainId: string,
  text: string,
  o: { where: string; params: unknown[]; limit: number },
): Promise<string[]> {
  const words = searchWords(text)
  if (words.length === 0) return []
  const x = table === 'pages' ? 'p' : 'e'
  return db.tx(async (tx) => {
    await textIndexOnly(tx)
    const r = (await rankingOf(tx, [table], [brainId], words, text)).get(table)
    const ids: string[] = []
    if (!r) return ids
    const pass = async (having: string[], not: string[]) => {
      if (having.length === 0 || ids.length >= o.limit) return
      const params = [...o.params]
      const p = (v: unknown) => {
        params.push(v)
        return `$${params.length}`
      }
      const match = (ws: string[]) => `${x}.search @@ brain_query(${p(ws)}::text[], '{}', '{}')`
      const rows = await tx.query<{ id: string }>(
        `SELECT ${x}.id FROM ${table} ${x} ${scoring(`${x}.search`, r, p)}
          WHERE ${x}.brain_id = ${p(brainId)} AND ${o.where} AND ${match(having)}
            ${not.length > 0 ? `AND NOT ${match(not)}` : ''}
          ORDER BY k.score DESC, ${x}.updated_at DESC, ${x}.id LIMIT ${p(o.limit - ids.length)}`,
        params,
      )
      ids.push(...rows.map((r) => r.id))
    }
    await pass(r.first, [])
    await pass(r.rest, r.first)
    return ids
  })
}
