// What a text says that its reading does not show. A person who decides on an agent's text reads it as the page it will
// be, but an agent reads the source: the metadata at its start, a link nobody uses, the title of a link or the cells
// markdown drops are words the person would approve without having seen them. So the source is compared with what is
// read, word by word, and each line with a word that does not show is told apart. Nothing here knows how a line was
// hidden, so a new way of hiding one is found too.
import { renderMarkdown } from './markdown.ts'

const WORD = /[\p{L}\p{N}]{2,}/gu
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, n: string) => ENTITY[n] ?? ' ')
const decoded = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
const wordsOf = (s: string) => s.normalize('NFKC').toLowerCase().match(WORD) ?? []

// Marks that are markdown's own and say nothing: the number of a list, the language of a block of code.
const marks = (line: string) =>
  line
    .replace(/^(\s*(?:>\s*)*)\d{1,9}[.)](?=\s)/, '$1')
    .replace(/^(\s*(?:`{3,}|~{3,})\s*)[\w+#.-]{1,20}\s*$/, '$1')

type Count = Map<string, number>
const count = (words: string[]): Count => {
  const m: Count = new Map()
  for (const w of words) m.set(w, (m.get(w) ?? 0) + 1)
  return m
}

// The words a reader gets: the text, and where its links lead, which is not hidden (it is what the link is).
function read(text: string, slug: string): Count {
  const html = renderMarkdown(text, { slug, links: [] })
  const hrefs = [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => decoded(plain(m[1] ?? '')))
  return count(wordsOf([plain(html.replace(/<[^>]*>/g, ' ')), ...hrefs].join('\n')))
}

// Up to this many lines are looked at one by one; a text that hides more is told with every line in doubt.
const ONE_BY_ONE = 60

function unseenIn(text: string, slug: string): string[] {
  const got = read(text, slug)
  const lines = text.split(/\r?\n/)
  const words = lines.map((l) => wordsOf(decoded(plain(marks(l)))))
  const said = count(words.flat())
  const lacks = (w: string) => (said.get(w) ?? 0) - (got.get(w) ?? 0)
  const doubt = lines.flatMap((_, i) => (words[i]?.some((w) => lacks(w) > 0) ? [i] : []))
  if (!doubt.length || doubt.length > ONE_BY_ONE) return doubt.map((i) => lines[i] as string)
  // A line that is read shares words with one that is not: it is read if, without it, all its words go from the reading.
  const hidden = doubt.filter((i) => {
    const without = read(lines.filter((_, k) => k !== i).join('\n'), slug)
    return [...count(words[i] ?? [])].some(([w, n]) => (got.get(w) ?? 0) - (without.get(w) ?? 0) < n)
  })
  // Every word that is lacking has to be in a line that is told; if one is not, all those in doubt are.
  const told = count(hidden.flatMap((i) => words[i] ?? []))
  const covered = [...said.keys()].every((w) => lacks(w) <= (told.get(w) ?? 0))
  return (covered ? hidden : doubt).map((i) => lines[i] as string)
}

// The lines of `text` that its reading does not show, in order. `shown`: what is read of it, when the metadata at its
// start is left out: those lines are told as they are.
export function unseenLines(text: string, shown: string, slug: string): string[] {
  const start = shown !== text && text.endsWith(shown) ? text.slice(0, text.length - shown.length) : ''
  const front = start.split(/\r?\n/).filter((l) => l.trim() && !/^\uFEFF?\s*(?:---|\.\.\.)\s*$/.test(l))
  return [...front, ...unseenIn(shown, slug)]
}
