// What is saved is never answered as «nothing was done» (review of v0.10.0, C1). The server answers `503 busy` when no
// connection is free in time, and says that nothing was done: a client that obeys sends it again. So whatever a request
// still needs once its change is saved cannot fail it. Here every connection of the server is taken the moment a
// request has saved something, and kept until it is answered.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { hashSecret } from '../../src/auth/secrets.ts'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { type Db, openPool, type Pool } from '../../src/db/db.ts'
import { WEB_HEADER } from '../../src/http/app.ts'
import { outside, skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

const CONNECTIONS = 2
const WRITES = /^\s*(INSERT|UPDATE|DELETE|WITH[\s\S]*\b(INSERT|UPDATE|DELETE)\b)/i
// What the server notes of any request, asked for or not: its key was used, an attempt to sign in was counted, who was
// refused. None of it is what the request asked for.
const NOTED =
  /^\s*(UPDATE credentials SET last_used_at|(INSERT INTO|UPDATE|DELETE FROM) (login_brakes|audit)\b)/i

type Filling = {
  db: Pool
  armed: boolean
  filled: number
  fill(): Promise<void>
  free(): Promise<void>
  close(): Promise<void>
}

function filling(url: string): Filling {
  const pool = openPool(url, { max: CONNECTIONS, waitMs: 800, strict: true })
  let letGo: Array<() => void> = []
  let held: Promise<unknown>[] = []
  const f = { armed: false, filled: 0 } as Filling
  // Every connection there is, each in a transaction of its own, until `free`.
  f.fill = async () => {
    if (letGo.length) return
    f.filled += 1
    await Promise.all(
      Array.from(
        { length: CONNECTIONS },
        () =>
          new Promise<void>((has) => {
            held.push(
              outside(() =>
                pool.tx(async () => {
                  has()
                  await new Promise<void>((go) => letGo.push(go))
                }),
              ),
            )
          }),
      ),
    )
  }
  const fill = async () => {
    if (f.armed) await f.fill()
  }
  const saves = (sql: string) => WRITES.test(sql) && !NOTED.test(sql)
  // A transaction that saved something fills the pool when it is committed; a query of its own, when it is done.
  const tx: Db['tx'] = async (fn) => {
    let saved = false
    const out = await pool.tx(async (d) => {
      const inner: Db = {
        query: (sql, p) => {
          saved ||= saves(sql)
          return d.query(sql, p)
        },
        one: (sql, p) => {
          saved ||= saves(sql)
          return d.one(sql, p)
        },
        tx: (g) => g(inner),
        after: d.after,
      }
      return fn(inner)
    })
    if (saved) await fill()
    return out
  }
  f.db = {
    ...pool,
    tx,
    async query(sql, p) {
      const rows = await pool.query(sql, p)
      if (saves(sql)) await fill()
      return rows as never
    },
    async one(sql, p) {
      const row = await pool.one(sql, p)
      if (saves(sql)) await fill()
      return row as never
    },
  }
  f.free = async () => {
    for (const go of letGo) go()
    await Promise.all(held)
    letGo = []
    held = []
  }
  f.close = async () => pool.close()
  return f
}

describe('a change that was saved is answered as saved, with no connection left', { skip: skipPg }, () => {
  let w: World
  let f: Filling
  let boss: { id: string; key: string }
  let web: string
  let svc: { id: string; key: string }
  before(async () => {
    w = await world({
      serve: (_, url) => {
        f = filling(url)
        return f.db
      },
    })
    await w.setUpMail()
    boss = await w.person('Bruna', { isAdmin: true })
    svc = await w.service('Robot', { canInvite: true })
    web = await w.web(boss.id)
    const made = await w.call(boss.key, 'POST', '/v1/brains', { slug: 'sv', purpose: 'Saved.' })
    assert.equal(made.status, 201, made.text)
    const own = await w.call(svc.key, 'POST', '/v1/brains', {
      slug: 'own',
      purpose: 'Of a service.',
      firstCurator: String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [boss.id]))?.email),
    })
    assert.equal(own.status, 201, own.text)
  })
  after(async () => {
    await f?.close()
    await w?.close()
  })

  // Sends it with the pool filling behind its change; the answer is that of a change that went well.
  const saved = async (send: () => Promise<Call>, status?: number): Promise<Call> => {
    const before = f.filled
    f.armed = true
    let r: Call
    try {
      r = await send()
    } finally {
      f.armed = false
      await f.free()
    }
    assert.ok(f.filled > before, `it saved something, and the connections were taken then: ${r.text}`)
    assert.notEqual(r.body.error?.code, 'busy', r.text)
    assert.ok(status ? r.status === status : r.status < 300, `${r.status} ${r.text}`)
    return r
  }
  const byWeb = (method: string, path: string, body?: unknown, status?: number) =>
    saved(() => w.callWeb(web, method, path, body), status)
  const byKey = (method: string, path: string, body?: unknown, key = boss.key) =>
    saved(() => w.call(key, method, path, body))
  const page = (address: string) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `The page ${address}`,
    summary: 'S.',
    body: `Words of ${address}.`,
    sources: [{ url: 'https://example.com/a' }],
    reason: 'R.',
  })

  it('the wiki: a proposal that waits and mails the curators, one applied, by hand, protected, kept', async () => {
    const other = await w.person('Olga')
    await w.member('sv', other.id, 'curator')
    await w.db.query('UPDATE memberships SET notify_proposals = true WHERE account_id = $1', [other.id])
    w.allWait = true
    const waits = await byKey('POST', '/v1/brains/sv/proposals', { title: 'Waits', ops: [page('waits')] })
    assert.equal(
      (await w.db.one("SELECT count(*)::int AS n FROM proposals WHERE title = 'Waits'"))?.n,
      1,
      'once',
    )
    const id = (waits.body.proposal as { id: string }).id
    const review = await w.callWeb(web, 'GET', `/v1/proposals/${id}/review`)
    await byWeb('POST', `/v1/proposals/${id}/approve`, { fingerprint: review.body.fingerprint })
    w.allWait = false
    await byWeb('PUT', '/v1/brains/sv/wiki/settings', { staleDays: 80 })
    await byKey('POST', '/v1/brains/sv/proposals', { title: 'Applied', ops: [page('applied')] })
    await byWeb('POST', '/v1/brains/sv/wiki/changes', page('by-hand'), 201)
    await byWeb('PATCH', '/v1/brains/sv/pages/by-hand', { baseRevision: 1, summary: 'Better.' })
    await byWeb('PUT', '/v1/brains/sv/protection/by-hand', { protected: true })
  })

  it('what a session used: with a save, rated, at the close with its lists', async () => {
    const made = await w.call(boss.key, 'POST', '/v1/brains/sv/entries', {
      type: 'fact',
      title: 'Known',
      content: 'It is known.',
    })
    const id = (made.body.receipt as { entryId: string }).entryId
    const by = await w.person('Ulla')
    await w.member('sv', by.id, 'contributor')
    const s = await byKey('POST', '/v1/brains/sv/sessions', { purpose: 'S' }, by.key)
    const session = (s.body.session as { id: string }).id
    assert.equal((await w.call(by.key, 'GET', `/v1/entries/${id}?session=${session}`)).status, 200)
    await byKey(
      'POST',
      '/v1/brains/sv/entries',
      { type: 'learning', title: 'Learnt', content: 'L.', sessionId: session, used: [id] },
      by.key,
    )
    await byKey('POST', '/v1/brains/sv/ratings', { item: id, verdict: 'useful', session }, by.key)
    const closed = await byKey(
      'POST',
      `/v1/sessions/${session}/summary`,
      { content: 'Done.', used: [id], learnings: [{ title: 'Another', content: 'A.' }], misleading: [] },
      by.key,
    )
    assert.equal((closed.body.closed as { declared: boolean }).declared, true)
    const facts = await w.db.one('SELECT count(*)::int AS n FROM evidence WHERE item_id = $1', [id])
    assert.equal(facts?.n, 1, 'once')
  })

  it('who writes the wiki', async () => {
    const id = String((await w.db.one('SELECT id FROM credentials WHERE account_id = $1', [boss.id]))?.id)
    const path = `/v1/brains/sv/wiki/writers/${id}`
    await byWeb('PUT', path)
    await byWeb('DELETE', path)
  })

  it('invitations: made, sent again, withdrawn, accepted; and the link is in the answer though no mail went', async () => {
    const r = await byWeb('POST', '/v1/invitations', {
      emails: ['ana@example.com'],
      brains: [{ slug: 'sv', role: 'reader' }],
    })
    const [i] = r.body.invitations as Array<{ id: string; link: string }>
    assert.match(String(i?.link), /^http:\/\/localhost\/invite#token=\S{20,}$/, r.text)
    w.advance(61_000)
    const again = await byWeb('POST', `/v1/invitations/${i?.id}/resend`)
    const link = String((again.body.invitation as { link: string }).link)
    assert.match(link, /^http:\/\/localhost\/invite#token=\S{20,}$/)
    const accepted = await saved(() =>
      w.raw('POST', '/v1/invitations/accept', {
        body: { token: link.split('token=')[1], name: 'Ana', password: 'a long enough password' },
        headers: { 'x-requested-with': WEB_HEADER },
      }),
    )
    assert.ok(accepted.body)
    const gone = await w.callWeb(web, 'POST', '/v1/invitations', {
      emails: ['eve@example.com'],
      isAdmin: true,
    })
    const [e] = gone.body.invitations as Array<{ id: string }>
    await byWeb('DELETE', `/v1/invitations/${e?.id}`)
  })

  it('a service: makes a brain for somebody, and invites people to it', async () => {
    await byKey(
      'POST',
      '/v1/brains',
      { slug: 'for-leo', purpose: 'P.', firstCurator: 'leo@example.com' },
      svc.key,
    )
    const people = [{ email: 'mia@example.com', role: 'reader' }]
    const r = await byKey('POST', '/v1/brains/own/invitations', { people }, svc.key)
    assert.match(r.text, /"status":"invited"/)
  })

  it('a service takes over an invitation of somebody else: not taken when it cannot be, and said so', async () => {
    const theirs = await w.callWeb(web, 'POST', '/v1/invitations', {
      emails: ['ivo@example.com'],
      brains: [{ slug: 'sv', role: 'reader' }],
    })
    assert.ok(theirs.status < 300, theirs.text)
    const hash = async () =>
      (await w.db.one("SELECT token_hash AS h FROM invitations WHERE email = 'ivo@example.com'"))?.h
    const was = await hash()
    const people = [
      { email: 'ivo@example.com', role: 'reader' },
      { email: 'noa@example.com', role: 'reader' },
    ]
    const r = await byKey('POST', '/v1/brains/own/invitations', { people }, svc.key)
    const by = new Map(
      (r.body.invited as Array<{ email: string; status: string }>).map((x) => [x.email, x.status]),
    )
    assert.equal(by.get('noa@example.com'), 'invited')
    assert.equal(by.get('ivo@example.com') === 'refused', (await hash()) === was, r.text)
  })

  it('one whose mail went, and then could not be taken over: refused, alone, and it stays as it was', async () => {
    const theirs = await w.callWeb(web, 'POST', '/v1/invitations', {
      emails: ['uma@example.com'],
      brains: [{ slug: 'sv', role: 'reader' }],
    })
    assert.ok(theirs.status < 300, theirs.text)
    const row = () => w.db.one("SELECT * FROM invitations WHERE email = 'uma@example.com'")
    const was = await row()
    w.beforeMail = async (m) => {
      if (m.to === 'uma@example.com') await f.fill()
    }
    let r: Call
    try {
      r = await w.call(svc.key, 'POST', '/v1/brains/own/invitations', {
        people: [
          { email: 'uma@example.com', role: 'reader' },
          { email: 'ada@example.com', role: 'reader' },
        ],
      })
    } finally {
      w.beforeMail = undefined
      await f.free()
    }
    assert.equal(r.status, 201, r.text)
    assert.deepEqual(r.body.invited, [
      { email: 'uma@example.com', status: 'refused', reason: 'invitation_pending_elsewhere' },
      { email: 'ada@example.com', status: 'invited' },
    ])
    assert.deepEqual(await row(), was)
  })

  it('people: a member, a service account, joining, bringing back, the second factor', async () => {
    await byWeb('POST', '/v1/admin/services', { name: 'Bot', brains: [{ slug: 'sv', role: 'reader' }] })
    const lia = await w.person('Lia', { isAdmin: true })
    const liaWeb = await w.web(lia.id)
    await saved(() => w.callWeb(liaWeb, 'POST', '/v1/admin/brains/sv/join'))
    const bot = await w.service('Late')
    await saved(() =>
      w.callWeb(liaWeb, 'POST', '/v1/brains/own/members', { account: bot.id, role: 'reader' }),
    )
    // The curators were told, with the change: only the mail waits for a connection.
    const told = await w.db.query('SELECT kind FROM notices WHERE account_id = $1', [boss.id])
    const kinds = told.map((n) => String(n.kind)).filter((k) => /^(admin.joined|service.added)$/.test(k))
    assert.deepEqual(kinds.sort(), ['admin.joined', 'service.added', 'service.added'])
    const max = await w.person('Max')
    await byWeb('POST', `/v1/admin/accounts/${max.id}/remove`)
    await byWeb('POST', `/v1/admin/accounts/${max.id}/restore`)
    await byWeb('DELETE', `/v1/admin/accounts/${max.id}/totp`)
    await byWeb('POST', `/v1/admin/accounts/${max.id}/reset-link`)
  })

  it('the installation: its mail, its logo, meaning search', async () => {
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await byWeb('PUT', '/v1/admin/branding/logo', { contentType: 'image/png', data })
    await byWeb('DELETE', '/v1/admin/branding/logo')
    await byWeb('PUT', '/v1/admin/meaning/providers/ollama', { url: 'http://localhost:11434' })
    await byWeb('PUT', '/v1/admin/meaning', { provider: 'ollama', accept: true })
    await byWeb('DELETE', '/v1/admin/meaning')
    await byWeb('DELETE', '/v1/admin/meaning/providers/ollama')
    const lines = async () => Number((await w.db.one('SELECT count(*)::int AS n FROM mail_log'))?.n)
    const had = await lines()
    await byWeb('DELETE', '/v1/admin/mail')
    // The other administrators are told by mail after the answer: done before the next change is watched.
    for (let i = 0; (await lines()) === had; i++) {
      assert.ok(i < 200, 'the mail of the change was sent')
      await new Promise((r) => setTimeout(r, 25))
    }
    await w.setUpMail()
  })

  it('keys and repositories', async () => {
    const t = await byWeb('POST', '/v1/me/tokens', { name: 'T', perm: 'read', allBrains: true, days: 30 })
    await byWeb('DELETE', `/v1/me/tokens/${(t.body.token as { id: string }).id}`)
    const s = await byKey(
      'POST',
      '/v1/keys/short',
      { writeBrain: 'own', ref: 'run-1', ttlMinutes: 10 },
      svc.key,
    )
    await byKey('DELETE', `/v1/keys/${(s.body.key as { id: string }).id}`, undefined, svc.key)
    await byWeb('POST', '/v1/brains/sv/repos', { repo: 'github.com/acme/saved' })
    await byWeb('DELETE', '/v1/brains/sv/repos', { repo: 'github.com/acme/saved' })
  })

  it('a person: the second factor on and off, the password, signing out', async () => {
    const pia = await w.person('Pia')
    let mine = await w.web(pia.id)
    const me = (method: string, path: string, body?: unknown) =>
      saved(() => w.callWeb(mine, method, path, body))
    const started = await me('POST', '/v1/me/totp')
    const code = () => totpAt(String(started.body.secret), stepOf(w.clock()))
    await me('POST', '/v1/me/totp/confirm', { code: code() })
    w.advance(60_000)
    await me('DELETE', '/v1/me/totp', { code: code() })
    await me('POST', '/v1/auth/logout')
    mine = await w.web(pia.id)
    await me('POST', '/v1/auth/logout-everywhere')
  })

  it('a person with the second factor on: signing in, a new password, the installation key', async () => {
    const PW = 'a long enough password'
    const uma = await w.person('Uma', { isAdmin: true })
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [uma.id, await hashPassword(PW)])
    const email = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [uma.id]))?.email)
    const mine = await w.web(uma.id)
    const started = await w.callWeb(mine, 'POST', '/v1/me/totp')
    // Each code once: the clock goes on to the next.
    const code = () => {
      w.advance(60_000)
      return totpAt(String(started.body.secret), stepOf(w.clock()))
    }
    assert.equal((await w.callWeb(mine, 'POST', '/v1/me/totp/confirm', { code: code() })).status, 200)
    await saved(
      () =>
        w.raw('POST', '/v1/auth/login', {
          headers: { 'x-requested-with': WEB_HEADER },
          body: { email, password: PW, code: code() },
        }),
      200,
    )
    const next = 'another long enough password'
    await saved(() => w.callWeb(mine, 'POST', '/v1/me/password', { current: PW, next, code: code() }))
    const key = await saved(() =>
      w.callWeb(mine, 'POST', '/v1/admin/installation-key', { password: next, code: code() }),
    )
    assert.ok(key.body.key)
  })

  it('an app connected with the standard sign-in: its code spent, its token renewed, replayed, given back', async () => {
    const redirect = 'http://127.0.0.1/cb'
    const verifier = randomBytes(32).toString('base64url')
    const code = randomBytes(24).toString('base64url')
    await w.db.query(
      "INSERT INTO oauth_clients (client_id, kind, name, redirect_uris, created_at) VALUES ('cl', 'dcr', 'App', $1, $2)",
      [[redirect], w.clock()],
    )
    const issue = async (plain: string) =>
      w.db.query(
        `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, challenge, resource, account_id, brain_ids, all_brains,
           perm, expires_at) VALUES ($1, 'cl', $2, $3, 'http://localhost', $4, '{}', true, 'read', $5)`,
        [
          hashSecret(plain),
          redirect,
          createHash('sha256').update(verifier).digest('base64url'),
          boss.id,
          new Date(w.now.getTime() + 60_000),
        ],
      )
    await issue(code)
    const form = async (path: string, fields: Record<string, string>): Promise<Call> => {
      const res = await fetch(`${w.base}${path}`, { method: 'POST', body: new URLSearchParams(fields) })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : {}, text }
    }
    const exchange = (c: string, v = verifier) =>
      form('/oauth/token', {
        grant_type: 'authorization_code',
        code: c,
        code_verifier: v,
        client_id: 'cl',
        redirect_uri: redirect,
      })
    const got = await saved(() => exchange(code))
    // A failed try still spends the code, and is told why.
    await issue('second')
    const wrongProof = await saved(() => exchange('second', 'x'.repeat(43)), 400)
    assert.equal(wrongProof.body.error, 'invalid_grant')
    assert.match((await exchange('second')).text, /invalid_grant/)
    const renew = (t: unknown) =>
      form('/oauth/token', { grant_type: 'refresh_token', refresh_token: String(t), client_id: 'cl' })
    const next = await saved(() => renew(got.body.refresh_token))
    w.advance(3_600_000)
    const replay = await saved(() => renew(got.body.refresh_token), 400)
    assert.equal(replay.body.error, 'invalid_grant')
    assert.equal((await renew(next.body.refresh_token)).status, 400, 'the connection ended')
    await issue('third')
    const last = await exchange('third')
    await saved(() => form('/oauth/revoke', { token: String(last.body.refresh_token) }))
  })

  it('the first-time setup signs in who runs it', async () => {
    let g: Filling | undefined
    const fresh = await world({
      fresh: true,
      serve: (_, url) => {
        g = filling(url)
        return g.db
      },
    })
    try {
      const filled = g as Filling
      filled.armed = true
      const r = await fresh.raw('POST', '/v1/setup', {
        body: {
          name: 'New',
          publicUrl: 'http://localhost',
          admin: { name: 'Ada', email: 'ada@example.com', password: 'a long enough password' },
        },
        headers: { 'x-requested-with': WEB_HEADER },
      })
      await filled.free()
      assert.equal(filled.filled, 1)
      assert.equal(r.status, 201, r.text)
      assert.match(String(r.headers.get('set-cookie')), /rscb_session=\S{20,}/)
    } finally {
      await g?.close()
      await fresh.close()
    }
  })
})
