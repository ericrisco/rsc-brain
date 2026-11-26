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
// A whole piece inside the note, word for word.
const inside = (note: string[], piece: string[]) =>
  piece.length > 0 && grams(note, piece.length).has(piece.join(' '))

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

// A short piece is quoted when a quoted part is exactly it, or holds it whole when it has several words.
const quotedUnit = (note: string, piece: string[]) =>
  piece.length > 0 &&
  quotedParts(note).some((q) => q.join(' ') === piece.join(' ') || (piece.length > 1 && inside(q, piece)))

export function quotes(note: string, title: string, content: string): boolean {
  const n = words(note)
  const t = words(title)
  if (title.trim().length >= LONG ? inside(n, t) : quotedUnit(note, t)) return true
  const c = words(content)
  if (c.length >= WORDS) {
    const mine = grams(c, WORDS)
    for (const g of grams(n, WORDS)) if (mine.has(g)) return true
    return false
  }
  return content.trim().length >= LONG ? inside(n, c) : quotedUnit(note, c)
}
