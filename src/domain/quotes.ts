// Whether a note quotes an entry (spec learning-memory C2, pack rule 2; review round 3, H-2): what a purge of the entry
// must empty. Pieces long enough to be the entry's own, never a shared word: six words in a row of its text (any six,
// overlapping), its whole title when that has 24 characters or more, and a text of fewer than six words only whole and
// only when it has 24 characters or more. Case, accents' composition and punctuation do not matter.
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

export function quotes(note: string, title: string, content: string): boolean {
  const n = words(note)
  if (title.trim().length >= LONG && inside(n, words(title))) return true
  const c = words(content)
  if (c.length >= WORDS) {
    const mine = grams(c, WORDS)
    for (const g of grams(n, WORDS)) if (mine.has(g)) return true
    return false
  }
  return content.trim().length >= LONG && inside(n, c)
}
