// Who gave each thing of an invitation, and whether they still can (spec rsc-brain-people-manager, third security round).
// One rule, src/domain/invitation-gives.ts, read by everything that opens, accepts, merges, carries, takes over or trims an
// invitation. The table crosses who gives, what happens and what was given, with the answer written by hand; after it,
// the faults the reviewers reproduced, each as they did.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashSecret } from '../../src/auth/secrets.ts'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; key: string; web: string }
type Json = Record<string, unknown>
const PASSWORD = 'a long enough password'

function tools(w: World) {
  let n = 0
  const next = (p: string) => `${p}${++n}`
  const person = async (name: string, o = {}): Promise<Who> => {
    const p = await w.person(name, o)
    return { ...p, web: await w.web(p.id) }
  }
  const service = async (name: string) => ({ ...(await w.service(name, { canInvite: true })), web: '' })
  // A brain of someone's own.
  const brain = async (of: Who, firstCurator?: string) => {
    const slug = next('b-')
    const r = await w.call(of.key, 'POST', '/v1/brains', { slug, ...(firstCurator ? { firstCurator } : {}) })
    assert.equal(r.status, 201, r.text)
    return slug
  }
  const brainId = async (slug: string) =>
    String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
  const tokenOf = (text: string) => String(/token=([\w-]+)/.exec(text)?.[1])
  const invite = async (by: Who, email: string, o: Json) => {
    const r = await w.callWeb(by.web, 'POST', '/v1/invitations', { emails: [email], ...o })
    assert.equal(r.status, 201, r.text)
    return tokenOf(String((r.body.invitations as Array<{ link: string }>)[0]?.link))
  }
  // A service invites: the link comes by mail, unless the one the person holds stays.
  const byService = async (by: Who, slug: string, email: string, role: string) => {
    const from = w.mails.length
    const r = await w.call(by.key, 'POST', `/v1/brains/${slug}/invitations`, { people: [{ email, role }] })
    assert.ok(r.status < 300, r.text)
    const mail = w.mails.slice(from).find((m) => m.to === email)
    return {
      status: (r.body.invited as Array<{ status: string }>)[0]?.status,
      token: mail ? tokenOf(mail.text) : null,
    }
  }
  const look = (token: string) => w.raw('POST', '/v1/invitations/look', { body: { token } })
  const accept = (token: string) =>
    w.raw('POST', '/v1/invitations/accept', {
      headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
      body: { token, name: 'Nou', password: PASSWORD },
    })
  const account = (email: string) =>
    w.db.one<{ id: string; is_admin: boolean; can_create_brains: boolean }>(
      'SELECT id, is_admin, can_create_brains FROM accounts WHERE email = $1',
      [email],
    )
  const roleOf = async (email: string, slug: string) =>
    (
      await w.db.one<{ role: string }>(
        `SELECT m.role FROM memberships m JOIN accounts a ON a.id = m.account_id JOIN brains b ON b.id = m.brain_id
          WHERE a.email = $1 AND b.slug = $2`,
        [email, slug],
      )
    )?.role ?? null
  const pending = async (slug: string) =>
    (await w.db.one('SELECT pending_curator_email AS e FROM brains WHERE slug = $1', [slug]))?.e ?? null
  return { next, person, service, brain, brainId, invite, byService, look, accept, account, roleOf, pending }
}

