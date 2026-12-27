// Sleep in the fixture (spec rsc-brain-sleep): how it is in «growth», in each of the states the web shows, with what the last
// one changed, its lines in the log, and undoing it. Everything is made up.
type Json = Record<string, unknown>
type Answer = { status: number; body: unknown }

export const SLEEP_STATES = [
  'never',
  'resting',
  'due',
  'running',
  // Under way, with what it has changed so far in the log.
  'doing',
  'half',
  'late',
  // Due, with one that was undone, whole or in part, before.
  'undone',
  // Undoing it finds a page that changed after, an address that another page took and one that goes with it.
  'conflict',
  // As much as there may be: 20 pages and 40 changes, a long summary and many things for a person.
  'much',
  // It changed nothing.
  'nothing',
  // It undid a change of its own, and a person undid another: two of its pages are as before it, one by its own hand.
  'own',
] as const
export type SleepState = (typeof SLEEP_STATES)[number]
export type FxSleep = {
  state: SleepState
  // The addresses that are as before it.
  undone: Set<string>
  separated: number
  undoneAt: string | null
  // Stopped with nothing undone.
  stopped: boolean
  keeper: boolean
}
export const freshSleep = (state: SleepState): FxSleep => ({
  state,
  undone: new Set(
    state === 'undone'
      ? ['audience/retention', 'audience/intros', 'product/pricing']
      : state === 'own'
        ? ['audience/intros', 'product/pricing']
        : [],
  ),
  separated: 0,
  undoneAt: state === 'undone' ? ago(20) : null,
  stopped: false,
  keeper: state === 'late' || state === 'resting',
})

const HOUR = 3_600_000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString()
const COLE = { id: 'acc_cole', name: 'Cole' }
const FACTORY = { id: 'acc_svc_factory', name: 'Factory runner' }
export const SLEEP_ID = 'slp_f1c7a0b1c2d3'
export const NOW_ID = 'slp_0a1b2c3d4e5f'
const RUNNING = { by: COLE, key: 'Claude Code laptop' }

const FIVE: [string, string][] = [
  ['audience/retention', 'Retention'],
  ['audience/intros', 'Writing intros'],
  ['product/pricing', 'Annual plans'],
  ['agents/narrator', 'Narrator'],
  ['guides/weekly-review', 'Weekly review'],
]
const SUMMARY =
  'Took two entries that agents keep using to “Writing intros” and “Retention”. Joined two pairs of entries that said the same about the price. Corrected “Weekly review”, which still said Friday.'
const LEFT = [
  'Is the annual plan still 20% cheaper? “Annual plans” and the October report do not agree.',
  'The page “Narrator” is protected: read the change that waits for you.',
].join('\n')

const pagesOf = (x: FxSleep): [string, string][] =>
  x.state === 'nothing'
    ? []
    : x.state === 'much'
      ? Array.from({ length: 20 }, (_, i) => [
          i < 5 ? (FIVE[i]?.[0] as string) : `audience/segments/a-segment-with-a-long-name-${i}`,
          i < 5
            ? (FIVE[i]?.[1] as string)
            : `What we know of the people of segment ${i}, who come for one video and stay for the rest`,
        ])
      : FIVE
const changesOf = (x: FxSleep) => (x.state === 'nothing' ? 0 : x.state === 'much' ? 40 : 6)
const joinedOf = (x: FxSleep) => (x.state === 'nothing' ? 0 : 2)
// When the last one ended, in hours.
const endedAgo = (x: FxSleep) =>
  x.state === 'doing'
    ? 0.1
    : x.state === 'due' || x.state === 'late'
      ? 100
      : x.state === 'half'
        ? 9
        : x.state === 'undone'
          ? 26
          : 3

