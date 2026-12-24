// A link for a new password that an administrator makes for someone else opens their account, so it stands on whoever made
// it: it ends with their being an administrator, and is good only while they are one.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { lockResets, newReset } from '../../src/domain/login.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; key: string; web: string }
const PASSWORD = 'a long enough password'

describe('a link for a new password stands on whoever made it', { skip: skipPg }, () => {
  let w: World
  let eric: Who
  const person = async (name: string, isAdmin = false): Promise<Who> => {
    const p = await w.person(name, { isAdmin })
    return { ...p, web: await w.web(p.id) }
  }
  const linkBy = async (by: Who, of: Who) => {
    const r = await w.callWeb(by.web, 'POST', `/v1/admin/accounts/${of.id}/reset-link`)
    assert.equal(r.status, 201, r.text)
    return String(r.body.link).split('token=')[1] as string
  }
  const look = async (token: string) =>
    (await w.raw('POST', '/v1/auth/reset/look', { body: { token } })).status
  const use = async (token: string) =>
    (await w.raw('POST', '/v1/auth/reset/confirm', { body: { token, password: PASSWORD } })).status
  const password = async (of: Who) =>
    (await w.db.one('SELECT password_hash AS h FROM accounts WHERE id = $1', [of.id]))?.h
  const open = async (by: Who) =>
    (await w.db.query('SELECT 1 FROM password_resets WHERE created_by = $1 AND used_at IS NULL', [by.id]))
      .length
  const demote = (of: Who) => w.callWeb(eric.web, 'PATCH', `/v1/admin/accounts/${of.id}`, { isAdmin: false })
  const deactivate = (of: Who) => w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${of.id}/remove`)

  before(async () => {
    w = await world()
    eric = await person('Eric', true)
  })
  after(async () => w.close())

  for (const [how, lose, back] of [
    [
      'demoted',
      demote,
      (of: Who) => w.callWeb(eric.web, 'PATCH', `/v1/admin/accounts/${of.id}`, { isAdmin: true }),
    ],
    [
      'deactivated',
      deactivate,
      (of: Who) => w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${of.id}/restore`),
    ],
  ] as const)
    it(`whoever made it is ${how}: it opens nothing, not even when they are back; others go on`, async () => {
      const [bad, max] = [await person('Bad', true), await person('Max', true)]
      const [victim, ana, bo] = [await person('Victim', true), await person('Ana'), await person('Bo')]
      const [toVictim, toAna] = [await linkBy(bad, victim), await linkBy(bad, ana)]
      const others = await linkBy(max, bo)
      assert.equal(await look(toVictim), 200)
      assert.equal((await lose(bad)).status, 200)
      assert.equal(await open(bad), 0, 'they ended with it')
      assert.deepEqual([await look(toVictim), await use(toVictim)], [400, 400])
      assert.equal(await password(victim), null)
      assert.equal((await back(bad)).status, 200)
      assert.deepEqual([await look(toAna), await use(toAna)], [400, 400])
      assert.deepEqual([await look(others), await use(others)], [200, 200])
    })

  for (const [how, sql] of [
    ['no longer administers', 'UPDATE accounts SET is_admin = false WHERE id = $1'],
    ['is not active', "UPDATE accounts SET status = 'removed' WHERE id = $1"],
  ] as const)
    it(`with nobody tidying up, one whose maker ${how} is not good either`, async () => {
      const [bad, victim] = [await person('Bad', true), await person('Victim')]
      const token = await linkBy(bad, victim)
      await w.db.query(sql, [bad.id])
      assert.deepEqual([await look(token), await use(token)], [400, 400])
      assert.equal(await password(victim), null)
    })

  it('one the person asked for, or the command line made, has no maker, and is good', async () => {
    const ana = await person('Ana')
    const token = await newReset(w.db, ana.id, null, w.now)
    assert.deepEqual([await look(token), await use(token)], [200, 200])
  })

  it('what is no loss of administering ends nothing', async () => {
    const [max, ana] = [await person('Max', true), await person('Ana')]
    const token = await linkBy(max, ana)
    await w.callWeb(eric.web, 'PATCH', `/v1/admin/accounts/${max.id}`, {
      canCreateBrains: true,
      isAdmin: true,
    })
    assert.equal(await use(token), 200)
  })

  // Done by hand and left open, as if both happened at the same instant.
  const meanwhile = async (bad: Who, go: () => Promise<number>) => {
    let coming: Promise<number> | undefined
    await w.db.tx(async (db) => {
      await db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [bad.id])
      coming = go()
      assert.equal(
        await Promise.race([coming, new Promise((r) => setTimeout(() => r('waits'), 900))]),
        'waits',
      )
    })
    return coming
  }
  it('used while its maker is being demoted: it waits, and is refused', async () => {
    const [bad, victim] = [await person('Bad', true), await person('Victim', true)]
    const token = await linkBy(bad, victim)
    assert.equal(await meanwhile(bad, () => use(token)), 400)
    assert.equal(await password(victim), null)
  })
  it('made while its maker is being demoted: it waits, and none is made', async () => {
    const [bad, victim] = [await person('Bad', true), await person('Victim', true)]
    const before = await linkBy(eric, victim)
    const made = async () =>
      (await w.callWeb(bad.web, 'POST', `/v1/admin/accounts/${victim.id}/reset-link`)).status
    assert.equal(await meanwhile(bad, made), 403)
    assert.equal(await open(bad), 0)
    assert.equal(await look(before), 200, 'the one there was goes on')
  })
  it('made while the person changes their own password: it waits for them, and neither is turned away', async () => {
    const ana = await person('Ana')
    let coming: Promise<number> | undefined
    // As changePassword does it: the turn of the links, then the account.
    await w.db.tx(async (db) => {
      await lockResets(db, ana.id)
      coming = w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${ana.id}/reset-link`).then((r) => r.status)
      await new Promise((r) => setTimeout(r, 900))
      await db.query("UPDATE accounts SET password_hash = 'x' WHERE id = $1", [ana.id])
    })
    assert.equal(await coming, 201)
  })
})
