// A cleanup of what is blocked in the fixture (spec rsc-brain-cleanup-with-permission): in «growth», in each of the states the
// web shows, with the permission it was done with, and undoing it. Everything is made up.
type Json = Record<string, unknown>
type Answer = { status: number; body: unknown }

export const CLEANUP_STATES = [
  // Its agent said that the person gave permission, and it had read an entry with those words.
  'told',
  // rsc-brain asked and the answer was yes, twice; a merge protected a page.
  'asked',
  // Under way.
  'doing',
  // It only returned proposals: it has no line in the log.
  'returned',
  // It did nothing.
  'nothing',
  // A hundred things and as many words as there may be.
  'much',
  // The words and the titles were purged, also that of a page it protected.
  'gone',
  // A Sleep that was given a permission, and only returned a proposal: it has no line in the log either.
  'sleep',
  // Somebody else changed a page after it.
  'conflict',
  // Whoever undoes it does not cure the brain any more.
  'refused',
] as const
export type CleanupState = (typeof CLEANUP_STATES)[number]
export type FxCleanup = {
  state: CleanupState
  undone: Set<string>
  undoneAt: string | null
  stopped: boolean
}
export const freshCleanup = (state: CleanupState): FxCleanup => ({
  state,
  undone: new Set(),
  undoneAt: null,
  stopped: false,
})

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
const COLE = { id: 'acc_cole', name: 'Cole' }
const ERIC = { id: 'acc_eric', name: 'Eric' }
export const CLEANUP_ID = 'slp_c1ea0b1c2d3e'
const END = 2
const LONG =
  'Yes, clean what is blocked too: the proposals about the annual plan, the page of retention that I protected in spring, and whatever else you showed me, but keep the tone of the introductions as it is and do not touch the figures. '

type Proposal = { id: string; title: string | null; outcome: string | null }
type Page = { address: string; title: string | null; outcome: string | null }
const DONE: Proposal[] = [
  { id: 'prp_growth4', title: 'Say the price of the annual plan once', outcome: 'approved' },
  { id: 'prp_growth5', title: 'Join the two pages of hooks', outcome: 'approved' },
  { id: 'prp_growth6', title: 'Retire the weekly review', outcome: 'returned' },
]
const PAGES: Page[] = [
  { address: 'audience/retention', title: 'Retention', outcome: 'changed' },
  { address: 'audience/intros', title: 'Writing intros', outcome: 'changed' },
  { address: 'product/pricing', title: 'Annual plans', outcome: null },
]
const wrote = (x: FxCleanup) => !['returned', 'nothing', 'sleep'].includes(x.state)

function permitsOf(x: FxCleanup): Json[] {
  // What it returned waits again once it is undone.
  const back = (p: Proposal) =>
    p.outcome === 'returned' && x.undoneAt !== null ? { ...p, outcome: 'waits' } : p
  const one = (o: Json, proposals: Proposal[], pages: Page[]): Json => ({
    id: 'prm_fx_1',
    at: ago(END + 0.5),
    by: COLE,
    how: 'told',
    scope: 'all',
    words: 'clean what is blocked too, you have my permission',
    ...o,
    proposals: proposals.map(back),
    pages,
  })
  switch (x.state) {
    case 'asked':
      return [
        one({ how: 'asked', scope: 'some', words: 'yes, the three proposals' }, DONE, []),
        one(
          {
            id: 'prm_fx_2',
            at: ago(END + 0.2),
            how: 'asked',
            words: 'and the pages too',
          },
          [],
          PAGES,
        ),
      ]
    case 'sleep':
    case 'returned':
      return [
        one(
          {},
          DONE.filter((p) => p.outcome === 'returned'),
          [],
        ),
      ]
    case 'nothing':
      return [
        one(
          {},
          DONE.map((p) => ({ ...p, outcome: null })),
          PAGES.map((p) => ({ ...p, outcome: null })),
        ),
      ]
    case 'much':
      return [
        one(
          { words: LONG.repeat(3).slice(0, 500) },
          Array.from({ length: 60 }, (_, i) => ({
            id: `prp_fx_much_${i}`,
            title: `Say what we know of the people of segment ${i} in the page of the segment, and not in three others`,
            outcome: i % 3 === 2 ? 'returned' : 'approved',
          })),
          Array.from({ length: 40 }, (_, i) => ({
            address: `audience/segments/a-segment-with-a-long-name-${i}`,
            title: `What we know of the people of segment ${i}, who come for one video and stay for the rest`,
            outcome: 'changed',
          })),
        ),
      ]
    case 'gone':
      return [
        one(
          { words: '', seenIn: { kind: 'entry', id: 'ent_fx_gone' } },
          DONE.map((p) => ({ ...p, title: null })),
          PAGES.map((p) => ({ ...p, title: null })),
        ),
      ]
    case 'doing':
      return [
        one(
          // Looked for only where the agent told it: whoever answers the question answers it themselves.
          {
            seenIn: { kind: 'page', id: 'pg_fx_1', title: 'Weekly review', address: 'guides/weekly-review' },
          },
          [DONE[0] as Proposal, { ...(DONE[1] as Proposal), outcome: null }],
          PAGES,
        ),
      ]
    default:
      return [
        one(
          { seenIn: { kind: 'entry', id: 'ent_fx_intros', title: 'The first line keeps people' } },
          DONE,
          PAGES,
        ),
      ]
  }
}

