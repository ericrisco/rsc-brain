// The wiki of the fixture API (spec B6 «Wiki», PR19): a small hand-made wiki per brain, with every kind of
// page, link, status and source the screens show, its history, who read it, and edits by hand as the
// server makes them (a new revision, a log line, 409 page_changed with the current version). The 300 pages
// of the seeded generator join the map and the list in the "much-data" state. Fictitious content.
import { bodyDiff } from '../../../src/domain/wiki/review.ts'
import type { GenPage } from '../../../web/test/data/generate.ts'
import { type GraphData, listPagesOf } from './graph.ts'

const AT = '2026-10-29T10:00:00.000Z'

type Src = { entryId: string } | { url: string; title?: string }
type Typed = { kind: string; to: string }
type Rev = {
  revision: number
  address: string
  type: string
  title: string
  summary: string
  body: string
  tags: string[]
  status: string
  sources: Src[]
  links: Typed[]
  kind: 'proposal' | 'direct' | 'revert'
  change: 'created' | 'edited' | 'linked' | 'status' | 'moved' | 'restored'
  restoredFrom: number | null
  reason: string | null
  authorId: string
  authorName: string
  proposalId: string | null
  createdAt: string
}
type FxPage = {
  id: string
  addresses: string[]
  supersededBy: string | null
  revs: Rev[]
  createdAt: string
}
type Line = {
  id: string
  at: string
  actorId: string
  actorName: string
  kind: 'proposal' | 'direct' | 'revert' | 'purge' | 'write' | 'protect'
  proposalId: string | null
  summary: string
  reason: string | null
  pages: string[]
  // v0.6: written directly by a key with the permission, and a cleanup pass.
  keyName?: string | null
  maintenance?: boolean
}
export type PageCorrection = {
  id: string
  title: string
  appliesTo: string | null
  author: Who
  createdAt: string
}
// corrections: the corrections in force about a page by its addresses (from the brain's journal).
export type Wiki = {
  pages: FxPage[]
  log: Line[]
  seq: number
  corrections?: (addresses: string[]) => PageCorrection[]
  // «Review later» (spec learning-memory A2): what agents changed, and the pages a curator protected.
  changes?: FxChange[]
  protectedIds?: Set<string>
}
export type FxPart = {
  part: number
  // The operation that made it, as the server words it (usability T1, M2).
  operation?: {
    op: string
    reason: string | null
    kind?: string
    to?: string
    from?: string
    status?: string
  }
  address: string
  revisionBefore: number | null
  revisionAfter: number
  created: boolean
  dependsOn: number[]
  state: 'applied' | 'undone'
  // What the page was and what the change left, for a part whose page holds no revisions of it.
  sides?: { before: Partial<Rev>; after: Partial<Rev> }
  // A revision of it was purged.
  purged?: true
}
export type FxChange = {
  id: string
  at: string
  actor: { id: string; name: string }
  keyName: string | null
  ref: string | null
  proposalId: string | null
  title: string
  state: 'pending_review' | 'kept' | 'kept_by_agent' | 'undone' | 'partly_undone'
  // A person kept it before undoing some of it: what stays, they saw.
  seen?: boolean
  // Opened by its address only: not in the tray, so what the tray counts stays as it is.
  hidden?: boolean
  decidedBy: string | null
  decidedAt: string | null
  parts: FxPart[]
  answers?: Map<string, Answer>
  comment?: string | null
  correction?: string | null
  // What a key kept (spec rsc-brain-agent-review): whose, which, why and when.
  agentReview?: { agent: string; account: Who; keyName: string; reason: string | null; at: string }
}
export type Who = { id: string; name: string }

export const ENTRIES: Record<string, { title: string; content: string; type: string; state: string }> = {
  ent_fx_intros: {
    title: 'Short intros keep viewers',
    content: 'Intros under ten seconds kept 70% of viewers past the first minute in October.',
    type: 'learning',
    state: 'active',
  },
  ent_fx_hooks: {
    title: 'The hook goes first',
    content: 'Starting with the question of the video, before the greeting, lifted retention by a fifth.',
    type: 'decision',
    state: 'active',
  },
  ent_fx_gone: { title: '', content: '', type: 'note', state: 'forgotten' },
}

const RETENTION_BODY = (n: number) =>
  [
    '## What keeps viewers',
    '',
    n === 1
      ? 'Long intros lose viewers.'
      : 'Intros under ten seconds keep viewers past the first minute. Long intros lose a third of them before the hook.',
    '',
    '- Start with the question the video answers.',
    '- Show the result before the steps.',
    n >= 3 ? '- Cut the greeting.' : '',
    '',
    'See [[audience/intros]] for how to write one, and [[audience/old-intros]] for what we did before.',
    'Still to write: [[drafts/hooks-that-work]]. Kept for history: [[legal/consent-2024]].',
    '',
    'The October numbers are in the [retention report](https://example.test/reports/october).',
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\n')

function page(
  id: string,
  address: string,
  type: string,
  title: string,
  summary: string,
  o: {
    body?: string
    tags?: string[]
    status?: string
    sources?: Src[]
    links?: Typed[]
    supersededBy?: string
    bodies?: string[]
  } = {},
): FxPage {
  const bodies = o.bodies ?? [o.body ?? `${summary}`]
  const revs = bodies.map(
    (body, i): Rev => ({
      revision: i + 1,
      address,
      type,
      title,
      summary,
      body,
      tags: o.tags ?? [],
      status: i === bodies.length - 1 ? (o.status ?? 'current') : 'current',
      sources: o.sources ?? [],
      links: o.links ?? [],
      kind: i === 0 ? 'proposal' : 'direct',
      change: i === 0 ? 'created' : 'edited',
      restoredFrom: null,
      reason: i === 0 ? `What the journal says about ${title.toLowerCase()}.` : 'Tightened the wording.',
      authorId: i % 2 ? 'acc_ana' : 'acc_eric',
      authorName: i % 2 ? 'Ana' : 'Eric',
      proposalId: i === 0 ? `prp_fx_${id}` : null,
      createdAt: `2026-10-${String(20 + i).padStart(2, '0')}T10:00:00.000Z`,
    }),
  )
  return { id, addresses: [address], supersededBy: o.supersededBy ?? null, revs, createdAt: AT }
}

export function freshWiki(): Wiki {
  const pages = [
    page('pg_retention', 'audience/retention', 'topic', 'Retention', 'What keeps viewers watching.', {
      bodies: [RETENTION_BODY(1), RETENTION_BODY(2), RETENTION_BODY(3)],
      tags: ['metric', 'q4'],
      sources: [
        { entryId: 'ent_fx_intros' },
        { entryId: 'ent_fx_hooks' },
        { entryId: 'ent_fx_gone' },
        { url: 'https://example.test/reports/october', title: 'October retention report' },
      ],
      links: [
        { kind: 'related', to: 'audience/intros' },
        { kind: 'depends-on', to: 'product/pricing' },
      ],
    }),
    page('pg_intros', 'audience/intros', 'guide', 'Writing intros', 'How to open a video in ten seconds.', {
      body: 'Open with the question. Then [[audience/retention]] explains why. Check it each [[guides/weekly-review]].',
      tags: ['q4'],
      sources: [{ entryId: 'ent_fx_intros' }],
    }),
    page('pg_old', 'audience/old-intros', 'topic', 'Old intros', 'What we did before October.', {
      status: 'superseded',
      supersededBy: 'pg_intros',
    }),
    page('pg_consent', 'legal/consent-2024', 'decision', 'Consent in 2024', 'How we asked for consent.', {
      status: 'retired',
    }),
    page('pg_pricing', 'product/pricing', 'decision', 'Annual plans', 'Annual plans get two months free.', {
      body: 'We give two months free on annual plans. It contradicts [[product/monthly-only]].',
      tags: ['q4'],
      links: [{ kind: 'contradicts', to: 'product/monthly-only' }],
    }),
    page('pg_monthly', 'product/monthly-only', 'decision', 'Monthly only', 'We sold monthly plans only.', {
      status: 'superseded',
      supersededBy: 'pg_pricing',
    }),
    page('pg_ana', 'people/ana', 'entity', 'Ana', 'Runs the channel’s scripts.'),
    page('pg_narrator', 'agents/narrator', 'agent', 'Narrator', 'The agent that drafts voice-overs.', {
      tags: ['internal'],
    }),
    page('pg_review', 'guides/weekly-review', 'guide', 'Weekly review', 'How we review the week.', {
      status: 'stale',
    }),
    page('pg_report', 'sources/retention-report', 'source', 'October report', 'The October numbers.'),
    // What an agent might write that must never run in the web (plan risk 5).
    page('pg_raw', 'notes/raw-html', 'topic', 'Raw HTML', 'A body with HTML and a script link.', {
      body: [
        'Before <script>window.__pwned = 1</script> after.',
        '',
        '<img src="x" onerror="window.__pwned = 2">',
        '',
        '[click me](javascript:window.__pwned=3) and [ok](https://example.test/fine).',
        '',
        '![a chart](https://example.test/chart.png)',
      ].join('\n'),
    }),
    page('pg_overview', 'overview/audience', 'overview', 'Audience', 'Where to start about the audience.', {
      body: 'Start with [[audience/retention]].',
    }),
  ]
  const log: Line[] = pages.flatMap((p) =>
    p.revs.map((r) => ({
      id: `log_${p.id}_${r.revision}`,
      at: r.createdAt,
      actorId: r.authorId,
      actorName: r.authorName,
      kind: r.kind,
      proposalId: r.proposalId,
      summary: r.kind === 'proposal' ? `Approved: ${r.title}` : `Direct edit: ${r.address}`,
      reason: r.reason,
      pages: [r.address],
    })),
  )
  // A key a curator let write to the wiki tidied it directly (v0.6).
  log.push({
    id: 'log_write_1',
    at: '2026-10-28T18:00:00.000Z',
    actorId: 'acc_eric',
    actorName: 'Eric',
    kind: 'write',
    proposalId: null,
    summary: 'Written directly by Claude Code laptop: Link the orphan pages',
    reason: 'Daily cleanup.',
    pages: ['overview/audience'],
    keyName: 'Claude Code laptop',
    maintenance: true,
  })
  log.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1))
  return { pages, log, seq: 1, changes: freshChanges(), protectedIds: new Set(['pg_pricing']) }
}

