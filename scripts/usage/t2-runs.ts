// Usage of T020 (spec learning-memory C2, «Sesión»; CA-C23 on Brain's side, C13 base): a service mints short keys that
// say their run and kind of work; the sessions it opens for them carry both, and a whole run is one evidence key. A
// key without a run is its own session; a compiler step says «compile». Clean installation, HTTP only, except one read
// of session_writes with psql (no route lists it before T026; stated in the transcript).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-runs.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import pg from 'pg'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}
type Session = { id: string; work: string; evidenceKey: string }

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-runs ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
try {
  const admin = { cookie: inst.admin.cookie, name: 'Cora (admin)' }
  const made = await call(
    admin,
    'POST',
    '/v1/admin/services',
    { name: 'Factory', brains: [{ slug: 'demo', role: 'contributor' }] },
    (b) => ({ account: b.account }),
  )
  const fab = { token: (made.body.key as { secret: string }).secret, name: 'Factory (main key)' }
  const fabId = (made.body.account as { id: string }).id
  const runKey = `run:${fabId}:r1`
  const step = async (ref: string, extra: Record<string, unknown>) => {
    const k = await call(
      fab,
      'POST',
      '/v1/keys/short',
      { writeBrain: 'demo', ref, ttlMinutes: 60, ...extra },
      (b) => ({
        id: (b.key as { id: string }).id,
      }),
    )
    const key = k.body.key as { id: string; secret: string }
    const s = await call(fab, 'POST', '/v1/brains/demo/sessions', { forKey: key.id }, (b) => {
      const x = b.session as Session
      return { id: x.id, work: x.work, evidenceKey: x.evidenceKey }
    })
    return { key, session: s.body.session as Session }
  }
  const r1 = [
    await step('run r1 step 1', { run: 'r1', work: 'task' }),
    await step('run r1 step 2', { run: 'r1' }),
    await step('run r1 step 3', { run: 'r1' }),
    await step('run r1 step 4', { run: 'r1' }),
  ]
  check(
    'CA-C23: the four steps of run r1 are four sessions with one evidence key, «run:<account>:r1», of work «task»',
    new Set(r1.map((s) => s.session.id)).size === 4 &&
      r1.every((s) => s.session.evidenceKey === runKey && s.session.work === 'task'),
  )
  const old = [await step('step a', {}), await step('step b', {})]
  check(
    'a key without a run (an older Factory): each session is its own evidence key',
    old.every((s) => s.session.evidenceKey === s.session.id),
  )
  const compile = await step('compile', { run: 'r2', work: 'compile' })
  check('a compiler step says «compile»', compile.session.work === 'compile')
  const bad = await call(fab, 'POST', '/v1/keys/short', {
    writeBrain: 'demo',
    ref: 'x',
    ttlMinutes: 5,
    work: 'play',
  })
  check('an unknown kind of work is refused with 400', bad.status === 400)
  const own = await call(
    { token: inst.contributor.token, name: 'Cole' },
    'POST',
    '/v1/brains/demo/sessions',
    { purpose: 'Tidy the brain', work: 'sleep' },
    (b) => ({ work: (b.session as Session).work }),
  )
  check('a session of one’s own may say its work', (own.body.session as Session).work === 'sleep')
  const writer = { token: r1[0]?.key.secret ?? '', name: 'run r1 step 1 (short key)' }
  const e = await call(
    writer,
    'POST',
    '/v1/brains/demo/entries',
    { type: 'step', title: 'Step one', content: 'Did step one.' },
    (b) => (b.receipt as { entryId: string }).entryId,
  )
  const entryId = (e.body.receipt as { entryId: string }).entryId
  await call(
    writer,
    'POST',
    '/v1/brains/demo/proposals',
    {
      title: 'Run page',
      ops: [
        {
          op: 'create',
          address: 'run-page',
          type: 'topic',
          title: 'Run page',
          summary: '',
          body: 'From the run.',
          sources: [{ entryId }],
          reason: 'Run.',
        },
      ],
    },
    (b) => ({ status: b.status }),
  )
  const c = new pg.Client({ connectionString: inst.dbUrl })
  await c.connect()
  const w = await c.query(
    "SELECT sw.evidence_key, coalesce(e.type, 'page:' || p.address) AS what FROM session_writes sw LEFT JOIN entries e ON e.id = sw.item_id LEFT JOIN pages p ON p.id = sw.item_id WHERE sw.evidence_key = $1 ORDER BY 2",
    [runKey],
  )
  await c.end()
  say(`$ psql: session_writes of the run ${JSON.stringify(w.rows)}`)
  check(
    'C13: what the run wrote — its step entry and the page it applied — is listed under its evidence key',
    w.rows.length === 2 &&
      w.rows.some((r) => r.what === 'step') &&
      w.rows.some((r) => r.what === 'page:run-page'),
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
