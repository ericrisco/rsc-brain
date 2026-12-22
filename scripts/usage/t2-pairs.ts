// Gate B (spec learning-memory B1; CA-B2, B3, B15), measured on the 100 fixed pairs of
// test/fixtures/near-duplicates/pairs.json, fixed in T016 before this was written, and on the 12 of opposites.json. Clean
// installation, HTTP only. Each pair goes to a brain of its own (so no pair meets another): the curator saves «a», then
// «b»; «b» merged when its receipt says deduplicated with the id of «a», and it was named when the receipt says «a» is
// close in meaning.
//   1. Meaning search off: every «normalized-equal» pair merges (2/2) and nothing else does: no text is lost.
//   2. Meaning search on, with the local Ollama (RSC_BRAIN_OLLAMA_URL, default http://localhost:11434,
//      nomic-embed-text): the same, and at least 38 of the 48 other paraphrases are named.
// A failed measure is written down and parked; the pairs are not changed.
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-pairs.ts [--no-build]
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
const OLLAMA = process.env.RSC_BRAIN_OLLAMA_URL ?? 'http://localhost:11434'
type Text = { title: string; content: string }
type Pair = {
  id: string
  type: string
  kind: 'paraphrase' | 'distinct'
  sub: string | null
  decisive?: string
  a: Text
  b: Text
}

// The pairs were frozen in T016 before the merging was written (constitution P7): a changed file is not this gate. The
// last review changed them for reasons the README gives: it added the opposites (2026-12-22) and moved 8 pairs that differ in
// a sign out of `normalized-equal`, with no change to their texts (2026-12-23).
const FROZEN = {
  'pairs.json': 'a560e7a6d20465e22d7989412ecd24c4d716b6b0ea8f1914daf581e5d3d997aa',
  'tuning.json': '07387e7b7aa49f5eabede5bb0c6d555213f674d0d75de71c24f6655e78b4f998',
  'README.md': '54ba1e95d0a30f40dbe7e132a399da7f8804c6d62938c1df609109c099ea0e8f',
  'opposites.json': '4e18834e6038cce3419d0ce32605bf7b9daa5baeed5ac82e6e5916f7bcae8329',
}
for (const [file, sum] of Object.entries(FROZEN)) {
  const got = createHash('sha256')
    .update(await readFile(new URL(`../../test/fixtures/near-duplicates/${file}`, import.meta.url)))
    .digest('hex')
  if (got !== sum) {
    console.log(`FAIL the frozen ${file} changed: sha256 ${got}, frozen ${sum}`)
    process.exit(1)
  }
}
const load = async (file: string) =>
  (
    JSON.parse(
      await readFile(new URL(`../../test/fixtures/near-duplicates/${file}`, import.meta.url), 'utf8'),
    ) as { pairs: Pair[] }
  ).pairs
const pairs = [...(await load('pairs.json')), ...(await load('opposites.json'))]
const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-pairs ${new Date().toISOString()} · commit ${commit} · ${pairs.length} pairs`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const quiet = api(inst.base)
const call: typeof quiet = (who, method, path, body, show) => quiet(who, method, path, body, show)
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}

// Past the limit of requests of a minute it waits as it is told.
async function patient(url: string, init: RequestInit): Promise<Response> {
  for (;;) {
    const r = await fetch(url, init)
    if (r.status !== 429) return r
    await new Promise((ok) => setTimeout(ok, 1000 * Number(r.headers.get('retry-after') ?? 5)))
  }
}
type Fate = 'merged' | 'named' | 'apart'
async function pass(prefix: string): Promise<Map<string, Fate>> {
  const fates = new Map<string, Fate>()
  const cora = { token: inst.curator.token, name: 'Cora' }
  for (const p of pairs) {
    const slug = `${prefix}${p.id}`
    const b = await patient(`${inst.base}/v1/brains`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cora.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ slug, purpose: `Pair ${p.id}.` }),
    })
    if (b.status !== 201) throw new Error(`brain ${slug}: ${b.status}`)
    const save = async (t: Text) => {
      const r = await patient(`${inst.base}/v1/brains/${slug}/entries`, {
        method: 'POST',
        headers: { authorization: `Bearer ${cora.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ type: p.type, ...t }),
      })
      if (r.status !== 201) throw new Error(`save in ${slug}: ${r.status} ${await r.text()}`)
      return (
        (await r.json()) as {
          receipt: {
            entryId: string
            deduplicated: boolean
            meaning?: string
            similar: { entryId: string; why: string }[]
          }
        }
      ).receipt
    }
    const ra = await save(p.a)
    const rb = await save(p.b)
    const fate =
      rb.deduplicated || rb.entryId === ra.entryId
        ? 'merged'
        : rb.similar.some((x) => x.entryId === ra.entryId && x.why === 'meaning')
          ? 'named'
          : 'apart'
    fates.set(p.id, fate)
    if (rb.meaning === 'unavailable') say(`  ${p.id}: meaning unavailable`)
    say(`  ${p.id} ${p.kind.padEnd(10)} ${(p.sub ?? '').padEnd(16)} ${fate.padEnd(7)} ${p.a.title}`)
  }
  return fates
}
const tally = (m: Map<string, Fate>, fate: Fate, f: (p: Pair) => boolean) => {
  const ps = pairs.filter(f)
  return `${ps.filter((p) => m.get(p.id) === fate).length}/${ps.length}`
}
const equal = (p: Pair) => p.sub === 'normalized-equal'
const other = (p: Pair) => p.kind === 'paraphrase' && !equal(p)
const report = (when: string, m: Map<string, Fate>) => {
  const merged = (f: (p: Pair) => boolean) => tally(m, 'merged', f)
  say(
    `merged: normalized-equal ${merged(equal)}, other paraphrases ${merged(other)}, distinct ${merged((p) => p.kind === 'distinct' && p.sub !== 'opposite')}, opposites ${merged((p) => p.sub === 'opposite')}`,
  )
  check(`CA-B3 (${when}): every normalized-equal pair merges`, merged(equal) === '2/2')
  check(`CA-B2, B15 (${when}): nothing else merges, 0 texts lost`, merged((p) => !equal(p)).startsWith('0/'))
}
try {
  say('## 1. meaning search off')
  report('off', await pass('a'))
  say('## 2. meaning search on (Ollama, nomic-embed-text)')
  const admin = { cookie: inst.admin.cookie, name: 'Cora (admin)' }
  await call(admin, 'PUT', '/v1/admin/meaning/providers/ollama', { url: OLLAMA }, (b) => b.enabled)
  await call(admin, 'PUT', '/v1/admin/meaning', { provider: 'ollama', accept: true }, (b) => ({
    enabled: b.enabled,
    model: b.model,
  }))
  const on = await pass('m')
  report('on', on)
  const named = (f: (p: Pair) => boolean) => tally(on, 'named', f)
  say(
    `named as close in meaning: other paraphrases ${named(other)}, opposites ${named((p) => p.sub === 'opposite')}, same-topic ${named((p) => p.sub === 'same-topic')}, decisive ${named((p) => p.sub === 'decisive')}`,
  )
  check(
    'CA-B3 (on): at least 38 of the 48 other paraphrases are named',
    Number(named(other).split('/')[0]) >= 38,
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
