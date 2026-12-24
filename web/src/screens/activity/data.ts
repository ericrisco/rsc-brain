// What the Activity page asks for and when (spec activity-live): the sums of the last 24 hours, again as soon as the
// stream says something happened. The sums are always the server's, never added up here: what is drawn is what the
// database has. A busy brain has several events a second, so they are asked for at most once in a while.
import { effect } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../../api/index.ts'
import { forget, type Resource, resource, wantsFresh } from '../../api/resource.ts'
import { dayOf, type Pulse } from '../../lib/pulse.ts'
import type { LiveEvent, Stream } from '../../live/stream.ts'
import { online } from '../../session.ts'

// Between one answer and the next while events keep coming: soon enough for «under 2 seconds», and slower when the
// server takes long to add up.
export const AGAIN_MS = 1_200
// Several things done at once are asked for together.
export const TOGETHER_MS = 120
// With nothing new, time passes all the same: a quarter turns, someone stops working.
export const TICK_MS = 30_000

const DRAWN = /^(search$|read$|entry\.|wiki\.|brain\.imported$)/

// The area chosen in each one, asked for by its name: with many areas the server adds up the least busy.
const asked = new Map<string, string>()
function pulseResource(slug: string, area: string, day?: { since: string; until: string }) {
  const key = `brain:${slug}:pulse:${day?.since ?? 'now'}`
  asked.set(key, area)
  return resource<Pulse>(key, () => {
    const a = asked.get(key)
    return api.call<Pulse>('pulse', { path: { slug }, query: { ...day, ...(a ? { area: a } : {}) } })
  })
}

// What is on the screen: while paused, what there was when it was paused, whoever asks for it again (an import, a gap in
// the stream); only what the person asks for changes it (`renew`).
type Shown = { data: Pulse | undefined; error: Resource<Pulse>['error']['value'] }
function useShown(r: Resource<Pulse> | null, paused: boolean) {
  const [, again] = useState(0)
  const held = useRef<Shown & { key: string | undefined }>({
    data: undefined,
    error: undefined,
    key: undefined,
  })
  const fresh = { data: r?.data.value, error: r?.error.value, key: r?.key }
  if (!paused || !held.current.data || held.current.key !== fresh.key) held.current = fresh
  const renew = () => {
    void r?.reload().then(() => {
      held.current = { data: r.data.value, error: r.error.value, key: r.key }
      again((n) => n + 1)
    })
  }
  return { ...(held.current as Shown), renew }
}

// An area chosen from the list of all of them, or in the address, that the server had added up with others.
function useArea(area: string, data: Pulse | undefined, renew: () => void) {
  const done = useRef('')
  const hidden =
    area !== '' &&
    data?.where.some((w) => w.kind === 'rest') === true &&
    !data.where.some((w) => w.area === area)
  useEffect(() => {
    if (!area) done.current = ''
    if (!hidden || area.startsWith('~') || done.current === area) return
    done.current = area
    renew()
  }, [hidden, area])
}

const areaOf = (chosen: string) => (chosen.startsWith('~') ? '' : chosen)

export function usePulse(slug: string, stream: Stream | null, chosen: string) {
  // Whoever lost access keeps nothing of it: what there was is dropped, and asked for anew if the stream opens again.
  const closed = Boolean(stream?.closed.value)
  const r = closed ? null : pulseResource(slug, areaOf(chosen))
  useEffect(() => {
    if (closed) forget(`brain:${slug}:pulse`)
  }, [closed, slug])
  useEffect(() => {
    if (r && wantsFresh(r)) void r.reload()
  }, [r])
  const paused = stream?.paused.value ?? false
  const state = stream?.state.value
  const waited = useRef(false)
  useEffect(() => {
    if (!stream || !r) return
    if (paused) {
      waited.current = true
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let asked = 0
    let took = 0
    let heard = ''
    let first = true
    const ask = async () => {
      asked = performance.now()
      await r.reload()
      took = performance.now() - asked
    }
    const soon = () => {
      if (timer !== undefined) return
      const wait = Math.max(TOGETHER_MS, asked + Math.max(AGAIN_MS, took * 4) - performance.now())
      timer = setTimeout(() => {
        timer = undefined
        void ask()
      }, wait)
    }
    const stop = effect(() => {
      const newest = stream.events.value[0]
      const id = newest?.id ?? ''
      if (id === heard) return
      heard = id
      // The replay of the day says nothing the first answer did not count; what waited while paused does.
      if (newest && (DRAWN.test(newest.kind) || first)) soon()
      first = false
    })
    // What was held while paused, also what the list says nothing of.
    if (waited.current) soon()
    waited.current = false
    const tick = setInterval(() => {
      if (!document.hidden) soon()
    }, TICK_MS)
    return () => {
      stop()
      clearInterval(tick)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [stream, paused, r])
  // Back after a cut, a hidden tab or no connection: what was missed.
  const connected = online.value
  const was = useRef({ state, connected })
  useEffect(() => {
    const back =
      (state === 'live' && ['reconnecting', 'idle'].includes(was.current.state ?? '')) ||
      (connected && !was.current.connected)
    if (state !== 'connecting') was.current = { state, connected }
    if (back && !paused) void r?.reload()
  }, [state, connected])
  const shown = useShown(r, paused)
  useArea(areaOf(chosen), shown.data, shown.renew)
  return { data: shown.data, error: shown.error, retry: shown.renew }
}

// The last day there was something, when the last 24 hours have nothing.
export function useLastDay(slug: string, now: Pulse | undefined, chosen: string, paused: boolean) {
  const at = now && now.cells.length === 0 ? now.lastAt : null
  const r = at ? pulseResource(slug, areaOf(chosen), dayOf(at)) : null
  const connected = online.value
  useEffect(() => {
    if (r && connected && r.error.value) void r.reload()
  }, [connected, r?.key])
  const shown = useShown(r, paused)
  useArea(areaOf(chosen), shown.data, shown.renew)
  return r ? { data: shown.data, error: shown.error, retry: shown.renew } : null
}

// The events of the stream, drawn at most a few times a second: a day replayed is thousands of them, one by one.
const DRAW_MS = 120
export function useEvents(stream: Stream | null): { events: LiveEvent[]; waiting: LiveEvent[] } {
  const [held, setHeld] = useState<{ events: LiveEvent[]; waiting: LiveEvent[] }>({ events: [], waiting: [] })
  useEffect(() => {
    if (!stream) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = 0
    const draw = () => {
      timer = undefined
      last = performance.now()
      setHeld({ events: stream.events.value, waiting: stream.waiting.value })
    }
    let paused = stream.paused.value
    const stop = effect(() => {
      void stream.events.value
      void stream.waiting.value
      // What the person just asked for is not made to wait.
      if (stream.paused.value !== paused) {
        paused = stream.paused.value
        if (timer !== undefined) clearTimeout(timer)
        draw()
      } else timer ??= setTimeout(draw, Math.max(0, last + DRAW_MS - performance.now()))
    })
    return () => {
      stop()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [stream])
  return held
}
