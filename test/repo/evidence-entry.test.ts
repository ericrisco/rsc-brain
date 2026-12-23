// Spec learning-memory C2 (plan §11.0, «un único punto de entrada»): nothing writes the evidence register or the counts
// of an item but src/domain/evidence.ts, the purge and the migrations. A new path that adds evidence by itself would
// let a count part from its register; this test finds it in the source.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'

const ROOT = new URL('../../', import.meta.url).pathname
const ALLOWED = new Set(['src/domain/evidence.ts', 'src/domain/curation.ts', 'src/domain/wiki/purge.ts'])
const REGISTER = '(?:"?public"?\\.)?"?evidence\\b'
const COUNT = '\\bev_(?:for|against|against_error|used|misleading)\\b'
const WRITES = [
  // The register, with its schema or without, quoted or not.
  new RegExp(
    `\\b(?:(?:INSERT|MERGE)\\s+INTO|UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?|COPY)\\s+(?:ONLY\\s+)?${REGISTER}`,
    'i',
  ),
  // A count set by an UPDATE (before its FROM or its WHERE, where it is only read), or given to a new row.
  new RegExp(
    `\\bUPDATE\\b[^;]{0,80}?\\bSET\\b(?:(?!\\b(?:WHERE|FROM)\\b)[^;])*?${COUNT}(?:[^()=;]*\\))?\\s*=`,
    'i',
  ),
  new RegExp(`\\bINSERT\\s+INTO\\s+(?:[\\w."]|\\$\\{[^}]*\\})+(?:\\s+AS\\s+\\w+)?\\s*\\([^)]*${COUNT}`, 'i'),
  // What keeps the register from being edited, switched off.
  /\bDISABLE\s+TRIGGER\b|\bsession_replication_role\b/i,
  // A count given to a row in the code: a statement of its own, where SQL has a condition (WHERE e.ev_for = 1).
  new RegExp(
    `(?:^|[;{})]|=>)[ \\t]*[\\w$][\\w$.!?[\\]]*(?:\\.|\\[['"])${COUNT}(?:['"]\\])?\\s*(?:[-+*/]|\\?\\?|\\|\\|)?=(?![=>])`,
    'm',
  ),
]

const writes = (text: string) => WRITES.find((re) => re.test(text))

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
      const re = writes(text)
      if (re) found.push(`${rel}: ${re}`)
    }
    assert.deepEqual(found, [])
  })

  it('the check itself finds a write where there should be none, however it is written', () => {
    for (const text of [
      "await db.query('UPDATE entries SET ev_for = ev_for + 1 WHERE id = $1', [id])",
      'UPDATE pages SET title = $2,\n  ev_against = 1 WHERE id = $1',
      'UPDATE entries e SET updated_at = $2, ev_used=0 WHERE id = $1',
      'INSERT INTO entries (id, ev_for) VALUES ($1, 5)',
      `INSERT INTO \${table} (id, ev_for) VALUES ($1, 5)`,
      `INSERT INTO \${kind === "page" ? "pages" : "entries"} AS t (id,\n ev_misleading) VALUES ($1, 5)`,
      `UPDATE \${table} SET ev_for = $2 WHERE id = $1`,
      'UPDATE entries SET (ev_for, ev_against) = (2, 1) WHERE id = $1',
      'UPDATE entries SET (title, ev_for)=ROW($2, 2) WHERE id = $1',
      'ALTER TABLE evidence DISABLE TRIGGER ALL',
      'SET LOCAL session_replication_role = replica',
      '  row.ev_for = 5',
      'if (x) row.ev_for = 5',
      'for (const r of rows) { r.ev_used += 1 }',
      "row['ev_against'] = '2.00'",
      'rows[0].ev_against_error ??= 1',
      'INSERT INTO evidence (brain_id) VALUES ($1)',
      'INSERT INTO public.evidence (brain_id) VALUES ($1)',
      'insert into "evidence" (brain_id) values ($1)',
      'INSERT INTO "public"."evidence" SELECT 1',
      'UPDATE public.evidence SET note = $1',
      'UPDATE ONLY evidence SET note = $1',
      'DELETE FROM public.evidence',
      'DELETE FROM ONLY evidence',
      'TRUNCATE evidence',
      'TRUNCATE TABLE public.evidence',
      'MERGE INTO evidence USING x ON true',
      'COPY public.evidence FROM STDIN',
    ])
      assert.ok(writes(text), text)
  })

  it('and leaves alone what only reads them', () => {
    for (const text of [
      'SELECT ev_for FROM entries',
      'SELECT id FROM entries WHERE ev_for = 1 AND ev_used = 0',
      'UPDATE entries SET title = $2 WHERE id = $1 AND ev_for = 1',
      'SELECT max(at) FROM evidence WHERE brain_id = $1',
      'DELETE FROM evidence_slots WHERE item_id = $1',
      'INSERT INTO entries (id, title) VALUES ($1, $2)',
      'UPDATE entries SET (title, content) = ($2, $3) WHERE (ev_for) = 1',
      'const x = { ev_for: r.ev_for }',
      'SELECT 1 FROM entries e WHERE e.ev_for = 1',
      'SELECT 1 FROM entries e\n WHERE (e.id = $1)\n AND e.ev_for = 1',
      'const same = row.ev_for === 5',
      'if (row.ev_for == 5) return',
      'const f = row.ev_for',
      'rows.filter((r) => r.ev_for >= 2)',
      `INSERT INTO \${table} (id, title) VALUES ($1, $2)`,
    ])
      assert.ok(!writes(text), text)
  })
})
