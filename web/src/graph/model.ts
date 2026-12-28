// The logic of the graph screen (spec B6 «Graph», plan §3.4), without the DOM: the answer of
// GET …/wiki/graph as items and edges by index; what the filters leave drawn (the list filters the same
// way on the server); focus at one or two hops; where an arrow key goes; what is under the pointer; and
// how to fit what is drawn into the canvas.

export type Answer = {
  mode: 'pages' | 'groups' | 'too-big'
  prefix: string | null
  total: number
  // What the server left out of what is too much to draw: the smaller groups, or the pages with fewer links.
  left: number
  kinds: string[]
  nodes: [address: string, title: string, type: string, status: string, tags: string[]][]
  edges: [number, number, number][]
  across: [number, string, number][]
  groups: { prefix: string; count: number; types: Record<string, number>; title?: string; loose?: true }[]
  groupEdges: [string, string, number][]
}

export type PageItem = {
  kind: 'page'
  address: string
  title: string
  type: string
  status: string
  tags: string[]
}
export type GroupItem = {
  kind: 'group'
  prefix: string
  count: number
  types: Record<string, number>
  // The title of the page at its address, when there is one: how a person knows it.
  title?: string
  // The pages of a level with no deeper part, gathered (opened with loose).
  loose?: true
}
export type Item = PageItem | GroupItem

export type Model = {
  mode: Answer['mode']
  prefix: string | null
  total: number
  left: number
  kinds: string[]
  // Pages first, then groups (all of them; or, in one group, those its pages link with).
  items: Item[]
  pages: number
  // Pairs of item indices.
  edges: Uint32Array
  // Per edge: the index of its link kind, or −1 between a page and a group or two groups.
  kind: Int8Array
  // Per edge: how many links it stands for.
  count: Uint32Array
  // Per item: how heavy it is in the layout (a group: its pages).
  weights: Float32Array
  // Per item: how many other items it links with, and how many link to it.
  degree: Uint32Array
  into: Uint32Array
  index: Map<string, number>
}

// A title and the words looked for in it, alike whatever the case, the accents and the apostrophe, as the server does.
const folded = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’‘]/gu, "'").replace(/l·l/giu, 'll').toLowerCase()

// How the server's counts name a group: the gathered pages of a level carry a "~" (their prefix is the level's).
export const countKey = (g: { prefix: string; loose?: true }) => `${g.loose ? '~' : ''}${g.prefix}`

export const keyOf = (i: { kind: 'page'; address: string } | { kind: 'group'; prefix: string }) =>
  i.kind === 'page' ? `p:${i.address}` : `g:${i.prefix}`

// A graph of hundreds of groups says nothing: without a number of the person's own, the picture keeps the largest ones,
// and the list has them all (spec web-decidir-brain-factory, B8).
export const LARGEST = 60
// The number a person can choose (spec rsc-brain-graph-3d, D2).
export const AMOUNT = { min: 10, max: 1000 } as const

export type Amount = { n: number; min: number; max: number; wrong: boolean }

// How many nodes to draw: the nearest there is to the number the address asks for (`raw`; `wrong` says it was another),
// or, when it asks for none, the usual number. `total`: how many there are. Fewer than the least: all of them.
export function amountOf(raw: string, o: { total: number; usual: number }): Amount {
  const max = Math.min(AMOUNT.max, o.total)
  const min = Math.min(AMOUNT.min, o.total)
  const inside = (n: number) => Math.min(max, Math.max(min, n))
  const asked = /^[+-]?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : null
  const n = inside(Math.round(asked ?? o.usual))
  return { n, min, max, wrong: raw !== '' && n !== asked }
}

