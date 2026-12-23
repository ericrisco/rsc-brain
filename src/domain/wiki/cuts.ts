// The start of a purged text in a name: that of a proposal, or a line of the log or a label of the activity that says it.
// Whoever names a proposal often names it with the start of the title it writes, cut where it fits, with a mark («…»,
// «(cont.)») or with none, so the scrub of the whole text does not find it. Only for the lines about what is purged: in
// anybody else's text the same words are theirs.
import { kept as says } from '../search-words.ts'

const JSON_TEXT = '"(?:[^"\\\\]|\\\\.)*"'
// Before the name of a change that an agent kept, in the activity (labels.ts); PostgreSQL reads it too.
const BY_KEY = `(?:${JSON_TEXT}|[^":\\n]*) with the key ${JSON_TEXT}: `
export const KEPT = `^Kept by ${BY_KEY}`
// What the product writes before the name: what was done, and what the form of a new page puts first.
const BEFORE = new RegExp(
  `^(?:(?:Applied at once|Approved|Partly approved|Undone|Partly undone): |Written directly by ${JSON_TEXT}: |` +
    `(?:Kept|Approved|Partly approved) by ${BY_KEY})*(?:New page: |Nueva página: )?`,
  'u',
)
// After it, only signs, or what says that there was more: the name ends there.
const NO_MORE = /^(?:[^\p{L}\p{N}]|\(?cont\.?\)|\(\d+ waiting parts? discarded\))*$/iu
const WORD = /[\p{L}\p{M}\p{N}]/u
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u
// The least a purge can name, too: fewer letters of a word say nothing of which one it is.
const LETTERS = 3

type Unit = { is: string; from: number; to: number } // a letter or its accent, and the character of the text it is of
function unitsOf(text: string): Unit[] {
  const out: Unit[] = []
  let from = 0
  for (const char of text) {
    const to = from + char.length
    for (const is of char.normalize('NFD').toLowerCase()) out.push({ is, from, to })
    from = to
  }
  return out
}
const isWord = (u: Unit | undefined) => u !== undefined && WORD.test(u.is)

type Text = { is: Unit[]; first: [from: number, to: number]; second: number }
function textOf(raw: string): Text {
  const is = unitsOf(raw.normalize('NFC'))
  const words: [number, number][] = []
  for (let i = 0; i < is.length; ) {
    let to = i
    while (isWord(is[to])) to += 1
    const word = is.slice(i, to).map((u) => u.is)
    if (to > i && says(word.join('').normalize('NFC'))) words.push([i, to])
    i = Math.max(to, i + 1)
  }
  return { is, first: words[0] ?? [0, is.length], second: words[1]?.[0] ?? Number.POSITIVE_INFINITY }
}

// A line without the starts of the purged texts, a mark in the place of each; the same line when it has none. A start
// counts when it reaches the second word that says something: one alone («Contract…», «Maria…») is anybody's. At the end
// of the name a broken word is enough, from its third letter. After a whole text, which is a piece of the same, any letter is.
export function withoutStarts(line: string, purged: string[], mark: string): string {
  const texts = purged.map(textOf)
  const said = line.normalize('NFC')
  const is = unitsOf(said)
  const name = BEFORE.exec(said)?.[0].length ?? 0
  let p = is.findIndex((u) => u.from >= name)
  if (p < 0) return line
  // What an earlier purge put here is nobody's word, also when it did not fit whole.
  const marks: [number, number][] = []
  for (let at = said.indexOf(mark); at >= 0; at = said.indexOf(mark, at + 1))
    marks.push([at, at + mark.length])
  for (let n = 1; n < mark.length; n++)
    if (said.endsWith(mark.slice(0, n))) marks.push([said.length - n, said.length])
  const inMark = (u: Unit | undefined) =>
    marks.some(([from, to]) => u !== undefined && u.from >= from && u.from < to)
  let out = ''
  let done = 0
  let follows = false
  while (p < is.length) {
    let whole = 0
    let start = 0
    const begins = follows || !isWord(is[p - 1]) || !isWord(is[p]) || UNSPACED.test(is[p]?.is ?? '')
    for (const t of texts) {
      let n = 0
      while (n < t.is.length && is[p + n]?.is === t.is[n]?.is) n += 1
      if (n === t.is.length) whole = Math.max(whole, n)
      else if (begins && n > start && !inMark(is[p]))
        start = Math.max(start, counts(said, is, p, n, t, follows))
    }
    if (start > whole) {
      out += said.slice(done, is[p]?.from) + mark
      p += start
      done = is[p - 1]?.to ?? said.length
      follows = false
    } else if (whole > 0) {
      p += whole
      follows = true
    } else {
      follows &&= !isWord(is[p])
      p += 1
    }
  }
  return done === 0 ? line : out + said.slice(done)
}

// How much of the `n` letters of a text that a line has from `p` is a start of it that counts: 0, none.
function counts(said: string, is: Unit[], p: number, n: number, t: Text, follows: boolean): number {
  // To the end of a word of the line: one that goes on in another way is another word.
  let k = n
  while (k > 0 && (!isWord(is[p + k - 1]) || isWord(is[p + k]))) k -= 1
  if (k > t.second) return k
  if (k === 0 || !NO_MORE.test(said.slice(is[p + k - 1]?.to))) return 0
  if (follows) return k
  return k < t.first[1] && k - t.first[0] >= LETTERS ? k : 0
}