describe('what an invitation still gives', { skip: skipPg }, () => {
  let w: World
  let t: ReturnType<typeof tools>
  let boss: Who
  const rights = (of: Who, change: Json) =>
    w.callWeb(boss.web, 'PATCH', `/v1/admin/accounts/${of.id}`, change)
  const deactivate = (of: Who) => w.callWeb(boss.web, 'POST', `/v1/admin/accounts/${of.id}/remove`)
  const restore = (of: Who) => w.callWeb(boss.web, 'POST', `/v1/admin/accounts/${of.id}/restore`)
  const out = (of: Who, slug: string) => w.callWeb(boss.web, 'DELETE', `/v1/brains/${slug}/members/${of.id}`)

  before(async () => {
    w = await world()
    await w.setUpMail()
    await w.db.query('UPDATE installation SET curators_invite = true')
    t = tools(w)
    boss = await t.person('Boss', { isAdmin: true })
  })
  after(async () => w.close())

  // ── The table ──────────────────────────────────────────────────────────
  type Giver = 'administrator' | 'curator' | 'service'
  type Thing = 'administrator' | 'creating brains' | 'reader' | 'contributor' | 'curator' | 'first curator'
  const THINGS: Record<Giver, Thing[]> = {
    administrator: ['administrator', 'creating brains', 'reader', 'contributor', 'curator'],
    curator: ['reader', 'contributor', 'curator'],
    service: ['reader', 'curator', 'first curator'],
  }
  // What happens between the invitation and its acceptance, in order. `out`: the giver leaves the brain. `lowered`: the
  // administrator stops being one, the curator is a contributor, the service may invite no more. `regained`: it is undone.
  // `taken`: another service takes the invitation over. `invited`: another administrator invites the same email to
  // something else. `expired`: its time runs out, and then that other administrator invites.
  const EVENTS = [
    'nothing',
    'out',
    'lowered',
    'deactivated',
    'taken',
    'taken, out',
    'taken, lowered',
    'taken, deactivated',
    'out, taken',
    'lowered, taken',
    'invited',
    'invited, out',
    'invited, lowered',
    'invited, deactivated',
    'lowered, invited',
    'deactivated, invited',
    'invited, taken, lowered',
    'taken, invited, lowered',
    'taken, lowered, regained',
    'lowered, regained',
    'out, regained',
    'taken, out, regained',
    'expired',
    'lowered, expired',
    'deactivated, expired',
  ] as const
  type Event = (typeof EVENTS)[number]
  // Y: given. -: not given. Written by hand: an administrator needs no place in a brain; what is lost once stays lost,
  // whoever takes the invitation over or invites after; an expired one passes on nothing (but a first place, below).
  const EXPECTED: Record<Event, Record<Giver, 'Y' | '-'>> = {
    nothing: { administrator: 'Y', curator: 'Y', service: 'Y' },
    out: { administrator: 'Y', curator: '-', service: '-' },
    lowered: { administrator: '-', curator: '-', service: '-' },
    deactivated: { administrator: '-', curator: '-', service: '-' },
    taken: { administrator: 'Y', curator: 'Y', service: 'Y' },
    'taken, out': { administrator: 'Y', curator: '-', service: '-' },
    'taken, lowered': { administrator: '-', curator: '-', service: '-' },
    'taken, deactivated': { administrator: '-', curator: '-', service: '-' },
    'out, taken': { administrator: 'Y', curator: '-', service: '-' },
    'lowered, taken': { administrator: '-', curator: '-', service: '-' },
    invited: { administrator: 'Y', curator: 'Y', service: 'Y' },
    'invited, out': { administrator: 'Y', curator: '-', service: '-' },
    'invited, lowered': { administrator: '-', curator: '-', service: '-' },
    'invited, deactivated': { administrator: '-', curator: '-', service: '-' },
    'lowered, invited': { administrator: '-', curator: '-', service: '-' },
    'deactivated, invited': { administrator: '-', curator: '-', service: '-' },
    'invited, taken, lowered': { administrator: '-', curator: '-', service: '-' },
    'taken, invited, lowered': { administrator: '-', curator: '-', service: '-' },
    'taken, lowered, regained': { administrator: '-', curator: '-', service: '-' },
    'lowered, regained': { administrator: '-', curator: '-', service: '-' },
    'out, regained': { administrator: 'Y', curator: '-', service: '-' },
    'taken, out, regained': { administrator: 'Y', curator: '-', service: '-' },
    expired: { administrator: '-', curator: '-', service: '-' },
    'lowered, expired': { administrator: '-', curator: '-', service: '-' },
    'deactivated, expired': { administrator: '-', curator: '-', service: '-' },
  }
  // The place of first curator of a brain that still waits for that person outlives the time of its invitation.
  const expected = (g: Giver, what: Thing, e: Event) =>
    what === 'first curator' && e === 'expired' ? 'Y' : EXPECTED[e][g]

  // A person invited to one thing by one giver: the invitation, its link, and who is who.
  const given = async (giver: Giver, thing: Thing) => {
    const email = `${t.next('table')}@example.com`
    const owner = await t.person('Owner')
    const g =
      giver === 'service'
        ? await t.service(t.next('Giver'))
        : await t.person('Giver', { isAdmin: giver === 'administrator' })
    const first = thing === 'first curator'
    const slug = giver === 'service' ? await t.brain(g, first ? email : owner.id) : await t.brain(owner)
    if (giver === 'curator') await w.member(slug, g.id, 'curator')
    const token = first
      ? String(/token=([\w-]+)/.exec((await w.mailTo(email)).text)?.[1])
      : giver === 'service'
        ? String((await t.byService(g, slug, email, thing)).token)
        : await t.invite(
            g,
            email,
            thing === 'administrator'
              ? { isAdmin: true }
              : thing === 'creating brains'
                ? { canCreateBrains: true }
                : { brains: [{ slug, role: thing }] },
          )
    return { email, owner, g, slug, token }
  }
  const resend = async (by: Who, id: string) => {
    const r = await w.callWeb(by.web, 'POST', `/v1/invitations/${id}/resend`)
    assert.equal(r.status, 200, r.text)
    return String((r.body.invitation as { link: string }).link).split('token=')[1] as string
  }
  const listed = async (email: string) => {
    const r = await w.callWeb(boss.web, 'GET', '/v1/invitations?limit=200')
    return (r.body.invitations as Array<{ email: string; status: string; linkEnded: boolean }>).find(
      (i) => i.email === email,
    )
  }

  for (const giver of Object.keys(THINGS) as Giver[])
    for (const thing of THINGS[giver])
      it(`${giver} gives ${thing}: after each of ${EVENTS.length} turns of events`, async () => {
        for (const event of EVENTS) {
          const say = `${giver} gives ${thing}, then ${event}`
          const first = thing === 'first curator'
          const { email, slug, g, owner, ...start } = await given(giver, thing)
          let token = start.token
          for (const step of event.split(', ')) {
            if (step === 'out' && giver !== 'administrator')
              assert.equal((await out(g, slug)).status, 200, say)
            if (step === 'lowered') {
              const r =
                giver === 'administrator'
                  ? await rights(g, { isAdmin: false })
                  : giver === 'service'
                    ? await rights(g, { canInvite: false })
                    : await w.callWeb(boss.web, 'PUT', `/v1/brains/${slug}/members/${g.id}`, {
                        role: 'contributor',
                      })
              assert.equal(r.status, 200, `${say} ${r.text}`)
            }
            if (step === 'regained') {
              if (giver === 'administrator') await rights(g, { isAdmin: true })
              else if (giver === 'service') {
                await rights(g, { canInvite: true })
                await w.member(slug, g.id, 'contributor')
              } else await w.member(slug, g.id, 'curator')
            }
            if (step === 'deactivated') assert.equal((await deactivate(g)).status, 200, say)
            if (step === 'taken') {
              const other = await t.service(t.next('Taker'))
              const r = await t.byService(other, await t.brain(other, owner.id), email, 'reader')
              assert.equal(r.status, 'invited', say)
              token = String(r.token)
            }
            if (step === 'expired') w.advance(73 * 3_600_000)
            if (step === 'invited' || step === 'expired')
              token = await t.invite(boss, email, {
                brains: [{ slug: await t.brain(owner), role: 'reader' }],
              })
          }
          const seen = await t.look(token)
          const done = await t.accept(token)
          assert.equal(seen.status === 200, done.status === 201, `${say}: opening and accepting agree`)
          const a = await t.account(email)
          const role = await t.roleOf(email, slug)
          const got =
            thing === 'administrator'
              ? a?.is_admin === true
              : thing === 'creating brains'
                ? a?.can_create_brains === true
                : role === (first ? 'curator' : thing)
          assert.equal(got ? 'Y' : '-', expected(giver, thing, event), say)
          // Not less than nothing: whoever does not get it gets no smaller part of it either.
          if (!got) assert.deepEqual([a?.is_admin ?? false, role], [false, null], say)
          // A place that is refused still waits for someone.
          if (first) assert.equal(await t.pending(slug), got ? null : email, `${say}: the brain still waits`)
          // What fell from an invitation that lived on is said to whoever joins with the rest.
          if (!got && done.status === 201 && /^(invited|taken)/.test(event)) {
            const lost = done.body.notGiven as {
              brains: string[]
              isAdmin: boolean
              canCreateBrains: boolean
            }
            assert.ok(lost, `${say}: it is said`)
            if (thing === 'administrator') assert.equal(lost.isAdmin, true, say)
            else if (thing === 'creating brains') assert.equal(lost.canCreateBrains, true, say)
            else assert.deepEqual(lost.brains, [slug], say)
          }
          if (got) assert.equal(done.body.notGiven, null, say)
        }
      })

  // ── Who holds the link ─────────────────────────────────────────────────
  // The one who was handed the link last, and what happens to them while the giver goes on as before. Whatever was given
  // stays in the invitation; the link they had opens nothing from that moment, and only a new one does.
  const HOLDERS = {
    'an administrator who invited again': ['lowered', 'deactivated'],
    'an administrator who sent it again': ['lowered', 'deactivated'],
    'a service that took it over': ['lowered', 'deactivated', 'out'],
  } as const
  for (const giver of Object.keys(THINGS) as Giver[])
    for (const holder of Object.keys(HOLDERS) as Array<keyof typeof HOLDERS>)
      it(`${giver} gives each thing, ${holder} has the link and loses what let them: the link dies, not the invitation`, async () => {
        for (const thing of THINGS[giver])
          for (const loss of HOLDERS[holder]) {
            const say = `${giver} gives ${thing}, ${holder}, ${loss}`
            const { email, slug, g, token: firstToken, owner } = await given(giver, thing)
            const id = String(
              (await w.db.one('SELECT id FROM invitations WHERE email = $1 AND revoked_at IS NULL', [email]))
                ?.id,
            )
            const byBot = holder === 'a service that took it over'
            const h = byBot ? await t.service(t.next('Holder')) : await t.person('Bad', { isAdmin: true })
            const own = await t.brain(byBot ? h : owner, byBot ? owner.id : undefined)
            const token = byBot
              ? String((await t.byService(h, own, email, 'reader')).token)
              : holder === 'an administrator who invited again'
                ? await t.invite(h, email, { brains: [{ slug: own, role: 'reader' }] })
                : await resend(h, id)
            assert.equal((await t.look(firstToken)).status, 400, `${say}: the one before is dead already`)
            assert.equal((await t.look(token)).status, 200, say)
            const r =
              loss === 'deactivated'
                ? await deactivate(h)
                : loss === 'out'
                  ? await out(h, own)
                  : await rights(h, byBot ? { canInvite: false } : { isAdmin: false })
            assert.equal(r.status, 200, `${say} ${r.text}`)
            assert.deepEqual([(await t.look(token)).status, (await t.accept(token)).status], [400, 400], say)
            const kept = await w.db.one('SELECT 1 FROM invitations WHERE token_hash = $1', [
              hashSecret(token),
            ])
            assert.equal(kept, undefined, `${say}: that token is nobody's`)
            const row = await listed(email)
            assert.deepEqual(
              [row?.status, row?.linkEnded],
              ['pending', true],
              `${say}: it waits to be sent again`,
            )
            // Whoever gave it is told; when that is a service, which reads nothing, the administration.
            const told = await w.db.query(
              "SELECT 1 FROM notices WHERE account_id = $1 AND kind = 'invitation.link_ended' AND text LIKE $2",
              [giver === 'service' ? boss.id : g.id, `%${email}%`],
            )
            assert.equal(told.length, 1, `${say}: told once`)
            const again = await resend(boss, id)
            assert.equal((await listed(email))?.linkEnded, false, say)
            const done = await t.accept(again)
            assert.equal(done.status, 201, `${say} ${done.text}`)
            const a = await t.account(email)
            if (thing === 'administrator') assert.equal(a?.is_admin, true, say)
            else if (thing === 'creating brains') assert.equal(a?.can_create_brains, true, say)
            else assert.equal(await t.roleOf(email, slug), thing === 'first curator' ? 'curator' : thing, say)
          }
      })
  it('whoever had the link before and no more, or only ever saw another, changes nothing by leaving', async () => {
    const email = 'before@example.com'
    const [eric, bad] = [await t.person('Eric', { isAdmin: true }), await t.person('Bad', { isAdmin: true })]
    await t.invite(eric, email, { isAdmin: true })
    await t.invite(bad, email, {})
    const token = await t.invite(eric, email, {})
    await deactivate(bad)
    assert.equal((await t.accept(token)).status, 201)
    assert.equal((await t.account(email))?.is_admin, true)
  })
  it('a curator who loses one of two brains keeps a link that opens only the other', async () => {
    const vera = await t.person('Vera')
    const owner = await t.person('Owner')
    const [one, two] = [await t.brain(owner), await t.brain(owner)]
    for (const b of [one, two]) await w.member(b, vera.id, 'curator')
    const token = await t.invite(vera, 'two@example.com', {
      brains: [
        { slug: one, role: 'curator' },
        { slug: two, role: 'curator' },
      ],
    })
    await out(vera, one)
    assert.equal((await t.accept(token)).status, 201)
    assert.deepEqual(
      [await t.roleOf('two@example.com', one), await t.roleOf('two@example.com', two)],
      [null, 'curator'],
    )
  })
  it('accepted with the link of someone who is losing their rights at that instant: it waits, and is refused', async () => {
    const [eric, bad] = [await t.person('Eric', { isAdmin: true }), await t.person('Bad', { isAdmin: true })]
    await t.invite(eric, 'instant@example.com', { isAdmin: true })
    const token = await t.invite(bad, 'instant@example.com', {})
    let coming: Promise<{ status: number }> | undefined
    await w.db.tx(async (db) => {
      await db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [bad.id])
      coming = t.accept(token)
      assert.ok(await waitsFor(db, coming))
    })
    assert.equal((await coming)?.status, 400)
    assert.equal((await t.look(token)).status, 400, 'nor is it shown')
  })
  it('a demoted administrator does not keep the link of an invitation that names nothing', async () => {
    for (const loss of ['lowered', 'deactivated'] as const) {
      const [eric, bad] = [
        await t.person('Eric', { isAdmin: true }),
        await t.person('Bad', { isAdmin: true }),
      ]
      const email = `${t.next('nothing')}@example.com`
      await t.invite(eric, email, {})
      const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
      const token = await resend(bad, id)
      if (loss === 'lowered') await rights(bad, { isAdmin: false })
      else await deactivate(bad)
      assert.deepEqual([(await t.look(token)).status, (await t.accept(token)).status], [400, 400], loss)
      assert.deepEqual([(await listed(email))?.status, (await listed(email))?.linkEnded], ['pending', true])
      const told = await w.db.query(
        "SELECT account_id FROM notices WHERE kind = 'invitation.link_ended' AND text LIKE $1",
        [`%${email}%`],
      )
      assert.deepEqual(told, [{ account_id: eric.id }], 'whoever invited is told, and nobody else')
      assert.equal((await t.accept(await resend(eric, id))).status, 201, loss)
    }
  })
  it('a curator with a link to brains they curate, and nothing of it given by them, does not keep it', async () => {
    const [vera, bad, owner] = [
      await t.person('Vera'),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Owner'),
    ]
    const [one, two] = [await t.brain(owner), await t.brain(owner)]
    for (const b of [one, two]) await w.member(b, vera.id, 'curator')
    await w.member(two, bad.id, 'curator')
    const email = 'none-of-theirs@example.com'
    await t.invite(vera, email, { brains: [{ slug: one, role: 'reader' }] })
    const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
    await t.invite(bad, email, { brains: [{ slug: two, role: 'reader' }] })
    await rights(bad, { isAdmin: false })
    const token = await resend(vera, id)
    await out(vera, one)
    assert.equal((await t.look(token)).status, 400)
    assert.equal((await listed(email))?.linkEnded, true)
  })
  it('an administrator who is no longer one, and curates the brain they gave, does not keep a link that gives rights', async () => {
    for (const right of ['isAdmin', 'canCreateBrains'] as const) {
      const [eric, bad, owner] = [
        await t.person('Eric', { isAdmin: true }),
        await t.person('Bad', { isAdmin: true }),
        await t.person('Owner'),
      ]
      const slug = await t.brain(owner)
      await w.member(slug, bad.id, 'curator')
      const email = `${t.next('rights')}@example.com`
      await t.invite(eric, email, { [right]: true })
      const token = await t.invite(bad, email, { brains: [{ slug, role: 'reader' }] })
      const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
      assert.equal((await t.look(token)).status, 200, right)
      await rights(bad, { isAdmin: false })
      assert.deepEqual([(await t.look(token)).status, (await t.accept(token)).status], [400, 400], right)
      assert.deepEqual([(await listed(email))?.status, (await listed(email))?.linkEnded], ['pending', true])
      // The invitation is as it was: what each of them gave stands.
      assert.equal((await t.accept(await resend(boss, id))).status, 201, right)
      const a = await t.account(email)
      assert.deepEqual([a?.is_admin, a?.can_create_brains], [right === 'isAdmin', right !== 'isAdmin'])
      assert.equal(await t.roleOf(email, slug), 'reader')
    }
  })
  it('whoever gave part and cannot send it again is told to ask; whoever can, to send it', async () => {
    const [vera, cy, bad, owner] = [
      await t.person('Vera'),
      await t.person('Cy'),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Owner'),
    ]
    const told = async (of: Who, email: string) =>
      (
        await w.db.query(
          "SELECT text FROM notices WHERE account_id = $1 AND kind = 'invitation.link_ended' AND text LIKE $2",
          [of.id, `%${email}%`],
        )
      ).map((r) => String(r.text).split('stopped working. ')[1])
    const ask = 'Ask an administrator to send the invitation again.'
    const send = 'Send the invitation again from People.'
    const [one, two] = [await t.brain(owner), await t.brain(owner)]
    await w.member(one, vera.id, 'curator')
    for (const c of [cy, vera]) await w.member(two, c.id, 'curator')
    const mayResend = async (of: Who, email: string) => {
      const id = (await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id
      return (await w.callWeb(of.web, 'POST', `/v1/invitations/${id}/resend`)).status === 200
    }
    // Bad gives too, and curates only their part once they are no administrator.
    await w.member(two, bad.id, 'curator')
    const both = 'both-parts@example.com'
    await t.invite(vera, both, { brains: [{ slug: one, role: 'reader' }] })
    await t.invite(bad, both, { brains: [{ slug: two, role: 'reader' }] })
    await rights(bad, { isAdmin: false })
    assert.deepEqual([await told(vera, both), await told(bad, both)], [[send], [ask]])
    assert.deepEqual([await mayResend(bad, both), await mayResend(vera, both)], [false, true])
    // Vera curates only hers: she gave part and cannot send the rest.
    await out(vera, two)
    await rights(bad, { isAdmin: true })
    const part = 'one-part@example.com'
    await t.invite(vera, part, { brains: [{ slug: one, role: 'reader' }] })
    await t.invite(bad, part, { brains: [{ slug: two, role: 'reader' }] })
    await rights(bad, { isAdmin: false })
    assert.deepEqual([await told(vera, part), await told(bad, part)], [[ask], [ask]])
    assert.deepEqual([await mayResend(vera, part), await mayResend(bad, part)], [false, false])
    // Hers alone, she sends it, unless curators may no longer invite.
    for (const [may, words] of [
      [true, send],
      [false, ask],
    ] as const) {
      await rights(bad, { isAdmin: true })
      const alone = `${t.next('hers')}@example.com`
      await t.invite(vera, alone, { brains: [{ slug: one, role: 'reader' }] })
      await t.invite(bad, alone, {})
      await w.db.query('UPDATE installation SET curators_invite = $1', [may])
      await rights(bad, { isAdmin: false })
      assert.deepEqual(await told(vera, alone), [words])
      assert.equal(await mayResend(vera, alone), may)
      await w.db.query('UPDATE installation SET curators_invite = true')
    }
  })
  it('a curator who has a link that opens what others gave, and stops curating one of those brains: the link dies', async () => {
    const [vera, bad, owner] = [
      await t.person('Vera'),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Owner'),
    ]
    for (const loss of ['lowered', 'out', 'deactivated'] as const) {
      const [one, two] = [await t.brain(owner), await t.brain(owner)]
      for (const b of [one, two]) await w.member(b, vera.id, 'curator')
      await w.member(two, bad.id, 'curator')
      await rights(bad, { isAdmin: true })
      const email = `${t.next('curated')}@example.com`
      await t.invite(vera, email, { brains: [{ slug: one, role: 'reader' }] })
      const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
      const first = await t.invite(bad, email, { brains: [{ slug: two, role: 'reader' }] })
      // No longer an administrator, a curator of one of the two: what they gave stands, the link to both does not.
      await rights(bad, { isAdmin: false })
      assert.equal((await t.look(first)).status, 400, loss)
      const token = await resend(vera, id)
      assert.equal((await t.look(token)).status, 200, loss)
      if (loss === 'out') await out(vera, two)
      else if (loss === 'deactivated') await deactivate(vera)
      else await w.callWeb(boss.web, 'PUT', `/v1/brains/${two}/members/${vera.id}`, { role: 'reader' })
      assert.deepEqual([(await t.look(token)).status, (await t.accept(token)).status], [400, 400], loss)
      assert.deepEqual((await listed(email))?.linkEnded, true, loss)
      assert.equal((await t.accept(await resend(boss, id))).status, 201, loss)
      assert.deepEqual(
        [await t.roleOf(email, one), await t.roleOf(email, two)],
        [loss === 'deactivated' ? null : 'reader', 'reader'],
        loss,
      )
    }
  })
  it('a link is not handed to someone who is losing their rights at that instant, nor comes alive when they get them back', async () => {
    const eric = await t.person('Eric', { isAdmin: true })
    for (const way of ['resend', 'invite', 'new'] as const) {
      const bad = await t.person('Bad', { isAdmin: true })
      const email = `${t.next('late')}@example.com`
      const mine = way === 'new' ? null : await t.invite(eric, email, { isAdmin: true })
      const id = mine && String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
      let coming: Promise<{ status: number; text: string }> | undefined
      await w.db.tx(async (db) => {
        await db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [bad.id])
        coming =
          way === 'resend'
            ? w.callWeb(bad.web, 'POST', `/v1/invitations/${id}/resend`)
            : w.callWeb(bad.web, 'POST', '/v1/invitations', { emails: [email], isAdmin: true })
        assert.ok(await waitsFor(db, coming), way)
      })
      const r = await coming
      assert.equal(r?.status, 403, `${way} ${r?.text}`)
      if (mine) assert.equal((await t.look(mine)).status, 200, `${way}: the one there was goes on`)
      else assert.equal(await listed(email), undefined)
    }
  })
  it('nor to a service that is losing its right to invite: inviting, making a brain for someone, or taking one over', async () => {
    const [eric, owner] = [await t.person('Eric', { isAdmin: true }), await t.person('Owner')]
    for (const way of ['invite', 'brain', 'take over'] as const) {
      const bot = await t.service(t.next('Leaving'))
      const own = await t.brain(bot, owner.id)
      const email = `${t.next('leaving')}@example.com`
      const before = way === 'take over' ? await t.invite(eric, email, { isAdmin: true }) : null
      const made = t.next('b-')
      const from = w.mails.length
      let coming: ReturnType<World['call']> | undefined
      await w.db.tx(async (db) => {
        await db.query('UPDATE accounts SET can_invite = false WHERE id = $1', [bot.id])
        coming =
          way === 'brain'
            ? w.call(bot.key, 'POST', '/v1/brains', { slug: made, firstCurator: email })
            : w.call(bot.key, 'POST', `/v1/brains/${own}/invitations`, {
                people: [{ email, role: 'reader' }],
              })
        assert.ok(await waitsFor(db, coming), way)
      })
      const r = await coming
      assert.ok(r)
      if (before) {
        // Its mail is out already: that person alone is refused, and nothing passed to the service.
        assert.equal((r.body.invited as Array<{ status: string }>)[0]?.status, 'refused', r.text)
        assert.equal((await t.look(before)).status, 200, 'the link there was goes on')
        const mail = w.mails.slice(from).find((m) => m.to === email && m.text.includes('token='))
        assert.ok(mail)
        assert.equal((await t.look(String(/token=([\w-]+)/.exec(mail.text)?.[1]))).status, 400)
        const held = await w.db.one('SELECT invited_by, link_by FROM invitations WHERE email = $1', [email])
        assert.deepEqual(held, { invited_by: eric.id, link_by: eric.id })
      } else {
        assert.equal(r.status, 403, `${way} ${r.text}`)
        assert.equal(await listed(email), undefined, way)
        assert.equal(w.mails.length, from, `${way}: nothing is mailed`)
        assert.equal(await w.db.one('SELECT 1 FROM brains WHERE slug = $1', [made]), undefined)
      }
    }
  })
  it('a curator invites to a brain they are being taken out of at that instant: refused', async () => {
    const [vera, owner] = [await t.person('Vera'), await t.person('Owner')]
    const slug = await t.brain(owner)
    await w.member(slug, vera.id, 'curator')
    let coming: Promise<{ status: number; text: string }> | undefined
    await w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM brains WHERE slug = $1 FOR UPDATE', [slug])
      await db.query('DELETE FROM memberships WHERE account_id = $1', [vera.id])
      coming = w.callWeb(vera.web, 'POST', '/v1/invitations', {
        emails: ['leaving@example.com'],
        brains: [{ slug, role: 'reader' }],
      })
      assert.ok(await waitsFor(db, coming))
    })
    assert.equal((await coming)?.status, 403)
    assert.equal(await listed('leaving@example.com'), undefined)
  })
  it('a service whose brain is deleted has nothing left in the invitation it took over: its link ends, and it is said', async () => {
    const [eric, owner, bot] = [
      await t.person('Eric', { isAdmin: true }),
      await t.person('Owner'),
      await t.service('Bot12'),
    ]
    const email = 'deleted@example.com'
    const slug = await t.brain(bot, owner.id)
    await t.invite(eric, email, { isAdmin: true })
    const { token } = await t.byService(bot, slug, email, 'reader')
    const r = await w.callWeb(boss.web, 'DELETE', `/v1/brains/${slug}`, { confirm: slug })
    assert.ok(r.status < 300, r.text)
    assert.equal((await t.look(String(token))).status, 400)
    assert.equal((await listed(email))?.linkEnded, true)
    const told = await w.db.query(
      "SELECT text FROM notices WHERE account_id = $1 AND kind = 'invitation.link_ended'",
      [eric.id],
    )
    assert.equal(told.length, 1)
    assert.match(String(told[0]?.text), /^Bot12 had the link/)
  })
  it('a link that ends is mailed about once it is saved, never when the change is undone; one out of time, not at all', async () => {
    const [eric, bad] = [await t.person('Eric', { isAdmin: true }), await t.person('Bad', { isAdmin: true })]
    const about = (email: string) => w.mails.filter((m) => m.subject.includes(email)).length
    await t.invite(eric, 'undone@example.com', { isAdmin: true })
    const token = await t.invite(bad, 'undone@example.com', {})
    // The change fails after the link was ended: at the notice to the curators of a brain Bad curated.
    const slug = await t.brain(eric)
    await w.member(slug, bad.id, 'curator')
    await w.db.query(`CREATE FUNCTION no_notice() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'no'; END $$`)
    await w.db.query(`CREATE TRIGGER no_notice BEFORE INSERT ON notices FOR EACH ROW
      WHEN (NEW.kind = 'curators.changed') EXECUTE FUNCTION no_notice()`)
    assert.equal((await deactivate(bad)).status, 500)
    await w.db.query('DROP FUNCTION no_notice CASCADE')
    assert.equal((await t.look(token)).status, 200)
    assert.equal(about('undone@example.com'), 0)
    assert.equal((await deactivate(bad)).status, 200)
    assert.equal(about('undone@example.com'), 1)
    const late = await t.person('Late', { isAdmin: true })
    await t.invite(eric, 'timed@example.com', { isAdmin: true })
    await t.invite(late, 'timed@example.com', {})
    w.advance(73 * 3_600_000)
    await deactivate(late)
    assert.equal(about('timed@example.com'), 0)
  })
  it('a service never adds to a link that someone else was handed: it makes another', async () => {
    const [bot, owner] = [await t.service('Bot8'), await t.person('Owner')]
    const [one, two] = [await t.brain(bot, owner.id), await t.brain(bot, owner.id)]
    const email = 'handed@example.com'
    await t.byService(bot, one, email, 'reader')
    const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
    const bad = await t.person('Bad', { isAdmin: true })
    const handed = await resend(bad, id)
    const { token } = await t.byService(bot, two, email, 'curator')
    assert.ok(token, 'the person is mailed a new one')
    assert.equal((await t.look(handed)).status, 400)
    // And one whose link ended is mailed anew when the service asks again for the same.
    await w.db.query('UPDATE invitations SET link_by = NULL WHERE id = $1', [id])
    const more = await t.byService(bot, two, email, 'curator')
    assert.equal((await t.look(String(more.token))).status, 200)
    await rights(bad, { isAdmin: false })
    assert.equal((await t.accept(String(more.token))).status, 201)
  })

  // ── One word under another ─────────────────────────────────────────────
  it('what a service raised falls back to what an administrator had given, not to nothing', async () => {
    const [bot, owner] = [await t.service('Bot9'), await t.person('Owner')]
    const slug = await t.brain(bot, owner.id)
    for (const [first, then, left] of [
      ['reader', 'curator', 'reader'],
      ['curator', 'curator', 'curator'],
      ['curator', 'reader', 'curator'],
    ] as const) {
      const email = `${t.next('under')}@example.com`
      await t.invite(boss, email, { brains: [{ slug, role: first }] })
      await t.byService(bot, slug, email, then)
      await rights(bot, { canInvite: false })
      const id = String(
        (await w.db.one('SELECT id FROM invitations WHERE email = $1 AND revoked_at IS NULL', [email]))?.id,
      )
      assert.equal((await t.accept(await resend(boss, id))).status, 201)
      assert.equal(await t.roleOf(email, slug), left, `${first}, then ${then}`)
      // A role that is lower now is written down as one that was lost.
      const line = await w.db.one(
        "SELECT detail FROM audit WHERE target = $1 AND action IN ('invitation.trim', 'invitation.revoke')",
        [email],
      )
      assert.equal(
        line?.detail,
        first === 'reader' ? `Bot9 can no longer give curator of ${slug}` : undefined,
        `${first}, then ${then}`,
      )
      await rights(bot, { canInvite: true })
    }
  })
  it('and the other way: the service’s part stands when the administrator’s falls', async () => {
    const [bot, owner] = [await t.service('Bot10'), await t.person('Owner')]
    const slug = await t.brain(bot, owner.id)
    const max = await t.person('Max', { isAdmin: true })
    await t.invite(max, 'other-way@example.com', { brains: [{ slug, role: 'curator' }] })
    const { token } = await t.byService(bot, slug, 'other-way@example.com', 'reader')
    await rights(max, { isAdmin: false })
    assert.equal((await t.accept(String(token))).status, 201)
    assert.equal(await t.roleOf('other-way@example.com', slug), 'reader')
  })
  it('a role an administrator lowered on purpose does not come back when they go', async () => {
    const owner = await t.person('Owner')
    const slug = await t.brain(owner)
    const [eric, max] = [await t.person('Eric', { isAdmin: true }), await t.person('Max', { isAdmin: true })]
    const email = 'lower@example.com'
    await t.invite(eric, email, { brains: [{ slug, role: 'curator' }] })
    await t.invite(max, email, { brains: [{ slug, role: 'reader' }] })
    const token = await t.invite(eric, email, {})
    await rights(max, { isAdmin: false })
    assert.equal((await t.accept(token)).status, 201)
    assert.equal(await t.roleOf(email, slug), 'reader', 'on the word of who is left, no higher than it was')
  })
  it('two administrators who both gave the rights: they stand while one of them is left', async () => {
    const [eric, max] = [await t.person('Eric', { isAdmin: true }), await t.person('Max', { isAdmin: true })]
    await t.invite(eric, 'both@example.com', { isAdmin: true })
    await t.invite(max, 'both@example.com', { isAdmin: true })
    const token = await t.invite(eric, 'both@example.com', {})
    await rights(max, { isAdmin: false })
    assert.equal((await t.accept(token)).status, 201)
    assert.equal((await t.account('both@example.com'))?.is_admin, true)
  })
  it('of two who gave the same, the word of the one who lost it does not come back with them', async () => {
    const owner = await t.person('Owner')
    for (const thing of ['curator', 'isAdmin', 'canCreateBrains'] as const)
      for (const lost of ['first', 'second'] as const) {
        const say = `${thing}, the ${lost} loses it and has it again`
        const [a, b] = [await t.person('A', { isAdmin: true }), await t.person('B', { isAdmin: true })]
        const [slug, other] = [await t.brain(owner), await t.brain(owner)]
        const email = `${t.next('word')}@example.com`
        const what = thing === 'curator' ? { brains: [{ slug, role: thing }] } : { [thing]: true }
        for (const by of [a, b]) await t.invite(by, email, what)
        // Of the first, only their word is in it: somebody else holds it, and has its link.
        const token = await t.invite(boss, email, { brains: [{ slug: other, role: 'reader' }] })
        const [gone, left] = lost === 'first' ? [a, b] : [b, a]
        await rights(gone, { isAdmin: false })
        await rights(gone, { isAdmin: true })
        assert.equal((await t.look(token)).status, 200, say)
        await rights(left, { isAdmin: false })
        const r = await t.accept(token)
        assert.equal(r.status, 201, `${say} ${r.text}`)
        const { ask: _, ...not } = r.body.notGiven as Json
        assert.deepEqual(
          not,
          {
            brains: thing === 'curator' ? [slug] : [],
            isAdmin: thing === 'isAdmin',
            canCreateBrains: thing === 'canCreateBrains',
          },
          say,
        )
        const n = await t.account(email)
        assert.deepEqual([n?.is_admin, n?.can_create_brains], [false, false], say)
        assert.deepEqual([await t.roleOf(email, slug), await t.roleOf(email, other)], [null, 'reader'], say)
      }
  })
  it('a brain made for someone whose other invitation opens nothing any more is made', async () => {
    const [max, owner] = [await t.person('Max', { isAdmin: true }), await t.person('Owner')]
    const email = 'dead@example.com'
    await t.invite(max, email, { brains: [{ slug: await t.brain(owner), role: 'reader' }] })
    // Lost with nobody tidying up.
    await w.db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [max.id])
    const bot = await t.service('Bot11')
    const from = w.mails.length
    const slug = await t.brain(bot, email)
    const mail = w.mails.slice(from).find((m) => m.to === email)
    const token = String(/token=([\w-]+)/.exec(String(mail?.text))?.[1])
    assert.equal((await t.accept(token)).status, 201)
    assert.equal(await t.roleOf(email, slug), 'curator')
  })
  it('the 30 days of a notice that came while someone was away count from the day they came back', async () => {
    const DAY = 86_400_000
    const vera = await t.person('Vera')
    const other = await t.person('Bo')
    const owner = await t.person('Owner')
    const slug = await t.brain(owner)
    await w.member(slug, vera.id, 'curator')
    const see = async () => {
      const b = (await w.callWeb(await w.web(vera.id), 'GET', '/v1/me/notices')).body
      return [(b.notices as Array<{ text: string }>).map((n) => n.text), b.unread]
    }
    const made = (n: string) => `The administration (Boss) made ${n} curator of "${slug}".`
    await w.callWeb(boss.web, 'POST', `/v1/brains/${slug}/members`, { account: other.id, role: 'curator' })
    w.advance(31 * DAY)
    boss.web = await w.web(boss.id)
    assert.equal((await deactivate(vera)).status, 200)
    const cy = await t.person('Cy')
    const bot = await t.service('Helper')
    const add = async (body: Json) => {
      const r = await w.callWeb(boss.web, 'POST', `/v1/brains/${slug}/members`, body)
      assert.ok(r.status < 300, r.text)
    }
    await add({ account: cy.id, role: 'curator' })
    await add({ account: bot.id, role: 'reader' })
    await add({ account: boss.id, role: 'reader' })
    w.advance(31 * DAY)
    boss.web = await w.web(boss.id)
    assert.equal((await restore(vera)).status, 200)
    // One of each kind, the newest first. What came before they left had its 30 days while they were here.
    const meanwhile = [
      [
        `Boss (administration) joined "${slug}" as reader.`,
        `The administration (Boss) added the service account "Helper" to "${slug}" as reader.`,
        made('Cy'),
      ],
      3,
    ]
    assert.deepEqual(await see(), meanwhile)
    w.advance(29 * DAY)
    // Brought back again while they are here, which changes nothing: it is not another return.
    boss.web = await w.web(boss.id)
    assert.equal((await restore(vera)).status, 200)
    assert.deepEqual(await see(), meanwhile)
    w.advance(2 * DAY)
    assert.deepEqual(await see(), [[], 0])
    boss.web = await w.web(boss.id)
  })

  it('away twice with hardly a day between: what came the first time is still shown a month later', async () => {
    const DAY = 86_400_000
    const [ana, owner] = [await t.person('Ana'), await t.person('Owner')]
    const slug = await t.brain(owner)
    await w.member(slug, ana.id, 'curator')
    const see = async () => {
      const b = (await w.callWeb(await w.web(ana.id), 'GET', '/v1/me/notices')).body
      return [(b.notices as Array<{ text: string }>).map((n) => n.text), b.unread]
    }
    boss.web = await w.web(boss.id)
    await deactivate(ana)
    const named = await w.callWeb(boss.web, 'POST', `/v1/brains/${slug}/members`, {
      account: boss.id,
      role: 'curator',
    })
    assert.ok(named.status < 300, named.text)
    await restore(ana)
    w.advance(60_000)
    await deactivate(ana)
    w.advance(31 * DAY)
    boss.web = await w.web(boss.id)
    assert.equal((await restore(ana)).status, 200)
    const told = [[`Boss (administration) joined "${slug}" as curator.`], 1]
    assert.deepEqual(await see(), told)
    w.advance(29 * DAY)
    assert.deepEqual(await see(), told)
    // Here for a month, then away again: that one is over.
    w.advance(2 * DAY)
    boss.web = await w.web(boss.id)
    await deactivate(ana)
    w.advance(DAY)
    await restore(ana)
    assert.deepEqual(await see(), [[], 0])
  })

  it('what someone had not read in the month before they left waits for them too, however long they are away', async () => {
    const DAY = 86_400_000
    const [ana, owner, bot] = [await t.person('Ana'), await t.person('Owner'), await t.service('Bot13')]
    const [slug, own] = [await t.brain(owner), await t.brain(bot, owner.id)]
    for (const b of [slug, own]) await w.member(b, ana.id, 'curator')
    const see = async () => {
      const b = (await w.callWeb(await w.web(ana.id), 'GET', '/v1/me/notices')).body
      return [(b.notices as Array<{ text: string }>).map((n) => n.text), b.unread]
    }
    const name = async (who: string) => {
      const p = await t.person(who)
      boss.web = await w.web(boss.id)
      await w.callWeb(boss.web, 'POST', `/v1/brains/${slug}/members`, { account: p.id, role: 'curator' })
    }
    const made = (who: string) => `The administration (Boss) made ${who} curator of "${slug}".`
    await name('Early')
    w.advance(5 * DAY)
    await name('Read')
    await w.callWeb(await w.web(ana.id), 'POST', '/v1/me/notices/read', {
      ids: (
        (await w.callWeb(await w.web(ana.id), 'GET', '/v1/me/notices')).body.notices as Array<{
          id: string
          text: string
        }>
      )
        .filter((n) => n.text === made('Read'))
        .map((n) => n.id),
    })
    await name('Late')
    await t.byService(bot, own, 'brought13@example.com', 'reader')
    w.advance(26 * DAY)
    boss.web = await w.web(boss.id)
    await deactivate(ana)
    // Whom a service brings while they are away has its own month, and no more.
    w.advance(3_600_000)
    await t.byService(bot, own, 'away13@example.com', 'reader')
    w.advance(40 * DAY)
    boss.web = await w.web(boss.id)
    await restore(ana)
    // Early came 31 days before they left, and had its month; Read was read.
    const waits = [
      [
        `The service account "Bot13" brought into "${own}": brought13@example.com (reader, invited).`,
        made('Late'),
      ],
      2,
    ]
    assert.deepEqual(await see(), waits)
    w.advance(29 * DAY)
    assert.deepEqual(await see(), waits)
    w.advance(2 * DAY)
    assert.deepEqual(await see(), [[], 0])
    boss.web = await w.web(boss.id)
  })
  it('an invitation that passes to a curator tells them neither of a brain they do not curate nor of rights', async () => {
    const [vera, bad, max, owner] = [
      await t.person('Vera'),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Max', { isAdmin: true }),
      await t.person('Owner'),
    ]
    const [hers, also, hidden] = [await t.brain(owner), await t.brain(owner), await t.brain(owner)]
    for (const b of [hers, also]) await w.member(b, vera.id, 'curator')
    const email = 'hidden@example.com'
    await t.invite(vera, email, { brains: [{ slug: hers, role: 'reader' }] })
    const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
    const out13 = async () =>
      ((await w.db.one('SELECT left_out FROM invitations WHERE id = $1', [id]))?.left_out as unknown[]) ?? []
    await t.invite(max, email, {
      isAdmin: true,
      canCreateBrains: true,
      brains: [
        { slug: also, role: 'reader' },
        { slug: hidden, role: 'reader' },
      ],
    })
    await t.invite(bad, email, {})
    await rights(max, { isAdmin: false })
    // Held by an administrator, all that fell is there, for whoever joins.
    assert.equal((await out13()).length, 4)
    await rights(bad, { isAdmin: false })
    assert.deepEqual(await out13(), [{ brainId: await t.brainId(also), role: 'reader' }])
    const token = await resend(vera, id)
    const r = await t.accept(token)
    assert.equal(r.status, 201, r.text)
    assert.doesNotMatch(r.text, new RegExp(hidden))
    const { ask: _, ...lost } = r.body.notGiven as Json
    assert.deepEqual(lost, { brains: [also], isAdmin: false, canCreateBrains: false })
    const line = await w.db.one(
      "SELECT detail FROM audit WHERE action = 'invitation.accept' AND target = $1",
      [email],
    )
    assert.doesNotMatch(String(line?.detail), new RegExp(hidden))
  })
  it('nor does one that gives nothing any more, when somebody else invites its person', async () => {
    const [cy, vera, owner, eric] = [
      await t.person('Cy'),
      await t.person('Vera'),
      await t.person('Owner'),
      await t.person('Eric', { isAdmin: true }),
    ]
    for (const [by, told] of [
      [vera, false],
      [eric, true],
    ] as const) {
      const [a, hidden, c] = [await t.brain(owner), await t.brain(owner), await t.brain(owner)]
      for (const b of [a, hidden]) await w.member(b, cy.id, 'curator')
      await w.member(c, vera.id, 'curator')
      const email = `${t.next('dead')}@example.com`
      await t.invite(cy, email, { brains: [a, hidden].map((slug) => ({ slug, role: 'reader' })) })
      await w.db.query('DELETE FROM memberships WHERE account_id = $1 AND brain_id = $2', [
        cy.id,
        await t.brainId(hidden),
      ])
      await w.db.query('DELETE FROM brains WHERE slug = $1', [a])
      const r = await t.accept(await t.invite(by, email, { brains: [{ slug: c, role: 'reader' }] }))
      assert.equal(r.status, 201, r.text)
      assert.equal(r.text.includes(hidden), told, r.text)
    }
  })
  it('one that stays with an administrator keeps all that fell, curated by them or not', async () => {
    const [eric, bad, max, owner] = [
      await t.person('Eric', { isAdmin: true }),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Max', { isAdmin: true }),
      await t.person('Owner'),
    ]
    const [kept, lost] = [await t.brain(owner), await t.brain(owner)]
    const email = 'kept-all@example.com'
    await t.invite(max, email, { brains: [{ slug: lost, role: 'reader' }] })
    await t.invite(eric, email, { brains: [{ slug: kept, role: 'reader' }] })
    const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
    await resend(bad, id)
    await rights(max, { isAdmin: false })
    await rights(bad, { isAdmin: false })
    const r = await t.accept(await resend(eric, id))
    assert.deepEqual((r.body.notGiven as { brains: string[] }).brains, [lost])
  })
  it('nor of one that falls once it is theirs: a curator who sends it again hands out only what they may know', async () => {
    const [vera, bad, max, owner] = [
      await t.person('Vera'),
      await t.person('Bad', { isAdmin: true }),
      await t.person('Max', { isAdmin: true }),
      await t.person('Owner'),
    ]
    const [hers, hidden] = [await t.brain(owner), await t.brain(owner)]
    await w.member(hers, vera.id, 'curator')
    await w.member(hidden, max.id, 'curator')
    const email = 'later@example.com'
    await t.invite(vera, email, { brains: [{ slug: hers, role: 'reader' }] })
    const id = String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
    await t.invite(max, email, { brains: [{ slug: hidden, role: 'reader' }] })
    await t.invite(bad, email, {})
    await rights(max, { isAdmin: false })
    await rights(bad, { isAdmin: false })
    // It is Vera's, who may not send it: Max gives a brain she does not curate. Then he no longer does.
    await out(max, hidden)
    const r = await t.accept(await resend(vera, id))
    assert.equal(r.status, 201, r.text)
    assert.equal(r.body.notGiven, null, r.text)
  })

  // ── What the reviewers reproduced ──────────────────────────────────────
  it('1. a new invitation does not bring back what a service that left the brain had given', async () => {
    const bot = await t.service('Bot')
    const owner = await t.person('Owner')
    const [one, zeta] = [await t.brain(bot, owner.id), await t.brain(owner)]
    await t.byService(bot, one, 'p1@example.com', 'curator')
    assert.equal((await out(bot, one)).status, 200)
    const token = await t.invite(boss, 'p1@example.com', { brains: [{ slug: zeta, role: 'reader' }] })
    assert.equal((await t.accept(token)).status, 201)
    assert.deepEqual(
      [await t.roleOf('p1@example.com', one), await t.roleOf('p1@example.com', zeta)],
      [null, 'reader'],
    )
  })
  it('2. administrator rights stand on who gave them, not on whoever else held the invitation', async () => {
    const [a, b] = [await t.person('A', { isAdmin: true }), await t.person('B', { isAdmin: true })]
    const owner = await t.person('Owner')
    const bot = await t.service('Bot2')
    const [mine, other] = [await t.brain(bot, owner.id), await t.brain(owner)]
    const email = 'p2@example.com'
    await t.invite(a, email, { brains: [{ slug: other, role: 'reader' }] })
    await t.byService(bot, mine, email, 'reader')
    await t.invite(b, email, { isAdmin: true })
    const { token } = await t.byService(bot, mine, email, 'curator')
    await rights(b, { isAdmin: false })
    const r = await t.accept(String(token))
    assert.equal(r.status, 201, r.text)
    assert.equal((await t.account(email))?.is_admin, false)
    assert.equal((r.body.notGiven as { isAdmin: boolean }).isAdmin, true)
    assert.equal(await t.roleOf(email, other), 'reader', 'what A gave stands')
  })
  it('3. two people invited to the same two brains, each awaited by one, come in at once', async () => {
    const bot = await t.service('Bot3')
    const [ex, ey] = ['x3@example.com', 'y3@example.com']
    const [x, y] = [await t.brain(bot, ex), await t.brain(bot, ey)]
    await t.byService(bot, x, ey, 'reader')
    await t.byService(bot, y, ex, 'reader')
    const tokens: string[] = []
    for (const e of [ex, ey]) tokens.push(String(/token=([\w-]+)/.exec((await w.mailTo(e)).text)?.[1]))
    let both: Array<Promise<{ status: number; text: string }>> = []
    await w.db.tx(async (db) => {
      // Both are held where they ask for who invited them, after whatever they took of the brains.
      await db.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [bot.id])
      both = tokens.map((k) => t.accept(k))
      for (let i = 0; ; i++) {
        // Within a transaction the view stays as it was first read.
        await db.query('SELECT pg_stat_clear_snapshot()')
        const q = await db.one<{ n: number }>(
          `SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted
              AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`,
        )
        if ((q?.n ?? 0) >= 2) break
        assert.ok(i < 200, 'both should be waiting')
        await new Promise((r) => setTimeout(r, 25))
      }
    })
    assert.deepEqual(
      (await Promise.all(both)).map((r) => r.status),
      [201, 201],
    )
    assert.deepEqual([await t.roleOf(ex, x), await t.roleOf(ey, y)], ['curator', 'curator'])
    assert.deepEqual([await t.pending(x), await t.pending(y)], [null, null])
  })
  it('4. a first-curator place carried to a new invitation still stands on who gave it', async () => {
    const bot = await t.service('Bot4')
    const email = 'p4@example.com'
    const slug = await t.brain(bot, email)
    w.advance(73 * 3_600_000)
    const lone = await t.person('Max', { isAdmin: true })
    const token = await t.invite(lone, email, {})
    // Whoever invited last is out, and the link they had with them; the place was never theirs, so it stays.
    await rights(lone, { isAdmin: false })
    assert.equal((await t.accept(token)).status, 400)
    const id = String(
      (await w.db.one('SELECT id FROM invitations WHERE email = $1 AND revoked_at IS NULL', [email]))?.id,
    )
    assert.equal((await t.accept(await resend(boss, id))).status, 201)
    assert.equal(await t.roleOf(email, slug), 'curator')
  })
  it('5. someone back in the installation and out of a brain is not shown whom a service brought to it', async () => {
    const bot = await t.service('Bot5')
    const vera = await t.person('Vera')
    const owner = await t.person('Owner')
    const slug = await t.brain(bot, owner.id)
    await w.member(slug, vera.id, 'curator')
    await deactivate(vera)
    await t.byService(bot, slug, 'secret5@example.com', 'reader')
    await out(vera, slug)
    await restore(vera)
    const see = async () => (await w.callWeb(await w.web(vera.id), 'GET', '/v1/me/notices')).body
    const b = await see()
    assert.doesNotMatch(JSON.stringify(b), /secret5/)
    const texts = (b.notices as Array<{ text: string }>).map((x) => x.text)
    assert.deepEqual(texts, [`The administration (Boss) took Vera, a curator, out of "${slug}".`])
    assert.equal(b.unread, 1)
    await w.member(slug, vera.id, 'reader')
    assert.equal((await see()).unread, 1, 'a reader of it neither')
    await w.member(slug, vera.id, 'curator')
    assert.equal((await see()).unread, 2, 'its curator does')
  })

  // ── The rest of the round ──────────────────────────────────────────────
  it('a service that invites again over what no longer holds gives it anew, instead of saying it was there', async () => {
    const bot = await t.service('Bot6')
    const [vera, owner] = [await t.person('Vera'), await t.person('Owner')]
    const slug = await t.brain(bot, owner.id)
    const email = 'again@example.com'
    await w.member(slug, vera.id, 'curator')
    await t.invite(vera, email, { brains: [{ slug, role: 'curator' }] })
    const other = await t.brain(bot, owner.id)
    const taken = await t.byService(bot, other, email, 'reader')
    // Lost without anyone tidying up (as if at the same instant).
    await w.db.query('DELETE FROM memberships WHERE account_id = $1', [vera.id])
    assert.equal((await t.byService(bot, slug, email, 'reader')).status, 'invited')
    assert.equal((await t.byService(bot, slug, email, 'reader')).status, 'already')
    const r = await t.accept(String(taken.token))
    assert.equal(r.status, 201, r.text)
    assert.equal(await t.roleOf(email, slug), 'reader')
    assert.equal(r.body.notGiven, null, 'the brain is given after all')
  })
  it('a service that gives again what someone else gave makes it its own: it stands when they are gone', async () => {
    const bot = await t.service('Bot7')
    const [vera, owner] = [await t.person('Vera'), await t.person('Owner')]
    const [slug, other] = [await t.brain(bot, owner.id), await t.brain(bot, owner.id)]
    const email = 'own@example.com'
    await w.member(slug, vera.id, 'curator')
    await t.invite(vera, email, { brains: [{ slug, role: 'reader' }] })
    const { token } = await t.byService(bot, other, email, 'reader')
    assert.equal((await t.byService(bot, slug, email, 'reader')).status, 'already')
    await out(vera, slug)
    assert.equal((await t.accept(String(token))).status, 201)
    assert.equal(await t.roleOf(email, slug), 'reader')
  })
  it('a trimmed invitation is audited as such; one with nothing left, as withdrawn', async () => {
    const max = await t.person('Max', { isAdmin: true })
    const slug = await t.brain(max)
    await t.invite(max, 'trim@example.com', { isAdmin: true, brains: [{ slug, role: 'reader' }] })
    await t.invite(max, 'gone@example.com', { isAdmin: true })
    await rights(max, { isAdmin: false })
    const line = async (target: string) =>
      (await w.db.query('SELECT action, detail FROM audit WHERE target = $1 ORDER BY id', [target])).at(-1)
    assert.deepEqual(await line('trim@example.com'), {
      action: 'invitation.trim',
      detail: 'Max can no longer give administrator',
    })
    assert.deepEqual(await line('gone@example.com'), {
      action: 'invitation.revoke',
      detail: 'Max can no longer give administrator',
    })
  })
  it('sent again, it promises only what stands; with nothing left it is not sent', async () => {
    const max = await t.person('Max', { isAdmin: true })
    const slug = await t.brain(max)
    await t.invite(max, 'resend@example.com', { isAdmin: true, brains: [{ slug, role: 'reader' }] })
    await w.db.query('UPDATE accounts SET is_admin = false WHERE id = $1', [max.id])
    const row = await w.db.one("SELECT id FROM invitations WHERE email = 'resend@example.com'")
    const from = w.mails.length
    const r = await w.callWeb(boss.web, 'POST', `/v1/invitations/${row?.id}/resend`)
    assert.equal(r.status, 200, r.text)
    assert.doesNotMatch(String(w.mails.slice(from)[0]?.text), /administer/)
    await w.db.query('DELETE FROM memberships WHERE account_id = $1', [max.id])
    w.advance(120_000)
    const none = await w.callWeb(boss.web, 'POST', `/v1/invitations/${row?.id}/resend`)
    assert.deepEqual([none.status, none.body.error?.code], [409, 'invitation_closed'])
  })

  it('invitations open at the update (0052): rights with no known giver go; a grant stands on who holds it', async () => {
    const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
    const until = [...files, ...STEPS.map((s) => s.id)].filter((id) => id < '0052').sort()
    const old = await world({
      from: async (db) => {
        await migrate(db, MIGRATIONS_DIR, { until })
        await db.query(`INSERT INTO accounts (id, kind, name, email, is_admin, can_invite, created_at) VALUES
          ('acc_ad', 'person', 'Ad', 'ad@example.com', true, false, now()),
          ('acc_cu', 'person', 'Cu', 'cu@example.com', false, false, now()),
          ('acc_bot', 'service', 'Bot', NULL, false, true, now())`)
        await db.query(`INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES
          ('brn_cu', 'cured', 'Cured', 'acc_cu', now(), now()), ('brn_bot', 'botted', 'Botted', 'acc_bot', now(), now())`)
        await db.query(`INSERT INTO memberships (brain_id, account_id, role, created_at) VALUES
          ('brn_cu', 'acc_cu', 'curator', now()), ('brn_bot', 'acc_bot', 'contributor', now()),
          ('brn_cu', 'acc_bot', 'contributor', now())`)
        for (const [who, by, grants, admin] of [
          ['by-admin', 'acc_ad', [['brn_cu', 'reader']], true],
          ['by-curator', 'acc_cu', [['brn_cu', 'reader']], false],
          ['sent-again', 'acc_cu', [['brn_cu', 'reader']], false],
          ['used', 'acc_ad', [['brn_cu', 'reader']], true],
          ['withdrawn', 'acc_ad', [['brn_cu', 'reader']], true],
          // Taken over by the service from someone it does not say: only what the service itself could give stands, the
          // brain it made. Being in another one is not enough.
          [
            'by-bot',
            'acc_bot',
            [
              ['brn_cu', 'curator'],
              ['brn_bot', 'reader'],
            ],
            true,
          ],
        ] as Array<[string, string, string[][], boolean]>)
          await db.query(
            `INSERT INTO invitations (id, email, token_hash, grants, is_admin, can_create_brains, invited_by, created_at, expires_at)
             VALUES ($1, $1 || '@example.com', $2, $3, $4, $4, $5, now(), '2030-01-01')`,
            [
              who,
              hashSecret(who),
              JSON.stringify(grants.map(([brainId, role]) => ({ brainId, role }))),
              admin,
              by,
            ],
          )
        await db.query("UPDATE invitations SET resent_at = now() WHERE id = 'sent-again'")
        await db.query("UPDATE invitations SET used_at = now() WHERE id = 'used'")
        await db.query("UPDATE invitations SET revoked_at = now() WHERE id = 'withdrawn'")
      },
    })
    try {
      const u = tools(old)
      // Sent again by nobody knows whom: nobody has its link until it is sent once more.
      assert.deepEqual(
        [(await u.look('sent-again')).status, (await u.accept('sent-again')).status],
        [400, 400],
      )
      // The closed ones say what they gave, as they did.
      const closed = await old.db.query(
        `SELECT id, grants, is_admin, can_create_brains, left_out, link_by FROM invitations
          WHERE used_at IS NOT NULL OR revoked_at IS NOT NULL ORDER BY id`,
      )
      const was = {
        grants: [{ brainId: 'brn_cu', role: 'reader' }],
        is_admin: true,
        can_create_brains: true,
        left_out: [],
        link_by: null,
      }
      assert.deepEqual(closed, [
        { id: 'used', ...was },
        { id: 'withdrawn', ...was },
      ])
      const seen = await old.db.query(
        'SELECT id, link_by, revoked_at FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL ORDER BY id',
      )
      assert.deepEqual(seen, [
        { id: 'by-admin', link_by: 'acc_ad', revoked_at: null },
        { id: 'by-bot', link_by: 'acc_bot', revoked_at: null },
        { id: 'by-curator', link_by: 'acc_cu', revoked_at: null },
        { id: 'sent-again', link_by: null, revoked_at: null },
      ])
      const none = { brains: [], isAdmin: true, canCreateBrains: true, ask: ['Ad'] }
      const ad = await u.accept('by-admin')
      assert.equal(ad.status, 201, ad.text)
      assert.deepEqual(ad.body.notGiven, none)
      assert.deepEqual((await u.account('by-admin@example.com'))?.is_admin, false)
      assert.equal(await u.roleOf('by-admin@example.com', 'cured'), 'reader')
      assert.equal((await u.accept('by-curator')).body.notGiven, null)
      assert.equal(await u.roleOf('by-curator@example.com', 'cured'), 'reader')
      const bot = await u.accept('by-bot')
      assert.deepEqual(bot.body.notGiven, { ...none, brains: ['Cured'] })
      assert.deepEqual(
        [await u.roleOf('by-bot@example.com', 'cured'), await u.roleOf('by-bot@example.com', 'botted')],
        [null, 'reader'],
      )
    } finally {
      await old.close()
    }
  })
})