const last = (p: FxPage) => p.revs[p.revs.length - 1] as Rev
const addressOf = (p: FxPage) => last(p).address
const find = (w: Wiki, address: string) => w.pages.find((p) => p.addresses.includes(address))

// A page as the review of a proposal shows it (B2 «Revisar»): its latest revision, or the one asked for.
export function pageState(w: Wiki, address: string, revision?: number) {
  const p = find(w, address)
  if (!p) return null
  const r = revision === undefined ? last(p) : p.revs.find((x) => x.revision === revision)
  if (!r) return null
  return {
    pageId: p.id,
    address: r.address,
    revision: r.revision,
    type: r.type,
    title: r.title,
    summary: r.summary,
    body: r.body,
    tags: r.tags,
    status: r.status,
    sources: r.sources,
    links: r.links,
    mentions: [...r.body.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1] as string),
  }
}

const err = (status: number, code: string, message: string, howToProceed: string) => ({
  status,
  body: { error: { code, message, howToProceed } },
})
export const pageNotFound = (address: string) =>
  err(
    404,
    'page_not_found',
    `There is no page at "${address}" in this brain.`,
    'Check the address in the map (GET /v1/brains/:slug/wiki/map), or propose the page.',
  )

function stateOf(p: FxPage | undefined): 'ok' | 'broken' | 'stale' | 'retired' | 'superseded' {
  if (!p) return 'broken'
  const s = last(p).status
  return s === 'retired' || s === 'superseded' || s === 'stale' ? s : 'ok'
}
const mentionsOf = (body: string) =>
  [...body.matchAll(/\[\[([a-z0-9/-]+)(?:\|[^\]\n]*)?\]\]/g)].map((m) => m[1] as string)

function linksOut(w: Wiki, p: FxPage) {
  const r = last(p)
  const view = (kind: string, to: string) => {
    const t = find(w, to)
    return {
      kind,
      address: t ? addressOf(t) : to,
      pageId: t?.id ?? null,
      title: t ? last(t).title : null,
      state: stateOf(t),
    }
  }
  return [
    ...[...new Set(mentionsOf(r.body))].filter((a) => find(w, a) !== p).map((a) => view('mentions', a)),
    ...r.links.map((l) => view(l.kind, l.to)),
  ]
}

function reading(w: Wiki, p: FxPage, asked?: string) {
  const r = last(p)
  const linksIn = w.pages
    .filter((o) => o !== p)
    .flatMap((o) =>
      linksOut(w, o)
        .filter((l) => l.pageId === p.id)
        .map((l) => ({
          kind: l.kind,
          address: addressOf(o),
          pageId: o.id,
          title: last(o).title,
          state: stateOf(o),
        })),
    )
  const sup = p.supersededBy ? w.pages.find((x) => x.id === p.supersededBy) : undefined
  return {
    page: {
      id: p.id,
      brainId: 'brn_growth',
      address: r.address,
      type: r.type,
      title: r.title,
      summary: r.summary,
      body: r.body,
      tags: r.tags,
      status: r.status,
      supersededBy: p.supersededBy,
      revision: r.revision,
      createdAt: p.createdAt,
      updatedAt: r.createdAt,
      protected: w.protectedIds?.has(p.id) ?? false,
      unreviewed: unreviewedAt(w, p),
      reviewedByAgent: byAgentAt(w, p),
    },
    reviewChange: reviewChangeOf(w, p),
    agentReview: agentReviewAt(w, p),
    ...(asked && asked !== r.address ? { redirectedFrom: asked } : {}),
    ...(r.status === 'retired' ? { notice: 'retired: this page is kept for its history only.' } : {}),
    ...(r.status === 'superseded' && sup ? { notice: `superseded by "${addressOf(sup)}".` } : {}),
    lastChange: { revision: r.revision, authorId: r.authorId, authorName: r.authorName, at: r.createdAt },
    corrections: w.corrections?.(p.addresses) ?? [],
    links: { out: linksOut(w, p), in: linksIn },
    sources: r.sources.map((s) =>
      'entryId' in s
        ? {
            entryId: s.entryId,
            title: ENTRIES[s.entryId]?.state === 'active' ? (ENTRIES[s.entryId]?.title ?? null) : null,
            state: ENTRIES[s.entryId]?.state ?? 'purged',
          }
        : { url: s.url, title: s.title ?? null },
    ),
  }
}

const summaryOf = (r: Rev) => ({
  revision: r.revision,
  address: r.address,
  title: r.title,
  status: r.status,
  kind: r.kind,
  change: r.change,
  restoredFrom: r.restoredFrom,
  reason: r.reason,
  authorId: r.authorId,
  authorName: r.authorName,
  proposalId: r.proposalId,
  corrected: false,
  baseReviewed: false,
  purged: null,
  createdAt: r.createdAt,
})
const fullOf = (r: Rev) => ({
  ...summaryOf(r),
  type: r.type,
  summary: r.summary,
  body: r.body,
  tags: r.tags,
  sources: r.sources,
  links: r.links,
})

