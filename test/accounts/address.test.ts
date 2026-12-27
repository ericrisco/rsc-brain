// The address of the installation, changed from the administration (spec own-email-and-address, D6 to D8, D10) and by the
// installer when its domain changes (D11): PUT /v1/admin/settings with "publicUrl", and `rsc-brain address`. Whatever
// carries it uses the new one at the next request.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const OLD = 'https://old.example.com'
const NEW = 'https://brain.example.com'
const CLI = new URL('../../src/cli/main.ts', import.meta.url).pathname

describe('the address of the installation', { skip: skipPg }, () => {
  let w: World
  let ada: { id: string; key: string }
  let bea: { id: string; key: string }
  let web: string
  before(async () => {
    w = await world()
    ada = await w.person('Ada', { isAdmin: true })
    bea = await w.person('Bea', { isAdmin: true })
    web = await w.web(ada.id)
  })
  after(async () => w.close())

  const put = (body: Json, session = web) => w.callWeb(session, 'PUT', '/v1/admin/settings', body)
  const stored = async () => (await w.db.one('SELECT public_url AS u FROM installation WHERE id = 1'))?.u
  const store = (u: string | null) => w.db.query('UPDATE installation SET public_url = $1 WHERE id = 1', [u])

  describe('D6: what carries it uses the new one, without restarting', () => {
    before(async () => {
      await store(OLD)
      await w.call(ada.key, 'POST', '/v1/brains', { slug: 'one', purpose: 'One.' })
    })

    // Each of these as a person or an agent gets it.
    const carriers: Array<[string, () => Promise<string>]> = [
      ['the settings', async () => (await w.callWeb(web, 'GET', '/v1/admin/settings')).text],
      [
        'the link of an invitation',
        async () =>
          (await w.callWeb(web, 'POST', '/v1/invitations', { emails: [`i${Math.random()}@example.com`] }))
            .text,
      ],
      [
        'the link for a new password',
        async () => (await w.callWeb(web, 'POST', `/v1/admin/accounts/${bea.id}/reset-link`, {})).text,
      ],
      ['how to connect an agent', async () => (await w.callWeb(web, 'GET', '/v1/connect')).text],
      ['the API as it describes itself', async () => (await w.raw('GET', '/v1/openapi.json')).text],
      [
        'where an agent signs in',
        async () => (await w.raw('GET', '/.well-known/oauth-authorization-server')).text,
      ],
      [
        'what it signs in to',
        async () => (await w.raw('GET', '/.well-known/oauth-protected-resource/mcp')).text,
      ],
      [
        'the answer to an agent without a key',
        async () => String((await w.raw('POST', '/mcp', { body: {} })).headers.get('www-authenticate')),
      ],
      [
        'a notice by email',
        async () => {
          await w.setUpMail()
          w.mails.length = 0
          const cy = await w.person('Cy', { isAdmin: true })
          await w.callWeb(web, 'PATCH', `/v1/admin/accounts/${cy.id}`, { isAdmin: false })
          await w.db.query('UPDATE installation SET mail = NULL WHERE id = 1')
          return w.mails.map((m) => m.text).join('\n')
        },
      ],
    ]
    it('links, invitations, notices, and what agents are told', async () => {
      const read = async () => {
        const out = new Map<string, string>()
        for (const [name, get] of carriers) out.set(name, await get())
        return out
      }
      for (const [name, text] of await read()) assert.ok(text.includes(OLD), `${name}: ${text.slice(0, 300)}`)
      const r = await put({ base: { publicUrl: OLD }, publicUrl: NEW })
      assert.deepEqual([r.status, r.body.publicUrl], [200, NEW], r.text)
      for (const [name, text] of await read()) {
        assert.ok(text.includes(NEW), `${name}: ${text.slice(0, 300)}`)
        assert.ok(!text.includes(OLD), `${name} still says the old one: ${text.slice(0, 300)}`)
      }
    })

    it('a page of the new address may call the MCP endpoint, one of the old may not', async () => {
      const from = async (origin: string) =>
        (await w.raw('POST', '/mcp', { headers: { origin }, body: {} })).status
      assert.deepEqual([await from(NEW), await from(OLD)], [401, 403])
    })

    it('a key and a connected app made before go on: neither carries the address', async () => {
      const app = await w.app(ada.id, [])
      await store(OLD)
      assert.equal((await put({ publicUrl: NEW })).status, 200)
      for (const key of [ada.key, app]) assert.equal((await w.call(key, 'GET', '/v1/me')).status, 200)
    })

    it('the other administrators are told, with both; it is audited', async () => {
      await store(OLD)
      await w.db.query('DELETE FROM notices')
      await put({ publicUrl: NEW })
      const n = await w.db.query('SELECT account_id, text FROM notices')
      assert.deepEqual(
        n.map((x) => x.account_id),
        [bea.id],
      )
      assert.ok(String(n[0]?.text).includes(OLD) && String(n[0]?.text).includes(NEW), String(n[0]?.text))
      const line = await w.db.one(
        "SELECT detail, actor_id FROM audit WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
      )
      assert.deepEqual([line?.actor_id, String(line?.detail).includes(NEW)], [ada.id, true])
      // The same again is no change: nobody is told.
      await put({ publicUrl: `${NEW}/` })
      assert.equal((await w.db.query('SELECT 1 FROM notices')).length, 1)
    })
  })

  describe('D7: only an administrator, in the web', () => {
    it('anyone else is refused, and so is any key, an administrator’s too', async () => {
      await store(OLD)
      const dan = await w.person('Dan')
      const service = await w.service('Bot')
      const cura = await w.person('Cura')
      await w.member('one', cura.id, 'curator')
      const tries = [
        await put({ publicUrl: NEW }, await w.web(dan.id)),
        await put({ publicUrl: NEW }, await w.web(cura.id)),
        await w.call(ada.key, 'PUT', '/v1/admin/settings', { publicUrl: NEW }),
        await w.call(await w.app(ada.id, []), 'PUT', '/v1/admin/settings', { publicUrl: NEW }),
        await w.call(service.key, 'PUT', '/v1/admin/settings', { publicUrl: NEW }),
        await w.callWeb(web, 'PUT', '/v1/admin/settings', { publicUrl: NEW }, { csrf: false }),
      ]
      for (const r of tries) assert.equal(r.status, 403, r.text)
      assert.equal((await w.call(null, 'PUT', '/v1/admin/settings', { publicUrl: NEW })).status, 401)
      assert.equal(await stored(), OLD)
    })
  })

  describe('D8: only an address people can open', () => {
    it('refuses what is not one, and says how to write it', async () => {
      await store(OLD)
      for (const publicUrl of [
        '',
        '   ',
        'brain.example.com',
        'localhost:8090',
        'javascript:alert(1)',
        'ftp://brain.example.com',
        'https://ana:secret@brain.example.com',
        'https://ana@brain.example.com',
        'https://brain.example.com/admin/branding',
        'https://brain.example.com/brain',
        'https://brain.example.com/..;/x',
        'https://brain.example.com?x=1',
        'https://brain.example.com?',
        'https://brain.example.com#x',
        'https://brain.example.com:99999',
        'https://brain example.com',
        'https://$(id).example.com',
        `https://${'a'.repeat(300)}.com`,
        7,
        null,
        [NEW],
        {},
      ]) {
        const r = await put({ publicUrl })
        assert.deepEqual([r.status, r.body.error?.code], [400, 'invalid_request'], JSON.stringify(publicUrl))
        assert.match(String(r.body.error?.howToProceed), /https:\/\/brain\.example\.com/)
      }
      assert.equal(await stored(), OLD)
    })

    it('takes a port, capitals, a final slash, a name with accents and this machine, and keeps each written one way', async () => {
      for (const [typed, kept] of [
        ['https://brain.example.com:8443', 'https://brain.example.com:8443'],
        ['HTTPS://Brain.Example.COM/', 'https://brain.example.com'],
        ['  https://brain.example.com:443  ', 'https://brain.example.com'],
        ['https://cerebro.españa.example', 'https://cerebro.xn--espaa-rta.example'],
        ['http://192.168.1.20:8090', 'http://192.168.1.20:8090'],
        ['http://localhost:8090', 'http://localhost:8090'],
      ]) {
        const r = await put({ publicUrl: typed })
        assert.deepEqual([r.status, r.body.publicUrl], [200, kept], r.text)
        assert.equal(await stored(), kept)
      }
    })
  })

  it('D10: a save on an address someone changed since is refused, and says the one there is', async () => {
    await store(OLD)
    assert.equal((await put({ base: { publicUrl: OLD }, publicUrl: NEW }, await w.web(bea.id))).status, 200)
    const late = await put({ base: { publicUrl: OLD }, publicUrl: 'https://mine.example.com' })
    assert.deepEqual([late.status, late.body.error?.code], [409, 'settings_changed'], late.text)
    assert.equal(((late.body.error as Json).current as Json).publicUrl, NEW)
    assert.equal(await stored(), NEW)
    // Another field of the same settings is nobody's conflict.
    assert.equal((await put({ base: { name: 'Test' }, name: 'Test' })).status, 200)
  })

  describe('D11: rsc-brain address, for the installer', () => {
    const run = (...args: string[]) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        const p = spawn(process.execPath, [CLI, 'address', ...args], {
          env: { ...process.env, RSC_BRAIN_DATABASE_URL: w.url },
        })
        let [out, err] = ['', '']
        p.stdout.on('data', (d) => {
          out += d
        })
        p.stderr.on('data', (d) => {
          err += d
        })
        p.on('close', (code) => resolve({ code: code ?? -1, out, err }))
      })

    it('changes the address only while it is the one of the domain before', async () => {
      await store(OLD)
      const r = await run('--from', `${OLD}/`, '--to', NEW)
      assert.equal(r.code, 0, r.err)
      assert.ok(r.out.includes(NEW), r.out)
      assert.equal(await stored(), NEW)
      const line = await w.db.one(
        "SELECT actor_id, detail FROM audit WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
      )
      assert.deepEqual([line?.actor_id, String(line?.detail).includes(NEW)], [null, true])
    })

    it('one set by hand stays, and it says which', async () => {
      await store('https://by-hand.example.com')
      const r = await run('--from', OLD, '--to', NEW)
      assert.equal(r.code, 0, r.err)
      assert.match(r.out, /by-hand\.example\.com/)
      assert.equal(await stored(), 'https://by-hand.example.com')
    })

    it('before the first-time setup there is none to change', async () => {
      await store(null)
      assert.equal((await run('--from', OLD, '--to', NEW)).code, 0)
      assert.equal(await stored(), null)
    })

    it('says what is missing, and refuses what is no address', async () => {
      await store(OLD)
      const none = await run('--from', OLD)
      assert.equal(none.code, 2)
      assert.match(none.err, /--from and --to/)
      assert.equal((await run('--from', OLD, '--to', 'javascript:alert(1)')).code, 1)
      assert.equal(await stored(), OLD)
    })
  })
})
