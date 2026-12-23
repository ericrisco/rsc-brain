// A long change, made readable (spec web-decidir-brain-factory, B1): what a row of the list says of it, how long each of
// its parts is, which parts open by themselves, and which ones the person has already looked at. No DOM here.

type Touched = { address: string; op: string | null }

// «Written directly by "Factory compiler": » goes before the title of a change a key wrote: the key has its own line, so
// the title starts with what the change is about.
import { inSight } from './invisible.ts'
export function changeTitle(c: { title: string; keyName: string | null }): string {
  const mark = `Written directly by "${c.keyName ?? ''}": `
  const rest = c.keyName && c.title.startsWith(mark) ? c.title.slice(mark.length).trim() : ''
  return inSight(rest || c.title)
}

// What a change did, counted by operation, the most frequent first.
export function opCounts(pages: Touched[]): Array<{ op: string; n: number }> {
  const by = new Map<string, number>()
  for (const p of pages) by.set(p.op ?? 'edit', (by.get(p.op ?? 'edit') ?? 0) + 1)
  return [...by].map(([op, n]) => ({ op, n })).sort((a, b) => b.n - a.n)
}

// Up to this many pages a row names every one with its operation; past it, it counts them and names the first three.
export const NAMED = 3

export function lineCounts(diff: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  // Inside a hunk every «+» and «-» is a line of the text, also one that starts with more of them; before it, a header.
  let inside = false
  for (const l of diff.split('\n')) {
    if (l.startsWith('@@')) inside = true
    else if (inside && l.startsWith('+')) added += 1
    else if (inside && l.startsWith('-')) removed += 1
  }
  return { added, removed }
}

// The parts that start open: in order, while they fit in a few screens. One part alone always opens; a part too long for
// that starts closed, and its head says how long it is.
const OPEN_LINES = 70
export function openAtFirst(parts: Array<{ part: number; lines: number }>): Set<number> {
  if (parts.length === 1) return new Set(parts.map((p) => p.part))
  const out = new Set<number>()
  let left = OPEN_LINES
  for (const p of parts) {
    // A part costs its lines and its own head and fields.
    const cost = p.lines + 6
    if (cost > left) continue
    out.add(p.part)
    left -= cost
  }
  return out
}

// What the person looked at in a change, kept in this browser so a long review can be left and taken up again. It belongs
// to a person and to the change as it was read: a part undone or written again is looked at again.
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const KEPT = 40

export function seenKey(
  account: string,
  change: string,
  parts: Array<{ part: number; state: string }>,
): string {
  return `${account}.${change}.${parts.map((p) => (p.state === 'applied' ? '1' : '0')).join('')}`
}

const NAME = 'rscb.seen'
type Saved = Array<[key: string, parts: number[]]>
function read(store: Store | null): Saved {
  try {
    const v = JSON.parse(store?.getItem(NAME) || '[]') as unknown
    return Array.isArray(v) ? (v as Saved).filter((x) => Array.isArray(x) && Array.isArray(x[1])) : []
  } catch {
    return []
  }
}
function write(store: Store | null, v: Saved): void {
  try {
    if (v.length) store?.setItem(NAME, JSON.stringify(v))
    else store?.removeItem(NAME)
  } catch {
    // Storage can be full or blocked: the marks are a convenience.
  }
}

export const seenIn = (store: Store | null, key: string): Set<number> =>
  new Set((read(store).find(([k]) => k === key)?.[1] ?? []).filter((n) => Number.isInteger(n)))

// The last changes looked at stay; older ones make room.
export function saveSeen(store: Store | null, key: string, seen: ReadonlySet<number>): void {
  const others = read(store).filter(([k]) => k !== key)
  write(
    store,
    seen.size ? [[key, [...seen].sort((a, b) => a - b)] as Saved[number], ...others].slice(0, KEPT) : others,
  )
}

// The list of parts of a change with many: narrowed by words of the address or the title.
export const matches = (words: string, p: { address: string; title: string }): boolean => {
  const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const text = fold(`${p.address} ${p.title}`)
  return fold(words)
    .split(/\s+/)
    .every((w) => text.includes(w))
}
