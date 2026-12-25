// A list that comes by pages: the first one from a shared resource (it is read again when something changes), and those
// after it kept here. The rows on screen are always one stretch of the list, with none missing between them: what came
// after a first page belongs to that one alone. When the first page is read again, the rows there were stay on screen until
// there are as many of the new ones, and then change all at once: whoever reads far down keeps the place, and the focus.
//
// Which list it is, is told by the address: a filter that is not in it needs a component of its own (a key).
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { holdRow, rememberRows, rowsBefore } from '../lib/place.ts'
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
  const rows = first ? [...first.items, ...now.extra.filter((x) => !seen.has(idOf(x)))] : []
  const nextPage = cursorOf(now)
  // Going back, or a list read again while it is on the screen, shows as many as before.
  const at = location.pathname + location.search
  const want = useRef({ at, n: rowsBefore() })
  if (want.current.at !== at) want.current = { at, n: rowsBefore() }
  const enough = rows.length >= want.current.n || !nextPage
  // The last rows that were whole. They stay until the new ones are; if those fail, what came of them is shown, with why.
  const last = useRef<{ at: string; items: T[]; next: string | null | undefined } | null>(null)
  const old =
    first && !enough && !now.error && last.current?.at === at && last.current.items.length > rows.length
      ? last.current
      : null
  const items = old ? old.items : rows
  // A row that goes with the focus on it leaves it to the nearest one.
  const giveBack = holdRow()
  useLayoutEffect(giveBack)
  useEffect(() => {
    if (!first) last.current = null
    else if (enough || now.error) {
      last.current = { at, items: rows, next: nextPage }
      if (!enough) return
      want.current.n = rows.length
      rememberRows(rows.length)
    } else if (!now.loading) void ask()
  })
  // Whoever asks for more has it too when the list is being read again meanwhile.
  const load = async () => {
    want.current.n = Math.max(want.current.n, items.length + 1)
    await ask()
  }
  const ask = async () => {
    if (!of || !nextPage || asking.current === of) return
    asking.current = of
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
  return {
    first,
    items,
    nextPage: old ? old.next : nextPage,
    // Reading again what was there is nobody's wait; the rows asked for beyond it are.
    loading: old ? want.current.n > old.items.length : now.loading,
    error: now.error,
    load,
  }
}
