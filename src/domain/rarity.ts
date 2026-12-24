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
  words: { word: string; weight: number; top: number; most: number }[] // `most`: what it can add to the score of a row
  pairs: { pair: string; weight: number }[]
  phrases: string[]
  // In how many rows of this table each word is, and in how many at the top.
  rows: Map<string, { any: number; top: number }>
  // How many rows of this table there are, in the brains searched.
  size: number
  // The words as the text index is asked for them, and then the pairs and the phrases (`runs`).
  forms: Map<string, Forms>
  runs: string[]
}
// A word, as a query: in any of its forms (what brain_word gives), as it is written (brain_word without `loose`), in another
// way, of a number (brain_other), and at the top (brain_any).
export type Forms = { any: string | null; exact: string | null; other: string | null; top: string | null }

// The words of a search as queries, worked out once in each. Left in each question to the database, they are worked out
// again every time it plans one: in a small server that took longer than finding the rows. At the top, what is too long to
// be kept there (brain_top) is not asked for: marked, it could be longer than what a query takes.
export async function formsOf(db: Db, words: string[]): Promise<Map<string, Forms>> {
  if (words.length === 0) return new Map()
  const query = (l: string, which: string) =>
    `(string_agg(quote_literal(${l}), '|') FILTER (WHERE ${which}))::tsquery::text`
  const rows = await db.query<{ word: string } & Forms>(
    `SELECT w AS word, ${query('l', 'loose')} AS any, ${query('l', 'exact')} AS exact,
            ${query("'^' || l", 'loose AND octet_length(l) <= 2000')} AS top,
            ${query('l', "loose AND NOT exact AND left(l, 1) NOT IN ('~', '#')")} AS other
       FROM (SELECT w, l, bool_or(x.loose) AS loose, bool_or(NOT x.loose) AS exact
               FROM unnest($1::text[]) w, (VALUES (true), (false)) x(loose), brain_forms(w, x.loose) l GROUP BY 1, 2) f
      GROUP BY 1`,
    [[...new Set(words)]],
  )
  return new Map(rows.map(({ word, ...f }) => [word, f]))
}

// About how many rows are read before knowing what they score; and with how many words it may be said what the others
// need: more of them leave out more rows, and cost more in each one the index looks at. Only the time depends on these,
// never the results.
export const cut = { rows: 200, said: 80 }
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

// What brain_score gives a word at most, by where it is: ts_rank never goes over the weight of the place, and a title
// of nothing else counts half as much again.
const AT_TOP = 1.5
const BELOW = 0.3 * 1.5

// The entries that count for what an answer says: never a purged one, nor a forgotten one but in the brains `forgottenOf`,
// whose forgotten ones are asked for by who may see them. If they did, the figures of the others would tell what they say.
export const countedSql = (e: string, forgottenOf: string) =>
  `(${e}.state = 'active' OR (${e}.state = 'forgotten' AND ${e}.brain_id = ANY(${forgottenOf}::text[])))`

// Counting the rows of a common word is most of what a search costs in a large brain, and from one search to the next it is
// hardly another number. So a count this large is kept for a while, with how many rows there were: how many there are now is
// counted each time, and when it is another by more than `drift` nothing kept is used. A smaller count is made each time: it
// is quick, and it says which rows are read and whether there are any.
export const keptCounts = { from: 2000, forMs: 10 * 60_000, most: 5000, drift: 0.02 }
const counted = new Map<string, { n: number; of: number; until: number }>()

type Count = { t: Table; i: number; top: boolean; n: number }