function revise(
  w: Wiki,
  p: FxPage,
  who: Who,
  change: Partial<Rev>,
  kind: Rev['kind'],
  summary: string,
  why: { change: Rev['change']; reason: string | null; restoredFrom?: number },
) {
  const r = last(p)
  w.seq += 1
  const at = `2026-10-29T${String(10 + Math.floor(w.seq / 60)).padStart(2, '0')}:${String(w.seq % 60).padStart(2, '0')}:00.000Z`
  const next: Rev = {
    ...r,
    ...change,
    revision: r.revision + 1,
    kind,
    change: why.change,
    restoredFrom: why.restoredFrom ?? null,
    reason: why.reason,
    authorId: who.id,
    authorName: who.name,
    proposalId: null,
    createdAt: at,
  }
  p.revs.push(next)
  w.log.unshift({
    id: `log_fx_${w.seq}`,
    at,
    actorId: who.id,
    actorName: who.name,
    kind,
    proposalId: null,
    summary,
    reason: why.reason,
    pages: [next.address],
  })
  return { pageId: p.id, address: next.address, revision: next.revision }
}

// Another curator edits a page while a test looks at it (a control route of the tests).
export function editBehind(
  w: Wiki,
  address: string,
  body: string | undefined,
  more: Partial<Rev> = {},
): void {
  const p = find(w, address)
  if (p && more.address) p.addresses.push(more.address)
  if (p)
    revise(
      w,
      p,
      { id: 'acc_eva', name: 'Eva' },
      { ...(body === undefined ? {} : { body }), ...more },
      'direct',
      `Direct edit: ${address}`,
      {
        change: 'edited',
        reason: 'Eva fixed the numbers.',
      },
    )
}

type Q = URLSearchParams
type Answer = { status: number; body: unknown }

// `curator`: who may open «Review later»; anyone else reads an agent's review without the change it kept.
export function readPage(w: Wiki, address: string, query: Q, curator = true): Answer {
  const p = find(w, address)
  if (!p) return pageNotFound(address)
  const forWho = (r: ReturnType<typeof reading>) =>
    curator || !r.agentReview ? r : { ...r, agentReview: { ...r.agentReview, change: null } }
  const rev = query.get('revision')
  const one = (n: number) => p.revs.find((r) => r.revision === n)
  const noRev = (n: string) =>
    err(404, 'revision_not_found', `Page "${addressOf(p)}" has no revision ${n}.`, 'See its history.')
  if (rev) {
    const r = one(Number(rev))
    return r ? { status: 200, body: { revision: fullOf(r) } } : noRev(rev)
  }
  const compare = query.get('compare')
  if (compare) {
    const [a, b] = compare.split(',').map(Number)
    const ra = one(a ?? 0)
    const rb = one(b ?? 0)
    if (!ra || !rb) return noRev(compare)
    return { status: 200, body: { a: fullOf(ra), b: fullOf(rb) } }
  }
  if (query.get('history') === '1') return { status: 200, body: { history: p.revs.map(summaryOf) } }
  const include = query.get('include')
  if (include && include !== 'history')
    return err(400, 'invalid_request', '"include" is "history", or left out.', 'Fix "include".')
  if (include === 'history')
    return { status: 200, body: { ...forWho(reading(w, p, address)), history: p.revs.map(summaryOf) } }
  return { status: 200, body: forWho(reading(w, p, address)) }
}

export function mapOf(w: Wiki, extra: GenPage[], every = false) {
  const shown = (status: string) => every || status === 'current'
  const all = [
    ...w.pages
      .filter((p) => shown(last(p).status))
      .map((p) => ({ ...last(p), tags: last(p).tags, ...marksOf(w, last(p).address) })),
    ...extra.filter((g) => shown(g.status)).map((g) => ({ ...g, body: '' })),
  ].sort((a, b) =>
    a.type !== b.type
      ? a.type < b.type
        ? -1
        : 1
      : a.address.split('/')[0] !== b.address.split('/')[0]
        ? (a.address.split('/')[0] as string) < (b.address.split('/')[0] as string)
          ? -1
          : 1
        : a.address < b.address
          ? -1
          : 1,
  )
  const groups: Array<{ type: string; area: string; pages: Array<Record<string, unknown>> }> = []
  for (const r of all) {
    const area = r.address.split('/')[0] as string
    let g = groups.at(-1)
    if (!g || g.type !== r.type || g.area !== area) {
      g = { type: r.type, area, pages: [] }
      groups.push(g)
    }
    g.pages.push({
      address: r.address,
      title: r.title,
      summary: r.summary,
      tags: r.tags,
      status: r.status,
      ...('unreviewed' in r && r.unreviewed ? { unreviewed: true } : {}),
      ...('reviewedByAgent' in r && r.reviewedByAgent ? { reviewedByAgent: true } : {}),
    })
  }
  return {
    intro: 'The audience, the product and how we decide. Start with the overview pages.',
    groups,
    count: all.length,
  }
}

// A wiki of thousands of pages, by its areas, as the server answers (domain/wiki/pages.ts, wikiAreas).
export function areasOf(w: Wiki, extra: GenPage[]) {
  const d = graphDataOf(w, extra)
  const by = new Map<string, typeof d.pages>()
  for (const p of d.pages) {
    const a = p.address.split('/')[0] as string
    by.set(a, [...(by.get(a) ?? []), p])
  }
  const areas = [...by].map(([area, pages]) => ({
    area,
    title: pages.find((p) => p.address === area)?.title ?? null,
    count: pages.length,
    types: [...new Set(pages.map((p) => p.type))].sort(),
    unreviewed: pages.filter((p) => p.unreviewed && !p.reviewedByAgent).length,
    updatedAt: pages
      .map((p) => p.updatedAt ?? AT)
      .sort()
      .at(-1) as string,
  }))
  areas.sort((a, b) =>
    a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.area < b.area ? -1 : 1,
  )
  return { intro: 'The audience, the product and how we decide.', count: d.pages.length, areas }
}

// The hand-made wiki (and, in "much data", the seeded pages after it) in the shape the graph and the full
// list work on: each page as it is now, each link with the address it leads to now.
export function graphDataOf(w: Wiki, extra: GenPage[] = []): GraphData {
  return {
    pages: [
      ...w.pages.map((p) => {
        const r = last(p)
        return {
          address: r.address,
          title: r.title,
          type: r.type,
          status: r.status,
          tags: r.tags,
          summary: r.summary,
          updatedAt: r.createdAt,
          unreviewed: unreviewedAt(w, p),
          reviewedByAgent: byAgentAt(w, p),
        }
      }),
      ...extra.map((g) => ({ ...g, updatedAt: AT })),
    ],
    links: w.pages.flatMap((p) =>
      linksOut(w, p).map((l) => ({ from: addressOf(p), to: l.address, kind: l.kind })),
    ),
  }
}

export function listOf(w: Wiki, extra: GenPage[], q: Q): Answer {
  return listPagesOf(graphDataOf(w, extra), q)
}

export function decisionsOf(w: Wiki, extra: GenPage[]) {
  return [
    ...w.pages.map((p) => ({ ...last(p), createdAt: p.createdAt, updatedAt: last(p).createdAt })),
    ...extra.map((g, i) => ({
      ...g,
      createdAt: `2026-09-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z`,
      updatedAt: AT,
    })),
  ]
    .filter((r) => r.type === 'decision' && r.status !== 'retired')
    .map((r) => ({
      address: r.address,
      title: r.title,
      summary: r.summary,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }))
}

