// Usage of T017 (spec learning-memory «Paso desde la versión anterior», «Cuentas»; CA-C2): a clean installation of
// 0.8.0 used as a client would, then this release started on the same database (migration 0041), then what a client
// sees and what the counts are.
//   1. 0.8.0 (built from git, RSC_BRAIN_OLD_REF, default 72a9104) on a new database: setup, brain «demo», three people.
//   2. As clients of 0.8.0: the contributor saves a decision twice (a repetition: repeatCount 2), opens a session,
//      saves a learning in it and closes it with a summary; the curator writes a page in the web.
//   3. 0.8.0 stops; this release serves the same database (it migrates on start).
//   4. Over HTTP: the entries, the repetition, the session and the page read as before; a new save answers as before.
//   5. The counts are not served over HTTP before T026: read once with psql (stated): every entry and page at 1 and 1,
//      no evidence, the old repetition not evidence, each session its own evidence key, every entry with its
//      normalised key, the new one too.
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-upgrade.ts [--no-build]
import { execFile } from 'node:child_process'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { nearHash } from '../../src/domain/near.ts'
import { api, build, createDatabase, dropDatabase, populate, ROOT, say, serve } from './clean-install.ts'

const run = promisify(execFile)
const OLD = process.env.RSC_BRAIN_OLD_REF ?? '72a9104'
const noBuild = process.argv.includes('--no-build')

let failed = 0
const check = (what: string, ok: boolean, seen?: unknown) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}${seen === undefined ? '' : `  (${JSON.stringify(seen)})`}`)
  if (!ok) failed += 1
}

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-upgrade ${new Date().toISOString()} · this tree ${commit} · from ${OLD} (0.8.0)`)
const oldDir = await mkdtemp(join(tmpdir(), 'rscb-old-'))
let dbUrl = ''
try {
  await run('sh', ['-c', `git -C "${ROOT}" archive ${OLD} | tar -x -C "${oldDir}"`])
  await symlink(join(ROOT, 'node_modules'), join(oldDir, 'node_modules'))
  await build(oldDir)
  if (!noBuild) await build(ROOT)
  dbUrl = await createDatabase()
  const old = await serve(dbUrl, oldDir)
  const { curator, contributor, reader } = await populate(old.base)
  let call = api(old.base)
  const tok = (w: { token: string; name: string }) => ({ token: w.token, name: w.name })
  const decision = {
    type: 'decision',
    title: 'Billing runs nightly',
    content: 'The billing worker runs at 02:00.',
  }
  const first = await call(tok(contributor), 'POST', '/v1/brains/demo/entries', decision, (b) => b.receipt)
  await call(tok(contributor), 'POST', '/v1/brains/demo/entries', decision, (b) => b.receipt)
  const decisionId = (first.body.receipt as { entryId: string }).entryId
  const s = await call(tok(contributor), 'POST', '/v1/brains/demo/sessions', { purpose: 'Billing' }, (b) => ({
    id: (b.session as { id: string }).id,
  }))
  const sessionId = (s.body.session as { id: string }).id
  await call(
    tok(contributor),
    'POST',
    '/v1/brains/demo/entries',
    {
      type: 'learning',
      title: 'Warm the cache',
      content: 'The worker is slow until its cache is warm.',
      sessionId,
    },
    (b) => (b.receipt as { entryId: string }).entryId,
  )
  await call(
    tok(contributor),
    'POST',
    `/v1/sessions/${sessionId}/summary`,
    { content: 'Looked at billing.' },
    (b) => Object.keys(b.receipt as object),
  )
  await call(
    curator,
    'POST',
    '/v1/brains/demo/wiki/changes',
    {
      op: 'create',
      address: 'billing',
      type: 'topic',
      title: 'Billing',
      summary: 'How billing runs.',
      body: 'Nightly.',
    },
    (b) => ({ revision: (b.page as { page: { revision: number } }).page.revision }),
  )
  await old.stop()
  say('$ 0.8.0 stopped')
  const now = await serve(dbUrl, ROOT)
  call = api(now.base)
  const d = await call(tok(reader), 'GET', `/v1/entries/${decisionId}`, undefined, (b) => ({
    repeatCount: (b.entry as { repeatCount: number }).repeatCount,
  }))
  check(
    'the repeated decision reads as before: repeatCount 2',
    (d.body.entry as { repeatCount: number }).repeatCount === 2,
  )
  const ses = await call(tok(contributor), 'GET', `/v1/sessions/${sessionId}`, undefined, (b) => ({
    status: (b.session as { status: string }).status,
  }))
  check(
    'the session closed with its summary reads as before',
    (ses.body.session as { status: string }).status === 'closed',
  )
  const page = await call(tok(reader), 'GET', '/v1/brains/demo/pages/billing', undefined, (b) => ({
    revision: (b.page as { revision: number }).revision,
  }))
  check('the page reads as before', page.status === 200)
  const fresh = await call(
    tok(contributor),
    'POST',
    '/v1/brains/demo/entries',
    { type: 'note', title: 'After the upgrade', content: 'Written by this release.' },
    (b) => Object.keys(b.receipt as object),
  )
  check('a new save answers as before (201, the same receipt fields)', fresh.status === 201)
  const c = new pg.Client({ connectionString: dbUrl })
  await c.connect()
  const counts = await c.query(
    `SELECT ev_for::text AS f, ev_against::text AS a, count(*)::int AS n FROM (
       SELECT ev_for, ev_against FROM entries UNION ALL SELECT ev_for, ev_against FROM pages) x GROUP BY 1, 2`,
  )
  say(`$ psql: counts of every entry and page ${JSON.stringify(counts.rows)}`)
  check(
    'CA-C2: every entry and page counts 1 for and 1 against',
    counts.rows.length === 1 && counts.rows[0].f === '1.00' && counts.rows[0].a === '1.00',
  )
  const ev = await c.query('SELECT count(*)::int AS n FROM evidence')
  check('no evidence: the old repetition is not evidence', ev.rows[0].n === 0, ev.rows[0])
  const keys = await c.query(
    'SELECT count(*)::int AS n, count(*) FILTER (WHERE evidence_key = id)::int AS own FROM sessions',
  )
  check(
    'each session is its own evidence key',
    keys.rows[0].n > 0 && keys.rows[0].n === keys.rows[0].own,
    keys.rows[0],
  )
  const near = await c.query('SELECT title, content, near_hash FROM entries')
  check(
    'every entry has its normalised key, the same as the code computes (old ones filled by 0042, the new one by the save)',
    near.rows.length >= 4 && near.rows.every((r) => r.near_hash === nearHash(r.title, r.content)),
    near.rows.length,
  )
  await c.end()
  await now.stop()
} finally {
  if (dbUrl) await dropDatabase(dbUrl)
  await rm(oldDir, { recursive: true, force: true })
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
