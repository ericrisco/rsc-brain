// Usage of T021 (spec learning-memory C4, C2; CA-C12 at save, C13, C27): saving an entry with "used" declares what the
// session used; each id is checked against what was shown to the same account (in the session or the 24 hours before
// it opened). Clean installation, HTTP only; the counts are read with psql once per check (no route serves them before
// T026; stated). The renewal of a step of 6 days (CA-B7) needs the clock to move: no date is moved in the database for a
// usage script; test/evidence/declare.test.ts proves it on the World clock.
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-declare.ts [--no-build]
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
type Used = { id: string; status: string; reason?: string }

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-declare ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
const db = new pg.Client({ connectionString: inst.dbUrl })
await db.connect()
try {
  const cora = { token: inst.curator.token, name: 'Cora (token: the start hook)' }
  const coraWeb = { cookie: inst.curator.cookie, name: 'Cora (her agent, another key)' }
  const cole = { token: inst.contributor.token, name: 'Cole' }
  const rita = { token: inst.reader.token, name: 'Rita (reader)' }
  const ids: Record<string, string> = {}
  for (const n of ['a', 'b', 'c', 'd']) {
    const r = await call(
      cora,
      'POST',
      '/v1/brains/demo/entries',
      { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` },
      (b) => (b.receipt as { entryId: string }).entryId,
    )
    ids[n] = (r.body.receipt as { entryId: string }).entryId
  }
  const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id
  const forOf = async (id: string) =>
    String((await db.query('SELECT ev_for::text AS f FROM entries WHERE id = $1', [id])).rows[0]?.f)
  const open = async (who: { token?: string; cookie?: string; name: string }) => {
    const s = await call(
      who,
      'POST',
      '/v1/brains/demo/sessions',
      { purpose: 'work' },
      (b) => (b.session as { id: string }).id,
    )
    return (s.body.session as { id: string }).id
  }
  const save = async (
    who: { token?: string; cookie?: string; name: string },
    body: Record<string, unknown>,
  ) => {
    const r = await call(who, 'POST', '/v1/brains/demo/entries', body, (b) =>
      ((b.receipt as { used?: Used[] }).used ?? []).map(
        (u) => `${name(u.id)}:${u.status}${u.reason ? ` (${u.reason})` : ''}`,
      ),
    )
    return r.body.receipt as { entryId: string; used?: Used[] }
  }

  // Cole reads a and declares a and b.
  let sid = await open(cole)
  await call(
    cole,
    'GET',
    `/v1/entries/${ids.a}?session=${sid}`,
    undefined,
    (b) => (b.entry as { title: string }).title,
  )
  let r = await save(cole, {
    type: 'learning',
    title: 'What I did',
    content: 'Did it.',
    sessionId: sid,
    used: [ids.a, ids.b],
  })
  check(
    'CA-C12: a counts; b, never shown to Cole, is rejected «not shown in this session»; the entry is saved',
    r.used?.[0]?.status === 'counted' &&
      r.used?.[1]?.status === 'rejected' &&
      r.used?.[1]?.reason === 'not shown in this session',
  )
  say(`$ psql: for of a ${await forOf(ids.a as string)}, of b ${await forOf(ids.b as string)}`)
  check(
    'a went to 1.50 for; b stayed at 1.00',
    (await forOf(ids.a as string)) === '1.50' && (await forOf(ids.b as string)) === '1.00',
  )
  const e = await call(cole, 'GET', `/v1/entries/${r.entryId}`, undefined, (b) =>
    (b.entry as { usedDeclared: string[] }).usedDeclared?.map(name),
  )
  check(
    'the entry keeps its declaration (usedDeclared), with only what was accepted',
    JSON.stringify((e.body.entry as { usedDeclared: string[] }).usedDeclared) ===
      JSON.stringify([ids.a]),
  )
  const hidden = await call(rita, 'GET', `/v1/entries/${r.entryId}`, undefined, (b) =>
    Object.keys(b.entry as object).includes('usedDeclared'),
  )
  check(
    'a reader who did not write it does not see the declaration',
    !Object.keys(hidden.body.entry as object).includes('usedDeclared'),
  )

  // CA-C13: what the session wrote.
  const mine = await save(cole, { type: 'learning', title: 'Mine', content: 'Written here.', sessionId: sid })
  await call(cole, 'GET', `/v1/entries/${mine.entryId}`, undefined, () => 'read')
  r = await save(cole, {
    type: 'note',
    title: 'Then',
    content: 'Used my own.',
    sessionId: sid,
    used: [mine.entryId],
  })
  check(
    'CA-C13: what the session wrote gives it no evidence («written in this session»)',
    r.used?.[0]?.reason === 'written in this session',
  )

  // CA-C27: the hook's context with Cora's token, before any session; then her agent (another key) opens one.
  await call(cora, 'GET', '/v1/brains/demo/context?max=128000', undefined, (b) => b.included)
  sid = await open(coraWeb)
  r = await save(coraWeb, {
    type: 'learning',
    title: 'Hooked',
    content: 'Used what the hook showed.',
    sessionId: sid,
    used: [ids.c],
  })
  check(
    'CA-C27: an item of the hook’s context, declared by the session opened after with another key: counted',
    r.used?.[0]?.status === 'counted',
  )

  // Shown only to another account: Cora read d; Cole declares it, with an id that does not exist.
  await call(cora, 'GET', `/v1/entries/${ids.d}`, undefined, () => 'read')
  sid = await open(cole)
  r = await save(cole, {
    type: 'note',
    title: 'Claims',
    content: 'Claims.',
    sessionId: sid,
    used: [ids.d, 'ent_nothere'],
  })
  check(
    'shown only to another account, or not existing: the same rejection, nothing revealed',
    r.used?.every((u) => u.status === 'rejected' && u.reason === 'not shown in this session') === true &&
      (await forOf(ids.d as string)) === '1.00',
  )
  r = await save(cole, { type: 'note', title: 'Nothing used', content: 'Nothing.', sessionId: sid, used: [] })
  const none = await call(
    cole,
    'GET',
    `/v1/entries/${r.entryId}`,
    undefined,
    (b) => (b.entry as { usedDeclared: string[] }).usedDeclared,
  )
  check(
    '«I used nothing» is kept as an empty declaration',
    JSON.stringify((none.body.entry as { usedDeclared: string[] }).usedDeclared) === '[]',
  )
  say(
    'not run here: CA-B7 (a step of 6 days renewed on use) — see test/evidence/declare.test.ts on the World clock',
  )
} finally {
  await db.end()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