export function logOf(w: Wiki, q: Q, many: boolean): Answer {
  const kind = q.get('kind')
  if (kind && !['proposal', 'direct', 'revert', 'purge', 'write'].includes(kind))
    return err(
      400,
      'invalid_request',
      '"kind" is one of: proposal, direct, revert, purge, write.',
      'Fix "kind".',
    )
  const extra: Line[] = many
    ? Array.from({ length: 120 }, (_, i) => ({
        id: `log_many_${String(i).padStart(3, '0')}`,
        at: `2026-09-${String(28 - Math.floor(i / 5)).padStart(2, '0')}T10:00:00.000Z`,
        actorId: 'acc_eric',
        actorName: 'Eric',
        kind: 'proposal' as const,
        proposalId: `prp_many_${i}`,
        summary: `Approved: change ${120 - i}`,
        reason: null,
        pages: ['audience/retention'],
      }))
    : []
  const page = q.get('page')
  const rows = [...w.log, ...extra].filter(
    (l) => (!kind || l.kind === kind) && (!page || l.pages.includes(page)),
  )
  const limit = Math.min(200, Number(q.get('limit') ?? 50) || 50)
  const start = Number(q.get('cursor') ? Buffer.from(q.get('cursor') as string, 'base64url').toString() : 0)
  const items = rows.slice(start, start + limit).map((l) => ({ keyName: null, maintenance: false, ...l }))
  const end = start + limit
  return {
    status: 200,
    body: {
      items,
      total: rows.length,
      next: end < rows.length ? Buffer.from(String(end)).toString('base64url') : null,
    },
  }
}

export function readersOf(w: Wiki, address: string, curator: boolean, me: Who): Answer {
  const p = find(w, address)
  const all = p
    ? [
        {
          at: '2026-10-29T09:10:00.000Z',
          who: { id: 'acc_ana', name: 'Ana' },
          client: 'Claude Code',
          kind: 'read',
        },
        {
          at: '2026-10-29T09:30:00.000Z',
          who: { id: 'acc_ana', name: 'Ana' },
          client: 'Claude Code',
          kind: 'read',
        },
        {
          at: '2026-10-29T09:40:00.000Z',
          who: { id: 'acc_eric', name: 'Eric' },
          client: 'web',
          kind: 'read',
        },
        {
          at: '2026-10-29T09:55:00.000Z',
          who: { id: 'acc_eric', name: 'Eric' },
          client: 'RSC Factory',
          kind: 'context',
        },
      ]
    : []
  const seen = curator ? all : all.filter((x) => x.who.id === me.id)
  return {
    status: 200,
    body: {
      items: seen.map((x, i) => ({
        id: i + 1,
        at: x.at,
        kind: x.kind,
        query: null,
        resultIds: [p?.id ?? ''],
        account: x.who,
        credential: { id: `crd_${i}`, kind: x.client === 'web' ? 'web' : 'token', name: x.client },
        ref: null,
        sessionId: null,
      })),
      next: null,
    },
  }
}

const notCurator = err(
  403,
  'forbidden',
  'Your role in this brain does not allow this: it needs curator.',
  'Ask a curator of the brain (Eric) for the curator role.',
)

function changed(w: Wiki, revised: ReturnType<typeof revise>) {
  const p = w.pages.find((x) => x.id === revised.pageId) as FxPage
  return { revised: [revised], page: reading(w, p) }
}

export function editPage(
  w: Wiki,
  who: Who,
  curator: boolean,
  address: string,
  b: Record<string, unknown>,
): Answer {
  if (!curator) return notCurator
  const p = find(w, address)
  if (!p) return pageNotFound(address)
  const r = last(p)
  if (typeof b.baseRevision === 'number' && b.baseRevision !== r.revision) {
    return {
      status: 409,
      body: {
        error: {
          code: 'page_changed',
          message: `"${address}" changed since revision ${b.baseRevision}; it is at ${r.revision}. Nothing was saved.`,
          howToProceed:
            'Apply your change to the current version (in "current") and save it with its revision.',
          current: reading(w, p),
        },
      },
    }
  }
  if (typeof b.title === 'string' && b.title.length > 700)
    return {
      status: 400,
      body: {
        error: {
          code: 'invalid_request',
          message: 'The change has problems; nothing was saved.',
          howToProceed: 'Fix each one listed in "problems".',
          problems: [{ op: 0, message: '"title" is longer than 700 characters.' }],
        },
      },
    }
  const change: Partial<Rev> = {}
  for (const k of ['type', 'title', 'summary', 'body'] as const)
    if (typeof b[k] === 'string') change[k] = b[k]
  if (Array.isArray(b.tags)) change.tags = b.tags as string[]
  if (Array.isArray(b.sources)) change.sources = b.sources as Src[]
  return {
    status: 200,
    body: changed(
      w,
      revise(w, p, who, change, 'direct', `Direct edit: ${r.address}`, {
        change: 'edited',
        reason: typeof b.reason === 'string' ? b.reason : null,
      }),
    ),
  }
}

const bad = (message: string) =>
  ({
    status: 400,
    body: {
      error: {
        code: 'invalid_request',
        message: 'The change has problems; nothing was saved.',
        howToProceed: 'Fix each one listed in "problems".',
        problems: [{ op: 0, message }],
      },
    },
  }) as Answer

// A new page (F25): by hand (a curator, kind direct) or proposed from the web (a contributor, kind proposal).
// A check of a new page, as the server answers it: what would block it (the address taken; no sources from anyone
// who is not a curator in the web), nothing written.
export function checkCreate(w: Wiki, b: Record<string, unknown>): Answer {
  const op = (Array.isArray(b.ops) ? b.ops[0] : null) as Record<string, unknown> | null
  const address = String(op?.address ?? '')
  const problems: { op: number | null; message: string }[] = []
  if (find(w, address))
    problems.push({ op: 0, message: `the address "${address}" is taken or reserved by another page.` })
  if (!Array.isArray(op?.sources) || op.sources.length === 0)
    problems.push({
      op: 0,
      message: `The new page "${address}" cites no sources. Cite the journal entries (or addresses) it comes from.`,
    })
  return { status: 200, body: { problems, coherence: [], neighbours: [] } }
}

export function createPage(
  w: Wiki,
  who: Who,
  b: Record<string, unknown>,
  kind: 'direct' | 'proposal',
): Answer {
  const address = String(b.address ?? '')
  if (!/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/.test(address))
    return bad('"address" is not a valid address: lowercase words with hyphens, levels split by "/".')
  if (find(w, address)) return bad(`the address "${address}" is taken or reserved by another page.`)
  const title = typeof b.title === 'string' ? b.title.trim() : ''
  if (!title) return bad('A page needs a title.')
  w.seq += 1
  const id = `pg_fx_new_${w.seq}`
  const p = page(id, address, String(b.type ?? 'topic'), title, String(b.summary ?? ''), {
    body: String(b.body ?? ''),
    sources: Array.isArray(b.sources) ? (b.sources as Src[]) : [],
  })
  const r = p.revs[0] as Rev
  Object.assign(r, {
    kind,
    reason: typeof b.reason === 'string' ? b.reason : null,
    authorId: who.id,
    authorName: who.name,
    proposalId: kind === 'proposal' ? `prp_fx_new_${w.seq}` : null,
    createdAt: AT,
  })
  w.pages.push(p)
  w.log.unshift({
    id: `log_fx_${w.seq}`,
    at: AT,
    actorId: who.id,
    actorName: who.name,
    kind,
    proposalId: r.proposalId,
    summary: `${kind === 'direct' ? 'Direct create' : 'New page'}: ${address}`,
    reason: r.reason,
    pages: [address],
  })
  return { status: 201, body: changed(w, { pageId: id, address, revision: 1 }) }
}

