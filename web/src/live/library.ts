// The library of a wiki follows what changes in it (live/follow.ts): what changed last and the rows on screen soon after, and
// what is counted over the whole wiki less often, the more so the larger it is. An agent that writes for an hour neither
// leaves the screen behind nor has the server count a wiki of thousands at every page.
import { signal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Resource } from '../api/resource.ts'
import { useLive } from './follow.ts'

// `rows`: what changed last, a part of a list, the page looked at. `counts`: the areas, the most linked, how a list spreads.
export type Part = 'rows' | 'counts'
const PARTS = ['rows', 'counts'] as const

// Several changes of one write come together.
const SETTLE_MS = 300
const LARGE = 2000
// A session may ask 600 times a minute, unless the installation says otherwise, for everything it does. The rows on screen are asked for in requests of
// so many, one after another: together, at most 120 times a minute.
const IN_ONE = 50
const EACH_MS = 500
// How long there is at least between two times of a part, by how many pages the wiki has, and how many rows are on screen.
export const gapOf = (part: Part, pages: number, rows = 0): number => {
  if (part === 'counts') return pages <= LARGE ? 2_000 : 30_000
  return Math.max(pages <= LARGE ? 2_000 : 5_000, Math.ceil(rows / IN_ONE) * EACH_MS)
}

export type Clock = {
  now: () => number
  after: (ms: number, f: () => void) => unknown
  cancel: (t: unknown) => void
}
const real: Clock = {
  now: () => performance.now(),
  after: (ms, f) => setTimeout(f, ms),
  cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

// Each part is asked once for all that was heard since the last time, and never forgets the last thing heard.
export function pacer(o: { gap: (p: Part) => number; run: (p: Part) => void }, clock: Clock = real) {
  const last: Partial<Record<Part, number>> = {}
  const waiting: Partial<Record<Part, unknown>> = {}
  const run = (p: Part) => {
    clock.cancel(waiting[p])
    delete waiting[p]
    last[p] = clock.now()
    o.run(p)
  }
  const soon = (p: Part) => {
    if (p in waiting) return
    const next = last[p] === undefined ? 0 : (last[p] as number) + o.gap(p) - clock.now()
    waiting[p] = clock.after(Math.max(SETTLE_MS, next), () => run(p))
  }
  return {
    // A part that was not answered: it is asked again when its time comes, with nothing new heard.
    again: soon,
    // Something changed. `now`: it cannot wait (words were purged, the tab is looked at again).
    hear(now = false) {
      for (const p of PARTS) {
        if (now) run(p)
        else soon(p)
      }
    },
    stop() {
      for (const p of PARTS) {
        clock.cancel(waiting[p])
        delete waiting[p]
      }
    },
  }
}

// What is on screen now, how each is asked again (whether it was answered), and how many rows it has.
type Followed = { ask: () => Promise<boolean>; rows: () => number }
const followed: Record<Part, Set<Followed>> = { rows: new Set(), counts: new Set() }
let again: ((p: Part) => void) | null = null
export function useFollowed(
  part: Part,
  r: Resource<unknown> | undefined,
  how?: () => Promise<boolean>,
  rows = 0,
): void {
  const f = useRef({ how, rows })
  f.current = { how, rows }
  // What was there stays when it could not be asked for again, whoever asked (coming back to it, too), and nothing says that it
  // is old: so it is asked for once more, at its pace.
  const failed = r?.data.value === undefined ? undefined : r.error.value
  useEffect(() => {
    if (failed) again?.(part)
  }, [failed])
  useEffect(() => {
    if (!r) return
    const it: Followed = {
      ask: () => f.current.how?.() ?? r.reload().then(() => !r.error.value),
      rows: () => f.current.rows,
    }
    followed[part].add(it)
    return () => {
      followed[part].delete(it)
    }
  }, [part, r?.key])
}

// Goes up when the rows are asked again: the page looked at may have changed.
export const heard = signal(0)

const MATTERS = /^(wiki\.|brain\.imported$)/

export function useLibraryLive(slug: string, pages: number | undefined): void {
  const size = useRef(0)
  if (pages !== undefined) size.current = pages
  const pace = useRef<ReturnType<typeof pacer> | null>(null)
  useEffect(() => {
    const p = pacer({
      gap: (part) => gapOf(part, size.current, Math.max(0, ...[...followed[part]].map((x) => x.rows()))),
      run: (part) => {
        for (const x of followed[part])
          void x.ask().then((answered) => {
            if (!answered && here && followed[part].has(x)) p.again(part)
          })
        if (part === 'rows') heard.value += 1
      },
    })
    let here = true
    pace.current = p
    again = p.again
    // What was said while the tab was hidden may be lost.
    const seen = () => {
      if (!document.hidden) p.hear(true)
    }
    document.addEventListener('visibilitychange', seen)
    return () => {
      document.removeEventListener('visibilitychange', seen)
      here = false
      if (again === p.again) again = null
      p.stop()
    }
  }, [slug])
  useLive(slug, undefined, false, (e) => {
    if (MATTERS.test(e.kind))
      pace.current?.hear((e.target as { label?: unknown } | null | undefined)?.label === 'purge')
  })
}
