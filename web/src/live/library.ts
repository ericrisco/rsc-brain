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
// How long there is at least between two times of a part, by how many pages the wiki has.
export const gapOf = (part: Part, pages: number): number =>
  pages <= LARGE ? 2_000 : part === 'rows' ? 5_000 : 30_000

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
  return {
    // Something changed. `now`: it cannot wait (words were purged, the tab is looked at again).
    hear(now = false) {
      for (const p of PARTS) {
        if (now) run(p)
        else if (!(p in waiting)) {
          const next = last[p] === undefined ? 0 : (last[p] as number) + o.gap(p) - clock.now()
          waiting[p] = clock.after(Math.max(SETTLE_MS, next), () => run(p))
        }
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

// What is on screen now, and how each is asked again.
const followed: Record<Part, Set<() => void>> = { rows: new Set(), counts: new Set() }
export function useFollowed(part: Part, r: Resource<unknown> | undefined, again?: () => void): void {
  const f = useRef(again)
  f.current = again
  useEffect(() => {
    if (!r) return
    const ask = () => (f.current ? f.current() : void r.reload())
    followed[part].add(ask)
    return () => {
      followed[part].delete(ask)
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
      gap: (part) => gapOf(part, size.current),
      run: (part) => {
        for (const ask of followed[part]) ask()
        if (part === 'rows') heard.value += 1
      },
    })
    pace.current = p
    // What was said while the tab was hidden may be lost.
    const seen = () => {
      if (!document.hidden) p.hear(true)
    }
    document.addEventListener('visibilitychange', seen)
    return () => {
      document.removeEventListener('visibilitychange', seen)
      p.stop()
    }
  }, [slug])
  useLive(slug, undefined, false, (e) => {
    if (MATTERS.test(e.kind))
      pace.current?.hear((e.target as { label?: unknown } | null | undefined)?.label === 'purge')
  })
}