export function changeWiki(w: Wiki, who: Who, curator: boolean, b: Record<string, unknown>): Answer {
  if (!curator) return notCurator
  if (b.op === 'create') return createPage(w, who, b, 'direct')
  const address = String(b.address ?? '')
  const p = find(w, address)
  if (!p) return bad(`There is no page at "${address}".`)
  const r = last(p)
  const target = typeof b.to === 'string' ? find(w, b.to) : undefined
  switch (b.op) {
    case 'link':
    case 'unlink': {
      if (!target) return bad(`A typed link must point at a page that exists: "${String(b.to)}" does not.`)
      const to = addressOf(target)
      const links =
        b.op === 'link'
          ? [...r.links.filter((l) => !(l.kind === b.kind && l.to === to)), { kind: String(b.kind), to }]
          : r.links.filter((l) => !(l.kind === b.kind && l.to === to))
      return {
        status: 201,
        body: changed(
          w,
          revise(w, p, who, { links }, 'direct', `Direct ${b.op}: ${r.address}`, {
            change: 'linked',
            reason: typeof b.reason === 'string' ? b.reason : null,
          }),
        ),
      }
    }
    case 'status': {
      const by = typeof b.supersededBy === 'string' ? find(w, b.supersededBy) : undefined
      if (b.status === 'superseded' && b.supersededBy && !by)
        return bad(`There is no page at "${String(b.supersededBy)}".`)
      p.supersededBy = b.status === 'superseded' ? (by?.id ?? null) : null
      return {
        status: 201,
        body: changed(
          w,
          revise(
            w,
            p,
            who,
            { status: String(b.status) },
            'direct',
            `Direct status → ${String(b.status)}: ${r.address}`,
            { change: 'status', reason: typeof b.reason === 'string' ? b.reason : null },
          ),
        ),
      }
    }
    case 'move': {
      const to = String(b.to ?? '')
      if (!/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/.test(to))
        return bad(
          '"to" is not a valid address: lowercase words with hyphens, levels split by "/", e.g. "audience/retention".',
        )
      if (target && target !== p) return bad(`the address "${to}" is taken or reserved by another page.`)
      p.addresses.push(to)
      return {
        status: 201,
        body: changed(
          w,
          revise(w, p, who, { address: to }, 'direct', `Direct move: ${r.address}`, {
            change: 'moved',
            reason: typeof b.reason === 'string' ? b.reason : null,
          }),
        ),
      }
    }
    case 'revert': {
      const back = p.revs.find((x) => x.revision === b.toRevision)
      if (!back) return bad(`"${r.address}" has no revision ${String(b.toRevision)}.`)
      const { title, summary, body, tags, sources, links, type, status } = back
      return {
        status: 201,
        body: changed(
          w,
          revise(
            w,
            p,
            who,
            { title, summary, body, tags, sources, links, type, status },
            'revert',
            `Back to revision ${back.revision}: ${r.address}`,
            {
              change: 'restored',
              reason: typeof b.reason === 'string' ? b.reason : null,
              restoredFrom: back.revision,
            },
          ),
        ),
      }
    }
    default:
      return bad(`Unknown operation "${String(b.op)}".`)
  }
}

export function entryOf(id: string, slug: string): Answer {
  const e = ENTRIES[id]
  if (e?.state !== 'active')
    return err(404, 'not_found', 'No entry with that id is available to you.', 'Check the entry id.')
  return {
    status: 200,
    body: {
      entry: {
        id,
        brainId: `brn_${slug.replace(/-/g, '')}`,
        sessionId: 'ses_fx_1',
        type: e.type,
        topic: null,
        title: e.title,
        content: e.content,
        appliesTo: null,
        tags: [],
        refs: [],
        authorId: 'acc_ana',
        onBehalfId: null,
        ref: null,
        revision: 1,
        repeatCount: 1,
        pinned: false,
        reviewAfter: null,
        expiresAt: null,
        state: 'active',
        supersededBy: null,
        compiled: true,
        createdAt: '2026-10-14T09:00:00.000Z',
        updatedAt: '2026-10-14T09:00:00.000Z',
      },
    },
  }
}

