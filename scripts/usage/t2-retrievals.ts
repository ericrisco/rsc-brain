// Usage of T018 (spec learning-memory C1: CA-C1, C24, C25): every item a context, a search or a read serves is a row of
// its retrieval, with position, way, origin and whether it was shown; a retrieval may name its session. Clean
// installation, HTTP only; meaning search on with the local Ollama of this machine (RSC_BRAIN_OLLAMA_URL, default
// http://localhost:11434, model nomic-embed-text). The 90-day fold is not run here: no date is moved in the database
// for a usage script; test/journal/retrievals.test.ts proves it on the World clock (CA-C25).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-retrievals.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
const OLLAMA = process.env.RSC_BRAIN_OLLAMA_URL ?? 'http://localhost:11434'
const LEAK = `ghp_${'a1B2'.repeat(9)}`
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}
type Item = { position: number; kind: string; id: string; via: string; shown: boolean }
type Line = { id: number; kind: string; query: string | null; sessionId: string | null; items: Item[] }

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-retrievals ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
try {
  const admin = { cookie: inst.admin.cookie, name: 'Cora (admin, web)' }
  const cole = { token: inst.contributor.token, name: 'Cole' }
  const coleWeb = { cookie: inst.contributor.cookie, name: 'Cole' }
  const cora = { token: inst.curator.token, name: 'Cora' }
  await call(admin, 'PUT', '/v1/admin/meaning/providers/ollama', { url: OLLAMA }, (b) => Object.keys(b))
  await call(
    admin,
    'PUT',
    '/v1/admin/meaning',
    { provider: 'ollama', accept: true },
    (b) => b.enabled ?? b.status,
  )
  const ids: Record<string, string> = {}
  const save = async (name: string, body: Record<string, unknown>) => {
    const r = await call(
      cole,
      'POST',
      '/v1/brains/demo/entries',
      body,
      (b) => (b.receipt as { entryId: string }).entryId,
    )
    ids[name] = (r.body.receipt as { entryId: string }).entryId
  }
  for (const n of [1, 2, 3])
    await save(`big${n}`, {
      type: 'note',
      title: `Big ${n}`,
      content: `Long note ${n}. ${'Filler words here. '.repeat(250)}`,
    })
  for (const n of [1, 2, 3, 4, 5])
    await save(`small${n}`, { type: 'fact', title: `Small ${n}`, content: `Short fact ${n}.` })
  const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id
  const trail = async (who: { token?: string; cookie?: string; name: string }) =>
    ((await call(who, 'GET', '/v1/brains/demo/trail?limit=200')).body.items as Line[]) ?? []
  const last = async (who = cole) => (await trail(who)).at(-1) as Line
  const show = (l: Line) =>
    l.items.map((i) => `${i.position}:${name(i.id)}:${i.via}:${i.shown ? 'shown' : 'not shown'}`)

  const c = await call(cole, 'GET', '/v1/brains/demo/context?max=4000', undefined, (b) => ({
    included: b.included,
    omitted: b.omitted,
  }))
  check(
    'the context leaves 3 out',
    JSON.stringify(c.body.omitted) === JSON.stringify({ 'recent entries': 3 }),
  )
  const ctxLine = await last()
  say(`  trail line ${ctxLine.id} (${ctxLine.kind}): ${show(ctxLine).join(' ')}`)
  check(
    'CA-C1: 8 rows of the same retrieval, positions 1 to 8, 5 shown and 3 not, all «recent»',
    ctxLine.kind === 'context' &&
      ctxLine.items.length === 8 &&
      ctxLine.items.map((i) => i.position).join() === '1,2,3,4,5,6,7,8' &&
      ctxLine.items.filter((i) => i.shown).length === 5 &&
      ctxLine.items.filter((i) => !i.shown).every((i) => name(i.id).startsWith('big')) &&
      ctxLine.items.every((i) => i.via === 'recent'),
  )

  await save('retention', {
    type: 'learning',
    title: 'Retention',
    content: 'Retention of viewers drops after the intro.',
  })
  // The vectors are made by the server's worker, once a minute: wait until the search mixes words and meaning.
  let line: Line | undefined
  for (let i = 0; i < 20; i++) {
    const s = await call(cole, 'GET', '/v1/search?brains=demo&in=entries&q=retention', undefined, (b) => ({
      meaning: b.meaning,
      reasons: (b.items as Array<{ title: string; reason: string }>).map((h) => `${h.title}: ${h.reason}`),
    }))
    line = await last()
    if (line.items.some((x) => x.via === 'words+meaning')) break
    if (s.body.meaning !== 'on') break
    await new Promise((r) => setTimeout(r, 10_000))
  }
  say(`  trail line ${line?.id} (search): ${line ? show(line).join(' ') : ''}`)
  check(
    'a search: every result shown; «Retention» found by words and meaning',
    !!line &&
      line.items.every((i) => i.shown) &&
      line.items.some((i) => name(i.id) === 'retention' && i.via === 'words+meaning'),
  )
  await call(cole, 'GET', `/v1/entries/${ids.small1}`, undefined, (b) => (b.entry as { title: string }).title)
  const read = await last()
  say(`  trail line ${read.id} (read): ${show(read).join(' ')}`)
  check(
    'a read by id: one row, «direct», shown',
    read.items.length === 1 && read.items[0]?.via === 'direct' && read.items[0]?.shown,
  )
  await call(
    cole,
    'GET',
    `/v1/search?brains=demo&q=${encodeURIComponent(`token ${LEAK}`)}`,
    undefined,
    () => 'searched',
  )
  const secret = await last()
  say(`  stored query: ${JSON.stringify(secret.query)}`)
  check(
    'CA-C24: the query is stored redacted',
    !String(secret.query).includes(LEAK) && /redacted/.test(String(secret.query)),
  )

  const s = await call(
    cole,
    'POST',
    '/v1/brains/demo/sessions',
    { purpose: 'work' },
    (b) => (b.session as { id: string }).id,
  )
  const sid = (s.body.session as { id: string }).id
  await call(coleWeb, 'GET', `/v1/brains/demo/context?max=4000&session=${sid}`, undefined, (b) => b.omitted)
  const named = await last()
  check('a context asked by another key of the same person names the session', named.sessionId === sid)
  const stranger = await call(cora, 'GET', `/v1/brains/demo/context?session=${sid}`)
  const nothing = await call(cora, 'GET', '/v1/brains/demo/context?session=ses_nothere')
  check(
    'naming someone else’s session answers as a session that does not exist',
    stranger.status === 404 && stranger.text === nothing.text,
  )
  say(
    'not run here: the fold at 90 days (no date is moved in the database; see test/journal/retrievals.test.ts, CA-C25)',
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
