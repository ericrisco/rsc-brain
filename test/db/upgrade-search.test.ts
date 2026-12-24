// Spec rsc-brain-search-at-scale, CA6: a database of 0.9.0 (up to 0036), of 0.10.0 (up to 0040) and of 0.11.0 (up to
// 0042) with pages and entries, then migration 0043. No text, revision or date changes, what is new is found, and any
// text the old columns took, the new ones take.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { HEAVY } from '../fixtures/word-forms.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'
import { updatedFromV09 } from '../helpers/v09.ts'

// The longest text a page takes, of words that are all different, in letters of one and of two bytes.
const longest = (letters: string) => {
  let out = ''
  for (let i = 0; out.length < 120_000; i++) {
    let n = i * 7919 + 1
    let w = ''
    for (let k = 0; k < 5; k++) {
      w += letters[n % letters.length]
      n = Math.floor(n / letters.length)
    }
    out += `${w} `
  }
  return out.slice(0, 120_000)
}
const TEXTS = [
  'La sanció de l’article 7 bis de la norma 18/2026, vegeu INV-2026-014 i v0.9.0.',
  'Sancions i pròrrogues: COL·LECCIÓ, coŀlegi, «cometes», ‘simples’, ′minuts″.',
  "Quotes ' '' \" ` \\ \\' and & | ! ( ) <-> :* 'a':1A",
  'हिन्दी में लिखा गया पाठ। 中文文本，没有空格。 ٣,٥ ½ № ﬁle ⅷ İstanbul',
  'e\u0301e\u0302 sancio\u0301 🚀\u200d✅ \uE000',
  '1/2/3/4/5/6/7/8/9/10/11/12/13/14/15/16/17/18/19/20/21/22/23/24/25 a.b@c.example 1..2 --3-- _4_',
  '',
  // The longest word the old columns kept, and the ones around it.
  [2044, 2045, 2046, 2047].map((n) => 'a'.repeat(n)).join(' '),
  [681, 682, 683].map((n) => '漢'.repeat(n)).join(' '),
  ...HEAVY,
  longest('abcdefghijklmnopqrstuvwxyzç'),
  longest('абвгдежзийклмнопрстуфхцчшщъыьэюя'),
]

const COLUMNS = {
  pages:
    'id, address, title, summary, body, tags, status, revision, reviewed_revision, created_at, updated_at',
  entries: 'id, topic, title, content, tags, state, revision, created_at, updated_at',
  page_revisions: 'page_id, revision, title, summary, body',
}

for (const [release, next] of [
  ['0.9.0', '0037'],
  ['0.10.0', '0041'],
  ['0.11.0', '0043'],
] as const)
  describe(`upgrade from ${release} (migration 0043)`, { skip: skipPg }, () => {
    let t: TestDb
    const stored = async () => {
      const out: Record<string, unknown> = {}
      for (const [table, columns] of Object.entries(COLUMNS))
        out[table] = await t.db.query(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`)
      return out
    }
    const found = async (table: 'pages' | 'entries', q: string) =>
      (
        await t.db.query<{ id: string }>(
          `SELECT id FROM ${table} WHERE search @@ brain_query($1::text[], '{}', '{}') ORDER BY id`,
          [[q]],
        )
      ).map((r) => r.id)

    before(async () => {
      t = await freshDatabase()
      const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
      await migrate(t.db, MIGRATIONS_DIR, {
        until: [...files, ...STEPS.map((s) => s.id)].filter((id) => id < next).sort(),
      })
      const at = new Date('2026-01-02T03:04:05.678Z')
      const q = (sql: string, p: unknown[]) => t.db.query(sql, p)
      await q(
        "INSERT INTO accounts (id, kind, email, name, status, created_at) VALUES ('acc_1', 'person', 'a@example.com', 'A', 'active', $1)",
        [at],
      )
      await q(
        "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_1', 'bb', 'B', 'acc_1', $1, $1)",
        [at],
      )
      await q(
        `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
         VALUES ('crd_1', 'acc_1', 'token', 't', 'h1', 'abcd', 'write', true, $1, $1::timestamptz + interval '1 year')`,
        [at],
      )
      await q(
        `INSERT INTO sessions (id, brain_id, account_id, credential_id, bound, purpose, opened_at, last_activity_at)
         VALUES ('ses_1', 'brn_1', 'acc_1', 'crd_1', false, 'work', $1, $1)`,
        [at],
      )
      for (const [i, text] of TEXTS.entries()) {
        await q(
          `INSERT INTO pages (id, brain_id, address, type, title, summary, body, tags, revision, created_at, updated_at)
           VALUES ($1, 'brn_1', $2, 'topic', $3, $4, $5, $6, 3, $7, $7)`,
          [`pg_${i}`, `a/p-${i}`, text.slice(0, 200) || 'T', text.slice(0, 400), text, ['x', "l'y"], at],
        )
        await q(
          `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind,
             author_id, credential_id, created_at, note)
           VALUES ($1, 3, 'a', 'topic', 'T', '', $2, '{}', 'current', 'direct', 'acc_1', 'crd_1', $3, 'r')`,
          [`pg_${i}`, text, at],
        )
        await q(
          `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, created_at, updated_at)
           VALUES ($1, 'brn_1', 'ses_1', 'note', $2, $3, $4, 'acc_1', $5, $6, $6)`,
          [
            `ent_${i}`,
            `t/${i}`,
            text.slice(0, 100) || 'T',
            text.slice(0, 20_000) || 'x',
            `h${release}${i}`,
            at,
          ],
        )
      }
    })
    after(async () => t.drop())

    it('changes no text, revision or date, and finds what it did not', async () => {
      const old = await stored()
      assert.deepEqual(await found('pages', 'sancions'), ['pg_1'])
      const applied = await migrate(t.db)
      assert.ok(applied.includes('0043_search_at_scale'), applied.join())
      // Only the mark of what somebody had looked at moves, up to where every page is (0049): not what a page says.
      const pages = (old.pages as Array<{ revision: number }>).map((p) => ({
        ...p,
        reviewed_revision: p.revision,
      }))
      assert.deepEqual(await stored(), { ...old, pages })
      for (const table of ['pages', 'entries'] as const) {
        const [a, b] = table === 'pages' ? ['pg_0', 'pg_1'] : ['ent_0', 'ent_1']
        const both = (await found(table, 'sancions')).filter((x) => x === a || x === b)
        assert.deepEqual(both, [a, b], table)
        assert.deepEqual(await found(table, '18/2026'), [a], table)
        assert.deepEqual(await found(table, '0.9.0'), [a], table)
      }
      // Once: a second start does nothing.
      assert.deepEqual(await migrate(t.db), [])
      // The text index is there still, and whole.
      const idx = await t.db.query<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE indexname IN ('pages_search', 'entries_search') ORDER BY 1",
      )
      assert.deepEqual(
        idx.map((x) => x.indexname),
        ['entries_search', 'pages_search'],
      )
    })
  })

describe('a database the real v0.9.0 made, updated', { skip: skipPg }, () => {
  it('is searched as a new one', async () => {
    const w = await updatedFromV09()
    try {
      const rows = await w.db.query<{ same: boolean }>(
        `SELECT search = brain_page_tsv(address, title, summary, body, tags) AS same FROM pages
         UNION ALL SELECT search = brain_entry_tsv(topic, title, content, tags) FROM entries`,
      )
      assert.ok(rows.length > 0)
      assert.ok(rows.every((r) => r.same))
    } finally {
      await w.close()
    }
  })
})