// «Review later» of the fixture (spec learning-memory A2). Three changes agents made: an old one on the retention page
// written again since (an undo is a conflict until a person overwrites), a newer one whose second part needs its first,
// and one a curator already kept; and one another agent kept (spec rsc-brain-agent-review). Fictitious content.
const KEY_FACTORY = { id: 'acc_factory', name: 'Factory' }
// The operations behind the seeded parts, as the server words them (usability T1, M2).
function freshChanges(): FxChange[] {
  const out = seededChanges()
  const ops: Record<string, FxPart['operation'][]> = {
    chg_fx_numbers: [{ op: 'edit', reason: 'The October report is out.' }],
    chg_fx_intros: [
      { op: 'create', reason: 'She writes the intros.' },
      { op: 'link', reason: 'Who to ask.', kind: 'related', to: 'people/ana' },
    ],
    chg_fx_kept: [{ op: 'create', reason: 'Annual plans changed.' }],
    chg_fx_agent: [{ op: 'create', reason: 'It drafts the voice-overs.' }],
  }
  for (const c of out)
    for (const x of c.parts) {
      const op = ops[c.id]?.[x.part]
      if (op) x.operation = op
    }
  return out
}
function seededChanges(): FxChange[] {
  const change = (c: Omit<FxChange, 'decidedBy' | 'decidedAt' | 'state'> & Partial<FxChange>): FxChange => ({
    state: 'pending_review',
    decidedBy: null,
    decidedAt: null,
    ...c,
  })
  return [
    change({
      id: 'chg_fx_numbers',
      at: '2026-10-21T10:00:00.000Z',
      actor: KEY_FACTORY,
      keyName: 'Factory compiler',
      ref: 'run_118',
      proposalId: null,
      title: 'Retention: the October numbers',
      parts: [
        {
          part: 0,
          address: 'audience/retention',
          revisionBefore: 1,
          revisionAfter: 2,
          created: false,
          dependsOn: [],
          state: 'applied',
        },
      ],
    }),
    change({
      id: 'chg_fx_intros',
      at: '2026-10-22T10:00:00.000Z',
      actor: { id: 'acc_eric', name: 'Eric' },
      keyName: 'Claude Code laptop',
      ref: 'ses_42',
      proposalId: 'prp_fx_intros',
      title: 'Who writes the intros, and the retention page that links her',
      parts: [
        {
          part: 0,
          address: 'people/ana',
          revisionBefore: null,
          revisionAfter: 1,
          created: true,
          dependsOn: [],
          state: 'applied',
        },
        {
          part: 1,
          address: 'audience/retention',
          revisionBefore: 2,
          revisionAfter: 3,
          created: false,
          dependsOn: [0],
          state: 'applied',
          sides: {
            before: { body: RETENTION_BODY(2), links: [{ kind: 'related', to: 'audience/intros' }] },
            after: {
              body: RETENTION_BODY(3),
              links: [
                { kind: 'related', to: 'audience/intros' },
                { kind: 'related', to: 'people/ana' },
              ],
            },
          },
        },
      ],
    }),
    change({
      id: 'chg_fx_kept',
      at: '2026-10-20T10:00:00.000Z',
      actor: KEY_FACTORY,
      keyName: 'Factory compiler',
      ref: 'run_117',
      proposalId: null,
      title: 'Annual plans',
      state: 'kept',
      decidedBy: 'Eric',
      decidedAt: '2026-10-20T12:00:00.000Z',
      parts: [
        {
          part: 0,
          address: 'product/pricing',
          revisionBefore: null,
          revisionAfter: 1,
          created: true,
          dependsOn: [],
          state: 'applied',
        },
      ],
    }),
    change({
      id: 'chg_fx_agent',
      at: '2026-10-20T11:00:00.000Z',
      actor: KEY_FACTORY,
      keyName: 'Factory compiler',
      ref: 'run_117',
      proposalId: null,
      title: 'The narrator agent',
      state: 'kept_by_agent',
      decidedBy: 'acc_hermes',
      decidedAt: '2026-10-20T13:00:00.000Z',
      agentReview: {
        agent: 'Hermes',
        account: { id: 'acc_hermes', name: 'Hermes' },
        keyName: 'Hermes daily review',
        reason: 'It matches the entry it cites and repeats no page.',
        at: '2026-10-20T13:00:00.000Z',
      },
      parts: [
        {
          part: 0,
          address: 'agents/narrator',
          revisionBefore: null,
          revisionAfter: 1,
          created: true,
          dependsOn: [],
          state: 'applied',
        },
      ],
    }),
    // One field each, and a page nobody else touches: opened by their address.
    ...(
      [
        ['chg_fx_title', { title: 'Weekly review' }, { title: 'The Monday review' }],
        [
          'chg_fx_sources',
          { sources: [{ entryId: 'ent_fx_intros' }, { entryId: 'ent_fx_gone' }] },
          { sources: [{ entryId: 'ent_fx_hooks' }, { url: 'https://example.test/monday', title: 'Monday' }] },
        ],
        ['chg_fx_purged', { type: 'topic' }, { type: 'guide' }],
        [
          'chg_fx_fields',
          {
            type: 'topic',
            summary: 'How we review the week.',
            tags: ['weekly'],
            status: 'current',
            links: [{ kind: 'related', to: 'audience/intros' }],
            address: 'guides/weekly',
            body: 'We meet on Friday.',
          },
          {
            type: 'guide',
            summary: 'How we review the month.',
            tags: ['monthly'],
            status: 'stale',
            links: [{ kind: 'depends-on', to: 'audience/retention' }],
            address: 'guides/weekly-review',
            body: 'We meet on Monday.',
          },
        ],
      ] as Array<[string, Partial<Rev>, Partial<Rev>]>
    ).map(([id, before, after]) =>
      change({
        id,
        at: '2026-10-23T10:00:00.000Z',
        actor: KEY_FACTORY,
        keyName: 'Factory compiler',
        ref: 'run_119',
        proposalId: null,
        title: `The weekly review: ${id.slice(7)}`,
        hidden: true,
        parts: [
          {
            part: 0,
            address: 'guides/weekly-review',
            revisionBefore: 1,
            revisionAfter: 9,
            created: false,
            dependsOn: [],
            state: 'applied',
            sides: { before, after },
            ...(id === 'chg_fx_purged' ? { purged: true as const } : {}),
          },
        ],
      }),
    ),
  ]
}

function changeView(w: Wiki, c: FxChange) {
  const { parts, answers: _a, comment, correction, agentReview, seen: _s, hidden: _h, ...rest } = c
  return {
    ...rest,
    parts: parts.length,
    pages: parts.map((x) => {
      const p = find(w, x.address)
      return { address: p ? addressOf(p) : x.address, op: x.operation?.op ?? (x.created ? 'create' : null) }
    }),
    comment: comment ?? null,
    correction: correction ?? null,
    agentReview: agentReview ?? null,
  }
}
const AWAITING = ['pending_review', 'partly_undone']

// The change in one of these states that left the page at the revision it is at.
function changeAt(w: Wiki, p: FxPage, states: readonly string[]): FxChange | undefined {
  const now = last(p).revision
  return (w.changes ?? []).find(
    (c) =>
      states.includes(c.state) &&
      c.parts.some(
        (x) => x.state === 'applied' && p.addresses.includes(x.address) && x.revisionAfter === now,
      ),
  )
}
// The revisions of the page its changes left, by whether a person saw them (also when they undid the rest after).
const leftAt = (p: FxPage, c: FxChange) =>
  c.parts.filter((x) => x.state === 'applied' && p.addresses.includes(x.address)).map((x) => x.revisionAfter)
const seenUpTo = (w: Wiki, p: FxPage) =>
  Math.max(0, ...(w.changes ?? []).filter((c) => c.state === 'kept' || c.seen).flatMap((c) => leftAt(p, c)))
// A page is unreviewed while a change no person saw left it at the revision it is at; an agent may have reviewed it,
// while nothing under it still waits. As the server (domain/wiki/agent-reviews.ts).
const unreviewedAt = (w: Wiki, p: FxPage) =>
  !!changeAt(w, p, [...AWAITING, 'kept_by_agent']) && last(p).revision > seenUpTo(w, p)
const waitsOn = (w: Wiki, p: FxPage) =>
  (w.changes ?? [])
    .filter((c) => AWAITING.includes(c.state))
    .some((c) => leftAt(p, c).some((n) => n > seenUpTo(w, p)))
const byAgentAt = (w: Wiki, p: FxPage) =>
  unreviewedAt(w, p) && !waitsOn(w, p) && !!changeAt(w, p, ['kept_by_agent'])
function agentReviewAt(w: Wiki, p: FxPage) {
  const c = byAgentAt(w, p) ? changeAt(w, p, ['kept_by_agent']) : undefined
  if (!c?.agentReview) return null
  const { account, ...r } = c.agentReview
  return { ...r, owner: account, change: c.id }
}
export const pendingReviewOf = (w: Wiki) =>
  (w.changes ?? []).filter((c) => AWAITING.includes(c.state) && !c.hidden).length
// The latest change awaiting review that left the page as it is, for «Review it» (usability T1, B1).
function reviewChangeOf(w: Wiki, p: FxPage): string | null {
  if (!unreviewedAt(w, p)) return null
  const hits = (w.changes ?? []).filter(
    (c) =>
      AWAITING.includes(c.state) &&
      c.parts.some((x) => x.state === 'applied' && p.addresses.includes(x.address)),
  )
  return hits.sort((a, b) => (a.at < b.at ? 1 : -1))[0]?.id ?? null
}
export function marksOf(w: Wiki, address: string): { unreviewed?: true; reviewedByAgent?: true } {
  const p = find(w, address)
  return {
    ...(p && unreviewedAt(w, p) ? { unreviewed: true } : {}),
    ...(p && byAgentAt(w, p) ? { reviewedByAgent: true } : {}),
  }
}

const noChange = (_id: string) =>
  err(404, 'not_found', 'No change with that id is available to you.', 'Check the change id.')

