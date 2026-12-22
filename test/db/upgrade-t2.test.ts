// Spec learning-memory «Paso desde la versión anterior», «Cuentas» (plan §11.3.1, T017): a database of each release that
// may be updated to this one (0.8.x: up to 0035; 0.9.0: up to 0036; 0.10.0: up to 0040) with entries, pages, sessions of
// every kind, keys and trail, then migration 0041. Every entry and page
// starts at 1 for and 1 against (CA-C2), an old repetition is not evidence, each session is its own evidence key, the
// normalised key of every entry is the one the code computes, and the evidence register cannot be edited.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { nearHash, nearNormalize } from '../../src/domain/near.ts'

describe('nearNormalize on every script (review round 1, E3)', () => {
  it('letters and marks of any alphabet stay whole; digits of any system keep their separators; an emoji is said', () => {
    assert.equal(nearNormalize('हिन्दी में लिखा गया पाठ। दूसरा वाक्य'), 'हिन्दी में लिखा गया पाठ। दूसरा वाक्य')
    assert.equal(nearNormalize('Arabic-Indic digits ٣,٥ and ١٢٣'), 'arabic-indic digits ٣,٥ and ١٢٣')
    assert.equal(nearNormalize('中文文本，没有空格。'), '中文文本，没有空格。')
    assert.equal(nearNormalize('Café NAÏVE'), 'café naïve')
    assert.equal(nearNormalize('Deploy 🚀 done ✅ (finally)'), 'deploy 🚀 done ✅ (finally)')
    assert.equal(nearNormalize('Pin to 8.11.3, then 3,5 kg at 03:00.'), 'pin to 8.11.3, then 3,5 kg at 03:00')
  })
})

import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'

const DAY = 86_400_000

// Texts where SQL and code could part ways: case outside ASCII, list signs, numbers and versions, compatibility forms
// (NFKC), final sigma, dotted capital I, punctuation of every kind, tabs and new lines.
export const FIXED_TEXTS = [
  'Retry the flaky upload test\n- Run the upload test twice before calling it broken; the first run warms the cache.',
  'RETRY THE FLAKY UPLOAD TEST.\n  * run the upload test twice before calling it broken;   the first run warms the cache',
  'Las migraciones largas necesitan un LOCK_TIMEOUT\n1. Sin lock_timeout, una migración que espera un bloqueo… ¡cuelga!',
  'ÁRBOL Ñandú ÉXITO — Über straße',
  'Pin the pg driver to 8.11.3; v18 and node:22.4-alpine; 3,5 kg at 03:00. Not 1.2.',
  'Full-width ＡＢＣ　１２３ and ligature ﬁle and ① circled',
  'ΟΔΟΣ Σίσυφος ends in Σ',
  'İstanbul DİYARBAKIR',
  '"Quoted" (parens) [brackets] {braces} <angles> #hash @at $dollar %pct ^caret &amp *star _under +plus =eq |pipe ~tilde `tick` \\back /slash',
  '• bullet one\n\t• bullet two\n12. twelfth\n-not a list\n- a list',
  '...leading dots, trailing commas,,, and a.b.c without digits; 1.a and a.1',
  '   spaced\t\tout\n\n\nlines   ',
  // Review round 1 (E3): other scripts, other digits, emoji.
  'हिन्दी में लिखा गया पाठ। दूसरा वाक्य',
  'Arabic-Indic digits ٣,٥ and ١٢٣',
  '中文文本，没有空格。日本語のテキスト',
  'Café NAÏVE résumé',
  'Deploy 🚀 done ✅ (finally)',
]

async function upToRelease(next: string): Promise<string[]> {
  const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
  return [...files, ...STEPS.map((s) => s.id)].filter((id) => id < next).sort()
}

