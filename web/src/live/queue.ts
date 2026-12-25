// Follows what waits in all the brains I curate while its list is open (spec rsc-brain-one-queue, C5). The feed says a mark
// of what waits; when it is not the one of the list on screen, the list and the numbers of the brains are asked for
// again, until they come. A hidden tab closes it. A feed that ends for a passing reason, or that the server cannot give now
// (too many are open), is opened again after a while, and the list is asked for with it, so it never stays as it was.
//
// `followWaiting` and `keepUp` are kept free of the DOM, so they are tested on their own.
import { type Signal, signal } from '@preact/signals'
import { useEffect, useMemo } from 'preact/hooks'
import { invalidate, type Resource } from '../api/resource.ts'
import { TERMINAL } from './stream.ts'

export const AGAIN_MS = 30_000

export type Heard = { total: number; mark: string }

export type FeedSource = {
  readonly readyState: number
  onmessage: ((m: { data: string }) => void) | null
  onerror: (() => void) | null
  addEventListener(type: 'closed', f: (m: { data: string }) => void): void
  close(): void
}
export type FeedDeps = {
  open: (url: string) => FeedSource
  doc: {
    readonly hidden: boolean
    addEventListener(type: 'visibilitychange', f: () => void): void
    removeEventListener(type: 'visibilitychange', f: () => void): void
  }
}

const parse = (data: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(data) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// Whether a "closed" is for good: the session ended, or nobody here curates any more. Any other reason passes.
export const forGood = (data: string): boolean => {
  const { reason } = parse(data)
  return typeof reason === 'string' && (TERMINAL.has(reason) || reason === 'forbidden')
}

// `hear`: what waits now. `again`: the feed was down a while, what is shown may be old. `ended`: it will not come back.
// Answers how to stop following.
export function followWaiting(
  deps: FeedDeps,
  on: { hear: (h: Heard) => void; again: () => void; ended: () => void },
): () => void {
  let es: FeedSource | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let over = false
  const close = () => {
    clearTimeout(timer)
    es?.close()
    es = null
  }
  const later = () => {
    close()
    timer = setTimeout(() => {
      on.again()
      open()
    }, AGAIN_MS)
  }
  const open = () => {
    if (es || over || deps.doc.hidden) return
    clearTimeout(timer)
    const s = deps.open('/v1/proposals/events')
    es = s
    s.onmessage = (m) => {
      const h = parse(m.data)
      if (typeof h.mark === 'string' && typeof h.total === 'number') on.hear({ mark: h.mark, total: h.total })
    }
    s.addEventListener('closed', (m) => {
      if (!forGood(m.data)) return later()
      over = true
      close()
      on.ended()
    })
    s.onerror = () => {
      // The browser comes back by itself from a cut (0, connecting); from a refusal (2, closed) it does not.
      if (s.readyState === 2) later()
    }
  }
  const seen = () => (deps.doc.hidden ? close() : open())
  open()
  deps.doc.addEventListener('visibilitychange', seen)
  return () => {
    over = true
    deps.doc.removeEventListener('visibilitychange', seen)
    close()
  }
}

// How long to wait before asking again after each failure in a row.
export const RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const

export type Now = {
  // What the feed says, and the same of what is on screen; null or undefined when not known yet.
  said: string | null
  shown: string | undefined
  loading: boolean
  // The last answer was a failure that may pass, with the one before it still on screen.
  failed: boolean
}

// Keeps what is on screen up to what the feed says. It is asked for once for each thing heard, and that counts only when
// the answer comes: what fails is asked for again, waiting longer each time. An answer that still says something else is
// newer than what was heard: it is not asked for again until something else is.
export function keepUp(ask: () => void): {
  failures: Signal<number>
  see(now: Now): void
  stop(): void
} {
  const failures = signal(0)
  let asked: string | null = null
  let answered: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  return {
    failures,
    stop,
    see({ said, shown, loading, failed }) {
      if (loading) return
      if (failed) {
        if (timer !== undefined) return
        const wait = RETRY_MS[Math.min(failures.peek(), RETRY_MS.length - 1)] as number
        failures.value = failures.peek() + 1
        timer = setTimeout(() => {
          timer = undefined
          ask()
        }, wait)
        return
      }
      stop()
      failures.value = 0
      if (asked !== null) answered = asked
      asked = null
      if (said === null || shown === undefined || said === shown || said === answered) return
      asked = said
      ask()
    },
  }
}

const queueChanged = (): void => {
  invalidate('queue')
  invalidate('brains')
}
const brainsChanged = (): void => invalidate('brains')

// After one of these there is nothing to ask again for: it is not mine to see.
export const NO_ACCESS: ReadonlySet<number> = new Set([401, 403, 404])
const failing = (r: Resource<unknown>): boolean => {
  const e = r.error.peek()
  return e !== undefined && r.data.peek() !== undefined && !NO_ACCESS.has(e.status)
}

// `list`: the one on screen. `brains`: where the counter takes its number from, `counted`. Says whether the list goes on
// failing to come, once it failed more than once in a row.
export function useQueueFeed(
  list: Resource<{ mark: string }>,
  brains: Resource<unknown>,
  counted: number,
): { behind: boolean } {
  const { heard, forList, forCounter } = useMemo(
    () => ({
      heard: signal<Heard | null>(null),
      forList: keepUp(queueChanged),
      forCounter: keepUp(brainsChanged),
    }),
    [],
  )
  useEffect(() => {
    const stop =
      typeof EventSource === 'undefined'
        ? null
        : followWaiting(
            { open: (url) => new EventSource(url) as FeedSource, doc: document },
            {
              hear: (h) => {
                heard.value = h
              },
              again: queueChanged,
              // Who I am and what I curate are asked again: they say what this screen is now.
              ended: () => {
                invalidate('me')
                queueChanged()
              },
            },
          )
    return () => {
      stop?.()
      forList.stop()
      forCounter.stop()
    }
  }, [])
  const h = heard.value
  // Read here so that each answer, good or bad, is looked at.
  void [list.loading.value, list.error.value, brains.loading.value, brains.error.value]
  const shown = list.data.value?.mark
  useEffect(() => {
    forList.see({
      said: h?.mark ?? null,
      shown,
      loading: list.loading.peek(),
      failed: failing(list),
    })
    forCounter.see({
      said: h ? String(h.total) : null,
      shown: String(counted),
      loading: brains.loading.peek(),
      failed: failing(brains),
    })
  })
  return { behind: forList.failures.value > 1 }
}