export function changesOf(w: Wiki, curator: boolean, q: Q): Answer {
  if (!curator)
    return err(403, 'forbidden', 'Only the curators of this brain review its changes.', 'Ask a curator.')
  const state = q.get('state') ?? 'pending_review'
  if (!['pending_review', 'kept', 'kept_by_agent', 'undone', 'partly_undone', 'all'].includes(state))
    return err(
      400,
      'invalid_request',
      '"state" is pending_review, kept, kept_by_agent, undone, partly_undone or all.',
      'Fix "state".',
    )
  const since = q.get('since')
  if (since !== null && Number.isNaN(Date.parse(since)))
    return err(
      400,
      'invalid_request',
      '"since" is a date and time, such as 2026-11-25T00:00:00Z.',
      'Fix "since".',
    )
  const limit = Number(q.get('limit') ?? 50)
  const from = Number(q.get('cursor') ?? 0)
  // «Awaiting review» holds the changes partly undone too, as on the server (usability T1, B2).
  const items = (w.changes ?? [])
    .filter((c) => !c.hidden)
    .filter(
      (c) =>
        state === 'all' || c.state === state || (state === 'pending_review' && AWAITING.includes(c.state)),
    )
    .filter((c) => since === null || Date.parse(c.at) >= Date.parse(since))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  return {
    status: 200,
    body: {
      items: items.slice(from, from + limit).map((c) => changeView(w, c)),
      next: from + limit < items.length ? String(from + limit) : null,
      total: items.length,
      asOf: AT,
    },
  }
}

// Keep several at once (the server: domain/wiki/keep-many.ts): the named ones, or all that waited until a moment.
export function keepChanges(
  w: Wiki,
  who: Who,
  curator: boolean,
  web: boolean,
  b: Record<string, unknown>,
): Answer {
  if (!web)
    return err(403, 'web_only', 'Keep is done in the rsc-brain web.', 'Open «Review later» in the web.')
  if (!curator) return notCurator
  const ids = Array.isArray(b.ids) ? (b.ids as string[]) : null
  const until = typeof b.until === 'string' ? Date.parse(b.until) : Number.POSITIVE_INFINITY
  const since = typeof b.since === 'string' ? Date.parse(b.since) : 0
  if (!ids && typeof b.until !== 'string')
    return err(400, 'invalid_request', 'Say which changes: "ids", or "until".', 'Send one of the two.')
  const waiting = (w.changes ?? []).filter(
    (c) =>
      !c.hidden &&
      (ids
        ? ids.includes(c.id) && [...AWAITING, 'kept_by_agent'].includes(c.state)
        : AWAITING.includes(c.state) && Date.parse(c.at) <= until && Date.parse(c.at) >= since),
  )
  const now = waiting.slice(0, 500)
  for (const c of now) {
    c.state = 'kept'
    c.decidedBy = who.name
    c.decidedAt = AT
  }
  return { status: 200, body: { kept: now.length, left: waiting.length - now.length } }
}

// The tray of a brain an importer fills («much-data»): 314 changes, the first with 50 parts, among them new pages that
// start with the metadata of the file they came from.
const LAWS = [
  'Coastal parking',
  'Terraces and noise',
  'Waste collection',
  'School meals',
  'Night works',
  'Street trees',
]
export function manyChanges(w: Wiki): void {
  w.changes = w.changes ?? []
  if (w.changes.some((c) => c.id === 'chg_many_000')) return
  const page = (name: string, i: number, n: number) =>
    `---\nid: rule-${i}\nsource: council\nstatus: in force\n---\n\n# ${name}\n\nWhat the council decided about ${name.toLowerCase()}, and since when it applies.\n\n## Who it reaches\n\n${Array.from({ length: n }, (_, k) => `- Case ${k + 1}: the owner answers within ${10 + k} days.`).join('\n')}\n\n| Kind | Fee |\n|---|---|\n| Minor | 90 € |\n| Serious | 450 € |\n`
  const part = (i: number, k: number): FxPart => {
    const name = `${LAWS[(i + k) % LAWS.length]} ${2020 + (k % 7)}`
    const address = `rules/${name.toLowerCase().replaceAll(' ', '-')}-${i}-${k}`
    const created = k % 5 !== 3
    const n = 3 + ((i * 7 + k * 13) % 60)
    const before = `# ${name}\n\nThe fee is 80 €.\n\nIt applies from January.\n\nThe owner answers within ten days.\n`
    return {
      part: k,
      address,
      revisionBefore: created ? null : 2,
      revisionAfter: created ? 1 : 3,
      created,
      dependsOn: k % 9 === 4 ? [k - 1] : [],
      state: 'applied',
      sides: created
        ? {
            before: {},
            after: {
              type: 'topic',
              title: name,
              summary: `The rules of ${name}, in one page.`,
              tags: ['council', 'rules'],
              sources: [{ entryId: 'ent_fx_hooks' }],
              body: page(name, i * 100 + k, n),
            },
          }
        : {
            before: { title: name, body: before },
            after: {
              title: name,
              body: before
                .replace('80 €', '90 €')
                .replace('within ten days', 'within fifteen days, in writing'),
            },
          },
    }
  }
  for (let i = 0; i < 314; i++) {
    const n = i === 0 ? 50 : 1 + ((i * 5) % 9)
    w.changes.push({
      id: `chg_many_${String(i).padStart(3, '0')}`,
      at: new Date(Date.parse('2026-10-01T08:00:00.000Z') + i * 3_600_000).toISOString(),
      actor: KEY_FACTORY,
      keyName: 'Factory compiler',
      ref: `run r_${3000 + Math.floor(i / 4)}, step ${1 + (i % 4)}`,
      proposalId: null,
      title:
        n === 1
          ? `${LAWS[i % LAWS.length]}: one page`
          : `${LAWS[i % LAWS.length]}: ${n} pages from the council file`,
      state: 'pending_review',
      decidedBy: null,
      decidedAt: null,
      parts: Array.from({ length: n }, (_, k) => part(i, k)),
    })
  }
}

export function findChange(w: Wiki, id: string): FxChange | undefined {
  return (w.changes ?? []).find((c) => c.id === id)
}

// What a part changed besides the body, as the server says it (domain/wiki/changes.ts).
const FIELDS = ['type', 'title', 'summary', 'tags', 'status', 'sources', 'links', 'address'] as const
function fieldsOf(x: FxPart, before: Partial<Rev> | undefined, after: Partial<Rev> | undefined) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  return FIELDS.flatMap((field) => {
    const [a, b] = [x.created ? undefined : before?.[field], after?.[field]]
    if (b === undefined || same(a, b)) return []
    const empty = b === '' || (Array.isArray(b) && b.length === 0)
    if (x.created && (empty || field === 'address' || (field === 'status' && b === 'current'))) return []
    return [{ field, before: a ?? null, after: b }]
  })
}

export function changeOf(w: Wiki, id: string): Answer {
  const c = findChange(w, id)
  if (!c) return noChange(id)
  const parts = c.parts.map((x) => {
    const p = find(w, x.address)
    const rev = (n: number | null) => (n === null ? undefined : p?.revs.find((r) => r.revision === n))
    const before = x.sides ? x.sides.before : rev(x.revisionBefore)
    const after = x.sides ? x.sides.after : rev(x.revisionAfter)
    return {
      part: x.part,
      op: null,
      address: p ? addressOf(p) : x.address,
      title: x.purged ? null : (after?.title ?? before?.title ?? (p ? last(p).title : null)),
      revisionBefore: x.revisionBefore,
      revisionAfter: x.revisionAfter,
      created: x.created,
      dependsOn: x.dependsOn,
      diff: x.purged
        ? 'purged'
        : (before?.body ?? '') === (after?.body ?? '')
          ? ''
          : bodyDiff(before?.body ?? '', after?.body ?? ''),
      state: x.state,
      operation: x.operation ?? null,
      fields: [
        ...fieldsOf(x, before, after),
        ...(x.purged
          ? ['title', 'summary', 'tags', 'sources', 'links'].map((field) => ({
              field,
              before: null,
              after: null,
              purged: true,
            }))
          : []),
      ],
    }
  })
  const cited = new Set(
    parts.flatMap((x) =>
      x.fields.flatMap((f) =>
        f.field === 'sources'
          ? [...((f.before ?? []) as Src[]), ...((f.after ?? []) as Src[])].flatMap((s) =>
              'entryId' in s ? [s.entryId] : [],
            )
          : [],
      ),
    ),
  )
  const sourceEntries = [...cited].sort().map((e) => {
    const entry = ENTRIES[e]
    return { id: e, title: entry?.title || null, state: entry?.state ?? 'purged' }
  })
  const fingerprint = `fx-${c.id}-${c.state}-${parts.map((x) => x.state).join('-')}`
  return { status: 200, body: { change: changeView(w, c), parts, sourceEntries, fingerprint } }
}