for (const [release, next] of [
  ['0.8.3', '0036'],
  ['0.9.0', '0037'],
  ['0.10.0', '0041'],
] as const)
  describe(`upgrade from ${release} (migration 0041)`, { skip: skipPg }, () => {
    let t: TestDb
    let applied: string[] = []
    const old = new Date(Date.now() - 30 * DAY)

    before(async () => {
      t = await freshDatabase()
      await migrate(t.db, MIGRATIONS_DIR, { until: await upToRelease(next) })
      const q = (sql: string, p: unknown[] = []) => t.db.query(sql, p)
      await q(
        `INSERT INTO accounts (id, kind, email, name, status, created_at) VALUES
        ('acc_con', 'person', 'con@example.com', 'Con', 'active', $1),
        ('acc_svc', 'service', NULL, 'Factory', 'active', $1)`,
        [old],
      )
      await q(
        "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_ops', 'ops', 'Ops', 'acc_con', $1, $1)",
        [old],
      )
      const later = new Date(Date.now() + 90 * DAY)
      await q(
        `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
       VALUES ('crd_con', 'acc_con', 'token', 't', 'h1', 'abcd', 'write', true, $1, $2),
              ('crd_main', 'acc_svc', 'main', 'main', 'h2', 'efgh', 'write', false, $1, NULL)`,
        [old, later],
      )
      await q(
        `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, write_brain_id, ref,
         parent_id, created_at, expires_at)
       VALUES ('crd_short', 'acc_svc', 'short', 'run r1 step 1', 'h3', 'ijkl', 'write', false, 'brn_ops', 'run r1 step 1',
         'crd_main', $1, $2)`,
        [old, later],
      )
      await q(
        `INSERT INTO sessions (id, brain_id, account_id, credential_id, bound, purpose, ref, day, opened_at, last_activity_at)
       VALUES ('ses_explicit', 'brn_ops', 'acc_con', 'crd_con', false, 'work', NULL, NULL, $1, $1),
              ('ses_day', 'brn_ops', 'acc_con', 'crd_con', false, 'implicit', NULL, $2::date, $1, $1),
              ('ses_bound', 'brn_ops', 'acc_svc', 'crd_short', true, '', 'run r1 step 1', NULL, $1, $1)`,
        [old, old.toISOString().slice(0, 10)],
      )
      let n = 0
      for (const text of FIXED_TEXTS) {
        n += 1
        const [title, ...rest] = text.split('\n')
        await q(
          `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, repeat_count,
           created_at, updated_at)
         VALUES ($1, 'brn_ops', 'ses_explicit', 'learning', $2, $3, 'acc_con', $4, $5, $6, $6)`,
          [`ent_${n}`, title, rest.join('\n') || title, `h${n}`, n === 1 ? 3 : 1, old],
        )
      }
      await q(
        `INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at)
       VALUES ('pg_1', 'brn_ops', 'deploys', 'topic', 'Deploys', 3, $1, $1)`,
        [old],
      )
      await q(
        `INSERT INTO trail (brain_id, at, account_id, credential_id, kind, query, result_ids, session_id)
       VALUES ('brn_ops', $1, 'acc_con', 'crd_con', 'search', 'deploys', ARRAY['pg_1','ent_1'], 'ses_explicit')`,
        [old],
      )
      await q(
        `INSERT INTO trail_counts (brain_id, target_id, reads, searches, contexts, until)
       VALUES ('brn_ops', 'pg_1', 2, 1, 0, $1)`,
        [old],
      )
      applied = await migrate(t.db)
    })
    after(async () => t.drop())

    it('applies 0041 once, and what came between', async () => {
      assert.deepEqual(
        applied,
        [...(await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4)), ...STEPS.map((s) => s.id)]
          .filter((id) => id >= next)
          .sort(),
      )
      assert.ok(applied.includes('0041_learning_memory_t2'), applied.join(','))
      assert.deepEqual(await migrate(t.db), [])
      for (const table of [
        'trail_items',
        'evidence',
        'evidence_slots',
        'session_marks',
        'session_writes',
        'session_items',
        'memory_alerts',
      ]) {
        const r = await t.db.one('SELECT to_regclass($1) AS r', [table])
        assert.ok(r?.r, `${table} exists`)
      }
    })

    it('CA-C2: every entry and page starts at 1 and 1; an old repetition is not evidence', async () => {
      const counts = await t.db.query(
        `SELECT ev_for::text, ev_against::text, ev_against_error::text, ev_used, ev_misleading, count(*)::int AS n
         FROM (SELECT ev_for, ev_against, ev_against_error, ev_used, ev_misleading FROM entries
               UNION ALL SELECT ev_for, ev_against, ev_against_error, ev_used, ev_misleading FROM pages) x
        GROUP BY 1, 2, 3, 4, 5`,
      )
      assert.deepEqual(
        counts.map((r) => ({ ...r })),
        [
          {
            ev_for: '1.00',
            ev_against: '1.00',
            ev_against_error: '1.00',
            ev_used: 0,
            ev_misleading: 0,
            n: FIXED_TEXTS.length + 1,
          },
        ],
      )
      assert.equal((await t.db.one("SELECT repeat_count FROM entries WHERE id = 'ent_1'"))?.repeat_count, 3)
      assert.equal((await t.db.one('SELECT count(*)::int AS n FROM evidence'))?.n, 0)
    })

    it('each session is its own evidence key, of work «task», undeclared; keys are of work «task» with no run', async () => {
      const s = await t.db.query('SELECT id, evidence_key, work, run_ref, declared FROM sessions ORDER BY id')
      for (const r of s)
        assert.deepEqual(
          { ...r },
          { id: r.id, evidence_key: r.id, work: 'task', run_ref: null, declared: false },
        )
      const c = await t.db.query('SELECT DISTINCT work, run_ref FROM credentials')
      assert.deepEqual(
        c.map((r) => ({ ...r })),
        [{ work: 'task', run_ref: null }],
      )
      await assert.rejects(
        t.db.query("UPDATE sessions SET evidence_key = NULL WHERE id = 'ses_day'"),
        /null value|not-null/,
      )
    })

    it('the normalised key of every entry is the one the code computes, filled by the step 0042 (review round 1, E3)', async () => {
      assert.ok(applied.includes('0042_near_hash'), applied.join(','))
      const rows = await t.db.query<{ title: string; content: string; near_hash: string }>(
        'SELECT title, content, near_hash FROM entries ORDER BY id',
      )
      assert.equal(rows.length, FIXED_TEXTS.length)
      for (const r of rows) assert.equal(r.near_hash, nearHash(r.title, r.content), `${r.title}`)
    })

    it('the trail keeps its lines; its counters gain served and shown at 0; the install knows since when it counts', async () => {
      assert.equal((await t.db.one('SELECT count(*)::int AS n FROM trail'))?.n, 1)
      assert.equal((await t.db.one('SELECT count(*)::int AS n FROM trail_items'))?.n, 0)
      const c = await t.db.one("SELECT reads, served, shown FROM trail_counts WHERE target_id = 'pg_1'")
      assert.deepEqual({ ...c }, { reads: '2', served: '0', shown: '0' })
      const i = await t.db.one<{ memory_since: Date }>('SELECT memory_since FROM installation WHERE id = 1')
      assert.ok(i?.memory_since instanceof Date && i.memory_since.getTime() > old.getTime())
      const rev = await t.db.one('SELECT session_id FROM entry_revisions LIMIT 1')
      assert.equal(rev, undefined, 'no revision rows here; the column is checked by the schema test')
    })

    it('the evidence register cannot be edited nor deleted, except by the purge', async () => {
      await t.db.query(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, session_id,
         account_id, credential_id, day, cause, at)
       VALUES ('brn_ops', 'entry', 'ent_1', 'used', 'for', 0.5, false, 'ses_explicit', 'ses_explicit', 'acc_con',
         'crd_con', current_date, 'test:1', now())`,
      )
      await assert.rejects(t.db.query('UPDATE evidence SET weight = 1'), /append-only|cannot be edited/)
      await assert.rejects(t.db.query('DELETE FROM evidence'), /append-only|cannot be edited/)
      await t.db.tx(async (tx) => {
        await tx.query("SET LOCAL rsc.purge = 'on'")
        await tx.query("DELETE FROM evidence WHERE item_id = 'ent_1'")
      })
      assert.equal((await t.db.one('SELECT count(*)::int AS n FROM evidence'))?.n, 0)
      // The setting ends with its transaction.
      await t.db.query(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, day,
         cause, at)
       VALUES ('brn_ops', 'entry', 'ent_2', 'used', 'for', 0.5, false, 'k', 'acc_con', current_date, 'test:2', now())`,
      )
      await assert.rejects(t.db.query('DELETE FROM evidence'), /append-only|cannot be edited/)
    })
  })

