// The update that brings the cleanup with permission (migration 0063), on an installation of v0.25.0: it is on in every brain,
// the Sleeps there were are Sleeps, and whoever lost their confirmed email in that version is left in doubt.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { settingsOf } from '../../src/domain/wiki/pages.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()

describe('the update to 0063: the cleanup with permission', { skip: skipPg }, () => {
  let w: World
  let used: B
  let untouched: B
  let slept: string
  before(async () => {
    w = await kit.start()
    used = await kit.brain()
    untouched = await kit.brain()
    kit.ok(await w.callWeb(kit.cora.web, 'PUT', `/v1/brains/${used.slug}/wiki/settings`, { staleDays: 30 }))
    slept = (await kit.open(used, kit.cole.key)).sleep.id
    await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [kit.rita.id])
    // Lost it too, and got the account back already with a link, which left it with an address of nobody.
    await w.db.query(
      "UPDATE accounts SET confirmed_email = NULL, email = id || '@no-email.invalid' WHERE id = $1",
      [(await w.person('Vera')).id],
    )
    // As the version before left it, and the update.
    await w.db.query(
      'DROP TABLE cleanup_refusals, cleanup_protection, cleanup_marks, cleanup_permit_items, cleanup_permits, cleanup_lists',
    )
    await w.db.query('ALTER TABLE wiki_settings DROP COLUMN cleanup_enabled')
    await w.db.query('ALTER TABLE sleeps DROP COLUMN kind')
    await w.db.query("DELETE FROM schema_migrations WHERE id = '0063_cleanup'")
    assert.deepEqual(await migrate(w.db), ['0063_cleanup'])
  })
  after(async () => w?.close())

  it('L10: it is on, whether the brain had settings of its own or not, which stay', async () => {
    assert.equal((await settingsOf(w.db, used.id)).staleDays, 30)
    for (const b of [used, untouched]) assert.equal((await settingsOf(w.db, b.id)).cleanupEnabled, true)
  })

  it('L14: the Sleep there was is a Sleep, and it goes on', async () => {
    assert.equal((await kit.row(slept)).kind, 'sleep')
    assert.equal((await kit.open(used, kit.cole.key)).resumed, true)
    await kit.done(slept, kit.cole.key)
  })

  it('whoever has no confirmed email had it given to another: they are in doubt, but whoever got the account back since is not', async () => {
    const rows = await w.db.query('SELECT id FROM accounts WHERE email_unsure')
    assert.deepEqual(
      rows.map((r) => r.id),
      [kit.rita.id],
    )
  })
})
