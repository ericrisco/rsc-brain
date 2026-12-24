// The sums behind the Activity page (spec activity-live), free of the DOM: who did what and where, cut by any choice; the
// drawing between them; and what is new from one answer of the server to the next, which is what lights a ribbon.
import { localizeMessage } from '../text.ts'
import { clientLabel } from './brains.ts'
import { sum } from './charts.ts'

export const PULSE_KINDS = ['reads', 'searches', 'writes', 'wiki'] as const
export type PulseKind = (typeof PULSE_KINDS)[number]
export type Counts = Record<PulseKind, number>
export const isPulseKind = (k: string): k is PulseKind => (PULSE_KINDS as readonly string[]).includes(k)
// The colour of each kind, the same everywhere on the page (styles/activity.css).
export const slotOf = (k: PulseKind) => PULSE_KINDS.indexOf(k) + 1

export const QUARTER_MS = 15 * 60_000

type PlaceKind = 'area' | 'journal' | 'several' | 'gone' | 'rest'
// As GET /v1/brains/{slug}/pulse answers (src/domain/pulse.ts).
export type Pulse = {
  now: string
  since: string
  until: string
  own: boolean
  lastAt: string | null
  recent: { minutes: number } & Counts
  who: {
    kind: 'who' | 'rest'
    id: string | null
    name: string | null
    client: string | null
    service: boolean
    lastAt: string
    keys: number
  }[]
  where: { kind: PlaceKind; area: string | null; title: string | null; areas: number }[]
  cells: [quarter: number, who: number, where: number, kind: PulseKind, times: number, pages: number][]
}

export type Doer = {
  key: string
  // Null for the installation itself and for the rest, together.
  name: string | null
  client: string | null
  // An agent or a program did it, not a person in this web.
  agent: boolean
  lastAt: string
  // How many are together here (the rest).
  keys: number
}
export type Place = { key: string; kind: PlaceKind; area: string | null; title: string | null; areas: number }
type Cell = { q: number; who: string; where: string; kind: PulseKind; n: number; pages: number }
export type View = {
  since: number
  until: number
  now: number
  quarters: number
  own: boolean
  doers: Doer[]
  places: Place[]
  cells: Cell[]
}

export const REST = '~rest'

// Who did it, as the address of the page names it: the account and its program, the same in any language. Programs
// that read the same on screen («an API client») are one.
export function doerKey(id: string | null, client: string | null): string {
  const said = clientLabel(client)
  const program = !said
    ? ''
    : client?.trim() === 'web'
      ? 'web'
      : said === localizeMessage('an API client')
        ? 'api'
        : said === localizeMessage('a browser')
          ? 'browser'
          : said === localizeMessage('unknown program')
            ? 'unknown'
            : said.toLowerCase().replace(/\s+/g, '-')
  return `${id ?? ''}.${program}`
}

// An area by its name; the other places by a name no area can have.
export const placeKey = (p: { kind: PlaceKind; area: string | null }): string =>
  p.kind === 'area' ? (p.area ?? '') : `~${p.kind}`

export function view(p: Pulse): View {
  const doers = new Map<string, Doer>()
  const whoKeys = p.who.map((w) => {
    const key = w.kind === 'rest' ? REST : doerKey(w.id, w.client)
    const known = doers.get(key)
    if (known) {
      if (w.lastAt > known.lastAt) known.lastAt = w.lastAt
    } else
      doers.set(key, {
        key,
        name: w.name,
        client: clientLabel(w.client),
        agent: w.service || (w.client !== null && w.client.trim() !== 'web'),
        lastAt: w.lastAt,
        keys: w.keys,
      })
    return key
  })
  const places = p.where.map((w) => ({ key: placeKey(w), ...w }))
  const since = Date.parse(p.since)
  const until = Date.parse(p.until)
  return {
    since,
    until,
    now: Date.parse(p.now),
    quarters: Math.round((until - since) / QUARTER_MS),
    own: p.own,
    doers: [...doers.values()],
    places,
    cells: p.cells.map(([q, a, b, kind, n, pages]) => ({
      q,
      who: whoKeys[a] ?? REST,
      where: places[b]?.key ?? REST,
      kind,
      n,
      pages,
    })),
  }
}

