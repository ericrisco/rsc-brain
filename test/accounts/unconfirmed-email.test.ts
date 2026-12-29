// An email a person put on themselves proves nothing about who they are (spec own-email-and-address, D19): it signs them
// in, and gives them no right. Whatever is given to that email is given as if nobody had it, and is accepted with its
// link. It counts as theirs once an administrator confirms it; or by joining, if none ever was confirmed. And whoever
// put it on themselves does not keep its true owner out for ever: an administrator frees it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import { hashSecret } from '../../src/auth/secrets.ts'
import { createAccount } from '../../src/domain/accounts.ts'
import { INVITATION_LOCK } from '../../src/domain/invitations.ts'
import { newReset } from '../../src/domain/login.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const WEB = { 'x-requested-with': 'rsc-brain-web' }
const PW = 'correct horse battery staple'
type One = { id: string; key: string; email: string }

describe('an email a person put on themselves', { skip: skipPg }, () => {
  let w: World
  let admin: One
  let maker: { id: string; key: string }
  let hash: string
  let n = 0
  before(async () => {
    w = await world({ serviceInvitesPerHour: 1000 })
    hash = await hashPassword(PW)
    admin = await person('Ada', { isAdmin: true })
    maker = await w.service('Maker', { canCreateBrains: true, canInvite: true })
  })
  after(async () => w.close())

  const person = async (name: string, o: Parameters<World['person']>[1] = {}): Promise<One> => {
    const p = await w.person(name, o)
    await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [p.id, hash])
    return { ...p, email: await emailOf(p.id) }
  }
  const emailOf = async (id: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id]))?.email)
  const change = async (p: { id: string }, email: string) =>
    w.callWeb(await w.web(p.id), 'POST', '/v1/me/email', { current: PW, email })
  // A person who puts this email on themselves.
  const taker = async (name: string, email: string) => {
    const p = await person(name)
    const r = await change(p, email)
    assert.deepEqual([r.status, r.body.email, r.body.confirmed], [200, email, false], r.text)
    return { ...p, email }
  }
  const slugOf = () => `brain-${++n}`
  const make = async (firstCurator: string) => {
    const slug = slugOf()
    const r = await w.call(maker.key, 'POST', '/v1/brains', { slug, purpose: 'Private.', firstCurator })
    assert.equal(r.status, 201, r.text)
    return { slug, pending: (r.body.brain as { pendingCuratorEmail: string | null }).pendingCuratorEmail }
  }
  const give = async (slug: string, email: string, role = 'curator') => {
    const r = await w.call(maker.key, 'POST', `/v1/brains/${slug}/invitations`, { people: [{ email, role }] })
    assert.equal(r.status, 201, r.text)
    return (r.body.invited as Array<Record<string, unknown>>)[0]
  }
  const roleIn = async (slug: string, id: string) =>
    (
      await w.db.one(
        'SELECT m.role FROM memberships m JOIN brains b ON b.id = m.brain_id WHERE b.slug = $1 AND m.account_id = $2',
        [slug, id],
      )
    )?.role ?? null
  const open = async (email: string) =>
    w.db.query('SELECT id FROM invitations WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL', [
      email,
    ])
  const tokenOf = (link: unknown) => String(link).split('token=')[1] as string
  // The link as an administrator hands it: sent again from People.
  const linkFor = async (email: string) => {
    const [i] = await open(email)
    w.advance(61_000)
    const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/invitations/${i?.id}/resend`)
    assert.equal(r.status, 200, r.text)
    return tokenOf((r.body.invitation as { link: string }).link)
  }
  const invite = async (by: { id: string }, email: string, o: Record<string, unknown> = {}) =>
    w.callWeb(await w.web(by.id), 'POST', '/v1/invitations', { emails: [email], ...o })
  const accept = (token: string) =>
    w.raw('POST', '/v1/invitations/accept', {
      headers: WEB,
      body: { token, name: 'Newcomer', password: 'yet another long password' },
    })
  const join = async (p: { id: string }, token: string) =>
    w.callWeb(await w.web(p.id), 'POST', '/v1/invitations/join', { token })
  const look = async (token: string) =>
    (await w.raw('POST', '/v1/invitations/look', { body: { token } })).body.invitation as {
      hasAccount: boolean
    }
  const confirm = async (p: { id: string }, email: string, by: { id: string } = admin) =>
    w.callWeb(await w.web(by.id), 'POST', `/v1/admin/accounts/${p.id}/email/confirm`, { email })
  const free = async (p: { id: string }, email: string, by: { id: string } = admin) =>
    w.callWeb(await w.web(by.id), 'POST', `/v1/admin/accounts/${p.id}/email/free`, { email })
  const confirmed = async (p: { id: string }) =>
    ((await w.callWeb(await w.web(p.id), 'GET', '/v1/me')).body.account as { emailConfirmed: boolean })
      .emailConfirmed
  const signIn = async (email: string) =>
    (await w.raw('POST', '/v1/auth/login', { headers: WEB, body: { email, password: PW } })).status

  describe('gives no right, before or after', () => {
    it('a brain that waits for that email, and the service asks again: it stays an invitation', async () => {
      const { slug, pending } = await make('cfo@example.com')
      assert.equal(pending, 'cfo@example.com')
      const m = await taker('Mal', 'cfo@example.com')
      assert.equal(await signIn('cfo@example.com'), 200, 'it does sign them in')
      // What the service had before anybody took it, word for word: rsc-factory knows this answer.
      assert.deepEqual(await give(slug, 'cfo@example.com'), { email: 'cfo@example.com', status: 'already' })
      assert.equal(await roleIn(slug, m.id), null)
      const web = await w.web(m.id)
      assert.equal((await w.callWeb(web, 'GET', `/v1/brains/${slug}`)).status, 404)
      assert.equal((await open('cfo@example.com')).length, 1)
    })

    it('taken in advance: the first curator is a pending one, and a new member an invited one', async () => {
      const m = await taker('Mia', 'ceo@example.com')
      const { slug, pending } = await make('CEO@example.com')
      assert.equal(pending, 'ceo@example.com')
      assert.equal(await roleIn(slug, m.id), null)
      await taker('Moe', 'cto@example.com')
      assert.deepEqual(await give(slug, 'cto@example.com', 'reader'), {
        email: 'cto@example.com',
        status: 'invited',
      })
      assert.deepEqual(await give(slug, 'cto@example.com', 'reader'), {
        email: 'cto@example.com',
        status: 'already',
      })
      // Higher: the invitation rises, the person does not.
      assert.equal((await give(slug, 'cto@example.com', 'curator'))?.status, 'raised')
    })

    // An administrator's own counts as theirs, so what is given to it is theirs; but nobody said that it is not of another.
    it('an administrator with the email a brain waits for: the brain goes on waiting for its first curator', async () => {
      const { slug } = await make('waited.for@example.com')
      const token = await linkFor('waited.for@example.com')
      const pending = async () =>
        (await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug]))?.e
      const boss = await person('Moa', { isAdmin: true })
      assert.equal((await change(boss, 'waited.for@example.com')).status, 200)
      assert.equal((await give(slug, 'waited.for@example.com'))?.status, 'added')
      assert.equal(await roleIn(slug, boss.id), 'curator')
      assert.equal(await pending(), 'waited.for@example.com')
      assert.equal((await change(boss, boss.email)).status, 200)
      const r = await accept(token)
      assert.equal(await roleIn(slug, (r.body.account as { id: string }).id), 'curator', r.text)
      assert.equal(await pending(), null)
    })

    it('one that a curator just left, whoever takes it next', async () => {
      const vera = await person('Vera')
      const { slug, pending } = await make(vera.email)
      assert.equal(pending, null)
      assert.equal((await change(vera, 'vera.new@example.com')).status, 200)
      const m = await taker('Max', vera.email)
      assert.equal((await give(slug, vera.email))?.status, 'invited')
      assert.equal(await roleIn(slug, m.id), null)
      assert.equal(await roleIn(slug, vera.id), 'curator', 'what she had is hers')
    })

    it('a curator who names it is told what they are told of an email nobody has', async () => {
      const cara = await person('Cara')
      const { slug } = await make(cara.email)
      const m = await taker('Meg', 'boss@example.com')
      const web = await w.web(cara.id)
      const add = (account: string) =>
        w.callWeb(web, 'POST', `/v1/brains/${slug}/members`, { account, role: 'reader' })
      const [theirs, nobodys] = [await add('boss@example.com'), await add('nobody.at.all@example.com')]
      assert.deepEqual([theirs.status, theirs.body], [nobodys.status, nobodys.body])
      assert.equal(await roleIn(slug, m.id), null)
      // The list of the brain says that it is not confirmed, so that nobody takes them for who has it.
      assert.equal((await add(m.id)).status, 201)
      const listed = async (by: string) =>
        (
          (await w.callWeb(by, 'GET', `/v1/brains/${slug}/members`)).body.members as Array<
            Record<string, unknown>
          >
        ).map((x) => [x.name, x.email, x.emailConfirmed])
      assert.deepEqual(await listed(web), [
        ['Cara', cara.email, true],
        ['Maker', null, null],
        ['Meg', 'boss@example.com', false],
      ])
      assert.deepEqual(
        (await listed(await w.web(m.id))).map((x) => x[2]),
        [null, null, null],
      )
      await w.callWeb(web, 'DELETE', `/v1/brains/${slug}/members/${m.id}`)
      // By PUT too, and invited, when curators may: an invitation as any other.
      const put = await w.callWeb(web, 'PUT', `/v1/brains/${slug}/members/boss@example.com`, {
        role: 'reader',
      })
      assert.equal(put.status, 400, put.text)
      await w.db.query('UPDATE installation SET curators_invite = true WHERE id = 1')
      const r = await invite(cara, 'boss@example.com', { brains: [{ slug, role: 'reader' }] })
      assert.equal(r.status, 201, r.text)
      assert.equal(await roleIn(slug, m.id), null)
      // Whoever adds the person themselves, from the list of people, adds them: that is no email.
      assert.equal((await add(m.id)).status, 201)
    })

    it('a service that asks what that person may read, or writes in their name, finds nobody', async () => {
      const vic = await person('Vic')
      const { slug } = await make(vic.email)
      const ask = async (p: string) =>
        (await w.call(maker.key, 'POST', '/v1/access', { person: p, brains: [slug] })).body
      assert.deepEqual(await ask(vic.email), {
        person: { found: true },
        brains: [{ slug, serviceRole: 'contributor', personRole: 'curator' }],
      })
      const relay = (onBehalf: string) =>
        w.call(maker.key, 'POST', `/v1/brains/${slug}/corrections/relay`, {
          title: 'It is blue',
          content: 'Not red: blue.',
          onBehalf,
          refs: ['https://example.com/blue'],
        })
      const hers = await relay(vic.email)
      assert.equal(hers.status, 201, hers.text)
      await change(vic, 'chair@example.com')
      const nobody = {
        person: { found: false },
        brains: [{ slug, serviceRole: 'contributor', personRole: null }],
      }
      assert.deepEqual(await ask('chair@example.com'), nobody)
      assert.deepEqual(await ask(vic.id), {
        person: { found: true },
        brains: [{ slug, serviceRole: 'contributor', personRole: 'curator' }],
      })
      const [theirs, nobodys] = [await relay('chair@example.com'), await relay('nobody.here@example.com')]
      assert.deepEqual([theirs.status, theirs.body.error?.code], [nobodys.status, nobodys.body.error?.code])
      assert.ok(theirs.status >= 400, theirs.text)
      const short = await w.call(maker.key, 'POST', '/v1/keys/short', {
        writeBrain: slug,
        ref: 'run 1',
        ttlMinutes: 5,
        onBehalf: 'chair@example.com',
      })
      assert.equal(short.status, 400, short.text)
      // Confirmed, it is theirs for that too.
      assert.equal((await confirm(vic, 'chair@example.com')).status, 200)
      assert.deepEqual(await ask('chair@example.com'), {
        person: { found: true },
        brains: [{ slug, serviceRole: 'contributor', personRole: 'curator' }],
      })
    })

    it('the change and the grant at the same instant, whichever goes first', async () => {
      const { slug } = await make(admin.email)
      for (const first of ['change', 'grant'] as const) {
        const email = `${first}.first@example.com`
        const m = await person(`Race${first}`)
        const [web, wait] = [await w.web(m.id), [] as Array<Promise<unknown>>]
        const go = {
          change: () => w.callWeb(web, 'POST', '/v1/me/email', { current: PW, email }),
          grant: () => give(slug, email),
        }
        await w.db.tx(async (db) => {
          await db.query(INVITATION_LOCK, [email])
          for (const [i, what] of (first === 'change'
            ? ['change', 'grant']
            : ['grant', 'change']
          ).entries()) {
            const coming = outside(go[what as 'change' | 'grant'])
            wait.push(coming)
            assert.equal(await waitsFor(db, coming, i + 1), true)
          }
        })
        await Promise.all(wait)
        assert.equal(await emailOf(m.id), email)
        assert.equal(await roleIn(slug, m.id), null, first)
        assert.equal((await open(email)).length, 1)
      }
    })
  })

  describe('with none confirmed before, becomes theirs with the link of an invitation sent to it', () => {
    it('being signed in with it accepts nothing; the link does, and gives what it says to that same account', async () => {
      const m = await taker('Nia', 'nia.true@example.com')
      await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [m.id])
      const { slug } = await make('nia.true@example.com')
      const token = await linkFor('nia.true@example.com')
      await w.callWeb(await w.web(m.id), 'GET', '/v1/me')
      assert.equal(await roleIn(slug, m.id), null)
      assert.equal(await confirmed(m), false)
      assert.equal((await look(token)).hasAccount, true)
      const r = await join(m, token)
      assert.equal(r.status, 200, r.text)
      assert.deepEqual(r.body, {
        account: { id: m.id, name: 'Nia', email: 'nia.true@example.com', isAdmin: false },
        brains: [{ slug, name: slug, role: 'curator' }],
        notGiven: null,
      })
      assert.equal(await roleIn(slug, m.id), 'curator')
      assert.equal(await confirmed(m), true)
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug])
      assert.equal(b?.e, null, 'it waits for nobody now')
      assert.equal((await join(m, token)).body.error?.code, 'invitation_invalid', 'it works once')
      // From now on it is as any person's.
      const other = await make('nia.true@example.com')
      assert.deepEqual([other.pending, await roleIn(other.slug, m.id)], [null, 'curator'])
      const lines = await w.db.query(
        "SELECT action FROM audit WHERE actor_id = $1 AND action IN ('invitation.accept', 'auth.email_confirm', 'member.join') ORDER BY id",
        [m.id],
      )
      assert.deepEqual(
        lines.map((l) => l.action),
        ['auth.email_confirm', 'member.join', 'invitation.accept'],
      )
    })

    it('never lowers a role they have, and gives the rights it carries', async () => {
      const p = await person('Rae')
      const { slug } = await make(p.email)
      assert.equal((await change(p, 'rae.new@example.com')).status, 200)
      const r = await invite(admin, 'rae.new@example.com', {
        brains: [{ slug, role: 'reader' }],
        canCreateBrains: true,
      })
      const token = tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
      const got = await join(p, token)
      assert.deepEqual((got.body.brains as Array<{ role: string }>)[0]?.role, 'curator', got.text)
      assert.equal(await roleIn(slug, p.id), 'curator')
      const a = await w.db.one('SELECT is_admin, can_create_brains FROM accounts WHERE id = $1', [p.id])
      assert.deepEqual(a, { is_admin: false, can_create_brains: true })
    })

    it('the link is of nobody else: another account does not accept it, nor a key', async () => {
      const m = await taker('Ona', 'ona.true@example.com')
      const { slug } = await make('ona.true@example.com')
      const token = await linkFor('ona.true@example.com')
      const other = await person('Pol')
      const r = await join(other, token)
      assert.deepEqual([r.status, r.body.error?.code], [409, 'invitation_for_another'], r.text)
      assert.equal(await roleIn(slug, other.id), null)
      const byKey = await w.call(m.key, 'POST', '/v1/invitations/join', { token })
      assert.deepEqual([byKey.status, byKey.body.error?.code], [403, 'web_only'], byKey.text)
      const forged = await w.callWeb(
        await w.web(m.id),
        'POST',
        '/v1/invitations/join',
        { token },
        { csrf: false },
      )
      assert.equal(forged.status, 403)
      assert.equal(await confirmed(m), false)
    })

    it('nobody confirms their own email with an invitation of their own', async () => {
      await w.db.query('UPDATE installation SET curators_invite = true WHERE id = 1')
      const m = await person('Ivo')
      const { slug } = await make(m.email)
      // Invited first by themselves, and taken after.
      const before = await invite(m, 'chief@example.com', { brains: [{ slug, role: 'reader' }] })
      const token = tokenOf((before.body.invitations as Array<{ link: string }>)[0]?.link)
      assert.equal((await change(m, 'chief@example.com')).status, 200)
      const r = await join(m, token)
      assert.deepEqual([r.status, r.body.error?.code], [409, 'invitation_own'], r.text)
      assert.equal(await confirmed(m), false)
      // Nor invited once it is theirs.
      const now = await invite(m, 'chief@example.com', { brains: [{ slug, role: 'reader' }] })
      assert.equal(now.status, 409, now.text)
      // Whoever else sends it again gives a link that is accepted, and an administrator confirms the email.
      const again = await linkFor('chief@example.com')
      assert.equal((await join(m, again)).status, 200)
      assert.equal(await confirmed(m), false)
    })
  })

  // Whoever got into an account could make their own email count, with an invitation of a friend or one that an
  // administrator had sent to it before, for a newcomer.
  describe('an invitation gives what it says, and does not replace an email confirmed before', () => {
    const row = (p: { id: string }) =>
      w.db.one('SELECT email, confirmed_email AS last FROM accounts WHERE id = $1', [p.id])
    const last = (p: { id: string }) =>
      w.db.one('SELECT confirmed_email AS last, email_unsure AS unsure FROM accounts WHERE id = $1', [p.id])
    it('whoever is in doubt is still, when an email that was taken off them is confirmed for another', async () => {
      const p = await person('Dub')
      await w.db.query(
        "UPDATE accounts SET confirmed_email = NULL, email_unsure = true, emails_off = '{taken@example.com}' WHERE id = $1",
        [p.id],
      )
      await createAccount(w.db, w.clock, { kind: 'person', name: 'Tak', email: 'taken@example.com' })
      assert.equal((await last(p))?.unsure, true)
      const row = await w.db.one('SELECT emails_off FROM accounts WHERE id = $1', [p.id])
      assert.deepEqual(row?.emails_off, [])
    })
    const wordsOf = async (p: { id: string }) =>
      (await w.db.query("SELECT 1 FROM audit WHERE actor_id = $1 AND action = 'auth.email_confirm'", [p.id]))
        .length
    const curates = async (name: string) => {
      const c = await person(name)
      return { ...c, slug: (await make(c.email)).slug }
    }
    const linkBy = async (by: { id: string }, email: string, slug: string, role = 'reader') => {
      const r = await invite(by, email, { brains: [{ slug, role }] })
      assert.equal(r.status, 201, r.text)
      return tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
    }
    const recovers = async (p: { id: string }) => {
      const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${p.id}/reset-link`)
      assert.equal(r.status, 201, r.text)
      return (r.body.recovery as { email: string } | null)?.email ?? null
    }
    before(() => w.db.query('UPDATE installation SET curators_invite = true WHERE id = 1'))

    it('of a curator: they join, the one before stays the one to go back to, and an administrator can confirm', async () => {
      const [vic, c] = [await person('Vic'), await curates('Acc')]
      assert.equal((await change(vic, 'vic.moved@example.com')).status, 200)
      const r = await join(vic, await linkBy(c, 'vic.moved@example.com', c.slug))
      assert.equal(r.status, 200, r.text)
      assert.equal(await roleIn(c.slug, vic.id), 'reader')
      assert.deepEqual(await row(vic), { email: 'vic.moved@example.com', last: vic.email })
      assert.deepEqual([await confirmed(vic), await wordsOf(vic)], [false, 0])
      assert.equal(await recovers(vic), vic.email, 'the owner gets it back')
      assert.equal((await confirm(vic, 'vic.moved@example.com')).status, 200)
      assert.deepEqual([await confirmed(vic), await recovers(vic)], [true, null])
    })

    it('of a service, the same; and the brain that waited for them as its curator waits no longer', async () => {
      const vic = await taker('Sev', 'sev.moved@example.com')
      const { slug } = await make('sev.moved@example.com')
      const token = 'a link of the service'
      await w.db.query('UPDATE invitations SET token_hash = $2 WHERE email = $1', [
        'sev.moved@example.com',
        hashSecret(token),
      ])
      const r = await join(vic, token)
      assert.equal(r.status, 200, r.text)
      assert.equal(await roleIn(slug, vic.id), 'curator')
      assert.equal(await confirmed(vic), false)
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug])
      assert.equal(b?.e, null)
    })

    it('sent by somebody who administered then and does not when it is accepted', async () => {
      const [vic, ex] = [await taker('Exv', 'exv.moved@example.com'), await curates('Exa')]
      await w.db.query('UPDATE accounts SET is_admin = true WHERE id = $1', [ex.id])
      const token = await linkBy(ex, 'exv.moved@example.com', ex.slug)
      await w.db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [ex.id])
      assert.equal((await join(vic, token)).status, 200)
      assert.equal(await confirmed(vic), false)
    })

    it('of an administrator, the same: only the button in People replaces the one before', async () => {
      const vic = await person('Adv')
      // Sent to that mailbox before it was on the account.
      const r = await invite(admin, 'adv.moved@example.com')
      const token = tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
      assert.equal((await change(vic, 'adv.moved@example.com')).status, 200)
      assert.equal((await join(vic, token)).status, 200)
      assert.deepEqual(await row(vic), { email: 'adv.moved@example.com', last: vic.email })
      assert.deepEqual([await confirmed(vic), await wordsOf(vic)], [false, 0])
      assert.equal(await recovers(vic), vic.email, 'the owner gets it back')
      assert.equal((await confirm(vic, 'adv.moved@example.com')).status, 200)
      assert.deepEqual([await confirmed(vic), await recovers(vic)], [true, null])
    })

    it('with none confirmed before, joining confirms it, whoever sent it', async () => {
      const c = await curates('Nun')
      const none = await taker('Nob', 'nob.moved@example.com')
      await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [none.id])
      assert.equal((await join(none, await linkBy(c, 'nob.moved@example.com', c.slug))).status, 200)
      assert.deepEqual([await confirmed(none), await wordsOf(none)], [true, 1])
    })

    it('nor in two steps: the email of the owner given first to another account of theirs', async () => {
      const [vic, c] = [await person('Two'), await curates('Tac')]
      assert.equal((await change(vic, 'two.thief@example.com')).status, 200)
      assert.equal((await accept(await linkBy(c, vic.email, c.slug))).status, 201)
      assert.equal((await join(vic, await linkBy(c, 'two.thief@example.com', c.slug))).status, 200)
      assert.equal(await confirmed(vic), false)
      assert.equal(await recovers(vic), `${vic.id}@no-email.invalid`, 'the thief does not keep it')
    })

    it('nor by joining: the second account had none confirmed', async () => {
      const [vic, c, second] = [await person('Tri'), await curates('Tuc'), await person('Tre')]
      assert.equal((await change(vic, 'tri.thief@example.com')).status, 200)
      assert.equal((await change(second, vic.email)).status, 200)
      await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [second.id])
      assert.equal((await join(second, await linkBy(c, vic.email, c.slug))).status, 200)
      assert.equal(await confirmed(second), true)
      assert.equal((await join(vic, await linkBy(c, 'tri.thief@example.com', c.slug))).status, 200)
      assert.equal(await confirmed(vic), false)
    })

    // On the word of an administrator too: they did not say whose the other account is.
    for (const [how, name] of [
      ['they invite somebody to it', 'qua'],
      ['they confirm it on another account', 'quo'],
    ] as const)
      it(`nor when an administrator gives the email of the owner to another: ${how}`, async () => {
        const [vic, c] = [await person('Qua'), await curates('Quc')]
        assert.equal((await change(vic, `${name}.thief@example.com`)).status, 200)
        if (name === 'qua') {
          const r = await invite(admin, vic.email)
          const token = tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
          assert.equal((await accept(token)).status, 201)
        } else {
          const second = await person('Qui')
          assert.equal((await change(second, vic.email)).status, 200)
          assert.equal((await confirm(second, vic.email)).status, 200)
        }
        assert.deepEqual(await last(vic), { last: null, unsure: true })
        assert.equal((await join(vic, await linkBy(c, `${name}.thief@example.com`, c.slug))).status, 200)
        assert.equal(await confirmed(vic), false)
        assert.equal(await recovers(vic), `${vic.id}@no-email.invalid`, 'the thief does not keep it')
      })

    it('whoever joins as a curator does not end the wait of the brain for somebody else', async () => {
      const { slug } = await make('the.first@example.com')
      const vic = await taker('Pen', 'pen.moved@example.com')
      const r = await invite(admin, 'pen.moved@example.com', { brains: [{ slug, role: 'curator' }] })
      assert.equal(r.status, 201, r.text)
      const token = tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
      assert.equal((await join(vic, token)).status, 200)
      assert.equal(await roleIn(slug, vic.id), 'curator')
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug])
      assert.equal(b?.e, 'the.first@example.com')
    })
  })

  describe('accepting with an account', () => {
    const isAdmin = async (p: { id: string }) =>
      (await w.db.one('SELECT is_admin FROM accounts WHERE id = $1', [p.id]))?.is_admin
    const linkTo = async (email: string, o: Record<string, unknown> = {}) => {
      const r = await invite(admin, email, o)
      assert.equal(r.status, 201, r.text)
      return tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
    }
    const toldOf = async (name: string) =>
      (
        await w.db.query('SELECT account_id FROM notices WHERE text LIKE $1', [
          `${name} joined as an administrator%`,
        ])
      ).map((x) => x.account_id)

    it('gives the administration it carries, and the other administrators are told', async () => {
      const [m, other] = [await taker('Jo', 'jo.true@example.com'), await person('Oth', { isAdmin: true })]
      const r = await join(m, await linkTo(m.email, { isAdmin: true }))
      assert.equal(r.status, 200, r.text)
      assert.equal((r.body.account as { isAdmin: boolean }).isAdmin, true)
      assert.equal(await isAdmin(m), true)
      assert.ok((await toldOf('Jo')).includes(other.id))
    })
    it('takes it from nobody who has it, and who has it already is not told of as new', async () => {
      for (const [name, gives] of [
        ['Bosco', false],
        ['Bruna', true],
      ] as const) {
        const b = await person(name, { isAdmin: true })
        const email = `${name.toLowerCase()}.true@example.com`
        const token = await linkTo(email, { isAdmin: gives })
        assert.equal((await change(b, email)).status, 200)
        const r = await join(b, token)
        assert.equal(r.status, 200, r.text)
        assert.equal(await isAdmin(b), true)
        assert.deepEqual(await toldOf(name), [])
      }
    })
    it('a new person has a name with nothing hidden in it', async () => {
      const token = await linkTo('hidden.name@example.com')
      const r = await w.raw('POST', '/v1/invitations/accept', {
        headers: WEB,
        body: { token, name: 'A\u200bda', password: 'yet another long password' },
      })
      assert.equal(r.status, 400, r.text)
      assert.equal((await accept(token)).status, 201)
    })
    it('nobody invites the email they put on themselves, also with no invitation open', async () => {
      await w.db.query('UPDATE installation SET curators_invite = true WHERE id = 1')
      const c = await person('Cur')
      const { slug } = await make(c.email)
      assert.equal((await change(c, 'cur.chief@example.com')).status, 200)
      const r = await invite(c, 'cur.chief@example.com', { brains: [{ slug, role: 'reader' }] })
      assert.deepEqual([r.status, r.body.error?.code], [409, 'email_taken'], r.text)
    })
  })

  describe('becomes theirs when an administrator confirms it', () => {
    it('one that changed while the administrator waited is not the one that is confirmed', async () => {
      const m = await taker('Rac', 'seen@example.com')
      const web = await w.web(admin.id)
      let coming: ReturnType<World['callWeb']> | undefined
      await w.db.tx(async (db) => {
        await db.query(INVITATION_LOCK, ['seen@example.com'])
        coming = outside(() =>
          w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/email/confirm`, { email: 'seen@example.com' }),
        )
        assert.equal(await waitsFor(db, coming), true)
        await db.query("UPDATE accounts SET email = 'unseen@example.com' WHERE id = $1", [m.id])
      })
      const r = await coming
      assert.deepEqual([r?.status, r?.body.error?.code], [409, 'email_changed'], r?.text)
      assert.equal(await confirmed(m), false)
    })
    it('in People, with the email on screen: what is given after is theirs, what waited goes on waiting', async () => {
      const { slug: waits } = await make('zed.true@example.com')
      const m = await taker('Zed', 'zed.true@example.com')
      const seen = async (by: { id: string }) =>
        (
          (await w.callWeb(await w.web(by.id), 'GET', '/v1/people')).body.people as Array<{
            id: string
            email: string | null
            emailConfirmed: boolean | null
          }>
        ).find((x) => x.id === m.id)
      assert.equal((await seen(admin))?.emailConfirmed, false)
      const other = await confirm(m, 'not.this@example.com')
      assert.deepEqual([other.status, other.body.error?.code], [409, 'email_changed'], other.text)
      const cur = await person('Nob')
      assert.equal((await confirm(m, 'zed.true@example.com', cur)).status, 403)
      assert.equal((await confirm(m, 'zed.true@example.com', m)).status, 403)
      const byKey = await w.call(admin.key, 'POST', `/v1/admin/accounts/${m.id}/email/confirm`, {
        email: 'zed.true@example.com',
      })
      assert.equal(byKey.status, 403)
      const r = await confirm(m, 'zed.true@example.com')
      assert.deepEqual(
        [r.status, r.body],
        [200, { account: { id: m.id, email: 'zed.true@example.com', emailConfirmed: true } }],
        r.text,
      )
      assert.equal((await seen(admin))?.emailConfirmed, true)
      assert.equal(await roleIn(waits, m.id), null, 'confirming gives no brain by itself')
      assert.deepEqual(await give(waits, 'zed.true@example.com'), {
        email: 'zed.true@example.com',
        status: 'added',
      })
      assert.equal(await roleIn(waits, m.id), 'curator')
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [waits])
      assert.equal(b?.e, null, 'the brain waits for nobody now')
      // Its link still opens it, for whoever is signed in with that email.
      assert.equal((await join(m, await linkFor('zed.true@example.com'))).status, 200)
    })

    it('the new one of an administrator counts, and People says that another can confirm it', async () => {
      const [boss, plain, cur] = [
        await person('Abe', { isAdmin: true }),
        await person('Abi'),
        await person('Abo'),
      ]
      const { slug } = await make(cur.email)
      await w.member(slug, boss.id, 'reader')
      const toConfirm = async (p: { id: string }, by: { id: string } = admin) => {
        const r = await w.callWeb(await w.web(by.id), 'GET', '/v1/people')
        const people = r.body.people as Array<{ id: string; emailToConfirm: boolean | null }>
        return people.find((x) => x.id === p.id)?.emailToConfirm
      }
      assert.deepEqual([await toConfirm(boss), await toConfirm(plain)], [false, false])
      const next = 'abe.moved@example.com'
      await change(boss, next)
      await change(plain, 'abi.moved@example.com')
      assert.deepEqual(
        [await toConfirm(boss), await toConfirm(plain)],
        [true, false],
        'emailConfirmed says it',
      )
      assert.equal(await toConfirm(boss, cur), null, 'a curator decides nothing of it')
      assert.equal((await confirm(boss, next, boss)).status, 400, 'nobody their own')
      assert.equal((await free(boss, next)).body.error?.code, 'email_confirmed')
      assert.equal((await confirm(boss, next)).status, 200)
      assert.equal(await toConfirm(boss), false)
      const link = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${boss.id}/reset-link`)
      assert.equal(link.body.recovery, null, 'a link for a new password leaves it')
    })

    it('an administrator has theirs confirmed at once, while they are one', async () => {
      const eve = await person('Eve', { isAdmin: true })
      const r = await change(eve, 'eve.new@example.com')
      assert.deepEqual([r.status, r.body.confirmed], [200, true], r.text)
      const { slug, pending } = await make('eve.new@example.com')
      assert.deepEqual([pending, await roleIn(slug, eve.id)], [null, 'curator'])
      // It was so because they administered. Out of the administration, it is one they put on themselves.
      const out = await w.callWeb(await w.web(admin.id), 'PATCH', `/v1/admin/accounts/${eve.id}`, {
        isAdmin: false,
      })
      assert.equal(out.status, 200, out.text)
      assert.equal(await confirmed(eve), false)
      const later = await make('eve.new@example.com')
      assert.deepEqual([later.pending, await roleIn(later.slug, eve.id)], ['eve.new@example.com', null])
      // Nor do they confirm their own for later while they are one.
      const fay = await person('Fay', { isAdmin: true })
      await change(fay, 'fay.new@example.com')
      assert.equal((await confirm(fay, 'fay.new@example.com', fay)).status, 400)
    })

    it('whoever goes back to the email that was theirs has it confirmed, unless it became another person’s', async () => {
      const p = await person('Gil')
      const old = p.email
      assert.equal((await change(p, 'gil.new@example.com')).body.confirmed, false)
      const back = await change(p, old)
      assert.deepEqual([back.status, back.body.confirmed], [200, true], back.text)
      // Somebody else accepted an invitation to it meanwhile, and left it later: it is no longer his.
      await change(p, 'gil.new@example.com')
      const i = await invite(admin, old)
      const joined = await accept(tokenOf((i.body.invitations as Array<{ link: string }>)[0]?.link))
      assert.equal(joined.status, 201, joined.text)
      const heir = (joined.body.account as { id: string }).id
      assert.equal(await confirmed({ id: heir }), true)
      await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [heir, hash])
      assert.equal((await change({ id: heir }, 'heir@example.com')).status, 200)
      const again = await change(p, old)
      assert.deepEqual([again.status, again.body.confirmed], [200, false], again.text)
    })
  })

  describe('does not keep its true owner out for ever', () => {
    it('the link says what to do, an administrator frees the email, and then the same link works', async () => {
      const m = await person('Sly')
      const old = m.email
      await change(m, 'true.owner@example.com')
      const { slug } = await make('true.owner@example.com')
      const token = await linkFor('true.owner@example.com')
      const no = await accept(token)
      assert.deepEqual([no.status, no.body.error?.code], [409, 'email_taken'], no.text)
      assert.match(String(no.body.error?.howToProceed), /administrator/)
      const r = await free(m, 'true.owner@example.com')
      assert.deepEqual(
        [r.status, r.body],
        [200, { account: { id: m.id, email: old, emailConfirmed: true } }],
        r.text,
      )
      assert.deepEqual([await signIn(old), await signIn('true.owner@example.com')], [200, 401])
      assert.equal((await look(token)).hasAccount, false)
      const yes = await accept(token)
      assert.equal(yes.status, 201, yes.text)
      assert.equal(await roleIn(slug, (yes.body.account as { id: string }).id), 'curator')
      assert.equal(await roleIn(slug, m.id), null)
      // Whoever had it is told, where they read it.
      const told = await w.db.one(
        "SELECT text FROM notices WHERE account_id = $1 AND kind = 'account.email'",
        [m.id],
      )
      assert.match(String(told?.text), new RegExp(old))
    })

    it('the owner who asks for a new password for it gets an account with none of the keys of whoever had it', async () => {
      const m = await taker('Tom', 'tom.owner@example.com')
      const app = await w.app(m.id, [])
      const { slug } = await make('tom.owner@example.com')
      const token = await linkFor('tom.owner@example.com')
      const reset = await newReset(w.db, m.id, null, w.clock())
      const r = await w.raw('POST', '/v1/auth/reset/confirm', {
        body: { token: reset, password: 'the owner picks another one' },
      })
      assert.equal(r.status, 200, r.text)
      assert.equal((await join(m, token)).status, 200)
      for (const key of [m.key, app]) {
        const read = await w.call(key, 'GET', `/v1/brains/${slug}`)
        assert.equal(read.status, 401, read.text)
      }
      // Joining does not confirm it. Once an administrator does, a new password leaves the keys as they are, as always.
      assert.equal(await confirmed(m), false)
      assert.equal((await confirm(m, m.email)).status, 200)
      const key = await w.token(m.id)
      const again = await newReset(w.db, m.id, null, w.clock())
      await w.raw('POST', '/v1/auth/reset/confirm', {
        body: { token: again, password: 'and one more after' },
      })
      assert.equal((await w.call(key, 'GET', `/v1/brains/${slug}`)).status, 200)
    })

    it('the link sent to it opens nothing once it is taken off; the one of the administration goes on', async () => {
      const m = await taker('Lin', 'lin.owner@example.com')
      const look = async (token: string) =>
        (await w.raw('POST', '/v1/auth/reset/look', { headers: WEB, body: { token } })).status
      // Made first, or it would end the other.
      const byAdmin = await newReset(w.db, m.id, admin.id, w.clock())
      const sent = await newReset(w.db, m.id, null, w.clock())
      assert.deepEqual([await look(sent), await look(byAdmin)], [200, 200])
      assert.equal((await free(m, m.email)).status, 200)
      const r = await w.raw('POST', '/v1/auth/reset/confirm', {
        headers: WEB,
        body: { token: sent, password: 'whoever reads that mailbox' },
      })
      assert.equal(r.status, 400, r.text)
      assert.equal(await look(byAdmin), 200)
    })

    it('taken off somebody with no email confirmed, it does not become theirs for later', async () => {
      const m = await taker('Fre', 'fre.owner@example.com')
      await w.db.query('UPDATE accounts SET confirmed_email = NULL WHERE id = $1', [m.id])
      assert.equal((await free(m, m.email)).status, 200)
      const web = await w.web(admin.id)
      await w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/email/allow`, { email: m.email })
      const again = await change(m, m.email)
      assert.deepEqual([again.status, again.body.confirmed], [200, false], again.text)
    })

    it('a curator is not told which emails were taken off a member', async () => {
      const cur = await person('Kur')
      const { slug } = await make(cur.email)
      const m = await taker('Tak', 'tak.owner@example.com')
      await w.member(slug, m.id, 'reader')
      assert.equal((await free(m, m.email)).status, 200)
      const seen = async (by: { id: string }) =>
        (
          (await w.callWeb(await w.web(by.id), 'GET', '/v1/people')).body.people as Array<{
            id: string
            emailsTakenOff: string[] | null
          }>
        ).find((x) => x.id === m.id)?.emailsTakenOff
      assert.deepEqual([await seen(admin), await seen(cur)], [[m.email], null])
    })

    it('an administrator deactivated with it is in nobody’s way, and the page says nothing of them', async () => {
      const e = await person('Exa', { isAdmin: true })
      assert.equal((await change(e, 'exa.owner@example.com')).status, 200)
      const web = await w.web(admin.id)
      assert.equal((await w.callWeb(web, 'POST', `/v1/admin/accounts/${e.id}/remove`, {})).status, 200)
      const i = await invite(admin, 'exa.owner@example.com')
      assert.equal(i.status, 201, i.text)
      const token = tokenOf((i.body.invitations as Array<{ link: string }>)[0]?.link)
      const page = (await w.raw('POST', '/v1/invitations/look', { body: { token } })).body
        .invitation as Record<string, unknown>
      assert.deepEqual([page.hasAccount, page.accountOff], [false, false])
      assert.equal((await accept(token)).status, 201)
    })

    it('with the email they had before taken too, they keep one to sign in with that is nobody’s', async () => {
      const [a, b] = [await person('Uma'), await person('Val')]
      const [ea, eb] = [a.email, b.email]
      await change(a, 'uma.new@example.com')
      await change(b, ea)
      const r = await free(a, 'uma.new@example.com')
      const now = String((r.body.account as { email: string }).email)
      assert.deepEqual([r.status, now], [200, `${a.id}@no-email.invalid`], r.text)
      assert.equal(await signIn(now), 200)
      assert.equal(await confirmed(a), false)
      // Nobody's: it is neither confirmed, nor invited, nor taken by another.
      assert.equal((await confirm(a, now)).status, 400)
      assert.equal((await invite(admin, now)).status, 400)
      assert.equal((await change(b, now)).status, 400)
      // Val goes back to theirs, and then Uma to hers, which is still hers.
      assert.equal((await free(b, ea)).body.account && (await emailOf(b.id)), eb)
      const back = await change(a, ea)
      assert.deepEqual([back.status, back.body.confirmed], [200, true], back.text)
    })

    it('only an unconfirmed one, the one on screen, and only the administration', async () => {
      const p = await person('Wes')
      const no = await free(p, p.email)
      assert.deepEqual([no.status, no.body.error?.code], [409, 'email_confirmed'], no.text)
      const m = await taker('Xan', 'xan.new@example.com')
      assert.equal((await free(m, 'xan.other@example.com')).body.error?.code, 'email_changed')
      assert.equal((await free(m, 'xan.new@example.com', p)).status, 403)
      assert.equal(await emailOf(m.id), 'xan.new@example.com')
      assert.equal((await free(maker, 'x@example.com')).status, 404)
    })

    it('one deactivated with it is in nobody’s way', async () => {
      const m = await person('Yan')
      const old = m.email
      await change(m, 'yan.true@example.com')
      const web = await w.web(admin.id)
      assert.equal((await w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/remove`, {})).status, 200)
      const { slug } = await make('yan.true@example.com')
      assert.equal((await give(slug, 'yan.true@example.com'))?.status, 'already', 'not account_removed')
      const token = await linkFor('yan.true@example.com')
      assert.equal((await look(token)).hasAccount, false)
      const r = await accept(token)
      assert.equal(r.status, 201, r.text)
      assert.equal(await emailOf(m.id), old)
    })

    it('taken off somebody, that same person does not put it on again, until an administrator lets them', async () => {
      const m = await person('Bea')
      const old = m.email
      const theirs = 'bea.true@example.com'
      assert.equal((await change(m, theirs)).status, 200)
      assert.equal((await free(m, theirs)).status, 200)
      const again = await change(m, 'Bea.True@example.com')
      assert.deepEqual([again.status, again.body.error?.code], [409, 'email_taken_off'], again.text)
      assert.equal(await emailOf(m.id), old)
      // Only that person, and only that email.
      const other = await person('Bo')
      assert.equal((await change(other, theirs)).status, 200)
      assert.equal((await change(other, 'bo.next@example.com')).status, 200)
      assert.equal((await change(m, 'bea.other@example.com')).status, 200)
      // Being out and back changes nothing of it.
      const web = await w.web(admin.id)
      await w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/remove`, {})
      await w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/restore`, {})
      assert.equal((await change(m, theirs)).body.error?.code, 'email_taken_off')
      const seen = async (by: { id: string }) =>
        (
          (await w.callWeb(await w.web(by.id), 'GET', '/v1/people')).body.people as Array<{
            id: string
            emailsTakenOff: string[] | null
          }>
        ).find((x) => x.id === m.id)?.emailsTakenOff
      assert.deepEqual(await seen(admin), [theirs])
      const allow = async (email: unknown, by = admin) =>
        w.callWeb(await w.web(by.id), 'POST', `/v1/admin/accounts/${m.id}/email/allow`, { email })
      assert.equal((await allow(theirs, m)).status, 403)
      assert.equal((await allow('never.taken@example.com')).body.error?.code, 'email_changed')
      const yes = await allow(theirs)
      assert.equal(yes.status, 200, yes.text)
      assert.deepEqual(await seen(admin), [])
      const now = await change(m, theirs)
      assert.deepEqual([now.status, now.body.confirmed], [200, false], now.text)
    })

    it('nor until its owner came in and left it; an administrator is not stopped', async () => {
      const m = await taker('Cid', 'cid.true@example.com')
      assert.equal((await free(m, m.email)).status, 200)
      const r = await invite(admin, m.email)
      const token = tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
      const owner = (await accept(token)).body.account as { id: string }
      await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [owner.id, hash])
      assert.equal((await change(m, m.email)).body.error?.code, 'email_taken')
      assert.equal((await change(owner, 'cid.moved@example.com')).status, 200)
      assert.equal((await change(m, m.email)).status, 200)
      const d = await taker('Dov', 'dov.true@example.com')
      assert.equal((await free(d, d.email)).status, 200)
      await w.db.query('UPDATE accounts SET is_admin = true WHERE id = $1', [d.id])
      const up = await change(d, d.email)
      assert.deepEqual([up.status, up.body.confirmed], [200, true], up.text)
    })
  })

  describe('what waits for an email that was confirmed', () => {
    const waiting = async (email: string, isAdmin = true, by: { id: string } = admin) => {
      const r = await invite(by, email, { isAdmin })
      assert.equal(r.status, 201, r.text)
      return tokenOf((r.body.invitations as Array<{ link: string }>)[0]?.link)
    }
    const deactivate = async (p: { id: string }) => {
      const r = await w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${p.id}/remove`, {})
      assert.equal(r.status, 200, r.text)
      return r.body.invitationsWithdrawn
    }
    const restore = async (p: { id: string }) =>
      w.callWeb(await w.web(admin.id), 'POST', `/v1/admin/accounts/${p.id}/restore`, {})
    const isAdmin = async (p: { id: string }) =>
      (await w.db.one('SELECT is_admin FROM accounts WHERE id = $1', [p.id]))?.is_admin
    const seen = async (id: string, by: { id: string } = admin) =>
      (
        (await w.callWeb(await w.web(by.id), 'GET', '/v1/people')).body.people as Array<{
          id: string
          invitationOpen: boolean
        }>
      ).find((x) => x.id === id)?.invitationOpen

    it('the invitation is still there to see, to send again and to withdraw', async () => {
      const token = await waiting('zoe.boss@example.com')
      const zoe = await taker('Zoe', 'zoe.boss@example.com')
      assert.equal((await confirm(zoe, zoe.email)).status, 200)
      assert.equal(await seen(zoe.id), true)
      const again = await linkFor(zoe.email)
      assert.equal((await join(zoe, token)).body.error?.code, 'invitation_invalid')
      const [i] = await open(zoe.email)
      const gone = await w.callWeb(await w.web(admin.id), 'DELETE', `/v1/invitations/${i?.id}`)
      assert.equal(gone.status, 200, gone.text)
      assert.equal(await seen(zoe.id), false)
      assert.equal((await join(zoe, again)).body.error?.code, 'invitation_invalid')
      assert.equal(await isAdmin(zoe), false)
    })

    it('a curator is not told of one that is not theirs', async () => {
      const cur = await person('Curt')
      const { slug } = await make(cur.email)
      await waiting('yul.boss@example.com')
      const yul = await taker('Yul', 'yul.boss@example.com')
      await w.member(slug, yul.id, 'reader')
      await confirm(yul, yul.email)
      assert.equal(await seen(yul.id), true)
      assert.equal(await seen(yul.id, cur), false)
    })

    it('deactivating them withdraws it: brought back, the old link gives nothing', async () => {
      const { slug } = await make('ziv.boss@example.com')
      const token = await waiting('ziv.boss@example.com')
      const ziv = await taker('Ziv', 'ziv.boss@example.com')
      await confirm(ziv, ziv.email)
      assert.equal(await deactivate(ziv), 1)
      assert.equal((await restore(ziv)).status, 200)
      const r = await join(ziv, token)
      assert.deepEqual([r.status, r.body.error?.code], [400, 'invitation_invalid'], r.text)
      assert.equal(await isAdmin(ziv), false)
      assert.equal(await roleIn(slug, ziv.id), null)
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug])
      assert.equal(b?.e, null, 'nor does the brain wait for them')
    })

    it('also when they had moved to another email since; one somebody else is invited to stays', async () => {
      const token = await waiting('uma.boss@example.com')
      const uma = await taker('Uma', 'uma.boss@example.com')
      await confirm(uma, uma.email)
      const others = await waiting('uma.other@example.com')
      assert.equal((await change(uma, 'uma.other@example.com')).status, 200)
      assert.equal(await deactivate(uma), 1)
      await restore(uma)
      assert.equal((await change(uma, 'uma.boss@example.com')).body.confirmed, true)
      assert.equal((await join(uma, token)).body.error?.code, 'invitation_invalid')
      assert.equal(await isAdmin(uma), false)
      assert.equal((await accept(others)).status, 201, 'its owner comes in with it')
    })

    it('the email that was confirmed changed while the deactivation waited: it does not go on with the old one', async () => {
      const m = await person('Rem')
      const web = await w.web(admin.id)
      let coming: ReturnType<World['callWeb']> | undefined
      await w.db.tx(async (db) => {
        await db.query(INVITATION_LOCK, [m.email])
        coming = outside(() => w.callWeb(web, 'POST', `/v1/admin/accounts/${m.id}/remove`, {}))
        assert.equal(await waitsFor(db, coming), true)
        await db.query('UPDATE accounts SET email = $2, confirmed_email = $2 WHERE id = $1', [
          m.id,
          'rem.moved@example.com',
        ])
      })
      const r = await coming
      assert.deepEqual([r?.status, r?.body.error?.code], [409, 'email_changed'], r?.text)
    })

    // An administrator's own counts as theirs while they are one, but nobody else said that it is.
    it('an administrator who put on the email of somebody else, deactivated: what waits for that person stays', async () => {
      const { slug } = await make('ina.true@example.com')
      const token = await linkFor('ina.true@example.com')
      const boss = await person('Ima', { isAdmin: true })
      const hers = await waiting('ina.other@example.com', false)
      assert.equal((await change(boss, 'ina.true@example.com')).body.confirmed, true)
      const check = async (p: { id: string }) =>
        (await w.callWeb(await w.web(admin.id), 'GET', `/v1/admin/accounts/${p.id}/to-check`)).body.staysOpen
      const [i] = await open('ina.true@example.com')
      assert.deepEqual(
        await check(boss),
        { id: i?.id, email: 'ina.true@example.com' },
        'and it is said before',
      )
      assert.equal(await deactivate(boss), 0)
      const b = await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug])
      assert.equal(b?.e, 'ina.true@example.com', 'the brain goes on waiting')
      const r = await accept(token)
      assert.equal(r.status, 201, r.text)
      assert.equal(await roleIn(slug, (r.body.account as { id: string }).id), 'curator')
      // One confirmed goes with them, and one that nobody is invited to has nothing to say.
      const ira = await taker('Ira', 'ina.other@example.com')
      assert.deepEqual(((await check(ira)) as { email: string }).email, 'ina.other@example.com')
      await confirm(ira, ira.email)
      assert.equal(await check(ira), null)
      assert.equal(await deactivate(ira), 1)
      assert.equal((await accept(hers)).body.error?.code, 'invitation_invalid')
      assert.equal(await check(await taker('Ivy', 'nobody.is.invited@example.com')), null)
    })

    it('what is said to stay open does: not one that expired, nor one that goes with whoever sent it', async () => {
      const said = async (p: { id: string }) => {
        const r = await w.callWeb(await w.web(admin.id), 'GET', `/v1/admin/accounts/${p.id}/to-check`)
        return (r.body.staysOpen as { email: string } | null)?.email ?? null
      }
      const old = await taker('Eve', 'eve.other@example.com')
      await waiting(old.email)
      assert.equal(await said(old), old.email)
      await w.db.query('UPDATE invitations SET expires_at = $2 WHERE email = $1', [old.email, w.clock()])
      assert.equal(await said(old), null, 'expired')

      const boss = await person('Sal', { isAdmin: true })
      const [theirs, both] = ['sal.other@example.com', 'sal.both@example.com']
      const sent = await waiting(theirs, true, boss)
      await change(boss, theirs)
      assert.equal(await said(boss), null, 'it goes with them')
      await change(boss, boss.email)
      // Somebody else gave it too, and has the link: that one goes on without them.
      await waiting(both, true, boss)
      const kept = await waiting(both)
      await change(boss, both)
      assert.equal(await said(boss), both)
      // With the link in their hands, it opens nothing once they are out.
      await w.db.query('UPDATE invitations SET link_by = $2 WHERE email = $1', [both, boss.id])
      assert.equal(await said(boss), null, 'nobody has a link that works')
      await w.db.query('UPDATE invitations SET link_by = $2 WHERE email = $1', [both, admin.id])
      assert.equal(await deactivate(boss), 1)
      assert.equal((await accept(sent)).body.error?.code, 'invitation_invalid')
      assert.equal((await accept(kept)).status, 201)
    })

    it('what only they gave goes with them, whoever has the link', async () => {
      const boss = await person('Sol', { isAdmin: true })
      const { slug } = await make(boss.email)
      const r = await invite(boss, 'sol.other@example.com', { brains: [{ slug, role: 'reader' }] })
      assert.equal(r.status, 201, r.text)
      await w.db.query("UPDATE invitations SET link_by = $1 WHERE email = 'sol.other@example.com'", [
        admin.id,
      ])
      await change(boss, 'sol.other@example.com')
      const said = await w.callWeb(await w.web(admin.id), 'GET', `/v1/admin/accounts/${boss.id}/to-check`)
      assert.equal(said.status, 200, said.text)
      assert.equal(said.body.staysOpen, null)
    })

    it('confirmed and deactivated: the page says so, and nobody is sent to sign in', async () => {
      const token = await waiting('val.boss@example.com')
      const val = await taker('Val', 'val.boss@example.com')
      await deactivate(val)
      await confirm(val, val.email)
      const looked = (await w.raw('POST', '/v1/invitations/look', { body: { token } })).body.invitation
      assert.deepEqual(
        [(looked as Record<string, unknown>).hasAccount, (looked as Record<string, unknown>).accountOff],
        [true, true],
      )
      const r = await accept(token)
      assert.deepEqual([r.status, r.body.error?.code], [409, 'email_taken'], r.text)
      assert.match(`${r.body.error?.message} ${r.body.error?.howToProceed}`, /deactivated.*reactivate/)
      await restore(val)
      assert.equal((await join(val, token)).status, 200)
    })

    it('two people with their emails crossed who accept at the same instant both come in', async () => {
      const [a, b] = [await person('Kit'), await person('Lea')]
      const [ka, lb] = [a.email, b.email]
      assert.equal((await change(a, 'kit.for.now@example.com')).status, 200)
      assert.equal((await change(b, ka)).status, 200)
      assert.equal((await change(a, lb)).status, 200)
      // Not as administrators, nor from the same one: those come in one at a time.
      const other = await person('Mab', { isAdmin: true })
      const [forA, forB] = [await waiting(lb, false), await waiting(ka, false, other)]
      const webs = [await w.web(a.id), await w.web(b.id)]
      const coming = await w.db.tx(async (db) => {
        // Each holds what it takes first, and has not come to the account of the other.
        await db.query('SELECT 1 FROM invitations WHERE email = ANY($1) AND used_at IS NULL FOR UPDATE', [
          [ka, lb],
        ])
        const both = [forA, forB].map((token, i) =>
          outside(() => w.callWeb(webs[i] as string, 'POST', '/v1/invitations/join', { token })),
        )
        assert.equal(await waitsFor(db, Promise.all(both)), true)
        await new Promise((r) => setTimeout(r, 300))
        return both
      })
      const out = await Promise.all(coming)
      assert.deepEqual(
        out.map((r) => r.status),
        [200, 200],
        out.map((r) => r.text).join('\n'),
      )
      // Each had one confirmed before, which the other signs in with now: neither replaces it.
      assert.deepEqual([await confirmed(a), await confirmed(b)], [false, false])
      assert.deepEqual([await emailOf(a.id), await emailOf(b.id)], [lb, ka])
    })
  })

  describe('a new password by link', () => {
    const recover = async (p: { id: string }) => {
      const token = await newReset(w.db, p.id, null, w.clock())
      const r = await w.raw('POST', '/v1/auth/reset/confirm', {
        headers: WEB,
        body: { token, password: 'the owner is back again' },
      })
      assert.equal(r.status, 200, r.text)
    }
    const works = async (key: string) => (await w.call(key, 'GET', '/v1/me')).status === 200

    it('of an administrator whose email was changed ends their tokens and apps too', async () => {
      const boss = await person('Hal', { isAdmin: true })
      assert.equal((await change(boss, 'thief@example.org')).status, 200)
      assert.equal(await confirmed(boss), true)
      await recover(boss)
      assert.equal(await works(boss.key), false)
    })
    it('of an administrator with the email they always had ends their web sessions, and nothing more', async () => {
      const boss = await person('Ike', { isAdmin: true })
      const web = await w.web(boss.id)
      await recover(boss)
      assert.equal(await works(boss.key), true)
      assert.equal((await w.callWeb(web, 'GET', '/v1/me')).status, 401)
    })
  })
})