const changedOf = (x: FxCleanup): { address: string; title: string }[] => {
  if (!wrote(x)) return []
  if (x.state === 'much')
    return Array.from({ length: 100 }, (_, i) => ({
      address: `audience/segments/a-segment-with-a-long-name-${i}`,
      title: `What we know of the people of segment ${i}, who come for one video and stay for the rest`,
    }))
  return [
    { address: 'audience/retention', title: 'Retention' },
    { address: 'audience/intros', title: 'Writing intros' },
    { address: 'guides/hooks', title: 'Hooks' },
  ]
}
const isOn = (x: FxCleanup) => x.state === 'doing' && !x.stopped && x.undoneAt === null

export function cleanupTold(x: FxCleanup): Json {
  const pages = changedOf(x)
  const open = isOn(x)
  const back = x.undoneAt !== null
  const returned = ['doing', 'nothing'].includes(x.state) ? 0 : 1
  return {
    id: CLEANUP_ID,
    ...(x.state === 'sleep' ? {} : { kind: 'cleanup' }),
    session: 'ses_c1ea0b1c2d3e',
    state: open ? 'open' : x.state === 'doing' ? 'left' : 'closed',
    by: COLE,
    key: 'Claude Code laptop',
    openedAt: ago(END + 0.5),
    until: ago(END - 2),
    endedAt: open ? null : ago(END),
    pages: { changed: pages.length, left: 100 - pages.length },
    left: null,
    undoneAt: x.undoneAt,
    undoneBy: back ? ERIC : null,
    summary: x.state === 'doing' || x.state === 'gone' ? null : 'Went through what waited, with Cole.',
    changes: pages.length,
    changedPages: pages.map((p) => ({ ...p, undone: x.undone.has(p.address) })),
    joined: 0,
    separated: 0,
    waiting: [],
    undoable: pages.some((p) => !x.undone.has(p.address)) || (returned > 0 && !back),
    permits: permitsOf(x),
    ...(['asked', 'much', 'gone'].includes(x.state) && !back
      ? {
          protectedPages: (x.state === 'much'
            ? pages.slice(0, 12)
            : pages.slice(x.state === 'gone' ? 1 : 2)
          ).map((p, i) => ({
            ...p,
            ...(x.state === 'gone' ? { title: null } : {}),
            by: i % 2 ? null : ERIC,
          })),
        }
      : {}),
  }
}

export const cleanupRunning = (x: FxCleanup): Json | null =>
  isOn(x)
    ? {
        kind: 'cleanup',
        by: COLE,
        key: 'Claude Code laptop',
        since: ago(END + 0.5),
        until: ago(END - 2),
      }
    : null

export const cleanupLines = (x: FxCleanup) =>
  changedOf(x).map((p, i) => ({
    id: `log_cleanup_${String(i).padStart(3, '0')}`,
    at: ago(END + 0.001 * (i + 1)),
    actorId: COLE.id,
    actorName: COLE.name,
    kind: 'proposal' as const,
    proposalId: `prp_cleanup_${i}`,
    summary: `Applied at once: ${p.title}`,
    reason: null,
    pages: [p.address],
    sleep: CLEANUP_ID,
    own: true,
  }))

export function endCleanup(x: FxCleanup): Answer {
  x.stopped = true
  const {
    summary: _s,
    changes: _c,
    changedPages: _p,
    joined: _j,
    separated: _d,
    waiting: _w,
    undoable: _u,
    permits: _m,
    protectedPages: _g,
    ...sleep
  } = cleanupTold(x)
  return { status: 200, body: { sleep } }
}

export function undoCleanup(x: FxCleanup, body: Json): Answer {
  if (x.undoneAt !== null) return { status: 200, body: { alreadyUndone: true } }
  if (x.state === 'refused')
    return {
      status: 403,
      body: {
        error: {
          code: 'forbidden',
          message:
            'This cleanup returned 1 proposal, and only a curator makes them wait again. Nothing was undone.',
          howToProceed:
            'Leave it, and tell the person: a curator undoes it in the log of the wiki, in the web, or with their own key.',
        },
      },
    }
  const over = (body.overwrite as string[] | undefined) ?? []
  const stays =
    x.state === 'conflict' && !over.includes('audience/intros')
      ? [{ address: 'audience/intros', why: 'changed', editedBy: 'Ana', editedAt: ago(1) }]
      : []
  if (stays.length > 0 && body.partial !== true)
    return {
      status: 409,
      body: {
        error: {
          code: 'undo_conflict',
          message: 'Some pages changed after this cleanup. Nothing was undone.',
          howToProceed: 'Look at what came after.',
          notUndone: stays,
        },
      },
    }
  const returned = permitsOf(x)
    .flatMap((p) => p.proposals as Proposal[])
    .filter((p) => p.outcome === 'returned')
    .map((p) => p.id)
  const going = changedOf(x).filter((p) => !stays.some((s) => s.address === p.address))
  for (const p of going) x.undone.add(p.address)
  x.undoneAt = new Date().toISOString()
  return {
    status: 200,
    body: {
      sleep: CLEANUP_ID,
      undone: going.map((p) => ({ address: p.address, revision: 4 })),
      notUndone: stays,
      separated: [],
      stillRelated: [],
      discarded: x.state === 'told' ? [{ proposal: 'prp_growth6', parts: [1] }] : [],
      waiting: [],
      ...(returned.length ? { waitingAgain: returned } : {}),
    },
  }
}
