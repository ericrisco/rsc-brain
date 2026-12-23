// Whether a note quotes an entry (spec learning-memory C2, pack rule 2; review round 3, H-2): what a purge of the entry
// must empty. Pieces long enough to be the entry's own, never a shared word: six words in a row of its text (any six,
// overlapping), its whole title when that has 24 characters or more, and a text of fewer than six words only whole and
// only when it has 24 characters or more. A shorter title or text counts only as a quoted unit of the note (closing
// review T2-R2): a part of the note between quotation marks that is exactly it, or, for several words, holds them in a
// row; never a bare word. Case, accents' composition and punctuation do not matter.
const WORDS = 6
const LONG = 24

const words = (t: string): string[] =>
  t
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
const grams = (ws: string[], n: number): Set<string> => {
  const out = new Set<string>()
  for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(' '))
  return out
}
// The parts of a note between quotation marks: double, typographic, angle, backticks, and single quotes that are not
// an apostrophe (no letter or digit just outside them).
const QUOTED = [
  /"([^"]+)"/gu,
  /“([^”]+)”/gu,
  /«([^»]+)»/gu,
  /`([^`]+)`/gu,
  /(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])‘([^’]+)’(?![\p{L}\p{N}])/gu,
]
const quotedParts = (note: string): string[][] =>
  QUOTED.flatMap((re) => [...note.matchAll(re)].map((m) => words(m[1] ?? '')))

export type Text = [title: string, content: string]

// Whether a note quotes any of these texts. The texts are read once and each note once, whatever there is of both.
export function quoter(texts: Text[]): (note: string) => boolean {
  // Any six words in a row of a text.
  const rows = new Set<string>()
  // What counts whole, by how many words it has: anywhere in the note, or in a part of it between quotation marks.
  const whole = new Map<number, Set<string>>()
  const short = new Map<number, Set<string>>()
  const add = (to: Map<number, Set<string>>, ws: string[]) => {
    if (ws.length === 0) return
    const all = to.get(ws.length) ?? new Set()
    to.set(ws.length, all.add(ws.join(' ')))
  }
  for (const [title, content] of texts) {
    add(title.trim().length >= LONG ? whole : short, words(title))
    const c = words(content)
    if (c.length >= WORDS) for (const g of grams(c, WORDS)) rows.add(g)
    else add(content.trim().length >= LONG ? whole : short, c)
  }
  const holds = (ws: string[], n: number, any: Set<string>) => {
    for (const g of grams(ws, n)) if (any.has(g)) return true
    return false
  }
  return (note) => {
    const ws = words(note)
    if (rows.size > 0 && holds(ws, WORDS, rows)) return true
    for (const [n, any] of whole) if (holds(ws, n, any)) return true
    if (short.size === 0) return false
    // One word only when it is all that is quoted; several, also inside a longer quote.
    return quotedParts(note).some((q) =>
      [...short].some(([n, any]) => (n === 1 ? q.length === 1 && any.has(q[0] as string) : holds(q, n, any))),
    )
  }
}

export const quotes = (note: string, title: string, content: string): boolean =>
  quoter([[title, content]])(note)
