// Follows what waits in all the brains I curate while its list is open (spec rsc-brain-one-queue, C5). The feed says a mark
// of what waits; when it is not the one of the list on screen, the list and the numbers of the brains are asked for
// again, until they come. A hidden tab closes it. A feed that ends for a passing reason, or that the server cannot give now
// (too many are open), is opened again after a while, and the list is asked for with it, so it never stays as it was.
//
// `followWaiting` and `keepUp` are kept free of the DOM, so they are tested on their own.
import { type Signal, signal } from '@preact/signals'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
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

// `hear`: what waits now, or null while the feed is down and nobody knows. `again`: it was down a while, what is shown may
// be old. `ended`: it does not come back by itself; `reopen` tries, once something says that I may listen again.
export function followWaiting(
  deps: FeedDeps,
  on: { hear: (h: Heard | null) => void; again: () => void; ended: () => void },
): { reopen: () => void; stop: () => void } {
  let es: FeedSource | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let over = false
  let stopped = false
  // Reopened, and nothing heard since: another time it waits, so that it never goes round and round.
  let tried = false
  const close = () => {
    clearTimeout(timer)
    timer = undefined
    es?.close()
    es = null
    on.hear(null)
  }
  const later = () => {
    close()
    timer = setTimeout(() => {
      on.again()
      open()
    }, AGAIN_MS)
  }
  const open = () => {
    if (es || over || stopped || deps.doc.hidden) return
    clearTimeout(timer)
    timer = undefined
    const s = deps.open('/v1/proposals/events')
    es = s
    s.onmessage = (m) => {
      const h = parse(m.data)
      if (typeof h.mark !== 'string' || typeof h.total !== 'number') return
      tried = false
      on.hear({ mark: h.mark, total: h.total })
    }
    s.addEventListener('closed', (m) => {
      if (!forGood(m.data)) return later()
      over = true
      close()
      on.ended()
    })
    s.onerror = () => {
      // The browser comes back by itself from a cut (0, connecting), and the feed starts by saying how it is now; from a
      // refusal (2, closed) it does not.
      if (s.readyState === 2) later()
      else on.hear(null)
    }
  }
  const seen = () => (deps.doc.hidden ? close() : open())
  open()
  deps.doc.addEventListener('visibilitychange', seen)
  return {
    reopen: () => {
      if (!over || stopped) return
      over = false
      if (tried) return later()
      tried = true
      open()
    },
    stop: () => {
      stopped = true
      deps.doc.removeEventListener('visibilitychange', seen)
      close()
    },
  }
}

// How long to wait before asking again after each failure in a row, and after each answer that is not what the feed says.
export const RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const
export const CHECK_MS = [5_000, 15_000, 30_000] as const

export type Now = {
  // What the feed says now, and the same of what is on screen; null or undefined when not known.
  said: string | null
  shown: string | undefined
  loading: boolean
  // The last answer was a failure that may pass, with the one before it still on screen; or it said that the brain picked
  // is not mine, which stays so until something changes.
  failed: boolean
  refused?: boolean
}

// Keeps what is on screen up to what the feed says. The two are compared as they are, with no memory of what came before:
// while they differ, what is on screen is not trusted. A new thing heard is asked for at once. An answer that says yet
// another one is usually newer than the feed, which looks every few seconds and will say the same: it is given that time,
// and only then asked for again, waiting longer each time. What fails is asked for again too.
export function keepUp(
  ask: () => void,
  again: () => void = ask,
): {
  failures: Signal<number>
  see(now: Now): void
  stop(): void
} {
  const failures = signal(0)
  // What was heard when it was last asked for because of it, and how many answers since then said another thing.
  let askedFor: string | null = null
  let checks = 0
  let waiting: 'failure' | 'check' | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    waiting = null
  }
  const wait = (why: 'failure' | 'check', ms: readonly number[], n: number) => {
    stop()
    waiting = why
    timer = setTimeout(
      () => {
        waiting = null
        again()
      },
      ms[Math.min(n, ms.length - 1)],
    )
  }
  return {
    failures,
    stop,
    see({ said, shown, loading, failed, refused = false }) {
      // One is on its way, whoever asked for it: it tells.
      if (loading) return stop()
      if (failed) {
        if (waiting === 'failure') return
        wait('failure', RETRY_MS, failures.peek())
        failures.value = failures.peek() + 1
        return
      }
      if (waiting === 'failure') stop()
      failures.value = 0
      if (said === null || shown === undefined || said === shown) {
        askedFor = null
        checks = 0
        return stop()
      }
      if (said !== askedFor) {
        stop()
        askedFor = said
        checks = 0
        ask()
      } else if (!refused && waiting === null) {
        wait('check', CHECK_MS, checks)
        checks += 1
      }
    },
  }
}