// What the person chose: whom, where, which kind, which program, and a stretch of the day in quarters [from, to).
export type Cut = {
  who: string
  area: string
  kind: string
  client: string
  from: number | null
  to: number | null
}
export const NO_CUT: Cut = { who: '', area: '', kind: '', client: '', from: null, to: null }

// A stretch of the day, in instants: the quarter it is at in the drawing changes as the day moves on.
export type Stretch = { from: number; to: number }
export type Chosen = { who: string; area: string; kind: string; client: string; from: string; to: string }
export function cutOf(v: View, c: Chosen): Cut {
  const a = Math.round((Date.parse(c.from) - v.since) / QUARTER_MS)
  const b = Math.round((Date.parse(c.to) - v.since) / QUARTER_MS)
  // A stretch that is not in this day (an old link, or a day that moved on) chooses nothing.
  const from = Math.max(0, a)
  const to = Math.min(v.quarters, b)
  const has = from < to
  return {
    who: c.who,
    area: c.area,
    kind: c.kind,
    client: c.client,
    from: has ? from : null,
    to: has ? to : null,
  }
}
export const instantOf = (v: { since: number }, quarter: number) =>
  new Date(v.since + quarter * QUARTER_MS).toISOString()

type Side = 'who' | 'area' | 'kind' | 'time'
// Whether a cell is in what was chosen. Each part of the page leaves its own choice out, so that what could be chosen
// instead stays in sight. Sessions and proposals are kinds of the list only: they cut nothing here.
function inCut(v: View, cut: Cut, without: readonly Side[]) {
  const client = new Map(v.doers.map((d) => [d.key, d.client]))
  const kind = isPulseKind(cut.kind) && !without.includes('kind') ? cut.kind : ''
  const who = without.includes('who') ? '' : cut.who
  const area = without.includes('area') ? '' : cut.area
  const { from, to } = without.includes('time') ? NO_CUT : cut
  return (c: Cell) =>
    (!who || c.who === who) &&
    (!area || c.where === area) &&
    (!kind || c.kind === kind) &&
    (!cut.client || client.get(c.who) === cut.client) &&
    (from === null || to === null || (c.q >= from && c.q < to))
}

// How many of each kind in each quarter of the day.
export function columnsOf(v: View, cut: Cut): number[][] {
  const out = Array.from({ length: v.quarters }, () => PULSE_KINDS.map(() => 0))
  const fits = inCut(v, cut, ['time'])
  for (const c of v.cells) {
    const column = out[c.q]
    if (column && fits(c)) column[slotOf(c.kind) - 1] = (column[slotOf(c.kind) - 1] ?? 0) + c.n
  }
  return out
}
export const sum4 = (columns: readonly (readonly number[])[]) => sum(columns, (c) => sum(c, (n) => n))

export function countsBy(v: View, cut: Cut): Counts {
  const out: Counts = { reads: 0, searches: 0, writes: 0, wiki: 0 }
  const fits = inCut(v, cut, ['kind'])
  for (const c of v.cells) if (fits(c)) out[c.kind] += c.n
  return out
}

export type Ribbon = { key: string; who: string; where: string; kind: PulseKind; n: number; pages: number }
const ribbonKey = (r: { who: string; where: string; kind: string }) => `${r.who}\n${r.where}\n${r.kind}`

function add(cells: readonly Cell[]): Ribbon[] {
  const out = new Map<string, Ribbon>()
  for (const c of cells) {
    const key = ribbonKey(c)
    const r = out.get(key)
    if (r) {
      r.n += c.n
      r.pages += c.pages
    } else out.set(key, { key, who: c.who, where: c.where, kind: c.kind, n: c.n, pages: c.pages })
  }
  return [...out.values()]
}

// The ribbons of the drawing: every doer and every place in the stretch and of the kind chosen; the ones chosen are lit
// by the drawing, the others stay in sight.
export const ribbonsOf = (v: View, cut: Cut): Ribbon[] => add(v.cells.filter(inCut(v, cut, ['who', 'area'])))

