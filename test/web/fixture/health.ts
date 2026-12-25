// The health of a wiki in the fixture (spec B2, and rsc-brain-health-for-agents): the first brain (and Support, where Ana
// reads) has something of each common kind; "much-data" is the wiki of the laws of a country, with 217 long pages and
// 222 pairs of laws with almost the same title; "empty" has nothing to fix, and two things marked as fine. What is marked as fine is kept, by scenario.
import { HEALTH_KINDS, type HealthKind, TODO_NOTE, todoOf } from '../../../src/domain/wiki/health-todo.ts'

type Row = Record<string, unknown>
export type FineMark = { keyName?: string; by: string; at: string; reason: string }
// "kind|address|other" → who, when and why.
export type FineMarks = Map<string, FineMark>
type Lists = Record<HealthKind, Row[]>

const pair = (a: string, aTitle: string, b: string, bTitle: string, areas: [string?, string?] = []) => ({
  a,
  aTitle,
  aArea: areas[0] ?? null,
  b,
  bTitle,
  bArea: areas[1] ?? null,
})

const FEW: Lists = {
  broken: [
    { from: 'audience/retention', fromTitle: 'Retention', area: null, to: 'drafts/hooks-that-work' },
    { from: 'audience/intros', fromTitle: 'Writing intros', area: null, to: 'audience/hook-length' },
    { from: 'product/pricing', fromTitle: 'Pricing', area: null, to: 'product/plans' },
  ],
  conflicts: [
    pair('audience/intros', 'Writing intros', 'audience/old-intros', 'Old intros'),
    // Pricing is a page a curator protected.
    {
      ...pair('audience/retention', 'Retention', 'product/pricing', 'Pricing'),
      waits: true,
      undone: { by: 'Eric', at: '2026-10-27T09:00:00.000Z', comment: 'They are two offers.' },
    },
  ],
  orphans: [
    { address: 'misc/naming', title: 'Naming videos', area: null },
    { address: 'misc/thumbnails', title: 'Thumbnails', area: null },
    { address: 'misc/shorts', title: 'Shorts', area: null },
    { address: 'misc/music', title: 'Music', area: null },
  ],
  stale: [
    {
      address: 'audience/retention',
      title: 'Retention',
      area: null,
      updatedAt: '2026-06-01T10:00:00.000Z',
      newEntries: 4,
      lastEntryAt: '2026-10-28T09:00:00.000Z',
    },
  ],
  unavailableSources: [],
  long: [],
  similarTitles: [
    pair('audience/intros', 'Writing intros', 'audience/old-intros', 'Old intros'),
    // A templated wiki: long titles almost the same, which wrap on a phone (axe target-size at 375 px).
    pair(
      'reports/weekly-retention-report-for-the-onboarding-funnel-2026-w43',
      'Weekly retention report for the onboarding funnel, week 43 of 2026',
      'reports/weekly-retention-report-for-the-onboarding-funnel-2026-w44',
      'Weekly retention report for the onboarding funnel, week 44 of 2026',
    ),
    pair(
      'reports/monthly-retention-report-for-the-support-channel-2026-10',
      'Monthly retention report for the support channel, October 2026',
      'reports/monthly-retention-report-for-the-support-channel-2026-09',
      'Monthly retention report for the support channel, September 2026',
    ),
  ],
}

// Titles as the laws have them: long, alike at the start, and different in a number or a date.
const LAWS = [
  'Reglament de desenvolupament de la Llei 35/2018, del 20 de desembre, de solvència, liquiditat i supervisió prudencial d’entitats bancàries i empreses d’inversió',
  'Edicte del 12-3-2025 pel qual s’ordena la publicació del Decret 90/2025 del 12-3-2025, de modificació del Reglament de desenvolupament de la Llei 35/2018',
  'Llei 17/2019, del 15 de febrer, de modificació de la Llei 8/2013, del 9 de maig, sobre els requisits organitzatius i les condicions de funcionament de les entitats operatives del sistema financer',
  'Correcció d’errata, de l’1 de desembre del 2021, per la qual s’han constatat algunes errades en el Decret 102/2021, del 31 de març del 2021',
  'Llei 5/2014, del 24 d’abril, d’implementació dels acords d’intercanvi d’informació en matèria fiscal',
]
const PARTS = [
  'Addició d’una secció primera bis, relativa al mètode estàndard alternatiu, al capítol cinquè del títol IV',
  'Addició d’un capítol quart, relatiu a la ràtio de finançament estable net, al títol VI',
  'Modificació del capítol quart, sobre els requisits d’informació als clients',
  'Modificació dels articles 172 a 180, sobre els models interns',
  'Règim sancionador',
]
const at = <T>(list: readonly T[], i: number) => list[i % list.length] as T