// The part of an answer that is drawn: by groups, the `n` largest (the gathered pages and the pages of the level stay
// beside them, as they are how one gets to them); by pages, the `n` with most links. `seen`, per item of modelOf(a):
// what the filters leave, so that what they hide takes no place. `count`: a group's pages under the filters.
export function partOf(
  a: Answer,
  n: number,
  seen?: Uint8Array,
  count: (g: Answer['groups'][number]) => number = (g) => g.count,
): Answer {
  const here = (i: number) => !seen || seen[i] === 1
  if (a.mode === 'groups') {
    const first = a.nodes.length
    const there = a.groups.filter((g, i) => !g.loose && here(first + i))
    if (there.length <= n) return a
    const keep = new Set(there.sort((x, y) => count(y) - count(x)).slice(0, n))
    const groups = a.groups.filter((g) => keep.has(g) || g.loose)
    const names = new Set(groups.map((g) => g.prefix))
    return {
      ...a,
      groups,
      groupEdges: a.groupEdges.filter(([x, y]) => names.has(x) && names.has(y)),
      across: a.across.filter(([, p]) => names.has(p)),
    }
  }
  const there = a.nodes.flatMap((_, i) => (here(i) ? [i] : []))
  if (a.mode !== 'pages' || there.length <= n) return a
  const links = new Map(there.map((i) => [i, 0]))
  const more = (i: number) => {
    const k = links.get(i)
    if (k !== undefined) links.set(i, k + 1)
  }
  for (const [i, j] of a.edges) {
    more(i)
    more(j)
  }
  for (const [i] of a.across) more(i)
  const kept = there
    .sort((x, y) => (links.get(y) as number) - (links.get(x) as number) || x - y)
    .slice(0, n)
    .sort((x, y) => x - y)
  const at = new Map(kept.map((i, k) => [i, k]))
  const across = a.across.flatMap(([i, p, k]): Answer['across'] => {
    const x = at.get(i)
    return x === undefined ? [] : [[x, p, k]]
  })
  const rim = new Set(across.map((x) => x[1]))
  return {
    ...a,
    nodes: kept.map((i) => a.nodes[i] as Answer['nodes'][number]),
    edges: a.edges.flatMap(([i, j, k]): Answer['edges'] => {
      const x = at.get(i)
      const y = at.get(j)
      return x === undefined || y === undefined ? [] : [[x, y, k]]
    }),
    across,
    groups: a.groups.filter((g) => rim.has(g.prefix)),
  }
}

// What a group is called: the title of its page, or the last part of its address.
export const groupTitle = (g: { prefix: string; title?: string | undefined }): string =>
  g.title || (g.prefix.split('/').at(-1) ?? g.prefix)

export function modelOf(a: Answer): Model {
  const items: Item[] = [
    ...a.nodes.map(
      ([address, title, type, status, tags]): PageItem => ({
        kind: 'page',
        address,
        title,
        type,
        status,
        tags,
      }),
    ),
    ...a.groups.map(
      (g): GroupItem => ({
        kind: 'group',
        prefix: g.prefix,
        count: g.count,
        types: g.types,
        ...(g.title ? { title: g.title } : {}),
        ...(g.loose ? { loose: true as const } : {}),
      }),
    ),
  ]
  const index = new Map(items.map((it, i) => [keyOf(it), i]))
  const pairs: number[] = []
  const kinds: number[] = []
  const counts: number[] = []
  for (const [i, j, k] of a.edges) {
    pairs.push(i, j)
    kinds.push(k)
    counts.push(1)
  }
  for (const [i, prefix, n] of a.across) {
    const g = index.get(`g:${prefix}`)
    if (g === undefined) continue
    pairs.push(i, g)
    kinds.push(-1)
    counts.push(n)
  }
  for (const [x, y, n] of a.groupEdges) {
    const i = index.get(`g:${x}`)
    const j = index.get(`g:${y}`)
    if (i === undefined || j === undefined) continue
    pairs.push(i, j)
    kinds.push(-1)
    counts.push(n)
  }
  const near = items.map(() => new Set<number>())
  const from = items.map(() => new Set<number>())
  for (let e = 0; e < pairs.length; e += 2) {
    if ((kinds[e / 2] as number) >= 0) from[pairs[e + 1] as number]?.add(pairs[e] as number)
    near[pairs[e] as number]?.add(pairs[e + 1] as number)
    near[pairs[e + 1] as number]?.add(pairs[e] as number)
  }
  return {
    degree: new Uint32Array(near.map((x) => x.size)),
    into: new Uint32Array(from.map((x) => x.size)),
    mode: a.mode,
    prefix: a.prefix,
    left: a.left,
    total: a.total,
    kinds: a.kinds,
    items,
    pages: a.nodes.length,
    edges: new Uint32Array(pairs),
    kind: new Int8Array(kinds),
    count: new Uint32Array(counts),
    weights: new Float32Array(items.map((it) => (it.kind === 'group' ? Math.max(1, it.count) : 1))),
    index,
  }
}

export type Filters = { q: string; type: string; status: string; tag: string; linkKind: string }
export const NO_FILTERS: Filters = { q: '', type: '', status: '', tag: '', linkKind: '' }

export type Visibility = {
  nodes: Uint8Array
  edges: Uint8Array
  // Items drawn (pages and group boxes).
  shown: number
  // Pages this picture stands for: the pages drawn, or, by groups, the pages in the groups drawn.
  pages: number
}

