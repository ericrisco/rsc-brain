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