describe('a new installation (0041)', { skip: skipPg }, () => {
  let t: TestDb
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
  })
  after(async () => t.drop())

  it('a new entry is born at 1 and 1 with its normalised key left to the code; a new session is its own key', async () => {
    const now = new Date()
    await t.db.query(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
      [now],
    )
    await t.db.query(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
      [now],
    )
    await t.db.query(
      `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
       VALUES ('crd_p', 'acc_p', 'token', 't', 'h', 'abcd', 'write', true, $1, $1)`,
      [now],
    )
    await t.db.query(
      `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at)
       VALUES ('ses_n', 'brn_a', 'acc_p', 'crd_p', $1, $1)`,
      [now],
    )
    const s = await t.db.one("SELECT evidence_key, work, declared FROM sessions WHERE id = 'ses_n'")
    assert.deepEqual({ ...s }, { evidence_key: 'ses_n', work: 'task', declared: false })
    await t.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, created_at, updated_at)
       VALUES ('ent_n', 'brn_a', 'ses_n', 'note', 'T', 'C', 'acc_p', 'h', $1, $1)`,
      [now],
    )
    const e = await t.db.one(
      "SELECT ev_for::text, ev_against::text, near_hash FROM entries WHERE id = 'ent_n'",
    )
    assert.deepEqual({ ...e }, { ev_for: '1.00', ev_against: '1.00', near_hash: null })
  })
})

describe('the step 0042 on many entries (spec learning-memory B1)', { skip: skipPg }, () => {
  it('fills the key of every entry, in more than one batch', async () => {
    const t = await freshDatabase()
    try {
      await migrate(t.db, MIGRATIONS_DIR, { until: await upToRelease('0041') })
      await t.db.query(
        "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@example.com', 'P', now())",
      )
      await t.db.query(
        "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', now(), now())",
      )
      await t.db.query(
        `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
         VALUES ('crd_p', 'acc_p', 'token', 't', 'h', 'abcd', 'write', true, now(), now())`,
      )
      await t.db.query(
        `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at)
         VALUES ('ses_n', 'brn_a', 'acc_p', 'crd_p', now(), now())`,
      )
      await t.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, created_at, updated_at)
         SELECT 'ent_' || g, 'brn_a', 'ses_n', 'note', 'T' || g, 'C', 'acc_p', 'h', now(), now()
           FROM generate_series(1, 2100) g`,
      )
      await migrate(t.db)
      const left = await t.db.one('SELECT count(*)::int AS n FROM entries WHERE near_hash IS NULL')
      assert.equal(left?.n, 0)
    } finally {
      await t.drop()
    }
  })
})