// How many rows of each table have each word: `i` is its place among the words, from 1; 0, how many rows there are. A word
// is never in more rows than there are: how rare it is would be no number.
async function countsOf(
  db: Db,
  tables: Table[],
  brainIds: string[],
  asked: (Forms | undefined)[],
  forgottenOf: string[],
): Promise<Count[]> {
  const now = performance.now()
  const ask = async (of: { t: Table; i: number; top: boolean; q: string | null }[]) => {
    if (of.length === 0) return []
    const params: unknown[] = [brainIds]
    const p = (v: unknown) => `$${params.push(v)}`
    // Only when it is asked: PostgreSQL does not take a parameter that nothing names.
    const seen = of.some((x) => x.t === 'entries') ? countedSql('x', p(forgottenOf)) : ''
    return db.query<Count>(
      of
        .map(
          ({ t, i, top, q }) =>
            `SELECT '${t}' AS t, ${i} AS i, ${top} AS top, count(*)::int AS n FROM ${t} x WHERE x.brain_id = ANY($1::text[])${
              t === 'entries' ? ` AND ${seen}` : ''
            }${q === null ? '' : ` AND x.search @@ ${p(q)}::tsquery`}`,
        )
        .join(' UNION ALL '),
      params,
    )
  }
  const out = await ask(tables.map((t) => ({ t, i: 0, top: false, q: null })))
  const size = new Map(out.map((x) => [x.t, x.n]))
  // Whose forgotten entries are counted is part of what is asked: a count of one who may see them is not for the others.
  const keyOf = (t: Table, q: string) =>
    JSON.stringify([t, [...brainIds].sort(), t === 'entries' ? [...forgottenOf].sort() : [], q])
  const todo: { t: Table; i: number; top: boolean; q: string }[] = []
  for (const t of tables) {
    const all = size.get(t) ?? 0
    for (const [k, f] of asked.entries()) {
      for (const [top, q] of [
        [false, f?.any],
        [true, f?.top],
      ] as const) {
        if (q == null) continue
        const had = counted.get(keyOf(t, q))
        if (had && had.until > now && Math.abs(all - had.of) <= had.of * keptCounts.drift)
          out.push({ t, i: k + 1, top, n: Math.min(all, Math.round((had.n * all) / had.of)) })
        else todo.push({ t, i: k + 1, top, q })
      }
    }
  }
  for (const x of await ask(todo)) {
    const all = size.get(x.t) ?? 0
    // One may have been written between the two questions.
    const n = Math.min(x.n, all)
    out.push({ ...x, n })
    if (n < keptCounts.from) continue
    const key = keyOf(x.t, todo.find((y) => y.t === x.t && y.i === x.i && y.top === x.top)?.q as string)
    counted.delete(key)
    // The oldest goes when there are too many.
    if (counted.size >= keptCounts.most) counted.delete(counted.keys().next().value as string)
    counted.set(key, { n, of: all, until: now + keptCounts.forMs })
  }
  return out
}

