// A database as v0.14 left it, with one brain that made every change wait, for what an update (0049), a restore and an
// import make of it: a page an agent changed and no person saw, one an agent reviewed, one a person did; a change in
// each of the states there were; and a proposal that waits because the brain asked first.
import type { Db } from '../../src/db/db.ts'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS, wikiModeNotice } from '../../src/db/migrate.ts'

export const AT = new Date('2026-12-01T10:00:00.000Z')
export const DECIDED = new Date('2026-12-02T11:12:13.000Z')
export const OLD_STATES = ['pending_review', 'kept', 'kept_by_agent', 'undone', 'partly_undone'] as const

// `before`: the first migration left out. v0.15.1 had 0048 too.
export async function migrateTo014(db: Db, before = '0048'): Promise<void> {
  const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
  await migrate(db, MIGRATIONS_DIR, {
    until: [...files, ...STEPS.map((s) => s.id)].filter((id) => id < before).sort(),
  })
  await db.query(
    `INSERT INTO accounts (id, kind, email, name, status, created_at) VALUES
       ('acc_ana000000', 'person', 'ana@example.com', 'Ana', 'active', $1),
       ('acc_hermes000', 'service', NULL, 'Hermes', 'active', $1)`,
    [AT],
  )
  await db.query(
    `INSERT INTO brains (id, slug, name, created_by, created_at, updated_at)
     VALUES ('brn_old000000', 'old', 'Old', 'acc_ana000000', $1, $1)`,
    [AT],
  )
}

export async function fill014(db: Db): Promise<void> {
  const q = (sql: string, params: unknown[] = [AT]) => db.query(sql, params)
  await q(
    `INSERT INTO memberships (brain_id, account_id, role, created_at) VALUES
       ('brn_old000000', 'acc_ana000000', 'curator', $1), ('brn_old000000', 'acc_hermes000', 'contributor', $1)`,
  )
  await q(
    "INSERT INTO wiki_settings (brain_id, write_mode, stale_days) VALUES ('brn_old000000', 'ask_first', 77)",
    [],
  )
  await q(
    "INSERT INTO notices (account_id, at, kind, brain_id, text) VALUES ('acc_ana000000', $1, 'wiki_mode', 'brn_old000000', $2)",
    [
      AT,
      `${wikiModeNotice('Old').split(' To make a page')[0]} To ask first, open Settings › Memory: /b/old/settings/memory`,
    ],
  )
  for (const [id, address, revision, seen] of [
    ['pg_unseen0000', 'unseen', 3, 0],
    ['pg_agent00000', 'agent', 2, 1],
    ['pg_person0000', 'person', 1, 1],
  ] as const) {
    await q(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, revision, reviewed_revision, created_at, updated_at)
       VALUES ($2, 'brn_old000000', $3, 'topic', $3, '', 'Wombats.', $4, $5, $1, $1)`,
      [AT, id, address, revision, seen],
    )
    await q(
      "INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ('brn_old000000', $2, $3, $1)",
      [AT, address, id],
    )
    for (let n = 1; n <= revision; n++)
      await q(
        `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id,
           credential_id, created_at)
         VALUES ($2, $3, $4, 'topic', $4, '', 'Wombats.', '{}', 'current', 'write', 'acc_hermes000', 'crd_gone', $1)`,
        [AT, id, n, address],
      )
  }
  await q(
    `UPDATE pages SET agent_reviewed_revision = 2, agent_reviewed_by = 'acc_hermes000', agent_reviewed_key = 'main',
            agent_reviewed_reason = 'As its source says.', agent_reviewed_at = $1 WHERE id = 'pg_agent00000'`,
    [DECIDED],
  )
  for (const [i, state] of OLD_STATES.entries()) {
    const [log, change] = [`wlg_old00000${i}`, `chg_old00000${i}`]
    await q(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages, credential_id, change_id)
       VALUES ($2, 'brn_old000000', $1, 'acc_hermes000', 'write', 'W', '{unseen}', 'crd_gone', $3)`,
      [AT, log, change],
    )
    const agent = state === 'kept_by_agent'
    const waits = state === 'pending_review'
    await q(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at, state, decided_by,
         decided_at, comment, agent_reviewed_by, agent_reviewed_key, agent_reviewed_reason, agent_reviewed_at)
       VALUES ($2, 'brn_old000000', $3, 'acc_hermes000', 'crd_gone', 'K', $1, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        AT,
        change,
        log,
        state,
        waits ? null : agent ? 'acc_hermes000' : 'acc_ana000000',
        waits ? null : DECIDED,
        state.includes('undone') ? 'It was wrong.' : null,
        agent ? 'acc_hermes000' : null,
        agent ? 'main' : null,
        agent ? 'As its source says.' : null,
        agent ? DECIDED : null,
      ],
    )
  }
  await q(
    `INSERT INTO proposals (id, brain_id, title, author_id, credential_id, created_at, status)
     VALUES ('prp_0a0b0c0d0e0f', 'brn_old000000', 'Asked first', 'acc_hermes000', 'crd_gone', $1, 'pending')`,
  )
  await q(
    `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason) VALUES ('prp_0a0b0c0d0e0f', 0, $1, 'pending', 'ask_first')`,
    [
      JSON.stringify({
        op: 'create',
        address: 'asked',
        type: 'topic',
        title: 'Asked',
        summary: 'S.',
        body: 'It waited.',
        tags: [],
        sources: [{ url: 'https://example.com/a' }],
        links: [],
        reason: 'R.',
      }),
    ],
  )
}

// The history of the changes: who made, kept or undid each, when and why.
export const historyOf = (db: Db) =>
  db.query(
    `SELECT id, actor_id, credential_id, key_name, created_at, decided_by, decided_at, comment, correction_id, undo_log_id,
            agent_reviewed_by, agent_reviewed_key, agent_reviewed_reason, agent_reviewed_at FROM wiki_changes ORDER BY id`,
  )