export function toldOf(x: FxSleep, curatorMay = true): Json | null {
  if (x.state === 'never') return null
  const pages = pagesOf(x)
  // Undoing one under way ends it, half done.
  const open = x.state === 'doing' && isOn(x)
  const half = x.state === 'half' || x.state === 'doing'
  const end = endedAgo(x)
  const left =
    x.state === 'much' ? Array.from({ length: 12 }, (_, i) => `${LEFT} (${i + 1})`).join('\n') : LEFT
  return {
    id: SLEEP_ID,
    session: 'ses_f1c7a0b1c2d3',
    state: open ? 'open' : half ? 'left' : 'closed',
    by: x.state === 'late' ? FACTORY : COLE,
    key: x.state === 'late' ? 'main' : 'Claude Code laptop',
    openedAt: ago(end + 0.5),
    until: ago(end - 1.5),
    endedAt: open ? null : ago(end),
    pages: { changed: pages.length, left: 20 - pages.length },
    left: half || x.state === 'nothing' ? null : left,
    undoneAt: x.undoneAt,
    undoneBy: x.undoneAt ? { id: 'acc_eric', name: 'Eric' } : null,
    summary: half
      ? null
      : x.state === 'nothing'
        ? 'Went through everything: it is all in its place.'
        : x.state === 'much'
          ? Array.from({ length: 8 }, () => SUMMARY).join('\n\n')
          : SUMMARY,
    changes: changesOf(x),
    changedPages: pages.map(([address, title]) => ({ address, title, undone: x.undone.has(address) })),
    joined: joinedOf(x),
    separated: x.separated,
    waiting: half || x.state === 'nothing' ? [] : ['prp_fx_waits'],
    undoable: curatorMay && (pages.some(([a]) => !x.undone.has(a)) || x.separated < joinedOf(x)),
  }
}

// The one under way: one that has changed nothing yet, or `doing`, with its changes in the log.
const isOn = (x: FxSleep) =>
  !x.stopped && (x.state === 'running' || (x.state === 'doing' && x.undoneAt === null))
const nowOf = (x: FxSleep): Json | null =>
  x.state === 'doing'
    ? toldOf(x)
    : {
        ...toldOf({ ...x, state: 'nothing' }),
        id: NOW_ID,
        state: x.stopped ? 'left' : 'open',
        openedAt: ago(0.4),
        until: ago(-1.6),
        endedAt: x.stopped ? new Date().toISOString() : null,
        summary: null,
      }
export function endSleepOf(x: FxSleep, id: string): Answer {
  if (id !== SLEEP_ID && id !== NOW_ID)
    return {
      status: 404,
      body: {
        error: { code: 'not_found', message: 'No Sleep with that id.', howToProceed: 'Check the id.' },
      },
    }
  x.stopped = true
  const {
    summary: _s,
    changes: _c,
    changedPages: _p,
    joined: _j,
    separated: _d,
    waiting: _w,
    undoable: _u,
    ...sleep
  } = nowOf(x) as Json
  return { status: 200, body: { sleep } }
}

export function statusOf(
  x: FxSleep,
  o: { curator: boolean; archived: boolean; enabled: boolean; hours: number },
): Json {
  const on = o.enabled && !o.archived
  const due = on && ['due', 'late', 'undone', 'half'].includes(x.state)
  const from = x.state === 'never' ? ago(-20) : new Date(Date.now() - endedAgo(x) * HOUR + o.hours * HOUR)
  return {
    enabled: o.enabled,
    due,
    since: due && o.curator ? ago(x.state === 'late' ? 76 : 2) : null,
    why: due
      ? ['candidates', 'entries', 'misleading', 'health'].slice(
          0,
          x.state === 'undone' || x.state === 'half' ? 1 : 4,
        )
      : [],
    running: isOn(x) ? { ...RUNNING, since: ago(0.4), until: ago(-1.6) } : null,
    ...(o.curator
      ? {
          counts: due ? { candidates: 2, entries: 20, misleading: 1, health: 7 } : null,
          nextFrom: on ? new Date(from).toISOString() : null,
          last:
            x.state === 'running' && x.stopped
              ? nowOf(x)
              : x.state === 'doing' && isOn(x)
                ? null
                : toldOf(x, !o.archived),
          current: isOn(x) ? nowOf(x) : null,
          keeper: x.keeper ? { by: FACTORY, since: ago(400), late: on && x.state === 'late' } : null,
        }
      : {}),
  }
}

