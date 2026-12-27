// A person changes the email they sign in with, from their profile: POST /v1/me/email (spec own-email-and-address, D1 to
// D5). The email is the door of the account, so it asks for what a new password asks (the current password, the code of
// the second factor, the same brake) and ends the other sessions; keys go on. Taking an email somebody invited gives
// nothing, and two who want the same one never both get it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { INVITATION_LOCK } from '../../src/domain/invitations.ts'
import { BRAKE, EMAIL_CHANGES_PER_DAY, newReset } from '../../src/domain/login.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const WEB = { 'x-requested-with': 'rsc-brain-web' }
const PW = 'correct horse battery staple'

describe('changing the email you sign in with', { skip: skipPg }, () => {
  let w: World
  let admin: { id: string; key: string; email: string }
  let hash: string
  before(async () => {
    w = await world()
    hash = await hashPassword(PW)
    admin = await person('Ada', { isAdmin: true })
  })
  after(async () => w.close())

  const person = async (name: string, o: Parameters<World['person']>[1] = {}) => {
    const p = await w.person(name, o)
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, hash])
    return { ...p, email: await emailNow(p.id) }
  }
  const emailNow = async (id: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id]))?.email)
  const login = (email: string, password = PW, code?: string) =>
    w.raw('POST', '/v1/auth/login', { headers: WEB, body: { email, password, ...(code ? { code } : {}) } })
  const change = (session: string, email: unknown, o: { current?: string; code?: string } = {}) =>
    w.callWeb(session, 'POST', '/v1/me/email', { current: PW, email, ...o })
  const failures = async (email: string) =>
    (await w.db.one<{ failures: number }>('SELECT failures FROM login_brakes WHERE email = $1', [email]))
      ?.failures ?? 0
  const invite = async (email: string, brains: Array<{ slug: string; role: string }>) => {
    const r = await w.callWeb(await w.web(admin.id), 'POST', '/v1/invitations', { emails: [email], brains })
    assert.equal(r.status, 201, r.text)
    const [one] = r.body.invitations as Array<{ id: string; link: string }>
    return { id: String(one?.id), token: String(one?.link).split('token=')[1] as string }
  }
  const accept = (token: string) =>
    w.raw('POST', '/v1/invitations/accept', {
      headers: WEB,
      body: { token, name: 'Newcomer', password: 'yet another long password' },
    })
  const brainsOf = async (id: string) =>
    (
      await w.db.query(
        'SELECT b.slug FROM memberships m JOIN brains b ON b.id = m.brain_id WHERE m.account_id = $1',
        [id],
      )
    ).map((r) => r.slug)
  const withFactor = async (session: string) => {
    const seed = String((await w.callWeb(session, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(session, 'POST', '/v1/me/totp/confirm', { code: totpAt(seed, stepOf(w.now)) })
    w.advance(30_000)
    return () => totpAt(seed, stepOf(w.now))
  }

  describe('D1: the new one signs in with the same password, the old one does not', () => {
    it('changes it, says it, and writes it in the audit with both emails', async () => {
      const p = await person('Pia')
      const r = await change(await w.web(p.id), 'pia.new@example.com')
      assert.deepEqual([r.status, r.body.email], [200, 'pia.new@example.com'], r.text)
      assert.equal((await login('pia.new@example.com')).status, 200)
      assert.equal((await login(p.email)).status, 401)
      const line = await w.db.one(
        "SELECT detail FROM audit WHERE action = 'auth.email_change' AND actor_id = $1 AND outcome = 'ok'",
        [p.id],
      )
      assert.match(String(line?.detail), new RegExp(`${p.email} -> pia\\.new@example\\.com`))
      // What the web shows of the person is the new one at once.
      const me = await w.callWeb(await w.web(p.id), 'GET', '/v1/me')
      assert.equal((me.body.account as { email: string }).email, 'pia.new@example.com')
    })

    it('capitals and spaces around it are the same email: it is kept in lower case', async () => {
      const p = await person('Caps')
      const r = await change(await w.web(p.id), '  Caps.NEW@Example.COM ')
      assert.equal(r.body.email, 'caps.new@example.com', r.text)
      assert.equal((await login('CAPS.new@example.com')).status, 200)
    })

    it('the old email is told, without the whole new one; with no mail set up nothing is promised', async () => {
      const p = await person('Mel')
      const web = await w.web(p.id)
      assert.equal((await change(web, 'mel.one@example.com')).body.told, false)
      await w.setUpMail()
      const r = await change(web, 'mel.two@example.com')
      assert.equal(r.body.told, true, r.text)
      const m = await w.mailTo('mel.one@example.com', /email/i)
      assert.match(m.text, /m…@example\.com/)
      assert.doesNotMatch(m.text, /mel\.two/)
      assert.match(m.text, /administrator/)
      // A mail that cannot go does not undo the change.
      w.mailFails = true
      try {
        const again = await change(web, 'mel.three@example.com')
        assert.deepEqual([again.status, again.body.told], [200, false], again.text)
      } finally {
        w.mailFails = false
        await w.db.query('UPDATE installation SET mail = NULL WHERE id = 1')
      }
    })

    it('a sign-in with the old email that was on its way when it changed opens nothing', async () => {
      const p = await person('Slow')
      const web = await w.web(p.id)
      let coming: ReturnType<typeof login> | undefined
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [p.id])
        coming = outside(() => login(p.email))
        assert.equal(
          await waitsFor(db, coming),
          true,
          'the password was checked, and it waits for the account',
        )
        await db.query("UPDATE accounts SET email = 'slow.new@example.com' WHERE id = $1", [p.id])
      })
      assert.equal((await coming)?.status, 401)
      assert.equal((await w.callWeb(web, 'GET', '/v1/me')).status, 200)
    })
  })

  describe('D2: without the password, or the code, nothing changes', () => {
    it('a wrong password says so and counts at the brake of signing in; after five it waits', async () => {
      const p = await person('Teo')
      const web = await w.web(p.id)
      const r = await change(web, 'teo.new@example.com', { current: 'not the password' })
      assert.deepEqual([r.status, r.body.error?.code], [400, 'wrong_password'], r.text)
      assert.equal(await failures(p.email), 1)
      for (let i = 1; i < BRAKE.after; i++)
        await change(web, 'teo.new@example.com', { current: `guess ${i}` })
      const held = await change(web, 'teo.new@example.com')
      assert.deepEqual([held.status, held.body.error?.code], [429, 'too_many_attempts'], held.text)
      assert.equal((await login(p.email)).status, 429, 'it is one brake')
      assert.equal(await emailNow(p.id), p.email)
      const none = await w.callWeb(web, 'POST', '/v1/me/email', { email: 'teo.new@example.com' })
      assert.equal(none.status, 400)
    })

    it('with a second factor, a missing or wrong code changes nothing and counts; the right one works once', async () => {
      const p = await person('Zoe')
      const web = await w.web(p.id)
      const code = await withFactor(web)
      const none = await change(web, 'zoe.new@example.com')
      assert.equal(none.status, 400, none.text)
      assert.match(String(none.body.error?.message), /second factor/)
      const wrong = await change(web, 'zoe.new@example.com', { code: '000000' })
      assert.equal(wrong.status, 400, wrong.text)
      assert.equal(await failures(p.email), 2)
      assert.equal(await emailNow(p.id), p.email)
      const c = code()
      assert.equal((await change(web, 'zoe.new@example.com', { code: c })).status, 200)
      assert.equal((await change(web, 'zoe.again@example.com', { code: c })).status, 400, 'a used code')
    })

    it('the new email starts without the failures typed for it before, and the old one leaves none', async () => {
      const p = await person('Bra')
      for (let i = 0; i < BRAKE.after; i++) await login('bra.new@example.com', 'whatever it was')
      assert.equal((await login('bra.new@example.com')).status, 429)
      await login(p.email, 'a wrong one')
      assert.equal((await change(await w.web(p.id), 'bra.new@example.com')).status, 200)
      assert.equal(await failures(p.email), 0)
      assert.equal((await login('bra.new@example.com')).status, 200)
    })
  })

  describe('D3: an email that is not free, or is not one', () => {
    it('one another account has is refused however it is written, and says what to do', async () => {
      const [a, b] = [await person('Ana'), await person('Bob')]
      const web = await w.web(a.id)
      for (const typed of [b.email, b.email.toUpperCase(), `  ${b.email} `]) {
        const r = await change(web, typed)
        assert.deepEqual([r.status, r.body.error?.code], [409, 'email_taken'], r.text)
        assert.match(String(r.body.error?.howToProceed), /another email/)
      }
      assert.equal(await emailNow(a.id), a.email)
      const denied = await w.db.query(
        "SELECT 1 FROM audit WHERE action = 'auth.email_change' AND actor_id = $1 AND outcome = 'denied'",
        [a.id],
      )
      assert.equal(denied.length, 3)
    })

    it('one of an account that was removed is not free either', async () => {
      const [a, gone] = [await person('Ari'), await person('Gone')]
      await w.db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [gone.id])
      assert.equal((await change(await w.web(a.id), gone.email)).status, 409)
    })

    it('without the password nobody learns whether an email has an account', async () => {
      const [a, b] = [await person('Spy'), await person('Known')]
      const web = await w.web(a.id)
      const taken = await change(web, b.email, { current: 'not it' })
      const free = await change(web, 'nobody.here@example.com', { current: 'not it' })
      assert.deepEqual([taken.status, taken.body.error?.message], [free.status, free.body.error?.message])
    })

    it('with it, few emails can be asked about in a day, taken or not', async () => {
      const [a, b] = [await person('Many'), await person('Target')]
      const web = await w.web(a.id)
      for (let i = 0; i < EMAIL_CHANGES_PER_DAY; i++) {
        const r = await change(web, i % 2 ? b.email : `many.${i}@example.com`)
        assert.equal(r.status, i % 2 ? 409 : 200, r.text)
      }
      const [taken, free] = [await change(web, b.email), await change(web, 'many.x@example.com')]
      assert.deepEqual([taken.status, taken.body.error?.code], [429, 'too_many_changes'], taken.text)
      assert.equal(free.status, 429)
      // A day is a day, not an hour or two.
      for (const hours of [2, 21]) {
        w.advance(hours * 3_600_000)
        assert.equal((await change(web, 'many.x@example.com')).status, 429, `${hours} hours later`)
      }
      w.advance(3_600_000 + 1000)
      assert.equal((await change(await w.web(a.id), 'many.x@example.com')).status, 200)
    })

    it('what is no email, hides characters, or is the one there is, is refused before anything is counted', async () => {
      const p = await person('Odd')
      const web = await w.web(p.id)
      const bad = [
        '',
        'odd',
        'odd@example',
        'a@b.com, c@d.com',
        'Odd <odd@example.com>',
        'odd\u200b@example.com',
        'odd\u202e@example.com',
        'odd\n@example.com',
        ...[...'\u00ad\u034f\u061c\u115f\u180e\u200d\u2066\u2800\u3164\ufe0f\uffa0\u{e0041}'].map(
          (c) => `odd${c}@example.com`,
        ),
        `${'x'.repeat(320)}@example.com`,
        7,
        null,
        ['odd@example.com'],
      ]
      for (const email of bad) {
        const r = await change(web, email)
        assert.deepEqual([r.status, r.body.error?.code], [400, 'invalid_request'], JSON.stringify(email))
      }
      const same = await change(web, p.email.toUpperCase())
      assert.equal(same.status, 400)
      assert.match(String(same.body.error?.message), /already/)
      assert.equal(await failures(p.email), 0)
      assert.equal(await emailNow(p.id), p.email)
    })
  })

  describe('D4: the other sessions end, the keys go on', () => {
    it('keeps this session, tokens and connected apps; ends the other sessions and the links for a new password', async () => {
      const p = await person('Oto')
      const [here, there] = [await w.web(p.id), await w.web(p.id)]
      const other = await person('Una')
      const hers = await w.web(other.id)
      const app = await w.app(p.id, [])
      const link = await newReset(w.db, p.id, null, w.clock())
      const byAdmin = await newReset(w.db, other.id, admin.id, w.clock())
      const works = async (token: string) =>
        (await w.raw('POST', '/v1/auth/reset/look', { body: { token } })).status === 200
      assert.equal(await works(link), true)
      assert.equal((await change(here, 'oto.new@example.com')).status, 200)
      assert.equal((await w.callWeb(here, 'GET', '/v1/me')).status, 200)
      assert.equal((await w.callWeb(there, 'GET', '/v1/me')).status, 401)
      assert.equal((await w.callWeb(hers, 'GET', '/v1/me')).status, 200, 'someone else is left alone')
      assert.equal((await w.call(p.key, 'GET', '/v1/me')).status, 200)
      assert.equal((await w.call(app, 'GET', '/v1/me')).status, 200)
      assert.equal(await works(link), false, 'the link sent to the old email opens nothing')
      assert.equal(await works(byAdmin), true)
    })

    it('a link asked for with the old email just before is not made after', async () => {
      await w.setUpMail()
      const p = await person('Late')
      let coming: Promise<unknown> | undefined
      await w.db.tx(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain reset ' || $1))", [p.id])
        coming = outside(() => w.raw('POST', '/v1/auth/reset', { headers: WEB, body: { email: p.email } }))
        await coming
        assert.equal(await waitsFor(db, new Promise(() => {})), true)
        await db.query("UPDATE accounts SET email = 'late.new@example.com' WHERE id = $1", [p.id])
      })
      // Its turn comes now: another taker of the same turn comes after it.
      await w.db.tx((db) =>
        db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain reset ' || $1))", [p.id]),
      )
      const made = await w.db.query('SELECT 1 FROM password_resets WHERE account_id = $1', [p.id])
      assert.equal(made.length, 0)
      assert.equal(w.mails.filter((m) => m.to === p.email).length, 0)
      await w.db.query('UPDATE installation SET mail = NULL WHERE id = 1')
    })

    it('only a person in the web, on their own account: not a key, nor a request without the header of the web', async () => {
      const p = await person('Vic')
      const body = { current: PW, email: 'vic.new@example.com' }
      const byKey = await w.call(p.key, 'POST', '/v1/me/email', body)
      assert.deepEqual([byKey.status, byKey.body.error?.code], [403, 'web_only'], byKey.text)
      const byApp = await w.call(await w.app(p.id, []), 'POST', '/v1/me/email', body)
      assert.equal(byApp.status, 403)
      const service = await w.service('Bot')
      assert.equal((await w.call(service.key, 'POST', '/v1/me/email', body)).status, 403)
      const forged = await w.callWeb(await w.web(p.id), 'POST', '/v1/me/email', body, { csrf: false })
      assert.deepEqual([forged.status, forged.body.error?.code], [403, 'csrf'])
      // Another person's session, with this one's password: it is that person's own that is asked.
      const thief = await person('Thief')
      await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [
        thief.id,
        await hashPassword('the thief has another'),
      ])
      const r = await w.callWeb(await w.web(thief.id), 'POST', '/v1/me/email', { ...body, account: p.id })
      assert.equal(r.status, 400)
      assert.equal(await emailNow(p.id), p.email)
    })
  })

  describe('D5: an email somebody waited for gives nothing by itself', () => {
    it('an open invitation gives no brain nor right, and its link opens no second account', async () => {
      await w.call(admin.key, 'POST', '/v1/brains', { slug: 'secret', purpose: 'For the invited.' })
      const inv = await invite('boss@example.com', [{ slug: 'secret', role: 'curator' }])
      const p = await person('Squatter')
      const web = await w.web(p.id)
      assert.equal((await change(web, 'boss@example.com')).status, 200)
      assert.deepEqual(await brainsOf(p.id), [])
      assert.equal((await w.callWeb(web, 'GET', '/v1/brains/secret')).status, 404)
      const r = await accept(inv.token)
      assert.deepEqual([r.status, r.body.error?.code], [409, 'email_taken'], r.text)
      assert.match(String(r.body.error?.howToProceed), /sign in with it and open this link again/)
      assert.deepEqual(await brainsOf(p.id), [])
      // Still open, for whoever sent it to see and withdraw.
      const row = await w.db.one('SELECT used_at, revoked_at FROM invitations WHERE id = $1', [inv.id])
      assert.deepEqual(row, { used_at: null, revoked_at: null })
    })

    it('a brain that waits for that email as its first curator goes on waiting', async () => {
      const factory = await w.service('Maker', { canCreateBrains: true, canInvite: true })
      const made = await w.call(factory.key, 'POST', '/v1/brains', {
        slug: 'waiting',
        purpose: 'Waits.',
        firstCurator: 'first@example.com',
      })
      assert.equal(made.status, 201, made.text)
      const p = await person('Quick')
      const web = await w.web(p.id)
      assert.equal((await change(web, 'first@example.com')).status, 200)
      assert.deepEqual(await brainsOf(p.id), [])
      assert.equal((await w.callWeb(web, 'GET', '/v1/brains/waiting')).status, 404)
      const b = await w.db.one("SELECT pending_curator_email AS e FROM brains WHERE slug = 'waiting'")
      assert.equal(b?.e, 'first@example.com')
    })

    it('an invitation accepted at that instant wins: the change waits for it and finds the email taken', async () => {
      const inv = await invite('both@example.com', [{ slug: 'secret', role: 'reader' }])
      const p = await person('Racer')
      const web = await w.web(p.id)
      let changing: ReturnType<typeof change> | undefined
      let accepting: ReturnType<typeof accept> | undefined
      await w.db.tx(async (db) => {
        await db.query(INVITATION_LOCK, ['both@example.com'])
        accepting = outside(() => accept(inv.token))
        assert.equal(await waitsFor(db, accepting), true)
        changing = outside(() => change(web, 'both@example.com'))
        assert.equal(await waitsFor(db, changing, 2), true)
      })
      assert.equal((await accepting)?.status, 201)
      assert.equal((await changing)?.status, 409)
      assert.equal(await emailNow(p.id), p.email)
    })

    it('two people who take the same email at once: one has it, the other is told it is taken', async () => {
      for (let i = 0; i < 5; i++) {
        const [a, b] = [await person(`Left${i}`), await person(`Right${i}`)]
        const [wa, wb] = [await w.web(a.id), await w.web(b.id)]
        const got = await Promise.all([wa, wb].map((s) => change(s, `same${i}@example.com`)))
        assert.deepEqual(got.map((r) => r.status).sort(), [200, 409], got.map((r) => r.text).join('\n'))
      }
    })

    it('the same change sent twice at once: done once, and the second hears it is theirs already', async () => {
      const p = await person('Twice')
      const web = await w.web(p.id)
      const sent: Array<ReturnType<typeof change>> = []
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [p.id])
        const send = () => sent.push(outside(() => change(web, 'twice.new@example.com')))
        send()
        assert.equal(await waitsFor(db, sent[0] as Promise<unknown>), true)
        // The second waits for the first, that has the turn of the email, and not for this.
        send()
        const waiting = async () =>
          Number((await db.one('SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted'))?.n)
        for (const end = Date.now() + 10_000; (await waiting()) < 2 && Date.now() < end; )
          await new Promise((r) => setTimeout(r, 10))
      })
      const got = await Promise.all(sent)
      assert.deepEqual(got.map((r) => r.status).sort(), [200, 400], got.map((r) => r.text).join('\n'))
      assert.match(String(got.find((r) => r.status === 400)?.body.error?.message), /already the email/)
      const lines = await w.db.query(
        "SELECT outcome FROM audit WHERE action = 'auth.email_change' AND actor_id = $1",
        [p.id],
      )
      assert.deepEqual(lines, [{ outcome: 'ok' }], 'nothing is held against them')
    })

    it('two who swap theirs at once neither fail nor end with one email', async () => {
      const [a, b] = [await person('Swa'), await person('Swb')]
      const got = await Promise.all([change(await w.web(a.id), b.email), change(await w.web(b.id), a.email)])
      assert.deepEqual(
        got.map((r) => r.status),
        [409, 409],
        got.map((r) => r.text).join('\n'),
      )
    })
  })
})
