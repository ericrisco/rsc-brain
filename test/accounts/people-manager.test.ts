// The people manager (spec rsc-brain-people-manager): what the server sends to each role, and who may change what.
// The administration sees everyone in every brain; a curator only the people of the brains they curate, and nothing
// that says another brain, or someone's place in it, exists; everyone else is refused. Nobody raises their own role.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Person = {
  id: string
  kind: string
  name: string
  email: string | null
  status: string
  brains: Array<{ slug: string; role: string }>
  lastSeenAt: string | null
  rights: { isAdmin: boolean; canCreateBrains: boolean } | null
}
type People = {
  scope: string
  brains: Array<{ slug: string; name: string; status: string; yourRole: string | null }>
  people: Person[]
}

describe('the people manager', { skip: skipPg }, () => {
  let w: World
  const who: Record<string, { id: string; key: string }> = {}
  const web: Record<string, string> = {}
  const id = (n: string) => (who[n] as { id: string }).id
  const emailOf = async (n: string) =>
    String((await w.db.one('SELECT email FROM accounts WHERE id = $1', [id(n)]))?.email)
  const read = async (n: string) => {
    const r = await w.callWeb(String(web[n]), 'GET', '/v1/people')
    assert.equal(r.status, 200, r.text)
    return { ...(r.body as unknown as People), text: r.text }
  }
  const setRole = (n: string, slug: string, target: string, role: string) =>
    w.callWeb(String(web[n]), 'PUT', `/v1/brains/${slug}/members/${id(target)}`, { role })
  const roleOf = async (slug: string, n: string) =>
    (
      await w.db.one(
        'SELECT m.role FROM memberships m JOIN brains b ON b.id = m.brain_id WHERE b.slug = $1 AND m.account_id = $2',
        [slug, id(n)],
      )
    )?.role ?? null

  // yt: Ana cures, Bruno writes, Rita reads, and a runner. vault (secret): Vera cures, Bruno and Zoe are in it.
  before(async () => {
    w = await world()
    who.eric = await w.person('Eric', { isAdmin: true })
    for (const n of ['Ana', 'Bruno', 'Rita', 'Vera', 'Zoe', 'Olga'])
      who[n.toLowerCase()] = await w.person(n, { canCreateBrains: ['Ana', 'Vera'].includes(n) })
    for (const n of Object.keys(who)) web[n] = await w.web(id(n))
    who.runner = await w.service('Runner')
    await w.call(who.ana?.key ?? '', 'POST', '/v1/brains', { slug: 'yt', name: 'Our channel' })
    await w.call(who.vera?.key ?? '', 'POST', '/v1/brains', { slug: 'vault', name: 'Hidden vault' })
    await w.member('yt', id('bruno'), 'contributor')
    await w.member('yt', id('rita'), 'reader')
    await w.member('yt', id('runner'), 'contributor')
    await w.member('vault', id('bruno'), 'curator')
    await w.member('vault', id('zoe'), 'reader')
  })
  after(async () => w.close())

  describe('who is refused the list', () => {
    it('a contributor, a reader and someone in no brain are refused, and the refusal names nobody', async () => {
      for (const n of ['rita', 'zoe', 'olga']) {
        const r = await w.callWeb(String(web[n]), 'GET', '/v1/people')
        assert.deepEqual([r.status, r.body.error?.code], [403, 'forbidden'], n)
        assert.doesNotMatch(r.text, /vault|Vera|Ana|@example/)
      }
    })
    it('a key never reads it, neither an administrator’s, a curator’s nor a service’s', async () => {
      for (const n of ['eric', 'ana', 'runner']) {
        const r = await w.call(who[n]?.key ?? '', 'GET', '/v1/people')
        assert.deepEqual([r.status, r.body.error?.code], [403, 'web_only'], n)
      }
      assert.equal((await w.call(null, 'GET', '/v1/people')).status, 401)
    })
  })

  describe('what a curator is sent', () => {
    it('only the people of the brains they curate, each only with those brains', async () => {
      const r = await read('ana')
      assert.equal(r.scope, 'brains')
      assert.deepEqual(r.brains, [{ slug: 'yt', name: 'Our channel', status: 'active', yourRole: 'curator' }])
      assert.deepEqual(r.people.map((p) => p.name).sort(), ['Ana', 'Bruno', 'Rita', 'Runner'])
      const bruno = r.people.find((p) => p.name === 'Bruno')
      assert.deepEqual(bruno?.brains, [{ slug: 'yt', role: 'contributor' }])
      assert.equal(bruno?.email, await emailOf('bruno'))
    })
    it('nothing in the answer says that another brain exists, or that anyone is in it', async () => {
      const { text } = await read('ana')
      assert.doesNotMatch(text, /vault|Hidden|Vera|Zoe|Eric|Olga/)
      const vault = await w.db.one("SELECT id FROM brains WHERE slug = 'vault'")
      assert.ok(!text.includes(String(vault?.id)))
    })
    it('no rights in the installation, not even their own, nor that someone is an administrator', async () => {
      await w.member('yt', id('eric'), 'reader')
      const r = await read('ana')
      assert.ok(r.people.some((p) => p.name === 'Eric'))
      for (const p of r.people) assert.equal(p.rights, null, p.name)
      await w.db.query('DELETE FROM memberships WHERE account_id = $1', [id('eric')])
    })
    it('the last time is that of the brains they curate: never what someone did elsewhere', async () => {
      const elsewhere = await w.call(who.bruno?.key ?? '', 'POST', '/v1/brains/vault/entries', {
        type: 'learning',
        title: 'Not yours',
        content: 'Written in the vault.',
      })
      assert.equal(elsewhere.status, 201, elsewhere.text)
      const seen = async (n: string) =>
        (await read(n)).people.find((p) => p.name === 'Bruno')?.lastSeenAt ?? null
      assert.equal(await seen('ana'), null)
      assert.ok(await seen('eric'), 'the administration does see it')
      w.advance(3_600_000)
      await w.call(who.bruno?.key ?? '', 'POST', '/v1/brains/yt/entries', {
        type: 'learning',
        title: 'Yours',
        content: 'Written in the channel.',
      })
      const here = await seen('ana')
      assert.equal(here, w.now.toISOString())
      w.advance(3_600_000)
      await w.call(who.bruno?.key ?? '', 'POST', '/v1/brains/vault/entries', {
        type: 'learning',
        title: 'Not yours again',
        content: 'Written in the vault later.',
      })
      assert.equal(await seen('ana'), here)
    })
    it('someone deactivated shows as such, without their email', async () => {
      const gone = await w.person('Gone')
      await w.member('yt', gone.id, 'reader')
      await w.callWeb(String(web.eric), 'POST', `/v1/admin/accounts/${gone.id}/remove`)
      const p = (await read('ana')).people.find((x) => x.name === 'Gone')
      assert.deepEqual([p?.status, p?.email], ['removed', null])
      await w.db.query('DELETE FROM memberships WHERE account_id = $1', [gone.id])
    })
    it('it ends at once when they stop being a curator', async () => {
      await w.member('yt', id('vera'), 'curator')
      assert.deepEqual((await read('vera')).brains.map((b) => b.slug).sort(), ['vault', 'yt'])
      await setRole('ana', 'yt', 'vera', 'reader')
      const r = await read('vera')
      assert.deepEqual(
        r.brains.map((b) => b.slug),
        ['vault'],
      )
      assert.doesNotMatch(r.text, /yt|Rita|Runner/)
      await w.callWeb(String(web.ana), 'DELETE', `/v1/brains/yt/members/${id('vera')}`)
    })
  })

  describe('what a curator may not change', () => {
    it('in a brain they do not curate: the answer is that of a brain that does not exist', async () => {
      const tries = (slug: string) => [
        ['GET', `/v1/brains/${slug}/members`],
        ['POST', `/v1/brains/${slug}/members`, { account: id('rita'), role: 'reader' }],
        ['PUT', `/v1/brains/${slug}/members/${id('zoe')}`, { role: 'curator' }],
        ['PUT', `/v1/brains/${slug}/members/${id('ana')}`, { role: 'curator' }],
        ['DELETE', `/v1/brains/${slug}/members/${id('zoe')}`],
      ]
      const real = tries('vault')
      for (const [i, none] of tries('nothing-here').entries()) {
        const a = await w.callWeb(String(web.ana), ...(real[i] as [string, string, unknown]))
        const b = await w.callWeb(String(web.ana), ...(none as [string, string, unknown]))
        assert.equal(a.status, 404, String(real[i]))
        assert.deepEqual(a.body, b.body)
      }
      assert.equal(await roleOf('vault', 'zoe'), 'reader')
      assert.equal(await roleOf('vault', 'ana'), null)
    })
    it('anyone’s rights, status, password link, keys or connected apps, their own included', async () => {
      for (const target of ['bruno', 'ana']) {
        const at = `/v1/admin/accounts/${id(target)}`
        for (const [method, path, body] of [
          ['PATCH', at, { isAdmin: true }],
          ['PATCH', at, { canCreateBrains: true }],
          ['POST', `${at}/remove`, undefined],
          ['POST', `${at}/restore`, undefined],
          ['POST', `${at}/reset-link`, undefined],
          ['GET', `${at}/keys`, undefined],
          ['GET', `${at}/apps`, undefined],
        ] as const) {
          const r = await w.callWeb(String(web.ana), method, path, body)
          assert.equal(r.status, 403, `${method} ${path}`)
        }
      }
      for (const path of ['/v1/admin/accounts', '/v1/admin/brains', '/v1/admin/authors'])
        assert.equal((await w.callWeb(String(web.ana), 'GET', path)).status, 403, path)
    })
  })

  describe('nobody raises their own role', () => {
    it('a contributor and a reader cannot, nor anyone else’s', async () => {
      for (const [n, target] of [
        ['rita', 'rita'],
        ['rita', 'bruno'],
      ] as const) {
        assert.equal((await setRole(n, 'yt', target, 'curator')).status, 403)
      }
      assert.deepEqual([await roleOf('yt', 'rita'), await roleOf('yt', 'bruno')], ['reader', 'contributor'])
    })
    it('an administrator reads a brain by joining it, and goes no further by their own hand while it has a curator', async () => {
      const mine = `/v1/brains/yt/members`
      for (const role of ['curator', 'contributor']) {
        const add = await w.callWeb(String(web.eric), 'POST', mine, { account: id('eric'), role })
        assert.deepEqual([add.status, add.body.error?.code], [403, 'forbidden'], role)
        assert.match(String(add.body.error?.howToProceed), /Ana/)
      }
      const named = await w.callWeb(String(web.eric), 'POST', '/v1/admin/brains/yt/curator', {
        account: await emailOf('eric'),
      })
      assert.equal(named.status, 403)
      assert.equal(await roleOf('yt', 'eric'), null)
      assert.equal((await w.callWeb(String(web.eric), 'POST', '/v1/admin/brains/yt/join')).status, 200)
      assert.equal((await setRole('eric', 'yt', 'eric', 'curator')).status, 403)
      assert.equal((await setRole('eric', 'yt', 'eric', 'contributor')).status, 403)
      assert.equal(await roleOf('yt', 'eric'), 'reader')
      // A curator gives it; and stepping down is always theirs.
      assert.equal((await setRole('ana', 'yt', 'eric', 'contributor')).status, 200)
      assert.equal((await setRole('eric', 'yt', 'eric', 'reader')).status, 200)
      await w.callWeb(String(web.eric), 'DELETE', `/v1/brains/yt/members/${id('eric')}`)
    })
  })

  describe('what the administration sees and does', () => {
    it('everyone, in every brain, with their rights; without reading what those brains hold', async () => {
      const r = await read('eric')
      assert.equal(r.scope, 'installation')
      assert.deepEqual(
        r.brains.map((b) => [b.slug, b.yourRole]),
        [
          ['vault', null],
          ['yt', null],
        ],
      )
      assert.deepEqual(r.people.find((p) => p.name === 'Bruno')?.brains, [
        { slug: 'vault', role: 'curator' },
        { slug: 'yt', role: 'contributor' },
      ])
      assert.deepEqual(r.people.find((p) => p.name === 'Eric')?.rights, {
        isAdmin: true,
        canCreateBrains: true,
      })
      assert.deepEqual(r.people.find((p) => p.name === 'Olga')?.brains, [])
      assert.equal(r.people.find((p) => p.name === 'Runner')?.kind, 'service')
      assert.equal((await w.callWeb(String(web.eric), 'GET', '/v1/brains/yt')).status, 404)
    })
    it('adds, changes and removes in a brain they are not in; it is in the audit, and still does not let them read', async () => {
      const add = await w.callWeb(String(web.eric), 'POST', '/v1/brains/yt/members', {
        account: id('olga'),
        role: 'reader',
      })
      assert.equal(add.status, 201, add.text)
      assert.equal((await setRole('eric', 'yt', 'olga', 'contributor')).status, 200)
      const del = await w.callWeb(String(web.eric), 'DELETE', `/v1/brains/yt/members/${id('olga')}`)
      assert.equal(del.status, 200)
      const log = await w.db.query(
        'SELECT action, detail FROM audit WHERE actor_id = $1 AND target = $2 ORDER BY id',
        [id('eric'), id('olga')],
      )
      assert.deepEqual(
        log.map((l) => l.action),
        ['member.add', 'member.role', 'member.remove'],
      )
      assert.match(String(log[0]?.detail), /by the administration/)
      assert.match(String(log[2]?.detail), /by the administration/)
      assert.equal((await w.callWeb(String(web.eric), 'GET', '/v1/brains/yt/entries')).status, 404)
    })
    it('names a curator where none is left, themselves included', async () => {
      const lone = await w.person('Lone', { canCreateBrains: true })
      await w.call(lone.key, 'POST', '/v1/brains', { slug: 'orphan' })
      const gone = await w.callWeb(String(web.eric), 'POST', `/v1/admin/accounts/${lone.id}/remove`)
      assert.deepEqual(gone.body.brainsWithoutCurator, ['orphan'])
      assert.equal((await setRole('eric', 'orphan', 'eric', 'curator')).status, 200)
      assert.equal(await roleOf('orphan', 'eric'), 'curator')
    })
    it('the keys of an agent say which brains they reach', async () => {
      await w.token(id('bruno'), {
        perm: 'read',
        brainIds: [String((await w.db.one("SELECT id FROM brains WHERE slug = 'yt'"))?.id)],
      })
      const r = await w.callWeb(String(web.eric), 'GET', `/v1/admin/accounts/${id('bruno')}/keys`)
      const keys = r.body.keys as Array<{ perm: string; allBrains: boolean; brains: string[] }>
      assert.deepEqual(
        keys.map((k) => [k.perm, k.allBrains, k.brains]).sort(),
        [
          ['read', false, ['yt']],
          ['write', true, []],
        ].sort(),
      )
    })
  })

  describe('one key or app of a person', () => {
    const live = async (table: string, of: string) =>
      (await w.db.one(`SELECT revoked_at FROM ${table} WHERE id = $1`, [of]))?.revoked_at === null
    it('the administration revokes it, audited; a curator of their brain, or anyone else, is told it does not exist', async () => {
      await w.token(id('zoe'), {})
      const token = String(
        (
          await w.db.one(
            "SELECT id FROM credentials WHERE account_id = $1 AND kind = 'token' ORDER BY created_at DESC, id DESC LIMIT 1",
            [id('zoe')],
          )
        )?.id,
      )
      await w.db.query(
        `INSERT INTO oauth_clients (client_id, kind, name, redirect_uris, created_at)
         VALUES ('cli_zoe', 'dcr', 'App', '{http://127.0.0.1/cb}', now())`,
      )
      await w.db.query(
        `INSERT INTO oauth_grants (id, client_id, client_name, redirect_host, account_id, brain_ids, perm, refresh_hash, epoch, created_at, last_used_at, expires_max)
         VALUES ('app_zoe', 'cli_zoe', 'App', '127.0.0.1', $1, '{}', 'write', 'h', 1, now(), now(), now() + interval '1 day')`,
        [id('zoe')],
      )
      for (const by of ['bruno', 'vera', 'rita']) {
        for (const path of [`/v1/keys/${token}`, '/v1/admin/apps/app_zoe', '/v1/me/apps/app_zoe'])
          assert.equal((await w.callWeb(String(web[by]), 'DELETE', path)).status, 404, `${by} ${path}`)
      }
      assert.ok((await live('credentials', token)) && (await live('oauth_grants', 'app_zoe')))
      assert.equal((await w.callWeb(String(web.eric), 'DELETE', `/v1/keys/${token}`)).status, 200)
      assert.equal((await w.callWeb(String(web.eric), 'DELETE', '/v1/admin/apps/app_zoe')).status, 200)
      assert.ok(!(await live('credentials', token)) && !(await live('oauth_grants', 'app_zoe')))
      const lines = await w.db.query(
        "SELECT action FROM audit WHERE actor_id = $1 AND target IN ($2, 'app_zoe') ORDER BY id",
        [id('eric'), token],
      )
      assert.deepEqual(lines.map((l) => l.action).sort(), ['connection.revoke', 'key.revoke'])
    })
  })

  describe('what always stays', () => {
    it('a brain keeps its last active curator: a deactivated one does not count', async () => {
      await w.member('yt', id('vera'), 'curator')
      await w.callWeb(String(web.eric), 'POST', `/v1/admin/accounts/${id('vera')}/remove`)
      for (const by of ['ana', 'eric']) {
        const demote = await setRole(by, 'yt', 'ana', 'reader')
        assert.deepEqual([demote.status, demote.body.error?.code], [409, 'last_curator'], by)
        const out = await w.callWeb(String(web[by]), 'DELETE', `/v1/brains/yt/members/${id('ana')}`)
        assert.deepEqual([out.status, out.body.error?.code], [409, 'last_curator'], by)
      }
      await w.callWeb(String(web.eric), 'POST', `/v1/admin/accounts/${id('vera')}/restore`)
    })
    it('two curators stepping down at once leave one', async () => {
      const out = await Promise.all([
        setRole('ana', 'yt', 'ana', 'reader'),
        w.callWeb(await w.web(id('vera')), 'PUT', `/v1/brains/yt/members/${id('vera')}`, { role: 'reader' }),
      ])
      assert.deepEqual(out.map((o) => o.status).sort(), [200, 409])
    })
    it('the installation keeps its last administrator, and nobody deactivates themselves', async () => {
      const at = `/v1/admin/accounts/${id('eric')}`
      const down = await w.callWeb(String(web.eric), 'PATCH', at, { isAdmin: false })
      assert.deepEqual([down.status, down.body.error?.code], [409, 'last_admin'])
      assert.equal((await w.callWeb(String(web.eric), 'POST', `${at}/remove`)).status, 400)
    })
  })

  it('five hundred people come in one answer that stays quick', async () => {
    await w.db.query(
      `INSERT INTO accounts (id, kind, email, name, created_at)
         SELECT 'acc_bulk' || n, 'person', 'bulk' || n || '@example.com', 'Bulk ' || n, now() FROM generate_series(1, 500) n`,
    )
    await w.db.query(
      `INSERT INTO memberships (brain_id, account_id, role, created_at)
         SELECT b.id, 'acc_bulk' || n, 'reader', now() FROM brains b, generate_series(1, 500) n WHERE b.slug = 'yt'`,
    )
    const from = performance.now()
    const r = await read('eric')
    assert.ok(r.people.length > 500)
    assert.ok(performance.now() - from < 1500, `${Math.round(performance.now() - from)} ms`)
  })
})
