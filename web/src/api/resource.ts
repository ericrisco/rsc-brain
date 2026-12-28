// Data a screen shows, shared by key and kept as signals (plan §3.2): a screen reads `data`, `error`,
// `loading` and `stale`; a mutation calls invalidate(prefix) and every resource under that key reloads.
// An error keeps the last good data, so a failed refresh never blanks a screen.
import { type Signal, signal } from '@preact/signals'
import { ApiError } from './client.ts'

export type Resource<T> = {
  key: string
  data: Signal<T | undefined>
  error: Signal<ApiError | undefined>
  loading: Signal<boolean>
  stale: Signal<boolean>
  reload(): Promise<void>
  // Forgets what it holds and what is on its way, for a reason: it may not be seen any more.
  drop(why: ApiError): void
  // Settles when the load in flight (if any) is done.
  settled(): Promise<void>
}

const cache = new Map<string, Resource<unknown>>()

// Resources made and not yet looked at by a screen: their first load is the fresh one.
const unseen = new WeakSet<Resource<unknown>>()

// Whether a screen showing `r` should ask for it again: not the first screen to look at a resource just
// made (its own load is fresh, however fast it came back), and not while a load is on its way.
export function wantsFresh(r: Resource<unknown>): boolean {
  if (unseen.has(r)) {
    unseen.delete(r)
    return false
  }
  return !r.loading.value
}

const asApiError = (e: unknown) =>
  e instanceof ApiError
    ? e
    : new ApiError(0, 'internal', 'Something went wrong in the web.', 'Reload the page and try again.')

// After one of these nothing asked before is shown: it may be of when there was access.
const NO_ACCESS = new Set([401, 403, 404])

export function resource<T>(key: string, loader: () => Promise<T>): Resource<T> {
  const found = cache.get(key)
  if (found) return found as Resource<T>
  let inFlight: Promise<void> = Promise.resolve()
  // The number of the last one asked for, and of the newest that has come.
  let asked = 0
  let came = 0
  const r: Resource<T> = {
    key,
    data: signal<T | undefined>(undefined),
    error: signal<ApiError | undefined>(undefined),
    loading: signal(false),
    stale: signal(false),
    // Asked again while a load is on its way, each answer is shown as it comes, unless a newer one came before: one that is
    // asked for faster than it answers goes on moving. What was asked before the last may hold what there was before a
    // change, so it is still loading, and stale, until the last ends; and an error counts only from the last. Whoever waits
    // for any of them waits for the last.
    reload() {
      r.loading.value = true
      asked += 1
      const mine = asked
      inFlight = loader().then(
        (d) => {
          if (mine > came) {
            came = mine
            r.data.value = d
            r.error.value = undefined
          }
          if (mine !== asked) return inFlight
          r.stale.value = false
          r.loading.value = false
        },
        (e: unknown) => {
          if (mine !== asked) return inFlight
          const err = asApiError(e)
          // With nothing on screen, one that was asked before and is still to come is better than a failure that passes.
          if (r.data.value !== undefined || NO_ACCESS.has(err.status)) came = mine
          r.error.value = err
          r.loading.value = false
        },
      )
      return inFlight
    },
    drop(why) {
      came = asked
      r.data.value = undefined
      r.error.value = why
      r.loading.value = false
    },
    settled: () => inFlight,
  }
  cache.set(key, r as Resource<unknown>)
  unseen.add(r as Resource<unknown>)
  void r.reload()
  return r
}

// Marks every resource whose key starts with `prefix` as stale and reloads it.
export function invalidate(prefix: string): void {
  for (const [k, r] of cache) {
    if (!k.startsWith(prefix)) continue
    r.stale.value = true
    void r.reload()
  }
}

// What an event of the live feed (B5) makes stale, by its kind.
const BY_EVENT: Array<[RegExp, (brain: string) => string[]]> = [
  [/^proposal\./, (b) => [`brain:${b}:proposals`, `brain:${b}:overview`, 'brains', 'queue']],
  // A page that changed may be one an open proposal edits: its review shows the new base at once.
  // A change to the wiki may be one that is open on the screen (spec learning-memory A2).
  [
    /^wiki\./,
    (b) => [
      `brain:${b}:wiki`,
      `brain:${b}:proposals:review`,
      `brain:${b}:review`,
      `brain:${b}:overview`,
      'brains',
    ],
  ],
  [/^(entry|session)\./, (b) => [`brain:${b}:journal`, `brain:${b}:overview`]],
  // A Sleep is a session: opened or closed, the screens that tell of it change.
  [/^session\./, (b) => [`brain:${b}:sleep`]],
  // An import fills the whole brain at once: everything of it is asked again.
  [/^brain\.imported$/, (b) => [`brain:${b}`, 'brains']],
]

export function invalidateByEvent(kind: string, brain: string): void {
  for (const [re, prefixes] of BY_EVENT) if (re.test(kind)) for (const p of prefixes(brain)) invalidate(p)
}

// What there is under `prefix` may no longer be seen: nothing of it stays, and every screen that shows it says why.
export function lose(prefix: string, why: ApiError): void {
  for (const [k, r] of cache) if (k.startsWith(prefix)) r.drop(why)
}

export function forget(prefix: string): void {
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k)
}

export function resetResources(): void {
  cache.clear()
}
