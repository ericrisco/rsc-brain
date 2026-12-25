// A list that comes by pages: the first one from a shared resource (it is read again when something changes), and those
// after it kept here. The rows on screen are always one stretch of the list, with none missing between them: what came
// after a first page belongs to that one alone, and goes with it.
import { useEffect, useRef, useState } from 'preact/hooks'
import { rememberRows, rowsBefore } from '../lib/place.ts'
import type { ApiError } from './client.ts'

type Page<T> = { items: T[]; next: string | null }

// What there is after the first page `of`; `next` undefined: nothing was asked for yet, so it is the one `of` says.
type After<T> = {
  of: Page<T> | undefined
  extra: T[]
  next: string | null | undefined
  loading: boolean
  error: ApiError | null
}

export function usePages<T>(
  first: { items: T[]; next: string | null; total: number } | undefined,
  more: (next: string) => Promise<Page<T>>,
  idOf: (x: T) => string,
) {
  const of: Page<T> | undefined = first
  const [kept, setKept] = useState<After<T>>({ of, extra: [], next: undefined, loading: false, error: null })
  // What is kept for this first page; for another one (it was read again, or it is another filter), nothing.
  const own = (a: After<T>): After<T> =>
    a.of === of ? a : { of, extra: [], next: undefined, loading: false, error: null }
  const cursorOf = (a: After<T>) => (a.next === undefined ? of?.next : a.next)
  const now = own(kept)
  // The first page on screen, to know what comes too late, and the one a page is on its way for: never two at once.
  const shown = useRef(of)
  shown.current = of
  const asking = useRef<Page<T> | null>(null)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  const seen = new Set((first?.items ?? []).map(idOf))
  const items = first ? [...first.items, ...now.extra.filter((x) => !seen.has(idOf(x)))] : []
  const nextPage = cursorOf(now)
  // Going back, or a list read again while it is on the screen, shows as many as before.
  const want = useRef({ at: location.search, n: rowsBefore() })
  if (want.current.at !== location.search) want.current = { at: location.search, n: rowsBefore() }
  useEffect(() => {
    if (!first) return
    if (items.length >= want.current.n || !nextPage) {
      want.current.n = items.length
      rememberRows(items.length)
    } else if (!now.loading && !now.error) void load()
  })
  const load = async () => {
    if (!of || !nextPage || asking.current === of) return
    asking.current = of
    // Whoever asked for more has it too when the list starts again meanwhile.
    want.current.n = Math.max(want.current.n, items.length + 1)
    // Only what goes on from where the rows end is added; what is of another first page than the one on screen is dropped,
    // unless it is the one kept, which may be on screen again.
    const put = (change: (a: After<T>) => After<T>) => {
      if (!alive.current) return
      setKept((a) =>
        (a.of === of || shown.current === of) && cursorOf(own(a)) === nextPage ? change(own(a)) : a,
      )
    }
    put((a) => ({ ...a, loading: true, error: null }))
    try {
      const p = await more(nextPage)
      put((a) => ({ ...a, extra: [...a.extra, ...p.items], next: p.next, loading: false, error: null }))
    } catch (e) {
      put((a) => ({ ...a, loading: false, error: e as ApiError }))
    } finally {
      if (asking.current === of) asking.current = null
    }
  }
  return { first, items, nextPage, loading: now.loading, error: now.error, load }
}