export function keepChange(w: Wiki, id: string, who: Who, curator: boolean): Answer {
  const c = findChange(w, id)
  if (!c) return noChange(id)
  if (!curator) return notCurator
  if (c.state === 'undone')
    return err(409, 'already_undone', 'This change was undone; there is nothing to keep.', 'Leave it.')
  if (c.state !== 'kept') {
    c.state = 'kept'
    c.decidedBy = who.name
    c.decidedAt = AT
  }
  return { status: 200, body: { change: changeView(w, c) } }
}

export function undoChange(
  w: Wiki,
  id: string,
  who: Who,
  curator: boolean,
  b: Record<string, unknown>,
): Answer {
  const c = findChange(w, id)
  if (!c) return noChange(id)
  if (!curator) return notCurator
  const key = typeof b.requestKey === 'string' ? b.requestKey : null
  if (key && c.answers?.has(key)) return c.answers.get(key) as Answer
  if (c.state === 'undone') return { status: 200, body: { alreadyUndone: true } }
  const live = c.parts.filter((x) => x.state === 'applied')
  const asked = Array.isArray(b.parts) ? (b.parts as number[]) : live.map((x) => x.part)
  const unknown = asked.filter((n) => !live.some((x) => x.part === n))
  if (unknown.length)
    return err(
      400,
      'invalid_request',
      `This change has no applied part ${unknown.join(', ')}.`,
      'Pick parts it has.',
    )
  const missing = live
    .filter((x) => !asked.includes(x.part))
    .map((x) => ({ part: x.part, needs: x.dependsOn.filter((d) => asked.includes(d)) }))
    .filter((m) => m.needs.length)
  if (missing.length)
    return {
      status: 400,
      body: {
        error: {
          code: 'missing_dependencies',
          message: `Some parts cannot be undone while others stay: ${missing.map((m) => `part ${m.part} needs ${m.needs.join(', ')}`).join('; ')}.`,
          howToProceed: 'Undo them together, or leave them all.',
          problems: missing,
        },
      },
    }
  const todo = live.filter((x) => asked.includes(x.part))
  const overwrite = Array.isArray(b.overwrite) ? (b.overwrite as string[]) : []
  // Undone parts go last first: a later part of the same page stands on an earlier one.
  const order = [...todo].sort((x, y) => y.part - x.part)
  const conflicts = order.flatMap((x) => {
    const p = find(w, x.address)
    const now = p ? last(p).revision : x.revisionAfter
    const later = todo.find((o) => o !== x && o.address === x.address && o.revisionBefore === x.revisionAfter)
    if (later || now === x.revisionAfter || overwrite.includes(x.address)) return []
    const r = p ? last(p) : undefined
    return [
      {
        address: x.address,
        changeRevision: x.revisionAfter,
        currentRevision: now,
        editedBy: r?.authorName ?? '',
        editedAt: r?.createdAt ?? AT,
        differs: ['revision'],
        links: [],
      },
    ]
  })
  // What an overwrite replaces: the revisions after the change, and who wrote them (usability T1, M4).
  const overwritten = order.flatMap((x) => {
    const p = find(w, x.address)
    if (!p || !overwrite.includes(x.address)) return []
    const revs = p.revs.filter((r) => r.revision > x.revisionAfter)
    if (!revs.length) return []
    return [
      {
        address: x.address,
        revisions: revs.map((r) => r.revision),
        editedBy: [...new Set(revs.map((r) => r.authorName))],
        leftAsIs: [],
      },
    ]
  })
  if (conflicts.length)
    return {
      status: 409,
      body: {
        error: {
          code: 'undo_conflict',
          message: `Some pages were written again after this change: ${conflicts.map((x) => `"${x.address}" (revision ${x.changeRevision}, now ${x.currentRevision})`).join(', ')}. Nothing was undone.`,
          howToProceed:
            'Look at what came after. To undo over it, send again with "overwrite": the addresses of those pages (what came after stays in the history); or undo only other parts.',
          pages: conflicts,
        },
      },
    }
  const undone: { address: string; revision: number }[] = []
  const comment = typeof b.comment === 'string' && b.comment.trim() ? b.comment.trim() : null
  for (const x of order) {
    const p = find(w, x.address)
    if (!p) {
      x.state = 'undone'
      undone.push({ address: x.address, revision: x.revisionAfter + 1 })
      continue
    }
    const before = x.revisionBefore === null ? null : p.revs.find((r) => r.revision === x.revisionBefore)
    const r = revise(
      w,
      p,
      who,
      before
        ? {
            body: before.body,
            title: before.title,
            summary: before.summary,
            tags: before.tags,
            status: before.status,
          }
        : { status: 'retired' },
      'revert',
      `Undone: ${c.title}`,
      { change: 'restored', reason: comment, ...(before ? { restoredFrom: before.revision } : {}) },
    )
    x.state = 'undone'
    undone.push({ address: r.address, revision: r.revision })
  }
  if (c.state === 'kept') c.seen = true
  c.state = c.parts.every((x) => x.state === 'undone') ? 'undone' : 'partly_undone'
  c.decidedBy = who.name
  c.decidedAt = AT
  if (comment) {
    c.comment = comment
    c.correction = 'ent_fx_hooks'
  }
  const answer: Answer = {
    status: 200,
    body: {
      change: changeView(w, c),
      undone,
      discarded: [],
      ...(comment ? { correction: c.correction } : {}),
      ...(overwritten.length ? { overwritten } : {}),
    },
  }
  if (key) {
    c.answers = c.answers ?? new Map()
    c.answers.set(key, answer)
  }
  return answer
}

export function protectPage(
  w: Wiki,
  curator: boolean,
  web: boolean,
  address: string,
  b: Record<string, unknown>,
): Answer {
  if (!web)
    return err(
      403,
      'protect_web_only',
      'Pages are protected in the rsc-brain web.',
      'Open the page in the web.',
    )
  if (!curator) return notCurator
  const p = find(w, address)
  if (!p) return pageNotFound(address)
  if (typeof b.protected !== 'boolean')
    return err(400, 'invalid_request', '"protected" is true or false.', 'Send {"protected": true} or false.')
  w.protectedIds = w.protectedIds ?? new Set()
  const set = w.protectedIds
  if (set.has(p.id) !== b.protected) {
    if (b.protected) set.add(p.id)
    else set.delete(p.id)
    w.seq += 1
    w.log.unshift({
      id: `log_fx_${w.seq}`,
      at: AT,
      actorId: 'acc_eric',
      actorName: 'Eric',
      kind: 'protect',
      proposalId: null,
      summary: `${b.protected ? 'Protected' : 'Unprotected'}: ${addressOf(p)}`,
      reason: null,
      pages: [addressOf(p)],
    })
  }
  return { status: 200, body: reading(w, p) }
}
