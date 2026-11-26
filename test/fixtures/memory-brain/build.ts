// The test brain of Memory health (spec learning-memory E, gate E; plan §11.6.2). Fixed before the panel is measured
// (constitution P7): do not edit it, nor expected.json, nor the hand count in README.md. It builds, through the API
// and on the movable clock of a test World, three weeks of use of one brain «mh»:
//   - Cora: curator, a person with a token (the start hook) and an app connection (her agent);
//   - Cole: a contributor with a token;
//   - Fab: a service (contributor) with two runs of two steps — r1 an ordinary job, r2 the compiler (work: compile).
// 12 entries of 4 types (3 too long to fit any context), 3 pages (one written by an agent, citing E5, and left
// unreviewed),
// contexts that serve more than fits, declarations, a session closed without one, a session that closes itself, a
// misleading item with its note, an entry about to expire and a change waiting for review. Every request is checked;
// a refused one throws. The figures it must give are in expected.json, counted by hand in README.md.
//
// The interface takes the World itself (accounts and keys are made by its helpers, then everything goes over HTTP):
// the clock must move across three weeks, which a script against a clean installation cannot do (plan §11.X H8).
import type { Call, World } from '../../helpers/world.ts'

export type BuildWorld = Pick<
  World,
  'person' | 'service' | 'app' | 'member' | 'call' | 'web' | 'callWeb' | 'advance' | 'clock'
>

export const SLUG = 'mh'
export const START = '2026-10-29T10:00:00.000Z'
export const NOW = '2026-11-20T12:00:00.000Z'
// The size every context of this brain is asked with: the 9 short entries, a summary and the map fit; the 3 long
// entries never do.
export const CONTEXT_MAX = 8000

const long = (word: string) =>
  `Reference notes about ${word}, kept whole for the record. ${`This paragraph repeats the details of the ${word} procedure so the entry is far longer than any context. `.repeat(70)}`

// Each entry has one word of its own (an animal), so a search finds exactly it.
export const ENTRIES = [
  { name: 'E1', type: 'decision', title: 'Heron releases ship on Tuesdays', content: 'We ship the heron service on Tuesdays only.' },
  { name: 'E2', type: 'decision', title: 'Otter reviews need two people', content: 'Every otter change is reviewed by two people.' },
  { name: 'E3', type: 'decision', title: 'Badger runbook', content: long('badger') },
  { name: 'E4', type: 'fact', title: 'Kestrel runs in Frankfurt', content: 'The kestrel cluster runs in the Frankfurt region.' },
  { name: 'E5', type: 'fact', title: 'Lynx has no staging', content: 'There is no staging environment for lynx.' },
  {
    name: 'E6',
    type: 'fact',
    title: 'Marten certificate until the 24th',
    content: 'The marten certificate is valid until the 24th.',
    expiresAt: '2026-11-24T00:00:00.000Z',
  },
  { name: 'E7', type: 'learning', title: 'Osprey needs a warm cache', content: 'Osprey is slow until its cache is warm.' },
  { name: 'E8', type: 'learning', title: 'Puffin retries twice', content: 'Puffin uploads succeed on the second try.' },
  { name: 'E9', type: 'learning', title: 'Stoat migration diary', content: long('stoat') },
  { name: 'E10', type: 'note', title: 'Tern owner is Marta', content: 'Ask Marta about anything tern.' },
  { name: 'E11', type: 'note', title: 'Vole dashboard link', content: 'The vole dashboard is in the shared folder.' },
  { name: 'E12', type: 'note', title: 'Wren meeting minutes', content: long('wren') },
] as const

export const PAGES = [
  { name: 'P1', address: 'ibex-guide', title: 'Ibex guide', summary: 'How ibex is run.', body: 'Ibex is run by hand.' },
  { name: 'P2', address: 'jackal-guide', title: 'Jackal guide', summary: 'How jackal is run.', body: 'Jackal runs alone.' },
  { name: 'P3', address: 'narwhal-guide', title: 'Narwhal guide', summary: 'How narwhal is run.', body: 'Narwhal restarts nightly.' },
] as const

export type Ids = {
  brain: string
  accounts: { cora: string; cole: string; fab: string }
  // E1…E12, P1…P3, the summaries SumA (session A), SumB, SumC, SumR1a, SumR1b, SumR2a, SumR2b, SumD, and the step
  // records ST1 (run r1) and ST2 (run r2).
  items: Record<string, string>
  sessions: Record<'S0' | 'SA' | 'SB' | 'SC' | 'S1a' | 'S1b' | 'S2a' | 'S2b' | 'SD' | 'SE', string>
}

function must(r: Call, status: number, what: string): Record<string, unknown> {
  if (r.status !== status) throw new Error(`${what}: expected ${status}, got ${r.status} ${r.text}`)
  return r.body
}

