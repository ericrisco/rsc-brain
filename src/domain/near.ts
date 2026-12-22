// «Almost the same» (spec learning-memory B1, plan §11.2.5): the normalised key of a text. One definition, here, for
// every script (letters and marks of any alphabet, digits of any system); what existed is filled by the step in code
// 0042_near_hash (review round 1, E3). It passes over what the spec says and nothing else: case, spaces, the punctuation
// of a sentence and the marks of lists and Markdown. Any other sign is part of what the text says, where it is: «-5» is
// not «+5», nor «C#» «C++», «./tmp» «/tmp» or «10%» «10€». Merging loses the second text and keeping a duplicate loses
// nothing, so in doubt they stay apart: a question is not its answer, and a dash before a number may be a minus.
// It runs on the text already redacted (CA-B13).
import { createHash } from 'node:crypto'

// What a word may have around it in a sentence.
const OPENS = new Set(['"', "'", '(', '¿', '¡'])
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{M}]/u.test(c)
const isDigit = (c: string | undefined) => c !== undefined && /\p{Nd}/u.test(c)
// Signs of a sentence standing alone between spaces. A dash is one only between two words (below).
const ALONE = /^(?:[,;:"'()¿¡]|\.{3,})$/u
const DASH = /^(?:-{1,3}|[–—])$/u

// A word without the punctuation of the sentence around it; what is inside stays as written. '' when it was only that.
function bare(token: string): string {
  if (ALONE.test(token)) return ''
  const c = [...token]
  let from = 0
  while (from < c.length && OPENS.has(c[from] as string)) from += 1
  const quoted = c.slice(0, from).some((x) => x === '"' || x === "'")
  // «f(x)» keeps its bracket; «(on Friday)» does not.
  const call = c.indexOf('(', from) >= 0
  let to = c.length
  while (to > from) {
    const last = c[to - 1]
    const before = to - 2 >= from ? c[to - 2] : undefined
    if (last === '.') {
      // A full stop or an ellipsis; not «..» (a range, a folder) nor what follows a slash.
      let dots = to
      while (dots > from && c[dots - 1] === '.') dots -= 1
      const n = to - dots
      const held = dots > from ? c[dots - 1] : undefined
      if (n === 2 || held === undefined || held === '/' || held === '\\') break
      to = dots
    } else if (last === ',' || last === ';' || last === ':') {
      if (before === undefined || before === last) break
      to -= 1
    } else if (last === '!') {
      if (!isWord(before)) break
      to -= 1
    } else if (last === ')') {
      if (call) break
      to -= 1
    } else if (last === '"' || last === "'") {
      // «5"» and «5'» are measures, unless the quotes opened.
      if (before === undefined || (isDigit(before) && !quoted)) break
      to -= 1
    } else break
  }
  return to > from ? c.slice(from, to).join('') : token
}

// The number of a list goes when it counts: 1, 2, 3… (or 1 every time, as Markdown lets). «2026.» or a lone «3.» is what
// the text says.
function listNumber(): (whole: string, number: string) => string {
  let next = 1
  return (whole, number) => {
    const n = [...number].reduce((sum, d) => sum * 10 + digitValue(d), 0)
    if (n !== 1 && n !== next) return whole
    next = n + 1
    return ''
  }
}
// The digits of every script come in tens, from its zero up.
function digitValue(d: string): number {
  const at = d.codePointAt(0) as number
  let n = 0
  while (n < 9 && isDigit(String.fromCodePoint(at - n - 1))) n += 1
  return n
}

export function nearNormalize(text: string): string {
  const tokens = text
    // Signs that are not seen: soft hyphens, spaces of no width, how an emoji is drawn.
    .replace(/\u00AD|\u200B|\u2060|\uFE0E|\uFE0F/gu, '')
    // «10²» is not «102»: raised and lowered signs say so before they are folded.
    .replace(/[⁰¹²³⁴-⁹⁺-⁾ⁿⁱ]/gu, '^$&')
    .replace(/[₀-₎]/gu, '_$&')
    // The punctuation of scripts that write no space after it; between two digits it separates a number.
    .replace(/(?<!\p{Nd})[，、。；：！（）।॥،؛]|[，、。；：！（）।॥،؛](?!\p{Nd})|[「」『』《》]/gu, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/gu, "'")
    .replace(/[“”„«»‹›]/gu, '"')
    // Markdown: code, emphasis around words, and the signs of a list before a word.
    .replace(/`/gu, '')
    .replace(/(?<![^\s"'(¿¡])(\*{1,3})(?=[^\s*])([^*\n]*[^\s*])\1(?![^\s.,;:!?"')])/gu, '$2')
    .replace(/^[ \t]*[-*•][ \t]+(?=["'(¿¡]*\p{L})/gmu, '')
    .replace(/^[ \t]*(\p{Nd}{1,3})\.[ \t]+(?=["'(¿¡]*\p{L})/gmu, listNumber())
    // A long dash between two words.
    .replace(/(?<=[\p{L}\p{M}])—(?=\p{L})/gu, ' ')
    .split(/\s+/u)
    .map(bare)
    .filter(Boolean)
  return tokens
    .filter(
      (t, i) => !(DASH.test(t) && isWord(tokens[i - 1]?.at(-1)) && isWord([...(tokens[i + 1] ?? '')][0])),
    )
    .join(' ')
}

export const nearHash = (title: string, content: string): string =>
  createHash('sha256')
    .update(nearNormalize(`${title}\n${content}`))
    .digest('hex')

// How close in meaning an entry is to be named to whoever saves a text («it looks like this one»). It never merges them:
// the opposite of a text is as close to it as a paraphrase. Chosen once on the tuning set, apart from the 100 pairs of
// gate B, with nomic-embed-text (test/fixtures/near-duplicates/README.md). Fixed before measuring (P7).
export const NEAR_SIMILARITY = 0.87
