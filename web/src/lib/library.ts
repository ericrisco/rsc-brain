// The library of a wiki, free of the DOM (spec rsc-brain-wiki-library): what its address says, what is asked of the
// server for it, which areas are drawn and how big, and the words found in a title.
import { squarify } from './charts.ts'
import { PAGE_STATUSES, PAGE_TYPES } from './wiki.ts'

// What the address of the pages holds: a search, a place (an area, or the pages with none), what kind of page, the order,
// and the page looked at beside the list. With none of them it is the front page.
export const ASKED = ['q', 'area', 'loose', 'type', 'status', 'tag', 'sort', 'peek'] as const
export type Asked = Record<(typeof ASKED)[number], string>

export const SORTS = ['best', 'title', '-updatedAt', '-in'] as const
export type Sort = (typeof SORTS)[number]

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
    peek: v('peek'),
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
    loose: v.loose,
    type: v.type,
    status: v.status,
    tag: v.tag,
    sort: sortOf(v),
    facets: '1',
    limit: String(limit),
  }
  return Object.fromEntries(Object.entries(q).filter(([, x]) => x))
}

export type Drawn<A> = { of: A; x: number; y: number; w: number; h: number }

// The areas to draw, the largest first, each with its share of w × h among those drawn: as many as leave every one with
// room for its name. The rest are a click away, in the list.
const ROOM = 18_000
const LEAST = { w: 96, h: 64 }
export function drawnAreas<A extends { count: number }>(
  areas: readonly A[],
  w: number,
  h: number,
): Drawn<A>[] {
  if (w <= 0 || h <= 0) return []
  let n = Math.min(areas.length, Math.max(9, Math.floor((w * h) / ROOM)))
  for (; n > 0; n--) {
    const some = areas.slice(0, n)
    const boxes = squarify(
      some.map((a) => a.count),
      w,
      h,
    )
    if (n === 1 || boxes.every((b) => b.w >= LEAST.w && b.h >= LEAST.h))
      return boxes.map((b, i) => ({ of: some[i] as A, ...b }))
  }
  return []
}

// Whether many areas are all about as big: a drawing of them says little, so it is a small one.
export const alike = (areas: readonly { count: number }[]): boolean =>
  areas.length > 12 &&
  (areas[0]?.count ?? 0) < 2 * (areas[23] ?? areas[areas.length - 1] ?? { count: 0 }).count

// The squares inside an area: a page each while they fit in every area drawn, all of one size; when they do not, as many
// as fit, shared among its types as its pages are.
export const GAP = 3
const SIDES = [44, 36, 30, 26, 22, 18, 15, 12, 10, 8]
const fit = (r: { w: number; h: number }, side: number) => ({
  cols: Math.max(0, Math.floor((r.w + GAP) / (side + GAP))),
  rows: Math.max(0, Math.floor((r.h + GAP) / (side + GAP))),
})
export function sideFor(rooms: readonly { w: number; h: number; count: number }[]): {
  side: number
  each: boolean
} {
  for (const side of SIDES) {
    const all = rooms.every((r) => {
      const { cols, rows } = fit(r, side)
      return cols * rows >= r.count
    })
    if (all) return { side, each: true }
  }
  return { side: 8, each: false }
}

// The squares of one area: how many of each type there are, by its share of the pages, and where each one goes. In rows
// when each is a page; else column by column, so a type is a stretch from the left.
export function squaresOf<K>(
  parts: readonly (readonly [K, number])[],
  room: { w: number; h: number },
  side: number,
): { of: K; x: number; y: number }[] {
  const { cols, rows } = fit(room, side)
  const whole = parts.reduce((n, [, x]) => n + x, 0)
  const n = Math.min(whole, cols * rows)
  if (!n) return []
  const exact = parts.map(([, x]) => (x / whole) * n)
  const share = exact.map(Math.floor)
  // What the rounding left goes to those that lost most by it.
  let left = n - share.reduce((x, y) => x + y, 0)
  for (const i of exact
    .map((_, i) => i)
    .sort((x, y) => ((exact[y] as number) % 1) - ((exact[x] as number) % 1))) {
    if (left-- <= 0) break
    share[i] = (share[i] as number) + 1
  }
  const byRow = n === whole
  return parts
    .flatMap(([of], i) => Array.from({ length: share[i] as number }, () => of))
    .map((of, at) => ({
      of,
      x: (byRow ? at % cols : Math.floor(at / rows)) * (side + GAP),
      y: (byRow ? Math.floor(at / cols) : at % rows) * (side + GAP),
    }))
}

// The part of the addresses that names an area with no page of its own, as a name.
export const nameOfPart = (area: string): string => {
  const s = area.replace(/-/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// A letter as it is looked for: with no accent and no case. One letter may be written with several.
const fold = (c: string) => c.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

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
