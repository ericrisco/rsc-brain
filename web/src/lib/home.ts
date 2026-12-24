// The first screen, free of the DOM (spec home-brains): in what order the brains go, what the greeting says, how bright
// each one is, and what a person pins or closes, kept in their browser.
import { T } from '../text.ts'
import { sum } from './charts.ts'
import type { Area, Between } from './portrait.ts'

export type HomeBrain = {
  slug: string
  own: boolean
  week: { at: string; uses: number }[]
  areas: Area[]
  areasLeft: { areas: number; pages: number }
  between: Between[]
}
export type Latest = {
  brain: string
  at: string
  kind: string
  who: string | null
  client: string | null
  onBehalf: string | null
  label: string | null
  to: { kind: 'entry' | 'session' | 'proposal' | 'page'; id: string } | null
  times: number
}
export type HomeData = { brains: HomeBrain[]; latest: Latest[] }

// The server counts a run of the same change up to here (LATEST_RUN of src/domain/home.ts; a test keeps them equal).
export const RUN_SHOWN = 50
// From how many brains on they are looked for by name.
export const SEARCH_FROM = 9

export const usedIn = (h: HomeBrain): number => sum(h.week, (d) => d.uses)

// 0 asleep, 1 awake, 2 busy, 3 on fire. Where only one's own use is known, a quiet brain is not said to be asleep.
export function brightnessOf(h: HomeBrain): 0 | 1 | 2 | 3 {
  const n = usedIn(h)
  return n >= 200 ? 3 : n >= 20 ? 2 : n > 0 || h.own ? 1 : 0
}

export type Listed = {
  slug: string
  name: string
  status: string
  role: string
  stats: { pendingProposals: number; pendingReview?: number; lastActivityAt: string | null }
}
export function orderOf<B extends Listed>(brains: readonly B[], pins: readonly string[]) {
  const when = (b: B) => (b.stats.lastActivityAt ? Date.parse(b.stats.lastActivityAt) : 0)
  const sorted = [...brains].sort(
    (a, b) =>
      Number(pins.includes(b.slug)) - Number(pins.includes(a.slug)) ||
      when(b) - when(a) ||
      a.name.localeCompare(b.name),
  )
  return {
    active: sorted.filter((b) => b.status !== 'archived'),
    archived: sorted.filter((b) => b.status === 'archived'),
  }
}

const folded = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’‘]/gu, "'").toLowerCase().trim()
export const named = (name: string, q: string): boolean => folded(name).includes(folded(q))

// The lines of the brains the person still has: they may have left one since these were asked for.
export const latestIn = (latest: readonly Latest[], brains: readonly Pick<Listed, 'slug'>[]): Latest[] =>
  latest.filter((l) => brains.some((b) => b.slug === l.brain))

export type News = {
  // What waits for the person, with the way to it.
  waits: { text: string; where: string; href: string } | null
  // That nothing does, for who decides somewhere.
  calm: string | null
  // How the most used brain of today is doing; null while it is not known.
  used: string | null
}

export function newsOf(all: readonly Listed[], homes: readonly HomeBrain[] | undefined): News {
  const h = T.home
  const brains = all.filter((b) => b.status !== 'archived')
  const mine = brains.filter((b) => b.role === 'curator')
  const waiting = (of: (b: Listed) => number, say: (n: number) => string, to: string) => {
    const where = mine.filter((b) => of(b) > 0)
    const first = where[0]
    if (!first) return null
    return {
      text: say(sum(where, of)),
      where: `${h.inBrain(where.length === 1 ? first.name : h.inBrains(where.length))}.`,
      href: `/b/${encodeURIComponent(first.slug)}/${to}`,
    }
  }
  const waits =
    waiting((b) => b.stats.pendingProposals, h.waits, 'proposals') ??
    waiting((b) => b.stats.pendingReview ?? 0, h.toLookOver, 'review-later')
  let used: string | null = null
  if (homes) {
    const today = homes
      .flatMap((x) => {
        const b = brains.find((y) => y.slug === x.slug)
        return b ? [{ name: b.name, own: x.own, n: x.week.at(-1)?.uses ?? 0 }] : []
      })
      // Where everyone's use is known, before one's own alone.
      .sort((a, b) => Number(b.n > 0) - Number(a.n > 0) || Number(a.own) - Number(b.own) || b.n - a.n)
    const top = today[0]
    if (top)
      used = top.n
        ? (top.own ? h.youToday : h.usedToday)(top.name, top.n)
        : // Where only one's own is known, that others made none is not.
          today.some((x) => x.own)
          ? h.noneTodayByYou
          : h.noneToday
  }
  return { waits, calm: !waits && mine.length ? h.nothingWaits : null, used }
}

// What a person keeps of this screen, in this browser and under their account.
export type Kept = { pins: string[]; inviteClosed: boolean }
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void }
const keyOf = (account: string) => `rscb.home.${account}`

export function browserStore(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readKept(store: Store | null, account: string): Kept {
  try {
    const v = JSON.parse(store?.getItem(keyOf(account)) ?? '{}') as Partial<Kept> | null
    return {
      pins: Array.isArray(v?.pins) ? v.pins.filter((p) => typeof p === 'string') : [],
      inviteClosed: v?.inviteClosed === true,
    }
  } catch {
    return { pins: [], inviteClosed: false }
  }
}

export function keep(store: Store | null, account: string, k: Kept): void {
  try {
    store?.setItem(keyOf(account), JSON.stringify(k))
  } catch {
    // It holds for this visit.
  }
}