const KNOWN_KINDS = [
  'mentions',
  'related',
  'depends-on',
  'contradicts',
  'supersedes',
  'part-of',
  'example-of',
]

// What is drawn under these filters, the list's own: a page that matches them all (statuses may be several,
// comma separated); with a link kind, only links of that kind, and only pages with one to a page that exists,
// whether or not that page is drawn (the server's rule); an edge when both ends are drawn. A link kind that
// does not exist filters nothing, as the list leaves it out. In one group, links out of it carry no kind, so
// the server says which pages have one (`matching`). Groups are counted by the server under the same filters
// (`counts`), and a group left with no page is not drawn. In one group, the box of another group shows while a
// page drawn links to it.
export function visibility(
  m: Model,
  f: Filters,
  counts?: Map<string, number>,
  matching?: Set<string>,
): Visibility {
  const n = m.items.length
  const nodes = new Uint8Array(n)
  const edges = new Uint8Array(m.kind.length)
  const q = folded(f.q.trim())
  const statuses = f.status ? f.status.split(',') : null
  const kind = f.linkKind && KNOWN_KINDS.includes(f.linkKind) ? m.kinds.indexOf(f.linkKind) : -2
  const byGroups = m.mode === 'groups'
  // The pages with a link of the kind asked for, whatever the other filters do to the other end.
  const kinded = new Uint8Array(n)
  if (kind !== -2)
    for (let e = 0; e < edges.length; e++)
      if (m.kind[e] === kind) {
        kinded[m.edges[2 * e] as number] = 1
        kinded[m.edges[2 * e + 1] as number] = 1
      }
  let pages = 0
  for (let i = 0; i < n; i++) {
    const it = m.items[i] as Item
    if (it.kind === 'group') {
      if (!byGroups) continue
      const c = counts ? (counts.get(countKey(it)) ?? 0) : it.count
      if (c > 0) {
        nodes[i] = 1
        pages += c
      }
      continue
    }
    nodes[i] =
      (!f.type || it.type === f.type) &&
      (!statuses || statuses.includes(it.status)) &&
      (!f.tag || it.tags.includes(f.tag)) &&
      (!q || it.address.includes(q) || folded(it.title).includes(q)) &&
      (kind === -2 || (matching ? matching.has(it.address) : kinded[i] === 1))
        ? 1
        : 0
  }
  for (let e = 0; e < edges.length; e++) {
    const i = m.edges[2 * e] as number
    const j = m.edges[2 * e + 1] as number
    const k = m.kind[e] as number
    const page = i < m.pages ? i : j < m.pages ? j : -1
    const group = i >= m.pages ? i : j >= m.pages ? j : -1
    if (!byGroups && page >= 0 && group >= 0) {
      // A link out of the group: drawn while its page is and no link kind is asked for (it has none).
      if (nodes[page] && kind === -2) {
        edges[e] = 1
        nodes[group] = 1
      }
      continue
    }
    if (!nodes[i] || !nodes[j]) continue
    if (kind !== -2 && k >= 0 && k !== kind) continue
    edges[e] = 1
  }
  let shown = 0
  for (let i = 0; i < n; i++) {
    shown += nodes[i] as number
    if (i < m.pages && nodes[i]) pages += 1
  }
  return { nodes, edges, shown, pages }
}

export type Focused = Visibility & {
  // How far each item is from the page in focus.
  hood: Map<number, number>
  // Per two-hop item: the one-hop item it is reached through (a drawn one when there is one).
  via: Map<number, number>
  // [page in focus, two-hop item] pairs reached only through one-hop pages the filters hide: a faint line.
  bridges: [number, number][]
  // The one-hop pages hidden by the filters that lead somewhere drawn.
  hiddenVia: Set<number>
}

