// A person changes their own name (spec own-email-and-address, D15 and D16): PUT /v1/me/name, in the web, with no password.
// What they signed is still theirs, under the new name; nobody else changes it, an administrator neither.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

// Zero-width, soft hyphen, fillers that are letters, the blank of Braille, marks of direction, selectors, tags, half a pair.
const UNSEEN = [
  ...'\u00ad\u034f\u061c\u115f\u1160\u17b4\u180e\u200b\u200c\u200d\u200e\u202e\u2060\u2066\u2800\u3164\ufe0f\ufeff\uffa0\u{e0041}\u{1d159}\u{16fe4}',
  '\ud800',
  '\u0007',
]

describe('changing your own name', { skip: skipPg }, () => {
  let w: World
  let ana: { id: string; key: string }
  let ada: { id: string; key: string }
  let web: string
  let adminWeb: string
  before(async () => {
    w = await world()
    ana = await w.person('Ana')
    ada = await w.person('Ada', { isAdmin: true })
    web = await w.web(ana.id)
    adminWeb = await w.web(ada.id)
    await w.call(ana.key, 'POST', '/v1/brains', { slug: 'mine', purpose: 'Mine.' })
  })
  after(async () => w.close())
  const put = (name: unknown, session = web) => w.callWeb(session, 'PUT', '/v1/me/name', { name })
  const nameNow = async () => (await w.db.one('SELECT name FROM accounts WHERE id = $1', [ana.id]))?.name

  it('D15: shows at once in who I am, in People and in what was signed before, which is still mine', async () => {
    const e = await w.call(ana.key, 'POST', '/v1/brains/mine/entries', {
      type: 'note',
      title: 'Before',
      content: 'Signed with the old name.',
    })
    assert.equal(e.status, 201, e.text)
    const r = await put('  Ana Ruiz  ')
    assert.deepEqual([r.status, r.body], [200, { name: 'Ana Ruiz' }], r.text)
    const me = await w.callWeb(web, 'GET', '/v1/me')
    assert.equal((me.body.account as { name: string }).name, 'Ana Ruiz')
    for (const path of ['/v1/people', '/v1/admin/accounts', '/v1/admin/audit']) {
      const got = await w.callWeb(adminWeb, 'GET', path)
      assert.ok(got.text.includes('Ana Ruiz'), `${path}: ${got.text.slice(0, 300)}`)
    }
    const { receipt } = e.body as { receipt: { entryId: string } }
    const read = await w.call(ana.key, 'GET', `/v1/entries/${receipt.entryId}?history=1`)
    assert.equal(read.status, 200, read.text)
    const signed = (read.body.history as Array<{ authorId: string; authorName: string }>)[0]
    assert.deepEqual([signed?.authorId, signed?.authorName], [ana.id, 'Ana Ruiz'], read.text)
    const line = await w.db.one("SELECT actor_id, detail FROM audit WHERE action = 'account.rename'")
    assert.deepEqual(line, { actor_id: ana.id, detail: 'Ana -> Ana Ruiz' })
  })

  it('no session ends and no key stops; the same name again changes nothing', async () => {
    const other = await w.web(ana.id)
    for (let i = 0; i < 2; i++) assert.equal((await put('Ana R.')).status, 200)
    assert.equal(await nameNow(), 'Ana R.')
    assert.equal((await w.callWeb(other, 'GET', '/v1/me')).status, 200)
    assert.equal((await w.call(ana.key, 'GET', '/v1/me')).status, 200)
    const lines = await w.db.query("SELECT 1 FROM audit WHERE detail = 'Ana R. -> Ana R.'")
    assert.equal(lines.length, 0)
  })

  it('refuses none, a long one, and one with characters that hide or turn the text', async () => {
    const was = await nameNow()
    for (const name of [
      '',
      '   ',
      'x'.repeat(81),
      'A\u200bda',
      'A\u202eda',
      'Ada\nadmin',
      7,
      null,
      undefined,
    ]) {
      const r = await put(name)
      assert.deepEqual([r.status, r.body.error?.code], [400, 'invalid_request'], JSON.stringify(name))
    }
    // Every one that nobody sees, inside a name or as the whole of it; and one with nothing to see.
    for (const c of UNSEEN)
      for (const name of [`A${c}da`, c, `${c} ${c}`]) {
        const r = await put(name)
        assert.equal(r.status, 400, JSON.stringify([...name].map((x) => x.codePointAt(0)?.toString(16))))
      }
    for (const name of ['\u0301', '\u0301 \u0301']) assert.equal((await put(name)).status, 400)
    assert.equal(await nameNow(), was)
    for (const name of [
      'Ana \u{1f469}\u200d\u{1f4bb}',
      'عل\u06cc\u200cرضا',
      'Zoë Ñandú',
      '李小龍',
      "Aoife O'Brien-Ní",
      'x'.repeat(80),
    ])
      assert.equal((await put(name)).status, 200, name)
  })

  it('D16: nobody changes the name of another: not an administrator, nor a key, nor a forged request', async () => {
    await put('Ana Ruiz')
    const byAdmin = await w.callWeb(adminWeb, 'PATCH', `/v1/admin/accounts/${ana.id}`, { name: 'Mallory' })
    assert.deepEqual([byAdmin.status, byAdmin.body.error?.code], [400, 'invalid_request'], byAdmin.text)
    // What says whose is not read: it is always the caller's own.
    await w.callWeb(adminWeb, 'PUT', '/v1/me/name', { name: 'Ada Two', account: ana.id, id: ana.id })
    const byKey = await w.call(ana.key, 'PUT', '/v1/me/name', { name: 'Mallory' })
    assert.deepEqual([byKey.status, byKey.body.error?.code], [403, 'web_only'])
    const service = await w.service('Bot')
    assert.equal((await w.call(service.key, 'PUT', '/v1/me/name', { name: 'Mallory' })).status, 403)
    const forged = await w.callWeb(web, 'PUT', '/v1/me/name', { name: 'Mallory' }, { csrf: false })
    assert.equal(forged.status, 403)
    assert.equal(await nameNow(), 'Ana Ruiz')
  })
})
