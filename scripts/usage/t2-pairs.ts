// Gate B (spec learning-memory B1; CA-B2, B3, B15), measured on the 100 fixed pairs of
// test/fixtures/near-duplicates/pairs.json, fixed in T016 before this was written. Clean installation, HTTP only. Each
// pair goes to a brain of its own (so no pair meets another): the curator saves «a», then «b»; «b» merged when its
// receipt says deduplicated with the id of «a».
//   1. Meaning search off: every «normalized-equal» pair merges (10/10) and no «distinct» pair does (0/50).
//   2. Meaning search on, with the local Ollama (RSC_BRAIN_OLLAMA_URL, default http://localhost:11434,
//      nomic-embed-text): at least 40/50 «paraphrase» pairs merge and no «distinct» pair does (0/50).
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

// The pairs were frozen in T016 before the merging was written (constitution P7): a changed file is not this gate.
const FROZEN = {
  'pairs.json': 'ba6c32fc4e11d6586f7b28c09e45823876d971670649efc8dde0b6a3d75915ea',
  'tuning.json': '07387e7b7aa49f5eabede5bb0c6d555213f674d0d75de71c24f6655e78b4f998',
  'README.md': 'cedce0a835b45934bccb0f75eb43e7a78d202b71c374445685c6f954a7873955',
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
const { pairs } = JSON.parse(
  await readFile(new URL('../../test/fixtures/near-duplicates/pairs.json', import.meta.url), 'utf8'),
) as {
  pairs: Pair[]
}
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

async function pass(prefix: string): Promise<Map<string, boolean>> {
  const merged = new Map<string, boolean>()
  const cora = { token: inst.curator.token, name: 'Cora' }
  for (const p of pairs) {
    const slug = `${prefix}${p.id.slice(1)}`
    const b = await fetch(`${inst.base}/v1/brains`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cora.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ slug, purpose: `Pair ${p.id}.` }),
    })
    if (b.status !== 201) throw new Error(`brain ${slug}: ${b.status}`)
    const save = async (t: Text) => {
      const r = await fetch(`${inst.base}/v1/brains/${slug}/entries`, {
        method: 'POST',
        headers: { authorization: `Bearer ${cora.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ type: p.type, ...t }),
      })
      if (r.status !== 201) throw new Error(`save in ${slug}: ${r.status} ${await r.text()}`)
      return ((await r.json()) as { receipt: { entryId: string; deduplicated: boolean; meaning?: string } })
        .receipt
    }
    const ra = await save(p.a)
    const rb = await save(p.b)
    const m = rb.deduplicated && rb.entryId === ra.entryId
    merged.set(p.id, m)
    if (rb.meaning === 'unavailable') say(`  ${p.id}: meaning unavailable`)
    say(
      `  ${p.id} ${p.kind.padEnd(10)} ${(p.sub ?? '').padEnd(16)} ${m ? 'MERGED  ' : 'separate'} ${p.a.title}`,
    )
  }
  return merged
}
const tally = (m: Map<string, boolean>, f: (p: Pair) => boolean) => {
  const ps = pairs.filter(f)
  return `${ps.filter((p) => m.get(p.id)).length}/${ps.length}`
}
try {
  say('## 1. meaning search off')
  const off = await pass('a')
  const offNe = tally(off, (p) => p.sub === 'normalized-equal')
  const offDist = tally(off, (p) => p.kind === 'distinct')
  say(
    `normalized-equal merged ${offNe}; paraphrase merged ${tally(off, (p) => p.kind === 'paraphrase')}; distinct merged ${offDist}`,
  )
  check('CA-B3 (off): every normalized-equal pair merges', offNe === '10/10')
  check('CA-B2 (off): no distinct pair merges', offDist.startsWith('0/'))
  say('## 2. meaning search on (Ollama, nomic-embed-text)')
  const admin = { cookie: inst.admin.cookie, name: 'Cora (admin)' }
  await call(admin, 'PUT', '/v1/admin/meaning/providers/ollama', { url: OLLAMA }, (b) => b.enabled)
  await call(admin, 'PUT', '/v1/admin/meaning', { provider: 'ollama', accept: true }, (b) => ({
    enabled: b.enabled,
    model: b.model,
  }))
  const on = await pass('m')
  const para = pairs.filter((p) => p.kind === 'paraphrase' && on.get(p.id)).length
  const onDist = tally(on, (p) => p.kind === 'distinct')
  say(
    `paraphrase merged ${para}/50 (normalized-equal ${tally(on, (p) => p.sub === 'normalized-equal')}); distinct merged ${onDist} (decisive ${tally(on, (p) => p.sub === 'decisive')}, same-topic ${tally(on, (p) => p.sub === 'same-topic')})`,
  )
  say(
    `paraphrases left separate: ${
      pairs
        .filter((p) => p.kind === 'paraphrase' && !on.get(p.id))
        .map((p) => p.id)
        .join(', ') || 'none'
    }`,
  )
  check('CA-B3 (on): at least 40 of the 50 paraphrases merge', para >= 40)
  check('CA-B2, B15 (on): no distinct pair merges', onDist.startsWith('0/'))
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
