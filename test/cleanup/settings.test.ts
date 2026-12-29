// Whether a curator's agent may clean what is blocked when they say so (spec rsc-brain-cleanup-with-permission, L10): on in
// every brain until a curator turns it off, in the web, as the rest of the settings.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { ok, refused, cora, cole, rita } = kit

describe('the setting of the cleanup with permission', { skip: skipPg }, () => {
  let w: World
  let b: B
  before(async () => {
    w = await kit.start()
    b = await kit.brain()
  })
  after(async () => w?.close())

  const path = () => `/v1/brains/${b.slug}/wiki/settings`
  const put = (body: Json) => w.callWeb(cora.web, 'PUT', path(), body)
  const read = async () => ok(await w.call(rita.key, 'GET', path()))

  it('on until somebody says otherwise; a curator turns it off, and nothing else moves', async () => {
    const was = await read()
    assert.equal(was.cleanupEnabled, true)
    assert.equal(ok(await put({ cleanupEnabled: false })).cleanupEnabled, false)
    assert.deepEqual(await read(), { ...was, cleanupEnabled: false })
    ok(await put({ staleDays: 30 }))
    assert.equal((await read()).cleanupEnabled, false)
    refused(await put({ cleanupEnabled: 'yes' }), 400, 'invalid_request')
  })

  it('one that somebody changed since it was read is not overwritten', async () => {
    ok(await put({ cleanupEnabled: false }))
    const e = refused(
      await put({ cleanupEnabled: true, base: { cleanupEnabled: true } }),
      409,
      'settings_changed',
    )
    assert.match(e.message, /cleanupEnabled/)
    ok(await put({ cleanupEnabled: true, base: { cleanupEnabled: false } }))
    assert.equal((await read()).cleanupEnabled, true)
  })

  it('nobody but a curator in the web changes it', async () => {
    const body = { cleanupEnabled: false }
    refused(await w.call(cora.key, 'PUT', path(), body), 403, 'web_only')
    refused(await w.callWeb(await w.web(cole.id), 'PUT', path(), body), 403, 'forbidden')
    assert.equal((await read()).cleanupEnabled, true)
  })
})
