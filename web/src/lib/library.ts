// The library of a wiki, free of the DOM (spec rsc-brain-wiki-library): what its address says, what is asked of the
// server for it, which areas are drawn and how big, and the words found in a title.
import { PAGE_STATUSES, PAGE_TYPES } from './wiki.ts'

// What the address of the pages holds: a search, a place (an area, or the pages with none), what kind of page, the order,
// and the page looked at beside the list. With none of them it is the front page.
export const ASKED = ['q', 'area', 'loose', 'type', 'status', 'tag', 'sort', 'peek'] as const
export type Asked = Record<(typeof ASKED)[number], string>

export const SORTS = ['best', 'title', '-updatedAt', '-in'] as const
export type Sort = (typeof SORTS)[number]

// An address a page may have (domain/wiki/model.ts). Anything else in the address of the screen leads to no page, and is never
// asked for.
const PAGE = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/
export const isPage = (a: string): boolean => a.length <= 200 && PAGE.test(a)

const one = (list: readonly string[], v: string) => (list.includes(v) ? v : '')

// What it says that means something: a type that does not exist filters nothing.
export function readAsked(query: Partial<Record<string, string>>): Asked {
  const v = (k: keyof Asked) => query[k] ?? ''
  return {
    q: v('q'),
    area: v('area'),
    loose: v('loose') && !v('area') ? '1' : '',
    type: one(PAGE_TYPES, v('type')),
    status: one(PAGE_STATUSES, v('status')),
    tag: v('tag'),
    sort: one(SORTS, v('sort')),
    peek: isPage(v('peek')) ? v('peek') : '',
  }
}

export const exploring = (v: Asked): boolean => ASKED.some((k) => v[k])

// The best match first when there are words; by title when there are none, whatever the address says.
export const sortOf = (v: Pick<Asked, 'q' | 'sort'>): Sort => {
  const words = Boolean(v.q.trim())
  if (v.sort === 'best' && !words) return 'title'
  return (v.sort as Sort) || (words ? 'best' : 'title')
}

export function pagesAsked(v: Asked, limit: number): Record<string, string> {
  const q: Record<string, string> = {
    q: v.q.trim(),
    words: v.q.trim() ? '1' : '',
    prefix: v.area,
    // The pages in no area, by the server's own account of what an area is.
    loose: v.loose ? 'all' : '',
    type: v.type,
    status: v.status,
    tag: v.tag,
    sort: sortOf(v),
    facets: '1',
    limit: String(limit),
  }
  return Object.fromEntries(Object.entries(q).filter(([, x]) => x))
}

// How the front page shows the areas. `pages`: a wiki with few pages shows them, each under its area. `largest`: with many, the
// largest ones, each with a bar as long as it is big, when some weigh much more than others. `recent`: when they are all about
// as big their size says nothing, and the ones that changed last are what to show.
export type Shape = 'pages' | 'largest' | 'recent'
// As many pages as one answer of the server holds.
export const WHOLE = 200
export function shapeOf(count: number, areas: readonly { count: number }[], left: number): Shape {
  if (count <= WHOLE && areas.length + left <= 30) return 'pages'
  if (areas.length < 5) return 'recent'
  const some = areas.slice(0, 24)
  const middle = some[Math.floor(some.length / 2)]?.count ?? 0
  const top = areas.slice(0, 12).reduce((n, a) => n + a.count, 0)
  return (areas[0]?.count ?? 0) >= 3 * middle && top >= count * 0.4 ? 'largest' : 'recent'
}

// The pages of an area to show, by their title, when only `most` fit: the ones most others lead to. One alone is never
// left out: saying so takes the room of showing it.
export function shownOf<P extends { in: number }>(pages: readonly P[], most: number): P[] {
  if (pages.length <= most + 1) return [...pages]
  const kept = new Set([...pages].sort((a, b) => b.in - a.in).slice(0, most))
  return pages.filter((p) => kept.has(p))
}

// The part of the addresses that names an area with no page of its own, as a name.
export const nameOfPart = (area: string): string => {
  const s = area.replace(/-/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// A letter as it is looked for: with no accent and no case. One letter may be written with several.
const fold = (c: string) => c.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

// Whether a name holds every word looked for.
export const holds = (name: string, words: string): boolean => {
  const n = fold(name)
  return words
    .trim()
    .split(/\s+/)
    .every((w) => n.includes(fold(w)))
}

// Whether the log tells what changed last. It does not when it has nothing yet (pages that came in with no line of their own),
// nor when pages changed today and its last line is of another day.
export function logTells(newest: string | undefined, changedToday: number, now: Date): boolean {
  if (!newest) return false
  return !changedToday || new Date(newest).toDateString() === now.toDateString()
}

export type Piece = { text: string; hit: boolean }
// A title in pieces, those that hold a word looked for marked.
export function pieces(title: string, words: string): Piece[] {
  const wanted = [...new Set(words.trim().split(/\s+/).map(fold).filter(Boolean))]
  if (!wanted.length || !title) return [{ text: title, hit: false }]
  // The folded title, and which letter of the title each of its letters comes from.
  let folded = ''
  const from: number[] = []
  let at = 0
  for (const c of title) {
    const f = fold(c)
    for (let i = 0; i < f.length; i++) from.push(at)
    folded += f
    at += c.length
  }
  from.push(title.length)
  const hit = new Uint8Array(title.length)
  for (const w of wanted)
    for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + 1)) {
      const last = String.fromCodePoint(title.codePointAt(from[i + w.length - 1] as number) as number)
      hit.fill(1, from[i] as number, (from[i + w.length - 1] as number) + last.length)
    }
  const out: Piece[] = []
  let start = 0
  for (let i = 1; i <= title.length; i++)
    if (i === title.length || hit[i] !== hit[start]) {
      out.push({ text: title.slice(start, i), hit: hit[start] === 1 })
      start = i
    }
  return out
}

// The start of a long text, whole paragraphs, for a look at it: drawing a law of 100 000 letters at every arrow is work
// nobody reads.
export function startOf(md: string, most = 6000): { text: string; more: boolean } {
  if (md.length <= most) return { text: md, more: false }
  const cut = md.lastIndexOf('\n\n', most)
  const text = md.slice(0, cut > most / 3 ? cut : most)
  // A block of code left open would swallow what follows.
  const open = (text.match(/^```/gm)?.length ?? 0) % 2 === 1
  return { text: open ? `${text}\n\`\`\`` : text, more: true }
}
