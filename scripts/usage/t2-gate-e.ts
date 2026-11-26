// Usage of T026, gate E (spec learning-memory E, C2; CA-C19, E1, E2, E3, E5, E8): Memory health and the evidence of an
// item, over HTTP against a clean installation, on a subset made the same day (plan §11.X H8: the three-week figures
// are proven on the World clock by test/memory/health.test.ts; no date is moved here). The curator reads the panel with
// her token and with her web session (the same answer), and the web renders it in a browser: every figure, cut row,
// most used title and misleading note on the screen is the API's (CA-E2; closing review T2-T3).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-gate-e.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'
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
say(`# t2-gate-e ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
try {
  const cora: Who = { token: inst.curator.token, name: 'Cora (token)' }
  const coraWeb: Who = { cookie: inst.curator.cookie, name: 'Cora (web)' }
  const cole: Who = { token: inst.contributor.token, name: 'Cole (contributor)' }
  const rita: Who = { token: inst.reader.token, name: 'Rita (reader)' }
  const ids: Record<string, string> = {}
  for (const n of ['E1', 'E2', 'E3']) {
    const r = await call(
      cora,
      'POST',
      '/v1/brains/demo/entries',
      { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` },
      (b) => (b.receipt as { entryId: string }).entryId,
    )
    ids[n] = (r.body.receipt as { entryId: string }).entryId
  }
  const open = async (who: Who) =>
    (
      (
        await call(
          who,
          'POST',
          '/v1/brains/demo/sessions',
          { purpose: 'work' },
          (b) => (b.session as { id: string }).id,
        )
      ).body.session as { id: string }
    ).id
  const read = (who: Who, sid: string, n: string) =>
    call(who, 'GET', `/v1/entries/${ids[n]}?session=${sid}`, undefined, () => n)

  const a = await open(cole)
  await read(cole, a, 'E1')
  await read(cole, a, 'E2')
  await call(
    cole,
    'POST',
    `/v1/sessions/${a}/summary`,
    { content: 'Used E1.', used: [ids.E1] },
    (b) => b.closed,
  )
  const b = await open(cole)
  await read(cole, b, 'E3')
  await call(
    cole,
    'POST',
    '/v1/brains/demo/ratings',
    { item: ids.E3, verdict: 'misleading', note: 'E3 is out of date.', session: b },
    (x) => x.evidence,
  )
  await call(
    cole,
    'POST',
    `/v1/sessions/${b}/summary`,
    { content: 'Only the summary.' },
    (x) => x.closed ?? 'no declaration',
  )

  const h = await call(coraWeb, 'GET', '/v1/brains/demo/memory/health?weeks=4', undefined, (x) => ({
    usage: (x.usage as Json)?.rate,
    sessions: x.sessions,
  }))
  const hk = await call(
    cora,
    'GET',
    '/v1/brains/demo/memory/health?weeks=4',
    undefined,
    () => 'same call with the token',
  )
  const H = h.body as Json
  const usage = H.usage as Json
  check(
    'the web session and the token get the same answer from the API',
    h.status === 200 && JSON.stringify(H) === JSON.stringify(hk.body),
  )
  check(
    'CA-E1: rate 1 of 2 (E1 used, E2 shown and not used), by way «direct», by type «fact»',
    usage.rate === 0.5 &&
      usage.used === 1 &&
      usage.shown === 2 &&
      JSON.stringify(usage.byVia) === JSON.stringify([{ key: 'direct', used: 1, shown: 2, rate: 0.5 }]) &&
      JSON.stringify(usage.byType) === JSON.stringify([{ key: 'fact', used: 1, shown: 2, rate: 0.5 }]),
  )
  // CA-E2: the screen itself, rendered in a browser with Cora's web session, against the API's default window.
  const hw = (await call(coraWeb, 'GET', '/v1/brains/demo/memory/health', undefined, () => 'for the screen'))
    .body as Json
  const browser = await chromium.launch()
  try {
    const ctx = await browser.newContext()
    const [name, ...value] = (inst.curator.cookie.split(';')[0] as string).split('=')
    await ctx.addCookies([{ name: name as string, value: value.join('='), url: inst.base }])
    const page = await ctx.newPage()
    await page.goto(`${inst.base}/b/demo/memory`)
    await page.getByRole('heading', { level: 1, name: 'Memory use' }).waitFor()
    say('> browser: GET /b/demo/memory as Cora (web) -> rendered')
    type Cut = { key: string; used: number; shown: number; rate: number | null }
    const u = hw.usage as {
      rate: number | null
      used: number
      shown: number
      byType: Cut[]
      byVia: Cut[]
      byOrigin: Cut[]
    }
    const pct = (r: number | null) => (r === null ? '-' : `${Math.round(r * 100)}%`)
    const want = (cuts: Cut[]) => cuts.map((c) => `${c.used} of ${c.shown} | ${pct(c.rate)}`).sort()
    const seen: Record<string, string[]> = {}
    for (const t of ['By type', 'By how it was found', 'By origin'])
      seen[t] = (
        await page
          .getByRole('table', { name: t, exact: true })
          .locator('tbody tr')
          .evaluateAll((trs) =>
            trs.map((tr) => {
              const td = [...tr.querySelectorAll('td')].map((x) => (x.textContent ?? '').trim())
              return `${td[0]} | ${td[1]?.includes('%') ? td[1] : '-'}`
            }),
          )
      ).sort()
    const figures = (await page.getByRole('region', { name: 'Key figures' }).textContent()) ?? ''
    const most = await page
      .getByRole('region', { name: 'Most used' })
      .locator('.list-title a')
      .allTextContents()
    const notes = await page
      .getByRole('region', { name: 'What misled agents' })
      .locator('li > p:not(.list-title):not(.meta):not(.memory-acts)')
      .allTextContents()
    say(`  screen: ${JSON.stringify({ figures: figures.slice(0, 60), cuts: seen, most, notes })}`)
    check(
      'CA-E2: the screen shows the API’s rate, used of shown, every cut row, the most used and the notes',
      figures.includes(pct(u.rate)) &&
        figures.includes(`${u.used} of ${u.shown} items`) &&
        JSON.stringify(seen['By type']) === JSON.stringify(want(u.byType)) &&
        JSON.stringify(seen['By how it was found']) === JSON.stringify(want(u.byVia)) &&
        JSON.stringify(seen['By origin']) === JSON.stringify(want(u.byOrigin)) &&
        JSON.stringify(most) === JSON.stringify((hw.mostUsed as Json[]).map((m) => m.title)) &&
        JSON.stringify(notes) === JSON.stringify((hw.misleading as Json[]).map((m) => m.note)),
    )
  } finally {
    await browser.close()
  }
  check(
    'CA-E8: one declared session, one closed without a declaration',
    JSON.stringify(H.sessions) === JSON.stringify({ declared: 1, undeclared: 1 }),
  )
  const weeks = H.weeks as Json[]
  check(
    'the series has the 4 weeks asked; this week: 3 facts (used, unused, misleading)',
    weeks.length === 4 && weeks[3]?.facts === 3 && weeks[3]?.declared === 1,
  )
  const mis = (H.misleading as Json[])[0] as Json & { links: Json }
  check(
    'CA-E5: the misleading E3 with its note and links to correct, edit and forget it',
    (H.misleading as Json[]).length === 1 &&
      mis.id === ids.E3 &&
      mis.note === 'E3 is out of date.' &&
      mis.links.correct === `/b/demo/journal/correct?entry=${ids.E3}` &&
      mis.links.edit === `/b/demo/journal/entries/${ids.E3}`,
  )
  check(
    'moved: 3 entries; most used: E1 at 1.50 for',
    JSON.stringify(H.moved) === JSON.stringify({ entries: 3, pages: 0 }) &&
      JSON.stringify((H.mostUsed as Json[]).map((m) => [m.id, m.for])) === JSON.stringify([[ids.E1, '1.50']]),
  )
  check(
    'later figures are empty with the tranche they arrive in',
    H.candidates === null &&
      H.sleep === null &&
      JSON.stringify(H.availableFrom) === JSON.stringify({ candidates: 'tranche 3', sleep: 'tranche 4' }),
  )
  const c403 = await call(
    cole,
    'GET',
    '/v1/brains/demo/memory/health',
    undefined,
    (x) => (x as { error?: Json }).error?.code,
  )
  const r403 = await call(
    rita,
    'GET',
    '/v1/brains/demo/memory/health',
    undefined,
    (x) => (x as { error?: Json }).error?.code,
  )
  check('CA-E3: a contributor and a reader → 403', c403.status === 403 && r403.status === 403)
  await call(
    cora,
    'POST',
    '/v1/brains',
    { slug: 'private', purpose: 'Only Cora.' },
    (x) => (x.brain as Json)?.slug,
  )
  const none = await call(
    cole,
    'GET',
    '/v1/brains/private/memory/health',
    undefined,
    (x) => (x as { error?: Json }).error?.code,
  )
  const missing = await call(
    cole,
    'GET',
    '/v1/brains/no-such/memory/health',
    undefined,
    (x) => (x as { error?: Json }).error?.code,
  )
  check(
    'CA-E3: a brain Cole is not in answers byte for byte as one that does not exist',
    none.status === 404 && JSON.stringify(none.body) === JSON.stringify(missing.body),
  )

  const ec = await call(
    coraWeb,
    'GET',
    `/v1/brains/demo/items/${ids.E3}/evidence`,
    undefined,
    (x) => x.counts,
  )
  const eo = await call(cole, 'GET', `/v1/brains/demo/items/${ids.E3}/evidence`, undefined, (x) => ({
    counts: x.counts,
    facts: (x.facts as Json[]).length,
  }))
  const er = await call(rita, 'GET', `/v1/brains/demo/items/${ids.E3}/evidence`, undefined, (x) => ({
    counts: x.counts,
    facts: (x.facts as Json[]).length,
  }))
  check(
    'CA-C19: the curator sees the counts of E3 (1.00 for, 2.00 against, 2.00 as error)',
    JSON.stringify(ec.body.counts) === JSON.stringify({ for: '1.00', against: '2.00', againstError: '2.00' }),
  )
  check(
    'CA-C19: Cole sees his one line and no counts; Rita, who did nothing, sees none',
    eo.body.counts === null &&
      (eo.body.facts as Json[]).length === 1 &&
      er.body.counts === null &&
      (er.body.facts as Json[]).length === 0,
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
