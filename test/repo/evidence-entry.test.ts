// Spec learning-memory C2 (plan §11.0, «un único punto de entrada»): nothing writes the evidence register or the counts
// of an item but src/domain/evidence.ts, the purge and the migrations. A new path that adds evidence by itself would
// let a count part from its register; this test finds it in the source.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'

const ROOT = new URL('../../', import.meta.url).pathname
const ALLOWED = new Set(['src/domain/evidence.ts', 'src/domain/curation.ts', 'src/domain/wiki/purge.ts'])
const WRITES = [
  /INSERT\s+INTO\s+evidence\b/i,
  /UPDATE\s+evidence\b/i,
  /DELETE\s+FROM\s+evidence\b/i,
  /\bev_(?:for|against|against_error|used|misleading)\s*=/,
]

async function* sources(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* sources(p)
    else if (/\.(ts|tsx|sql)$/.test(e.name)) yield p
  }
}

describe('one door to the evidence (spec learning-memory C2)', () => {
  it('only evidence.ts, the purge and the migrations write the register or the counts', async () => {
    const found: string[] = []
    for await (const f of sources(join(ROOT, 'src'))) {
      const rel = relative(ROOT, f)
      if (ALLOWED.has(rel)) continue
      const text = await readFile(f, 'utf8')
      for (const re of WRITES) if (re.test(text)) found.push(`${rel}: ${re}`)
    }
    assert.deepEqual(found, [])
  })

  it('the check itself finds a write where there should be none', () => {
    const text = "await db.query('UPDATE entries SET ev_for = ev_for + 1 WHERE id = $1', [id])"
    assert.ok(WRITES.some((re) => re.test(text)))
    assert.ok(WRITES.some((re) => re.test('INSERT INTO evidence (brain_id) VALUES ($1)')))
    assert.ok(!WRITES.some((re) => re.test('SELECT ev_for FROM entries')))
  })
})
