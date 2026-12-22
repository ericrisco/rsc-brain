// Makes v0.9.0-undos.sql and v0.9.0-undos.zip: what the real v0.9.0 stored of undos, returns and purges, and its own
// faithful export of that brain, for the tests of the update to v0.10.0 (test/db/upgrade-undos.test.ts) and of an import
// from it (test/ops/import-older-undos.test.ts). It runs in a tree of that version, with a PostgreSQL in RSC_BRAIN_PG_URL:
//   git archive v0.9.0 | tar -x -C <folder>; link node_modules there; copy this file to its test/fixtures/
//   node test/fixtures/v0.9.0-undos.make.ts v0.9.0-undos.zip > v0.9.0-undos.sql
// Every name and text is made up.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { download } from '../helpers/download.ts'
import { type Call, world } from '../helpers/world.ts'

const w = await world()
const ok = (r: Call, status = 200) => {
  if (r.status !== status) throw new Error(`${r.status} ${r.text}`)
  w.advance(60_000)
  return r.body as Record<string, unknown>
}
const cora = await w.person('Cora', { isAdmin: true })
const cole = await w.person('Cole')
const factory = await w.service('Factory')
const hermes = await w.service('Hermes')
ok(await w.call(cora.key, 'POST', '/v1/brains', { slug: 'old', purpose: 'Made by v0.9.0.' }), 201)
for (const a of [cole, factory, hermes]) await w.member('old', a.id, 'contributor')
const web = await w.web(cora.id)
const coleWeb = await w.web(cole.id)
const minted = ok(
  await w.callWeb(coleWeb, 'POST', '/v1/me/tokens', {
    name: 'Cole’s agent',
    perm: 'write',
    brains: ['old'],
    days: 30,
  }),
  201,
).token as { id: string; secret: string }
ok(await w.callWeb(web, 'PUT', `/v1/brains/old/wiki/writers/${minted.id}`))
const key = minted.secret

const propose = async (word: string, ops: unknown[]) =>
  ok(
    await w.call(factory.key, 'POST', '/v1/brains/old/proposals', { title: `About ${word}`, ops }),
    201,
  ) as {
    undo: string
    proposal: { id: string }
  }
const create = (address: string, body = 'Text.') => ({
  op: 'create',
  address,
  type: 'topic',
  title: 'T',
  summary: 'S.',
  body,
  sources: [{ url: 'https://example.com/a' }],
  reason: 'From the docs.',
})
const edit = (address: string, baseRevision: number, body: string) => ({
  op: 'edit',
  address,
  baseRevision,
  body,
  reason: 'Better.',
})
const last = async () =>
  String((await w.db.one('SELECT id FROM wiki_changes ORDER BY created_at DESC, id DESC LIMIT 1'))?.id)
// With a key: the undo is a change of its own, and it is answered.
const undo = async (id: string, comment: string, parts?: number[]) => {
  ok(await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, { comment, ...(parts ? { parts } : {}) }))
  return last()
}
const undoInWeb = async (id: string, comment: string, parts?: number[]) =>
  ok(
    await w.callWeb(web, 'POST', `/v1/wiki/changes/${id}/undo`, { comment, ...(parts ? { parts } : {}) }),
  )
const purge = async (id: string) =>
  ok(await w.callWeb(web, 'POST', `/v1/proposals/${id}/purge`, { reason: 'Personal data.' }))
// A correction a person wrote, that only names a change among its references.
const cite = async (word: string, ref: string) => {
  const r = ok(
    await w.callWeb(web, 'POST', '/v1/brains/old/corrections', {
      title: `Cora on ${word}`,
      content: `Written by hand about ${word}.`,
    }),
    201,
  ) as { receipt: { entryId: string } }
  ok(
    await w.callWeb(web, 'PATCH', `/v1/entries/${r.receipt.entryId}`, { baseRevision: 1, refs: [ref] }),
  )
}

// Undone, undone again and once more by keys, then in the web, where an undo is no change of its own.
const a = await propose('Alphavia', [create('alpha')])
let id = a.undo
for (const n of [1, 2, 3]) id = await undo(id, `Alphavia, round ${n}.`)
await undoInWeb(id, 'Alphavia, by hand.')
await cite('Alphonsia', a.undo)
// Undone by a key, and that undo undone in the web.
const b = await propose('Betavia', [create('beta')])
await undoInWeb(await undo(b.undo, 'Betavia, by a key.'), 'Betavia, by hand.')
// The same chain, purged with v0.9.0, which left some of it.
const c = await propose('Gammavia', [create('gamma')])
await undo(await undo(c.undo, 'Gammavia, once.'), 'Gammavia, twice.')
await purge(c.proposal.id)
// Undone in two parts, each with its comment.
const d = await propose('Deltavia', [create('delta/one'), create('delta/two')])
await undo(d.undo, 'Deltavia, the first part.', [0])
await undo(d.undo, 'Deltavia, the second part.', [1])
// An undo of two pages, undone itself in two times: by a key, and in the web. Only the last time is in the change.
for (const [word, address] of [
  ['Thetavia', 'theta'],
  ['Iotavia', 'iota'],
] as const) {
  const p = await propose(word, [create(`${address}/one`), create(`${address}/two`)])
  const undone = await undo(p.undo, `${word}, both.`)
  for (const part of [0, 1])
    if (address === 'theta') await undo(undone, `${word}, by a key, part ${part}.`, [part])
    else await undoInWeb(undone, `${word}, by hand, part ${part}.`, [part])
}
// Cole's words, somebody else's on top, and those purged: the page says Cole's again.
await propose('Epsilonia', [create('epsilon', 'As it was.')])
ok(
  await w.call(cole.key, 'POST', '/v1/brains/old/proposals', {
    title: 'Epsilonia, by Cole',
    ops: [edit('epsilon', 1, 'What Cole says.')],
  }),
  201,
)
await propose('Epsilonia, by Factory', [edit('epsilon', 2, 'It names Zetaperson.')])
ok(
  await w.callWeb(web, 'POST', '/v1/brains/old/wiki/purge', {
    address: 'epsilon',
    revision: 3,
    text: ['Zetaperson'],
    reason: 'Personal data.',
  }),
)

// Before the export, which leaves a line of its own in the audit and the activity.
const dump = spawnSync(
  process.env.PG_DUMP ?? 'pg_dump',
  [
    '--data-only',
    '--column-inserts',
    '--no-owner',
    '--exclude-table=schema_migrations',
    '--exclude-table=installation',
    w.url,
  ],
  { encoding: 'utf8' },
)
if (dump.status !== 0) throw new Error(dump.stderr)
// Only the rows, whole (a text may hold an empty line): what pg_dump says to psql, and its comments, go.
process.stdout.write(
  dump.stdout
    .slice(dump.stdout.indexOf('INSERT INTO'))
    .split('\n')
    .filter((l) => !/^(--|\\|SET )/.test(l))
    .join('\n')
    .replace(/;\n{2,}/g, ';\n'),
)
const zip = await download(w, { session: web }, '/v1/brains/old/export?format=faithful')
if (zip.status !== 200) throw new Error(String(zip.status))
writeFileSync(process.argv[2] as string, zip.bytes)
await w.close()
