// Usage of T025 (spec learning-memory C2, pack rule 2; CA-C17): a purged entry leaves nothing of its own in the memory
// of use, and a wiki purge empties a misleading note that quotes the purged text. Clean installation, HTTP only for
// every action; what is left is read with psql (no route lists evidence rows before T026, and none ever lists slots,
// guards or retrieval rows; stated).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-purge.ts [--no-build]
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
const TABLES: [string, string][] = [
  ['evidence', 'item_id'],
  ['evidence_slots', 'item_id'],
  ['evidence_guards', 'item_id'],
  ['session_marks', 'item_id'],
  ['session_items', 'item_id'],
  ['session_writes', 'item_id'],
  ['trail_items', 'item_id'],
  ['entry_declarations', 'entry_id'],
]

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-purge ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
const db = new pg.Client({ connectionString: inst.dbUrl })
await db.connect()
try {
  const cora: Who = { token: inst.curator.token, name: 'Cora (administration)' }
  const coraWeb: Who = { cookie: inst.curator.cookie, name: 'Cora in the web (administration)' }
  const cole: Who = { token: inst.contributor.token, name: 'Cole' }
  const save = async (who: Who, body: Record<string, unknown>) =>
    (
      (
        await call(
          who,
          'POST',
          '/v1/brains/demo/entries',
          body,
          (b) => (b.receipt as { entryId: string }).entryId,
        )
      ).body.receipt as { entryId: string }
    ).entryId
  const left = async (id: string) => {
    const out: string[] = []
    for (const [t, c] of TABLES) {
      const n = Number(
        (await db.query(`SELECT count(*)::int AS n FROM ${t} WHERE ${c} = $1`, [id])).rows[0]?.n,
      )
      if (n > 0) out.push(`${t} ${n}`)
    }
    const named = Number(
      (await db.query('SELECT count(*)::int AS n FROM entry_declarations WHERE $1 = ANY(used)', [id])).rows[0]
        ?.n,
    )
    if (named > 0) out.push(`named in declarations ${named}`)
    return out
  }

  const x = await save(cora, { type: 'fact', title: 'Port', content: 'The queue listens on port 7071.' })
  const big = await save(cora, {
    type: 'note',
    title: 'Big',
    content: `Long. ${'Filler words here. '.repeat(400)}`,
  })
  const sid = (
    (
      await call(
        cole,
        'POST',
        '/v1/brains/demo/sessions',
        { purpose: 'work' },
        (b) => (b.session as { id: string }).id,
      )
    ).body.session as { id: string }
  ).id
  await call(cole, 'GET', `/v1/brains/demo/context?max=4000&session=${sid}`, undefined, () => 'context')
  await call(
    cole,
    'GET',
    `/v1/entries/${x}?session=${sid}`,
    undefined,
    (b) => (b.entry as { title: string }).title,
  )
  const wrote = await save(cole, {
    type: 'learning',
    title: 'Moved',
    content: 'Moved the queue.',
    sessionId: sid,
    used: [x],
  })
  await call(
    cole,
    'POST',
    '/v1/brains/demo/ratings',
    { item: x, verdict: 'misleading', note: 'The queue listens on port 7071 no more.', session: sid },
    (b) => b.evidence,
  )
  await call(cole, 'POST', `/v1/sessions/${sid}/summary`, { content: 'Done.', used: [] }, (b) => b.closed)
  say(
    `$ psql before: x → ${(await left(x)).join(', ')}; big → ${(await left(big)).join(', ')}; written → ${(await left(wrote)).join(', ')}`,
  )
  check(
    'before: x has evidence, marks, a snapshot row and is named in a declaration; big was served (not shown)',
    (await left(x)).length >= 5 && (await left(big)).some((s) => s.startsWith('trail_items')),
  )

  for (const id of [x, wrote, big])
    await call(
      cora,
      'POST',
      `/v1/entries/${id}/purge`,
      { reason: 'personal data' },
      (b) => b.purged ?? b.joined,
    )
  const after = await Promise.all([x, wrote, big].map(left))
  say(`$ psql after: ${JSON.stringify(after)}`)
  check(
    'CA-C17: x, the entry written and big leave zero rows in evidence, slots, guards, marks, snapshot, «written by», retrievals and declarations',
    after.every((a) => a.length === 0),
  )
  const counts = (
    await db.query(
      `SELECT ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, ev_used AS u, ev_misleading AS m,
              near_hash IS NULL AS near, norm_hash = '' AS norm FROM entries WHERE id = ANY($1)`,
      [[x, wrote, big]],
    )
  ).rows
  check(
    'counts back to 1/1/1/0/0, near-duplicate keys cleared',
    counts.length === 3 &&
      counts.every(
        (r) =>
          r.f === '1.00' && r.a === '1.00' && r.e === '1.00' && r.u === 0 && r.m === 0 && r.near && r.norm,
      ),
  )

  const p = await call(
    coraWeb,
    'POST',
    '/v1/brains/demo/wiki/changes',
    {
      op: 'create',
      address: 'contact',
      type: 'topic',
      title: 'Contact',
      summary: '',
      body: 'Ask Paco Pérez for access.',
      links: [],
    },
    (b) => (b.page as { page: { id: string } }).page.id,
  )
  const pageId = (p.body.page as { page: { id: string } }).page.id
  // Written again: the page stays when its first revision goes, and so does what agents said of it.
  await call(
    coraWeb,
    'POST',
    '/v1/brains/demo/wiki/changes',
    { op: 'edit', address: 'contact', baseRevision: 1, body: 'Ask the desk for access.' },
    () => 'written again',
  )
  const s2 = (
    (
      await call(
        cole,
        'POST',
        '/v1/brains/demo/sessions',
        { purpose: 'work' },
        (b) => (b.session as { id: string }).id,
      )
    ).body.session as { id: string }
  ).id
  await call(cole, 'GET', `/v1/brains/demo/pages/contact?session=${s2}`, undefined, () => 'read')
  await call(
    cole,
    'POST',
    '/v1/brains/demo/ratings',
    { item: pageId, verdict: 'misleading', note: 'Paco Pérez left; ask someone else.', session: s2 },
    (b) => b.evidence,
  )
  const w = await call(
    coraWeb,
    'POST',
    '/v1/brains/demo/wiki/purge',
    { address: 'contact', revision: 1, text: ['Paco Pérez'], reason: 'personal data' },
    (b) => b.scrubbed,
  )
  const notes = (
    await db.query("SELECT note FROM evidence WHERE item_id = $1 AND fact = 'misleading'", [pageId])
  ).rows
  say(`$ psql: the misleading note of the page after the purge: ${JSON.stringify(notes)}`)
  check(
    'a wiki purge of «Paco Pérez» empties the misleading note that quoted it',
    w.status === 200 && notes.length === 1 && notes[0]?.note === '',
  )
} finally {
  await db.end()
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
