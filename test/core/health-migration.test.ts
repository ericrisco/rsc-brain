// The migration of the health (0051) was numbered before others that came out first: an installation that has 0052 takes it
// when it updates, with what it already had, whether it has a 0050 or gets it at the same time.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'

const LATE = '0051_health_ok'

const all = [...(await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4)), ...STEPS.map((s) => s.id)]

for (const with50 of [true, false])
  it(`0051 applies where 0052 is already, ${with50 ? 'with 0050' : 'without 0050, which comes with it'}, and keeps the known debates`, {
    skip: skipPg,
  }, async () => {
    const t = await freshDatabase()
    try {
      assert.ok(all.includes('0052_invitation_givers') && all.includes('0050_one_ranking'))
      // The one that adds to a table of the 0051 came out later, and so did the one that adds to that: nobody has them
      // without the 0051.
      const later = ['0061_sleep', '0062_confirmed_email', '0063_cleanup']
      const missing = all
        .filter((id) => id === LATE || later.includes(id) || (!with50 && id.startsWith('0050')))
        .sort()
      await migrate(t.db, undefined, { until: all.filter((id) => !missing.includes(id)) })
      await t.db.query(`
      INSERT INTO accounts (id, email, name, kind, status, created_at) VALUES ('acc_1', 'a@example.com', 'Ana', 'person', 'active', now());
      INSERT INTO brains (id, slug, name, purpose, created_by, created_at, updated_at) VALUES ('brn_1', 'one', 'One', '', 'acc_1', now(), now());
      INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, revision, created_at, updated_at)
        VALUES ('pag_1', 'brn_1', 'a', 'topic', 'A', '', 'x', 'current', 1, now(), now()),
               ('pag_2', 'brn_1', 'b', 'topic', 'B', '', 'x', 'current', 1, now(), now());
      INSERT INTO page_links (brain_id, from_page, to_page, kind) VALUES ('brn_1', 'pag_1', 'pag_2', 'contradicts');
      INSERT INTO wiki_debates (brain_id, page_a, page_b, acknowledged_by, acknowledged_at)
        VALUES ('brn_1', 'pag_1', 'pag_2', 'acc_1', now());`)

      assert.deepEqual(await migrate(t.db), missing)
      assert.deepEqual(await migrate(t.db), [])

      // A mark of before is a person's, with no reason; when it goes with its link, that is written down.
      assert.deepEqual(await t.db.query('SELECT reason, key_name FROM wiki_debates'), [
        { reason: '', key_name: null },
      ])
      await t.db.query('DELETE FROM page_links')
      assert.deepEqual(await t.db.query('SELECT kind, why, reason FROM wiki_health_ended'), [
        { kind: 'conflicts', why: 'link', reason: '' },
      ])
    } finally {
      await t.drop()
    }
  })