const LAWS_OF_A_COUNTRY: Lists = {
  ...FEW,
  broken: [],
  conflicts: [],
  orphans: [],
  stale: [],
  long: Array.from({ length: 217 }, (_, i) => {
    const law = at(LAWS, i)
    const whole = i % 9 === 0
    const code = `r2025${String(100 + (i % 5))}${'abc'[i % 3]}`
    return {
      address: whole ? `${code}-${i}` : `${code}/art-${72 + i}`,
      title: whole ? law : `Article ${72 + i}. ${at(PARTS, i)} · ${law.slice(0, 60)}…`,
      area: whole ? null : law,
      chars: 67_144 - i * 211,
    }
  }),
  similarTitles: Array.from({ length: 222 }, (_, i) => {
    const n = 2 + i
    const y = 2008 + (i % 14)
    return i % 3 === 0
      ? pair(
          `l${y}0${n}/disposicio-final`,
          'Disposició final. Entrada en vigor',
          `l${y + 1}0${n}/disposicio-final`,
          'Disposició final. Entrada en vigor',
          [
            `Llei ${n}/${y}, del 9 de maig, qualificada de modificació del Codi penal`,
            `Llei ${n}/${y + 1}, del 21 de febrer, qualificada de modificació del Codi penal`,
          ],
        )
      : pair(
          `l${y}0${n}`,
          `Llei ${n}/${y}, del 9 de maig, sobre els requisits organitzatius i les condicions de funcionament de les entitats operatives del sistema financer, la protecció de l’inversor i l’abús de mercat`,
          `l${y}0${n}-b`,
          `Llei ${n + 1}/${y}, del 9 de maig, sobre els requisits organitzatius i les condicions de funcionament de les entitats operatives del sistema financer, la protecció de l’inversor i l’abús de mercat`,
        )
  }),
}

// With nothing left to fix: what there was is marked as fine.
const SETTLED: Lists = {
  ...(Object.fromEntries(HEALTH_KINDS.map((k) => [k, []])) as unknown as Lists),
  conflicts: [pair('papers/awq', 'AWQ', 'papers/gptq', 'GPTQ')],
  long: [{ address: 'rules/fees', title: 'Rules of the fees', area: null, chars: 31_400 }],
}
const SETTLED_MARKS: FineMarks = new Map([
  [
    'conflicts|papers/awq|papers/gptq',
    { by: 'Eric', at: '2026-10-21T09:00:00.000Z', reason: 'Two papers that disagree on purpose.' },
  ],
  [
    'long|rules/fees|',
    {
      by: 'Ana',
      keyName: 'Claude Code',
      at: '2026-10-20T09:00:00.000Z',
      reason: 'It is the whole regulation.',
    },
  ],
])

const NONE = Object.fromEntries(HEALTH_KINDS.map((k) => [k, []])) as unknown as Lists

// The two halves of a problem, as the marks name it.
const halves = (kind: HealthKind, r: Row): { address: string; other: string | null } =>
  kind === 'broken'
    ? { address: String(r.from), other: String(r.to) }
    : kind === 'conflicts' || kind === 'similarTitles'
      ? { address: String(r.a), other: String(r.b) }
      : { address: String(r.address), other: kind === 'unavailableSources' ? String(r.entryId) : null }
export const fineKey = (kind: string, address: string, other?: string | null) =>
  `${kind}|${address}|${other ?? ''}`

const listsOf = (slug: string, st: string | undefined): Lists =>
  slug !== 'growth' && slug !== 'support'
    ? NONE
    : st === 'empty'
      ? SETTLED
      : st === 'much-data'
        ? LAWS_OF_A_COUNTRY
        : FEW

// Two marks that went: one a person took off, one that went with its link.
const ENDED = [
  {
    kind: 'long',
    address: 'r2025100/art-73',
    title: 'Article 73. Addició d’un capítol quart',
    area: null,
    other: null,
    otherTitle: null,
    otherArea: null,
    by: 'Ana',
    keyName: 'Claude Code',
    at: '2026-10-20T09:00:00.000Z',
    reason: 'It is one article.',
    why: 'unmarked',
    endedBy: 'Eric',
    endedKey: null,
    endedAt: '2026-10-22T09:00:00.000Z',
  },
  {
    kind: 'conflicts',
    address: 'l2008002',
    title: 'Llei 2/2008',
    area: null,
    other: 'l2009002',
    otherTitle: 'Llei 2/2009',
    otherArea: null,
    by: 'Eric',
    keyName: null,
    at: '2026-10-18T09:00:00.000Z',
    reason: 'The second one amends the first.',
    why: 'link',
    endedBy: 'Eric',
    endedKey: null,
    endedAt: '2026-10-19T09:00:00.000Z',
  },
]

