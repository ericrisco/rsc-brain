// Gate C of spec learning-memory (plan T030; CA-C11, C12, C14, C20, C22, C23; H3): 1 000 facts sent at once over HTTP on
// a clean installation. 20 entries; 50 sessions — 20 of Cora's, 20 of Cole's and 10 steps of one run of a service — each
// shown all 20 and rating each useful, 64 requests in flight at a time. Afterwards every count is 1 plus its register
// (one +0.5 per account, item and day: three accounts), and recount finds nothing: counts, daily slots and the guards of
// each evidence key agree with the lines. Then the abuse cases are refused with their reasons. recount is read straight
// from the database (no route serves it; stated); everything else goes over HTTP.
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-gate-c.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openPool } from '../../src/db/db.ts'
import { recount } from '../../src/domain/evidence.ts'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}
type Json = Record<string, unknown>
type Who = { token?: string; cookie?: string; name: string }

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-gate-c ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
// The bulk goes without a line each (1 000 of them); its outcome is counted and said.
// The server brakes a key that asks too fast (429 with Retry-After): a client waits and asks again, as Factory does.
let braked = 0
const raw = async (
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Json }> => {
  const r = await fetch(`${inst.base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await r.text()
  if (r.status === 429) {
    braked += 1
    await new Promise((ok) => setTimeout(ok, 1000 * Number(r.headers.get('retry-after') ?? 1)))
    return raw(token, method, path, body)
  }
  return { status: r.status, body: (text ? JSON.parse(text) : {}) as Json }
}
const pool = openPool(inst.dbUrl, { max: 2 })
try {
  const cora: Who = { token: inst.curator.token, name: 'Cora' }
  const coraWeb: Who = { cookie: inst.curator.cookie, name: 'Cora (web)' }
  const cole: Who = { token: inst.contributor.token, name: 'Cole' }
  const rita: Who = { token: inst.reader.token, name: 'Rita (reader)' }
  const items: string[] = []
  for (let i = 0; i < 20; i++) {
    const r = await raw(cora.token as string, 'POST', '/v1/brains/demo/entries', {
      type: 'fact',
      title: `Fact ${i}`,
      content: `The fact number ${i} of the gate.`,
    })
    items.push((r.body.receipt as { entryId: string }).entryId)
  }
  say(`> 20 entries written by Cora`)
  const made = await call(
    coraWeb,
    'POST',
    '/v1/admin/services',
    { name: 'Factory', brains: [{ slug: 'demo', role: 'contributor' }] },
    (b) => ({ account: (b.account as Json)?.id }),
  )
  const fab = (made.body.key as { secret: string }).secret
  type S = { token: string; session: string }
  const sessions: S[] = []
  const open = async (token: string, body: Json = { purpose: 'gate' }) =>
    ((await raw(token, 'POST', '/v1/brains/demo/sessions', body)).body.session as { id: string }).id
  for (let i = 0; i < 20; i++)
    sessions.push({ token: cora.token as string, session: await open(cora.token as string) })
  for (let i = 0; i < 20; i++)
    sessions.push({ token: cole.token as string, session: await open(cole.token as string) })
  for (let i = 0; i < 10; i++) {
    const k = await raw(fab, 'POST', '/v1/keys/short', {
      writeBrain: 'demo',
      ref: `run r1 step ${i}`,
      ttlMinutes: 60,
      run: 'r1',
      work: 'task',
    })
    const key = k.body.key as { id: string; secret: string }
    sessions.push({ token: key.secret, session: await open(fab, { forKey: key.id }) })
  }
  say(`> 50 sessions: 20 of Cora, 20 of Cole, 10 steps of the service's run r1`)
  for (const s of sessions)
    for (const id of items) await raw(s.token, 'GET', `/v1/entries/${id}?session=${s.session}`)
  say('> each session shown all 20 entries')

  const jobs = sessions.flatMap((s) =>
    items.map(
      (item) => () =>
        raw(s.token, 'POST', '/v1/brains/demo/ratings', { item, verdict: 'useful', session: s.session }),
    ),
  )
  const outcomes: Record<string, number> = {}
  const started = Date.now()
  let next = 0
  await Promise.all(
    Array.from({ length: 64 }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++] as () => Promise<{ status: number; body: Json }>
        const r = await job()
        const k =
          r.status === 201
            ? `201 ${String(r.body.evidence)}`
            : `${r.status} ${String((r.body.error as Json)?.code)}`
        outcomes[k] = (outcomes[k] ?? 0) + 1
      }
    }),
  )
  say(
    `> ${jobs.length} ratings at once, 64 in flight, in ${Date.now() - started} ms (${braked} braked with 429 and asked again): ${JSON.stringify(outcomes)}`,
  )
  check(
    'every one of the 1 000 was answered: 201 (counted, or why not), or 409 for the later steps of the run (one rating per run and item)',
    jobs.length === 1000 &&
      Object.keys(outcomes).every((k) => k.startsWith('201') || k === '409 already_rated') &&
      outcomes['409 already_rated'] === 9 * 20,
  )
  check('exactly 60 counted: one per item for each of the three accounts', outcomes['201 counted'] === 60)

  const counts = await Promise.all(
    items.map(
      async (id) =>
        (await raw(cora.token as string, 'GET', `/v1/brains/demo/items/${id}/evidence`)).body as {
          counts: Json
          facts: Json[]
        },
    ),
  )
  say(
    `$ counts of the first item over the API: ${JSON.stringify(counts[0]?.counts)}, ${counts[0]?.facts.length} lines`,
  )
  check(
    'CA-C14, C22, C23: every item 2.50 for (1 + 3 × 0.5) and 1.00 against, with 3 lines',
    counts.every((c) => c.counts.for === '2.50' && c.counts.against === '1.00' && c.facts.length === 3),
  )
  const diff = await recount(pool, undefined)
  say(`$ recount (read from the database): ${diff.length} differences`)
  check(
    'H3: recount finds nothing — counts, daily slots and guards agree with the register',
    diff.length === 0,
  )

  const s0 = sessions[0] as S
  const again = await raw(s0.token, 'POST', '/v1/brains/demo/ratings', {
    item: items[0],
    verdict: 'useful',
    session: s0.session,
  })
  check(
    'CA-C11: rating the same item again in a session → 409 already_rated',
    again.status === 409 && (again.body.error as Json)?.code === 'already_rated',
  )
  const fresh = await open(cole.token as string)
  // One Cole never saw (what he saw in the last 24 hours counts as shown to a new session of his).
  const never = (
    (
      await raw(cora.token as string, 'POST', '/v1/brains/demo/entries', {
        type: 'fact',
        title: 'Never shown',
        content: 'Cole never saw this one.',
      })
    ).body.receipt as { entryId: string }
  ).entryId
  const unshown = await raw(cole.token as string, 'POST', '/v1/brains/demo/ratings', {
    item: never,
    verdict: 'useful',
    session: fresh,
  })
  check(
    'CA-C12: an item not shown in the session → 400 not_shown',
    unshown.status === 400 && (unshown.body.error as Json)?.code === 'not_shown',
  )
  const noNote = await raw(cole.token as string, 'POST', '/v1/brains/demo/ratings', {
    item: items[1],
    verdict: 'misleading',
    session: fresh,
  })
  check(
    'CA-C20: misleading without a note → 400 note_required',
    noNote.status === 400 && (noNote.body.error as Json)?.code === 'note_required',
  )
  const reader = await raw(rita.token as string, 'POST', '/v1/brains/demo/ratings', {
    item: items[1],
    verdict: 'useful',
  })
  check('a reader → 403', reader.status === 403)
  await call(
    cora,
    'POST',
    '/v1/brains',
    { slug: 'private', purpose: 'Only Cora.' },
    (b) => (b.brain as Json)?.slug,
  )
  const elsewhere = await raw(cole.token as string, 'POST', '/v1/brains/private/ratings', {
    item: items[1],
    verdict: 'useful',
  })
  check(
    'a brain Cole is not in → 404 brain_not_found',
    elsewhere.status === 404 && (elsewhere.body.error as Json)?.code === 'brain_not_found',
  )
  const after = await recount(pool, undefined)
  check('after the refusals, recount still finds nothing', after.length === 0)
} finally {
  await pool.close()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