const queueChanged = (): void => {
  invalidate('queue')
  invalidate('brains')
}

// After one of these there is nothing to ask again for: it is not mine to see.
export const NO_ACCESS: ReadonlySet<number> = new Set([401, 403, 404])
const refusal = (r: Resource<unknown>): boolean => NO_ACCESS.has(r.error.peek()?.status ?? 0)
const failing = (r: Resource<unknown>): boolean =>
  r.error.peek() !== undefined && r.data.peek() !== undefined && !refusal(r)

// `list`: the one on screen. `brains`: where the counter takes its number from, `counted`. Says whether the list goes on
// failing to come, once it failed more than once in a row. `also`: a page after the first one goes through it, for its rows
// are on screen with the others: of another moment, they do not make one list.
export function useQueueFeed<P extends { mark: string }>(
  list: Resource<P>,
  brains: Resource<unknown>,
  counted: number,
): { behind: boolean; also: (p: P) => P } {
  const [other, setOther] = useState<{ of: P; mark: string } | null>(null)
  const onScreen = useRef<Resource<unknown>>(list)
  onScreen.current = list
  const { heard, down, forList, forCounter } = useMemo(() => {
    const askBrains = () => void brains.reload()
    return {
      heard: signal<Heard | null>(null),
      down: { now: false },
      // What changed changes every list; one that did not come is asked for alone.
      forList: keepUp(queueChanged, () => {
        void onScreen.current.reload()
        askBrains()
      }),
      forCounter: keepUp(askBrains),
    }
  }, [])
  const feed = useRef<ReturnType<typeof followWaiting> | null>(null)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    feed.current = followWaiting(
      { open: (url) => new EventSource(url) as FeedSource, doc: document },
      {
        hear: (h) => {
          heard.value = h
        },
        again: () => {
          void onScreen.current.reload()
          void brains.reload()
        },
        // Who I am and what I curate are asked again: they say what this screen is now.
        ended: () => {
          down.now = true
          invalidate('me')
          queueChanged()
        },
      },
    )
    return () => {
      feed.current?.stop()
      forList.stop()
      forCounter.stop()
    }
  }, [])
  const h = heard.value
  // Read here so that each answer, good or bad, is looked at.
  void [list.loading.value, list.error.value, brains.loading.value, brains.error.value]
  // Refused, whatever it holds is of before; and while the feed speaks some brain is mine, so it is asked for again.
  const first = list.data.value
  const shown = first && other?.of === first ? `${first.mark} ${other.mark}` : first?.mark
  // The brains came and I still curate some (this screen is here): a list refused before that is asked for once more.
  const mine = brains.data.value
  useEffect(() => {
    if (!list.loading.peek() && refusal(list)) void list.reload()
  }, [mine])
  useEffect(() => {
    // Asked after the feed ended, the list came: it is mine to listen to again.
    if (down.now && !list.loading.peek() && !list.error.peek()) {
      down.now = false
      feed.current?.reopen()
    }
    forList.see({
      said: h?.mark ?? null,
      shown: refusal(list) ? '' : shown,
      loading: list.loading.peek(),
      failed: failing(list),
      refused: list.error.peek()?.status === 404,
    })
    forCounter.see({
      said: h ? String(h.total) : null,
      shown: String(counted),
      loading: brains.loading.peek(),
      failed: failing(brains),
    })
  })
  return {
    behind: forList.failures.value > 1,
    also: (p) => {
      if (first && p.mark !== first.mark) setOther({ of: first, mark: p.mark })
      return p
    },
  }
}
