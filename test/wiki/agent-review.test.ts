// Spec rsc-brain-agent-review (CA1–CA4; plan §1): a key a curator let write to the wiki keeps a change of «Review
// later», alone, after reading it. With the permission it leaves the tray with the agent, the reason and the date;
// without it, 403 and nothing changes; never a change of its own account, whichever key or hand it came through; only
// what was read, or a conflict with what is there now. A person keeps in the web as before, and later than an agent it
// is the person's review that counts.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type AgentReview = {
  agent: string
  account: { id: string; name: string }
  keyName: string
  reason: string | null
  at: string
}
type Change = {
  id: string
  state: string
  decidedBy: string | null
  decidedAt: string | null
  agentReview: AgentReview | null
}

describe('a key keeps a change of «Review later» (spec rsc-brain-agent-review)', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let hermes: { id: string; key: string }
  let factory: { id: string; key: string }
  let coraWeb: string
  let coleWeb: string
  let source: string
  let n = 0

  const create = (address: string, body = `Text of ${address}.`) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: `About ${address}.`,
    body,
    sources: [{ entryId: source }],
    reason: 'From the journal.',
  })
  const edit = (address: string, baseRevision: number, body: string) => ({
    op: 'edit',
    address,
    baseRevision,
    body,
    reason: 'Better.',
  })
  const fresh = () => {
    n += 1
    return `p/${n}`
  }
  const letWrite = async (keyId: string) =>
    assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/wiki/writers/${keyId}`)).status, 200)
  const keyIdOf = async (accountId: string) =>
    String(
      (await w.db.one("SELECT id FROM credentials WHERE account_id = $1 AND kind = 'main'", [accountId]))?.id,
    )
  const token = async (web: string, name: string) => {
    const t = await w.callWeb(web, 'POST', '/v1/me/tokens', { name, perm: 'write', brains: ['ar'], days: 30 })
    return t.body.token as { id: string; secret: string }
  }
  const propose = async (key: string, ops: Json[], title = 'A change') => {
    const r = await w.call(key, 'POST', '/v1/brains/ar/proposals', { title, ops })
    assert.equal(r.status, 201, r.text)
    assert.match(String(r.body.undo), /^chg_/)
    return String(r.body.undo)
  }
  const read = async (key: string, id: string) => {
    const r = await w.call(key, 'GET', `/v1/wiki/changes/${id}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as { change: Change; parts: Json[]; fingerprint: string }
  }
  const send = (key: string, id: string, body: Json): Promise<Call> =>
    w.call(key, 'POST', `/v1/wiki/changes/${id}/keep`, body)
  const keep = async (key: string, id: string, reason = 'It matches the journal.') =>
    send(key, id, { fingerprint: (await read(key, id)).fingerprint, reason })
  const changeOf = async (id: string) => {
    const r = await w.callWeb(coraWeb, 'GET', `/v1/wiki/changes/${id}`)
    assert.equal(r.status, 200, r.text)
    return r.body.change as unknown as Change
  }
  const tray = async (state: string) =>
    (
      (await w.callWeb(coraWeb, 'GET', `/v1/brains/ar/wiki/changes?state=${state}&limit=200`)).body
        .items as Change[]
    ).map((c) => c.id)
  const page = async (address: string) =>
    w.db.one<{ revision: number; reviewed: number; agent: number }>(
      `SELECT p.revision, p.reviewed_revision AS reviewed, p.agent_reviewed_revision AS agent
         FROM pages p WHERE p.address = $1`,
      [address],
    )
  const refused = async (r: Call, status: number, code: string, id: string, state = 'pending_review') => {
    assert.equal(r.status, status, r.text)
    assert.equal(r.body.error?.code, code)
    assert.ok(r.body.error?.howToProceed)
    assert.equal((await changeOf(id)).state, state, 'nothing changed')
  }

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    hermes = await w.service('Hermes')
    factory = await w.service('Factory')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'ar', purpose: 'Agent review.' })
    for (const a of [cole, hermes, factory]) await w.member('ar', a.id, 'contributor')
    coraWeb = await w.web(cora.id)
    coleWeb = await w.web(cole.id)
    await letWrite(await keyIdOf(hermes.id))
    const e = await w.call(cole.key, 'POST', '/v1/brains/ar/entries', {
      type: 'learning',
      title: 'Hooks',
      content: 'Hooks matter.',
    })
    source = (e.body.receipt as { entryId: string }).entryId
  })
  after(async () => w.close())

  describe('CA1: with the permission', () => {
    it('it leaves the tray, with the agent, its owner, the reason and the date; never among a person’s', async () => {
      const a = fresh()
      const id = await propose(cole.key, [create(a)])
      w.advance(60_000)
      const r = await keep(hermes.key, id, 'Checked against the entry it cites.')
      assert.equal(r.status, 200, r.text)
      const c = r.body.change as unknown as Change
      assert.deepEqual(
        [c.state, c.decidedBy, c.decidedAt, c.agentReview],
        [
          'kept_by_agent',
          hermes.id,
          w.now.toISOString(),
          {
            agent: 'Hermes',
            account: { id: hermes.id, name: 'Hermes' },
            keyName: 'main',
            reason: 'Checked against the entry it cites.',
            at: w.now.toISOString(),
          },
        ],
      )
      assert.ok(!(await tray('pending_review')).includes(id))
      assert.ok((await tray('kept_by_agent')).includes(id))
      assert.ok(!(await tray('kept')).includes(id), 'kept is what people kept')
      const p = await page(a)
      assert.deepEqual([p?.reviewed, p?.agent], [0, 1], 'stored apart from what a person saw')
    })

    it('the audit and the activity name the key and its owner', async () => {
      const id = await propose(cole.key, [create(fresh())], 'Named')
      assert.equal((await keep(hermes.key, id)).status, 200)
      const line = await w.db.one("SELECT * FROM audit WHERE action = 'wiki.keep' AND target = $1", [id])
      assert.deepEqual([line?.actor_id, line?.outcome], [hermes.id, 'ok'])
      assert.match(String(line?.detail), /with the key main of Hermes/)
      const e = await w.db.one(
        "SELECT * FROM events WHERE kind = 'wiki.changed' AND label LIKE 'Kept by %' ORDER BY id DESC LIMIT 1",
      )
      assert.equal(e?.label, 'Kept by Hermes with the key main: Named')
      assert.equal(e?.account_id, hermes.id)
    })

    it('a reason is required, and so is the fingerprint; a secret in the reason is not stored', async () => {
      const id = await propose(cole.key, [create(fresh())])
      const { fingerprint } = await read(hermes.key, id)
      await refused(await send(hermes.key, id, { fingerprint }), 400, 'invalid_request', id)
      await refused(await send(hermes.key, id, { fingerprint, reason: '  ' }), 400, 'invalid_request', id)
      await refused(
        await send(hermes.key, id, { fingerprint, reason: 'x'.repeat(2001) }),
        400,
        'invalid_request',
        id,
      )
      await refused(await send(hermes.key, id, { reason: 'Fine.' }), 400, 'invalid_request', id)
      const secret = `ghp_${'a1B2'.repeat(9)}`
      const r = await send(hermes.key, id, { fingerprint, reason: `Fine, with ${secret}.` })
      assert.equal(r.status, 200, r.text)
      assert.ok(!r.text.includes(secret))
      assert.match(String((await changeOf(id)).agentReview?.reason), /^Fine, with /)
    })

    it('a retry with the same request key answers the same, once; the key for another request is refused', async () => {
      const id = await propose(cole.key, [create(fresh())])
      const { fingerprint } = await read(hermes.key, id)
      const body = { fingerprint, reason: 'Once.', requestKey: 'keep-1' }
      const both = await Promise.all([send(hermes.key, id, body), send(hermes.key, id, body)])
      for (const r of both) assert.equal(r.status, 200, r.text)
      assert.deepEqual(both[0]?.body, both[1]?.body)
      const lines = await w.db.query("SELECT 1 FROM audit WHERE action = 'wiki.keep' AND target = $1", [id])
      assert.equal(lines.length, 1)
      const other = await send(hermes.key, id, { ...body, reason: 'Twice.' })
      assert.deepEqual([other.status, other.body.error?.code], [409, 'request_key_reused'])
      const kept = await w.db.one("SELECT receipt FROM request_keys WHERE receipt->>'changeId' = $1", [id])
      assert.deepEqual(kept?.receipt, { changeId: id }, 'never the reason')
    })

    it('a change partly undone is kept for what stays', async () => {
      const [a, b] = [fresh(), fresh()]
      const id = await propose(cole.key, [create(a), create(b)])
      assert.equal(
        (await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, { parts: [1] })).status,
        200,
      )
      const r = await keep(hermes.key, id)
      assert.equal(r.status, 200, r.text)
      assert.equal((await page(a))?.agent, 1)
      assert.equal((await page(b))?.agent, 0)
    })
  })

  describe('CA2: without the permission', () => {
    it('403 and nothing changes: a curator’s key, a contributor’s, a read-only one; outside the brain, 404', async () => {
      const id = await propose(factory.key, [create(fresh())])
      const { fingerprint } = await read(hermes.key, id)
      const body = { fingerprint, reason: 'Let me.' }
      await refused(await send(cora.key, id, body), 403, 'web_only', id)
      await refused(await send(cole.key, id, body), 403, 'web_only', id)
      const readOnly = await w.token(cole.id, { perm: 'read' })
      await refused(await send(readOnly, id, body), 403, 'web_only', id)
      const otto = await w.person('Otto')
      const out = await send(otto.key, id, body)
      const invented = await send(hermes.key, 'chg_000000000000', body)
      assert.deepEqual([out.status, out.body.error], [404, invented.body.error])
      const nobody = await w.call(null, 'POST', `/v1/wiki/changes/${id}/keep`, body)
      assert.equal(nobody.status, 401)
    })

    it('taken back, it counts from the next request, retries included', async () => {
      const t = await token(coleWeb, 'Cole for a while')
      await letWrite(t.id)
      const id = await propose(factory.key, [create(fresh())])
      const other = await propose(factory.key, [create(fresh())])
      const { fingerprint } = await read(t.secret, id)
      const body = { fingerprint, reason: 'Mine to keep.', requestKey: 'while' }
      assert.equal((await send(t.secret, id, body)).status, 200)
      const seen = await read(t.secret, other)
      assert.ok((await w.callWeb(coraWeb, 'DELETE', `/v1/brains/ar/wiki/writers/${t.id}`)).status < 300)
      await refused(
        await send(t.secret, other, { fingerprint: seen.fingerprint, reason: 'Late.' }),
        403,
        'web_only',
        other,
      )
      assert.equal((await send(t.secret, id, body)).status, 403)
    })

    it('a person’s key is named by its own name: it is that agent, not the person', async () => {
      const t = await token(coleWeb, 'Claude at home')
      await letWrite(t.id)
      const r = await keep(t.secret, await propose(factory.key, [create(fresh())]))
      assert.equal(r.status, 200, r.text)
      const { agent, account } = (r.body.change as unknown as Change).agentReview as AgentReview
      assert.deepEqual([agent, account.name], ['Claude at home', 'Cole'])
    })

    it('an archived brain is not reviewed', async () => {
      await w.call(cora.key, 'POST', '/v1/brains', { slug: 'old', purpose: 'Old.' })
      await w.member('old', cole.id, 'contributor')
      await w.member('old', hermes.id, 'contributor')
      const k = await keyIdOf(hermes.id)
      assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/old/wiki/writers/${k}`)).status, 200)
      const e = await w.call(cole.key, 'POST', '/v1/brains/old/entries', {
        type: 'fact',
        title: 'F',
        content: 'F.',
      })
      const p = await w.call(cole.key, 'POST', '/v1/brains/old/proposals', {
        title: 'Old',
        ops: [{ ...create('x'), sources: [{ entryId: (e.body.receipt as Json).entryId }] }],
      })
      const id = String(p.body.undo)
      assert.ok((await w.callWeb(coraWeb, 'POST', '/v1/brains/old/archive')).status < 300)
      const r = await w.call(hermes.key, 'POST', `/v1/wiki/changes/${id}/keep`, {
        fingerprint: 'x',
        reason: 'R.',
      })
      assert.equal(r.status, 403, r.text)
      assert.equal((await changeOf(id)).state, 'pending_review')
    })
  })

  describe('CA3: never a change of its own account', () => {
    let one: { id: string; secret: string }
    let two: { id: string; secret: string }
    before(async () => {
      one = await token(coleWeb, 'Cole one')
      two = await token(coleWeb, 'Cole two')
      await letWrite(one.id)
      await letWrite(two.id)
    })

    it('through this key or any other key of the account', async () => {
      const id = await propose(one.secret, [create(fresh())])
      await refused(await keep(one.secret, id), 403, 'own_change', id)
      await refused(await keep(two.secret, id), 403, 'own_change', id)
      assert.equal((await keep(hermes.key, id)).status, 200)
    })

    it('nor what the person wrote in the web with that account', async () => {
      const r = await w.callWeb(coleWeb, 'POST', '/v1/brains/ar/proposals', {
        title: 'By hand',
        ops: [{ ...create(fresh()), sources: [{ url: 'https://example.com' }] }],
      })
      assert.equal(r.status, 201, r.text)
      const id = String(r.body.undo)
      await refused(await keep(one.secret, id), 403, 'own_change', id)
    })

    it('nor a proposal it wrote and somebody else applied, nor one of others it applied', async () => {
      const guard = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: guard,
        type: 'topic',
        title: 'Guard',
        summary: 'Guard.',
        body: 'Guard.',
      })
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${guard}`, { protected: true })
      const p = await w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
        title: 'Guarded',
        ops: [edit(guard, 1, 'By Cole.')],
      })
      const pid = String((p.body.proposal as Json).id)
      const review = await w.call(hermes.key, 'GET', `/v1/proposals/${pid}/review`)
      const d = await w.call(hermes.key, 'POST', `/v1/proposals/${pid}/approve`, {
        fingerprint: review.body.fingerprint,
      })
      const id = String(d.body.undo)
      assert.match(id, /^chg_/)
      await refused(await keep(one.secret, id), 403, 'own_change', id)
      await refused(await keep(hermes.key, id), 403, 'own_change', id)
      const t = await token(await w.web((await curatorOf('Dana')).id), 'Dana')
      await letWrite(t.id)
      assert.equal((await keep(t.secret, id)).status, 200, 'a third account may')
    })
    const curatorOf = async (name: string) => {
      const p = await w.person(name)
      await w.member('ar', p.id, 'curator')
      return p
    }

    it('nor an undo it made; somebody else’s undo of its own change, it may', async () => {
      const id = await propose(hermes.key, [create(fresh())])
      const before = await tray('pending_review')
      assert.equal((await w.call(one.secret, 'POST', `/v1/wiki/changes/${id}/undo`, {})).status, 200)
      const undo = (await tray('pending_review')).find((x) => !before.includes(x)) as string
      assert.match(undo, /^chg_/)
      await refused(await keep(two.secret, undo), 403, 'own_change', undo)
      assert.equal((await keep(hermes.key, undo)).status, 200)
    })

    it('nor what a service did for the person of the account, in either direction', async () => {
      const short = async (onBehalf: string) => {
        const r = await w.call(factory.key, 'POST', '/v1/keys/short', {
          writeBrain: 'ar',
          ref: 'run_1',
          agent: 'compiler',
          onBehalf,
          ttlMinutes: 30,
        })
        assert.ok(r.status < 300, r.text)
        return ((r.body.key as Json | undefined)?.secret ?? r.body.secret) as string
      }
      const forCole = await short(cole.id)
      const id = await propose(forCole, [create(fresh())])
      await refused(await keep(one.secret, id), 403, 'own_change', id)
      assert.equal((await keep(hermes.key, id)).status, 200)
      await letWrite(await keyIdOf(factory.id))
      const coles = await propose(one.secret, [create(fresh())])
      await refused(await keep(forCole, coles), 403, 'own_change', coles)
    })

    it('nor its own words that an undo of an undo put back, however many times', async () => {
      const undo = async (key: string, id: string) => {
        const before = await tray('pending_review')
        const r = await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, {})
        assert.equal(r.status, 200, r.text)
        return (await tray('pending_review')).find((x) => !before.includes(x)) as string
      }
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: 'As it was.',
      })
      let id = await propose(hermes.key, [edit(a, 1, 'By Hermes.')])
      for (let round = 0; round < 2; round++) {
        const away = await undo(one.secret, id)
        id = await undo(two.secret, away)
        assert.equal((await w.db.one('SELECT body FROM pages WHERE address = $1', [a]))?.body, 'By Hermes.')
        await refused(await keep(hermes.key, id), 403, 'own_change', id)
      }
      const dora = await w.service('Dora')
      await w.member('ar', dora.id, 'contributor')
      await letWrite(await keyIdOf(dora.id))
      assert.equal((await keep(dora.key, id)).status, 200)
    })

    it('its own change stays unreviewed under one of others it keeps, until somebody else reviews it', async () => {
      const a = fresh()
      const mine = await propose(hermes.key, [create(a)])
      const theirs = await propose(cole.key, [edit(a, 1, 'Edited by Cole.')])
      assert.equal((await keep(hermes.key, theirs)).status, 200)
      assert.equal((await page(a))?.agent, 0, 'the page still holds what nobody reviewed')
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${mine}/keep`)).status, 200)
      const p = await page(a)
      assert.deepEqual([p?.reviewed, p?.agent], [1, 2])
    })
  })

  describe('CA4: only what was read', () => {
    const conflict = async (key: string, id: string, fingerprint: string, state = 'pending_review') => {
      const r = await send(key, id, { fingerprint, reason: 'As I read it.' })
      await refused(r, 409, 'change_changed', id, state)
      const now = await read(key, id)
      const current = (r.body.error as unknown as { current: Json }).current
      assert.deepEqual(current, now, 'the current state comes back, with its fingerprint')
      assert.notEqual(now.fingerprint, fingerprint)
      return now.fingerprint
    }

    it('a page written since: a conflict with what is there now; read again, it is kept', async () => {
      const a = fresh()
      const id = await propose(cole.key, [create(a)])
      const { fingerprint } = await read(hermes.key, id)
      await propose(factory.key, [edit(a, 1, 'Changed meanwhile.')])
      const now = await conflict(hermes.key, id, fingerprint)
      assert.equal((await send(hermes.key, id, { fingerprint: now, reason: 'Read again.' })).status, 200)
    })

    it('a part undone, a page moved, and a purge, since: each a conflict', async () => {
      const [a, b] = [fresh(), fresh()]
      const id = await propose(cole.key, [create(a), create(b)])
      let { fingerprint } = await read(hermes.key, id)
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, { parts: [1] })
      fingerprint = await conflict(hermes.key, id, fingerprint, 'partly_undone')
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'move',
        address: a,
        to: `${a}/moved`,
        reason: 'Moved.',
      })
      fingerprint = await conflict(hermes.key, id, fingerprint, 'partly_undone')
      await w.db.query("UPDATE brains SET wiki_purges = wiki_purges + 1 WHERE slug = 'ar'")
      await conflict(hermes.key, id, fingerprint, 'partly_undone')
    })

    it('what is decided stays decided: undone, kept by a person, kept by an agent', async () => {
      const undone = await propose(cole.key, [create(fresh())])
      const kept = await propose(cole.key, [create(fresh())])
      const byAgent = await propose(cole.key, [create(fresh())])
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undone}/undo`, {})
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${kept}/keep`)
      await keep(hermes.key, byAgent, 'First.')
      await refused(await keep(hermes.key, undone), 409, 'already_undone', undone, 'undone')
      await refused(await keep(hermes.key, kept), 409, 'already_kept', kept, 'kept')
      await refused(await keep(hermes.key, byAgent), 409, 'already_kept', byAgent, 'kept_by_agent')
      assert.equal((await changeOf(kept)).agentReview, null)
      assert.equal((await changeOf(byAgent)).agentReview?.reason, 'First.')
    })
  })

  describe('a person, later', () => {
    it('keeping what an agent kept makes it reviewed by a person; the agent’s review stays as history', async () => {
      const a = fresh()
      const id = await propose(cole.key, [create(a)])
      await keep(hermes.key, id, 'Fine by me.')
      w.advance(60_000)
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/keep`)
      assert.equal(r.status, 200, r.text)
      const c = r.body.change as unknown as Change
      assert.deepEqual([c.state, c.decidedBy, c.agentReview?.reason], ['kept', cora.id, 'Fine by me.'])
      assert.equal((await page(a))?.reviewed, 1)
      assert.ok(!(await tray('kept_by_agent')).includes(id))
      assert.ok((await tray('kept')).includes(id))
    })

    it('a curator undoes what an agent kept, whole, as any other change', async () => {
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: 'As it was.',
      })
      const id = await propose(cole.key, [edit(a, 1, 'By an agent.')])
      assert.equal((await keep(hermes.key, id)).status, 200)
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, { comment: 'No.' })
      assert.equal(r.status, 200, r.text)
      assert.equal((await changeOf(id)).state, 'undone')
      const body = await w.db.one('SELECT body, revision, reviewed_revision FROM pages WHERE address = $1', [
        a,
      ])
      assert.deepEqual([body?.body, body?.revision, body?.reviewed_revision], ['As it was.', 3, 3])
    })

    it('a purge takes the reason away with the text', async () => {
      const admin = await w.person('Boss', { isAdmin: true })
      const a = fresh()
      const id = await propose(cole.key, [create(a, 'Marta Ruiz says hello.')])
      await keep(hermes.key, id, 'Marta Ruiz wrote it.')
      const r = await w.callWeb(await w.web(admin.id), 'POST', '/v1/brains/ar/wiki/purge', {
        address: a,
        revision: 1,
        text: ['Marta Ruiz'],
        reason: 'Personal data.',
      })
      assert.equal(r.status, 200, r.text)
      assert.ok(!String((await changeOf(id)).agentReview?.reason).includes('Marta'))
      const p = await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [a])
      assert.ok(!String(p?.r).includes('Marta'))
      const b = fresh()
      const other = await propose(cole.key, [create(b)])
      await keep(hermes.key, other, 'Quoting the proposal.')
      const pid = (await w.db.one('SELECT proposal_id FROM wiki_changes WHERE id = $1', [other]))?.proposal_id
      const q = await w.callWeb(await w.web(admin.id), 'POST', `/v1/proposals/${pid}/purge`, { reason: 'P.' })
      assert.equal(q.status, 200, q.text)
      assert.equal((await changeOf(other)).agentReview?.reason, null)
      assert.equal(
        (await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [b]))?.r,
        null,
      )
    })
  })
})
