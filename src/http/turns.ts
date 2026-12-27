// The searches one caller runs at once: four; the rest wait their turn, in the order they came. The pool has ten
// connections for everybody, and the longest searches of a large brain take most of a second: sixty at once from one
// key left everybody else without an answer until they ended. In the memory of this process, as the rate limit is.
// All that a Sleep asks for goes with them, and undoing a change: undoing a Sleep takes seconds, and they wait for it.
//
// Whoever waits holds no connection. A place is given back however its search ends; when its client leaves, once the
// search ends, since the database works on it until then.
import type { Principal } from '../auth/principal.ts'
import { AppError } from '../core/errors.ts'
import { busy, CONNECTION_WAIT_MS } from '../db/db.ts'
import type { Req } from './router.ts'

export const SEARCHES_AT_ONCE = 4

export type SearchTurns = {
  run<T>(caller: string, client: AbortSignal, work: () => Promise<T>): Promise<T>
  // How many callers have something running (the tests: nobody stays here for ever).
  callers(): number
}

// Who counts as one: a key; a person in the web, whatever the sessions; a connected app, whatever the keys it renews;
// and, for a service that works for many, each person it works for, over all the short keys of its main key. So opening
// more short keys gives no more turns, and the work for one person does not hold up the work for another.
export function callerOf(who: Principal): string {
  const c = who.credential
  if (c.kind === 'web') return `person:${who.accountId}`
  if (c.grantId) return `app:${c.grantId}`
  const key = `key:${c.parentId ?? c.id}`
  return c.onBehalfId ? `${key}:${c.onBehalfId}` : key
}

// What a request searches, in its caller's turn.
export const inTurn = <T>(r: Req, work: () => Promise<T>): Promise<T> =>
  r.searches.run(callerOf(r.who), r.signal, work)

// Nobody reads it: its client has gone.
const gone = () =>
  new AppError(400, 'invalid_request', 'The client left before its search began.', 'Search again.')

export function searchTurns(o: { atOnce?: number; waitMs?: number } = {}): SearchTurns {
  const atOnce = o.atOnce ?? SEARCHES_AT_ONCE
  const waitMs = o.waitMs ?? CONNECTION_WAIT_MS
  const lines = new Map<string, { running: number; waiting: Set<() => void> }>()

  // Settles when the turn comes: whoever ends hands its place over, so nobody who comes later takes it first.
  const turn = (waiting: Set<() => void>, client: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const out = () => {
        waiting.delete(go)
        clearTimeout(timer)
        client.removeEventListener('abort', left)
      }
      const go = () => {
        out()
        resolve()
      }
      const left = () => {
        out()
        reject(gone())
      }
      const timer = setTimeout(() => {
        out()
        reject(
          busy(
            new Error('too many searches of one caller'),
            `${atOnce} long requests of yours are running and this one waited too long for its turn; nothing was done.`,
          ),
        )
      }, waitMs)
      client.addEventListener('abort', left, { once: true })
      waiting.add(go)
    })

  return {
    callers: () => lines.size,
    async run(caller, client, work) {
      if (client.aborted) throw gone()
      const line = lines.get(caller) ?? { running: 0, waiting: new Set() }
      lines.set(caller, line)
      if (line.running < atOnce) line.running += 1
      else await turn(line.waiting, client)
      try {
        return await work()
      } finally {
        const [next] = line.waiting
        if (next) next()
        else {
          line.running -= 1
          if (line.running === 0) lines.delete(caller)
        }
      }
    },
  }
}