// Focus as drawn: the page and its neighbourhood at one or two hops, each as the filters say (the page in focus
// always shows). A two-hop page reached only through hidden one-hop pages keeps a faint line to the middle.
export function focusView(m: Model, base: Visibility, at: number, hops: 1 | 2): Focused {
  const hood = neighbourhood(m, at, hops)
  const nodes = new Uint8Array(base.nodes.length)
  let shown = 0
  let pages = 0
  for (const [i] of hood) {
    nodes[i] = i === at ? 1 : (base.nodes[i] as number)
    shown += nodes[i] as number
    if (i < m.pages) pages += nodes[i] as number
  }
  const edges = new Uint8Array(base.edges.length)
  const via = new Map<number, number>()
  for (let e = 0; e < edges.length; e++) {
    const i = m.edges[2 * e] as number
    const j = m.edges[2 * e + 1] as number
    edges[e] = base.edges[e] && nodes[i] && nodes[j] ? 1 : 0
    for (const [a, b] of [
      [i, j],
      [j, i],
    ] as const) {
      if (hood.get(a) !== 1 || hood.get(b) !== 2) continue
      const now = via.get(b)
      // A drawn one-hop page first, then the first by index.
      if (now === undefined || (!nodes[now] && nodes[a]) || (!nodes[now] === !nodes[a] && a < now))
        via.set(b, a)
    }
  }
  const bridges: [number, number][] = []
  const hiddenVia = new Set<number>()
  for (const [b, a] of [...via].sort((x, y) => x[0] - y[0]))
    if (nodes[b] && !nodes[a]) {
      bridges.push([at, b])
      hiddenVia.add(a)
    }
  return { nodes, edges, shown, pages, hood, via, bridges, hiddenVia }
}

// The `count` most linked items drawn, the most linked first; ties go to the one linked to most, then by name.
export function hubs(m: Model, nodes: Uint8Array, count: number): number[] {
  const drawn: number[] = []
  for (let i = 0; i < nodes.length; i++) if (nodes[i] && (m.degree[i] as number) > 0) drawn.push(i)
  const name = (i: number) => {
    const it = m.items[i] as Item
    return it.kind === 'page' ? it.title : groupTitle(it)
  }
  return drawn
    .sort(
      (a, b) =>
        (m.degree[b] as number) - (m.degree[a] as number) ||
        (m.into[b] as number) - (m.into[a] as number) ||
        name(a).localeCompare(name(b)) ||
        a - b,
    )
    .slice(0, count)
}

// Where each item goes (layout.ts ROLE): a page with no link goes on the ring around the linked ones; in one
// group, the boxes of the other groups go on the rim.
export function roles(m: Model): Uint8Array {
  return new Uint8Array(
    m.items.map((it, i) =>
      it.kind === 'group' ? (m.mode === 'groups' ? 0 : 2) : (m.degree[i] as number) === 0 ? 1 : 0,
    ),
  )
}

// The radii of the rings of focus: one hop, two hops.
export const RINGS = [130, 260] as const

// Focus as a picture: the page in the middle, its neighbours on a ring, theirs on a wider one, each ring in
// even steps; a two-hop item sits near the one-hop item that leads to it.
export function radial(m: Model, hood: Map<number, number>, n: number): Float32Array {
  const xy = new Float32Array(2 * n)
  const ring = (h: number) => [...hood].filter(([, d]) => d === h).map(([i]) => i)
  const first = ring(1).sort((a, b) => a - b)
  const angle = new Map<number, number>()
  first.forEach((i, k) => {
    const a = (k / Math.max(1, first.length)) * Math.PI * 2 - Math.PI / 2
    angle.set(i, a)
    xy[2 * i] = RINGS[0] * Math.cos(a)
    xy[2 * i + 1] = RINGS[0] * Math.sin(a)
  })
  // Second ring: in the order of the first-ring item each is reached from.
  const via = (j: number) => {
    let best = Number.POSITIVE_INFINITY
    for (const l of linksOf(m, j)) {
      const a = angle.get(l.index)
      if (a !== undefined && a < best) best = a
    }
    return best
  }
  const second = ring(2).sort((a, b) => via(a) - via(b) || a - b)
  second.forEach((i, k) => {
    const a = (k / Math.max(1, second.length)) * Math.PI * 2 - Math.PI / 2
    xy[2 * i] = RINGS[1] * Math.cos(a)
    xy[2 * i + 1] = RINGS[1] * Math.sin(a)
  })
  return xy
}

// The item and those within `hops` links of it, either way, with how far each is.
export function neighbourhood(m: Model, start: number, hops: 1 | 2): Map<number, number> {
  const out = new Map<number, number>([[start, 0]])
  let frontier = new Set([start])
  for (let h = 1; h <= hops; h++) {
    const reached: number[] = []
    for (let e = 0; e < m.kind.length; e++) {
      const i = m.edges[2 * e] as number
      const j = m.edges[2 * e + 1] as number
      for (const [a, b] of [
        [i, j],
        [j, i],
      ] as const) {
        if (frontier.has(a) && !out.has(b)) {
          out.set(b, h)
          reached.push(b)
        }
      }
    }
    frontier = new Set(reached)
  }
  return out
}

