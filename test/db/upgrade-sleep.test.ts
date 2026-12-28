// The update that brings Sleep (migration 0061; spec rsc-brain-sleep, S17), on an installation of v0.23.0 with brains: it is
// on in each of them, and what they already hold makes none due until its hours are over. What was changed before belongs
// to no Sleep.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { settingsOf } from '../../src/domain/wiki/pages.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()

describe('the update to 0061: Sleep', { skip: skipPg }, () => {
  let w: World
  let used: B
  let untouched: B
  before(async () => {
    w = await kit.start()
    used = await kit.brain()
    untouched = await kit.brain()
    await kit.entry(used, kit.cole.key, 'One')
    kit.ok(await kit.propose(used, kit.cole.key, [kit.create('a')]))
    kit.ok(await w.callWeb(kit.cora.web, 'PUT', `/v1/brains/${used.slug}/wiki/settings`, { staleDays: 30 }))
    kit.ok(await w.call(kit.cora.key, 'POST', `/v1/brains/${untouched.slug}/archive`))
    // As the version before left it, and the update.
    await w.db.query(
      'DROP TABLE cleanup_refusals, cleanup_protection, cleanup_marks, cleanup_permit_items, cleanup_permits, cleanup_lists',
    )
    await w.db.query('ALTER TABLE wiki_settings DROP COLUMN cleanup_enabled')
    for (const t of ['wiki_changes', 'proposals', 'relations'])
      await w.db.query(`ALTER TABLE ${t} DROP COLUMN sleep_id`)
    await w.db.query('ALTER TABLE wiki_changes DROP COLUMN sleep_order')
    await w.db.query('ALTER TABLE wiki_change_parts DROP COLUMN links_out_before')
    await w.db.query('ALTER TABLE wiki_health_shown DROP COLUMN sleep')
    await w.db.query('DROP TRIGGER entries_to_compare ON entries; DROP FUNCTION brain_to_compare()')
    await w.db.query('DROP TRIGGER entries_not_compared ON entries; DROP FUNCTION brain_not_compared()')
    await w.db.query('DROP TABLE sleep_state, sleeps, entry_bands, entry_sketches, entry_suspects')
    await w.db.query('DROP INDEX entries_uncompiled, evidence_misleading, entries_brain_id')
    await w.db.query(
      'ALTER TABLE wiki_settings DROP COLUMN sleep_enabled, DROP COLUMN sleep_hours, DROP COLUMN sleep_entries',
    )
    // Nor were those after it there, which add to it.
    await w.db.query(
      'ALTER TABLE accounts DROP COLUMN confirmed_email, DROP COLUMN emails_off, DROP COLUMN email_unsure',
    )
    await w.db.query('ALTER TABLE password_resets DROP COLUMN recovers')
    const these = ['0061_sleep', '0062_confirmed_email', '0063_cleanup']
    await w.db.query('DELETE FROM schema_migrations WHERE id = ANY($1)', [these])
    assert.deepEqual(await migrate(w.db), these)
  })
  after(async () => w?.close())

  it('S17: it counts from the update in every brain, archived or not, and none is due', async () => {
    const rows = await w.db.query(
      `SELECT brain_id, now() - since < interval '1 minute' AS now, last_closed_at, seen, due_since, keeper_account_id
         FROM sleep_state ORDER BY brain_id`,
    )
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [used.id, untouched.id].sort().map((brain_id) => ({
        brain_id,
        now: true,
        last_closed_at: null,
        seen: {},
        due_since: null,
        keeper_account_id: null,
      })),
    )
  })

  it('S17: it is on, every 24 hours and with 20 entries, whether the brain had settings of its own or not', async () => {
    assert.equal((await settingsOf(w.db, used.id)).staleDays, 30)
    for (const b of [used, untouched]) {
      const s = await settingsOf(w.db, b.id)
      assert.deepEqual([s.sleepEnabled, s.sleepHours, s.sleepEntries], [true, 24, 20])
    }
  })

  it('the entries there were wait to be compared, but for summaries', async () => {
    const rows = await w.db.query(
      `SELECT s.compared_at, s.said_at = e.created_at AS as_saved, e.type FROM entry_sketches s JOIN entries e ON e.id = s.entry_id`,
    )
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [{ compared_at: null, as_saved: true, type: 'learning' }],
    )
  })

  it('what was changed before belongs to no Sleep', async () => {
    const c = await w.db.query('SELECT sleep_id FROM wiki_changes')
    assert.deepEqual(
      c.map((r) => r.sleep_id),
      [null],
    )
  })
})
