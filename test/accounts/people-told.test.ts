// What the curators of a brain are told (spec rsc-brain-people-manager, after its security review): the administration
// may name, change and remove curators, itself included, and never in silence. And what does not outlive a curator: the
// invitations they sent. With the rules that no test held before: imported authors, archived brains, the brain's turn.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type Managed, ROLES, rowsOf, whyNot } from '../../web/src/lib/people.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; key: string; web: string }

describe('the curators are told', { skip: skipPg }, () => {
  let w: World
  let n = 0
  let eric: Who
  const person = async (name: string, o = {}): Promise<Who> => {
    const p = await w.person(name, o)
    return { ...p, web: await w.web(p.id) }
  }
  // A brain of its own for each test, with these curators.
  const brain = async (...curators: Who[]) => {
    n += 1
    const slug = `told-${n}`
    await w.call(curators[0]?.key ?? '', 'POST', '/v1/brains', { slug })
    for (const c of curators.slice(1)) await w.member(slug, c.id, 'curator')
    return slug
  }
  const told = async (p: Who, slug: string) =>
    (
      await w.db.query('SELECT text FROM notices WHERE account_id = $1 AND text LIKE $2 ORDER BY id', [
        p.id,
        `%${slug}%`,
      ])
    ).map((r) => String(r.text))
  const put = (by: Who, slug: string, of: Who, role: string) =>
    w.callWeb(by.web, 'PUT', `/v1/brains/${slug}/members/${of.id}`, { role })
  const add = (by: Who, slug: string, of: Who, role: string) =>
    w.callWeb(by.web, 'POST', `/v1/brains/${slug}/members`, { account: of.id, role })
  const out = (by: Who, slug: string, of: Who) =>
    w.callWeb(by.web, 'DELETE', `/v1/brains/${slug}/members/${of.id}`)
  const off = (of: Who) => w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${of.id}/remove`)
  const on = (of: Who) => w.callWeb(eric.web, 'POST', `/v1/admin/accounts/${of.id}/restore`)

  before(async () => {
    w = await world()
    eric = await person('Eric', { isAdmin: true })
  })
  after(async () => w.close())

  it('an administrator may name themselves curator: it is audited, and every curator is told', async () => {
    const [ana, vera] = [await person('Ana'), await person('Vera')]
    const slug = await brain(ana, vera)
    assert.equal((await add(eric, slug, eric, 'curator')).status, 201)
    for (const c of [ana, vera])
      assert.deepEqual(await told(c, slug), [`Eric (administration) joined "${slug}" as curator.`])
    assert.deepEqual(await told(eric, slug), [])
    const line = await w.db.one("SELECT detail FROM audit WHERE target = $1 AND action = 'member.add'", [
      eric.id,
    ])
    assert.match(String(line?.detail), /curator, by the administration/)
    // Now a curator there, they are still the administration: taking the others out is told too.
    assert.equal((await out(eric, slug, ana)).status, 200)
    const gone = `The administration (Eric) took Ana, a curator, out of "${slug}".`
    assert.equal((await told(ana, slug)).at(-1), gone)
    assert.equal((await told(vera, slug)).at(-1), gone)
  })
  it('from reader to curator by their own hand, and stepping down, are told', async () => {
    const ana = await person('Ana')
    const slug = await brain(ana)
    await w.callWeb(eric.web, 'POST', `/v1/admin/brains/${slug}/join`)
    assert.equal((await put(eric, slug, eric, 'curator')).status, 200)
    assert.equal((await put(eric, slug, eric, 'reader')).status, 200)
    assert.deepEqual((await told(ana, slug)).slice(1), [
      `The administration (Eric) made itself curator of "${slug}".`,
      `Eric gave up being curator of "${slug}".`,
    ])
  })
  it('naming, lowering and removing someone else is told to every curator, them included; nothing of the rest is', async () => {
    const [ana, bo, cy] = [await person('Ana'), await person('Bo'), await person('Cy')]
    const slug = await brain(ana)
    await add(eric, slug, cy, 'reader')
    await put(eric, slug, cy, 'contributor')
    assert.deepEqual(await told(ana, slug), [])
    await add(eric, slug, bo, 'curator')
    await put(eric, slug, bo, 'contributor')
    const both = [
      `The administration (Eric) made Bo curator of "${slug}".`,
      `The administration (Eric) changed Bo from curator to contributor of "${slug}".`,
    ]
    assert.deepEqual(await told(ana, slug), both)
    assert.deepEqual(await told(bo, slug), both)
    assert.deepEqual(await told(cy, slug), [])
    // The same role again changes nothing, and says nothing.
    await put(eric, slug, ana, 'curator')
    assert.equal((await told(ana, slug)).length, 2)
  })
  it('it goes by mail too', async () => {
    const mailed = await world()
    try {
      await mailed.setUpMail()
      const boss = await mailed.person('Eric', { isAdmin: true })
      const ana = await mailed.person('Ana')
      await mailed.call(ana.key, 'POST', '/v1/brains', { slug: 'post' })
      const bo = await mailed.person('Bo')
      await mailed.callWeb(await mailed.web(boss.id), 'POST', '/v1/brains/post/members', {
        account: bo.id,
        role: 'curator',
      })
      const to = String((await mailed.db.one('SELECT email FROM accounts WHERE id = $1', [ana.id]))?.email)
      assert.match((await mailed.mailTo(to)).text, /made Bo curator of "post"/)
    } finally {
      await mailed.close()
    }
  })
  it('deactivating a curator, and bringing them back, is told to the others', async () => {
    const [ana, vera] = [await person('Ana'), await person('Vera')]
    const slug = await brain(ana, vera)
    await off(vera)
    await on(vera)
    assert.deepEqual(await told(ana, slug), [
      `The administration (Eric) deactivated Vera, curator of ${slug}.`,
      `The administration (Eric) reactivated Vera, curator of ${slug}.`,
    ])
    assert.deepEqual(await told(vera, slug), [])
  })
  it('a curator who comes back finds what changed among the curators meanwhile, whoever did it, with no mail while away', async () => {
    const [ana, vera, bo] = [await person('Ana'), await person('Vera'), await person('Bo')]
    const slug = await brain(ana, vera)
    await off(vera)
    await add(ana, slug, bo, 'curator')
    await put(ana, slug, bo, 'reader')
    assert.deepEqual(
      (await told(ana, slug)).filter((t) => /Bo/.test(t)),
      [],
    )
    await on(vera)
    const r = await w.callWeb(await w.web(vera.id), 'GET', '/v1/me/notices')
    assert.deepEqual(
      (r.body.notices as Array<{ text: string; read: boolean }>).map((x) => [x.text, x.read]).reverse(),
      [
        [`Ana made Bo curator of "${slug}".`, false],
        [`Ana changed Bo from curator to reader of "${slug}".`, false],
      ],
    )
  })
  it('someone invited as a curator is told when they come in; a reader is not', async () => {
    const ana = await person('Ana')
    const slug = await brain(ana)
    for (const [email, role] of [
      ['nuria@example.com', 'curator'],
      ['pau@example.com', 'reader'],
    ] as const) {
      const r = await w.callWeb(eric.web, 'POST', '/v1/invitations', {
        emails: [email],
        brains: [{ slug, role }],
      })
      const link = String((r.body.invitations as Array<{ link: string }>)[0]?.link)
      const done = await w.raw('POST', '/v1/invitations/accept', {
        headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
        body: {
          token: link.split(/[/#=]/).at(-1),
          name: email.split('@')[0],
          password: 'a long enough password',
        },
      })
      assert.equal(done.status, 201, done.text)
    }
    assert.deepEqual(await told(ana, slug), [`nuria joined "${slug}" as curator, invited by Eric.`])
  })

  describe('the invitations of whoever no longer curates', () => {
    const open = async (email: string) =>
      w.db.one<{ grants: Array<{ role: string }>; revoked_at: Date | null }>(
        'SELECT grants, revoked_at FROM invitations WHERE email = $1',
        [email],
      )
    const inviteFrom = async (by: Who, email: string, slugs: string[]) => {
      const r = await w.callWeb(by.web, 'POST', '/v1/invitations', {
        emails: [email],
        brains: slugs.map((slug) => ({ slug, role: 'curator' })),
      })
      assert.equal(r.status, 201, r.text)
    }
    before(async () => {
      await w.db.query('UPDATE installation SET curators_invite = true')
    })
    it('removed, lowered or deactivated: what they had sent for that brain is withdrawn, audited, and counted', async () => {
      for (const [how, end] of [
        ['removed', (s: string, p: Who) => out(eric, s, p)],
        ['lowered', (s: string, p: Who) => put(eric, s, p, 'reader')],
        ['deactivated', (_: string, p: Who) => off(p)],
      ] as const) {
        const [ana, vera] = [await person('Ana'), await person('Vera')]
        const slug = await brain(ana, vera)
        const email = `${how}@example.com`
        await inviteFrom(vera, email, [slug])
        const r = await end(slug, vera)
        const n =
          r.body.invitationsWithdrawn ??
          (r.body.member as { invitationsWithdrawn?: number })?.invitationsWithdrawn
        assert.deepEqual([r.status, n], [200, 1], `${how} ${r.text}`)
        assert.ok((await open(email))?.revoked_at, how)
        const line = await w.db.one(
          "SELECT detail FROM audit WHERE action = 'invitation.revoke' AND target = $1",
          [email],
        )
        assert.match(String(line?.detail), /no longer/, how)
      }
    })
    it('one that also gives another brain they still curate keeps that one', async () => {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const [one, two] = [await brain(ana, vera), await brain(vera)]
      await inviteFrom(vera, 'both@example.com', [one, two])
      await out(ana, one, vera)
      const left = await open('both@example.com')
      assert.equal(left?.revoked_at, null)
      assert.equal(left?.grants.length, 1)
    })
    it('those of others, and an administrator’s, who invites without curating, stay', async () => {
      const ana = await person('Ana')
      const slug = await brain(ana)
      await add(eric, slug, eric, 'curator')
      await inviteFrom(ana, 'hers@example.com', [slug])
      await inviteFrom(eric, 'boss@example.com', [slug])
      assert.equal((await out(eric, slug, eric)).status, 200)
      assert.equal((await open('hers@example.com'))?.revoked_at, null)
      assert.equal((await open('boss@example.com'))?.revoked_at, null)
    })
  })

  describe('an invitation gives what whoever sent it could still give', () => {
    const link = async (by: Who, email: string, o: Record<string, unknown>) => {
      const r = await w.callWeb(by.web, 'POST', '/v1/invitations', { emails: [email], ...o })
      assert.equal(r.status, 201, r.text)
      return String((r.body.invitations as Array<{ link: string }>)[0]?.link).split('token=')[1] as string
    }
    const accept = (token: string, name = 'Nou') =>
      w.raw('POST', '/v1/invitations/accept', {
        headers: { 'x-requested-with': 'rsc-brain-web', origin: 'http://localhost' },
        body: { token, name, password: 'a long enough password' },
      })
    const look = (token: string) => w.raw('POST', '/v1/invitations/look', { body: { token } })
    const rights = (of: Who, isAdmin: boolean) =>
      w.callWeb(eric.web, 'PATCH', `/v1/admin/accounts/${of.id}`, { isAdmin })
    // As one that was being made while its sender lost it: the withdrawal did not see it.
    const reopen = (email: string, o: { admin?: boolean; grants?: unknown } = {}) =>
      w.db.query(
        `UPDATE invitations SET revoked_at = NULL, is_admin = is_admin OR $2, grants = coalesce($3::jsonb, grants) WHERE email = $1`,
        [email, o.admin === true, o.grants ? JSON.stringify(o.grants) : null],
      )
    const grantsOf = async (email: string) =>
      (await w.db.one<{ grants: unknown }>('SELECT grants FROM invitations WHERE email = $1', [email]))
        ?.grants
    before(async () => {
      await w.db.query('UPDATE installation SET curators_invite = true')
    })

    it('losing administrator rights withdraws what only an administrator could send, and keeps the rest', async () => {
      const max = await person('Max')
      await rights(max, true)
      const slug = await brain(max)
      const other = await brain(await person('Ana'))
      const whole = await link(max, 'whole@example.com', { isAdmin: true })
      const part = await link(max, 'part@example.com', {
        isAdmin: true,
        canCreateBrains: true,
        brains: [
          { slug, role: 'reader' },
          { slug: other, role: 'curator' },
        ],
      })
      const r = await rights(max, false)
      assert.equal((r.body.account as { invitationsWithdrawn: number }).invitationsWithdrawn, 2, r.text)
      assert.equal((await accept(whole)).status, 400)
      const seen = (await look(part)).body.invitation as { brains: Array<{ slug: string }>; isAdmin: boolean }
      assert.deepEqual([seen.brains.map((b) => b.slug), seen.isAdmin], [[slug], false])
      const row = await w.db.one(
        "SELECT is_admin, can_create_brains FROM invitations WHERE email = 'part@example.com'",
      )
      assert.deepEqual([row?.is_admin, row?.can_create_brains], [false, false])
    })
    it('accepted, it gives only that, and says what it did not give and whom to ask', async () => {
      const max = await person('Max')
      await rights(max, true)
      const [mine, other] = [await brain(max), await brain(await person('Ana'))]
      const token = await link(max, 'less@example.com', {
        isAdmin: true,
        brains: [
          { slug: mine, role: 'curator' },
          { slug: other, role: 'curator' },
        ],
      })
      const grants = await grantsOf('less@example.com')
      await rights(max, false)
      await reopen('less@example.com', { admin: true, grants })
      const r = await accept(token)
      assert.equal(r.status, 201, r.text)
      assert.deepEqual(
        (r.body.brains as Array<{ slug: string }>).map((b) => b.slug),
        [mine],
      )
      assert.deepEqual(r.body.notGiven, {
        brains: [other],
        isAdmin: true,
        canCreateBrains: false,
        ask: ['Eric'],
      })
      const a = await w.db.one("SELECT id, is_admin FROM accounts WHERE email = 'less@example.com'")
      assert.equal(a?.is_admin, false)
      assert.equal((await w.db.query('SELECT 1 FROM memberships WHERE account_id = $1', [a?.id])).length, 1)
      const line = await w.db.one(
        "SELECT detail FROM audit WHERE action = 'invitation.accept' AND target = 'less@example.com'",
      )
      assert.match(String(line?.detail), /not given: administrator, curator of/)
    })
    it('all it gives still stands: nothing is said to be missing', async () => {
      const slug = await brain(await person('Ana'))
      const r = await accept(
        await link(eric, 'all@example.com', { isAdmin: true, brains: [{ slug, role: 'curator' }] }),
      )
      assert.equal(r.body.notGiven, null)
      assert.equal((r.body.account as { isAdmin: boolean }).isAdmin, true)
      await w.db.query("UPDATE accounts SET is_admin = false WHERE email = 'all@example.com'")
    })
    it('a curator lowered to contributor gives nothing more there; with nothing left the link is not valid', async () => {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const slug = await brain(ana, vera)
      const token = await link(vera, 'none@example.com', { brains: [{ slug, role: 'reader' }] })
      const grants = await grantsOf('none@example.com')
      await put(ana, slug, vera, 'contributor')
      await reopen('none@example.com', { grants })
      assert.equal((await look(token)).status, 400)
      const r = await accept(token)
      assert.deepEqual([r.status, r.body.error?.code], [400, 'invitation_invalid'])
      assert.equal(await w.db.one("SELECT 1 FROM accounts WHERE email = 'none@example.com'"), undefined)
    })
    it('accepted while its sender is being deactivated: it waits, and is refused', async () => {
      const max = await person('Max')
      await rights(max, true)
      const token = await link(max, 'flight@example.com', { isAdmin: true })
      let coming: Promise<{ status: number }> | undefined
      await w.db.tx(async (db) => {
        await db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [max.id])
        coming = accept(token)
        const early = await Promise.race([coming, new Promise((r) => setTimeout(() => r('waits'), 900))])
        assert.equal(early, 'waits')
      })
      assert.equal((await coming)?.status, 400)
    })
    it('accepted while its sender is losing the brain: it waits, and is refused', async () => {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const slug = await brain(ana, vera)
      const token = await link(vera, 'losing@example.com', { brains: [{ slug, role: 'reader' }] })
      let coming: Promise<{ status: number }> | undefined
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM brains WHERE slug = $1 FOR UPDATE', [slug])
        await db.query('DELETE FROM memberships WHERE account_id = $1', [vera.id])
        coming = accept(token)
        const early = await Promise.race([coming, new Promise((r) => setTimeout(() => r('waits'), 900))])
        assert.equal(early, 'waits')
      })
      assert.equal((await coming)?.status, 400)
    })
    it('one a service took over keeps what the administrator before gave, while they are one', async () => {
      for (const still of [true, false]) {
        const max = await person('Max')
        await rights(max, true)
        const other = await brain(await person('Ana'))
        const email = `taken-${still}@example.com`
        await link(max, email, { isAdmin: true, brains: [{ slug: other, role: 'curator' }] })
        const bot = await w.service('Inviter', { canInvite: true })
        const host = `host-${still}`
        await w.call(bot.key, 'POST', '/v1/brains', { slug: host, firstCurator: max.id })
        await w.setUpMail()
        const r = await w.call(bot.key, 'POST', `/v1/brains/${host}/invitations`, {
          people: [{ email, role: 'reader' }],
        })
        assert.ok(r.status < 300, r.text)
        const token = String(/token=(\S+)/.exec((await w.mailTo(email)).text)?.[1])
        if (!still) await rights(max, false)
        const done = await accept(token)
        assert.equal(done.status, 201, done.text)
        assert.deepEqual(
          (done.body.brains as Array<{ slug: string }>).map((b) => b.slug).sort(),
          still ? [host, other].sort() : [host],
        )
        assert.equal((done.body.account as { isAdmin: boolean }).isAdmin, still)
        await w.db.query('UPDATE accounts SET is_admin = false WHERE email = $1', [email])
      }
    })
    it('accepting does not wait for the mail to the curators', async () => {
      await w.setUpMail()
      const ana = await person('Ana')
      const slug = await brain(ana)
      const token = await link(eric, 'quick@example.com', { brains: [{ slug, role: 'curator' }] })
      let go = () => {}
      const held = new Promise<void>((r) => {
        go = r
      })
      w.beforeMail = () => held
      const first = await Promise.race([
        accept(token),
        new Promise((r) => setTimeout(() => r('waits'), 4000)),
      ])
      w.beforeMail = undefined
      go()
      assert.notEqual(first, 'waits')
      const to = String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [ana.id]))?.email)
      assert.match((await w.mailTo(to, /curators/)).text, /joined ".*" as curator, invited by Eric/)
    })
  })

  describe('a change decided on what is no longer so', () => {
    it('the role the screen saw is not the one there is: refused, and nothing changes', async () => {
      const [ana, bo] = [await person('Ana'), await person('Bo')]
      const slug = await brain(ana)
      await w.member(slug, bo.id, 'contributor')
      const at = `/v1/brains/${slug}/members/${bo.id}`
      const late = await w.callWeb(eric.web, 'PUT', at, { role: 'curator', was: 'reader' })
      assert.deepEqual([late.status, late.body.error?.code], [409, 'role_changed'])
      assert.equal(
        late.body.error?.message,
        `The role of Bo in "${slug}" changed meanwhile: now contributor.`,
      )
      assert.equal((await w.callWeb(eric.web, 'PUT', at, { role: 'reader', was: 'contributor' })).status, 200)
      await out(ana, slug, bo)
      const back = await w.callWeb(eric.web, 'PUT', at, { role: 'contributor', was: 'reader' })
      assert.deepEqual([back.status, back.body.error?.code], [409, 'role_changed'])
      assert.equal(back.body.error?.message, `Bo is no longer in "${slug}".`)
      const there = await w.db.one(
        'SELECT 1 FROM memberships m JOIN brains b ON b.id = m.brain_id WHERE b.slug = $1 AND m.account_id = $2',
        [slug, bo.id],
      )
      assert.equal(there, undefined)
      assert.equal((await w.callWeb(eric.web, 'PUT', at, { role: 'reader', was: 'boss' })).status, 400)
    })
  })

  describe('what the screen promises, and who was away', () => {
    it('an administrator raising themselves to contributor is told; lowering themselves is not', async () => {
      const ana = await person('Ana')
      const slug = await brain(ana)
      await w.callWeb(eric.web, 'POST', `/v1/admin/brains/${slug}/join`)
      await put(eric, slug, eric, 'contributor')
      await put(eric, slug, eric, 'reader')
      assert.deepEqual((await told(ana, slug)).slice(1), [
        `The administration (Eric) made itself contributor of "${slug}".`,
      ])
    })
    it('a service account added, and an administrator who joined to purge, reach whoever was away', async () => {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const slug = await brain(ana, vera)
      const e = await w.call(ana.key, 'POST', `/v1/brains/${slug}/entries`, {
        type: 'learning',
        title: 'To purge',
        content: 'Something that should not be here.',
      })
      await off(vera)
      await w.callWeb(eric.web, 'POST', '/v1/admin/services', {
        name: 'One',
        brains: [{ slug, role: 'reader' }],
      })
      const two = await w.service('Two')
      await w.callWeb(eric.web, 'POST', `/v1/brains/${slug}/members`, { account: two.id, role: 'reader' })
      const entry = String((e.body.receipt as { entryId: string }).entryId)
      const purge = await w.callWeb(eric.web, 'POST', `/v1/entries/${entry}/purge`, { reason: 'Private' })
      assert.equal(purge.status, 200, purge.text)
      for (const c of [ana, vera])
        assert.deepEqual(
          (await told(c, slug)).filter((t) => !/activated/.test(t)),
          [
            `The administration (Eric) added the service account "One" to "${slug}" as reader.`,
            `The administration (Eric) added the service account "Two" to "${slug}" as reader.`,
            `Eric (administration) joined "${slug}" as a reader.`,
          ],
        )
    })
    it('the notice of a deactivation names only the brains its reader curates', async () => {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const [shared, hers] = [await brain(ana, vera), await brain(vera)]
      await off(vera)
      const all = await w.db.query('SELECT text FROM notices WHERE account_id = $1', [ana.id])
      assert.deepEqual(
        all.map((r) => r.text),
        [`The administration (Eric) deactivated Vera, curator of ${shared}.`],
      )
      assert.ok(!all.some((r) => String(r.text).includes(hers)))
    })
    it('marking some notices as read leaves the others, and never someone else’s', async () => {
      const [ana, vera, bo] = [await person('Ana'), await person('Vera'), await person('Bo')]
      const slug = await brain(ana, vera)
      await add(eric, slug, bo, 'curator')
      await put(eric, slug, bo, 'reader')
      const list = async (of: Who) =>
        (await w.callWeb(of.web, 'GET', '/v1/me/notices')).body.notices as Array<{
          id: string
          read: boolean
        }>
      const [mine, theirs] = [await list(ana), await list(vera)]
      const r = await w.callWeb(ana.web, 'POST', '/v1/me/notices/read', { ids: [mine[0]?.id, theirs[0]?.id] })
      assert.deepEqual([r.status, r.body.read], [200, 1])
      // What is unread comes first, so it is never out of reach behind what was read.
      assert.deepEqual(
        (await list(ana)).map((n) => [n.id, n.read]),
        [
          [mine[1]?.id, false],
          [mine[0]?.id, true],
        ],
      )
      assert.ok((await list(vera)).every((n) => !n.read))
      assert.equal((await w.callWeb(ana.web, 'POST', '/v1/me/notices/read', { ids: ['x'] })).status, 400)
      assert.equal((await w.callWeb(ana.web, 'POST', '/v1/me/notices/read')).body.read, 1)
    })
    it('a notice is shown for 30 days, and counted while it is shown; an older one stays only in the database', async () => {
      const ana = await person('Ana')
      const day = 86_400_000
      const at = (days: number) => new Date(w.now.getTime() - days * day)
      const put = (days: number, text: string) =>
        w.db.query(
          "INSERT INTO notices (account_id, at, kind, text) VALUES ($1, $2, 'curators.changed', $3)",
          [ana.id, at(days), text],
        )
      const see = async () => {
        const b = (await w.callWeb(ana.web, 'GET', '/v1/me/notices')).body
        return { texts: (b.notices as Array<{ text: string }>).map((n) => n.text), unread: b.unread }
      }
      await put(29, 'of 29 days')
      await put(31, 'of 31 days')
      assert.deepEqual(await see(), { texts: ['of 29 days'], unread: 1 })
      const kept = await w.db.query('SELECT read_at FROM notices WHERE account_id = $1', [ana.id])
      assert.deepEqual(kept, [{ read_at: null }, { read_at: null }])
      // More than one answer carries: all of them are counted.
      for (let i = 0; i < 55; i++) await put(1, `n ${i}`)
      const many = await see()
      assert.deepEqual([many.texts.length, many.unread], [50, 56])
      await w.callWeb(ana.web, 'POST', '/v1/me/notices/read')
      assert.equal((await see()).unread, 0)
    })
    it('who may not change the members does not take the turns of the invitations either', async () => {
      const [ana, vera, zoe] = [await person('Ana'), await person('Vera'), await person('Zoe')]
      const slug = await brain(ana, vera)
      await w.callWeb(vera.web, 'POST', '/v1/invitations', {
        emails: ['turn@example.com'],
        brains: [{ slug, role: 'reader' }],
      })
      await w.db.tx(async (db) => {
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtext('rsc-brain invitation ' || 'turn@example.com'))",
        )
        for (const go of [put(zoe, slug, vera, 'reader'), out(zoe, slug, vera)]) {
          const r = (await Promise.race([go, new Promise((r) => setTimeout(() => r('waits'), 900))])) as {
            status: number
          }
          assert.equal(r.status, 404)
        }
      })
    })
  })

  describe('what is listed', () => {
    it('the authors of imported text are nobody to manage', async () => {
      await w.db.query(
        "INSERT INTO accounts (id, kind, name, created_at) VALUES ('acc_author', 'author', 'Old Author', now())",
      )
      const r = await w.callWeb(eric.web, 'GET', '/v1/people')
      assert.equal(r.status, 200)
      assert.doesNotMatch(r.text, /Old Author|acc_author/)
    })
    it('an archived brain stays in the list, said to be archived, for its curator and the administration', async () => {
      const ana = await person('Ana')
      const slug = await brain(ana)
      assert.equal((await w.callWeb(ana.web, 'POST', `/v1/brains/${slug}/archive`)).status, 200)
      for (const by of [ana, eric]) {
        const d = (await w.callWeb(by.web, 'GET', '/v1/people')).body as unknown as Managed
        assert.equal(d.brains.find((b) => b.slug === slug)?.status, 'archived')
        assert.deepEqual(d.people.find((p) => p.id === ana.id)?.brains, [{ slug, role: 'curator' }])
      }
    })
  })

  it('two changes to the curators of a brain take turns: the second sees what the first did', async () => {
    for (const leave of [false, true]) {
      const [ana, vera] = [await person('Ana'), await person('Vera')]
      const slug = await brain(ana, vera)
      let second: Promise<{ status: number; body: { error?: { code: string } } }> | undefined
      await w.db.tx(async (db) => {
        await db.query('SELECT id FROM brains WHERE slug = $1 FOR UPDATE', [slug])
        await db.query("UPDATE memberships SET role = 'reader' WHERE account_id = $1", [ana.id])
        second = leave ? out(vera, slug, vera) : put(eric, slug, vera, 'reader')
        const early = await Promise.race([second, new Promise((r) => setTimeout(() => r('waits'), 600))])
        assert.equal(early, 'waits')
      })
      const r = await second
      assert.deepEqual([r?.status, r?.body.error?.code], [409, 'last_curator'])
    }
  })

  it('no role is offered that the server refuses, for anyone, by the administration or by a curator', async () => {
    const [ana, bo] = [await person('Ana'), await person('Bo')]
    const bot = await w.service('Bot')
    const slug = await brain(ana)
    const other = await brain(ana)
    await w.member(slug, bot.id, 'reader')
    await w.member(slug, bo.id, 'curator')
    let tried = 0
    for (const by of [eric, ana]) {
      const see = async () => (await w.callWeb(by.web, 'GET', '/v1/people')).body as unknown as Managed
      for (const id of [eric.id, bo.id, bot.id])
        for (const at of [slug, other])
          for (const role of ROLES) {
            const d = await see()
            const row = rowsOf(d, [], by.id).find((r) => r.id === id)
            if (!row || !d.brains.some((b) => b.slug === at) || whyNot(row, at, role) !== null) continue
            tried += 1
            const has = row.brains.some((b) => b.slug === at)
            const r = has
              ? await w.callWeb(by.web, 'PUT', `/v1/brains/${at}/members/${id}`, { role })
              : await w.callWeb(by.web, 'POST', `/v1/brains/${at}/members`, { account: id, role })
            assert.ok(r.status < 300, `${row.name} ${role} ${at}: ${r.text}`)
          }
    }
    assert.ok(tried > 20, String(tried))
  })
})
