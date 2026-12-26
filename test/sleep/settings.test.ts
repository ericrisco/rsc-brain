// The settings of Sleep in a brain (spec rsc-brain-sleep, S10, S17): on or off, every how many hours, and with how many
// entries. Its curators change them, in the web, as the rest of the settings.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { ok, refused, cora, cole, rita } = kit

describe('the settings of Sleep', { skip: skipPg }, () => {
  let w: World
  let b: B
  before(async () => {
    w = await kit.start()
    b = await kit.brain()
  })
  after(async () => w?.close())

  const path = () => `/v1/brains/${b.slug}/wiki/settings`
  const put = (body: Json) => w.callWeb(cora.web, 'PUT', path(), body)
  const of = (r: Json) => [r.sleepEnabled, r.sleepHours, r.sleepEntries]
  const read = async (key = rita.key) => of(ok(await w.call(key, 'GET', path())))

  it('S17: on, every 24 hours, with 20 entries, until somebody says otherwise; any member reads them', async () => {
    assert.deepEqual(await read(), [true, 24, 20])
  })

  it('a curator changes each of them, and the others stay', async () => {
    assert.deepEqual(of(ok(await put({ sleepEnabled: false }))), [false, 24, 20])
    assert.deepEqual(of(ok(await put({ sleepHours: 1, sleepEntries: 1000 }))), [false, 1, 1000])
    assert.deepEqual(of(ok(await put({ sleepEnabled: true, sleepHours: 720, sleepEntries: 1 }))), [
      true,
      720,
      1,
    ])
    assert.deepEqual(await read(), [true, 720, 1])
  })

  it('nothing out of range is saved', async () => {
    const was = await read()
    for (const bad of [
      { sleepHours: 0 },
      { sleepHours: 721 },
      { sleepHours: 1.5 },
      { sleepHours: '24' },
      { sleepEntries: 0 },
      { sleepEntries: 1001 },
      { sleepEnabled: 'no' },
    ])
      refused(await put(bad), 400, 'invalid_request')
    assert.deepEqual(await read(), was)
  })

  it('one that somebody changed since it was read is not overwritten', async () => {
    ok(await put({ sleepEnabled: true, sleepHours: 24, sleepEntries: 20 }))
    ok(await put({ sleepEnabled: false, sleepHours: 48, base: { sleepEnabled: true, sleepHours: 24 } }))
    for (const [field, value, base] of [
      ['sleepEnabled', true, true],
      ['sleepHours', 12, 24],
      ['sleepEntries', 30, 25],
    ] as const) {
      const e = refused(await put({ [field]: value, base: { [field]: base } }), 409, 'settings_changed')
      assert.match(e.message, new RegExp(field))
      assert.deepEqual(of(e.current as Json), [false, 48, 20])
    }
    assert.deepEqual(await read(), [false, 48, 20])
  })

  it('nobody but a curator in the web changes them', async () => {
    const was = await read()
    const body = { sleepEnabled: true }
    refused(await w.call(cora.key, 'PUT', path(), body), 403, 'web_only')
    refused(await w.callWeb(await w.web(cole.id), 'PUT', path(), body), 403, 'forbidden')
    assert.deepEqual(await read(), was)
  })
})