// What happened between two answers: what each ribbon gained in the time both of them cover, and since. The server adds up
// the least busy in one («the rest»), and who is in it changes: what comes out of it with all it had, or goes into it,
// has done nothing now, so it is only said of an end what can be told of it.
export function rises(before: View, after: View): Ribbon[] {
  const restOf = (v: View) => v.doers.find((d) => d.key === REST)?.keys ?? 0
  if (restOf(before) !== restOf(after)) return []
  const told = (was: readonly { key: string }[], is: readonly { key: string }[]) => {
    const a = new Set(was.map((x) => x.key))
    const b = new Set(is.map((x) => x.key))
    const same = a.size === b.size && [...a].every((k) => b.has(k))
    return (k: string) => (k === REST ? same : a.has(k) || !a.has(REST))
  }
  const who = told(before.doers, after.doers)
  const where = told(before.places, after.places)
  const from = Math.max(before.since, after.since)
  const since = (v: View) => add(v.cells.filter((c) => v.since + c.q * QUARTER_MS >= from))
  const had = new Map(since(before).map((r) => [r.key, r.n]))
  return since(after)
    .map((r) => ({ ...r, n: r.n - (had.get(r.key) ?? 0) }))
    .filter((r) => r.n > 0 && who(r.who) && where(r.where))
}

export type Folded = {
  who: { key: string; doer: Doer; n: number }[]
  where: { key: string; place: Place; n: number }[]
  ribbons: Ribbon[]
}

// The busiest of each side, and the rest in one: as many as can be read at once. What is chosen is always in, and what
// was in sight a moment ago keeps its order (`order`), so a live drawing does not shuffle.
export function fold(
  v: View,
  ribbons: readonly Ribbon[],
  o: { who: number; where: number; keep: readonly string[]; order?: readonly string[] },
): Folded {
  const pick = (side: 'who' | 'where', most: number) => {
    const n = new Map<string, number>()
    for (const r of ribbons) n.set(r[side], (n.get(r[side]) ?? 0) + r.n)
    const order = [...n.keys()].filter((k) => k !== REST)
    order.sort((a, b) => (n.get(b) ?? 0) - (n.get(a) ?? 0) || (a < b ? -1 : 1))
    const folds = order.length + (n.has(REST) ? 1 : 0) > most
    const room = folds ? most - 1 : most
    const kept = order.filter((k) => o.keep.includes(k)).slice(0, room)
    for (const k of order) if (kept.length < room && !kept.includes(k)) kept.push(k)
    kept.sort((a, b) => order.indexOf(a) - order.indexOf(b))
    const was = o.order ?? []
    if (kept.every((k) => was.includes(k))) kept.sort((a, b) => was.indexOf(a) - was.indexOf(b))
    return { kept, left: order.length - kept.length, n, rest: folds || n.has(REST) }
  }
  const a = pick('who', o.who)
  const b = pick('where', o.where)
  const at = (kept: string[], k: string) => (kept.includes(k) ? k : REST)
  const joined = new Map<string, Ribbon>()
  for (const r of ribbons) {
    const x = { ...r, who: at(a.kept, r.who), where: at(b.kept, r.where) }
    const key = ribbonKey(x)
    const known = joined.get(key)
    if (known) {
      known.n += r.n
      known.pages += r.pages
    } else joined.set(key, { ...x, key })
  }
  const list = [...joined.values()]
  const total = (side: 'who' | 'where', k: string) =>
    sum(
      list.filter((r) => r[side] === k),
      (r) => r.n,
    )
  const doers = new Map(v.doers.map((d) => [d.key, d]))
  const places = new Map(v.places.map((p) => [p.key, p]))
  const restDoer: Doer = {
    key: REST,
    name: null,
    client: null,
    agent: false,
    lastAt: doers.get(REST)?.lastAt ?? '',
    keys: a.left + (a.n.has(REST) ? (doers.get(REST)?.keys ?? 0) : 0),
  }
  const restPlace: Place = {
    key: REST,
    kind: 'rest',
    area: null,
    title: null,
    areas: b.left + (b.n.has(REST) ? (places.get(REST)?.areas ?? 0) : 0),
  }
  return {
    who: [...a.kept, ...(a.rest ? [REST] : [])].map((key) => ({
      key,
      doer: key === REST ? restDoer : (doers.get(key) as Doer),
      n: total('who', key),
    })),
    where: [...b.kept, ...(b.rest ? [REST] : [])].map((key) => ({
      key,
      place: key === REST ? restPlace : (places.get(key) as Place),
      n: total('where', key),
    })),
    ribbons: list,
  }
}

export type Node = {
  key: string
  y: number
  h: number
  n: number
  parts: { key: string; kind: PulseKind; y: number; h: number }[]
}
export type Drawn = Ribbon & { y0: number; y1: number; h: number }

