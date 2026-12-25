// The health of a wiki in a person's words (spec B6 «Health», B2 «Salud de la wiki»; T038;
// rsc-brain-health-for-agents): the kinds of problem in the order that matters most, each problem with the pages where it
// is fixed, what tells two titles apart, and the instruction «ask an agent» copies, which names the tools and the brain.
import { T } from '../text.ts'
import { isAddress, pageHref } from './markdown.ts'
import { wordDiff } from './wiki.ts'

// `undone`: a person undid what an agent had done about it.
type Undone = { by: string; at: string; comment: string }
type Extra = { area?: string | null; waits?: true; undone?: Undone }
type Ref = { address: string; title?: string } & Extra
type Pair = {
  a: string
  aTitle?: string
  aArea?: string | null
  b: string
  bTitle?: string
  bArea?: string | null
  waits?: true
  undone?: Undone
}
export type Mark = {
  kind: SectionId
  address: string
  title: string
  area: string | null
  other: string | null
  otherTitle: string | null
  otherArea: string | null
  by: string
  keyName: string | null
  at: string
  reason: string
}
// A mark that went: who took it off, when and why.
export type Ended = Mark & { why: string; endedBy: string | null; endedKey: string | null; endedAt: string }
export type Lists = {
  orphans: Ref[]
  broken: ({ from: string; fromTitle?: string; to: string } & Extra)[]
  conflicts: Pair[]
  stale: (Ref & { updatedAt: string; newEntries: number; lastEntryAt?: string })[]
  unavailableSources: (Ref & { entryId: string; state: 'forgotten' | 'purged' })[]
  long: (Ref & { chars: number })[]
  similarTitles: Pair[]
}
export type Health = Lists & {
  checkedAt: string
  counts: Record<SectionId, number>
  longChars: number
  // How many of each kind wait for a person; for who may change the wiki.
  waiting?: Partial<Record<SectionId, number>>
  // What somebody said is fine as it is: not problems, kept in a list of their own. Not for a reader.
  marked?: { count: number; counts: Record<SectionId, number>; items: Mark[] }
  // The last marks that went. Not for a reader.
  ended?: Ended[]
  maintenance: {
    suggested: boolean
    lastAt: string | null
    last: {
      at: string
      by: string
      keyName: string | null
      summary: string
      pages: string[]
      pageCount: number
    } | null
    pending: boolean
    // An agent that looked and left the rest for a person. Not for a reader.
    looked?: { at: string; by: string; keyName: string | null; note: string; left: number } | null
  }
}

export const HEALTH_SECTIONS = [
  'broken',
  'conflicts',
  'orphans',
  'stale',
  'unavailableSources',
  'long',
  'similarTitles',
] as const
export type SectionId = (typeof HEALTH_SECTIONS)[number]
export type OpenId = SectionId | 'marked'

export const totalProblems = (h: Pick<Health, 'counts'>) =>
  HEALTH_SECTIONS.reduce((n, s) => n + h.counts[s], 0)

// Who fixes what: an agent alone (what the server calls safe), an agent that reads the pages and judges, or a person (a
// protected page, or one a change waits on).
export type Lane = 'alone' | 'reads' | 'person'
const ALONE: readonly SectionId[] = ['broken', 'orphans', 'stale', 'unavailableSources']
export const laneOf = (kind: SectionId): Lane => (ALONE.includes(kind) ? 'alone' : 'reads')

// How many problems are for each, and of which kinds; the ones with none are left out.
export function lanesOf(h: Pick<Health, 'counts' | 'waiting'>) {
  const waits = (kind: SectionId) => h.waiting?.[kind] ?? 0
  return (['alone', 'reads', 'person'] as const)
    .map((lane) => {
      const kinds = HEALTH_SECTIONS.map((kind) => ({
        kind,
        count: lane === 'person' ? waits(kind) : laneOf(kind) === lane ? h.counts[kind] - waits(kind) : 0,
      })).filter((x) => x.count > 0)
      return { lane, count: kinds.reduce((n, x) => n + x.count, 0), kinds }
    })
    .filter((x) => x.count > 0)
}

// The kind a link opens: /b/:brain/health#health-long. Null for anything else.
export function openOf(hash: string): OpenId | null {
  const id = /^#health-(\w+)$/.exec(hash)?.[1]
  return [...HEALTH_SECTIONS, 'marked' as const].find((s) => s === id) ?? null
}

// A page of a problem: its title in one line, what it belongs to under it, and its address for whoever wants it.
export type ProblemPage = {
  title: string
  whole: string
  under: string | null
  address: string
  href: string
}
export type Problem = {
  key: string
  kind: SectionId
  pages: ProblemPage[]
  // As the server names it, to mark it as fine.
  item: { address: string; other?: string }
  waits: boolean
  undone: Undone | null
  text: string | null
  // Where to read more: the entries written since, or the entry that is gone.
  more: { label: string; href: string } | null
  chars: number | null
}

const entryHref = (slug: string, id: string) =>
  `/b/${encodeURIComponent(slug)}/journal/entries/${encodeURIComponent(id)}`
export const aboutHref = (slug: string, address: string, since: string) =>
  `/b/${encodeURIComponent(slug)}/journal/about?${new URLSearchParams({ address, since }).toString()}`

const bare = (s: string) => s.replace(/…$/, '').trim().toLowerCase()

