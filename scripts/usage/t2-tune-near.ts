// Chooses NEAR_SIMILARITY (spec learning-memory B1, plan §11.6.2) from the tuning set only, never from the 100 pairs of
// gate B. Outside the product: it asks a local Ollama for the vectors of each text («title\ncontent», as the product
// embeds an entry) and compares the two texts of each pair by cosine. The rule is fixed here, before any measure:
//   - if every paraphrase is closer than every distinct pair, the threshold is the midpoint, rounded to 2 decimals;
//   - if not, no distinct pair may merge: the threshold is the closest distinct pair plus 0.01, rounded up.
// It prints each pair, the threshold, and checks it against test/fixtures/near-duplicates/README.md: PASS or FAIL.
//
//   node scripts/usage/t2-tune-near.ts [--ollama http://localhost:11434] [--model nomic-embed-text]
import { readFile } from 'node:fs/promises'
import { ollama } from '../../src/meaning/providers.ts'

type Text = { title: string; content: string }
type Pair = { id: string; kind: 'paraphrase' | 'distinct'; sub: string | null; a: Text; b: Text }

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? (process.argv[i + 1] ?? fallback) : fallback
}
const url = arg('--ollama', process.env.RSC_BRAIN_OLLAMA_URL ?? 'http://localhost:11434')
const model = arg('--model', 'nomic-embed-text')
const DIR = new URL('../../test/fixtures/near-duplicates/', import.meta.url)
const say = (s: string) => process.stdout.write(`${s}\n`)

export function choose(paraphrase: number[], distinct: number[]): number {
  const lo = Math.min(...paraphrase)
  const hi = Math.max(...distinct)
  if (lo > hi) return Math.round(((lo + hi) / 2) * 100) / 100
  return Math.ceil((hi + 0.01) * 100) / 100
}

async function main(): Promise<void> {
  const { pairs } = JSON.parse(await readFile(new URL('tuning.json', DIR), 'utf8')) as { pairs: Pair[] }
  const p = ollama(url, model)
  const text = (t: Text) => `${t.title}\n${t.content}`
  const vecs = await p.embed(
    pairs.flatMap((x) => [text(x.a), text(x.b)]),
    { signal: AbortSignal.timeout(120_000) },
  )
  const cos = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0)
  const sims = pairs.map((x, i) => ({ ...x, sim: cos(vecs[2 * i] ?? [], vecs[2 * i + 1] ?? []) }))
  say(`model ${model} at ${url}, ${pairs.length} tuning pairs`)
  for (const s of [...sims].sort((a, b) => b.sim - a.sim))
    say(`${s.sim.toFixed(4)}  ${s.kind.padEnd(10)} ${(s.sub ?? '').padEnd(10)} ${s.id}  ${s.a.title}`)
  const para = sims.filter((s) => s.kind === 'paraphrase').map((s) => s.sim)
  const dist = sims.filter((s) => s.kind === 'distinct').map((s) => s.sim)
  const t = choose(para, dist)
  say(`closest distinct ${Math.max(...dist).toFixed(4)}, farthest paraphrase ${Math.min(...para).toFixed(4)}`)
  say(
    `paraphrases at or above: ${para.filter((v) => v >= t).length}/${para.length}; distinct at or above: ${dist.filter((v) => v >= t).length}/${dist.length}`,
  )
  say(`NEAR_SIMILARITY = ${t.toFixed(2)}`)
  const readme = await readFile(new URL('README.md', DIR), 'utf8').catch(() => '')
  const written = /NEAR_SIMILARITY = (0\.\d{2})\b/.exec(readme)?.[1]
  if (written === t.toFixed(2)) say('the README says the same: PASS')
  else {
    say(`the README says ${written ?? 'nothing'}: FAIL`)
    process.exitCode = 1
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
