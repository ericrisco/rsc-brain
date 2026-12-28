// What the first screen draws of the brains of the fixture (spec home-brains): the same every time, each brain shaped by
// its name and its pages, on the days of the seeded data.
import type { HomeData, HomeLatest } from '../../../src/domain/home.ts'
import { randomOf, seedOf } from '../../../web/src/lib/portrait.ts'

const LAST = Date.parse('2026-10-29T10:00:00Z')
const WORDS =
  'audience product intros retention pricing onboarding support billing research roadmap brand hiring legal security data design mobile growth partners events churn content email search'.split(
    ' ',
  )
const titled = (w: string) => `${w[0]?.toUpperCase()}${w.slice(1)}`

type Row = { slug: string; role: string; status: string; stats: { pages: number; entries: number } }

export function homeData(brains: readonly Row[]): HomeData {
  return {
    brains: brains.map((b) => {
      const random = randomOf(seedOf(b.slug))
      const start = Math.floor(random() * WORDS.length)
      const wanted = Math.min(WORDS.length, b.stats.pages, 3 + Math.round(Math.sqrt(b.stats.pages) * 0.9))
      const weights = Array.from({ length: wanted }, () => 0.15 + random() ** 2)
      const whole = weights.reduce((n, w) => n + w, 0)
      let left = b.stats.pages
      const counts = weights
        .map((w) => Math.max(1, Math.floor((w / whole) * b.stats.pages)))
        .sort((x, y) => y - x)
        .map((n, i) => {
          const count = i === wanted - 1 ? Math.max(1, left) : Math.min(n, left)
          left -= count
          return count
        })
        .sort((x, y) => y - x)
      const areas = counts.map((count, i) => {
        const word = WORDS[(start + i) % WORDS.length] as string
        const current = Math.round(count * (random() < 0.7 ? 1 : random()))
        const stale = Math.round((count - current) * random())
        return { area: word, title: i % 3 ? titled(word) : null, count, current, stale }
      })
      const used = b.status !== 'archived' && b.stats.pages > 0
      return {
        slug: b.slug,
        own: b.role !== 'curator',
        week: Array.from({ length: 7 }, (_, i) => ({
          at: new Date(LAST - (6 - i) * 86_400_000).toISOString().slice(0, 10),
          uses: used ? Math.floor(random() * Math.sqrt(b.stats.pages) * 3) : 0,
        })),
        areas,
        areasLeft: { areas: 0, pages: 0 },
        between: areas.flatMap((_, a) =>
          areas.flatMap((_x, z) =>
            z > a && random() < 1.6 / areas.length ? [{ a, b: z, links: 1 + Math.floor(random() * 30) }] : [],
          ),
        ),
      }
    }),
    latest: LATEST.filter((l) => brains.some((b) => b.slug === l.brain)),
  }
}

const line = (
  brain: string,
  minutes: number,
  kind: string,
  who: string | null,
  client: string | null,
  label: string,
  to: HomeLatest['to'],
  times = 1,
): HomeLatest => ({
  brain,
  at: new Date(LAST - minutes * 60_000).toISOString(),
  kind,
  who,
  client,
  onBehalf: null,
  label,
  to,
  times,
})
const LATEST: HomeLatest[] = [
  line(
    'growth',
    12,
    'wiki.changed',
    'Eric',
    'Claude Code',
    'Direct edit: audience/retention',
    { kind: 'page', id: 'audience/retention' },
    14,
  ),
  line('support', 48, 'entry.saved', 'Ana', 'Codex', 'Refunds take two days, not five', null),
  line('growth', 95, 'proposal.submitted', 'Eric', 'Claude Code', 'The hook goes first', {
    kind: 'proposal',
    id: 'prp_growth1',
  }),
  line('growth', 180, 'session.closed', 'Ana', 'web', 'What we learnt from the July interviews', null),
  line('support', 1500, 'entry.saved', 'Ana', 'Codex', 'The invoice mail lands in spam', null, 3),
]
