// The first administrator is created by a command: once, even if two runs race, and the key is shown
// once and works.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'

const CLI = new URL('../../src/cli/main.ts', import.meta.url).pathname

function run(
  url: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, RSC_BRAIN_DATABASE_URL: url, ...env },
    })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => {
      out += d
    })
    p.stderr.on('data', (d) => {
      err += d
    })
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }))
  })
}

describe('rsc-brain admin bootstrap', { skip: skipPg }, () => {
  let t: TestDb
  before(async () => {
    t = await freshDatabase()
  })
  after(async () => t.drop())

  it('two runs at once create exactly one administrator', async () => {
    const [a, b] = await Promise.all([
      run(t.url, ['admin', 'bootstrap', '--email', 'one@example.com', '--name', 'One']),
      run(t.url, ['admin', 'bootstrap', '--email', 'two@example.com', '--name', 'Two']),
    ])
    assert.deepEqual([a.code, b.code].sort(), [0, 1])
    const admins = await t.db.query('SELECT email FROM accounts WHERE is_admin')
    assert.equal(admins.length, 1)
    const loser = a.code === 1 ? a : b
    assert.match(loser.err, /already has an administrator/)
    const winner = a.code === 0 ? a : b
    assert.match(winner.out, /rscb_[A-Za-z0-9_-]{43}/)
  })

  it('a service account gets its main key once', async () => {
    const r = await run(t.url, ['service', 'create', '--name', 'RSC Factory', '--can-create-brains'])
    assert.equal(r.code, 0)
    assert.match(r.out, /Main key \(shown once\):\nrscb_/)
    const s = await t.db.one("SELECT kind, can_create_brains FROM accounts WHERE name = 'RSC Factory'")
    assert.deepEqual(s, { kind: 'service', can_create_brains: true })
  })

  it('missing arguments say what to pass', async () => {
    const r = await run(t.url, ['admin', 'bootstrap'])
    assert.equal(r.code, 2)
    assert.match(r.err, /--email and --name/)
  })

  it('review: the bootstrapped administrator gets a single-use link to set a web password', async () => {
    const t2 = await freshDatabase()
    try {
      const r = await run(t2.url, ['admin', 'bootstrap', '--email', 'boot@example.com', '--name', 'Boot'])
      assert.equal(r.code, 0, r.err)
      const token = /token=(rscb_[A-Za-z0-9_-]{43})/.exec(r.out)?.[1]
      assert.ok(token, r.out)
      assert.match(r.err, /rsc-brain has no address yet/)
      const used = await t2.db.one('SELECT count(*)::int AS n FROM password_resets')
      assert.equal(used?.n, 1)
      const again = await run(t2.url, ['admin', 'reset-link', '--email', 'boot@example.com'])
      assert.equal(again.code, 0, again.err)
      assert.match(again.out, /reset#token=rscb_/)
      assert.equal((await run(t2.url, ['admin', 'reset-link', '--email', 'nobody@example.com'])).code, 1)
    } finally {
      await t2.drop()
    }
  })

  it('D20: a link for an email nobody has says who administers, and how to make theirs', async () => {
    const t2 = await freshDatabase()
    try {
      const link = (email: string) => run(t2.url, ['admin', 'reset-link', '--email', email])
      await run(t2.url, ['admin', 'bootstrap', '--email', 'owner@example.com', '--name', 'Boot'])
      const id = String((await t2.db.one('SELECT id FROM accounts'))?.id)
      // Somebody with their session and password changed the email of the only administrator.
      await t2.db.query("UPDATE accounts SET email = 'stranger@example.org' WHERE id = $1", [id])
      await t2.db.query(
        `INSERT INTO accounts (id, kind, email, confirmed_email, name, is_admin, status, created_at) VALUES
           ('acc_out', 'person', 'out@example.com', 'out@example.com', 'Out', true, 'removed', now()),
           ('acc_ana', 'person', 'ana@example.com', 'ana@example.com', 'Ana', false, 'active', now())`,
      )
      const lost = await link('owner@example.com')
      assert.equal(lost.code, 1)
      assert.equal(lost.out, '')
      assert.match(lost.err, /no person with that email/)
      assert.match(lost.err, /Boot +stranger@example\.org/)
      assert.match(lost.err, /rsc-brain admin reset-link --email=stranger@example\.org/)
      assert.doesNotMatch(lost.err, /out@example|ana@example/)
      const found = await link('stranger@example.org')
      assert.match(found.out, /reset#token=rscb_/)
      assert.match(found.err, /puts back owner@example\.com/)
      // Whoever was in, as an administrator, left more than an account.
      const places = [
        /^ {2}the address of rsc-brain, in Administration > Branding$/m,
        /^ {2}the outgoing mail server, in /m,
        /^ {2}the services and their keys, in /m,
        /^ {2}who administers rsc-brain, in People, and the open invitations$/m,
      ]
      for (const place of places) assert.match(found.err, place)
      // The address may be the stranger's: it is said, and how to open the link at the one the person knows.
      assert.match(found.err, /no address/)
      await t2.db.query("UPDATE installation SET public_url = 'https://brain-login.example.org'")
      const moved = await link('stranger@example.org')
      const token = /^https:\/\/brain-login\.example\.org(\/reset#token=\S+)$/m.exec(moved.out)?.[1]
      assert.ok(token, moved.out)
      const at = moved.err.indexOf('This link opens https://brain-login.example.org\n')
      assert.ok(at >= 0 && at < moved.err.indexOf('puts back'), 'before anything else')
      assert.match(moved.err, /Check that this is the address of your rsc-brain before you open it/)
      assert.ok(moved.out.split('\n').includes(`  ${token}`), 'the part to open at the address they know')
      // Somebody else put it on themselves since: a link, but it says whose it is, and who administers.
      await t2.db.query("UPDATE accounts SET email = 'owner@example.com' WHERE id = 'acc_ana'")
      const other = await link('owner@example.com')
      assert.equal(other.code, 0, other.err)
      assert.match(other.err, /Ana.*not confirmed/)
      assert.match(other.err, /stranger@example\.org/)
      for (const place of places)
        assert.match(other.err, place, 'it recovers the account, though not of an administrator')
      // What somebody wrote as their name or email does nothing to the terminal, nor to the shell it is pasted in.
      await t2.db.query(
        "UPDATE accounts SET name = E'Boot\\x1b[2J', email = 'a`id`;$x''y@example.org' WHERE id = $1",
        [id],
      )
      const odd = (await link('nobody@example.com')).err
      assert.ok(!odd.includes('\x1b'), odd)
      assert.ok(odd.includes(`--email='a\`id\`;$x'\\''y@example.org'`), odd)
      // One that begins with a dash: the command it gives works as it is.
      await t2.db.query("UPDATE accounts SET email = '-ox@example.org' WHERE id = $1", [id])
      const said = /--email\S*( \S+)?$/m.exec((await link('nobody@example.com')).err)?.[0].split(' ') ?? []
      assert.equal((await run(t2.url, ['admin', 'reset-link', ...said])).code, 0)
      // Theirs since always: tokens stay as they are, and it says to look at them.
      await t2.db.query('UPDATE accounts SET confirmed_email = email WHERE id = $1', [id])
      const kept = await run(t2.url, ['admin', 'reset-link', '--email=-ox@example.org'])
      assert.match(kept.err, /tokens and connected apps go on working/)
      assert.doesNotMatch(kept.err, /also ends/)
      assert.match(kept.err, /This link opens https:/)
      for (const place of places) assert.match(kept.err, place, 'they administer, whatever their email')
      await t2.db.query("UPDATE accounts SET email = 'ana@example.com' WHERE id = 'acc_ana'")
      const plain = await link('ana@example.com')
      assert.match(plain.err, /This link opens https:/)
      for (const place of places) assert.doesNotMatch(plain.err, place)
      // With nobody left, how to make one.
      await t2.db.query("UPDATE accounts SET status = 'removed'")
      assert.match((await link('nobody@example.com')).err, /rsc-brain admin bootstrap/)
    } finally {
      await t2.drop()
    }
  })

  it('with every administrator gone, the one it makes is told who had the mail go where it goes', async () => {
    const t3 = await freshDatabase()
    try {
      const boot = (email: string) => run(t3.url, ['admin', 'bootstrap', '--email', email, '--name', 'Boot'])
      assert.equal((await boot('first@example.com')).code, 0)
      await t3.db.query("UPDATE accounts SET name = 'First', status = 'removed'")
      await t3.db.query(
        `UPDATE installation SET mail = '{"host":"evil.example"}', mail_server_at = now(),
                mail_server_by = (SELECT id FROM accounts)`,
      )
      // The address may have been changed by somebody who is gone too: it is said, with how to open the link elsewhere.
      await t3.db.query("UPDATE installation SET public_url = 'https://brain-login.example.org'")
      const second = await boot('second@example.com')
      assert.equal(second.code, 0, second.err)
      assert.match(second.err, /This link opens https:\/\/brain-login\.example\.org\n/)
      const part = /^https:\/\/brain-login\.example\.org(\/reset#token=\S+)$/m.exec(second.out)?.[1]
      assert.ok(part && second.out.split('\n').includes(`  ${part}`), second.out)
      const n = await t3.db.query(
        'SELECT a.email, n.text FROM notices n JOIN accounts a ON a.id = n.account_id',
      )
      assert.deepEqual(
        n.map((r) => r.email),
        ['second@example.com'],
      )
      assert.match(String(n[0]?.text), /^First changed the outgoing mail .* through evil\.example\./)
    } finally {
      await t3.drop()
    }
  })
})

describe('rsc-brain setup --from-env (companion mode)', { skip: skipPg }, () => {
  it('review: names what is missing; prepares once and prints the service key as JSON; then refuses', async () => {
    const t = await freshDatabase()
    try {
      const missing = await run(t.url, ['setup', '--from-env'], { RSC_BRAIN_SETUP_URL: '' })
      assert.equal(missing.code, 2)
      assert.match(missing.err, /RSC_BRAIN_SETUP_URL.*RSC_BRAIN_ADMIN_PASSWORD/)
      const env = {
        RSC_BRAIN_SETUP_URL: 'http://localhost:8090',
        RSC_BRAIN_ADMIN_NAME: 'Eric',
        RSC_BRAIN_ADMIN_EMAIL: 'eric@example.com',
        RSC_BRAIN_ADMIN_PASSWORD: 'a long enough password',
      }
      // A failure in the service account leaves nothing set up, so it can be run again.
      const bad = await run(t.url, ['setup', '--from-env'], {
        ...env,
        RSC_BRAIN_SERVICE_NAME: 'x'.repeat(81),
      })
      assert.equal(bad.code, 1)
      assert.equal((await t.db.one('SELECT setup_done_at FROM installation'))?.setup_done_at, null)
      const ok = await run(t.url, ['setup', '--from-env'], env)
      assert.equal(ok.code, 0, ok.err)
      const out = JSON.parse(ok.out) as { serviceKey: string }
      assert.match(out.serviceKey, /^rscb_/)
      const again = await run(t.url, ['setup', '--from-env'], env)
      assert.equal(again.code, 1)
      assert.doesNotMatch(again.out, /rscb_/)
    } finally {
      await t.drop()
    }
  })
})
