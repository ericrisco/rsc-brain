// What a search and the start context order by (spec learning-memory D1):
//
//   score = relevance × age × confidence × usefulness × pinned
//
// Relevance, from 0 to 1, is about the search; the rest, about the entry or the page, whatever is asked. The numbers are
// the contract of this version (spec, «Estos valores son el contrato»).
import { ENTRY_TYPES, type EntryType } from './entries.ts'

export type Factors = {
  relevance: number | null // null: nothing was asked, so it counts as 1
  age: number
  confidence: number
  usefulness: number
  pinned: number
  capped_by?: string // the id of what brought it, which it does not go above
}

// In how many days an entry is worth half; null: it is always worth the same. Pages do not age.
export const HALF_LIFE: Readonly<Record<EntryType, number | null>> = {
  step: 7,
  attempt: 14,
  summary: 14,
  note: 30,
  learning: 90,
  decision: null,
  fact: null,
  preference: null,
  correction: null,
}
export const CONFIDENCE: Readonly<Record<EntryType, number>> = {
  decision: 1,
  fact: 1,
  preference: 1,
  learning: 1,
  correction: 1,
  note: 0.8,
  summary: 0.7,
  attempt: 0.7,
  step: 0.5,
}
export const PAGE = { seen: 1.5, unseen: 1.2 }
// A page said to be out of date goes after one in force that is as relevant (spec B3 «El orden»).
export const STALE = 1.25
export const PINNED = 1.5
export const USEFUL = { most: 2, least: 0.5 }

export type Counts = { for: number; against: number; error: number; used: number; misleading: number }

// The twin of brain_usefulness (migration 0047), which says why.
export function usefulness(c: Counts): number {
  if (c.for >= c.against) return Math.min(USEFUL.most, (2 * c.for) / (c.for + c.against))
  const wrong = c.error - 1 - c.misleading > 0 || c.misleading > c.used
  return wrong ? Math.min(1, Math.max(USEFUL.least, (2 * c.for) / (c.for + c.error))) : 1
}

// Past so many half-lives it is worth nothing next to anything else, and halving it more would end in a number that
// PostgreSQL refuses to write: an entry brought from elsewhere may be of any date.
const HALVES = 60

const usefulSql = (x: string) =>
  `public.brain_usefulness(${x}.ev_for, ${x}.ev_against, ${x}.ev_against_error, ${x}.ev_used, ${x}.ev_misleading)`
const byType = (x: string, of: (t: EntryType) => string | null, rest: string) => {
  const cases = ENTRY_TYPES.flatMap((t) => {
    const is = of(t)
    return is === null ? [] : [`WHEN '${t}' THEN ${is}`]
  })
  return `(CASE ${x}.type ${cases.join(' ')} ELSE ${rest} END)::double precision`
}

// Each factor of a row, as SQL. The age counts from when the entry began to: written, revised, or last used
// (lapse_from), as its lifetime does. `now` is a parameter.
export const entryFactors = (e: string, now: string) => {
  const days = `greatest(0, extract(epoch FROM ${now}::timestamptz - ${e}.lapse_from)) / 86400`
  const half = (t: EntryType) =>
    HALF_LIFE[t] === null ? null : `power(0.5::double precision, least(${HALVES}, ${days} / ${HALF_LIFE[t]}))`
  return {
    age: byType(e, half, '1'),
    confidence: byType(e, (t) => String(CONFIDENCE[t]), '1'),
    usefulness: usefulSql(e),
    pinned: `(CASE WHEN ${e}.pinned THEN ${PINNED} ELSE 1 END)::double precision`,
  }
}
export const SEEN = (p: string) => `${p}.revision <= ${p}.reviewed_revision`
export const pageFactors = (p: string) => ({
  age: '1::double precision',
  confidence: `(CASE WHEN ${SEEN(p)} THEN ${PAGE.seen} ELSE ${PAGE.unseen} END
                / CASE WHEN ${p}.status = 'stale' THEN ${STALE} ELSE 1 END)::double precision`,
  usefulness: usefulSql(p),
  pinned: '1::double precision',
})

// The rows worth more than the rest, as the indexes of migration 0047 have them, and how much a row can be worth: one of
// them, and one of the rest.
export const VALUED = {
  pages: (p: string) => `${p}.ev_for > ${p}.ev_against`,
  entries: (e: string) => `(${e}.ev_for > ${e}.ev_against OR ${e}.pinned)`,
}
export type Most = { plain: number; valued: number | null } // null: there is none

export const most = (table: 'pages' | 'entries', has: { valued: boolean; seen: boolean }): Most => {
  const plain = table === 'entries' ? 1 : has.seen ? PAGE.seen : PAGE.unseen
  const more = USEFUL.most * (table === 'entries' ? PINNED : 1)
  return { plain, valued: has.valued ? plain * more : null }
}

// Three or four figures are enough to read it, and to multiply it again.
export const short = (n: number) => Number(n.toPrecision(4))