export type LinkLine = { index: number; kind: string | null; way: 'out' | 'in' | 'both'; count: number }

// The links of an item in this view: to and from pages by kind; with groups, how many links both ways.
export function linksOf(m: Model, i: number): LinkLine[] {
  const out: LinkLine[] = []
  for (let e = 0; e < m.kind.length; e++) {
    const a = m.edges[2 * e] as number
    const b = m.edges[2 * e + 1] as number
    if (a !== i && b !== i) continue
    const k = m.kind[e] as number
    const other = a === i ? b : a
    out.push({
      index: other,
      kind: k < 0 ? null : (m.kinds[k] ?? null),
      way: k < 0 ? 'both' : a === i ? 'out' : 'in',
      count: m.count[e] as number,
    })
  }
  return out.sort((x, y) => x.index - y.index || (x.kind ?? '').localeCompare(y.kind ?? ''))
}

export type Direction = 'up' | 'down' | 'left' | 'right'
const AXIS: Record<Direction, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }

// Where an arrow key goes from `from`: the nearest linked item that lies that way (within 60° of it);
// without one, the nearest drawn item that way; without that, nowhere.
export function step(m: Model, xy: Float32Array, visible: Uint8Array, from: number, dir: Direction): number {
  const [ax, ay] = AXIS[dir]
  const fx = xy[2 * from] as number
  const fy = xy[2 * from + 1] as number
  const score = (j: number) => {
    const dx = (xy[2 * j] as number) - fx
    const dy = (xy[2 * j + 1] as number) - fy
    const along = dx * ax + dy * ay
    const across = Math.abs(dx * ay - dy * ax)
    if (along <= 0 || across > along * Math.sqrt(3)) return Number.POSITIVE_INFINITY
    // Straight ahead counts nearer than off to the side.
    return along + 2 * across
  }
  const best = (candidates: Iterable<number>) => {
    let pick = -1
    let low = Number.POSITIVE_INFINITY
    for (const j of candidates) {
      if (j === from || !visible[j]) continue
      const s = score(j)
      if (s < low) {
        low = s
        pick = j
      }
    }
    return pick
  }
  const linked = best(linksOf(m, from).map((l) => l.index))
  if (linked !== -1) return linked
  const any = best(m.items.keys())
  return any === -1 ? from : any
}

// The drawn item nearest to (x, y) within `reach`, or −1.
export function hit(xy: Float32Array, visible: Uint8Array, x: number, y: number, reach: number): number {
  let pick = -1
  let low = reach * reach
  for (let i = 0; i < visible.length; i++) {
    if (!visible[i]) continue
    const dx = (xy[2 * i] as number) - x
    const dy = (xy[2 * i + 1] as number) - y
    const d = dx * dx + dy * dy
    if (d <= low) {
      low = d
      pick = i
    }
  }
  return pick
}

// The cloud: the item under (x, y) in a picture that says where each was drawn, [x, y, radius, nearness, …] (radius 0:
// not drawn). Of the spheres that hold the point, the one in front; without one, the nearest within `reach` of its edge.
export function pickAt(at: Float32Array, x: number, y: number, reach: number): number {
  let front = -1
  let near = -1
  let low = reach
  for (let i = 0; 4 * i < at.length; i++) {
    const r = at[4 * i + 2] as number
    if (!r) continue
    const off = Math.hypot((at[4 * i] as number) - x, (at[4 * i + 1] as number) - y) - r
    if (off <= 0) {
      if (front < 0 || (at[4 * i + 3] as number) > (at[4 * front + 3] as number)) front = i
    } else if (off <= low) {
      low = off
      near = i
    }
  }
  return front >= 0 ? front : near
}

export type View = { scale: number; tx: number; ty: number }

