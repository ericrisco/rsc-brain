// Somebody gets into an account and takes its email, and its owner comes back (spec own-email-and-address, D20). A link for
// a new password that an administrator or the terminal makes puts back the last email somebody else confirmed, says so
// before, and leaves nothing of whoever was in: not an email to ask for a password with, a link, a session, a token, an app
// or a second factor. The link a person asks for themselves changes no email.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../../src/auth/password.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { INVITATION_LOCK } from '../../src/domain/invitations.ts'
import { EMAIL_CHANGES_PER_DAY, newReset, RESETS_PER_HOUR } from '../../src/domain/login.ts'
import { behind, outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const WEB = { 'x-requested-with': 'rsc-brain-web' }
const PW = 'correct horse battery staple'
const OWNERS = 'the owner sets this new one'
const THIEFS = 'the thief sets this other one'
type One = { id: string; key: string; email: string }
type Recovery = { email: string; emailBack: boolean; secondFactorOff: boolean } | null

const terminal = (url: string, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(
      process.execPath,
      [fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url)), ...args],
      { env: { ...process.env, RSC_BRAIN_DATABASE_URL: url, DATABASE_URL: url } },
      (e, out, err) => done({ code: e ? Number(e.code ?? 1) : 0, out, err }),
    ),
  )

