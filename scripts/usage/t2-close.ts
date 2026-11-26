// Usage of T023 (spec learning-memory B3, C2; CA-B11, B12, C4, C15, C22): a session closes with its summary, lessons,
// what it used and what misled it; partial acceptance; «used» empty subtracts, the summary alone does not; five sessions
// of one account in a day subtract once; a retry answers the same. Clean installation, HTTP only; counts and the snapshot
// read with psql (no route serves them before T026; stated). A session that closes itself after 24 hours needs the clock:
// see test/journal/close.test.ts (CA-C6).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-close.ts [--no-build]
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
type Closed = {
  declared: boolean
  learnings: { status: string }[]
  used: { id: string; status: string; reason?: string }[]
  misleading: { status: string }[]
  unused: number
}

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-close ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
const db = new pg.Client({ connectionString: inst.dbUrl })
await db.connect()
try {
  const cora = { token: inst.curator.token, name: 'Cora' }
  const cole = { token: inst.contributor.token, name: 'Cole' }
  const ids: Record<string, string> = {}
  for (const n of ['a', 'b', 'c', 'd', 'e']) {
    const r = await call(cora, 'POST', '/v1/brains/demo/entries', {
      type: 'fact',
      title: `Fact ${n}`,
      content: `The fact ${n}.`,
    })
    ids[n] = (r.body.receipt as { entryId: string }).entryId
  }
  const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id
  const counts = async (n: string) =>
    (await db.query('SELECT ev_for::text AS f, ev_against::text AS a FROM entries WHERE id = $1', [ids[n]]))
      .rows[0] as {
      f: string
      a: string
    }
  const open = async () =>
    (
      (await call(cole, 'POST', '/v1/brains/demo/sessions', { purpose: 'work' })).body.session as {
        id: string
      }
    ).id
  const read = (n: string) =>
    call(cole, 'GET', `/v1/entries/${ids[n]}`, undefined, (b) => (b.entry as { title: string }).title)
  const close = async (sid: string, body: Record<string, unknown>) =>
    call(cole, 'POST', `/v1/sessions/${sid}/summary`, { content: 'Done.', ...body }, (b) => {
      const c = b.closed as Closed
      return {
        declared: c.declared,
        learnings: c.learnings.map((l) => l.status),
        used: c.used.map((u) => `${name(u.id)}:${u.status}${u.reason ? ` (${u.reason})` : ''}`),
        misleading: c.misleading.map((m) => m.status),
        unused: c.unused,
      }
    })

  let sid = await open()
  for (const n of ['a', 'b', 'c', 'd']) await read(n)
  let r = await close(sid, {
    learnings: [
      { title: 'Warm the cache', content: 'Slow until warm.' },
      { title: 'Ship on Tuesdays', content: 'Releases go out on Tuesdays.' },
    ],
    used: [ids.a, ids.b, ids.c, ids.e],
    misleading: [{ id: ids.d, note: 'It changed last week.' }],
  })
  let c = r.body.closed as Closed
  check(
    'CA-B11, B12: two lessons saved, three used counted, e (never shown) rejected with its reason, one misleading counted',
    c.declared &&
      c.learnings.every((l) => l.status === 'saved') &&
      c.used.filter((u) => u.status === 'counted').length === 3 &&
      c.used.find((u) => u.id === ids.e)?.reason === 'not shown in this session' &&
      c.misleading[0]?.status === 'counted',
  )
  check(
    'the receipt of the summary is still where it was',
    typeof (r.body.receipt as { entryId?: string }).entryId === 'string',
  )
  const snap = await db.query(
    'SELECT count(*)::int AS n, count(*) FILTER (WHERE used)::int AS used FROM session_items WHERE session_id = $1',
    [sid],
  )
  say(`$ psql: session_items of the session ${JSON.stringify(snap.rows[0])}`)
  check(
    'the snapshot keeps the 4 items shown, 3 of them used',
    snap.rows[0].n === 4 && snap.rows[0].used === 3,
  )

  const e0 = await counts('e')
  sid = await open()
  await read('e')
  r = await close(sid, {})
  check(
    'CA-C4: the summary alone: not declared, nothing moves',
    (r.body.closed as Closed).declared === false && JSON.stringify(await counts('e')) === JSON.stringify(e0),
  )
  for (let i = 0; i < 5; i++) {
    sid = await open()
    await read('e')
    await close(sid, { used: [] })
  }
  const e1 = await counts('e')
  say(`$ psql: e before ${JSON.stringify(e0)}, after five sessions with «used: []» ${JSON.stringify(e1)}`)
  check(
    'CA-C4, C22: «used» empty subtracts 0.25, once in the day for five sessions',
    Number(e1.a) - Number(e0.a) === 0.25,
  )

  sid = await open()
  await read('a')
  const body = { content: 'Retried.', used: [ids.a], requestKey: 'close-retry' }
  const one = await call(cole, 'POST', `/v1/sessions/${sid}/summary`, body)
  const lines = (await db.query('SELECT count(*)::int AS n FROM evidence')).rows[0].n
  const two = await call(cole, 'POST', `/v1/sessions/${sid}/summary`, body)
  check(
    'CA-C15: a retry with the same request key answers the same, with no new fact',
    two.text === one.text && (await db.query('SELECT count(*)::int AS n FROM evidence')).rows[0].n === lines,
  )
  say(
    'not run here: CA-C6 (closes itself after 24 hours) — see test/journal/close.test.ts on the World clock',
  )
  c = r.body.closed as Closed
} finally {
  await db.end()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
