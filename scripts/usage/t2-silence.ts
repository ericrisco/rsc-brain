// Usage of T027 (spec learning-memory E, CA-E4): the silence notice. Over HTTP against a clean installation, the same
// day it was installed: sessions close without a word about what they used, and no curator is warned (the first 7 days
// after the memory of use is switched on say nothing); the panel shows no notice and no fact yet. The week of silence,
// the notice to each curator once, and «a fact, nothing» need the clock to move: proven on the World clock in
// test/memory/silence.test.ts (plan §11.X H8: no date is moved in the database for a usage script).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-silence.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}
type Who = { token?: string; cookie?: string; name: string }
type Json = Record<string, unknown>

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-silence ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
try {
  const coraWeb: Who = { cookie: inst.curator.cookie, name: 'Cora (web, curator)' }
  const cole: Who = { token: inst.contributor.token, name: 'Cole' }
  for (let i = 1; i <= 3; i++) {
    const s = (
      (
        await call(
          cole,
          'POST',
          '/v1/brains/demo/sessions',
          { purpose: `job ${i}` },
          (b) => (b.session as { id: string }).id,
        )
      ).body.session as { id: string }
    ).id
    await call(
      cole,
      'POST',
      `/v1/sessions/${s}/summary`,
      { content: `Job ${i} done.` },
      (b) => b.closed ?? 'closed, no lists',
    )
  }
  const n = await call(coraWeb, 'GET', '/v1/me/notices', undefined, (b) =>
    (b.items as Json[] | undefined)?.map((x) => x.kind),
  )
  const kinds = ((n.body.items as Json[] | undefined) ?? []).map((x) => x.kind)
  check(
    'three sessions closed with no lists the day of the install: no «memory_silence» notice for the curator',
    n.status === 200 && !kinds.includes('memory_silence'),
  )
  const h = await call(coraWeb, 'GET', '/v1/brains/demo/memory/health?weeks=1', undefined, (b) => b.silence)
  check(
    'the panel: no fact yet, no notice active; the 3 closes count as undeclared',
    JSON.stringify(h.body.silence) === JSON.stringify({ lastFactAt: null, alert: false }) &&
      JSON.stringify(h.body.sessions) === JSON.stringify({ declared: 0, undeclared: 3 }),
  )
  say(
    'not run here: the week of silence, one notice per curator, «a fact, nothing» — see test/memory/silence.test.ts on the World clock',
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