describe('an account that somebody took, and its owner back in it', { skip: skipPg }, () => {
  let w: World
  let hash: string
  let n = 0
  before(async () => {
    w = await world()
    hash = await hashPassword(PW)
  })
  after(async () => w.close())

  const person = async (name: string, o: Parameters<World['person']>[1] = {}): Promise<One> => {
    const p = await w.person(name, o)
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, hash])
    return { ...p, email: await emailOf(p.id) }
  }
  const emailOf = async (id: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id]))?.email)
  const login = (email: string, password: string, code?: string) =>
    w.raw('POST', '/v1/auth/login', { headers: WEB, body: { email, password, ...(code ? { code } : {}) } })
  const sessionOf = (r: { headers: Headers }) =>
    String(/=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1])
  const signIn = async (email: string, password: string, code?: string) => {
    const r = await login(email, password, code)
    assert.equal(r.status, 200, r.text)
    return sessionOf(r)
  }
  const change = (session: string, email: string, current = PW, code?: string) =>
    w.callWeb(session, 'POST', '/v1/me/email', { current, email, ...(code ? { code } : {}) })
  const changed = async (session: string, email: string, current = PW, code?: string) => {
    const r = await change(session, email, current, code)
    assert.equal(r.status, 200, r.text)
  }
  const tokenIn = (s: string) => String(/reset#token=([\w-]+)/.exec(s)?.[1])
  const look = (token: string) => w.raw('POST', '/v1/auth/reset/look', { headers: WEB, body: { token } })
  const recoveryOf = async (token: string) => (await look(token)).body.recovery as Recovery
  const use = (token: string, password = OWNERS) =>
    w.raw('POST', '/v1/auth/reset/confirm', { headers: WEB, body: { token, password } })
  const byAdmin = async (admin: One, of: { id: string }) => {
    const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${of.id}/reset-link`)
    assert.equal(r.status, 201, r.text)
    return tokenIn(String(r.body.link))
  }
  const byTerminal = async (email: string) => {
    const r = await terminal(w.url, 'admin', 'reset-link', `--email=${email}`)
    assert.equal(r.code, 0, r.err)
    return { token: tokenIn(r.out), said: r.err }
  }
  // «Forgot password»: the mail that comes, or nothing. It goes in the background, so nothing is said only once that is over:
  // one more, of somebody who gets theirs, was asked for after it and went.
  const forgot = async (email: string): Promise<string | null> => {
    const had = w.mails.length
    const ask = async (of: string) =>
      assert.equal((await w.raw('POST', '/v1/auth/reset', { headers: WEB, body: { email: of } })).status, 202)
    const came = (to: string) => w.mails.slice(had).find((x) => x.to === to && /reset#token=/.test(x.text))
    await ask(email)
    let after: string | null = null
    for (const end = Date.now() + 10_000; Date.now() < end; ) {
      const m = came(email)
      if (m) return tokenIn(m.text)
      if (after === null && Date.now() > end - 9700) {
        after = (await person('Later')).email
        await ask(after)
      }
      if (after && came(after)) {
        await new Promise((r) => setTimeout(r, 500))
        const late = came(email)
        return late ? tokenIn(late.text) : null
      }
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.fail('no mail goes out at all')
  }
  const noMail = () => w.db.query('UPDATE installation SET mail = NULL WHERE id = 1')
  const works = async (key: string) => (await w.call(key, 'GET', '/v1/me')).status === 200
  const isIn = async (session: string) => (await w.callWeb(session, 'GET', '/v1/me')).status === 200
  const factorOn = async (session: string, code?: string) => {
    const r = await w.callWeb(session, 'POST', '/v1/me/totp', code ? { code } : {})
    const seed = String(r.body.secret)
    const on = await w.callWeb(session, 'POST', '/v1/me/totp/confirm', { code: totpAt(seed, stepOf(w.now)) })
    assert.equal(on.status, 200, on.text)
    w.advance(30_000)
    return () => totpAt(seed, stepOf(w.now))
  }
  const hasFactor = async (id: string) =>
    (await w.db.one('SELECT totp_secret IS NOT NULL AS on FROM accounts WHERE id = $1', [id]))?.on
  const tokenFrom = async (session: string) => {
    const r = await w.callWeb(session, 'POST', '/v1/me/tokens', {
      name: 'mine',
      perm: 'write',
      allBrains: true,
      days: 90,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.token as { secret: string }).secret
  }
  const evil = () => `thief${++n}@evil.example`

  it('the only administrator: from the theft to the owner in, alone, whatever the thief left', async () => {
    const own = await world()
    const was = w
    w = own
    try {
      await w.setUpMail()
      const boss = await person('Boss', { isAdmin: true })
      const ana = await person('Ana')
      const theirs = evil()

      // The thief has the password. They change the email until nobody can today, and leave ways back.
      const thief = await signIn(boss.email, PW)
      for (let i = 1; i < EMAIL_CHANGES_PER_DAY; i++) await changed(thief, `x${i}.${theirs}`)
      await changed(thief, theirs)
      assert.equal((await change(thief, `one.more.${theirs}`)).body.error?.code, 'too_many_changes')
      const code = await factorOn(thief)
      const token = await tokenFrom(thief)
      const app = await w.app(boss.id, [])
      const forAna = await w.callWeb(thief, 'POST', `/v1/admin/accounts/${ana.id}/reset-link`)
      const before = await forgot(theirs)
      assert.ok(before, 'the thief reads that mailbox')

      // The owner is out: their email is of nobody here.
      assert.equal((await login(boss.email, PW)).status, 401)
      assert.equal(await forgot(boss.email), null)

      // The terminal of the server says who administers, and makes the link; both say what it does before it is used.
      const lost = await terminal(w.url, 'admin', 'reset-link', `--email=${boss.email}`)
      assert.equal(lost.code, 1)
      const command = /rsc-brain (admin reset-link --email=\S+)/.exec(lost.err)?.[1]
      const made = await terminal(w.url, ...String(command).split(' '))
      assert.equal(made.code, 0, made.err)
      assert.ok(made.err.includes(`puts back ${boss.email}`), made.err)
      assert.match(made.err, /second factor/)
      const link = tokenIn(made.out)
      assert.deepEqual(await recoveryOf(link), {
        email: boss.email,
        emailBack: true,
        secondFactorOff: true,
      })

      // Meanwhile the thief goes on: none of it stops the link of the owner.
      const during = await forgot(theirs)
      // They administer: a link for their own account is as one they ask for, and ends nothing of the owner's.
      const own = await byAdmin(boss, boss)
      const pass = await w.callWeb(thief, 'POST', '/v1/me/password', {
        current: PW,
        next: THIEFS,
        code: code(),
      })
      assert.equal(pass.status, 204, pass.text)

      const done = await use(link)
      assert.deepEqual(
        [done.status, done.body],
        [200, { reset: true, recovery: { email: boss.email, emailBack: true, secondFactorOff: true } }],
        done.text,
      )
      const owner = await signIn(boss.email, OWNERS)
      assert.equal(await isIn(owner), true)

      // Nothing the thief had opens it.
      assert.equal(await isIn(thief), false)
      assert.deepEqual([await works(token), await works(app), await works(boss.key)], [false, false, false])
      for (const p of [PW, THIEFS, OWNERS]) assert.equal((await login(theirs, p)).status, 401)
      for (const p of [PW, THIEFS]) assert.equal((await login(boss.email, p)).status, 401)
      assert.equal(await forgot(theirs), null, 'nothing is sent there any more')
      for (const t of [before, during, own, tokenIn(String(forAna.body.link)), link])
        assert.equal((await use(String(t), THIEFS)).body.error?.code, 'link_invalid')
      assert.equal(await isIn(owner), true)
      assert.equal(await hasFactor(boss.id), false)

      // And the owner's own way back is theirs again, without a word of recovering.
      const mine = await forgot(boss.email)
      assert.deepEqual((await look(String(mine))).body, { valid: true, recovery: null })
      // The five changes were the thief's: the owner can move today.
      w.advance(1000)
      await changed(owner, 'boss.new@example.com', OWNERS)
    } finally {
      w = was
      await own.close()
    }
  })

  describe('going back to the last confirmed email', () => {
    it('is never refused by the 5 a day, nor counts: any other still is', async () => {
      const p = await person('Pia')
      const s = await w.web(p.id)
      const go = evil()
      for (let i = 0; i < EMAIL_CHANGES_PER_DAY; i++) {
        await changed(s, `${i}.${go}`)
        // In between as well: neither the way back counts, nor does it give another turn.
        if (i % 2) await changed(s, p.email)
      }
      assert.equal((await change(s, `x.${go}`)).status, 429)
      await changed(s, p.email)
      assert.equal(await emailOf(p.id), p.email)
      assert.equal((await change(s, `x.${go}`)).status, 429, 'no way to ask for one more')
    })

    it('one that somebody else has by now is not theirs to take, and asking for it does not count', async () => {
      const [p, q] = [await person('Pol'), await person('Quim')]
      const s = await w.web(p.id)
      await changed(s, evil())
      await changed(await w.web(q.id), p.email)
      for (let i = 0; i <= EMAIL_CHANGES_PER_DAY; i++)
        assert.equal((await change(s, p.email)).body.error?.code, 'email_taken')
    })
  })

  describe('which email the link leaves', () => {
    it('one of an administrator: the last confirmed, told before, after, by mail and in the web', async () => {
      await w.setUpMail()
      try {
        const [admin, ana] = [await person('Ada', { isAdmin: true }), await person('Ana')]
        const left = evil()
        await changed(await w.web(ana.id), left)
        const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${ana.id}/reset-link`)
        const expected = { email: ana.email, emailBack: true, secondFactorOff: false }
        assert.deepEqual(r.body.recovery, expected, 'whoever makes it is told')
        const token = tokenIn(String(r.body.link))
        assert.deepEqual(await recoveryOf(token), expected)
        assert.equal(await emailOf(ana.id), left, 'looking changes nothing')
        assert.deepEqual((await use(token)).body.recovery, expected)
        assert.equal(await emailOf(ana.id), ana.email)
        await signIn(ana.email, OWNERS)
        const old = await w.mailTo(left, /another email/)
        assert.match(old.text, /administrator/)
        assert.ok(!old.text.includes(ana.email), 'not said whole to whoever reads it')
        assert.match((await w.mailTo(ana.email, /another email/)).text, new RegExp(ana.email))
        const told = await w.db.one(
          "SELECT text FROM notices WHERE account_id = $1 AND kind = 'account.email'",
          [ana.id],
        )
        assert.match(String(told?.text), new RegExp(ana.email))
      } finally {
        await noMail()
      }
    })

    it('an administrator who changed it themselves and forgot the password: the old one, and they move again', async () => {
      const boss = await person('Hal', { isAdmin: true })
      const next = 'hal.moved@example.com'
      await changed(await w.web(boss.id), next)
      const { token, said } = await byTerminal(next)
      assert.ok(said.includes(`puts back ${boss.email}`), said)
      assert.deepEqual(await recoveryOf(token), {
        email: boss.email,
        emailBack: true,
        secondFactorOff: false,
      })
      assert.equal((await use(token)).status, 200)
      const s = await signIn(boss.email, OWNERS)
      await changed(s, next, OWNERS)
      await signIn(next, OWNERS)
    })

    it('an administrator who makes one for themselves is told what it does: it puts no email back', async () => {
      const boss = await person('Hol', { isAdmin: true })
      await changed(await w.web(boss.id), 'hol.moved@example.com')
      const r = await w.callWeb(await w.web(boss.id), 'POST', `/v1/admin/accounts/${boss.id}/reset-link`)
      const says = { email: 'hol.moved@example.com', emailBack: false, secondFactorOff: false }
      assert.deepEqual([r.status, r.body.recovery], [201, says], r.text)
      assert.deepEqual(await recoveryOf(tokenIn(String(r.body.link))), says, 'and its page says the same')
    })

    it('the link they ask for themselves changes no email nor second factor, before or after', async () => {
      await w.setUpMail()
      try {
        const p = await person('Self')
        const s = await w.web(p.id)
        const next = 'self.moved@example.com'
        await changed(s, next)
        const code = await factorOn(s)
        const token = String(await forgot(next))
        const expected = { email: next, emailBack: false, secondFactorOff: false }
        assert.deepEqual(await recoveryOf(token), expected)
        assert.deepEqual((await use(token)).body.recovery, expected)
        assert.equal(await emailOf(p.id), next)
        assert.equal((await login(next, OWNERS)).body.error?.code, 'code_required')
        await signIn(next, OWNERS, code())
        assert.equal(await works(p.key), false, 'nobody confirmed that email')
      } finally {
        await noMail()
      }
    })

    for (const [how, take] of [
      [
        'confirmed for somebody else',
        async (email: string, admin: One) => {
          const r = await w.callWeb(await w.web(admin.id), 'POST', '/v1/invitations', { emails: [email] })
          const [i] = r.body.invitations as Array<{ link: string }>
          const token = String(i?.link).split('token=')[1]
          const a = await w.raw('POST', '/v1/invitations/accept', {
            headers: WEB,
            body: { token, name: 'Heir', password: 'yet another long password' },
          })
          assert.equal(a.status, 201, a.text)
        },
      ],
      [
        'put on by the thief on another account of theirs',
        async (email: string) => changed(await w.web((await person('Mule')).id), email),
      ],
    ] as const)
      it(`the last one ${how}: one that is nobody's, so the thief's does not stay`, async () => {
        const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vic', { isAdmin: true })]
        const theirs = evil()
        const thief = await w.web(vic.id)
        for (let i = 1; i < EMAIL_CHANGES_PER_DAY; i++) await changed(thief, `${i}.${theirs}`)
        await changed(thief, theirs)
        await take(vic.email, admin)
        const nobodys = `${vic.id}@no-email.invalid`
        const { token, said } = await byTerminal(theirs)
        assert.ok(said.includes(nobodys), said)
        assert.equal((await recoveryOf(token))?.email, nobodys)
        assert.equal((await use(token)).status, 200)
        assert.equal((await login(theirs, OWNERS)).status, 401)
        const s = await signIn(nobodys, OWNERS)
        // The thief used up the changes of the day; whoever came back with the link is not left without an email.
        w.advance(1000)
        await changed(s, `vic.${n}@example.com`, OWNERS)
      })

    it('the last one confirmed for somebody else while the page of the link was open: it says what it did', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vera')]
      await changed(await w.web(vic.id), evil())
      const token = await byAdmin(admin, vic)
      assert.equal((await recoveryOf(token))?.email, vic.email)
      let coming: ReturnType<typeof use> | undefined
      await w.db.tx(async (db) => {
        await db.query(INVITATION_LOCK, [vic.email])
        coming = outside(() => use(token))
        assert.equal(await waitsFor(db, coming), true)
        await db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [vic.id])
        await db.query(
          "INSERT INTO accounts (id, kind, email, confirmed_email, name, created_at) VALUES ('acc_heir', 'person', $1, $1, 'Heir', now())",
          [vic.email],
        )
      })
      const r = await coming
      assert.equal(r?.status, 200, r?.text)
      assert.equal((r?.body.recovery as Recovery)?.email, `${vic.id}@no-email.invalid`)
      assert.equal(await emailOf(vic.id), `${vic.id}@no-email.invalid`)
    })
  })

  describe('the second factor', () => {
    for (const [whose, before] of [
      ['the one of the owner', true],
      ['one the thief put instead', false],
    ] as const)
      it(`${whose} goes with a link that recovers, or nobody could tell whose it is`, async () => {
        const boss = await person('Tot', { isAdmin: true })
        const s = await w.web(boss.id)
        let code = await factorOn(s)
        if (!before) {
          const old = code()
          w.advance(30_000)
          code = await factorOn(s, old === code() ? old : code())
        }
        const theirs = evil()
        await changed(s, theirs, PW, code())
        const { token, said } = await byTerminal(theirs)
        assert.match(said, /second factor/)
        assert.equal((await recoveryOf(token))?.secondFactorOff, true)
        assert.equal((await use(token)).status, 200)
        await signIn(boss.email, OWNERS)
      })

    it('one half set up by the thief is not turned on after', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vito')]
      const s = await w.web(vic.id)
      await changed(s, evil())
      await w.callWeb(s, 'POST', '/v1/me/totp', {})
      await use(await byAdmin(admin, vic))
      const a = await w.db.one('SELECT totp_pending FROM accounts WHERE id = $1', [vic.id])
      assert.equal(a?.totp_pending, null)
    })
  })

  describe('with links of before, of meanwhile and of after, in any order', () => {
    it('one made before the email changed opens nothing after', async () => {
      await w.setUpMail()
      try {
        const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Viv')]
        for (const make of [() => byAdmin(admin, vic), async () => String(await forgot(vic.email))]) {
          const s = await w.web(vic.id)
          const token = await make()
          assert.equal((await look(token)).status, 200)
          await changed(s, evil())
          assert.equal((await use(token)).status, 400)
          await changed(s, vic.email)
        }
      } finally {
        await noMail()
      }
    })

    it('the one the thief asks for, used first: the one that recovers still does, and the other way nothing is left', async () => {
      await w.setUpMail()
      try {
        for (const first of ['thief', 'owner']) {
          const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Val')]
          const theirs = evil()
          await changed(await w.web(vic.id), theirs)
          const link = await byAdmin(admin, vic)
          const mail = String(await forgot(theirs))
          if (first === 'thief') {
            assert.equal((await use(mail, THIEFS)).status, 200)
            const s = await signIn(theirs, THIEFS)
            const key = await tokenFrom(s)
            await changed(s, `again.${theirs}`, THIEFS)
            assert.equal((await use(link)).status, 200)
            assert.deepEqual([await isIn(s), await works(key)], [false, false])
          } else {
            assert.equal((await use(link)).status, 200)
            assert.equal((await use(mail, THIEFS)).status, 400)
          }
          await signIn(vic.email, OWNERS)
          for (const p of [PW, THIEFS]) assert.equal((await login(vic.email, p)).status, 401)
        }
      } finally {
        await noMail()
      }
    })

    it('a newer link of the administration ends the older; used, it ends every other', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Von')]
      await changed(await w.web(vic.id), evil())
      const [one, two] = [await byAdmin(admin, vic), await byAdmin(admin, vic)]
      assert.equal((await look(one)).status, 400)
      assert.equal((await use(two)).status, 200)
      assert.equal((await use(two)).status, 400)
    })

    it('both at the same instant: whichever goes first, the owner is in and the thief is not', async () => {
      await w.setUpMail()
      try {
        for (let i = 0; i < 6; i++) {
          const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vin')]
          const theirs = evil()
          await changed(await w.web(vic.id), theirs)
          const link = await byAdmin(admin, vic)
          const mail = String(await forgot(theirs))
          const both = i % 2 ? [use(mail, THIEFS), use(link)] : [use(link), use(mail, THIEFS)]
          const got = await Promise.all(both)
          assert.equal(got[i % 2 ? 1 : 0]?.status, 200, got.map((r) => r.text).join('\n'))
          await signIn(vic.email, OWNERS)
          assert.equal((await login(vic.email, THIEFS)).status, 401)
          assert.equal((await login(theirs, THIEFS)).status, 401)
        }
      } finally {
        await noMail()
      }
    })

    it('the same link twice at once works once', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vox')]
      await changed(await w.web(vic.id), evil())
      const link = await byAdmin(admin, vic)
      const got = await Promise.all([use(link), use(link, THIEFS)])
      assert.deepEqual(got.map((r) => r.status).sort(), [200, 400])
    })
  })

  describe('the first new password by link after it ends the keys of whoever was in, whatever came before', () => {
    const taken = async (name: string) => {
      const vic = await person(name)
      const s = await w.web(vic.id)
      const theirs = evil()
      await changed(s, theirs)
      return { vic, s, theirs, key: await tokenFrom(s), app: await w.app(vic.id, []) }
    }
    const keysEnd = async (t: { key: string; app: string }, link: string) => {
      const r = await use(link)
      assert.equal(r.status, 200, r.text)
      assert.ok(r.body.recovery, 'it says so')
      assert.deepEqual([await works(t.key), await works(t.app)], [false, false])
    }
    const free = async (admin: One, id: string, email: string) => {
      const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${id}/email/free`, {
        email,
      })
      assert.equal(r.status, 200, r.text)
    }

    it('the administrator takes the email off first, and then makes the link', async () => {
      const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Fia')]
      await free(admin, t.vic.id, t.theirs)
      assert.equal(await works(t.key), true, 'taking it off is no new password')
      await keysEnd(t, await byAdmin(admin, t.vic))
      // It was that once. The next ones leave what the owner has now.
      const now = await tokenFrom(await signIn(t.vic.email, OWNERS))
      const again = await byAdmin(admin, t.vic)
      assert.equal(await recoveryOf(again), null)
      assert.equal((await use(again)).body.recovery, null)
      assert.equal(await works(now), true)
    })
    it('the link first, then takes the email off: the link still works', async () => {
      const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Gia')]
      const link = await byAdmin(admin, t.vic)
      await free(admin, t.vic.id, t.theirs)
      await keysEnd(t, link)
    })
    it('the thief, or the owner, puts the email back; the owner then asks for a password themselves', async () => {
      await w.setUpMail()
      try {
        const t = await taken('Lia')
        await changed(t.s, t.vic.email)
        await w.callWeb(t.s, 'POST', '/v1/me/password', { current: PW, next: OWNERS })
        await keysEnd(t, String(await forgot(t.vic.email)))
      } finally {
        await noMail()
      }
    })
    it('the thief sets a password with their own mailbox first, and makes keys after', async () => {
      await w.setUpMail()
      try {
        const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Mia')]
        await use(String(await forgot(t.theirs)), THIEFS)
        const later = await tokenFrom(await signIn(t.theirs, THIEFS))
        await free(admin, t.vic.id, t.theirs)
        await keysEnd({ key: later, app: t.app }, await byAdmin(admin, t.vic))
      } finally {
        await noMail()
      }
    })
    it('the owner moves to another email, and an administrator confirms it', async () => {
      const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Nia')]
      const next = 'nia.moved@example.com'
      await changed(t.s, next)
      const r = await w.callWeb(
        await w.web(admin.id),
        'POST',
        `/v1/admin/accounts/${t.vic.id}/email/confirm`,
        {
          email: next,
        },
      )
      assert.equal(r.status, 200, r.text)
      await keysEnd(t, await byAdmin(admin, t.vic))
      assert.equal(await emailOf(t.vic.id), next)
    })

    it('a consent given just before gives no app after', async () => {
      const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Oda')]
      const verifier = 'v'.repeat(43)
      await w.db.query(
        "INSERT INTO oauth_clients (client_id, kind, name, redirect_uris, created_at) VALUES ('late', 'dcr', 'Late', $1, $2)",
        [['http://127.0.0.1/cb'], w.clock()],
      )
      await w.db.query(
        `INSERT INTO oauth_codes (code_hash, client_id, account_id, brain_ids, perm, challenge, redirect_uri, resource, expires_at, all_brains)
         VALUES ($1, 'late', $2, '{}', 'write', $3, 'http://127.0.0.1/cb', 'http://localhost/mcp', $4, true)`,
        [
          createHash('sha256').update('the code').digest('hex'),
          t.vic.id,
          createHash('sha256').update(verifier).digest('base64url'),
          new Date(w.now.getTime() + 60_000),
        ],
      )
      await use(await byAdmin(admin, t.vic))
      const open = await w.db.query('SELECT 1 FROM oauth_codes WHERE account_id = $1 AND used_at IS NULL', [
        t.vic.id,
      ])
      assert.equal(open.length, 0)
    })

    it('a token on its way when the link is used is not left after it', async () => {
      const [admin, t] = [await person('Ada', { isAdmin: true }), await taken('Paz')]
      const link = await byAdmin(admin, t.vic)
      const coming: Array<Promise<{ status: number; text: string }>> = []
      await w.db.tx(async (db) => {
        // The keys are ended and nothing is saved yet: the email, which comes last, waits for this.
        await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE', [t.vic.id])
        coming.push(outside(() => use(link)))
        await behind(db, 1)
        coming.push(
          outside(() =>
            w.callWeb(t.s, 'POST', '/v1/me/tokens', {
              name: 'late',
              perm: 'write',
              allBrains: true,
              days: 90,
            }),
          ),
        )
        await behind(db, 2)
      })
      const [used, made] = await Promise.all(coming)
      assert.deepEqual([used?.status, made?.status], [200, 401], `${used?.text}\n${made?.text}`)
      const left = await w.db.query(
        "SELECT name FROM credentials WHERE account_id = $1 AND kind = 'token' AND revoked_at IS NULL",
        [t.vic.id],
      )
      assert.deepEqual(left, [])
    })
  })

  describe('what the one of the thief, or the link on its way, may not do', () => {
    const minted = (id: string, by: string | null = null, recovers?: boolean) =>
      newReset(w.db, id, by, w.clock(), recovers)
    const confirmed = async (admin: One, id: string, email: string) => {
      const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${id}/email/confirm`, {
        email,
      })
      assert.equal(r.status, 200, r.text)
    }
    const links = async (id: string) =>
      (await w.db.query('SELECT 1 FROM password_resets WHERE account_id = $1 AND used_at IS NULL', [id]))
        .length

    it('a link asked for in the last instant of the recovery waits for it, and is not made', async () => {
      await w.setUpMail()
      // The recovery stops at its line of the audit: it ended the links, and nothing is saved.
      await w.db.query(`CREATE FUNCTION hold_reset() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN PERFORM pg_advisory_xact_lock(777); RETURN NEW; END $$;
        CREATE TRIGGER hold_reset BEFORE INSERT ON audit FOR EACH ROW
          WHEN (NEW.action = 'auth.password_reset') EXECUTE FUNCTION hold_reset()`)
      try {
        const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vim')]
        const theirs = evil()
        await changed(await w.web(vic.id), theirs)
        const link = await byAdmin(admin, vic)
        let using: ReturnType<typeof use> | undefined
        await w.db.tx(async (db) => {
          await db.query('SELECT pg_advisory_xact_lock(777)')
          using = outside(() => use(link))
          await behind(db, 1)
          await outside(() => w.raw('POST', '/v1/auth/reset', { headers: WEB, body: { email: theirs } }))
          await behind(db, 2)
        })
        assert.equal((await using)?.status, 200)
        assert.equal(await forgot(theirs), null)
        assert.equal(await links(vic.id), 0)
      } finally {
        await w.db.query('DROP TRIGGER hold_reset ON audit; DROP FUNCTION hold_reset()')
        await noMail()
      }
    })

    it('another email confirmed while the link was on its way: it says so, and the link still works', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Vea')]
      await changed(await w.web(vic.id), evil())
      const link = await byAdmin(admin, vic)
      const second = 'vea.second@example.com'
      let using: ReturnType<typeof use> | undefined
      await w.db.tx(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain reset ' || $1))", [vic.id])
        using = outside(() => use(link))
        await behind(db, 1)
        await db.query('UPDATE accounts SET confirmed_email = $2 WHERE id = $1', [vic.id, second])
      })
      const r = await using
      assert.deepEqual([r?.status, r?.body.error?.code], [409, 'email_changed'], r?.text)
      assert.equal(String(r?.body.error?.howToProceed), 'Try again: the link still works.')
      assert.equal(((await use(link)).body.recovery as Recovery)?.email, second)
    })

    it('one they ask for themselves gives no five more changes of the day', async () => {
      const p = await person('Pio')
      const s = await w.web(p.id)
      for (let i = 0; i < EMAIL_CHANGES_PER_DAY; i++) await changed(s, `pio.${i}@example.com`)
      assert.equal((await use(await minted(p.id))).status, 200)
      w.advance(1000)
      assert.equal((await change(await w.web(p.id), 'pio.more@example.com', OWNERS)).status, 429)
    })

    it('a password by their own link, with an email nobody confirmed, leaves the doubt for the next', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Tom')]
      const s = await w.web(vic.id)
      const theirs = evil()
      await changed(s, `one.${theirs}`)
      await changed(s, theirs)
      await use(await minted(vic.id), THIEFS)
      const key = await w.token(vic.id)
      await confirmed(admin, vic.id, theirs)
      assert.ok((await use(await byAdmin(admin, vic))).body.recovery)
      assert.equal(await works(key), false)
    })

    it('back with an email that is nobody’s, one confirmed after leaves no doubt', async () => {
      const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Uli')]
      // Twice: the first one left the doubt behind.
      for (let i = 0; i < 2; i++) await changed(await w.web(vic.id), evil())
      await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [vic.id])
      assert.equal((await use(await byAdmin(admin, vic))).status, 200)
      const next = 'uli.new@example.com'
      await changed(await w.web(vic.id), next, OWNERS)
      await confirmed(admin, vic.id, next)
      const key = await w.token(vic.id)
      assert.equal((await use(await byAdmin(admin, vic))).body.recovery, null)
      assert.equal(await works(key), true)
    })

    it('those of the terminal leave the person theirs of the hour, and the email that comes back has no brake', async () => {
      await w.setUpMail()
      try {
        const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Wil')]
        for (let i = 0; i < 2 * RESETS_PER_HOUR; i++) await minted(vic.id, null, true)
        assert.ok(await forgot(vic.email), 'they get theirs')
        await changed(await w.web(vic.id), evil())
        for (let i = 0; i < 5; i++) await login(vic.email, 'not the password at all')
        assert.equal((await login(vic.email, PW)).status, 429, 'the thief filled the brake of the old email')
        await use(await byAdmin(admin, vic))
        await signIn(vic.email, OWNERS)
      } finally {
        await noMail()
      }
    })

    // The page of consent of an app, with the session of the thief open.
    for (const held of [true, false])
      it(`a consent on its way when the link is used leaves the app nothing${held ? ', and waits for it' : ', at the same instant'}`, async () => {
        const [admin, vic] = [await person('Ada', { isAdmin: true }), await person('Con')]
        const s = await w.web(vic.id)
        await changed(s, evil())
        const link = await byAdmin(admin, vic)
        const redirect = 'http://127.0.0.1:43999/cb'
        const app = await w.raw('POST', '/oauth/register', {
          body: { client_name: 'X', redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
        })
        const asked = {
          response_type: 'code',
          client_id: String(app.body.client_id),
          redirect_uri: redirect,
          code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'),
          code_challenge_method: 'S256',
          resource: 'http://localhost/mcp',
        }
        const headers = { cookie: `rscb_session=${s}` }
        const page = await fetch(`${w.base}/oauth/authorize?${new URLSearchParams(asked)}`, { headers })
        const csrf = String(/name="csrf" value="([^"]*)"/.exec(await page.text())?.[1])
        const consent = async () => {
          const r = await fetch(`${w.base}/oauth/authorize`, {
            method: 'POST',
            redirect: 'manual',
            headers,
            body: new URLSearchParams({
              ...asked,
              csrf,
              decision: 'approve',
              perm: 'read',
              all_brains: 'on',
            }),
          })
          said = await r.text()
          return r.status
        }
        let said = ''
        const used = async () => (await use(link)).status
        const coming: Array<Promise<number>> = []
        if (held) {
          await w.db.tx(async (db) => {
            // The sessions are ended and nothing is saved yet: the email, which comes last, waits for this.
            await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE', [vic.id])
            coming.push(outside(used))
            await behind(db, 1)
            coming.push(outside(consent))
            await behind(db, 2)
          })
          assert.deepEqual(await Promise.all(coming), [200, 401])
          // A page for the person who pressed the button, not the answer of an API.
          assert.match(said, /^<!doctype html>/i)
          assert.ok(said.includes('Your session ended'), said)
        } else assert.equal((await Promise.all([used(), consent()]))[0], 200)
        const open = await w.db.query('SELECT 1 FROM oauth_codes WHERE account_id = $1 AND used_at IS NULL', [
          vic.id,
        ])
        assert.equal(open.length, 0)
      })
  })

  it('an ordinary one, with nothing changed, ends the web sessions and nothing more', async () => {
    const [admin, p] = [await person('Ada', { isAdmin: true }), await person('Ord')]
    const s = await w.web(p.id)
    const code = await factorOn(s)
    const app = await w.app(p.id, [])
    assert.equal(await recoveryOf(await byAdmin(admin, p)), null)
    const { token, said } = await byTerminal(p.email)
    assert.match(said, /go on working/)
    assert.doesNotMatch(said, /puts back|second factor/)
    assert.deepEqual((await look(token)).body, { valid: true, recovery: null })
    assert.deepEqual((await use(token)).body, { reset: true, recovery: null })
    assert.deepEqual([await isIn(s), await works(p.key), await works(app)], [false, true, true])
    assert.equal(await emailOf(p.id), p.email)
    await signIn(p.email, OWNERS, code())
  })
})