// Its lines in the log, the last first: one a change. That of a change that a person undid, which is no change of it, is with
// them.
export function linesOf(x: FxSleep) {
  const pages = pagesOf(x)
  const end = endedAgo(x)
  if (x.state === 'own') {
    const line = (i: number, change: string, of: string, o: Json = {}) => ({
      id: `log_sleep_${String(i).padStart(2, '0')}`,
      at: ago(end + 0.01 * i),
      actorId: COLE.id,
      actorName: COLE.name,
      kind: 'proposal' as const,
      proposalId: `prp_sleep_${change}`,
      summary: `Applied at once: ${pages.find(([a]) => a === of)?.[1]}`,
      reason: null,
      pages: [of],
      sleep: SLEEP_ID,
      change: `chg_sleep_${change}`,
      own: true,
      ...o,
    })
    return [
      line(0, 'pricing', 'product/pricing', {
        at: ago(end - 1),
        actorId: 'acc_eric',
        actorName: 'Eric',
        kind: 'undo',
        summary: 'Undone: Annual plans',
        own: false,
      }),
      line(1, 'back', 'audience/intros', { kind: 'undo', summary: 'Undone: Writing intros' }),
      ...pages.map(([a], i) => line(i + 2, (a.split('/')[1] as string).replace(/-/g, '_'), a)),
    ]
  }
  return Array.from({ length: changesOf(x) }, (_, i) => {
    const [address, title] = pages[i % pages.length] as [string, string]
    return {
      id: `log_sleep_${String(i).padStart(2, '0')}`,
      at: ago(end + 0.01 * (i + 1)),
      actorId: COLE.id,
      actorName: COLE.name,
      kind: 'proposal' as const,
      proposalId: `prp_sleep_${i}`,
      summary: `Applied at once: ${title}`,
      reason: i % 2 ? null : 'Agents keep using it and no page said it.',
      pages: [address],
      sleep: SLEEP_ID,
      own: true,
    }
  })
}

const refusal = (code: string, notUndone: Json[]): Answer => ({
  status: 409,
  body: {
    error: {
      code,
      message:
        'Some pages changed after this Sleep: "audience/intros" (revision 2, now 3). Nothing was undone.',
      howToProceed:
        'Look at what came after. To undo a page anyway, send again with "overwrite". Or send "partial": true to undo the rest and leave those as they are.',
      pages: [
        {
          address: 'audience/intros',
          changeRevision: 2,
          currentRevision: 3,
          editedBy: 'Ana',
          editedAt: ago(1),
          differs: ['revision'],
          links: [],
        },
      ],
      notUndone,
    },
  },
})

export function undoSleepOf(x: FxSleep, body: Json): Answer {
  const pages = pagesOf(x).map(([a]) => a)
  if (pages.every((a) => x.undone.has(a)) && x.separated >= joinedOf(x))
    return { status: 200, body: { alreadyUndone: true } }
  const over = (body.overwrite as string[] | undefined) ?? []
  const stays: Json[] =
    x.state === 'conflict'
      ? [
          { address: 'audience/intros', why: 'changed', editedBy: 'Ana', editedAt: ago(1) },
          { address: 'product/pricing', why: 'address_taken', other: 'product/plans' },
          { address: 'agents/narrator', why: 'linked', other: 'audience/intros' },
        ].filter((s) => !(over.includes('audience/intros') && s.address !== 'product/pricing'))
      : []
  if (stays.length > 0 && body.partial !== true) return refusal('undo_conflict', stays)
  const going = pages.filter((a) => !x.undone.has(a) && !stays.some((s) => s.address === a))
  for (const a of going) x.undone.add(a)
  const separated = x.separated === 0 ? joinedOf(x) : 0
  x.separated = joinedOf(x)
  x.undoneAt = new Date().toISOString()
  return {
    status: 200,
    body: {
      sleep: SLEEP_ID,
      undone: going.map((address) => ({ address, revision: 4 })),
      notUndone: stays,
      separated: Array.from({ length: separated }, (_, i) => ({
        from: `ent_fx_joined_${i}`,
        to: `ent_fx_same_${i}`,
      })),
      stillRelated: [],
      discarded: [],
      waiting: [],
    },
  }
}
