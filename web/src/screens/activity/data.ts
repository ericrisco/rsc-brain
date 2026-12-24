// What the Activity page asks for and when (spec activity-live): the sums of the last 24 hours, again as soon as the
// stream says something happened. The sums are always the server's, never added up here: what is drawn is what the
// database has. A busy brain has several events a second, so they are asked for at most once in a while.
import { effect } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { resource } from '../../api/resource.ts'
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

const pulseResource = (slug: string, day?: { since: string; until: string }) =>
  resource<Pulse>(`brain:${slug}:pulse:${day?.since ?? 'now'}`, () =>
    api.call<Pulse>('pulse', { path: { slug }, query: day ?? {} }),
  )

export function usePulse(slug: string, stream: Stream | null) {
  const r = pulseResource(slug)
  useFresh(r)
  const paused = stream?.paused.value ?? false
  const state = stream?.state.value
  useEffect(() => {
    if (!stream || paused) return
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
    const tick = setInterval(() => {
      if (!document.hidden) soon()
    }, TICK_MS)
    return () => {
      stop()
      clearInterval(tick)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [stream, paused, r.key])
  // Back after a cut, a hidden tab or no connection: what was missed.
  const connected = online.value
  const was = useRef({ state, connected })
  useEffect(() => {
    const back =
      (state === 'live' && ['reconnecting', 'idle'].includes(was.current.state ?? '')) ||
      (connected && !was.current.connected)
    if (state !== 'connecting') was.current = { state, connected }
    if (back && !paused) void r.reload()
  }, [state, connected])
  return { data: r.data.value, error: r.error.value, retry: () => void r.reload() }
}

// The last day there was something, when the last 24 hours have nothing.
export function useLastDay(slug: string, now: Pulse | undefined) {
  const at = now && now.cells.length === 0 ? now.lastAt : null
  const r = at ? pulseResource(slug, dayOf(at)) : null
  const connected = online.value
  useEffect(() => {
    if (r && connected && r.error.value) void r.reload()
  }, [connected, r?.key])
  return r ? { data: r.data.value, error: r.error.value, retry: () => void r.reload() } : null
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
