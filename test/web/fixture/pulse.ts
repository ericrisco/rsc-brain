// The pulse of a brain in the fixture (spec activity-live), added up from the scenario's own events, as the server adds
// up its tables: what a test emits is what the page draws. And days to look at: a busy one, a slow one, one long gone.
import {
  type Cell,
  type Doer,
  type Place,
  PULSE_WHERE,
  type Pulse,
  type PulseKind,
} from '../../../src/domain/pulse.ts'

const QUARTER = 15 * 60_000
const DAY = 24 * 3_600_000

export type Happened = {
  at: string
  kind: string
  who: { id: string; name: string } | null
  client: string | null
  service: boolean
  target: { id: string | null; label: string | null } | null
}

// The names of some areas; the rest go by their address.
const TITLES: Record<string, string> = {
  audience: 'Audience and retention',
  intros: 'Intros that hold attention',
  pricing: 'Pricing',
  'company-registry': 'Company registry: acts, filings and annual accounts',
}

const kindOf = (k: string): PulseKind | null =>
  k === 'read'
    ? 'reads'
    : k === 'search'
      ? 'searches'
      : k.startsWith('entry.')
        ? 'writes'
        : k === 'wiki.changed'
          ? 'wiki'
          : null

function placeOf(e: Happened): string {
  const label = e.target?.label ?? ''
  if (e.kind.startsWith('entry.') || e.target?.id?.startsWith('ent_')) return '~journal'
  if (e.kind === 'search' || / pages$/.test(label)) return '~several'
  const page = e.kind === 'wiki.changed' ? /^Direct [a-z]+: (.+)$/.exec(label)?.[1] : label
  return page ? (page.split('/')[0] as string) : '~several'
}

// `seen`: only what the person asking may see (pack rule 7), already chosen by the caller.
export function pulseOf(
  seen: Happened[],
  o: { now: Date; since?: string; until?: string; area?: string; own: boolean },
): Pulse {
  const now = o.now.getTime()
  const until = o.until
    ? Date.parse(o.until)
    : o.since
      ? Date.parse(o.since) + DAY
      : Math.floor(now / QUARTER) * QUARTER + QUARTER
  const since = o.since ? Date.parse(o.since) : until - DAY
  const recent = { minutes: 5, reads: 0, searches: 0, writes: 0, wiki: 0 }
  const who: Doer[] = []
  const where: Place[] = []
  const cells = new Map<string, Cell>()
  const whoAt = new Map<string, number>()
  const whereAt = new Map<string, number>()
  let lastAt = ''
  for (const e of seen) {
    const kind = kindOf(e.kind)
    if (!kind) continue
    const at = Date.parse(e.at)
    if (e.at > lastAt) lastAt = e.at
    if (at < since || at >= until) continue
    if (now - at < 5 * 60_000) recent[kind] += 1
    const w = `${e.who?.id}|${e.client}`
    const p = placeOf(e)
    if (!whoAt.has(w)) {
      whoAt.set(w, who.length)
      who.push({
        kind: 'who',
        id: e.who?.id ?? null,
        name: e.who?.name ?? null,
        client: e.client,
        service: e.service,
        lastAt: e.at,
        keys: 1,
      })
    }
    if (!whereAt.has(p)) {
      whereAt.set(p, where.length)
      where.push(
        p.startsWith('~')
          ? { kind: p.slice(1) as Place['kind'], area: null, title: null, areas: 0 }
          : { kind: 'area', area: p, title: TITLES[p] ?? null, areas: 1 },
      )
    }
    const a = whoAt.get(w) as number
    const b = whereAt.get(p) as number
    const doer = who[a] as Doer
    if (e.at > doer.lastAt) doer.lastAt = e.at
    const q = Math.floor((at - since) / QUARTER)
    const k = `${q} ${a} ${b} ${kind}`
    const c = cells.get(k) ?? [q, a, b, kind, 0, 0]
    c[4] += 1
    if (kind === 'reads') c[5] += Number(/^(\d+) pages$/.exec(e.target?.label ?? '')?.[1] ?? 1)
    cells.set(k, c)
  }
  // As the server: the busiest areas have their place, and the one asked for; the rest are added up in one.
  const times = where.map((_, i) => [...cells.values()].reduce((n, c) => (c[2] === i ? n + c[4] : n), 0))
  const ranked = where
    .map((_, i) => i)
    .filter((i) => where[i]?.kind === 'area')
    .sort((a, b) => (times[b] ?? 0) - (times[a] ?? 0))
  const kept = new Set(ranked.slice(0, PULSE_WHERE))
  for (const i of ranked) if (where[i]?.area === o.area) kept.add(i)
  const shown = where.filter((p, i) => p.kind !== 'area' || kept.has(i))
  if (ranked.length > kept.size)
    shown.push({ kind: 'rest', area: null, title: null, areas: ranked.length - kept.size })
  const joined = new Map<string, Cell>()
  for (const [q, a, b, kind, n, pages] of cells.values()) {
    const at = shown.indexOf(where[b] as Place)
    const to = at < 0 ? shown.length - 1 : at
    const c = joined.get(`${q} ${a} ${to} ${kind}`) ?? [q, a, to, kind, 0, 0]
    c[4] += n
    c[5] += pages
    joined.set(`${q} ${a} ${to} ${kind}`, c)
  }
  return {
    now: o.now.toISOString(),
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    own: o.own,
    lastAt: lastAt || null,
    recent,
    who,
    where: shown,
    cells: [...joined.values()],
  }
}

