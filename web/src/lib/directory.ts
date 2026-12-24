import { signal } from '@preact/signals'
import type { BrainRow } from '../screens/Home.tsx'

// A stable color helps distinguish brains without relying on color alone.
export function brainTone(slug: string): number {
  let hash = 0
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 8
}

export function waiting(b: BrainRow) {
  return b.role === 'curator' && b.status !== 'archived'
    ? b.stats.pendingProposals + (b.stats.pendingReview ?? 0)
    : 0
}
export const matches = (value: string, term: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .includes(term.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())

// Keep shortcuts local. Only display slugs still returned by the current account's directory.
export const pins = signal<{ account: string; stars: string[]; recent: string[] }>({
  account: '',
  stars: [],
  recent: [],
})
const key = (account: string) => `rscb.directory.${account}`
export function visit(account: string, slug?: string) {
  if (pins.peek().account !== account) {
    const read = (field: string) => {
      try {
        const a = JSON.parse(localStorage.getItem(key(account)) ?? '{}')[field]
        if (Array.isArray(a)) return a.filter((s): s is string => typeof s === 'string')
      } catch {}
      return []
    }
    pins.value = { account, stars: read('stars'), recent: read('recent') }
  }
  const p = pins.peek()
  if (slug && p.recent[0] !== slug)
    save({ ...p, recent: [slug, ...p.recent.filter((s) => s !== slug)].slice(0, 5) })
}
function save(next: typeof pins.value) {
  pins.value = next
  try {
    localStorage.setItem(key(next.account), JSON.stringify(next))
  } catch {
    /* Session-only when storage is disabled. */
  }
}
export function toggleStar(slug: string) {
  const p = pins.value
  save({ ...p, stars: p.stars.includes(slug) ? p.stars.filter((s) => s !== slug) : [slug, ...p.stars] })
}
