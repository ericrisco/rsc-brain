// Who is told and what is written down: the mails that go once a change is saved (a service account or the
// administration in a brain, an invitation taken over), and the line of the audit of what leaves nothing else to see.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { stepOf, totpAt } from '../../src/auth/totp.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('who is told and what is written down', { skip: skipPg }, () => {
  let w: World
  let boss: { id: string; key: string }
  let cleo: { id: string; key: string }
  let bossWeb: string
  let cleoWeb: string
  let cleoEmail: string
  const emailOf = async (id: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id]))?.email)

  before(async () => {
    w = await world()
    await w.setUpMail()
    boss = await w.person('Bruna', { isAdmin: true })
    cleo = await w.person('Cleo')
    bossWeb = await w.web(boss.id)
    cleoWeb = await w.web(cleo.id)
    cleoEmail = await emailOf(cleo.id)
    const made = await w.call(cleo.key, 'POST', '/v1/brains', { slug: 'told', purpose: 'Told.' })
    assert.equal(made.status, 201, made.text)
  })
  after(async () => w?.close())

  // The mails that went to one address while `fn` ran, once `n` have.
  const mailed = async (to: string, fn: () => Promise<{ status: number; text: string }>) => {
    const from = w.mails.length
    const r = await fn()
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    await w.mailTo(to)
    return w.mails
      .slice(from)
      .filter((m) => m.to === to)
      .map((m) => ({ subject: m.subject, first: m.text.split('\n')[0] }))
  }

  it('the curators of a brain get a mail when a new service account is put in it', async () => {
    const got = await mailed(cleoEmail, () =>
      w.callWeb(bossWeb, 'POST', '/v1/admin/services', {
        name: 'Robot',
        brains: [{ slug: 'told', role: 'contributor' }],
      }),
    )
    assert.deepEqual(got, [
      {
        subject: 'A service account joined "told"',
        first: 'The administration (Bruna) added the service account "Robot" to "told" as contributor.',
      },
    ])
  })

  it('and when the administration joins it; joining again tells nobody', async () => {
    const join = () => w.callWeb(bossWeb, 'POST', '/v1/admin/brains/told/join')
    assert.deepEqual(await mailed(cleoEmail, join), [
      {
        subject: 'The administration joined "told"',
        first: 'Bruna (administration) joined "told" as a reader.',
      },
    ])
    assert.deepEqual(await mailed(cleoEmail, join), [])
  })

  it('whoever invited somebody gets a mail when a service account takes the invitation over', async () => {
    const svc = await w.service('Factory', { canInvite: true })
    const own = await w.call(svc.key, 'POST', '/v1/brains', {
      slug: 'its-own',
      purpose: 'P.',
      firstCurator: cleoEmail,
    })
    assert.equal(own.status, 201, own.text)
    const theirs = await w.callWeb(bossWeb, 'POST', '/v1/invitations', {
      emails: ['ivo@example.com'],
      brains: [{ slug: 'told', role: 'reader' }],
    })
    assert.ok(theirs.status < 300, theirs.text)
    const got = await mailed(await emailOf(boss.id), () =>
      w.call(svc.key, 'POST', '/v1/brains/its-own/invitations', {
        people: [{ email: 'ivo@example.com', role: 'reader' }],
      }),
    )
    assert.deepEqual(
      got.map((m) => m.subject),
      ['Your invitation of ivo@example.com was taken over'],
    )
    assert.match(String(got[0]?.first), /^The service account "Factory" took over your invitation/)
  })

  // The lines of the audit `fn` writes, whatever they are about.
  const written = async (fn: () => Promise<{ status: number; text: string }>) => {
    const last = (await w.db.one<{ id: string }>('SELECT coalesce(max(id), 0)::text AS id FROM audit'))?.id
    const r = await fn()
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    const rows = await w.db.query(
      'SELECT a.action, a.outcome, a.actor_id, a.target, a.detail, b.slug FROM audit a LEFT JOIN brains b ON b.id = a.brain_id WHERE a.id > $1 ORDER BY a.id',
      [last],
    )
    return rows.map((x) => [x.action, x.outcome, x.actor_id, x.slug, x.target, x.detail])
  }

  it('the audit says who gave an account back, took the logo off and took the mail off', async () => {
    const max = await w.person('Max')
    await w.callWeb(bossWeb, 'POST', `/v1/admin/accounts/${max.id}/remove`)
    assert.deepEqual(
      await written(() => w.callWeb(bossWeb, 'POST', `/v1/admin/accounts/${max.id}/restore`)),
      [['account.restore', 'ok', boss.id, null, max.id, '']],
    )
    assert.deepEqual(await written(() => w.callWeb(bossWeb, 'DELETE', '/v1/admin/branding/logo')), [
      ['branding.logo', 'ok', boss.id, null, 'installation', 'removed'],
    ])
    assert.deepEqual(await written(() => w.callWeb(bossWeb, 'DELETE', '/v1/admin/mail')), [
      ['settings.mail', 'ok', boss.id, null, 'mail', 'removed'],
    ])
    await w.setUpMail()
  })

  it('the audit says who turned a second factor off, made a short key and unlinked a repository', async () => {
    const secret = String((await w.callWeb(cleoWeb, 'POST', '/v1/me/totp')).body.secret)
    const code = () => totpAt(secret, stepOf(w.clock()))
    await w.callWeb(cleoWeb, 'POST', '/v1/me/totp/confirm', { code: code() })
    w.advance(60_000)
    assert.deepEqual(await written(() => w.callWeb(cleoWeb, 'DELETE', '/v1/me/totp', { code: code() })), [
      ['auth.totp_off', 'ok', cleo.id, null, null, ''],
    ])

    const svc = await w.service('Runner')
    await w.member('told', svc.id, 'contributor')
    let id = ''
    const short = await written(async () => {
      const r = await w.call(svc.key, 'POST', '/v1/keys/short', {
        writeBrain: 'told',
        ref: 'run-7',
        ttlMinutes: 10,
      })
      id = String((r.body.key as { id: string }).id)
      return r
    })
    assert.deepEqual(short, [['key.short.mint', 'ok', svc.id, 'told', id, 'run-7']])

    const repo = { repo: 'github.com/acme/told' }
    assert.ok((await w.callWeb(cleoWeb, 'POST', '/v1/brains/told/repos', repo)).status < 300)
    assert.deepEqual(await written(() => w.callWeb(cleoWeb, 'DELETE', '/v1/brains/told/repos', repo)), [
      ['repo.unlink', 'ok', cleo.id, 'told', 'github.com/acme/told', ''],
    ])
  })
})