// The scale and shift that put every drawn item inside a canvas of w × h with `pad` around, centred.
// `top`: a band at the top kept free (the screen's controls sit over the picture there). `max`: the most it
// zooms in (a small wiki drawn as cards needs room between them). `right`: a panel over the right of the
// canvas (the inspector): the picture is fitted and centred in what it leaves.
export function fit(
  xy: Float32Array,
  visible: Uint8Array,
  w: number,
  h: number,
  pad: number,
  top = 0,
  o: { max?: number; right?: number; left?: number } = {},
): View {
  let x0 = Number.POSITIVE_INFINITY
  let y0 = Number.POSITIVE_INFINITY
  let x1 = Number.NEGATIVE_INFINITY
  let y1 = Number.NEGATIVE_INFINITY
  for (let i = 0; i < visible.length; i++) {
    if (!visible[i]) continue
    const x = xy[2 * i] as number
    const y = xy[2 * i + 1] as number
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  // What is left under the band; never less than a sliver, so a tiny canvas still draws.
  const band = Math.min(top, Math.max(0, h - 2 * pad - 40))
  const mid = band + (h - band) / 2
  const wide0 = w - Math.min(o.right ?? 0, Math.max(0, w - 2 * pad - 40))
  // A column at the left is left out too, when room remains.
  const left = Math.min(o.left ?? 0, Math.max(0, wide0 - 2 * pad - 40))
  const wide = wide0 - left
  if (x0 === Number.POSITIVE_INFINITY) return { scale: 1, tx: left + wide / 2, ty: mid }
  const scale = Math.min(
    o.max ?? 2,
    (wide - 2 * pad) / Math.max(x1 - x0, 1e-9),
    (h - band - 2 * pad) / Math.max(y1 - y0, 1e-9),
  )
  return { scale, tx: left + wide / 2 - ((x0 + x1) / 2) * scale, ty: mid - ((y0 + y1) / 2) * scale }
}

// Where a page that this answer does not draw is: the group to open, or the pages gathered at this level (`loose`);
// null when it is here, or when there is nowhere else to look.
export function placeOf(m: Model, address: string): { group: string; loose: boolean } | null {
  if (m.index.has(keyOf({ kind: 'page', address }))) return null
  const here = m.prefix ?? ''
  if (m.mode === 'groups') {
    const inside = m.items.find(
      (it) =>
        it.kind === 'group' && !it.loose && (address === it.prefix || address.startsWith(`${it.prefix}/`)),
    )
    if (inside?.kind === 'group') return { group: inside.prefix, loose: false }
  }
  // Among what was left out: the group of its address one part deeper, which for a page with nothing under it is the
  // page alone.
  if (m.left > 0 && address !== here && (here === '' || address.startsWith(`${here}/`))) {
    const depth = here === '' ? 0 : here.split('/').length
    const group = address
      .split('/')
      .slice(0, depth + 1)
      .join('/')
    return { group, loose: false }
  }
  const gathered = m.mode === 'groups' && m.items.some((it) => it.kind === 'group' && it.loose)
  return gathered ? { group: here, loose: true } : null
}

// The radius of a group's box in pixels, by how many pages it holds (render.ts draws them).
export const groupRadius = (count: number) => Math.min(28, 7 + 1.1 * Math.sqrt(count))

// How much of that size a box keeps: less beside pages, and less the more groups there are, so that they do not
// cover each other.
export function boxScale(sc: { group: Uint8Array; byGroups: boolean }): number {
  if (!sc.byGroups) return 0.6
  let groups = 0
  for (const g of sc.group) groups += g
  return Math.min(1, Math.max(0.4, Math.sqrt(20 / Math.max(1, groups))))
}

// The pad around what is fitted: room for the biggest group box drawn whole (a box is sized in pixels, not
// by the zoom), and never less than 48 px.
export function fitPad(
  sc: { n: number; group: Uint8Array; count: ArrayLike<number>; byGroups: boolean },
  fitted: Uint8Array,
): number {
  let reach = 0
  const size = boxScale(sc)
  for (let i = 0; i < sc.n; i++)
    if (fitted[i] && sc.group[i]) reach = Math.max(reach, groupRadius(sc.count[i] as number) * size)
  return 24 + Math.max(24, reach)
}

// How far to move the picture so an item at (sx, sy), hw × hh from its middle to each side, sits inside the
// room left by the panels and the controls with a 24 px gap (review R2-4): only by what sticks out; null when
// it is in view. An item wider (or taller) than the room is held at the room's middle, so it settles there
// instead of moving at every step.
export function keepInView(o: {
  sx: number
  sy: number
  hw: number
  hh: number
  left: number
  top: number
  right: number
  bottom: number
}): { dx: number; dy: number } | null {
  const along = (at: number, half: number, lo: number, hi: number) => {
    const m = Math.min(half + 24, Math.max(0, (hi - lo) / 2))
    if (at < lo + m) return lo + m - at
    if (at > hi - m) return hi - m - at
    return 0
  }
  const dx = along(o.sx, o.hw, o.left, o.right)
  const dy = along(o.sy, o.hh, o.top, o.bottom)
  return dx === 0 && dy === 0 ? null : { dx, dy }
}