// How many rows of each table have each word, in these brains, and what follows from it for each table. `question`: when
// the text is what somebody asks, so the words of the question itself count more than those around it. `known`: the words
// as queries, when they were worked out already.
export async function rankingOf(
  db: Db,
  tables: Table[],
  brainIds: string[],
  words: string[],
  text: string,
  phrases: string[] = [],
  question?: string,
  known?: Map<string, Forms>,
  forgottenOf: string[] = [],
): Promise<Map<Table, Ranking>> {
  const out = new Map<Table, Ranking>()
  if (tables.length === 0) return out
  const forms = known ?? (await formsOf(db, words))
  const rows = await countsOf(
    db,
    tables,
    brainIds,
    words.map((w) => forms.get(w)),
    forgottenOf,
  )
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
    const most = (tops[i + 1] ?? 0) > 0 ? top * share * AT_TOP : anywhere * share * BELOW
    return [{ word, weight: anywhere * share, top: top * share, most }]
  })
  const weightOf = new Map(words.map((w, i) => [w, rarity(total[i + 1] ?? 0) * said(w)]))
  // Two neighbours are nowhere when one of them is not.
  const nowhere = new Set(words.filter((_, i) => total[i + 1] === 0))
  const pairs = numberPairs(text)
    .filter((pair) => !pair.split(' ').some((w) => nowhere.has(w)))
    .map((pair) => ({ pair, weight: pair.split(' ').reduce((s, w) => s + (weightOf.get(w) ?? 0), 0) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_PAIRS)
  for (const w of [...weighed].sort((a, b) => b.top - a.top).slice(MAX_SCORED)) {
    w.weight = 0
    w.top = 0
    w.most = 0
  }
  const scored = phrases.slice(0, MAX_PHRASES)
  const runs =
    pairs.length + scored.length === 0
      ? []
      : await db.query<{ q: string }>(
          `SELECT (CASE WHEN pair THEN brain_pair(x) ELSE brain_phrase(x) END)::text AS q
             FROM unnest($1::text[], $2::boolean[]) WITH ORDINALITY AS u(x, pair, i) ORDER BY i`,
          [
            [...pairs.map((x) => x.pair), ...scored],
            [...pairs.map(() => true), ...scored.map(() => false)],
          ],
        )
  for (const t of tables) {
    const n = (i: number, top: boolean) => rows.find((r) => r.t === t && r.i === i && r.top === top)?.n ?? 0
    out.set(t, {
      words: weighed,
      pairs,
      phrases: scored,
      rows: new Map(words.map((w, i) => [w, { any: n(i + 1, false), top: n(i + 1, true) }])),
      size: n(0, false),
      forms,
      runs: runs.map((x) => x.q),
    })
  }
  return out
}

// The score of a row whose search column is `column`, as SQL (brain_score, migration 0043).
export function scoreSql(column: string, r: Ranking, p: (v: unknown) => string): string {
  const list = (type: string, xs: string[]) => `ARRAY[${xs.join(', ')}]::${type}[]`
  const scored = r.words.filter((w) => w.top > 0)
  // A number written in another way is ranked apart, so the ones written so do not lose for it.
  const number = (w: string) => /^\p{N}+\p{L}{0,2}$/u.test(w)
  const query = (q: string | null | undefined) => (q ? `${p(q)}::tsquery` : 'NULL')
  const forms = scored.map(({ word }) => ({ ...r.forms.get(word), number: number(word) }))
  const words = forms.map((f) => query(f.number ? f.exact : f.any))
  const others = forms.map((f) => query(f.number ? f.other : null))
  const weights = scored.map((w) => w.top)
  const below = scored.map((w) => w.weight / w.top)
  // Every result has the phrases asked for: what differs is where.
  const heavy = [...r.pairs.map((x) => x.weight), ...r.phrases.map(() => PHRASE)]
  return `brain_score(${column}, ${list('tsquery', words)}, ${list('tsquery', others)}, ${p(weights)}::real[], ${p(below)}::real[], ${list('tsquery', r.runs.map(query))},
                      ${p(heavy)}::real[], ${p(PLACES)}::real[])`
}

// What a word, or a run of words, adds when it is said once, next to its weight (brain_score).
const RUN = 0.6
// The most a row of the tables searched can score: that is relevance 1, and what a row scores is a part of it. Of a word
// that no title has, what it gives in a text: what nothing can have says nothing of how well a row answers.
export const fullOf = (r: Ranking): number => {
  const runs = [...r.pairs.map((x) => x.weight), ...r.phrases.map(() => PHRASE)]
  return r.words.reduce((s, w) => s + w.most, 0) + runs.reduce((s, w) => s + w * RUN * AT_TOP, 0) || 1
}
// Whether a row is about what is asked, given the relevance that something short asks for (`gate`). In a long text each word
// is a small part, and what has a few of them is about it all the same: only the part its heaviest words are is asked for.
// And what says half of it in its text is always about it, however little a text counts next to the titles of others.
// `heaviest`: the first ENOUGH words, the heaviest first, that something in force has. What only a withdrawn thing says is
// not asked for: nothing shown can have it.
export const ENOUGH = 6
export const enoughOf = (r: Ranking, gate: number, heaviest: Ranking['words']): number => {
  const sum = (of: (w: Ranking['words'][number]) => number, xs = heaviest) =>
    xs.reduce((s, w) => s + of(w), 0)
  const all = sum((w) => w.most, r.words)
  if (all <= 0 || heaviest.length === 0) return gate
  const said = sum((w) => w.weight * (PLACES[0] as number) * RUN)
  return Math.min((gate * sum((w) => w.most)) / all, said / 2 / fullOf(r))
}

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
// How much is worked out to say it: with more words, less deep. A few milliseconds at most.
const MAX_WORK = 2000

export function reaching(r: Ranking, need: number): Needs | null {
  const worth: Worth[] = []
  for (const { word, weight, top } of r.words) {
    const n = r.rows.get(word)
    if (top > 0 && n && n.any > 0)
      worth.push({ word, top: top * AT_TOP, below: weight * BELOW, rows: { ...n } })
  }
  // A figure of a pair among the words, as it is written, or else with an accent more or less.
  const same = <T>(xs: T[], word: (x: T) => string, w: string) =>
    xs.find((x) => word(x) === w) ?? xs.find((x) => plain(word(x)) === plain(w))
  // Two neighbours count where the figures of both are: no more than where one of them is, which says it for the two.
  let left = need * 0.9999
  for (const { pair, weight } of r.pairs) {
    const figures = wordsOf(pair).filter((w) => /\p{N}/u.test(w))
    if (figures.some((w) => same([...r.rows], (x) => x[0], w)?.[1].any === 0)) continue
    const one = figures
      .flatMap((w) => same(worth, (x) => x.word, w) ?? [])
      .sort((a, b) => a.rows.any - b.rows.any)[0]
    if (one) {
      one.top += weight * AT_TOP
      one.below += weight * BELOW
    } else left -= weight * AT_TOP
  }
  if (left <= 0) return everything(r)
  worth.sort((a, b) => mostOf(b) - mostOf(a))
  let out = needs(worth, left, 0)
  for (let deep = 1; 3 ** deep * worth.length <= MAX_WORK; deep++) {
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
// Of `not` it may give some while rows are saved (it is only so that they are not read twice): who asks takes them off.
export function needsSql(
  column: string,
  r: Ranking,
  n: Needs,
  not: Read | undefined,
  p: (v: unknown) => string,
): string {
  const words = (x: Read) => {
    const all = [...x.any.map((w) => r.forms.get(w)?.any), ...x.top.map((w) => r.forms.get(w)?.top)]
    return all.filter(Boolean).join(' | ')
  }
  const query = (x: Needs): string =>
    'any' in x
      ? words(x)
      : ('all' in x ? x.all : x.one).map((y) => `(${query(y)})`).join('all' in x ? ' & ' : ' | ')
  const has = query(n)
  if (has === '') return 'false'
  const before = not ? words(not) : ''
  return `${column} @@ ${p(before === '' ? has : `(${has}) & !(${before})`)}::tsquery`
}

// The rows of these brains, as SQL. In many rows, so that no index serves it: finding all of a brain and then reading the
// words of each to see if it has those asked for takes far longer than what the planner thinks.
const MANY = 2000
export const inBrains = (is: string, r: Ranking | null): string =>
  r && r.size > MANY ? `(${is}) IS TRUE` : is

// Inside a transaction: the text index and never a walk through the table. The planner does not know what it costs to
// read the words of each row, which are stored apart. Nor is the query compiled first (jit): what it is thought to cost
// asks for it, and it takes longer than what it saves.
export const textIndexOnly = (tx: Db) =>
  tx.query("SELECT set_config('enable_seqscan', 'off', true), set_config('jit', 'off', true)")

// The pages of one brain a text is about, best first, for what is not a search but looks for them by words (the pack to
// compile). `where` is about the page (`p`), with its own parameters from $1.
export async function pagesAbout(
  db: Db,
  brainId: string,
  text: string,
  o: { where: string; params: unknown[]; limit: number },
): Promise<string[]> {
  const words = searchWords(text)
  if (words.length === 0) return []
  return db.tx(async (tx) => {
    await textIndexOnly(tx)
    const r = (await rankingOf(tx, ['pages'], [brainId], words, text)).get('pages')
    if (!r) return []
    const found: { id: string; score: number; updated_at: Date }[] = []
    const pass = async (read: Needs, not?: Read) => {
      const params = [...o.params]
      const p = (v: unknown) => {
        params.push(v)
        return `$${params.length}`
      }
      const rows = await tx.query<{ id: string; score: number; updated_at: Date }>(
        `SELECT * FROM (SELECT p.id, p.updated_at, ${scoreSql('p.search', r, p)} AS score FROM pages p
          WHERE ${inBrains(`p.brain_id = ${p(brainId)}`, r)} AND ${o.where} AND ${needsSql('p.search', r, read, not, p)}
          OFFSET 0) k ORDER BY score DESC, updated_at DESC, id LIMIT ${p(o.limit)}`,
        params,
      )
      // While rows are saved, the text index may give again what it was told to leave out.
      const seen = new Set(found.map((x) => x.id))
      found.push(...rows.filter((x) => !seen.has(x.id)))
    }
    const inOrder = () =>
      found.sort(
        (a, b) =>
          b.score - a.score || b.updated_at.getTime() - a.updated_at.getTime() || (a.id < b.id ? -1 : 1),
      )
    const first = readFirst(r)
    await pass(first)
    const more = reaching(r, inOrder()[o.limit - 1]?.score ?? 0)
    if (more) await pass(more, first)
    return inOrder()
      .slice(0, o.limit)
      .map((r) => r.id)
  })
}
