// Usage of T027 (spec learning-memory E, CA-E4): the silence notice. Over HTTP against a clean installation, the same
// day it was installed: sessions close without a word about what they used, and no curator is warned (the first 7 days
// after the memory of use is switched on say nothing); the panel shows no notice and no fact yet. The round the
// server makes every 10 minutes is made here, from the same build, so that saying nothing is an answer: today, and with
// the clock it is given a week ahead, when the curator is told, once. No date is moved in the database (plan §11.X H8).
// «A fact, nothing» and the weeks that follow: test/memory/silence.test.ts, on the World clock.
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-silence.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Pool } from '../../src/db/db.ts'
import type { warnSilence as WarnSilence } from '../../src/domain/silence.ts'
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
const { openPool } = (await import(`${ROOT}dist/db/db.js`)) as { openPool: (url: string) => Pool }
const { warnSilence } = (await import(`${ROOT}dist/domain/silence.js`)) as { warnSilence: typeof WarnSilence }
const db = openPool(inst.dbUrl)
// The brain is there, and no session has closed yet.
const installed = Date.now()
const round = async (at: number) => {
  const told = await warnSilence(db, () => new Date(at), undefined)
  say(`$ the round of the server, at ${new Date(at).toISOString()}: ${told} brains told`)
  return told
}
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
  const notices = async () => {
    const n = await call(coraWeb, 'GET', '/v1/me/notices', undefined, (b) =>
      (b.notices as Json[] | undefined)?.map((x) => x.kind),
    )
    if (n.status !== 200) return -1
    return (n.body.notices as Json[]).filter((x) => x.kind === 'memory_silence').length
  }
  check(
    'three sessions closed with no lists the day of the install: the round tells nobody, no «memory_silence» notice',
    (await round(Date.now())) === 0 && (await notices()) === 0,
  )
  const h = await call(coraWeb, 'GET', '/v1/brains/demo/memory/health?weeks=1', undefined, (b) => b.silence)
  check(
    'the panel: no fact yet, no notice active; the 3 closes count as undeclared',
    JSON.stringify(h.body.silence) === JSON.stringify({ lastFactAt: null, alert: false }) &&
      JSON.stringify(h.body.sessions) === JSON.stringify({ declared: 0, undeclared: 3 }),
  )
  const week = installed + 7 * 86_400_000
  check(
    'a week after the install the same three closes are a week of silence: the curator is told, once',
    (await round(week)) === 1 && (await round(week)) === 0 && (await notices()) === 1,
  )
  say(
    'not run here: «a fact, nothing» and the weeks after — see test/memory/silence.test.ts on the World clock',
  )
} finally {
  await db.close()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