export function healthOf(
  slug: string,
  st: string | undefined,
  marks: FineMarks,
  who: { role: string; archived: boolean },
  query: URLSearchParams = new URLSearchParams(),
) {
  const lists = listsOf(slug, st)
  const limit = query.get('limit') ? Number(query.get('limit')) : Number.POSITIVE_INFINITY
  const offset = Number(query.get('offset') ?? 0)
  const only = query.get('kind')
  const writes = !who.archived && who.role !== 'reader'
  const cut = <T>(kind: string, list: T[]): T[] =>
    only && only !== kind ? [] : list.slice(offset, offset + limit)
  const counts = {} as Record<HealthKind, number>
  const left = {} as Record<HealthKind, number>
  const waiting: Partial<Record<HealthKind, number>> = {}
  const canDo = {} as Record<HealthKind, number>
  const shown = {} as Lists
  const fine: Row[] = []
  const fineCounts = {} as Record<HealthKind, number>
  let debates: Row[] = []
  for (const kind of HEALTH_KINDS) {
    const markOf = (r: Row) => {
      const h = halves(kind, r)
      if (lists === SETTLED) return SETTLED_MARKS.get(fineKey(kind, h.address, h.other))
      return (
        marks.get(fineKey(kind, h.address, h.other)) ?? marks.get(fineKey(kind, h.other ?? '', h.address))
      )
    }
    const open = lists[kind].filter((r) => !markOf(r))
    counts[kind] = open.length
    const held = open.filter((x) => x.waits).length
    if (held > 0) waiting[kind] = held
    canDo[kind] = open.length - held
    // What waits is told only to who may change the wiki.
    const told = writes ? open : open.map(({ waits: _, undone: __, ...x }) => x)
    shown[kind] = cut(kind, told)
    left[kind] = Math.max(0, open.length - offset - shown[kind].length)
    const done = lists[kind].filter(markOf)
    if (kind === 'conflicts') debates = done
    fineCounts[kind] = done.length
    for (const r of done)
      fine.push({
        kind,
        ...halves(kind, r),
        title: r.aTitle ?? r.fromTitle ?? r.title,
        area: r.aArea ?? r.area ?? null,
        otherTitle: r.bTitle ?? null,
        otherArea: r.bArea ?? null,
        keyName: null,
        ...markOf(r),
      })
  }
  const total = Object.values(counts).reduce((x, y) => x + y, 0)
  const lastAt = lists === FEW ? null : '2026-10-28T18:00:00.000Z'
  return {
    checkedAt: new Date().toISOString(),
    ...shown,
    debates,
    counts,
    left,
    longChars: 20_000,
    ...(writes ? { todo: todoOf(canDo, false), todoNote: TODO_NOTE, waiting } : {}),
    ...(who.role === 'reader'
      ? {}
      : {
          marked: { count: fine.length, counts: fineCounts, items: cut('marked', fine) },
          ended: lists === LAWS_OF_A_COUNTRY && !only ? ENDED : [],
        }),
    maintenance: {
      suggested: lists === FEW && total > 0,
      lastAt,
      last: lastAt
        ? {
            at: lastAt,
            by: 'Ana',
            keyName: 'Claude Code',
            summary: 'Written directly by Claude Code: Link the pages that were loose',
            pages: ['audience/retention', 'misc/naming', 'misc/shorts'],
            pageCount: 7,
          }
        : null,
      pending: false,
      ...(writes
        ? {
            looked:
              lists === LAWS_OF_A_COUNTRY
                ? {
                    at: '2026-10-28T18:05:00.000Z',
                    by: 'Ana',
                    keyName: 'Claude Code',
                    note: 'They are laws: long because they are long, and different though their titles are alike.',
                    left: 439,
                  }
                : null,
          }
        : {}),
      approvalsSince: 3,
      every: 20,
    },
  }
}

// «Fine as it is»: the same refusals the web can meet, and how many changed.
export function markFine(
  slug: string,
  st: string | undefined,
  marks: FineMarks,
  mark: FineMark,
  body: unknown,
): { changed: number } | { conflict: number } | { reason: true } | { unread: true } {
  const b = (body ?? {}) as {
    kind: HealthKind
    ok: boolean
    items?: { address: string; other?: string }[]
    all?: boolean
    count?: number
    reason?: string
    checkedAt?: string
  }
  if (b.ok && !b.reason?.trim()) return { reason: true }
  if (b.ok && b.kind === 'stale' && !b.checkedAt) return { unread: true }
  const lists = listsOf(slug, st)
  const keys = b.all
    ? lists[b.kind]
        .map((r) => halves(b.kind, r))
        .map((h) => fineKey(b.kind, h.address, h.other))
        .filter((k) => marks.has(k) !== b.ok)
    : (b.items ?? []).map((x) => fineKey(b.kind, x.address, x.other))
  if (b.all && keys.length !== b.count) return { conflict: keys.length }
  let changed = 0
  for (const k of keys) {
    if (marks.has(k) === b.ok) continue
    changed += 1
    if (b.ok) marks.set(k, { ...mark, reason: b.reason as string })
    else marks.delete(k)
  }
  return { changed }
}
