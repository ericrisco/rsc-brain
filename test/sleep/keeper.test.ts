// The party in charge of the Sleep of a brain (spec rsc-brain-sleep, S13; plan §10): a service that says so, and while it is, no
// other agent is offered anything; but when one was due 72 hours ago and nobody did it, they are again, and the panel says it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { sleepRound } from '../../src/domain/sleep-due.ts'
import { careSaving } from '../helpers/care.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, refused, create, stateOf, cole, cora, fab, rita } = kit
type Keeper = { by: { id: string; name: string }; since: string; late: boolean }

describe('the party in charge (S13)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const path = (b: B) => `/v1/brains/${b.slug}/sleep/keeper`
  const take = (b: B, key = fab.key) => w.call(key, 'PUT', path(b), {})
  const status = async (b: B, key = cora.key) =>
    ok(await w.call(key, 'GET', `/v1/brains/${b.slug}/sleep`)) as Json & {
      keeper?: Keeper | null
      due: boolean
    }
  const offered = async (b: B, key = cole.key) => (await careSaving(w, key, b.slug)) !== undefined
  const later = async (hours: number) => {
    w.advance(hours * HOUR)
    for (const p of [cora, cole, rita]) p.key = await w.token(p.id, { days: 365 })
  }
  // A brain with more to repair than a day takes, and Fab in charge.
  const kept = async (): Promise<B> => {
    const b = await brain()
    for (let i = 0; i < 9; i++) await kit.byHand(b, create(`p/${i}`, { body: `See [[gone/${i}]].` }))
    ok(await take(b))
    return b
  }
  const audited = async (b: B) =>
    (
      await w.db.query(
        "SELECT action, actor_id, target FROM audit WHERE brain_id = $1 AND action LIKE 'sleep.keeper%' ORDER BY id",
        [b.id],
      )
    ).map((r) => [r.action, r.actor_id, r.target])

  it('S13: no other agent is offered anything while there is one; the one in charge is, as always', async () => {
    const b = await kept()
    await later(25)
    assert.equal(await offered(b), false)
    assert.equal(await offered(b, cora.key), false)
    assert.equal(await offered(b, fab.key), true)
    // The look of the day was not spent on those who were told nothing.
    ok(await w.callWeb(cora.web, 'DELETE', path(b)))
    await later(25)
    assert.equal(await offered(b), true)
  })

  it('S13: when one is due for 72 hours, the others are offered again, and the panel says so; until it is done', async () => {
    const b = await kept()
    await later(24)
    await sleepRound(w.db, w.clock, { compareMs: 0 })
    assert.deepEqual((await stateOf(b))?.due_since, w.clock())
    assert.equal((await status(b)).keeper?.late, false)
    await later(71)
    await sleepRound(w.db, w.clock, { compareMs: 0 })
    assert.equal(await offered(b), false)
    assert.equal((await status(b)).keeper?.late, false)
    await later(1)
    assert.equal((await status(b)).keeper?.late, true)
    assert.equal(await offered(b), true)
    await done((await open(b, fab.key)).sleep.id, fab.key)
    assert.equal((await status(b)).keeper?.late, false)
    await later(30)
    assert.equal(await offered(b), false)
  })

  it('with Sleep off, being in charge does nothing', async () => {
    const b = await kept()
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { sleepEnabled: false }))
    await later(25)
    assert.equal(await offered(b), true)
    assert.equal((await status(b)).keeper?.late, false)
  })

  it('only a service that may propose, with its main key; one at a time, and saying it again changes nothing', async () => {
    const b = await brain()
    refused(await take(b, cole.key), 403, 'forbidden')
    refused(await w.callWeb(cora.web, 'PUT', path(b), {}), 403, 'forbidden')
    const short = ok(
      await w.call(fab.key, 'POST', '/v1/keys/short', { writeBrain: b.slug, ttlMinutes: 60, ref: 'r 1' }),
    ).key as { secret: string }
    refused(await take(b, short.secret), 403, 'forbidden')
    const other = await w.service(`Sten ${b.slug}`)
    refused(await take(b, other.key), 404, 'brain_not_found')
    await w.member(b.slug, other.id, 'reader')
    refused(await take(b, other.key), 403, 'forbidden')
    await w.member(b.slug, other.id, 'contributor')
    const since = w.clock().toISOString()
    const mine = ok(await take(b)).keeper as Keeper
    assert.deepEqual(mine, { by: { id: fab.id, name: 'Fab' }, since, late: false })
    w.advance(HOUR)
    assert.deepEqual(ok(await take(b)).keeper, mine)
    const e = refused(await take(b, other.key), 409, 'keeper_taken')
    // As who asks how it is: whose turn it is is known to the curators, and to whoever is in charge.
    assert.ok(!('by' in e) && !('since' in e))
    for (const said of ['Fab', fab.id, since]) assert.ok(!JSON.stringify(e).includes(said), said)
    assert.deepEqual(await audited(b), [['sleep.keeper.set', fab.id, fab.id]])
    // Two at once: one.
    const c = await brain()
    await w.member(c.slug, other.id, 'contributor')
    for (let i = 0; i < 12; i++) {
      const both = await Promise.all([take(c), take(c, other.key)])
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], `round ${i}`)
      ok(await w.call(cora.key, 'DELETE', path(c)))
    }
  })

  it('it goes when they say so, or a curator does, and nobody else; it is in the audit', async () => {
    const b = await kept()
    const leave = (key: string) => w.call(key, 'DELETE', path(b))
    for (const key of [cole.key, rita.key]) refused(await leave(key), 403, 'forbidden')
    refused(await leave((await w.person(`Sten-${b.slug}`)).key), 404, 'brain_not_found')
    assert.deepEqual(ok(await leave(fab.key)), { keeper: null })
    assert.equal((await status(b)).keeper, null)
    assert.deepEqual(ok(await leave(cora.key)), { keeper: null })
    ok(await take(b))
    ok(await leave(cora.key))
    assert.deepEqual(await audited(b), [
      ['sleep.keeper.set', fab.id, fab.id],
      ['sleep.keeper.remove', fab.id, fab.id],
      ['sleep.keeper.set', fab.id, fab.id],
      ['sleep.keeper.remove', cora.id, fab.id],
    ])
  })

  it('a short key takes nobody out, also of its own service; in an archived brain they may be taken out, and nobody put in', async () => {
    const b = await kept()
    const short = ok(
      await w.call(fab.key, 'POST', '/v1/keys/short', { writeBrain: b.slug, ttlMinutes: 60, ref: 'r 1' }),
    ).key as { secret: string }
    refused(await w.call(short.secret, 'DELETE', path(b)), 403, 'forbidden')
    assert.equal((await status(b)).keeper?.by.id, fab.id)
    ok(await w.call(cora.key, 'POST', `/v1/brains/${b.slug}/archive`))
    ok(await w.call(cora.key, 'DELETE', path(b)))
    assert.equal((await stateOf(b))?.keeper_account_id, null)
    refused(await take(b), 403, 'forbidden')
  })

  it('turned off when it was late, it is late no more; and the last one is never the one going on', async () => {
    const b = await kept()
    await later(24)
    assert.equal((await status(b)).due, true)
    await later(72)
    assert.equal((await status(b)).keeper?.late, true)
    cora.web = await w.web(cora.id)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { sleepEnabled: false }))
    assert.equal((await status(b)).keeper?.late, false)
    const one = (await open(b, fab.key)).sleep
    await done(one.id, fab.key)
    w.advance(1000)
    const two = (await open(b, fab.key)).sleep
    const s = await status(b)
    assert.deepEqual([(s.last as Json).id, (s.running as Json).since], [one.id, two.openedAt])
  })

  it('it is known to the curators and to itself, and to no other', async () => {
    const b = await kept()
    assert.equal((await status(b)).keeper?.by.name, 'Fab')
    assert.equal((await status(b, fab.key)).keeper?.by.id, fab.id)
    assert.ok(!('keeper' in (await status(b, cole.key))))
  })

  it('it counts only while a main key of it works: revoked, run out or from before a restore, another takes its place', async () => {
    const other = await w.service('Olga')
    const ways: Record<string, string> = {
      revoked: 'revoked_at = $2',
      'run out': 'expires_at = $2',
      restored: 'epoch = epoch - 1 + 0 * extract(epoch FROM $2::timestamptz)::int',
    }
    for (const [why, set] of Object.entries(ways)) {
      const b = await kept()
      await later(25)
      await w.member(b.slug, other.id, 'contributor')
      refused(await take(b, other.key), 409, 'keeper_taken')
      assert.equal(await offered(b), false, why)
      // A short key of it does not count: it goes with the main one.
      ok(await w.call(fab.key, 'POST', '/v1/keys/short', { writeBrain: b.slug, ttlMinutes: 60, ref: 'r 1' }))
      await w.db.query(`UPDATE credentials SET ${set} WHERE account_id = $1 AND kind = 'main'`, [
        fab.id,
        w.clock(),
      ])
      assert.equal((await status(b)).keeper, null, why)
      assert.equal(await offered(b), true, why)
      assert.equal((ok(await take(b, other.key)).keeper as Keeper).by.id, other.id, why)
      ok(await w.call(other.key, 'DELETE', path(b)))
      await w.db.query(
        `UPDATE credentials SET revoked_at = NULL, expires_at = NULL, epoch = (SELECT key_epoch FROM installation)
          WHERE account_id = $1 AND kind = 'main'`,
        [fab.id],
      )
      // With its key changed for another, it is still in charge.
      ok(await take(b))
      const { credential } = (await kit.ctxOf(fab.key)).who
      await w.db.query('UPDATE credentials SET revoked_at = $2 WHERE id = $1', [credential.id, w.clock()])
      await w.db.query(
        `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, brain_ids, created_at, epoch)
         SELECT id || 'n', account_id, kind, name || ' new', secret_hash || 'n', last4, perm, all_brains, brain_ids, $2, epoch
           FROM credentials WHERE id = $1`,
        [credential.id, w.clock()],
      )
      assert.equal((await status(b)).keeper?.by.id, fab.id, why)
      await w.db.query('DELETE FROM credentials WHERE id = $1', [`${credential.id}n`])
      // The sweep forgets it, and its key back does not put it in charge again.
      await sleepRound(w.db, w.clock, { compareMs: 0 })
      assert.equal((await stateOf(b))?.keeper_account_id, null, why)
      await w.db.query('UPDATE credentials SET revoked_at = NULL WHERE id = $1', [credential.id])
    }
  })

  it('it counts only while it may do one: the sweep forgets it, and coming back does not put it in charge again', async () => {
    const b = await kept()
    await later(25)
    await w.member(b.slug, fab.id, 'reader')
    assert.equal(await offered(b), true)
    assert.equal((await status(b)).keeper, null)
    const other = await w.service(`Sten ${b.slug}`)
    await w.member(b.slug, other.id, 'contributor')
    await sleepRound(w.db, w.clock, { compareMs: 0 })
    assert.equal((await stateOf(b))?.keeper_account_id, null)
    await w.member(b.slug, fab.id, 'contributor')
    assert.equal((await status(b)).keeper, null)
    ok(await take(b))
    await w.db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [fab.id])
    // Another takes its place at once.
    assert.equal((ok(await take(b, other.key)).keeper as Keeper).by.id, other.id)
    await w.db.query("UPDATE accounts SET status = 'active' WHERE id = $1", [fab.id])
  })
})
