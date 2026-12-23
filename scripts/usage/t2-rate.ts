// Usage of T024 (spec learning-memory C5, C2; R4, CA-C11, C12, C20, C21, C24, C26): a key rates what its session was
// shown as useful or misleading. Clean installation, HTTP only; the counts and the stored note are read with psql once
// per check (no route serves them before T026; stated).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-rate.ts [--no-build]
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
type Who = { token?: string; cookie?: string; name: string }
type Err = { error?: { code: string; message: string } }

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-rate ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
const db = new pg.Client({ connectionString: inst.dbUrl })
await db.connect()
try {
  const cora: Who = { token: inst.curator.token, name: 'Cora' }
  const cole: Who = { token: inst.contributor.token, name: 'Cole' }
  const rita: Who = { token: inst.reader.token, name: 'Rita (reader)' }
  const ids: Record<string, string> = {}
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const r = await call(
      cora,
      'POST',
      '/v1/brains/demo/entries',
      { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` },
      (b) => (b.receipt as { entryId: string }).entryId,
    )
    ids[n] = (r.body.receipt as { entryId: string }).entryId
  }
  const counts = async (id: string) => {
    const r = (
      await db.query(
        'SELECT ev_for::text AS f, ev_against::text AS a, ev_misleading AS m FROM entries WHERE id = $1',
        [id],
      )
    ).rows[0] as { f: string; a: string; m: number }
    return `${r.f}/${r.a}/${r.m}`
  }
  const open = async (who: Who) => {
    const s = await call(
      who,
      'POST',
      '/v1/brains/demo/sessions',
      { purpose: 'work' },
      (b) => (b.session as { id: string }).id,
    )
    return (s.body.session as { id: string }).id
  }
  const read = (who: Who, sid: string, id: string) =>
    call(
      who,
      'GET',
      `/v1/entries/${id}?session=${sid}`,
      undefined,
      (b) => (b.entry as { title: string }).title,
    )
  const rate = (who: Who, body: Record<string, unknown>) =>
    call(who, 'POST', '/v1/brains/demo/ratings', body, (b) => b.rated ?? (b as Err).error?.code)

  let sid = await open(cole)
  await read(cole, sid, ids.a as string)
  let r = await rate(cole, { item: ids.a, verdict: 'useful', session: sid })
  check(
    'R4: {rated: true, item, verdict: useful, evidence: counted}; a goes to 1.50 for',
    r.status === 201 &&
      r.body.rated === true &&
      r.body.evidence === 'counted' &&
      (await counts(ids.a as string)) === '1.50/1.00/0',
  )
  r = await rate(cole, { item: ids.a, verdict: 'useful', session: sid })
  check(
    'CA-C11: a second rating in the session → 409 already_rated, the count is the same',
    r.status === 409 &&
      (r.body as Err).error?.code === 'already_rated' &&
      (await counts(ids.a as string)) === '1.50/1.00/0',
  )
  r = await rate(cole, { item: ids.b, verdict: 'useful', session: sid })
  check(
    'CA-C12: b was never shown → 400 not_shown «not shown in this session»',
    r.status === 400 && (r.body as Err).error?.message === 'not shown in this session',
  )
  await read(cole, sid, ids.c as string)
  r = await rate(cole, { item: ids.c, verdict: 'misleading', session: sid })
  check(
    'CA-C20: misleading without a note → 400 note_required, the count is the same',
    r.status === 400 &&
      (r.body as Err).error?.code === 'note_required' &&
      (await counts(ids.c as string)) === '1.00/1.00/0',
  )
  // Built at run time, so no secret-looking literal sits in the source.
  const secret = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
  r = await rate(cole, {
    item: ids.c,
    verdict: 'misleading',
    note: `The token ${secret} is dead.`,
    session: sid,
  })
  const note = String(
    (await db.query("SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'", [ids.c])).rows[0]
      ?.note,
  )
  say(`$ psql: the stored note: ${note}`)
  check(
    'CA-C24: misleading with a note counts 1 against; the secret in the note is redacted',
    r.status === 201 && (await counts(ids.c as string)) === '1.00/2.00/1' && !note.includes(secret),
  )
  await read(cole, sid, ids.d as string)
  await call(
    cole,
    'POST',
    '/v1/brains/demo/entries',
    { type: 'note', title: 'Used d', content: 'Built on d.', sessionId: sid, used: [ids.d] },
    (b) => (b.receipt as { used: unknown }).used,
  )
  r = await rate(cole, { item: ids.d, verdict: 'useful', session: sid })
  check(
    'CA-C21: used when saving and rated useful in the same session → 0.5 once («already counted today»)',
    r.status === 201 &&
      r.body.evidence === 'already counted today' &&
      (await counts(ids.d as string)) === '1.50/1.00/0',
  )
  await call(cole, 'POST', `/v1/sessions/${sid}/end`, undefined, () => 'ended')

  sid = await open(cole)
  await read(cole, sid, ids.e as string)
  await read(cole, sid, ids.f as string)
  await rate(cole, { item: ids.e, verdict: 'useful', session: sid })
  const closed = await call(
    cole,
    'POST',
    `/v1/sessions/${sid}/summary`,
    { content: 'Done.', used: [] },
    (b) => b.closed,
  )
  check(
    'CA-C26: e rated useful, f only read; the close with "used": [] counts only f unused (e 1.50/1.00, f 1.00/1.25)',
    (closed.body.closed as { unused: number }).unused === 1 &&
      (await counts(ids.e as string)) === '1.50/1.00/0' &&
      (await counts(ids.f as string)) === '1.00/1.25/0',
  )

  r = await rate(rita, { item: ids.a, verdict: 'useful' })
  check('a reader → 403', r.status === 403)
  await call(
    cora,
    'POST',
    '/v1/brains',
    { slug: 'private', purpose: 'Only Cora.' },
    (b) => (b.brain as { slug: string })?.slug,
  )
  r = await call(
    cole,
    'POST',
    '/v1/brains/private/ratings',
    { item: ids.a, verdict: 'useful' },
    (b) => (b as Err).error?.code,
  )
  check(
    'a brain Cole is not in → 404 brain_not_found, nothing more said',
    r.status === 404 && (r.body as Err).error?.code === 'brain_not_found',
  )
} finally {
  await db.end()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