// The drawing: each end as tall as its ribbons (and never less than the room its words need), the ribbons in proportion
// to what they carry (and never too thin to see), both sides spread over the same height.
export const THINNEST = 2
export function layout(
  f: Folded,
  o: { height: number; slot: number; gap: number },
): { who: Node[]; where: Node[]; ribbons: Drawn[] } {
  const thick = (n: number, k: number) => Math.max(THINNEST, n * k)
  const tall = (side: 'who' | 'where', key: string, k: number) =>
    Math.max(
      o.slot,
      sum(
        f.ribbons.filter((r) => r[side] === key),
        (r) => thick(r.n, k),
      ),
    )
  const fits = (k: number) =>
    (['who', 'where'] as const).every(
      (s) => sum<{ key: string }>(f[s], (n) => tall(s, n.key, k)) + o.gap * (f[s].length - 1) <= o.height,
    )
  const total = sum(f.ribbons, (r) => r.n)
  // About half of the height is ribbon at most: a lone doer is a band, not a wall.
  let k = total ? (o.height * 0.55) / total : 0
  if (!fits(k)) {
    let lo = 0
    let hi = k
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (fits(mid)) lo = mid
      else hi = mid
    }
    k = lo
  }
  const order = { who: f.who.map((n) => n.key), where: f.where.map((n) => n.key) }
  const ribbons: Drawn[] = f.ribbons.map((r) => ({ ...r, y0: 0, y1: 0, h: thick(r.n, k) }))
  const place = (side: 'who' | 'where', other: 'who' | 'where', y: 'y0' | 'y1'): Node[] => {
    const ends: { key: string; n: number }[] = f[side]
    const heights = ends.map((n) => tall(side, n.key, k))
    const used = sum(heights, (h) => h)
    // Spread, but not flung apart: few ends sit together in the middle.
    const gap = ends.length > 1 ? Math.min((o.height - used) / (ends.length - 1), Math.max(o.gap, o.slot)) : 0
    let top = (o.height - used - gap * (ends.length - 1)) / 2
    return ends.map((n, i) => {
      const h = heights[i] as number
      const mine = ribbons
        .filter((r) => r[side] === n.key)
        // By kind, then by the other end: each end is a few blocks of colour, not stripes.
        .sort(
          (a, b) =>
            slotOf(a.kind) - slotOf(b.kind) ||
            order[other].indexOf(a[other]) - order[other].indexOf(b[other]),
        )
      let at = top + (h - sum(mine, (r) => r.h)) / 2
      for (const r of mine) {
        r[y] = at
        at += r.h
      }
      const node: Node = {
        key: n.key,
        y: top,
        h,
        n: n.n,
        parts: mine.map((r) => ({ key: r.key, kind: r.kind, y: r[y], h: r.h })),
      }
      top += h + gap
      return node
    })
  }
  const who = place('who', 'where', 'y0')
  const where = place('where', 'who', 'y1')
  return { who, where, ribbons }
}

// For how long nothing has happened, in the largest whole unit.
export function quietFor(at: string, now: number): { unit: 'minutes' | 'hours' | 'days'; n: number } {
  const minutes = Math.max(1, Math.floor((now - Date.parse(at)) / 60_000))
  if (minutes < 60) return { unit: 'minutes', n: minutes }
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? { unit: 'hours', n: hours } : { unit: 'days', n: Math.floor(hours / 24) }
}

// The day of an instant where the person is, from midnight to midnight: 25 hours when the clocks go back.
export function dayOf(iso: string): { since: string; until: string } {
  const d = new Date(iso)
  return {
    since: new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString(),
    until: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).toISOString(),
  }
}

// Who is at work now: something of theirs in the last few minutes.
export const working = (v: View, now: number, minutes: number): Doer[] =>
  v.doers.filter((d) => d.key !== REST && now - Date.parse(d.lastAt) < minutes * 60_000)

// The first instant of the day the page covers, as the server counts it (src/domain/pulse.ts): before it has answered.
export const dayEdge = (now: number) =>
  Math.floor(now / QUARTER_MS) * QUARTER_MS + QUARTER_MS - 24 * 3_600_000

// Whether a name holds the words looked for, whatever their accents and capitals (as the server looks for areas).
const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const holds = (name: string, words: string) =>
  plain(words)
    .split(/\s+/)
    .every((w) => plain(name).includes(w))
