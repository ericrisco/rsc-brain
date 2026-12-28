// Spec B4 «Entrar»: password and code, the brake after five failures, sessions that last 14 days from
// their last use, signing out here or everywhere, resetting a password, the second factor.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { hashSecret, newSecret } from '../../src/auth/secrets.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { disableTotp, newReset, startTotp } from '../../src/domain/login.ts'
import { outside, skipPg, waitsFor, withoutAudit } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { TEST_SECRET, type World, world } from '../helpers/world.ts'

const WEB = { 'x-requested-with': 'rsc-brain-web' }
const PW = 'correct horse battery staple'
const sessionOf = (h: Headers) => /rscb_session=([^;]+)/.exec(h.get('set-cookie') ?? '')?.[1] ?? ''

describe('signing in', { skip: skipPg }, () => {
  let w: World
  let ana: { id: string; key: string }
  let admin: { id: string; key: string }

  const login = (email: string, password: string, extra: Record<string, unknown> = {}, headers = {}) =>
    w.raw('POST', '/v1/auth/login', { headers: { ...WEB, ...headers }, body: { email, password, ...extra } })
  const setPassword = async (id: string, pw = PW) =>
    w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, await hashPassword(pw)])
  const emailOf = async (id: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id]))?.email)

  before(async () => {
    w = await world()
    ana = await w.person('Ana')
    admin = await w.person('Admin', { isAdmin: true })
    await setPassword(ana.id)
    await setPassword(admin.id)
  })
  after(async () => w.close())

  it('signs in with email and password; a wrong one says nothing about which part was wrong', async () => {
    const ok = await login((await emailOf(ana.id)).toUpperCase(), PW)
    assert.equal(ok.status, 200, ok.text)
    assert.ok(sessionOf(ok.headers))
    const wrongPw = await login(await emailOf(ana.id), 'not the password at all')
    const noAccount = await login('nobody@example.com', PW)
    assert.deepEqual([wrongPw.status, wrongPw.body.error?.code], [401, 'bad_credentials'])
    assert.deepEqual([noAccount.status, noAccount.body.error?.message], [401, wrongPw.body.error?.message])
    // From elsewhere over plain http: no.
    const insecure = await login(
      await emailOf(ana.id),
      PW,
      {},
      { 'x-forwarded-for': '198.51.100.4', 'x-forwarded-proto': 'http' },
    )
    assert.equal(insecure.status, 403)
    // Without the web's header: no (a form on another site).
    const csrf = await w.raw('POST', '/v1/auth/login', {
      body: { email: await emailOf(ana.id), password: PW },
    })
    assert.equal(csrf.status, 403)
    await w.db.query('DELETE FROM login_brakes')
  })

  it('answers with the rights of the moment it lets in, not those before the password was checked', async () => {
    const [max, nou] = [await w.person('Max', { isAdmin: true }), await w.person('Nou')]
    for (const [p, is] of [
      [max, false],
      [nou, true],
    ] as const) {
      await setPassword(p.id)
      const email = await emailOf(p.id)
      let coming: ReturnType<typeof login> | undefined
      await w.db.tx(async (db) => {
        await db.query('UPDATE accounts SET is_admin = $2 WHERE id = $1', [p.id, is])
        coming = outside(() => login(email, PW))
        assert.ok(await waitsFor(db, coming))
      })
      const r = await coming
      assert.ok(r)
      assert.equal(r.status, 200, r.text)
      assert.equal((r.body.account as { isAdmin: boolean }).isAdmin, is)
    }
  })

  it('CA21: after five failures in a row the sixth is refused until the wait, and says when', async () => {
    const bob = await w.person('Bob')
    await setPassword(bob.id)
    const email = await emailOf(bob.id)
    for (let i = 0; i < 4; i++) assert.equal((await login(email, 'wrong password number')).status, 401)
    const fifth = await login(email, 'wrong password number')
    assert.equal(fifth.status, 429)
    const sixth = await login(email, PW)
    assert.deepEqual([sixth.status, sixth.body.error?.code], [429, 'too_many_attempts'])
    assert.match(String(sixth.body.error?.message), /Try again in \d+ seconds \(at \d\d:\d\d:\d\d UTC\)/)
    assert.equal(
      sixth.headers.get('retry-after'),
      String((sixth.body.error as unknown as { retryAfter: number }).retryAfter),
    )
    w.advance(61_000)
    assert.equal((await login(email, PW)).status, 200)
    // A success starts the count again.
    assert.equal((await login(email, 'wrong password number')).status, 401)
  })

  it('a session lasts 14 days from its last use; sign out ends it; sign out everywhere ends them all', async () => {
    const one = sessionOf((await login(await emailOf(ana.id), PW)).headers)
    const two = sessionOf((await login(await emailOf(ana.id), PW)).headers)
    const me = (s: string) => w.callWeb(s, 'GET', '/v1/me')
    w.advance(13 * 86_400_000)
    assert.equal((await me(one)).status, 200)
    w.advance(13 * 86_400_000)
    assert.equal((await me(one)).status, 200, 'used within 14 days, still alive')
    assert.equal((await me(two)).status, 401, 'unused for 26 days')
    const out = await w.callWeb(one, 'POST', '/v1/auth/logout')
    assert.equal(out.status, 200)
    assert.equal((await me(one)).status, 401)
    const a = sessionOf((await login(await emailOf(ana.id), PW)).headers)
    const b = sessionOf((await login(await emailOf(ana.id), PW)).headers)
    const all = await w.callWeb(a, 'POST', '/v1/auth/logout-everywhere')
    assert.equal(all.body.signedOut, 2)
    assert.equal((await me(b)).status, 401)
    // A key cannot sign out a web session.
    assert.equal((await w.call(ana.key, 'POST', '/v1/auth/logout')).status, 403)
  })

  it('CA22 (by hand): the administration makes a single-use reset link that lasts an hour', async () => {
    const carl = await w.person('Carl')
    await setPassword(carl.id)
    const adminWeb = await w.web(admin.id)
    assert.equal(
      (await w.callWeb(await w.web(ana.id), 'POST', `/v1/admin/accounts/${carl.id}/reset-link`)).status,
      403,
    )
    const r = await w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${carl.id}/reset-link`)
    assert.equal(r.status, 201, r.text)
    const token = /token=([^&]+)$/.exec(String(r.body.link))?.[1] ?? ''
    assert.match(String(r.body.link), /^http:\/\/localhost\/reset#token=rscb_/)
    const sessions = sessionOf((await login(await emailOf(carl.id), PW)).headers)
    const weak = await w.raw('POST', '/v1/auth/reset/confirm', { body: { token, password: 'short' } })
    assert.equal(weak.status, 400)
    const ok = await w.raw('POST', '/v1/auth/reset/confirm', {
      body: { token, password: 'a brand new long password' },
    })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(
      (await w.raw('POST', '/v1/auth/reset/confirm', { body: { token, password: 'another long password' } }))
        .body.error?.code,
      'link_invalid',
    )
    assert.equal((await w.callWeb(sessions, 'GET', '/v1/me')).status, 401, 'the old sessions ended')
    assert.equal((await login(await emailOf(carl.id), 'a brand new long password')).status, 200)
    const late = await w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${carl.id}/reset-link`)
    const lateToken = /token=([^&]+)$/.exec(String(late.body.link))?.[1] ?? ''
    w.advance(61 * 60_000)
    assert.equal(
      (
        await w.raw('POST', '/v1/auth/reset/confirm', {
          body: { token: lateToken, password: 'too late long password' },
        })
      ).status,
      400,
    )
    // Asking for a reset answers the same for any email.
    const a = await w.raw('POST', '/v1/auth/reset', { body: { email: await emailOf(carl.id) } })
    const b = await w.raw('POST', '/v1/auth/reset', { body: { email: 'nobody@example.com' } })
    assert.deepEqual([a.status, a.body], [b.status, b.body])
  })

  // Only the newest reset link of an account works: making another one (by hand or by email) and changing
  // the password both end every older link that was not used yet.
  it('a newer reset link, or a new password, ends every older unused link of that account', async () => {
    const dora = await w.person('Dora')
    await setPassword(dora.id)
    const adminWeb = await w.web(admin.id)
    const make = async () =>
      /token=([^&]+)$/.exec(
        String((await w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${dora.id}/reset-link`)).body.link),
      )?.[1] ?? ''
    const look = async (token: string) =>
      (await w.raw('POST', '/v1/auth/reset/look', { body: { token } })).status
    const confirm = (token: string, password: string) =>
      w.raw('POST', '/v1/auth/reset/confirm', { body: { token, password } })
    const first = await make()
    const second = await make()
    assert.equal(await look(first), 400, 'a newer link ends the older one')
    assert.equal(await look(second), 200)
    assert.equal((await confirm(first, 'first link long password')).status, 400)
    // A link by email ends the hand-made one too.
    const third = await make()
    w.mails.length = 0
    await w.setUpMail()
    await w.raw('POST', '/v1/auth/reset', { body: { email: await emailOf(dora.id) } })
    const mail = await w.mailTo(await emailOf(dora.id))
    assert.match(mail.text, /token=rscb_/)
    assert.equal(await look(third), 400, 'the mailed link ends the hand-made one')
    // A new password ends every link still waiting, even two that were alive together (a link made
    // before this rule, or two made at the same instant).
    const fourth = await make()
    const older = newSecret()
    await w.db.query(
      'INSERT INTO password_resets (token_hash, account_id, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)',
      [hashSecret(older), dora.id, admin.id, w.clock(), new Date(w.clock().getTime() + 3_600_000)],
    )
    assert.equal(await look(older), 200)
    assert.equal((await confirm(fourth, 'second link long password')).status, 200)
    assert.equal(await look(older), 400, 'a new password ends the older link')
    assert.equal((await confirm(older, 'third link long password')).status, 400)
  })

  // An emailed request and a link made by hand at the same moment take turns on the same per-account
  // lock: whichever comes second ends the first, so exactly one link works.
  it('a link made by hand while an emailed one is being made: exactly one link works', async () => {
    const eve = await w.person('Eve')
    const adminWeb = await w.web(admin.id)
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let made = () => {}
    const holding = new Promise<void>((r) => {
      made = r
    })
    // The emailed path, held between making its link and committing it.
    const emailed = w.db.tx(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain reset ' || $1))", [eve.id])
      await newReset(tx, eve.id, null, w.clock())
      made()
      await gate
    })
    await holding
    const byHand = w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${eve.id}/reset-link`)
    await new Promise((r) => setTimeout(r, 300))
    release()
    await emailed
    assert.equal((await byHand).status, 201)
    const live = await w.db.one<{ n: number }>(
      'SELECT count(*)::int AS n FROM password_resets WHERE account_id = $1 AND used_at IS NULL',
      [eve.id],
    )
    assert.equal(live?.n, 1)
  })

  // Spec B6 «Reset»: the page checks the link when it opens, so a used or expired one says so before the
  // person types a new password. Checking does not spend the link and tells nothing about the account.
  it('a reset link can be checked without spending it, and says nothing about whose it is', async () => {
    const cora = await w.person('Cora')
    await setPassword(cora.id)
    const adminWeb = await w.web(admin.id)
    const make = async () =>
      /token=([^&]+)$/.exec(
        String((await w.callWeb(adminWeb, 'POST', `/v1/admin/accounts/${cora.id}/reset-link`)).body.link),
      )?.[1] ?? ''
    const look = (token: unknown) => w.raw('POST', '/v1/auth/reset/look', { body: { token } })
    const token = await make()
    const good = await look(token)
    assert.equal(good.status, 200, good.text)
    assert.deepEqual(good.body, { valid: true, recovery: null })
    assert.equal((await look(token)).status, 200, 'looking twice does not spend it')
    const used = await w.raw('POST', '/v1/auth/reset/confirm', {
      body: { token, password: 'a brand new long password' },
    })
    assert.equal(used.status, 200, used.text)
    for (const bad of [token, 'rscb_not_a_real_token', '', 42, undefined]) {
      const r = await look(bad)
      assert.deepEqual([r.status, r.body.error?.code], [400, 'link_invalid'], `${String(bad)}: ${r.text}`)
    }
    const late = await make()
    w.advance(61 * 60_000)
    assert.equal((await look(late)).body.error?.code, 'link_invalid')
  })

  it('second factor: set up with a first code, then asked at sign-in, a code works once', async () => {
    const dana = await w.person('Dana')
    await setPassword(dana.id)
    const web = await w.web(dana.id)
    const start = await w.callWeb(web, 'POST', '/v1/me/totp')
    assert.equal(start.status, 200, start.text)
    const secret = String(start.body.secret)
    assert.match(String(start.body.otpauthUrl), /^otpauth:\/\/totp\/.*secret=/)
    assert.equal((await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: '000000' })).status, 400)
    const first = totpAt(secret, stepOf(w.now))
    assert.equal((await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: first })).status, 200)
    const email = await emailOf(dana.id)
    const noCode = await login(email, PW)
    assert.deepEqual([noCode.status, noCode.body.error?.code], [401, 'code_required'])
    // The code that confirmed it is used up.
    assert.equal((await login(email, PW, { code: first })).body.error?.code, 'bad_code')
    w.advance(30_000)
    const next = totpAt(secret, stepOf(w.now))
    assert.equal((await login(email, PW, { code: next })).status, 200)
    assert.equal((await login(email, PW, { code: next })).body.error?.code, 'bad_code', 'not twice')
    // A key cannot turn it off; the administration can reset it.
    assert.equal((await w.call(dana.key, 'DELETE', '/v1/me/totp', { code: next })).status, 403)
    const reset = await w.callWeb(await w.web(admin.id), 'DELETE', `/v1/admin/accounts/${dana.id}/totp`)
    assert.equal(reset.status, 200, reset.text)
    assert.equal((await login(email, PW)).status, 200)
    // The seed is sealed in the database, never in clear.
    const row = await w.db.one('SELECT totp_secret, totp_pending FROM accounts WHERE id = $1', [dana.id])
    assert.equal(row?.totp_secret, null)
    await w.callWeb(web, 'POST', '/v1/me/totp')
    const sealed = String(
      (await w.db.one('SELECT totp_pending FROM accounts WHERE id = $1', [dana.id]))?.totp_pending,
    )
    assert.ok(sealed.startsWith('v2.') && !sealed.includes(secret))
  })

  it('review: attempts sent at once cannot slip past the brake', async () => {
    const eve = await w.person('Eve')
    await setPassword(eve.id)
    const email = await emailOf(eve.id)
    const answers = await Promise.all([
      ...Array.from({ length: 30 }, () => login(email, 'a wrong guess here')),
      login(email, PW),
    ])
    const checked = await w.db.one<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit WHERE action = 'auth.failed' AND actor_id = $1",
      [eve.id],
    )
    assert.ok((checked?.n ?? 99) <= 5, `${checked?.n} guesses were checked`)
    assert.ok(answers.filter((a) => a.status === 429).length >= 25)
  })

  it('review: the brake answers the same for an email with an account and one without', async () => {
    const fred = await w.person('Fred')
    await setPassword(fred.id)
    const real = await emailOf(fred.id)
    const seq = async (email: string) => {
      const out: number[] = []
      for (let i = 0; i < 6; i++) out.push((await login(email, 'a wrong guess here')).status)
      return out
    }
    assert.deepEqual(await seq('ghost@example.com'), await seq(real))
  })

  it('review: replacing a second factor needs its current code, and uses it', async () => {
    const gus = await w.person('Gus')
    await setPassword(gus.id)
    const web = await w.web(gus.id)
    const s1 = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(s1, stepOf(w.now)) })
    const swap = await w.callWeb(web, 'POST', '/v1/me/totp')
    assert.equal(swap.status, 400)
    w.advance(30_000)
    const code = totpAt(s1, stepOf(w.now))
    const ok = await w.callWeb(web, 'POST', '/v1/me/totp', { code })
    assert.equal(ok.status, 200, ok.text)
    // The first one is still on until the new one is confirmed: that code does not open it again.
    const again = await w.callWeb(web, 'POST', '/v1/me/totp', { code })
    assert.equal(again.status, 400, again.text)
    const signIn = await login(await emailOf(gus.id), PW, { code })
    assert.deepEqual([signIn.status, signIn.body.error?.code], [401, 'bad_code'])
    await w.db.query('DELETE FROM login_brakes')
    // Nor does it start another when it signed somebody in after it was checked and before it was used.
    w.advance(30_000)
    const step = stepOf(w.now)
    const pending = async () =>
      (await w.db.one('SELECT totp_pending FROM accounts WHERE id = $1', [gus.id]))?.totp_pending
    const was = await pending()
    const meanwhile = () =>
      w.db.query('UPDATE accounts SET totp_last_step = $2 WHERE id = $1', [gus.id, step])
    const db = {
      ...w.db,
      one: async (sql: string, params?: unknown[]) => {
        if (/SET totp_pending/.test(sql)) await meanwhile()
        return w.db.one(sql, params)
      },
      tx: async (fn: Parameters<typeof w.db.tx>[0]) => {
        await meanwhile()
        return w.db.tx(fn)
      },
    } as typeof w.db
    const who = await principalOfSession(w, web)
    await assert.rejects(
      startTotp({ db, clock: w.clock, who }, TEST_SECRET, totpAt(s1, step)),
      /The code was already used/,
    )
    assert.equal(await pending(), was)
    // Nor does it turn it off.
    await w.db.query('UPDATE accounts SET totp_last_step = NULL WHERE id = $1', [gus.id])
    await assert.rejects(
      disableTotp({ db, clock: w.clock, who }, TEST_SECRET, totpAt(s1, step)),
      /The code was already used/,
    )
    const on = await w.db.one('SELECT totp_secret IS NOT NULL AS on FROM accounts WHERE id = $1', [gus.id])
    assert.equal(on?.on, true)
  })

  it('what could not be done does not use up the code of the second factor; what was done does, for good', async () => {
    const eve = await w.person('Eve', { isAdmin: true })
    await setPassword(eve.id)
    const email = await emailOf(eve.id)
    const web = await w.web(eve.id)
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    const next = () => {
      w.advance(60_000)
      return totpAt(secret, stepOf(w.clock()))
    }
    assert.equal((await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: next() })).status, 200)
    const NEW = 'a second long password'
    const steps: Array<[string, (code: string) => Promise<{ status: number; text: string }>]> = [
      ['auth.signin', (code) => login(email, PW, { code })],
      [
        'auth.password_change',
        (code) => w.callWeb(web, 'POST', '/v1/me/password', { current: PW, next: NEW, code }),
      ],
      [
        'installation_key.download',
        (code) => w.callWeb(web, 'POST', '/v1/admin/installation-key', { password: NEW, code }),
      ],
    ]
    for (const [action, send] of steps) {
      const code = next()
      const failed = await withoutAudit(w.db, action, () => send(code))
      assert.equal(failed.status, 500, `${action}: ${failed.text}`)
      const again = await send(code)
      assert.ok(again.status < 300, `${action}: ${again.status} ${again.text}`)
      // Used now: never again, neither here nor to sign in.
      const used = await login(email, action === 'auth.signin' ? PW : NEW, { code })
      assert.deepEqual([used.status, used.body.error?.code], [401, 'bad_code'], action)
    }
  })

  it('a right password and code that we could not use are no failure; a wrong one is, whatever else fails', async () => {
    const liv = await w.person('Liv', { isAdmin: true })
    await setPassword(liv.id)
    const email = await emailOf(liv.id)
    const web = await w.web(liv.id)
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    const code = () => totpAt(secret, stepOf(w.clock()))
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: code() })
    w.advance(60_000)
    const failures = async () =>
      Number((await w.db.one('SELECT failures FROM login_brakes WHERE email = $1', [email]))?.failures ?? 0)
    const broken = <T>(fn: () => Promise<T>) => withoutAudit(w.db, 'auth.signin', fn)
    const wrong = () => login(email, PW, { code: '000000' })

    // Somebody else failed four times: what goes wrong on our side neither adds to that nor forgets it.
    for (let i = 0; i < 4; i++) assert.equal((await wrong()).status, 401)
    for (let i = 0; i < 6; i++)
      assert.equal((await broken(() => login(email, PW, { code: code() }))).status, 500)
    assert.equal(await failures(), 4)
    // The same inside the web, where the code is asked again.
    const key = () => w.callWeb(web, 'POST', '/v1/admin/installation-key', { password: PW, code: code() })
    assert.equal((await withoutAudit(w.db, 'installation_key.download', key)).status, 500)
    assert.equal(await failures(), 4)
    // A wrong one counts while the rest fails, and makes them wait.
    assert.equal((await broken(wrong)).status, 429)
    assert.equal((await login(email, PW, { code: code() })).status, 429)
    // After the wait, one that fails on our side does not start another.
    w.advance(61_000)
    assert.equal((await broken(() => login(email, PW, { code: code() }))).status, 500)
    assert.equal(await failures(), 5)
    // Nor does the password before its code.
    assert.equal((await login(email, PW)).body.error?.code, 'code_required')
    const right = code()
    assert.equal((await login(email, PW, { code: right })).status, 200)
    assert.equal(await failures(), 0)
    // A code already used is a wrong one.
    assert.equal((await login(email, PW, { code: right })).body.error?.code, 'bad_code')
    assert.equal(await failures(), 1)
  })

  // Two requests read that the code was not used yet; the other one uses it first. Held there, and not by luck.
  it('a code another request used first: refused, counted, and nothing changed', async () => {
    const max = await w.person('Max', { isAdmin: true })
    await setPassword(max.id)
    const email = await emailOf(max.id)
    const web = await w.web(max.id)
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(secret, stepOf(w.clock())) })
    type Send = (code: string) => Promise<{ status: number; body: { error?: { code?: string } } }>
    const ways: Array<[string, Send, number, string]> = [
      ['sign in', (code) => login(email, PW, { code }), 401, 'bad_code'],
      [
        'password',
        (code) =>
          w.callWeb(web, 'POST', '/v1/me/password', { current: PW, next: 'a second long password', code }),
        400,
        'invalid_request',
      ],
      [
        'the key',
        (code) => w.callWeb(web, 'POST', '/v1/admin/installation-key', { password: PW, code }),
        401,
        'reauth_failed',
      ],
    ]
    const state = () =>
      w.db.one(
        `SELECT password_hash, (SELECT count(*)::int FROM credentials c WHERE c.account_id = a.id) AS keys,
           (SELECT count(*)::int FROM audit WHERE actor_id = a.id AND outcome = 'ok') AS done FROM accounts a WHERE id = $1`,
        [max.id],
      )
    for (const [what, send, status, code] of ways) {
      w.advance(60_000)
      await w.db.query('DELETE FROM login_brakes')
      const was = await state()
      let going: ReturnType<Send> | undefined
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [max.id])
        const step = stepOf(w.clock())
        going = outside(() => send(totpAt(secret, step)))
        // Until it waits for the account, with its code found right.
        for (let i = 0; ; i++) {
          const waits = await db.one(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'SELECT password_hash%FROM accounts%FOR NO KEY UPDATE'",
          )
          if (waits) break
          assert.ok(i < 400, `${what} never got there`)
          await new Promise((r) => setTimeout(r, 25))
          await db.query('SELECT pg_stat_clear_snapshot()')
        }
        await db.query('UPDATE accounts SET totp_last_step = $2 WHERE id = $1', [max.id, step])
      })
      const r = await (going as ReturnType<Send>)
      assert.deepEqual([r.status, r.body.error?.code], [status, code], what)
      assert.deepEqual(await state(), was, what)
      const counted = await w.db.one('SELECT failures FROM login_brakes WHERE email = $1', [email])
      assert.equal(counted?.failures, 1, what)
    }
  })

  it('one code opens one session, however many send it at once', async () => {
    const ivy = await w.person('Ivy')
    await setPassword(ivy.id)
    const email = await emailOf(ivy.id)
    const web = await w.web(ivy.id)
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(secret, stepOf(w.clock())) })
    w.advance(60_000)
    const code = totpAt(secret, stepOf(w.clock()))
    const all = await Promise.all([1, 2, 3, 4].map(() => login(email, PW, { code })))
    assert.deepEqual(all.map((r) => r.status).sort(), [200, 401, 401, 401])
    const open = await w.db.one<{ n: number }>(
      "SELECT count(*)::int AS n FROM credentials WHERE account_id = $1 AND kind = 'web' AND id NOT IN (SELECT id FROM credentials WHERE account_id = $1 AND kind = 'web' ORDER BY created_at LIMIT 1)",
      [ivy.id],
    )
    assert.equal(open?.n, 1)
  })

  it('review: wrong codes from the profile take turns at the same brake as signing in', async () => {
    const ida = await w.person('Ida')
    await setPassword(ida.id)
    const web = await w.web(ida.id)
    const s1 = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(s1, stepOf(w.now)) })
    w.advance(30_000)
    for (let i = 0; i < 3; i++) await w.callWeb(web, 'POST', '/v1/me/totp', { code: '000000' })
    for (let i = 0; i < 2; i++) await w.callWeb(web, 'DELETE', '/v1/me/totp', { code: '000000' })
    // A stolen session cannot keep guessing: even the right code now waits.
    const right = await w.callWeb(web, 'DELETE', '/v1/me/totp', { code: totpAt(s1, stepOf(w.now)) })
    assert.deepEqual([right.status, right.body.error?.code], [429, 'too_many_attempts'])
    const sign = await login(await emailOf(ida.id), PW, { code: totpAt(s1, stepOf(w.now)) })
    assert.equal(sign.status, 429)
  })

  it('review: a right password that is only asked for its code is not a failure', async () => {
    const jo = await w.person('Jo')
    await setPassword(jo.id)
    const web = await w.web(jo.id)
    const s1 = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(s1, stepOf(w.now)) })
    const email = await emailOf(jo.id)
    for (let i = 0; i < 3; i++) assert.equal((await login(email, PW)).body.error?.code, 'code_required')
    for (let i = 0; i < 2; i++) await login(email, PW, { code: '000000' })
    w.advance(30_000)
    const ok = await login(email, PW, { code: totpAt(s1, stepOf(w.now)) })
    assert.equal(ok.status, 200, ok.text)
  })

  it('review: behind the trusted proxy, its own last entry counts, not what the client wrote', async () => {
    const hal = await w.person('Hal')
    await setPassword(hal.id)
    const email = await emailOf(hal.id)
    const spoofed = await login(
      email,
      PW,
      {},
      { 'x-forwarded-for': '203.0.113.9, 198.51.100.4', 'x-forwarded-proto': 'https, http' },
    )
    assert.equal(spoofed.status, 403, 'the proxy saw http')
    const real = await login(
      email,
      PW,
      {},
      { 'x-forwarded-for': '203.0.113.9, 198.51.100.4', 'x-forwarded-proto': 'http, https' },
    )
    assert.equal(real.status, 200, real.text)
    const row = await w.db.one("SELECT detail FROM audit WHERE action = 'auth.signin' AND actor_id = $1", [
      hal.id,
    ])
    assert.equal(row?.detail, 'from 198.51.100.4')
  })

  // A double click on «Turn on» (closing security pass): both requests check the code before either saves it.
  it('the second factor confirmed twice at once is on, and both say so; one started again meanwhile is not', async () => {
    const zoe = await w.person('Zoe')
    const web = await w.web(zoe.id)
    const start = async () => String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    const confirm = (secret: string) =>
      w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: totpAt(secret, stepOf(w.clock())) })
    const stored = () =>
      w.db.one('SELECT totp_secret AS on, totp_pending AS pending FROM accounts WHERE id = $1', [zoe.id])
    // Whoever holds the account lets both read, and neither save, until it ends.
    const held = async <T>(sql: string, send: () => Promise<T>, p: unknown[] = []): Promise<T> => {
      let going: Promise<T> | undefined
      await w.db.tx(async (tx) => {
        await tx.query(sql, [zoe.id, ...p])
        going = outside(send)
        going.catch(() => {})
        await new Promise((r) => setTimeout(r, 300))
      })
      return going as Promise<T>
    }
    const lock = 'SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE'
    const secret = await start()
    const both = await held(lock, () => Promise.all([confirm(secret), confirm(secret)]))
    assert.deepEqual(
      both.map((r) => [r.status, r.body]),
      Array(2).fill([200, { enabled: true }]),
    )
    const now = await stored()
    assert.ok(now?.on, 'the second factor is on')
    assert.equal(now?.pending, null)
    const lines = await w.db.one(
      "SELECT count(*)::int AS n FROM audit WHERE action = 'auth.totp_on' AND actor_id = $1",
      [zoe.id],
    )
    assert.equal(lines?.n, 1)

    // Set up again: another code was asked for before this one was saved, so this one turns nothing on.
    await w.db.query('UPDATE accounts SET totp_secret = NULL, totp_last_step = NULL WHERE id = $1', [zoe.id])
    const first = await start()
    const late = await held('UPDATE accounts SET totp_pending = $2 WHERE id = $1', () => confirm(first), [
      now?.on,
    ])
    assert.deepEqual([late.status, late.body.error?.code], [400, 'invalid_request'], late.text)
    assert.deepEqual({ ...(await stored()) }, { on: null, pending: now?.on })
  })
})
