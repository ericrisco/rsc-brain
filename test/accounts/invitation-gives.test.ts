// Who gave each thing of an invitation, and whether they still can (spec rsc-brain-people-manager, third security round).
// One rule, src/domain/invitation-gives.ts, read by everything that opens, accepts, merges, carries, takes over or trims an
// invitation. The table crosses who gives, what happens and what was given, with the answer written by hand; after it,
// the faults the reviewers reproduced, each as they did.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { skipPg } from '../helpers/pg.ts'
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

  for (const giver of Object.keys(THINGS) as Giver[])
    for (const thing of THINGS[giver])
      it(`${giver} gives ${thing}: after each of ${EVENTS.length} turns of events`, async () => {
        for (const event of EVENTS) {
          const say = `${giver} gives ${thing}, then ${event}`
          const email = `${t.next('table')}@example.com`
          const owner = await t.person('Owner')
          const g =
            giver === 'service'
              ? await t.service(t.next('Giver'))
              : await t.person('Giver', { isAdmin: giver === 'administrator' })
          const first = thing === 'first curator'
          const slug = giver === 'service' ? await t.brain(g, first ? email : owner.id) : await t.brain(owner)
          if (giver === 'curator') await w.member(slug, g.id, 'curator')
          let token: string
          if (first) token = String(/token=([\w-]+)/.exec((await w.mailTo(email)).text)?.[1])
          else if (giver === 'service') token = String((await t.byService(g, slug, email, thing)).token)
          else
            token = await t.invite(
              g,
              email,
              thing === 'administrator'
                ? { isAdmin: true }
                : thing === 'creating brains'
                  ? { canCreateBrains: true }
                  : { brains: [{ slug, role: thing }] },
            )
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
    // Whoever invited last is out; the place was never theirs.
    await rights(lone, { isAdmin: false })
    assert.equal((await t.accept(token)).status, 201)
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
    const { hashSecret } = await import('../../src/auth/secrets.ts')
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
          ('brn_cu', 'acc_cu', 'curator', now()), ('brn_bot', 'acc_bot', 'contributor', now())`)
        for (const [who, by, grants, admin] of [
          ['by-admin', 'acc_ad', [['brn_cu', 'reader']], true],
          ['by-curator', 'acc_cu', [['brn_cu', 'reader']], false],
          // Taken over by the service from someone it does not say: only what the service itself could give stands.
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
      },
    })
    try {
      const u = tools(old)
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
