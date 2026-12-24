// A password that was right when it was checked and is another by the time something is done with it opens nothing: a
// reset saved in between ends every session, so none may be made, nor anything done, on the word of the old one.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import type { Db } from '../../src/db/db.ts'
import { lockResets } from '../../src/domain/login.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const OLD = 'the old long password'
const NEW = 'the new long password'
const WEB = { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' }

type Answer = { status: number; body: { error?: { code: string } }; text: string }
type Who = { id: string; email: string; web: string; code: () => string | undefined }

describe('the old password, after a reset', { skip: skipPg }, () => {
  let w: World
  let hash: string
  const person = async (name: string, factor: boolean): Promise<Who> => {
    const p = await w.person(name, { isAdmin: true })
    const email = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [p.id]))?.email)
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, await hashPassword(OLD)])
    const web = await w.web(p.id)
    if (!factor) return { id: p.id, email, web, code: () => undefined }
    const secret = String((await w.callWeb(web, 'POST', '/v1/me/totp')).body.secret)
    const code = () => totpAt(secret, stepOf(w.now))
    assert.equal((await w.callWeb(web, 'POST', '/v1/me/totp/confirm', { code: code() })).status, 200)
    w.advance(60_000)
    return { id: p.id, email, web, code }
  }
  const signIn = (p: Who, password: string) =>
    w.raw('POST', '/v1/auth/login', {
      headers: WEB,
      body: { email: p.email, password, code: p.code() },
    }) as Promise<Answer>
  const sessions = async (p: Who) =>
    (
      await w.db.query(
        "SELECT 1 FROM credentials WHERE account_id = $1 AND kind = 'web' AND revoked_at IS NULL",
        [p.id],
      )
    ).length
  // Until someone waits for what this transaction holds, or `coming` has answered.
  const held = async (db: Db, coming: Promise<Answer>) => {
    let answered = false
    void coming.then(() => {
      answered = true
    })
    for (let i = 0; i < 400 && !answered; i++) {
      const n = await db.one<{ n: number }>(
        'SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
      )
      if (n?.n) return
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.fail('it does not wait')
  }
  // The reset is saved while `go` is between checking the password and doing its work.
  const resetMeanwhile = async (p: Who, go: () => Promise<Answer>) => {
    let coming: Promise<Answer> | undefined
    await w.db.tx(async (db) => {
      await db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, hash])
      coming = go()
      await held(db, coming)
      await db.query("UPDATE credentials SET revoked_at = $2 WHERE account_id = $1 AND kind = 'web'", [
        p.id,
        w.now,
      ])
    })
    return (await coming) as Answer
  }

  before(async () => {
    w = await world()
    hash = await hashPassword(NEW)
  })
  after(async () => w.close())

  for (const factor of [false, true]) {
    const how = factor ? 'with a second factor' : 'without a second factor'
    it(`signing in, ${how}: the usual answer to a wrong password, and no session`, async () => {
      const p = await person('Ana', factor)
      const r = await resetMeanwhile(p, () => signIn(p, OLD))
      assert.deepEqual([r.status, r.body.error?.code], [401, 'bad_credentials'], r.text)
      assert.equal(await sessions(p), 0)
      const line = await w.db.one(
        'SELECT action, detail FROM audit WHERE actor_id = $1 ORDER BY id DESC LIMIT 1',
        [p.id],
      )
      assert.equal(line?.action, 'auth.failed')
      assert.match(String(line?.detail), /^wrong password/)
      const n = await w.db.one('SELECT failures FROM login_brakes WHERE email = $1', [p.email])
      assert.equal(n?.failures, 1, 'it counts as one')
      // The code was not used up: the new password goes in with it.
      assert.equal((await signIn(p, NEW)).status, 200)
      assert.equal(await sessions(p), 1)
    })
    it(`changing it from the profile, ${how}: the one of the reset stays`, async () => {
      const p = await person('Bo', factor)
      const r = await resetMeanwhile(
        p,
        () =>
          w.callWeb(p.web, 'POST', '/v1/me/password', {
            current: OLD,
            next: 'one more long password',
            code: p.code(),
          }) as Promise<Answer>,
      )
      assert.deepEqual([r.status, r.body.error?.code], [400, 'wrong_password'], r.text)
      assert.equal((await signIn(p, NEW)).status, 200)
    })
    it(`typing it again for the installation key, ${how}: it is not given`, async () => {
      const p = await person('Cy', factor)
      const r = await resetMeanwhile(
        p,
        () =>
          w.callWeb(p.web, 'POST', '/v1/admin/installation-key', {
            password: OLD,
            code: p.code(),
          }) as Promise<Answer>,
      )
      assert.deepEqual([r.status, r.body.error?.code], [401, 'reauth_failed'], r.text)
      assert.doesNotMatch(r.text, /test-secret/)
    })
  }

  it('someone deactivated meanwhile does not come in either', async () => {
    const p = await person('Dan', false)
    let coming: Promise<Answer> | undefined
    await w.db.tx(async (db) => {
      await db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [p.id])
      coming = signIn(p, OLD)
      await held(db, coming)
    })
    assert.equal((await coming)?.status, 401)
    assert.equal(await sessions(p), 1, 'only the one there was')
  })

  it('it takes the turn of the links before the account, as whoever makes one: neither waits for the other', async () => {
    const p = await person('Eve', true)
    let coming: Promise<Answer> | undefined
    await w.db.tx(async (db) => {
      await lockResets(db, p.id)
      coming = w.callWeb(p.web, 'POST', '/v1/me/password', {
        current: OLD,
        next: NEW,
        code: p.code(),
      }) as Promise<Answer>
      await held(db, coming)
      await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR SHARE', [p.id])
    })
    assert.equal((await coming)?.status, 204)
  })
})
