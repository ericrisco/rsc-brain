// Who may do Sleep (spec rsc-brain-sleep, S12): whoever may propose changes to the wiki, with a key. Nobody else opens one,
// and outside the brain nobody learns that there is one.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, tryOpen, tryDone, refused, cole, cora, rita } = kit

describe('who may do Sleep (S12)', { skip: skipPg }, () => {
  let w: World
  let b: B
  let stranger: string
  before(async () => {
    w = await kit.start()
    b = await brain()
    stranger = (await w.person('Sten')).key
  })
  after(async () => w?.close())

  it('a reader, a read-only key and a curator in the web are refused; outside the brain, there is no such brain', async () => {
    refused(await tryOpen(b, rita.key), 403, 'forbidden')
    refused(await tryOpen(b, await w.token(cora.id, { perm: 'read' })), 403, 'forbidden')
    const web = await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/sleep`, {})
    assert.match(refused(web, 403, 'forbidden').howToProceed, /agent/)
    refused(await tryOpen(b, stranger), 404, 'brain_not_found')
    assert.deepEqual(await w.db.query('SELECT 1 FROM sleeps'), [])
  })

  it('nor in an archived brain', async () => {
    const old = await brain()
    kit.ok(await w.call(cora.key, 'POST', `/v1/brains/${old.slug}/archive`))
    refused(await tryOpen(old, cole.key), 403, 'forbidden')
  })

  it('somebody else does not close it, and an outsider gets the answer of one that does not exist', async () => {
    const { sleep } = await open(b, cole.key)
    const none = (await tryDone('slp_000000000000', stranger)).text
    for (const id of [sleep.id, sleep.session])
      for (const key of [stranger, rita.key, cora.key]) assert.equal((await tryDone(id, key)).text, none)
    // Whatever they say of it, too.
    for (const body of [{ summary: ' ' }, { left: 'x'.repeat(2001) }])
      for (const key of [stranger, cora.key])
        assert.equal(
          (await tryDone(sleep.id, key, body)).text,
          (await tryDone('slp_000000000000', key, body)).text,
        )
    refused(await tryDone('slp_000000000000', cole.key), 404, 'not_found')
    // Of a session that is of no Sleep, either.
    refused(await tryDone(await kit.session(b, cole.key), cole.key), 404, 'not_found')
    assert.equal((await kit.row(sleep.id)).state, 'open')
  })

  it('whoever lost their role in between does not close it', async () => {
    const lost = await brain()
    const { sleep } = await open(lost, cole.key)
    await w.member(lost.slug, cole.id, 'reader')
    refused(await tryDone(sleep.id, cole.key), 403, 'forbidden')
  })
})
