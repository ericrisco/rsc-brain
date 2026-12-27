// When whoever has a Sleep can no longer do it (spec rsc-brain-sleep, S4): a key that was revoked or ran out, an account that
// is no longer active, or a role that may not propose any more hold a brain from nobody. And a curator may end the Sleep of
// somebody else, which stays half done, as when its time runs out.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, tryOpen, row, stateOf, refused, ok, cole, cora, fab, rita } = kit

describe('a Sleep nobody can go on with', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const running = async (b: B) =>
    ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/sleep`)) as {
      running: Json | null
      last: Json | null
    }
  const keyId = async (key: string) => (await kit.ctxOf(key)).who.credential.id
  // Nobody has it: another takes it over at once, and what the first did stays, half done.
  const isFree = async (b: B, id: string, why: string) => {
    const s = await running(b)
    assert.deepEqual([s.running, s.last?.id], [null, id], why)
    const next = await open(b, fab.key)
    assert.equal(next.resumed, false, why)
    assert.equal((await row(id)).state, 'left', why)
    assert.equal((await stateOf(b))?.last_closed_at ?? null, null, why)
  }

  it('its key was revoked, or ran out: it is free at once', async () => {
    const b = await brain()
    const key = await w.token(cole.id, { days: 1 })
    const first = (await open(b, key)).sleep
    refused(await tryOpen(b, fab.key), 409, 'sleep_taken')
    ok(await w.call(cole.key, 'DELETE', `/v1/keys/${await keyId(key)}`))
    await isFree(b, first.id, 'revoked')

    const c = await brain()
    const short = await w.token(cole.id, { days: 1 })
    w.advance(23.5 * HOUR)
    const second = (await open(c, short)).sleep
    refused(await tryOpen(c, fab.key), 409, 'sleep_taken')
    w.advance(0.5 * HOUR)
    await isFree(c, second.id, 'ran out')
  })

  it('that of a step goes with its own key, and with that of its service', async () => {
    for (const whose of ['its own', 'the main one']) {
      const b = await brain()
      const service = await w.service(`Sten ${b.slug}`)
      await w.member(b.slug, service.id, 'contributor')
      const minted = ok(
        await w.call(service.key, 'POST', '/v1/keys/short', {
          writeBrain: b.slug,
          ttlMinutes: 60,
          ref: 'r 1',
        }),
      ).key as { id: string; secret: string }
      const { sleep } = await open(b, minted.secret)
      refused(await tryOpen(b, fab.key), 409, 'sleep_taken')
      if (whose === 'its own') ok(await w.call(service.key, 'DELETE', `/v1/keys/${minted.id}`))
      // Only the main one, as when it runs out: revoking it takes with it those it made.
      else
        await w.db.query('UPDATE credentials SET revoked_at = $2 WHERE id = $1', [
          await keyId(service.key),
          w.clock(),
        ])
      await isFree(b, sleep.id, whose)
    }
  })

  it('that of a connection goes when the connection ends, and not when its key changes', async () => {
    const b = await brain()
    const app = await w.app(cole.id, [b.id])
    const { sleep } = await open(b, app)
    // The access key lasts an hour; the connection goes on.
    const { credential } = (await kit.ctxOf(app)).who
    await w.db.query('UPDATE credentials SET expires_at = $2, revoked_at = $2 WHERE id = $1', [
      credential.id,
      w.clock(),
    ])
    refused(await tryOpen(b, fab.key), 409, 'sleep_taken')
    await w.db.query('UPDATE oauth_grants SET revoked_at = $2 WHERE id = $1', [credential.grantId, w.clock()])
    await isFree(b, sleep.id, 'connection')
  })

  it('its account is no longer active, lost the role, or left the brain; or its key is from before a restore', async () => {
    const ways: Record<string, (b: B, who: string) => Promise<unknown>> = {
      removed: (_, who) => w.db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [who]),
      reader: (b, who) => w.member(b.slug, who, 'reader'),
      'not a member': (b, who) =>
        w.db.query('DELETE FROM memberships WHERE brain_id = $1 AND account_id = $2', [b.id, who]),
      restored: (_, who) =>
        w.db.query('UPDATE credentials SET epoch = epoch - 1 WHERE account_id = $1', [who]),
      'read-only': (_, who) =>
        w.db.query("UPDATE credentials SET perm = 'read' WHERE account_id = $1", [who]),
      elsewhere: (_, who) =>
        w.db.query(
          "UPDATE credentials SET all_brains = false, brain_ids = '{brn_other}' WHERE account_id = $1",
          [who],
        ),
    }
    for (const [why, end] of Object.entries(ways)) {
      const b = await brain()
      const pia = await w.person(`Pia-${b.slug}`)
      await w.member(b.slug, pia.id, 'contributor')
      const { sleep } = await open(b, pia.key)
      refused(await tryOpen(b, fab.key), 409, 'sleep_taken')
      await end(b, pia.id)
      await isFree(b, sleep.id, why)
    }
  })

  const end = (id: string, key: string) => w.call(key, 'POST', `/v1/sleeps/${id}/end`, {})

  it('a curator ends that of somebody else: it stays half done with what it changed, and it is in the audit', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await kit.propose(b, cole.key, [kit.edit('p/0', 1)]))
    const out = ok(await end(sleep.id, cora.key)).sleep as Json
    assert.deepEqual([out.id, out.state, out.endedAt], [sleep.id, 'left', w.clock().toISOString()])
    assert.deepEqual(out.pages, { changed: 1, left: 19 })
    assert.equal(await stateOf(b), undefined, 'its hours do not start again')
    const s = await w.db.one('SELECT status, closed_at FROM sessions WHERE id = $1', [sleep.session])
    assert.deepEqual({ ...s }, { status: 'closed_no_summary', closed_at: w.clock() })
    const said = () =>
      w.db.query('SELECT actor_id, brain_id, target, outcome FROM audit WHERE action = $1 AND target = $2', [
        'sleep.end',
        sleep.id,
      ])
    assert.deepEqual(
      (await said()).map((r) => ({ ...r })),
      [{ actor_id: cora.id, brain_id: b.id, target: sleep.id, outcome: 'ok' }],
    )
    // Who had it is told; the brain is free; and ending it again says the same and writes nothing.
    refused(await kit.tryDone(sleep.id, cole.key), 409, 'sleep_ended')
    assert.deepEqual(ok(await end(sleep.id, cora.key)).sleep, out)
    assert.equal((await said()).length, 1)
    const next = await open(b, fab.key)
    // By the id of its session too, and in the web.
    ok(await w.callWeb(cora.web, 'POST', `/v1/sleeps/${next.sleep.session}/end`, {}))
    assert.equal((await row(next.sleep.id)).state, 'left')
  })

  it('whoever ends one waits for the turn of the wiki, as who opens and closes it', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    const [r] = await kit.oneByOne(b, [() => end(sleep.id, cora.key)])
    assert.equal(r?.status, 200, r?.text)
  })

  it('one that was closed stays closed', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    await kit.done(sleep.id, cole.key)
    assert.equal((ok(await end(sleep.id, cora.key)).sleep as Json).state, 'closed')
    assert.deepEqual(
      await w.db.query("SELECT 1 FROM audit WHERE action = 'sleep.end' AND target = $1", [sleep.id]),
      [],
    )
  })

  it('nobody else ends it, and outside the brain it does not exist', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    const stranger = (await w.person('Sten')).key
    for (const key of [fab.key, rita.key, await w.token(cora.id, { perm: 'read' })])
      refused(await end(sleep.id, key), 403, 'forbidden')
    assert.equal((await end(sleep.id, stranger)).text, (await end('slp_000000000000', stranger)).text)
    refused(await end(sleep.id, stranger), 404, 'not_found')
    assert.equal((await row(sleep.id)).state, 'open')
  })
})