export async function build(w: BuildWorld): Promise<Ids> {
  const to = (iso: string) => {
    const ms = Date.parse(iso) - w.clock().getTime()
    if (ms < 0) throw new Error(`the clock is already past ${iso}`)
    w.advance(ms)
  }
  to(START)
  const items: Record<string, string> = {}
  const sessions = {} as Ids['sessions']
  const cora = await w.person('Cora')
  const cole = await w.person('Cole')
  const fab = await w.service('Fab')
  const b = must(await w.call(cora.key, 'POST', '/v1/brains', { slug: SLUG, purpose: 'Test brain of Memory health.' }), 201, 'brain')
  const brain = String((b.brain as { id: string }).id)
  await w.member(SLUG, cole.id, 'contributor')
  await w.member(SLUG, fab.id, 'contributor')

  const open = async (key: string, what: keyof Ids['sessions'], body: Record<string, unknown> = {}) => {
    const r = must(await w.call(key, 'POST', `/v1/brains/${SLUG}/sessions`, { purpose: what, ...body }), 201, `open ${what}`)
    sessions[what] = String((r.session as { id: string }).id)
    return sessions[what]
  }
  const close = async (key: string, what: keyof Ids['sessions'], summary: string, body: Record<string, unknown> = {}) => {
    const r = must(
      await w.call(key, 'POST', `/v1/sessions/${sessions[what]}/summary`, { content: summary, ...body }),
      201,
      `close ${what}`,
    )
    return String((r.receipt as { entryId: string }).entryId)
  }
  const read = async (key: string, name: string, session?: string) =>
    must(await w.call(key, 'GET', `/v1/entries/${items[name]}${session ? `?session=${session}` : ''}`), 200, `read ${name}`)
  const page = async (key: string, name: 'P1' | 'P2' | 'P3', session: string) => {
    const address = PAGES.find((p) => p.name === name)?.address
    return must(await w.call(key, 'GET', `/v1/brains/${SLUG}/pages/${address}?session=${session}`), 200, `page ${name}`)
  }
  const context = async (key: string, session?: string) =>
    must(
      await w.call(key, 'GET', `/v1/brains/${SLUG}/context?max=${CONTEXT_MAX}${session ? `&session=${session}` : ''}`),
      200,
      'context',
    )
  // A search names no session: "session" filters a search by the session that wrote the entries. It lands in the
  // open session of the key that searches, as every retrieval without a session does.
  const search = async (key: string, q: string) =>
    must(await w.call(key, 'GET', `/v1/search?q=${q}&brains=${SLUG}`), 200, `search ${q}`)
  const ids = (...names: string[]) => names.map((n) => items[n] as string)

  // Week 0 (before the window): Cora writes the 12 entries in a session of her own and ends it; the pages.
  await open(cora.key, 'S0')
  for (const e of ENTRIES) {
    const r = must(
      await w.call(cora.key, 'POST', `/v1/brains/${SLUG}/entries`, { ...e, name: undefined, sessionId: sessions.S0 }),
      201,
      `entry ${e.name}`,
    )
    items[e.name] = String((r.receipt as { entryId: string }).entryId)
    w.advance(60_000)
  }
  must(await w.call(cora.key, 'POST', `/v1/sessions/${sessions.S0}/end`), 200, 'end S0')
  to('2026-10-29T10:30:00.000Z')
  const web = await w.web(cora.id)
  for (const p of PAGES.slice(0, 2)) {
    must(
      await w.callWeb(web, 'POST', `/v1/brains/${SLUG}/wiki/changes`, { op: 'create', type: 'guide', ...p, name: undefined }),
      201,
      `page ${p.name}`,
    )
  }
  to('2026-10-29T10:40:00.000Z')
  const p3 = PAGES[2]
  must(
    await w.call(cole.key, 'POST', `/v1/brains/${SLUG}/proposals`, {
      title: 'Narwhal page',
      ops: [{ op: 'create', type: 'guide', address: p3.address, title: p3.title, summary: p3.summary, body: p3.body, sources: [{ entryId: items.E5 }], reason: 'From practice.' }],
    }),
    201,
    'proposal P3',
  )
  for (const p of PAGES) {
    const r = must(await w.call(cora.key, 'GET', `/v1/brains/${SLUG}/pages/${p.address}`), 200, `id of ${p.name}`)
    items[p.name] = String((r.page as { id: string }).id)
  }

  // Week 1. Session A: Cole asks for the context inside his session and declares three of what he was shown.
  to('2026-11-03T10:00:00.000Z')
  await open(cole.key, 'SA')
  await context(cole.key, sessions.SA)
  to('2026-11-03T10:30:00.000Z')
  items.SumA = await close(cole.key, 'SA', 'Session A: shipped the heron fix.', { used: ids('E1', 'E4', 'E7') })

  // Session B: Cora's start hook asks for the context with her token, before any session; an hour later her agent
  // opens a session with its connection, reads one entry, and declares two (one seen only in the hook's context,
  // CA-C27) and marks one misleading with a note.
  to('2026-11-05T09:00:00.000Z')
  await context(cora.key)
  to('2026-11-05T10:00:00.000Z')
  const coraApp = await w.app(cora.id, [brain])
  await open(coraApp, 'SB')
  to('2026-11-05T10:05:00.000Z')
  await read(coraApp, 'E2', sessions.SB)
  to('2026-11-05T10:30:00.000Z')
  items.SumB = await close(coraApp, 'SB', 'Session B: reviewed the otter process.', {
    used: ids('E2', 'E10'),
    misleading: [{ id: items.E5, note: 'Lynx has had a staging environment since October.' }],
  })

  // Week 2. Session C: Cole searches twice and closes with the summary only: no declaration.
  to('2026-11-10T10:00:00.000Z')
  await open(cole.key, 'SC')
  to('2026-11-10T10:05:00.000Z')
  await search(cole.key, 'badger')
  to('2026-11-10T10:10:00.000Z')
  await search(cole.key, 'ibex')
  to('2026-11-10T10:30:00.000Z')
  items.SumC = await close(cole.key, 'SC', 'Session C: looked around.')

  // Fab's runs. Each step: a short key that says its run and kind of work, a session bound to it, reads by the
  // agent, the step record with its declaration, and the close with the declaration.
  const step = async (
    run: 'r1' | 'r2',
    n: 1 | 2,
    what: 'S1a' | 'S1b' | 'S2a' | 'S2b',
    at: string,
    reads: string[],
    used: string[],
    record?: string,
  ) => {
    to(at)
    const k = must(
      await w.call(fab.key, 'POST', '/v1/keys/short', {
        writeBrain: SLUG,
        ref: `run ${run} step ${n}`,
        ttlMinutes: 60,
        run,
        work: run === 'r2' ? 'compile' : 'task',
      }),
      201,
      `short key ${run}/${n}`,
    )
    const key = k.key as { id: string; secret: string }
    await open(fab.key, what, { forKey: key.id })
    for (const name of reads) {
      w.advance(60_000)
      await read(key.secret, name)
    }
    if (record) {
      w.advance(5 * 60_000)
      const r = must(
        await w.call(key.secret, 'POST', `/v1/brains/${SLUG}/entries`, {
          type: 'step',
          title: `Run ${run}, step ${n}`,
          content: `Step ${n} of run ${run}: read what the brain had on the job, did the work, and wrote this record so the next step knows what was done, what was used and what is left. Nothing failed; nothing was left half done.`,
          used: ids(...used),
        }),
        201,
        `record ${run}/${n}`,
      )
      items[record] = String((r.receipt as { entryId: string }).entryId)
    }
    w.advance(5 * 60_000)
    return close(fab.key, what, `Run ${run}, step ${n}: done.`, { used: ids(...used) })
  }
  items.SumR1a = await step('r1', 1, 'S1a', '2026-11-11T10:00:00.000Z', ['E7', 'E8'], ['E8'], 'ST1')
  items.SumR1b = await step('r1', 2, 'S1b', '2026-11-11T10:30:00.000Z', ['E7'], ['E7'])
  items.SumR2a = await step('r2', 1, 'S2a', '2026-11-12T10:00:00.000Z', ['E1'], ['E1'], 'ST2')
  items.SumR2b = await step('r2', 2, 'S2b', '2026-11-12T10:30:00.000Z', ['E2'], ['E2'])

  // Week 3. Session D: Cole finds an entry, reads the unreviewed page and a reviewed one, rates the reviewed one
  // useful and declares the entry.
  to('2026-11-17T10:00:00.000Z')
  await open(cole.key, 'SD')
  to('2026-11-17T10:05:00.000Z')
  await search(cole.key, 'kestrel')
  to('2026-11-17T10:10:00.000Z')
  await page(cole.key, 'P3', sessions.SD)
  to('2026-11-17T10:15:00.000Z')
  await page(cole.key, 'P1', sessions.SD)
  to('2026-11-17T10:20:00.000Z')
  must(
    await w.call(cole.key, 'POST', `/v1/brains/${SLUG}/ratings`, { item: items.P1, verdict: 'useful', session: sessions.SD }),
    201,
    'rate P1',
  )
  to('2026-11-17T10:40:00.000Z')
  items.SumD = await close(cole.key, 'SD', 'Session D: checked the kestrel region.', { used: ids('E4') })

  // Session E: Cora's agent opens a session, reads one entry, and never closes it; a day later it closes itself.
  to('2026-11-18T10:00:00.000Z')
  const coraApp2 = await w.app(cora.id, [brain])
  await open(coraApp2, 'SE')
  to('2026-11-18T10:05:00.000Z')
  await read(coraApp2, 'E4', sessions.SE)
  to('2026-11-19T12:00:00.000Z')
  // Asking for one's open sessions runs the sweep that closes those idle for 24 hours.
  must(await w.call(cora.key, 'GET', '/v1/me/sessions'), 200, 'idle sweep')

  to(NOW)
  return { brain, accounts: { cora: cora.id, cole: cole.id, fab: fab.id }, items, sessions }
}
