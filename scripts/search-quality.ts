// How well and how fast search does in a large brain (spec rsc-brain-search-at-scale, CA5 and CA7): fills a database
// with the made-up company of test/fixtures/company-corpus.ts, runs its fixed searches and says, for each group, how
// many give the page they are for first and among the first five, and how long they take. Runs outside CI:
//   RSC_BRAIN_PG_URL=postgres://… node scripts/search-quality.ts
// BENCH_PAGES sets the size (60 000). BENCH_KEEP=1 leaves the database and prints its address; BENCH_DB=<that address>
// measures it again, updated to this version, without filling it. BENCH_OTHER=<any word> runs another set of searches, its own.
// BENCH_VERBOSE=1 lists what was not found first.
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { Principal } from '../src/auth/principal.ts'
import { resolveKey } from '../src/auth/principal.ts'
import { openPool, type Pool } from '../src/db/db.ts'
import { migrate } from '../src/db/migrate.ts'
import { createAccount } from '../src/domain/accounts.ts'
import { mintPersonToken } from '../src/domain/keys.ts'
import { search } from '../src/domain/search.ts'
import { corpusPage, GROUPS, otherSearches, SLICE, searches } from '../test/fixtures/company-corpus.ts'
import { freshDatabase } from '../test/helpers/pg.ts'

const PAGES = Math.max(SLICE, Number(process.env.BENCH_PAGES ?? 60_000))
const clock = () => new Date()

async function fillDatabase(db: Pool): Promise<void> {
  const acc = await createAccount(db, clock, { kind: 'person', name: 'Bench', email: 'bench@example.com' })
  await db.query(
    `INSERT INTO brains (id, slug, name, created_by, created_at, updated_at)
     VALUES ('brn_bench', 'bench', 'Bench', $1, now(), now())`,
    [acc],
  )
  await db.query(
    "INSERT INTO memberships (brain_id, account_id, role, created_at) VALUES ('brn_bench', $1, 'curator', now())",
    [acc],
  )
  for (let from = 0; from < PAGES; from += 2000) {
    const ps = Array.from({ length: Math.min(2000, PAGES - from) }, (_, i) => corpusPage(from + i))
    await db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5(x.address), 'brn_bench', x.address, x.type, x.title, x.summary, x.body, x.at, x.at
         FROM (SELECT j->>'address' AS address, j->>'type' AS type, j->>'title' AS title, j->>'summary' AS summary,
                      j->>'body' AS body, '2026-12-01'::timestamptz - ((j->>'age') || ' minutes')::interval AS at
                 FROM jsonb_array_elements($1::jsonb) j) x`,
      [JSON.stringify(ps)],
    )
  }
  await db.query(
    'INSERT INTO page_addresses (brain_id, address, page_id, created_at) SELECT brain_id, address, id, created_at FROM pages',
  )
  await db.query('VACUUM ANALYZE pages')
}

async function reader(db: Pool): Promise<Principal> {
  const a = await db.one<{ id: string }>("SELECT id FROM accounts WHERE email = 'bench@example.com'")
  const k = await mintPersonToken(db, clock, {
    accountId: String(a?.id),
    name: 'bench',
    perm: 'read',
    allBrains: true,
    days: 1,
  })
  return resolveKey(db, k.secret, clock(), 'bearer', { userAgent: 'bench' })
}

const at = (times: number[], p: number) =>
  [...times].sort((a, b) => a - b)[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)] ?? 0
const pct = (n: number, of: number) => `${((100 * n) / of).toFixed(1)} %`.padStart(8)
const say = (s: string) => process.stdout.write(`${s}\n`)

const kept = process.env.BENCH_DB
const t = kept ? { url: kept, db: openPool(kept), drop: async () => {} } : await freshDatabase()
try {
  const m0 = performance.now()
  const applied = await migrate(t.db)
  if (kept)
    say(
      `Updated in ${((performance.now() - m0) / 1000).toFixed(1)} s: ${applied.join(', ') || 'nothing to do'}.`,
    )
  else {
    const f0 = performance.now()
    await fillDatabase(t.db)
    say(`Filled with ${PAGES} pages in ${((performance.now() - f0) / 1000).toFixed(1)} s.`)
  }
  const ctx = { db: t.db, clock, who: await reader(t.db) }
  const all = process.env.BENCH_OTHER ? otherSearches(process.env.BENCH_OTHER) : searches()
  say(
    `Searches: ${all.length}, sha256 ${createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 12)}.`,
  )
  // A running server has its cache warm: every search once, not counted.
  const run = (q: string) => search(ctx, { q, brains: ['bench'], in: 'pages' })
  if (!process.env.BENCH_COLD) for (const s of all) await run(s.q)
  const times = new Map<string, number[]>()
  const totals = { first: 0, five: 0 }
  say('group        hit@1    hit@5     p50     p95     max')
  for (const g of GROUPS) {
    const mine = all.filter((s) => s.group === g)
    if (mine.length === 0) continue
    let first = 0
    let five = 0
    const ms: number[] = []
    for (const s of mine) {
      const s0 = performance.now()
      const got = (await run(s.q)).items.map((h) => h.address)
      ms.push(performance.now() - s0)
      const where = got.indexOf(s.expected)
      if (where === 0) first += 1
      if (where >= 0 && where < 5) five += 1
      if (where !== 0 && process.env.BENCH_VERBOSE)
        say(`  ${g} | ${s.q} | wanted ${s.expected}, found at ${where + 1 || '—'}; first: ${got[0]}`)
    }
    times.set(g, ms)
    totals.first += first
    totals.five += five
    const [a, b, c] = [50, 95, 100].map((p) => at(ms, p).toFixed(0).padStart(7))
    say(`${g.padEnd(9)}${pct(first, mine.length)} ${pct(five, mine.length)} ${a} ${b} ${c}`)
  }
  const every = [...times.values()].flat()
  say(
    `${'all'.padEnd(9)}${pct(totals.first, all.length)} ${pct(totals.five, all.length)} ${[50, 95, 100]
      .map((p) => at(every, p).toFixed(0).padStart(7))
      .join(' ')}`,
  )
  const long = at(times.get('long') ?? [], 95)
  say(
    `CA5, 95 % of the long searches: ${long.toFixed(0)} ms, ${long < 1000 ? 'PASS' : 'FAIL'} (limit 1000 ms).`,
  )
  process.exitCode = long < 1000 ? 0 : 1
  if (process.env.BENCH_KEEP) say(`Kept: ${t.url}`)
} finally {
  if (process.env.BENCH_KEEP || kept) await t.db.close()
  else await t.drop()
}
