// Who may be shown what is blocked and open a cleanup (spec rsc-brain-cleanup-with-permission, L5, L6; plan §4): the agent of
// a person who curates the brain, with a key that writes. Nobody else, over the API: nothing is written, and whoever is
// outside the brain learns nothing.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import type { B } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  cole,
  cora,
  create,
  edit,
  fab,
  list,
  ok,
  protect,
  refused,
  rita,
  tryClean,
  tryList,
  waits,
} = kit

describe('who may clean what is blocked (L5)', { skip: skipPg }, () => {
  let w: World
  let b: B
  before(async () => {
    w = await kit.start()
    b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)])
  })
  after(async () => w?.close())

  // The list, and the cleanup with a list that is good.
  const no = async (key: string, status: number, code: string) => {
    const { list: l } = await list(b)
    const was = await kit.rows()
    const said = [
      refused(await tryList(b, key), status, code),
      refused(await tryClean(b, { list: l.id, items: 'all' }, key), status, code),
    ]
    assert.deepEqual(await kit.rows(), was)
    return said
  }

  it('a contributor, a reader, a read-only key of the curator and a service, with its main key or a short one', async () => {
    await no(cole.key, 403, 'forbidden')
    await no(rita.key, 403, 'forbidden')
    for (const e of await no(await w.token(cora.id, { perm: 'read' }), 403, 'forbidden'))
      assert.match(e.message, /read-only/)
    const short = ok(
      await w.call(fab.key, 'POST', '/v1/keys/short', { writeBrain: b.slug, ref: 'run 1', ttlMinutes: 5 }),
    )
    for (const key of [
      fab.key,
      String((short.key as { secret?: string } | undefined)?.secret ?? short.secret),
    ])
      for (const e of await no(key, 403, 'forbidden')) assert.match(e.message, /agent of a person/)
  })

  it('nor a contributor whose key has the standing permission: it does what it did, and no more', async () => {
    await kit.letWrite(b, cole.key)
    await no(cole.key, 403, 'forbidden')
  })

  it('outside the brain, or with a key that does not reach it, there is no such brain; with no key, nothing', async () => {
    await no((await w.person('Sten')).key, 404, 'brain_not_found')
    // An administrator who is not in it.
    await no((await w.person('Ada', { isAdmin: true })).key, 404, 'brain_not_found')
    const other = await brain()
    await no(await w.token(cora.id, { brainIds: [other.id] }), 404, 'brain_not_found')
    assert.equal((await w.raw('GET', `/v1/brains/${b.slug}/cleanup`)).status, 401)
  })

  it('a curator in the web is sent to their agent, and to where they decide', async () => {
    const path = `/v1/brains/${b.slug}/cleanup`
    for (const r of [
      await w.callWeb(cora.web, 'GET', path),
      await w.callWeb(cora.web, 'POST', path, { list: 'lst_x', items: 'all', words: 'yes' }),
    ])
      assert.match(refused(r, 403, 'forbidden').howToProceed, /To review.*tell your agent/)
  })

  it('a curator with the standing permission may: corrected pages wait for them too', async () => {
    const x = await brain()
    await byHand(x, create('law'))
    await kit.correct(x, 'law')
    await waits(x, [edit('law', 1)])
    await kit.letWrite(x, cora.key)
    assert.equal((await kit.clean(x)).permit.proposals.length, 1)
  })

  it('L6: a revoked key does nothing more, and in an archived brain nothing is cleaned', async () => {
    const x = await brain()
    await byHand(x, create('law'))
    await protect(x, 'law')
    const { list: l } = await list(x, ['law'])
    const key = cora.key
    ok(await w.call(key, 'POST', `/v1/brains/${x.slug}/archive`))
    refused(await tryList(x, key), 403, 'forbidden')
    refused(await tryClean(x, { list: l.id, items: 'all' }, key), 403, 'forbidden')
    ok(await w.call(key, 'POST', `/v1/brains/${x.slug}/unarchive`))
    await w.db.query('UPDATE credentials SET revoked_at = $1 WHERE account_id = $2', [w.clock(), cora.id])
    refused(await tryList(x, key), 401, 'key_revoked')
    refused(await tryClean(x, { list: l.id, items: 'all' }, key), 401, 'key_revoked')
    assert.deepEqual(await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [x.id]), [])
  })
})
