// Brains as Home and the top bar show them: the address made from a name, what waits for review, and
// when something last happened, in words.
import { locale } from '../locale.ts'
import { localizeMessage, T } from '../text.ts'

// The address (slug) the server accepts: 2 to 64 lowercase letters, digits and single hyphens.
export function slugOf(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  let out = ''
  for (const w of words) {
    const next = out ? `${out}-${w}` : w
    if (next.length > 64) {
      if (!out) out = w.slice(0, 64)
      break
    }
    out = next
  }
  return out
}

type Queues = { pendingProposals: number; pendingReview?: number }
type Waiting = { slug: string; role: string; status?: string; stats: Queues }

// What waits for me in a brain: what agents propose and what they changed already and nobody looked at. Only a curator
// decides either (specs B2 and learning-memory A2), so for anyone else nothing waits. It leads to the queue that has
// something, the proposals first: those are not in the wiki yet.
export function waitingIn(b: Waiting): { count: number; href: string } {
  const base = `/b/${encodeURIComponent(b.slug)}`
  // Nothing is decided in an archived brain.
  const mine = b.role === 'curator' && b.status !== 'archived'
  const proposals = mine ? b.stats.pendingProposals : 0
  const changes = mine ? (b.stats.pendingReview ?? 0) : 0
  return {
    count: proposals + changes,
    href: !proposals && changes ? `${base}/review-later` : `${base}/proposals`,
  }
}

// The same over all my brains: the count leads to the first one with something waiting (each card on home names its own).
export function toReview(brains: readonly Waiting[]): { count: number; href: string } {
  const mine = brains.map(waitingIn).filter((w) => w.count > 0)
  return { count: mine.reduce((n, w) => n + w.count, 0), href: mine[0]?.href ?? '/' }
}

// The figures on home across the brains in use (review R4): an archived brain counts in none of them.
type Counted = Waiting & {
  status: string
  stats: Queues & { pages: number; entries: number }
}
export function homeTotals(brains: readonly Counted[]): {
  brains: number
  pages: number
  entries: number
  review: { count: number; href: string }
} {
  const active = brains.filter((b) => b.status !== 'archived')
  return {
    brains: active.length,
    pages: active.reduce((n, b) => n + b.stats.pages, 0),
    entries: active.reduce((n, b) => n + b.stats.entries, 0),
    review: toReview(active),
  }
}

// How many of today's sessions the overview gets at most: the server's TODAY_SESSIONS
// (src/domain/overview.ts; a node test keeps them equal). At that many, there may be more.
export const TODAY_SHOWN = 20
export const todayCapped = (n: number): boolean => n >= TODAY_SHOWN

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function ago(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null
  const t = new Date(iso)
  const s = Math.max(0, (now.getTime() - t.getTime()) / 1000)
  if (locale.value === 'es') {
    const relative = new Intl.RelativeTimeFormat('es-ES', { numeric: 'auto' })
    if (s < 60) return relative.format(0, 'second')
    if (s < 3600) return relative.format(-Math.floor(s / 60), 'minute')
    if (s < 86_400) return relative.format(-Math.floor(s / 3600), 'hour')
    const days = Math.floor(s / 86_400)
    if (days < 30) return relative.format(-days, 'day')
    return T.date(iso)
  }
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  const days = Math.floor(s / 86_400)
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days} days ago`
  return `${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}`
}

// The client of a session as a person says it (overview, «Today's sessions»): a known agent by its
// name, a program by what it is, a browser as a browser — never a raw user agent.
const AGENTS: Array<[RegExp, string]> = [
  [/^rsc-brain-bridge\//i, 'the rsc-brain bridge'],
  [/claude[\s_-]?code/i, 'Claude Code'],
  [/codex/i, 'Codex'],
  [/cursor/i, 'Cursor'],
  [/gemini/i, 'Gemini CLI'],
  [/opencode/i, 'OpenCode'],
  [/windsurf/i, 'Windsurf'],
  [/rsc[\s-]?factory/i, 'RSC Factory'],
]
const PROGRAMS =
  /^(curl|wget|httpie|python|python-requests|python-urllib|aiohttp|httpx|axios|node|node-fetch|undici|go-http-client|okhttp|java|postmanruntime|insomnia|ruby|php|rust|reqwest)\b/i

export function clientLabel(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  if (v === 'web') return localizeMessage('the web')
  for (const [re, name] of AGENTS) if (re.test(v)) return localizeMessage(name)
  if (PROGRAMS.test(v)) return localizeMessage('an API client')
  if (/^mozilla\//i.test(v)) return localizeMessage('a browser')
  // "Name/1.2 (details)": the name.
  const name = (v.split('/')[0] ?? v).replace(/\s*\(.*$/, '').trim()
  return name.length > 40 ? `${name.slice(0, 39)}…` : name || null
}
