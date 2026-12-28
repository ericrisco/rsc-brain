// Nobody takes an installation over in silence. A change of the server the mail goes through reaches whoever is an
// administrator, was one lately, or becomes one while that server is in use; and each change to who administers is told on
// Home to that person and to the other administrators, not to whoever did it.
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { freshDatabase, outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; web: string }
type Notice = { id: string; kind: string; text: string; read: boolean }
const DAY = 86_400_000

describe('what administrators are told', { skip: skipPg }, () => {
  let w: World
  let eric: Who
  let mallory: Who
  const person = async (name: string, isAdmin = false): Promise<Who> => {
    const p = await w.person(name, { isAdmin })
    return { id: p.id, web: await w.web(p.id) }
  }
  const ok = async (by: Who, method: string, path: string, body?: unknown) => {
    const r = await w.callWeb(by.web, method, path, body)
    assert.ok(r.status < 300, `${path} ${r.status} ${r.text}`)
    return r
  }
  const rights = (by: Who, of: Who, isAdmin: boolean) =>
    ok(by, 'PATCH', `/v1/admin/accounts/${of.id}`, { isAdmin })
  const off = (by: Who, of: Who) => ok(by, 'POST', `/v1/admin/accounts/${of.id}/remove`)
  const back = (by: Who, of: Who) => ok(by, 'POST', `/v1/admin/accounts/${of.id}/restore`)
  const setMail = (by: Who, host: string, o = {}) =>
    ok(by, 'PUT', '/v1/admin/mail', {
      host,
      port: 465,
      secure: true,
      user: 'u',
      password: 'pw-secret-4321',
      fromAddress: 'brain@example.com',
      ...o,
    })
  // What they see on Home, with a session of now.
  const home = async (of: Who) => {
    const r = await ok({ ...of, web: await w.web(of.id) }, 'GET', '/v1/me/notices')
    return r.body as unknown as { unread: number; notices: Notice[] }
  }
  const told = async (of: Who, kind: string) =>
    (await home(of)).notices.filter((n) => n.kind === kind).map((n) => n.text)
  const stored = async (of: Who, kind = 'mail.changed') =>
    (
      await w.db.query('SELECT text FROM notices WHERE account_id = $1 AND kind = $2 ORDER BY id', [
        of.id,
        kind,
      ])
    ).map((r) => String(r.text))
  const through = (host: string) => new RegExp(`^Mallory changed the outgoing mail on .* through ${host}\\.`)

  before(async () => {
    w = await world()
  })
  after(async () => w.close())
  beforeEach(async () => {
    eric = await person('Eric', true)
    mallory = await person('Mallory', true)
  })
  afterEach(async () => {
    await w.db.query('UPDATE accounts SET is_admin = false')
    await w.db.query('UPDATE installation SET mail = NULL')
    await w.db.query('DELETE FROM notices')
  })

  describe('the server the mail goes through', () => {
    for (const [name, away, again] of [
      ['rights taken and given back', rightsOff, rightsOn],
      ['deactivated and reactivated', off, back],
    ] as const) {
      it(`${name} around the change: told, and it is there when they are an administrator again`, async () => {
        const vic = await person('Vic', true)
        await away(mallory, vic)
        await setMail(mallory, 'evil.example')
        await again(mallory, vic)
        const got = await told(vic, 'mail.changed')
        assert.equal(got.length, 1)
        assert.match(String(got[0]), through('evil.example'))
      })
    }
    async function rightsOff(by: Who, of: Who) {
      return rights(by, of, false)
    }
    async function rightsOn(by: Who, of: Who) {
      return rights(by, of, true)
    }
    it('one who was an administrator in the last 30 days is told at once, with no mail; before that, no', async () => {
      const [late, old] = [await person('Late', true), await person('Old', true)]
      const [gone, longGone] = [await person('Gone', true), await person('LongGone', true)]
      await rights(eric, old, false)
      await off(eric, longGone)
      w.advance(29 * DAY)
      ;[eric, mallory] = [
        { ...eric, web: await w.web(eric.id) },
        { ...mallory, web: await w.web(mallory.id) },
      ]
      await rights(eric, late, false)
      await off(eric, gone)
      w.advance(2 * DAY)
      ;[eric, mallory] = [
        { ...eric, web: await w.web(eric.id) },
        { ...mallory, web: await w.web(mallory.id) },
      ]
      await w.setUpMail()
      w.mails.length = 0
      await setMail(mallory, 'evil.example')
      const n = async (of: Who) => (await stored(of)).length
      assert.deepEqual([await n(late), await n(gone), await n(old), await n(longGone)], [1, 1, 0, 0])
      const mailOf = async (of: Who) =>
        String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [of.id]))?.email)
      await w.mailTo(await mailOf(eric), /outgoing mail/)
      // The mails of one change go one after the other: had there been more, they would be out before one asked for now.
      await ok(eric, 'POST', '/v1/admin/mail/test')
      await w.mailTo(await mailOf(eric), /Test mail/)
      assert.deepEqual(
        w.mails.filter((m) => /outgoing mail/.test(m.subject)).map((m) => m.to),
        [await mailOf(eric)],
      )
      // Whoever was one longer ago learns it on being one again, however old the change is.
      w.advance(60 * DAY)
      eric.web = await w.web(eric.id)
      await rights(eric, old, true)
      await back(eric, longGone)
      for (const p of [old, longGone])
        assert.match(String((await told(p, 'mail.changed'))[0]), through('evil.example'))
      // What waited for months for whoever comes back is seen, once.
      await rights(eric, late, true)
      assert.equal((await told(late, 'mail.changed')).length, 1)
      assert.equal((await stored(late)).length, 1)
    })
    it('a new administrator is told of the last change; not whoever made it, nor twice, nor with no mail', async () => {
      await setMail(mallory, 'first.example')
      await setMail(mallory, 'evil.example')
      const nou = await person('Nou')
      await rights(eric, nou, true)
      const got = await told(nou, 'mail.changed')
      assert.equal(got.length, 1)
      assert.match(String(got[0]), through('evil.example'))
      await ok(nou, 'POST', '/v1/me/notices/read')
      await rights(eric, nou, false)
      w.advance(31 * DAY)
      eric.web = await w.web(eric.id)
      mallory.web = await w.web(mallory.id)
      const at = async () =>
        (
          await w.db.query("SELECT at FROM notices WHERE account_id = $1 AND kind = 'mail.changed'", [nou.id])
        ).map((r) => (r.at as Date).toISOString())
      const was = await at()
      await rights(eric, nou, true)
      assert.deepEqual(await at(), was, 'read once: neither another nor the same brought to today')
      // Another server since, while they were out of it for long: having read of the one before does not count.
      await rights(eric, nou, false)
      w.advance(31 * DAY)
      eric.web = await w.web(eric.id)
      mallory.web = await w.web(mallory.id)
      await setMail(mallory, 'worse.example')
      assert.equal((await stored(nou)).length, 1)
      await rights(eric, nou, true)
      assert.match(String((await stored(nou))[1]), through('worse.example'))
      // Another field saved since is not another server.
      await setMail(eric, 'worse.example', { password: undefined, fromAddress: 'other@example.com' })
      await rights(eric, mallory, false)
      await w.db.query("DELETE FROM notices WHERE kind = 'mail.changed'")
      await rights(eric, mallory, true)
      assert.deepEqual(await stored(mallory), [], 'their own')
      await ok(mallory, 'DELETE', '/v1/admin/mail')
      const last = await person('Last')
      await rights(eric, last, true)
      assert.deepEqual(await stored(last), [], 'no server in use')
    })
    it('nor whoever is made an administrator while deactivated, until they are back', async () => {
      await setMail(mallory, 'evil.example')
      const vic = await person('Vic')
      await off(eric, vic)
      await rights(eric, vic, true)
      assert.deepEqual(await stored(vic), [])
      await back(eric, vic)
      assert.equal((await told(vic, 'mail.changed')).length, 1)
    })
    it('who is no longer an administrator neither sees nor counts them, and marking all read leaves them', async () => {
      const vic = await person('Vic', true)
      await setMail(mallory, 'evil.example')
      assert.equal((await home(vic)).unread, 1)
      await rights(eric, vic, false)
      const out = await home(vic)
      assert.deepEqual([out.unread, out.notices.map((n) => n.kind)], [1, ['admins.changed']])
      await ok(vic, 'POST', '/v1/me/notices/read')
      await rights(eric, vic, true)
      const n = (await home(vic)).notices.find((x) => x.kind === 'mail.changed')
      assert.equal(n?.read, false)
    })
    it('a change of who administers and one of the mail take turns', async () => {
      const vic = await person('Vic')
      let saving: Promise<unknown> | undefined
      await w.db.tx(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
        saving = outside(() => setMail(mallory, 'turns.example'))
        assert.ok(await waitsFor(db, saving))
        await db.query('UPDATE accounts SET is_admin = true WHERE id = $1', [vic.id])
      })
      await saving
      assert.equal((await stored(vic)).length, 1)
    })
    it('and one who joins as an administrator while it is being saved is told of it', async () => {
      const r = await ok(eric, 'POST', '/v1/invitations', { emails: ['turns@example.com'], isAdmin: true })
      const link = (r.body.invitations as Array<{ link: string }>)[0]?.link
      const token = /token=([\w-]+)/.exec(String(link))?.[1]
      let saving: Promise<unknown> | undefined
      let joining: ReturnType<World['raw']> | undefined
      await w.db.tx(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
        saving = outside(() => setMail(mallory, 'evil.example'))
        assert.ok(await waitsFor(db, saving))
        joining = outside(() =>
          w.raw('POST', '/v1/invitations/accept', {
            headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
            body: { token, name: 'Nou', password: 'a long password' },
          }),
        )
        assert.ok(await waitsFor(db, joining, 2), 'it waits behind it')
      })
      await saving
      const joined = await joining
      assert.ok(joined)
      assert.equal(joined.status, 201, joined.text)
      const got = await stored({ id: (joined.body.account as { id: string }).id, web: '' })
      assert.equal(got.length, 1)
      assert.match(String(got[0]), through('evil.example'))
    })
    it('to-check: who changed the server, not who saved another field since', async () => {
      const check = async (of: Who) =>
        (await ok(eric, 'GET', `/v1/admin/accounts/${of.id}/to-check`)).body.mail as { host: string } | null
      await setMail(mallory, 'evil.example')
      const at = (await w.db.one('SELECT mail_server_at AS at FROM installation'))?.at as Date
      w.advance(60_000)
      await setMail(eric, 'evil.example', { password: undefined, fromAddress: 'new@example.com' })
      assert.deepEqual(await check(mallory), { at: at.toISOString(), host: 'evil.example' })
      assert.equal(await check(eric), null)
      for (const o of [{ port: 587 }, { user: 'someone' }]) {
        await setMail(mallory, 'evil.example')
        await setMail(eric, 'evil.example', o)
        assert.deepEqual([(await check(eric))?.host, await check(mallory)], ['evil.example', null])
      }
    })
  })

  describe('who administers', () => {
    const of = (p: Who) => stored(p, 'admins.changed')
    it('made one, or no longer: them and the others, with who did it, not whoever did', async () => {
      const ana = await person('Ana')
      const reader = await person('Reader')
      await rights(eric, ana, true)
      assert.deepEqual(await of(ana), ['Eric made you an administrator.'])
      assert.deepEqual(await of(mallory), ['Eric made Ana an administrator.'])
      await rights(eric, ana, false)
      assert.deepEqual((await of(ana)).slice(1), ['Eric took your administrator rights away.'])
      assert.deepEqual((await of(mallory)).slice(1), ["Eric took Ana's administrator rights away."])
      await rights(eric, ana, false)
      await ok(eric, 'PATCH', `/v1/admin/accounts/${ana.id}`, { canCreateBrains: true })
      assert.deepEqual([(await of(ana)).length, (await of(mallory)).length], [2, 2], 'nothing changed')
      assert.deepEqual([await of(eric), await of(reader)], [[], []])
      await rights(eric, eric, false)
      assert.deepEqual((await of(mallory)).slice(2), ['Eric gave up being an administrator.'])
      assert.deepEqual(await of(eric), [])
    })
    it('deactivated and brought back as one; the person finds both, and a mail reaches the others', async () => {
      await w.setUpMail()
      const vic = await person('Vic', true)
      const reader = await person('Reader')
      w.mails.length = 0
      await off(mallory, vic)
      const to = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [eric.id]))?.email)
      assert.match(
        (await w.mailTo(to, /administrators of rsc-brain changed/)).text,
        /^Mallory deactivated Vic, an administrator\./,
      )
      await back(mallory, vic)
      await back(mallory, vic)
      await off(mallory, reader)
      await back(mallory, reader)
      assert.deepEqual(await of(eric), [
        'Mallory deactivated Vic, an administrator.',
        'Mallory reactivated Vic, an administrator.',
      ])
      assert.deepEqual((await told(vic, 'admins.changed')).sort(), [
        'Mallory deactivated your account, which has administrator rights.',
        'Mallory reactivated your account, which has administrator rights.',
      ])
      assert.deepEqual([await of(mallory), await of(reader)], [[], []])
    })
    it('invited by two: neither of them is told that they joined, the others are', async () => {
      const max = await person('Max', true)
      let link = ''
      for (const by of [max, eric]) {
        const r = await ok(by, 'POST', '/v1/invitations', { emails: ['by-two@example.com'], isAdmin: true })
        link = String((r.body.invitations as Array<{ link: string }>)[0]?.link)
      }
      const r = await w.raw('POST', '/v1/invitations/accept', {
        headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
        body: { token: /token=([\w-]+)/.exec(link)?.[1], name: 'Nou', password: 'a long password' },
      })
      assert.equal(r.status, 201, r.text)
      assert.deepEqual([await of(eric), await of(max)], [[], []])
      assert.deepEqual(await of(mallory), ['Nou joined as an administrator, invited by Eric.'])
    })
    it('one who joins by invitation: one notice each, also with brains to curate; and told of the mail', async () => {
      await setMail(mallory, 'evil.example')
      const ana = await person('Ana')
      for (const slug of ['one', 'two']) {
        await ok(ana, 'POST', '/v1/brains', { slug })
        await w.member(slug, mallory.id, 'curator')
      }
      const join = async (email: string, brains: unknown[]) => {
        const sent = await ok(eric, 'POST', '/v1/invitations', { emails: [email], isAdmin: true, brains })
        await w.db.query("DELETE FROM notices WHERE kind <> 'mail.changed'")
        const link = (sent.body.invitations as Array<{ link: string }>)[0]?.link
        const r = await w.raw('POST', '/v1/invitations/accept', {
          headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
          body: { token: /token=([\w-]+)/.exec(String(link))?.[1], name: 'Nou', password: 'a long password' },
        })
        assert.equal(r.status, 201, r.text)
        return { id: (r.body.account as { id: string }).id, web: '' }
      }
      const all = async (p: Who) =>
        (
          await w.db.query("SELECT text FROM notices WHERE account_id = $1 AND kind <> 'mail.changed'", [
            p.id,
          ])
        ).map((r) => r.text)
      const plain = await join('plain@example.com', [])
      assert.deepEqual(await all(mallory), ['Nou joined as an administrator, invited by Eric.'])
      assert.deepEqual([await all(eric), await all(plain)], [[], []])
      assert.match(String((await stored(plain))[0]), through('evil.example'))
      await join('both@example.com', [
        { slug: 'one', role: 'curator' },
        { slug: 'two', role: 'curator' },
      ])
      assert.deepEqual(await all(mallory), [
        'Nou joined as an administrator, invited by Eric, and curates one, two.',
      ])
      // Who curates and does not administer is told of their brain, as ever.
      assert.equal((await all(ana)).length, 2)
    })
  })

  it('at the update (0052): who made the mail go through its server is read from the audit', async () => {
    const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
    const until = [...files, ...STEPS.map((s) => s.id)].filter((id) => id < '0052').sort()
    for (const [lines, by] of [
      [[], null],
      [
        [
          ['acc_a', 'one.example:465 from a@x.com; password set'],
          ['acc_b', 'two.example:465 from a@x.com; password set'],
          ['acc_c', 'two.example:465 from b@x.com'],
        ],
        ['acc_b', 2],
      ],
      [
        [
          ['acc_a', 'one.example:465 from a@x.com'],
          ['acc_b', 'removed'],
        ],
        ['acc_b', 2],
      ],
    ] as Array<[string[][], [string, number] | null]>) {
      const t = await freshDatabase()
      try {
        await migrate(t.db, MIGRATIONS_DIR, { until })
        for (const [i, [actor, detail]] of lines.entries())
          await t.db.query(
            "INSERT INTO audit (at, actor_id, action, target, outcome, detail) VALUES ($1, $2, 'settings.mail', 'mail', 'ok', $3)",
            [new Date(Date.UTC(2026, 0, i + 1)), actor, detail],
          )
        await migrate(t.db)
        const r = await t.db.one('SELECT mail_server_by AS by, mail_server_at AS at FROM installation')
        assert.deepEqual([r?.by, (r?.at as Date | null)?.getUTCDate()], by ?? [null, undefined])
      } finally {
        await t.drop()
      }
    }
  })
})