export function areasOf(
  seen: Happened[],
  o: { since: string; until: string; q: string },
): { total: number; items: { area: string; title: string | null; times: number }[] } {
  const n = new Map<string, number>()
  for (const e of seen) {
    const p = placeOf(e)
    if (!kindOf(e.kind) || p.startsWith('~') || e.at < o.since || e.at >= o.until) continue
    n.set(p, (n.get(p) ?? 0) + 1)
  }
  const items = [...n]
    .map(([area, times]) => ({ area, title: TITLES[area] ?? null, times }))
    .filter((a) => `${a.title ?? ''} ${a.area}`.toLowerCase().includes(o.q.toLowerCase()))
    .sort((a, b) => b.times - a.times)
  return { total: items.length, items: items.slice(0, 100) }
}

export type Day = 'much' | 'little' | 'gone'
type Made = { at: string; kind: string } & Partial<{
  who: { id: string; name: string }
  client: string
  service: boolean
  target: { id: string; label: string }
  query: string
}>

const ERIC = { id: 'acc_eric', name: 'Eric' }
const ANA = { id: 'acc_ana', name: 'Ana' }
const FACTORY = { id: 'acc_factory', name: 'RSC Factory' }
const AREAS: [string, number][] = [
  ['audience', 9],
  ['company-registry', 7],
  ['intros', 6],
  ['pricing', 4],
  ['competitors', 3],
  ['onboarding', 3],
  ['legal', 2],
  ['partners', 1],
  ['events', 1],
  ['glossary', 1],
  ['suppliers', 1],
]

// Always the same day, whatever the hour: a steady die, not a random one.
export function dayOf(size: Day, now: number): Made[] {
  let seed = 7
  const die = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return Math.floor((seed / 2_147_483_648) * n)
  }
  const at = (ago: number) => new Date(now - ago).toISOString()
  const area = () => {
    let x = die(AREAS.reduce((n, [, w]) => n + w, 0))
    for (const [a, w] of AREAS) {
      x -= w
      if (x < 0) return a
    }
    return 'audience'
  }
  const read = (ago: number): Made => {
    const a = area()
    return { at: at(ago), kind: 'read', target: { id: `pg_${a}`, label: `${a}/page-${die(12)}` } }
  }
  if (size === 'little')
    return [
      { ...read(5 * 3_600_000), who: ERIC, client: 'claude-code' },
      {
        at: at(5 * 3_600_000 - 60_000),
        kind: 'search',
        query: 'annual plans',
        who: ERIC,
        client: 'claude-code',
      },
      {
        at: at(4.9 * 3_600_000),
        kind: 'entry.saved',
        who: ERIC,
        client: 'claude-code',
        target: { id: 'ent_l1', label: 'Annual plans sell better with a monthly price beside them' },
      },
      { ...read(2 * 3_600_000), who: ANA, client: 'web' },
    ]
  const shift = size === 'gone' ? 6 * DAY : 0
  const out: Made[] = []
  const people = [
    { who: ERIC, client: 'claude-code', from: 9.5, to: 0, n: 420 },
    { who: ANA, client: 'codex', from: 7, to: 0.02, n: 210 },
    { who: FACTORY, client: 'narrator', service: true, from: 22, to: 13, n: 150 },
    { who: ANA, client: 'web', from: 8, to: 1, n: 60 },
    { who: ERIC, client: 'web', from: 6, to: 3, n: 30 },
  ]
  for (const p of people)
    for (let i = 0; i < p.n / (size === 'gone' ? 4 : 1); i++) {
      // More in the middle of each one's day than at its ends, and in waves.
      const wave = (die(1000) + die(1000)) / 2000
      const ago = (p.to + (p.from - p.to) * wave) * 3_600_000 + shift
      const by = { who: p.who, client: p.client, ...(p.service ? { service: true } : {}) }
      const x = die(100)
      if (x < 52) out.push({ ...read(ago), ...by })
      else if (x < 80)
        out.push({
          at: at(ago),
          kind: 'search',
          query: ['retention', 'annual plans', 'hook', 'filings'][die(4)] as string,
          ...by,
        })
      else if (x < 93)
        out.push({
          at: at(ago),
          kind: 'entry.saved',
          target: { id: `ent_m${i}`, label: `What the test of the intro number ${i} taught` },
          ...by,
        })
      else
        out.push({
          at: at(ago),
          kind: 'wiki.changed',
          target: { id: '', label: `Direct edit: ${area()}/page-${die(12)}` },
          ...by,
        })
    }
  // A program that copies the wiki, twice.
  for (const start of [15, 2.2])
    for (let i = 0; i < 18; i++)
      out.push({
        at: at(start * 3_600_000 - i * 9_000 + shift),
        kind: 'read',
        who: ERIC,
        client: 'curl/8.7.1',
        target: { id: 'pg_copy', label: `${51 + die(50)} pages` },
      })
  return out.sort((a, b) => (a.at < b.at ? -1 : 1))
}
