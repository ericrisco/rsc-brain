// The bar across the top of every signed-in screen, on the frame's ground with the rail (no line between
// them): where the person is (the brain and its section). On a phone the rail is that bar.
import { useLocation } from 'preact-iso'
import { QUEUE } from '../lib/queue.ts'
import { T } from '../text.ts'
import type { BrainNav } from './Rail.tsx'

type Crumb = { label: string; href?: string }

// The section a path is in: the entry of the rail and, inside it, the tab.
function sectionOf(path: string, base: string): Crumb[] {
  const s = T.shell
  const rest = path.slice(base.length)
  if (rest === '' || rest === '/') return [{ label: s.overview }]
  if (rest.startsWith('/proposals')) return [{ label: s.proposals, href: `${base}/proposals` }]
  if (rest === '/wiki/decisions') return [{ label: s.decisions }]
  // A change of the wiki is in the log it is opened from.
  if (rest.startsWith('/wiki/log')) return [{ label: s.log, href: `${base}/wiki/log` }]
  if (rest.startsWith('/wiki/graph')) return [{ label: s.graph }]
  if (rest.startsWith('/wiki') || rest.startsWith('/pages/'))
    return [{ label: s.pages, href: `${base}/wiki` }]
  if (rest.startsWith('/journal')) return [{ label: s.journal, href: `${base}/journal` }]
  if (rest.startsWith('/activity')) return [{ label: s.activity }]
  if (rest.startsWith('/health')) return [{ label: s.health }]
  if (rest.startsWith('/memory')) return [{ label: s.health, href: `${base}/health` }, { label: s.memory }]
  if (rest === '/members') return [{ label: s.members }]
  if (rest.startsWith('/settings')) return [{ label: s.settings }]
  return []
}

// Where the person is. Only what the screen already shows by name: a brain that cannot be read gives none
// (it reads like one that does not exist).
export function whereOf(path: string, brain: BrainNav | null): Crumb[] {
  const s = T.shell
  if (brain) {
    const base = `/b/${encodeURIComponent(brain.slug)}`
    return [{ label: brain.name, href: base }, ...sectionOf(path, base)]
  }
  if (path === '/review') return [{ label: T.desk.title }]
  if (path === '/') return [{ label: s.allBrains }]
  if (path === '/people') return [{ label: s.people }]
  if (path === QUEUE) return [{ label: s.reviewAll }]
  if (path.startsWith('/admin')) return [{ label: s.admin }]
  if (path.startsWith('/profile')) return [{ label: s.profile }]
  if (path === '/version') return [{ label: T.version.title }]
  if (path === '/connect') return [{ label: s.connect }]
  return []
}

export function TopBar({ brain }: { brain: BrainNav | null }) {
  const { path } = useLocation()
  const where = whereOf(path, brain)
  return (
    <div class="topbar">
      <nav class="where" aria-label={T.shell.whereYouAre}>
        <ol>
          {where.map((c, k) => (
            <li key={k}>
              {c.href && k < where.length - 1 ? (
                <a href={c.href}>{c.label}</a>
              ) : (
                <span aria-current={k === where.length - 1 ? 'location' : undefined}>{c.label}</span>
              )}
            </li>
          ))}
        </ol>
      </nav>
    </div>
  )
}
