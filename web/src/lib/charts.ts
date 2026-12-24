// The sums behind the charts of a brain's overview (spec overview-charts), free of the DOM: clean ticks, the map of
// areas as rectangles, the words of an hour or a day, and how much one stretch differs from the one before.
export type Use = { reads: number; searches: number; contexts: number }
export type Point = Use & { at: string; changes: number; pages: number; entries: number }
export type Charts = {
  days: number
  step: 'hour' | 'day'
  own: boolean
  points: Point[]
  before: { uses: number; changes: number } | null
  added: { pages: number; entries: number }
  keys: (Use & { name: string; who: string; lastAt: string })[]
  keysLeft: { keys: number; uses: number }
  types: { type: string; current: number; stale: number; superseded: number }[]
  links: number
  areas: { area: string; title: string | null; count: number; current: number }[]
  areasLeft: { areas: number; pages: number }
  read: { address: string; title: string; type: string; reads: number }[]
}

export const RANGES = [1, 7, 30, 90] as const
export const rangeOf = (v: string | undefined): number => RANGES.find((d) => String(d) === v) ?? 7

export const uses = (u: Use) => u.reads + u.searches + u.contexts
export const sum = <T>(list: readonly T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0)

// The marks of an axis from zero: round steps (1, 2, 2.5 or 5 times a power of ten), whole numbers, the last one at or
// over the largest value.
export function ticks(max: number, wanted = 4): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / wanted
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) as number) * power)
  const whole = Number.isInteger(step) ? step : Math.ceil(step)
  const out = [0]
  while ((out.at(-1) as number) < max) out.push((out.at(-1) as number) + whole)
  return out
}

// How much more or less than before, in whole per cent; null when there is nothing to compare with.
export const change = (now: number, before: number | undefined): number | null =>
  before === undefined || before === 0 ? null : Math.round(((now - before) / before) * 100)

export type Box = { x: number; y: number; w: number; h: number }

// A squarified map (Bruls, Huizing, van Wijk): each value a rectangle of its share of w × h, as near a square as it
// can be, the largest first at the top left. Values must come largest first and be over zero.
export function squarify(values: readonly number[], w: number, h: number): Box[] {
  const total = sum(values, (v) => v)
  if (total <= 0 || w <= 0 || h <= 0) return []
  const area = values.map((v) => (v / total) * w * h)
  const out: Box[] = []
  let free: Box = { x: 0, y: 0, w, h }
  const worst = (row: number[], side: number) => {
    const s = sum(row, (v) => v)
    return Math.max((side * side * Math.max(...row)) / (s * s), (s * s) / (side * side * Math.min(...row)))
  }
  const place = (row: number[]) => {
    const s = sum(row, (v) => v)
    const across = free.w >= free.h
    const thick = s / (across ? free.h : free.w)
    let at = across ? free.y : free.x
    for (const a of row) {
      const long = a / thick
      out.push(across ? { x: free.x, y: at, w: thick, h: long } : { x: at, y: free.y, w: long, h: thick })
      at += long
    }
    free = across
      ? { x: free.x + thick, y: free.y, w: Math.max(0, free.w - thick), h: free.h }
      : { x: free.x, y: free.y + thick, w: free.w, h: Math.max(0, free.h - thick) }
  }
  let row: number[] = []
  for (const a of area) {
    const side = Math.min(free.w, free.h)
    if (row.length && worst([...row, a], side) > worst(row, side)) {
      place(row)
      row = []
    }
    row.push(a)
  }
  if (row.length) place(row)
  return out
}

// The step of a share of pages up to date in the one-hue scale of the map: 0 (none) to 4 (all of them).
export const shadeOf = (part: number, whole: number): number =>
  whole <= 0 ? 0 : part >= whole ? 4 : Math.min(3, Math.floor((part / whole) * 4))

// The words of a point: an hour in the browser's time zone, or a day as the server counted it (a date alone).
export function stepLabel(at: string, step: 'hour' | 'day', lang: string, long = false): string {
  if (step === 'hour') {
    const d = new Date(at)
    const hour = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
    return long ? `${d.toLocaleDateString(lang, { day: 'numeric', month: 'short' })}, ${hour}` : hour
  }
  return new Date(`${at}T00:00:00Z`).toLocaleDateString(lang, {
    ...(long ? { weekday: 'short' as const } : {}),
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

// Which points get their words under the axis: as many as fit at `room` px each, evenly apart, the last always.
export function labelled(n: number, width: number, room: number): Set<number> {
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(width / room))))
  const out = new Set<number>()
  for (let i = n - 1; i >= 0; i -= every) out.add(i)
  return out
}

// A line through values, its lowest at the floor of h: for a sparkline, which shows the shape and not the size.
export function sparkPath(values: readonly number[], w: number, h: number): string {
  if (values.length < 2) return ''
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  return values
    .map(
      (v, i) =>
        `${i ? 'L' : 'M'}${((i / (values.length - 1)) * w).toFixed(1)} ${(h - ((v - lo) / span) * h).toFixed(1)}`,
    )
    .join('')
}
