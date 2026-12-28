// Whoever runs the mail server reads every link for a new password. So a change of the outgoing mail is told to every other
// administrator, also by the server there was; and before an administrator goes, whoever sends them away learns whether
// they were the last to change it, and which services work with keys they made.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { mintMainKey } from '../../src/domain/keys.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; web: string; email: string }
type Json = Record<string, unknown>

describe('a change of the outgoing mail', { skip: skipPg }, () => {
  let w: World
  let eric: Who
  let max: Who
  let ana: Who
  const person = async (name: string, isAdmin: boolean): Promise<Who> => {
    const p = await w.person(name, { isAdmin })
    const email = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [p.id]))?.email)
    return { id: p.id, web: await w.web(p.id), email }
  }
  const set = async (by: Who, o: Json = {}) => {
    const r = await w.callWeb(by.web, 'PUT', '/v1/admin/mail', {
      host: 'smtp.new.example',
      port: 465,
      secure: true,
      user: 'new-user',
      password: 'pw-secret-4321',
      fromAddress: 'new@example.com',
      ...o,
    })
    assert.equal(r.status, 200, r.text)
  }
  const told = async (of: Who) =>
    (
      await w.db.query(
        "SELECT text FROM notices WHERE account_id = $1 AND kind = 'mail.changed' ORDER BY id",
        [of.id],
      )
    ).map((r) => String(r.text))
  const mails = () => w.mails.filter((m) => /outgoing mail/.test(m.subject))
  const clean = async () => {
    await w.db.query('DELETE FROM notices')
    w.mails.length = 0
  }
  const CHANGED =
    'Eric changed the outgoing mail on 2026-10-29 10:00 UTC: it now goes through smtp.new.example. Whoever runs that server can read every link for a new password. If you did not expect it, look at the mail settings of the administration.'
  const REMOVED =
    'Eric removed the outgoing mail on 2026-10-29 10:00 UTC: nothing is sent until it is set up again. If you did not expect it, look at the mail settings of the administration.'

  before(async () => {
    w = await world()
    eric = await person('Eric', true)
    max = await person('Max', true)
    ana = await person('Ana', false)
    const out = await person('Out', true)
    await w.db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [out.id])
  })
  after(async () => w.close())

  it('the first server there is: told on the home of the others, and no mail goes by the new one', async () => {
    await set(eric)
    assert.deepEqual([await told(max), await told(eric), await told(ana)], [[CHANGED], [], []])
    const n = await w.db.one("SELECT count(*)::int AS n FROM notices WHERE kind = 'mail.changed'")
    assert.equal(n?.n, 1, 'nor to whoever is deactivated')
    // Had one gone, it would be out before another that is asked for now.
    assert.equal((await w.callWeb(max.web, 'POST', '/v1/admin/mail/test')).status, 200)
    await w.mailTo(max.email, /Test mail/)
    assert.deepEqual(mails(), [])
  })
  it('another server: also by mail, through the one there was, with no credentials in it', async () => {
    await w.setUpMail()
    await clean()
    await set(eric)
    const m = await w.mailTo(max.email, /outgoing mail/)
    assert.equal(m.subject, 'The outgoing mail of rsc-brain changed')
    assert.deepEqual(
      mails().map((x) => [x.to, x.from.address]),
      [[max.email, 'brain@example.com']],
    )
    assert.ok(m.text.startsWith(CHANGED), m.text)
    assert.doesNotMatch(JSON.stringify([m, await told(max)]), /new-user|pw-secret|4321/)
  })
  it('the same settings saved again tell nothing', async () => {
    await clean()
    await set(eric, { password: undefined })
    assert.deepEqual(await told(max), [])
  })
  it('removing it is told too, by the one there was; removing nothing is not', async () => {
    await clean()
    assert.equal((await w.callWeb(eric.web, 'DELETE', '/v1/admin/mail')).status, 200)
    assert.deepEqual(await told(max), [REMOVED])
    await w.mailTo(max.email, /outgoing mail/)
    assert.equal(mails()[0]?.from.address, 'new@example.com')
    await clean()
    assert.equal((await w.callWeb(eric.web, 'DELETE', '/v1/admin/mail')).status, 200)
    assert.deepEqual(await told(max), [])
  })
  it('the one there was does not answer, or hangs: the change is saved and answered at once', async () => {
    await w.setUpMail()
    await clean()
    w.mailFails = true
    await set(eric)
    w.mailFails = false
    assert.deepEqual(await told(max), [CHANGED])
    await w.setUpMail()
    let release = () => {}
    w.beforeMail = () =>
      new Promise((r) => {
        release = () => r()
      })
    const answered = await Promise.race([
      set(eric).then(() => 'answered'),
      new Promise((r) => setTimeout(() => r('hangs'), 5000)),
    ])
    assert.equal(answered, 'answered')
    release()
    w.beforeMail = undefined
  })
  it('a very long name of a server: its end is what is said', async () => {
    await clean()
    await set(eric, { host: `${'a.'.repeat(110)}evil.example` })
    const [text] = await told(max)
    assert.match(String(text), /…[a.]+evil\.example\. Whoever runs/)
    assert.match(String(text), /administration\.$/, 'whole')
  })

  // ── Before someone goes ────────────────────────────────────────────────
  const check = (by: Who, of: string) => w.callWeb(by.web, 'GET', `/v1/admin/accounts/${of}/to-check`)
  it('who was the last to change the mail, and when: only that one', async () => {
    await set(max, { host: 'smtp.max.example' })
    assert.deepEqual((await check(eric, max.id)).body, {
      mail: { at: '2026-10-29T10:00:00.000Z', host: 'smtp.max.example' },
      services: [],
      staysOpen: null,
    })
    assert.deepEqual((await check(max, eric.id)).body, { staysOpen: null, mail: null, services: [] })
    await w.callWeb(max.web, 'DELETE', '/v1/admin/mail')
    assert.deepEqual((await check(eric, max.id)).body.mail, { at: '2026-10-29T10:00:00.000Z', host: null })
    await set(max, { host: 'smtp.max.example' })
    await w.callWeb(eric.web, 'DELETE', '/v1/admin/mail')
    assert.equal((await check(eric, max.id)).body.mail, null, 'removed since by another')
    await set(eric)
    assert.equal((await check(eric, max.id)).body.mail, null)
  })
  it('the services that work with a key they made: each once, while the key and the service do', async () => {
    const make = async (by: Who, name: string) => {
      const r = await w.callWeb(by.web, 'POST', '/v1/admin/services', { name })
      assert.equal(r.status, 201, r.text)
      return { id: (r.body.account as { id: string }).id, key: (r.body.key as { id: string }).id }
    }
    const names = async (of: Who) =>
      ((await check(eric, of.id)).body.services as Array<{ id: string; name: string }>).map((s) => s.name)
    const [zeta, alfa, theirs] = [await make(max, 'Zeta'), await make(max, 'Alfa'), await make(eric, 'Beta')]
    const second = await w.callWeb(max.web, 'POST', `/v1/admin/services/${theirs.id}/keys`, { name: 'two' })
    await w.callWeb(max.web, 'POST', `/v1/admin/services/${alfa.id}/keys`, { name: 'two' })
    assert.deepEqual(await names(max), ['Alfa', 'Beta', 'Zeta'])
    assert.deepEqual(await names(eric), ['Beta'])
    await w.db.query('UPDATE credentials SET revoked_at = now() WHERE id = $1', [
      (second.body.key as { id: string }).id,
    ])
    await w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${zeta.id}/remove`)
    assert.deepEqual(await names(max), ['Alfa'])
    // rsc-factory connected again with their password: its key is one they made.
    const fac = await w.service('Factory')
    await w.db.query('UPDATE credentials SET revoked_at = now() WHERE account_id = $1', [fac.id])
    w.advance(3_600_000)
    await mintMainKey(w.db, w.clock, { accountId: fac.id, name: 'main' })
    assert.deepEqual(await names(max), ['Alfa'])
    await w.db.query(
      "INSERT INTO audit (at, actor_id, action, target, outcome, detail) VALUES ($1, $2, 'installation.companion.reconnect', $3, 'ok', '')",
      [w.now, max.id, fac.id],
    )
    assert.deepEqual(await names(max), ['Alfa', 'Factory'])
  })
  it('only the administration asks, in the web, about someone there is', async () => {
    assert.equal((await check(ana, max.id)).status, 403)
    assert.equal((await check(eric, 'acc_nobody')).status, 404)
  })
})