// A title often ends with what the page belongs to («Article 72. … · Llei 35/2018…»): that goes under it, in full when
// the page it hangs from says it. Without either, the first part of its address.
export function titleParts(title: string, area: string | null | undefined, address: string) {
  const cut = title.indexOf(' · ')
  const tail = cut > 0 ? title.slice(cut + 3).trim() : ''
  const same = tail && area && (bare(area).startsWith(bare(tail)) || bare(tail).startsWith(bare(area)))
  if (tail && (!area || same)) return { title: title.slice(0, cut).trim(), under: area || tail }
  if (area) return { title, under: area }
  return { title, under: address.includes('/') ? (address.split('/')[0] as string) : null }
}

function page(slug: string, address: string, title?: string, area?: string | null): ProblemPage {
  const whole = title?.trim() || address
  return { ...titleParts(whole, area, address), whole, address, href: pageHref(slug, address) }
}

// The problems of one kind, ready to show.
export function problemsOf(slug: string, kind: SectionId, h: Partial<Lists>): Problem[] {
  const t = T.health
  const one = (
    x: Extra,
    pages: ProblemPage[],
    o: Partial<Pick<Problem, 'text' | 'more' | 'chars'>> & { other?: string } = {},
  ): Problem => {
    const address = pages[0]?.address ?? ''
    return {
      key: `${kind}|${address}|${o.other ?? ''}`,
      kind,
      pages,
      item: { address, ...(o.other === undefined ? {} : { other: o.other }) },
      waits: x.waits === true,
      undone: x.undone ?? null,
      text: o.text ?? null,
      more: o.more ?? null,
      chars: o.chars ?? null,
    }
  }
  const ref = (x: Ref) => [page(slug, x.address, x.title, x.area)]
  const two = (x: Pair) =>
    one(x, [page(slug, x.a, x.aTitle, x.aArea), page(slug, x.b, x.bTitle, x.bArea)], { other: x.b })
  switch (kind) {
    case 'broken':
      return (h.broken ?? []).map((x) =>
        one(x, [page(slug, x.from, x.fromTitle, x.area)], { other: x.to, text: t.brokenText(x.to) }),
      )
    case 'conflicts':
      return (h.conflicts ?? []).map(two)
    case 'orphans':
      return (h.orphans ?? []).map((x) => one(x, ref(x)))
    case 'stale':
      return (h.stale ?? []).map((x) =>
        one(x, ref(x), {
          text: t.staleText(T.date(x.updatedAt)),
          more: { label: t.staleMore(x.newEntries), href: aboutHref(slug, x.address, x.updatedAt) },
        }),
      )
    case 'unavailableSources':
      return (h.unavailableSources ?? []).map((x) =>
        one(x, ref(x), {
          other: x.entryId,
          text: t.sourceText(x.state),
          // A purged entry is gone: only the page that cites it opens.
          more: x.state === 'purged' ? null : { label: t.entry, href: entryHref(slug, x.entryId) },
        }),
      )
    case 'long':
      return (h.long ?? []).map((x) => one(x, ref(x), { chars: x.chars }))
    case 'similarTitles':
      return (h.similarTitles ?? []).map(two)
  }
}

// What is marked as fine, its pages as in the lists.
export const markPages = (slug: string, m: Mark): ProblemPage[] => [
  page(slug, m.address, m.title, m.area),
  ...(m.otherTitle !== null && m.other !== null ? [page(slug, m.other, m.otherTitle, m.otherArea)] : []),
]

export type Piece = { text: string; changed: boolean }
const RUN = 56
const KEPT = 24

// Two titles almost the same, each in pieces, with what only it says marked. A long stretch both share is cut in the
// middle when it would push what changes after it out of sight; what follows the last change is left to the line.
export function apart(a: string, b: string): [Piece[], Piece[]] {
  const words = wordDiff(a, b)
  const side = (own: 'removed' | 'added'): Piece[] => {
    const mine = words.filter((w) => w.kind === 'same' || w.kind === own)
    return mine.map(({ kind, text }, i) => ({
      changed: kind !== 'same',
      text:
        kind === 'same' && i < mine.length - 1 && text.length > RUN
          ? `${text.slice(0, KEPT).trimEnd()}… ${text.slice(-KEPT).trimStart()}`
          : text,
    }))
  }
  return [side('removed'), side('added')]
}

// One line for the agent about one problem: addresses (checked to be addresses) and a short hint, never a title or any
// other free text, which an agent might read as instructions.
function hint(p: Problem): string | null {
  const t = T.health.hint
  const [a = '', b = ''] = p.pages.map((x) => x.address)
  if (!isAddress(a) || (p.pages.length > 1 && !isAddress(b))) return null
  switch (p.kind) {
    case 'broken':
      return isAddress(p.item.other ?? '') ? t.broken(a, p.item.other ?? '') : null
    case 'conflicts':
      return t.conflicts(a, b)
    case 'similarTitles':
      return t.similarTitles(a, b)
    case 'long':
      return t.long(a, p.chars ?? 0)
    default:
      return t[p.kind](a)
  }
}

// The instruction to paste into an agent: the tool that says what to do, what to fix, in which brain, and a reminder
// that what the pages say is data. `what`: everything, a kind with how many there are, or one problem.
export function askAgent(slug: string, what: 'all' | { kind: SectionId; count: number } | Problem): string {
  const t = T.health
  // A brain's name in the instruction is its slug, an address-like word; anything else is left out.
  const brain = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? slug : 'this brain'
  if (what === 'all') return `${t.askEverything(brain)}\n${t.askData}`
  const [one, many] = t.askWhat[what.kind] ?? ['the problem', 'problems']
  if ('count' in what)
    return `${t.askKind(brain, what.count === 1 ? one : `the ${what.count} ${many}`, what.kind)}\n${t.askData}`
  const line = hint(what)
  return [t.askKind(brain, one, what.kind), ...(line ? [`- ${line}`] : []), t.askData].join('\n')
}
