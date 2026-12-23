// Spec rsc-brain-agent-review (CA1–CA4; plan §1): a key a curator let write to the wiki keeps a change of «Review
// later», alone, after reading it. With the permission it leaves the tray with the agent, the reason and the date;
// without it, 403 and nothing changes; never a change of its own account, whichever key or hand it came through; only
// what was read, or a conflict with what is there now. A person keeps in the web as before, and later than an agent it
// is the person's review that counts.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { Pool } from '../../src/db/db.ts'
import { markAgentReviewed } from '../../src/domain/wiki/agent-reviews.ts'
import { getChange } from '../../src/domain/wiki/changes.ts'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { outside, skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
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

  // Undoes a change with a key; the undo is a change of its own in the tray.
  const undo = async (key: string, id: string, body: Json = {}) => {
    const before = await tray('pending_review')
    const r = await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, body)
    assert.equal(r.status, 200, r.text)
    return (await tray('pending_review')).find((x) => !before.includes(x)) as string
  }
  // A page a curator wrote in the web: a person reviewed its first revision.
  const byCora = async (address: string) => {
    const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title: 'T',
      summary: 'S.',
      body: 'As it was.',
    })
    assert.equal(r.status, 201, r.text)
  }
  const bodyOf = async (address: string) =>
    (await w.db.one('SELECT body FROM pages WHERE address = $1', [address]))?.body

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
      assert.equal(e?.label, 'Kept by Hermes with the key "main": Named')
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

    it('what a service did in a job for the person of the account is the service’s: it may', async () => {
      const r = await w.call(factory.key, 'POST', '/v1/keys/short', {
        writeBrain: 'ar',
        ref: 'run_1',
        agent: 'compiler',
        onBehalf: cole.id,
        ttlMinutes: 30,
      })
      assert.ok(r.status < 300, r.text)
      const short = String((r.body.key as Json | undefined)?.secret ?? r.body.secret)
      const id = await propose(short, [create(fresh())])
      await letWrite(await keyIdOf(factory.id))
      await refused(await keep(short, id), 403, 'own_change', id)
      await refused(await keep(factory.key, id), 403, 'own_change', id)
      assert.equal((await keep(one.secret, id)).status, 200)
    })

    it('nor its own words that an undo of an undo put back, however many times', async () => {
      const a = fresh()
      await byCora(a)
      let id = await propose(hermes.key, [edit(a, 1, 'By Hermes.')])
      for (let round = 0; round < 2; round++) {
        const away = await undo(one.secret, id)
        id = await undo(two.secret, away)
        assert.equal(await bodyOf(a), 'By Hermes.')
        await refused(await keep(hermes.key, id), 403, 'own_change', id)
      }
      const dora = await w.service('Dora')
      await w.member('ar', dora.id, 'contributor')
      await letWrite(await keyIdOf(dora.id))
      assert.equal((await keep(dora.key, id)).status, 200)
    })

    it('nor its own words that a revert put back, proposed or written directly', async () => {
      await letWrite(await keyIdOf(factory.id))
      for (const how of ['propose', 'write']) {
        const a = fresh()
        await byCora(a)
        const mine = await propose(one.secret, [edit(a, 1, 'By Cole.')])
        assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${mine}/undo`, {})).status, 200)
        assert.equal(await bodyOf(a), 'As it was.')
        const ops = [
          { op: 'revert', address: a, toRevision: 2, reason: 'It was better.' },
          // Another operation on the page in the same change does not hide it.
          { op: 'edit', address: a, baseRevision: 3, title: 'Another title', reason: 'Clearer.' },
        ]
        const r = await w.call(
          factory.key,
          'POST',
          `/v1/brains/ar/${how === 'write' ? 'wiki/write' : 'proposals'}`,
          { title: 'Back', ops },
        )
        assert.ok(r.status < 300, r.text)
        const id = String(r.body.undo)
        assert.equal(await bodyOf(a), 'By Cole.')
        await refused(await keep(one.secret, id), 403, 'own_change', id)
        await refused(await keep(two.secret, id), 403, 'own_change', id)
        // Nor when what is put back is the revision that had put them back.
        const at = Number((await page(a))?.revision)
        await propose(factory.key, [edit(a, at, 'Something else.')])
        const again = await propose(factory.key, [
          { op: 'revert', address: a, toRevision: 4, reason: 'As before.' },
        ])
        assert.equal(await bodyOf(a), 'By Cole.')
        await refused(await keep(one.secret, again), 403, 'own_change', again)
        assert.equal((await keep(hermes.key, id)).status, 200, 'an account that wrote none of it may')
      }
    })

    it('nor its own words written directly, back by an undo of an undo and by a revert', async () => {
      const a = fresh()
      await byCora(a)
      const r = await w.call(one.secret, 'POST', '/v1/brains/ar/wiki/write', {
        title: 'Direct',
        ops: [edit(a, 1, 'Written by Cole.')],
      })
      assert.ok(r.status < 300, r.text)
      const mine = String(r.body.undo)
      await refused(await keep(two.secret, mine), 403, 'own_change', mine)
      const back = await undo(factory.key, await undo(factory.key, mine))
      assert.equal(await bodyOf(a), 'Written by Cole.')
      await refused(await keep(two.secret, back), 403, 'own_change', back)
      await propose(factory.key, [edit(a, 4, 'By Factory.')])
      const revert = await propose(factory.key, [
        { op: 'revert', address: a, toRevision: 2, reason: 'As it was.' },
      ])
      assert.equal(await bodyOf(a), 'Written by Cole.')
      await refused(await keep(two.secret, revert), 403, 'own_change', revert)
    })

    it('nor its own words under the revision put back, which somebody else wrote', async () => {
      const a = fresh()
      await byCora(a)
      const mine = await propose(one.secret, [edit(a, 1, 'By Cole.')])
      await propose(factory.key, [
        { op: 'edit', address: a, baseRevision: 2, title: 'By Factory', reason: 'Clearer.' },
      ])
      const away = await undo(one.secret, mine, { overwrite: [a] })
      assert.equal(await bodyOf(a), 'As it was.')
      const back = await undo(hermes.key, away)
      assert.equal(await bodyOf(a), 'By Cole.')
      await refused(await keep(one.secret, back), 403, 'own_change', back)
      // Nor through a revert to the revision that undo made.
      const revision = Number((await page(a))?.revision)
      await propose(factory.key, [edit(a, revision, 'Something else.')])
      const again = await propose(factory.key, [
        { op: 'revert', address: a, toRevision: revision, reason: 'As before.' },
      ])
      assert.equal(await bodyOf(a), 'By Cole.')
      await refused(await keep(one.secret, again), 403, 'own_change', again)
      await refused(await keep(hermes.key, again), 403, 'own_change', again)
    })

    it('nor its own words that nobody kept, though a curator wrote the page after them', async () => {
      await letWrite(await keyIdOf(factory.id))
      const a = fresh()
      await byCora(a)
      await propose(factory.key, [edit(a, 1, 'By Factory.')])
      await propose(hermes.key, [
        { op: 'edit', address: a, baseRevision: 2, title: 'A title by Hermes', reason: 'Better.' },
      ])
      const hand = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        ...edit(a, 3, 'Written by Cora.'),
      })
      assert.equal(hand.status, 201, hand.text)
      assert.equal((await page(a))?.reviewed, 4, 'the page is reviewed past them')
      const back = await propose(cole.key, [
        { op: 'revert', address: a, toRevision: 3, reason: 'As it was.' },
      ])
      assert.equal(await bodyOf(a), 'By Factory.')
      await refused(await keep(factory.key, back), 403, 'own_change', back)
    })

    it('nor its own words in a history no person has seen, as an import can leave it', async () => {
      const a = fresh()
      await byCora(a)
      const hand = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', edit(a, 1, 'Twice.'))
      assert.equal(hand.status, 201, hand.text)
      const id = (await w.db.one('SELECT id FROM pages WHERE address = $1', [a]))?.id
      await w.db.query('UPDATE page_revisions SET author_id = $2 WHERE page_id = $1 AND revision = 1', [
        id,
        cole.id,
      ])
      await w.db.query('UPDATE pages SET reviewed_revision = 0 WHERE id = $1', [id])
      await propose(factory.key, [edit(a, 2, 'By Factory.')])
      const back = await propose(factory.key, [
        { op: 'revert', address: a, toRevision: 2, reason: 'As it was.' },
      ])
      await refused(await keep(one.secret, back), 403, 'own_change', back)
    })

    it('nor its own words that a purge of the last revision left on the page', async () => {
      const a = fresh()
      await byCora(a)
      await propose(one.secret, [edit(a, 1, 'By Cole.')])
      await propose(factory.key, [edit(a, 2, 'It names Ozperson.')])
      const id = await propose(factory.key, [edit(a, 3, 'It still names Ozperson.')])
      const boss = await w.web((await w.person('Bela', { isAdmin: true })).id)
      const r = await w.callWeb(boss, 'POST', '/v1/brains/ar/wiki/purge', {
        address: a,
        revisions: [3, 4],
        text: ['Ozperson'],
        reason: 'Personal data.',
      })
      assert.equal(r.status, 200, r.text)
      assert.equal(await bodyOf(a), 'By Cole.')
      await refused(await keep(one.secret, id), 403, 'own_change', id)
      assert.equal((await keep(hermes.key, id)).status, 200)
    })

    it('what a person reviewed since does not count: putting it back is kept by who wrote what is under it', async () => {
      const a = fresh()
      await byCora(a)
      const mine = await propose(one.secret, [edit(a, 1, 'By Cole.')])
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${mine}/keep`)).status, 200)
      await propose(factory.key, [edit(a, 2, 'By Factory.')])
      const next = await propose(factory.key, [edit(a, 3, 'By Factory, again.')])
      const back = await undo(hermes.key, next)
      assert.equal(await bodyOf(a), 'By Factory.')
      assert.equal(
        (await keep(one.secret, back)).status,
        200,
        'Cole’s text under it was reviewed by a person',
      )
    })

    it('a version a curator put back over its own words is not its own: it may', async () => {
      const a = fresh()
      await byCora(a)
      const mine = await propose(one.secret, [edit(a, 1, 'By Cole.')])
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${mine}/undo`, {})).status, 200)
      const theirs = await propose(factory.key, [edit(a, 3, 'By Factory.')])
      const back = await undo(hermes.key, theirs)
      assert.equal(await bodyOf(a), 'As it was.')
      assert.equal((await keep(one.secret, back)).status, 200)
    })

    it('what a service writes in the ordinary way on a page of its own words, it may', async () => {
      const a = fresh()
      await byCora(a)
      await propose(one.secret, [edit(a, 1, 'By Cole.')])
      const id = await propose(factory.key, [edit(a, 2, 'By Factory.')])
      assert.equal((await keep(one.secret, id)).status, 200)
      assert.equal((await page(a))?.agent, 0, 'and the page still says its own waits')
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

  describe('a page is reviewed by an agent only while nothing waits on it', () => {
    const webUndo = async (id: string, parts: number[]) => {
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, { parts })
      assert.equal(r.status, 200, r.text)
    }
    const read = async (address: string) => {
      const r = (await w.call(cole.key, 'GET', `/v1/brains/ar/pages/${address}`)).body
      const p = r.page as { unreviewed: boolean; reviewedByAgent: boolean }
      return [p.unreviewed, p.reviewedByAgent, r.agentReview === null]
    }

    before(async () => letWrite(await keyIdOf(factory.id)))

    it('a curator undoes one of its two pages: the other waits again with it, until it is kept again', async () => {
      const [a, b] = [fresh(), fresh()]
      const id = await propose(cole.key, [create(a), create(b)])
      assert.equal((await keep(hermes.key, id)).status, 200)
      assert.deepEqual(await read(a), [true, true, false])
      await webUndo(id, [1])
      assert.equal((await changeOf(id)).state, 'partly_undone')
      assert.deepEqual(await read(a), [true, false, true], 'nobody’s review stands on it')
      const waiting = await w.call(cole.key, 'GET', '/v1/brains/ar/wiki/pages?unreviewed=1&limit=200')
      const item = (waiting.body.items as Array<{ address: string; reviewedByAgent: boolean }>).find(
        (x) => x.address === a,
      )
      assert.equal(item?.reviewedByAgent, false)
      assert.equal((await keep(hermes.key, id, 'What stays is right.')).status, 200)
      assert.deepEqual(await read(a), [true, true, false])
    })

    it('one a person kept stays seen by a person: they saw it, and undid the rest themselves', async () => {
      const [a, b] = [fresh(), fresh()]
      const id = await propose(cole.key, [create(a), create(b)])
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/keep`)).status, 200)
      await webUndo(id, [1])
      assert.deepEqual(await read(a), [false, false, true])
    })

    it('a change partly undone waits under one the agent keeps; the page it no longer touches is not held back', async () => {
      const [a, b] = [fresh(), fresh()]
      const under = await propose(cole.key, [create(a), create(b)])
      const onA = await propose(factory.key, [edit(a, 1, 'A, by Factory.')])
      // The second page is undone, so what comes after on it stands on nothing that waits.
      await webUndo(under, [1])
      const again = await propose(factory.key, [create(b, 'Again.')])
      assert.equal((await keep(hermes.key, onA)).status, 200)
      assert.equal((await keep(hermes.key, again)).status, 200)
      assert.deepEqual(await read(a), [true, false, true], 'partly undone still waits under it')
      assert.deepEqual(await read(b), [true, true, false])
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${under}/keep`)).status, 200)
      assert.deepEqual(await read(a), [true, true, false], 'kept, it waits no more')
    })

    it('an undone part does not wait, though the rest of its change does: what an agent keeps after it counts', async () => {
      const [a, b] = [fresh(), fresh()]
      await byCora(a)
      const under = await propose(cole.key, [edit(a, 1, 'By Cole.'), create(b)])
      const away = await undo(factory.key, under, { parts: [0] })
      assert.equal((await changeOf(under)).state, 'partly_undone')
      assert.equal((await keep(hermes.key, away)).status, 200)
      assert.deepEqual(await read(a), [true, true, false])
      assert.deepEqual(await read(b), [true, false, true])
    })

    it('what waits below a person’s review does not hold back what an agent keeps above it', async () => {
      const a = fresh()
      await propose(cole.key, [create(a)])
      const theirs = await propose(cole.key, [edit(a, 1, 'Seen by Cora.')])
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${theirs}/keep`)).status, 200)
      const id = await propose(factory.key, [edit(a, 2, 'By Factory.')])
      assert.equal((await keep(hermes.key, id)).status, 200)
      assert.deepEqual(await read(a), [true, true, false])
    })

    it('the number of changes that wait goes down when an agent keeps one', async () => {
      const count = async () =>
        Number(
          /"pendingReview":(\d+)/.exec((await w.call(cora.key, 'GET', '/v1/brains/ar')).text)?.[1] ??
            Number.NaN,
        )
      const id = await propose(cole.key, [create(fresh())])
      const n = await count()
      assert.ok(n > 0)
      assert.equal((await keep(hermes.key, id)).status, 200)
      assert.equal(await count(), n - 1)
    })
  })

  describe('at the same time, on the same wiki', () => {
    const ROUNDS = 12
    let boss: string
    before(async () => {
      boss = await w.web((await w.person('Berta', { isAdmin: true })).id)
      await letWrite(await keyIdOf(factory.id))
    })
    // A page of the brain, purged of a word while the others work: every round has its own.
    const purgePage = async (word: string) => {
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: `It says ${word}.`,
      })
      return () =>
        w.callWeb(boss, 'POST', '/v1/brains/ar/wiki/purge', {
          address: a,
          revision: 1,
          text: [word],
          reason: 'Personal data.',
        })
    }
    const against = async (
      name: string,
      prepare: (word: string) => Promise<() => Promise<Call>>,
      also: string[] = [],
    ) => {
      for (let i = 0; i < ROUNDS; i++) {
        const word = `${name}word${i}`
        const purge = await purgePage(word)
        // Given the word, the job holds it in what it locks, so the purge has to write there too.
        const job = await prepare(word)
        const [p, j] = await Promise.all([purge(), job()])
        assert.equal(p.status, 200, `${name}, round ${i}, the purge: ${p.text}`)
        assert.ok(
          j.status < 300 || also.includes(String(j.body.error?.code)),
          `${name}, round ${i}: ${j.status} ${j.text}`,
        )
      }
    }

    it('a page purge and a person who keeps, undoes, protects, sets or writes: both end', async () => {
      const web =
        (path: string, body: Json = {}) =>
        () =>
          w.callWeb(coraWeb, 'POST', path, body)
      await against('keep', async () =>
        web(`/v1/wiki/changes/${await propose(cole.key, [create(fresh())])}/keep`),
      )
      await against(
        'undo',
        async () => web(`/v1/wiki/changes/${await propose(cole.key, [create(fresh())])}/undo`),
        ['change_changed'],
      )
      await against('write', async () =>
        web('/v1/brains/ar/wiki/changes', { ...create(fresh()), sources: [] }),
      )
      await against('protect', async () => {
        const a = fresh()
        await byCora(a)
        return () => w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
      })
      const set = (usageNote: string) =>
        w.callWeb(coraWeb, 'PUT', '/v1/brains/ar/wiki/settings', { usageNote })
      await against('set', async (word) => {
        assert.equal((await set(`A note about ${word}.`)).status, 200)
        return () => set('Short.')
      })
    })

    it('a page purge takes nothing before the brain: who has it, without the turn, ends first', async () => {
      const word = 'Zembla'
      const purge = await purgePage(word)
      const note = (usageNote: string) =>
        w.callWeb(coraWeb, 'PUT', '/v1/brains/ar/wiki/settings', { usageNote })
      assert.equal((await note(`A note about ${word}.`)).status, 200)
      let purging: Promise<Call> | undefined
      // What saving the settings does, with the purge arriving halfway.
      await w.db.tx(async (db) => {
        const brain = await db.one("SELECT id FROM brains WHERE slug = 'ar' FOR SHARE")
        purging = purge()
        await new Promise((r) => setTimeout(r, 400))
        await db.query("UPDATE wiki_settings SET usage_note = 'Short.' WHERE brain_id = $1", [brain?.id])
      })
      assert.equal((await purging)?.status, 200)
      const now = await w.db.one(
        "SELECT usage_note FROM wiki_settings s JOIN brains b ON b.id = s.brain_id WHERE b.slug = 'ar'",
      )
      assert.equal(now?.usage_note, 'Short.')
    })

    it('a page purge and a key that keeps, undoes, proposes, writes, decides or withdraws: both end', async () => {
      const post = (key: string, path: string, body: Json) => () => w.call(key, 'POST', path, body)
      const brain = '/v1/brains/ar'
      // Read before the purge, so the keep may find that its fingerprint moved.
      await against('agentkeep', async () => {
        const id = await propose(cole.key, [create(fresh())])
        const { fingerprint } = await read(hermes.key, id)
        return post(hermes.key, `/v1/wiki/changes/${id}/keep`, { fingerprint, reason: 'Right.' })
      }, ['change_changed'])
      await against(
        'agentundo',
        async () =>
          post(hermes.key, `/v1/wiki/changes/${await propose(cole.key, [create(fresh())])}/undo`, {}),
        ['change_changed'],
      )
      await against('propose', async () =>
        post(cole.key, `${brain}/proposals`, { title: 'P', ops: [create(fresh())] }),
      )
      await against('agentwrite', async () =>
        post(hermes.key, `${brain}/wiki/write`, { title: 'W', ops: [create(fresh())] }),
      )
      const held = async (word = 'nothing') => {
        const a = fresh()
        await byCora(a)
        await w.callWeb(coraWeb, 'PUT', `${brain}/protection/${a}`, { protected: true })
        const p = await w.call(cole.key, 'POST', `${brain}/proposals`, {
          title: `Held, about ${word}`,
          ops: [edit(a, 1, 'By Cole.')],
        })
        return String((p.body.proposal as Json).id)
      }
      await against('decide', async () => {
        const id = await held()
        const { fingerprint } = (await w.call(hermes.key, 'GET', `/v1/proposals/${id}/review`)).body
        return post(hermes.key, `/v1/proposals/${id}/approve`, { fingerprint })
      }, ['proposal_changed'])
      await against('withdraw', async (word) =>
        post(cole.key, `/v1/proposals/${await held(word)}/withdraw`, {}),
      )
    })

    // The turn of the wiki, held while `during` runs.
    const holding = async (during: () => Promise<void>) => {
      await w.db.tx(async (db) => {
        await wikiTurn(db, String((await db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id))
        await outside(during)
      })
    }
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

    it('protecting a page waits for whoever is writing the wiki', async () => {
      const a = fresh()
      await byCora(a)
      let protecting: Promise<Call> | undefined
      let ended = false
      await holding(async () => {
        protecting = w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
        void protecting.then(() => {
          ended = true
        })
        await pause(300)
        assert.equal(ended, false)
      })
      assert.equal((await protecting)?.status, 200)
    })

    it('whoever may not do it is told at once, without waiting: an outsider learns nothing from the wait', async () => {
      const outsider = await w.person('Otto')
      const reader = await w.person('Rita')
      await w.member('ar', reader.id, 'reader')
      const ottoWeb = await w.web(outsider.id)
      const a = fresh()
      const id = await propose(factory.key, [create(a)])
      const pid = (await w.db.one('SELECT proposal_id AS id FROM wiki_changes WHERE id = $1', [id]))?.id
      const brain = '/v1/brains/ar'
      const body = { title: 'P', ops: [create(fresh())] }
      await holding(async () => {
        const all = Promise.all([
          send(outsider.key, id, { fingerprint: 'x', reason: 'x' }),
          w.callWeb(ottoWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
          w.call(outsider.key, 'POST', `${brain}/proposals`, body),
          w.call(outsider.key, 'POST', `${brain}/wiki/write`, body),
          w.call(outsider.key, 'POST', `/v1/proposals/${pid}/withdraw`),
          w.callWeb(ottoWeb, 'POST', `/v1/proposals/${pid}/approve`, { fingerprint: 'x' }),
          w.callWeb(ottoWeb, 'PUT', `${brain}/protection/${a}`, { protected: true }),
          w.callWeb(ottoWeb, 'POST', `${brain}/wiki/changes`, edit(a, 1, 'x')),
          w.callWeb(ottoWeb, 'PUT', `${brain}/wiki/debates`, { a, b: 'x', known: true }),
          w.call(reader.key, 'POST', `${brain}/proposals`, body),
          w.call(reader.key, 'POST', `${brain}/wiki/write`, body),
          send(cole.key, id, { fingerprint: 'x', reason: 'x' }),
        ])
        const said = await Promise.race([all, pause(5000).then(() => null)])
        assert.deepEqual(
          said?.map((r) => r.status),
          [...Array(9).fill(404), 403, 403, 403],
        )
      })
    })

    it('a keep and an undo of the same change: one, then the other finds it', async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const a = fresh()
        const id = await propose(cole.key, [create(a)])
        const { fingerprint } = await read(hermes.key, id)
        const jobs = [
          () => send(hermes.key, id, { fingerprint, reason: 'Right.' }),
          () => w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
        ]
        const done = await Promise.all((i % 2 ? jobs : jobs.toReversed()).map((f) => f()))
        const [k, u] = (i % 2 ? done : done.toReversed()) as [Call, Call]
        assert.equal(u.status, 200, u.text)
        assert.ok(k.status === 200 || k.body.error?.code === 'already_undone', k.text)
        assert.equal((await changeOf(id)).state, 'undone')
        assert.equal((await w.db.one('SELECT status FROM pages WHERE address = $1', [a]))?.status, 'retired')
      }
    })

    it('taking the permission back waits for a keep that already asked for it', async () => {
      const k = await token(coleWeb, 'Cole in a hurry')
      await letWrite(k.id)
      const id = await propose(factory.key, [create(fresh())])
      const { fingerprint } = await read(k.secret, id)
      const sha = createHash('sha256').update('held').digest('hex')
      const order: string[] = []
      let both: Promise<[Call, Call]> | undefined
      // The turn of its request key, held here, stops the keep once it has its permission.
      await w.db.tx(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${k.id}:${sha}`])
        const kept = send(k.secret, id, { fingerprint, reason: 'Right.', requestKey: 'held' })
        void kept.then(() => order.push('kept'))
        await new Promise((r) => setTimeout(r, 300))
        const revoked = w.callWeb(coraWeb, 'DELETE', `/v1/brains/ar/wiki/writers/${k.id}`)
        void revoked.then(() => order.push('revoked'))
        both = Promise.all([kept, revoked])
        await new Promise((r) => setTimeout(r, 300))
        assert.deepEqual(order, [], 'neither ends before the other’s turn')
      })
      const [kept, revoked] = (await both) as [Call, Call]
      assert.equal(kept.status, 200, kept.text)
      assert.ok(revoked.status < 300, revoked.text)
    })

    it('a page edited while the change is read, after its words: keeping with what was read is refused', async () => {
      const a = fresh()
      const id = await propose(cole.key, [create(a)])
      let edits = 0
      const db: Pool = {
        ...w.db,
        query: (async (sql: string, params?: unknown[]) => {
          const rows = await w.db.query(sql, params)
          // The words of the parts have just been read: another key writes in the page before the rest is.
          if (/FROM page_revisions WHERE page_id = \$1 AND revision = ANY/.test(sql) && edits++ === 0)
            await propose(factory.key, [edit(a, 1, 'Written meanwhile.')])
          return rows
        }) as Pool['query'],
      }
      const seen = await getChange({ db, clock: w.clock, who: await principalOfKey(w, hermes.key) }, id)
      assert.equal(edits, 1)
      assert.ok(!JSON.stringify(seen.parts).includes('Written meanwhile.'))
      const r = await send(hermes.key, id, { fingerprint: seen.fingerprint, reason: 'Right.' })
      await refused(r, 409, 'change_changed', id)
    })

    it('a keep and taking the permission back: kept before it, or refused after it; never after', async () => {
      const k = await token(coleWeb, 'Cole on and off')
      for (let i = 0; i < ROUNDS; i++) {
        await letWrite(k.id)
        const id = await propose(factory.key, [create(fresh())])
        const { fingerprint } = await read(k.secret, id)
        const jobs = [
          () => send(k.secret, id, { fingerprint, reason: 'Right.' }),
          () => w.callWeb(coraWeb, 'DELETE', `/v1/brains/ar/wiki/writers/${k.id}`),
        ]
        const done = await Promise.all((i % 2 ? jobs : jobs.toReversed()).map((f) => f()))
        const [kept, revoked] = (i % 2 ? done : done.toReversed()) as [Call, Call]
        assert.ok(revoked.status < 300, revoked.text)
        assert.ok(kept.status === 200 || kept.body.error?.code === 'web_only', kept.text)
        assert.equal((await changeOf(id)).state, kept.status === 200 ? 'kept_by_agent' : 'pending_review')
      }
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

    it('a merge elsewhere that repoints a link of the page, without a new revision of it: a conflict', async () => {
      const [a, from, into] = [fresh(), fresh(), fresh()]
      for (const x of [from, into]) await byCora(x)
      const id = await propose(cole.key, [{ ...create(a), links: [{ kind: 'related', to: from }] }])
      const { fingerprint } = await read(hermes.key, id)
      const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'merge',
        address: into,
        from,
        body: 'Both.',
        reason: 'The same.',
      })
      assert.equal(r.status, 201, r.text)
      assert.equal((await page(a))?.revision, 1, 'the page itself has no new revision')
      await conflict(hermes.key, id, fingerprint)
    })

    it('a reason of exactly 2000 characters is kept whole; one more is refused', async () => {
      const id = await propose(cole.key, [create(fresh())])
      const { fingerprint } = await read(hermes.key, id)
      const reason = 'ñ'.repeat(2000)
      const over = await send(hermes.key, id, { fingerprint, reason: `${reason}.` })
      await refused(over, 400, 'invalid_request', id)
      assert.equal((await send(hermes.key, id, { fingerprint, reason })).status, 200)
      assert.equal((await changeOf(id)).agentReview?.reason, reason)
    })

    it('what is decided stays decided: undone, kept by a person, kept by an agent', async () => {
      const undone = await propose(cole.key, [create(fresh())])
      const kept = await propose(cole.key, [create(fresh())])
      const byAgent = await propose(cole.key, [create(fresh())])
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undone}/undo`, {})
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${kept}/keep`)
      await keep(hermes.key, byAgent, 'First.')
      await refused(await keep(hermes.key, undone), 409, 'already_undone', undone, 'undone')
      for (const [id, state] of [
        [kept, 'kept'],
        [byAgent, 'kept_by_agent'],
      ] as const) {
        const again = await keep(hermes.key, id)
        await refused(again, 409, 'already_kept', id, state)
        const { current } = again.body.error as unknown as { current: { change: Change } }
        assert.deepEqual(current, { change: await changeOf(id) }, 'it says who reviewed it, and why')
      }
      assert.equal((await changeOf(kept)).agentReview, null)
      assert.equal((await changeOf(byAgent)).agentReview?.reason, 'First.')
    })
  })

  describe('a purged proposal leaves nothing behind', () => {
    let bossWeb: string
    before(async () => {
      bossWeb = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    })
    const purge = async (id: string) => {
      const pid = (
        await w.db.one(
          `SELECT coalesce(c.proposal_id, l.proposal_id) AS id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
            WHERE c.id = $1`,
          [id],
        )
      )?.id
      const r = await w.callWeb(bossWeb, 'POST', `/v1/proposals/${pid}/purge`, { reason: 'Personal data.' })
      assert.equal(r.status, 200, r.text)
    }
    // Every place of the wiki and its activity that could still say it.
    const left = async (word: string) =>
      (
        await w.db.query<{ at: string }>(
          `SELECT 'wiki_log' AS at FROM wiki_log WHERE concat_ws(' ', summary, reason) ILIKE $1
           UNION ALL SELECT 'page_revisions' FROM page_revisions WHERE concat_ws(' ', reason, note) ILIKE $1
           UNION ALL SELECT 'pages' FROM pages WHERE agent_reviewed_reason ILIKE $1
           UNION ALL SELECT 'wiki_changes' FROM wiki_changes WHERE concat_ws(' ', comment, agent_reviewed_reason) ILIKE $1
           UNION ALL SELECT 'proposals' FROM proposals WHERE concat_ws(' ', title, reason) ILIKE $1
           UNION ALL SELECT 'events' FROM events WHERE label ILIKE $1
           UNION ALL SELECT 'request_keys' FROM request_keys WHERE receipt::text ILIKE $1
           UNION ALL SELECT 'entries' FROM entries WHERE concat_ws(' ', title, content) ILIKE $1
           UNION ALL SELECT 'audit' FROM audit WHERE detail ILIKE $1`,
          [`%${word}%`],
        )
      ).map((x) => x.at)

    it('nor in the undo of it an agent kept, however many undos later', async () => {
      const id = await propose(factory.key, [create(fresh())], 'About Quillonia')
      const t = await token(coleWeb, 'Cole undoes')
      await letWrite(t.id)
      let last = id
      for (const round of [1, 2, 3]) {
        last = await undo(t.secret, last, { comment: `Quillonia, round ${round}.` })
        assert.equal((await keep(hermes.key, last, `Quillonia, seen ${round}.`)).status, 200)
      }
      assert.ok((await left('Quillonia')).length > 5)
      await purge(id)
      assert.deepEqual(await left('Quillonia'), [])
      const c = await changeOf(last)
      assert.deepEqual(
        [c.state, c.agentReview?.agent, c.agentReview?.reason],
        ['kept_by_agent', 'Hermes', null],
      )
    })

    it('nor in undos whose line does not name the proposal, however many: what is written after names it', async () => {
      const t = await token(coleWeb, 'Cole undoes too')
      await letWrite(t.id)
      const id = await propose(factory.key, [create(fresh())], 'About Ruritanix')
      let last = id
      for (const n of [1, 2, 3, 4]) last = await undo(t.secret, last, { comment: `Ruritanix, round ${n}.` })
      // As v0.9 stored them: from the second on, nothing says which proposal they come from.
      await w.db.query(
        `UPDATE wiki_log SET proposal_id = NULL WHERE kind = 'undo' AND summary LIKE 'Undone: Undone: %About Ruritanix'`,
      )
      await w.db.query(
        "UPDATE events SET target_id = NULL WHERE kind = 'wiki.changed' AND label LIKE 'Undone: Undone: %About Ruritanix'",
      )
      await w.db.query(
        `UPDATE page_revisions r SET proposal_id = NULL FROM wiki_change_parts x
          WHERE x.change_id = $1 AND r.page_id = x.page_id AND r.kind = 'undo'`,
        [id],
      )
      assert.equal((await keep(hermes.key, last, 'Ruritanix, seen.')).status, 200)
      const of = await w.db.one('SELECT proposal_id AS id FROM wiki_changes WHERE id = $1', [id])
      const said = await w.db.one("SELECT target_id AS id FROM events WHERE label LIKE 'Kept by%Ruritanix'")
      assert.deepEqual(said, of)
      const web = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${last}/undo`, {
        comment: 'Ruritanix, by hand.',
      })
      assert.equal(web.status, 200, web.text)
      const line = await w.db.one(
        "SELECT proposal_id AS id FROM wiki_log WHERE reason = 'Ruritanix, by hand.'",
      )
      assert.deepEqual(line, of)
      await purge(id)
      assert.deepEqual(await left('Ruritanix'), [])
    })

    it('a keep sent with what was read before the purge is a conflict, and stores nothing', async () => {
      const applied = await propose(factory.key, [create(fresh())], 'About Sylvarnia')
      const other = await propose(factory.key, [create(fresh())], 'Also about Sylvarnia')
      const undone = await undo(await writerOf('Cole again'), other)
      for (const id of [applied, undone]) {
        const { fingerprint } = await read(hermes.key, id)
        await purge(id)
        const r = await send(hermes.key, id, { fingerprint, reason: 'Sylvarnia, as I read it.' })
        await refused(r, 409, 'change_changed', id)
      }
      assert.deepEqual(await left('Sylvarnia'), [])
    })
    const writerOf = async (name: string) => {
      const t = await token(coleWeb, name)
      await letWrite(t.id)
      return t.secret
    }

    it('an undo that waited behind a purge is refused, with nothing written; sent again, it is done', async () => {
      const a = fresh()
      await byCora(a)
      const id = await propose(factory.key, [edit(a, 1, 'It names Freedonix.')], 'About Freedonix')
      const other = await propose(factory.key, [create(fresh())], 'About something else')
      const page = () =>
        w.callWeb(bossWeb, 'POST', '/v1/brains/ar/wiki/purge', {
          address: a,
          revision: 2,
          text: ['Freedonix'],
          reason: 'Personal data.',
        })
      const web = (x: string, body: Json) => w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${x}/undo`, body)
      const key = (x: string, body: Json) => w.call(hermes.key, 'POST', `/v1/wiki/changes/${x}/undo`, body)
      for (const [purging, undoing, change] of [
        [() => purge(id), web, id],
        [page, key, other],
      ] as const) {
        const body = { comment: 'Freedonix is wrong.', requestKey: `behind-${change}` }
        let both: Promise<[unknown, Call]> | undefined
        await w.db.tx(async (db) => {
          await wikiTurn(db, String((await db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id))
          const p = outside<Promise<unknown>>(purging)
          await new Promise((r) => setTimeout(r, 300))
          both = Promise.all([p, outside(() => undoing(change, body))])
          await new Promise((r) => setTimeout(r, 300))
        })
        const [, r] = (await both) as [unknown, Call]
        await refused(r, 409, 'change_changed', change)
        assert.equal(((r.body.error as unknown as Json).current as { change: Change }).change.id, change)
        assert.deepEqual(await left('Freedonix'), [])
        const again = await undoing(change, { ...body, comment: 'It is wrong.' })
        assert.equal(again.status, 200, again.text)
      }
      assert.deepEqual(await left('Freedonix'), [])
    })

    it('the corrections its return and its undos left go, edited since or not; one that only names it stays', async () => {
      const guard = fresh()
      await byCora(guard)
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${guard}`, { protected: true })
      const r = await w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
        title: 'About Krakovix',
        ops: [create(fresh()), create(fresh()), edit(guard, 1, 'Protected.')],
      })
      const pid = String((r.body.proposal as Json).id)
      const id = String(r.body.undo)
      const { fingerprint } = (await w.callWeb(coraWeb, 'GET', `/v1/proposals/${pid}/review`)).body
      const back = await w.callWeb(coraWeb, 'POST', `/v1/proposals/${pid}/return`, {
        fingerprint,
        comment: 'Krakovix, not here.',
      })
      assert.equal(back.status, 200, back.text)
      for (const part of [0, 1])
        assert.equal(
          (
            await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {
              parts: [part],
              comment: `Krakovix, part ${part}.`,
            })
          ).status,
          200,
        )
      const taught = await w.db.query(
        "SELECT id FROM entries WHERE type = 'correction' AND content LIKE 'Krakovix%' ORDER BY created_at, id",
      )
      assert.equal(taught.length, 3)
      const change = (entry: unknown, body: Json) =>
        w.callWeb(coraWeb, 'PATCH', `/v1/entries/${entry}`, { baseRevision: 1, ...body })
      const edited = await change(taught[0]?.id, { title: 'Krakovix, said better', refs: [] })
      assert.equal(edited.status, 200, edited.text)
      const mine: string[] = []
      for (const ref of [pid, id]) {
        const c = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/corrections', {
          title: `Undone: by hand, about ${ref}`,
          content: 'Written by Cora.',
        })
        assert.equal(c.status, 201, c.text)
        mine.push(String((c.body.receipt as Json).entryId))
        assert.equal((await change(mine.at(-1), { refs: [ref] })).status, 200)
      }
      // One a person wrote in the same words, and one a service relays, which may name it from the start.
      const words = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/corrections', {
        title: 'Undone: by hand',
        content: `Written by Cora.\n\nUndone parts of change ${id}: x.`,
      })
      const relayed = await w.call(factory.key, 'POST', '/v1/brains/ar/corrections/relay', {
        title: 'Undone: relayed',
        content: 'Written by Cora.',
        refs: [pid],
        onBehalf: cora.id,
      })
      for (const c of [words, relayed]) {
        assert.equal(c.status, 201, c.text)
        mine.push(String((c.body.receipt as Json).entryId))
      }
      await purge(id)
      assert.deepEqual(await left('Krakovix'), [])
      const kept = await w.db.query(
        'SELECT state, left(content, 16) AS content FROM entries WHERE id = ANY($1)',
        [mine],
      )
      assert.deepEqual(
        kept.map((x) => ({ ...x })),
        Array(4).fill({ state: 'active', content: 'Written by Cora.' }),
      )
    })

    it('a purge of a page empties the operation that wrote it, never the one an undo of it happens to number', async () => {
      const [a, b] = [fresh(), fresh()]
      await byCora(a)
      await byCora(b)
      // Two operations on one page and one on the other: the part of `b` is the second, its operation the third.
      const id = await propose(factory.key, [
        edit(a, 1, 'One.'),
        { op: 'link', address: a, kind: 'related', to: b, reason: 'They go together.' },
        edit(b, 1, 'It names Nambix.'),
      ])
      await undo(hermes.key, id)
      const last = await w.db.one('SELECT revision FROM pages WHERE address = $1', [b])
      const r = await w.callWeb(bossWeb, 'POST', '/v1/brains/ar/wiki/purge', {
        address: b,
        revisions: [2, Number(last?.revision)],
        text: ['Nambix'],
        reason: 'Personal data.',
      })
      assert.equal(r.status, 200, r.text)
      const ops = await w.db.query(
        `SELECT o.op -> 'purged' AS purged FROM proposal_ops o JOIN wiki_changes c ON c.proposal_id = o.proposal_id
          WHERE c.id = $1 ORDER BY o.idx`,
        [id],
      )
      assert.deepEqual(
        ops.map((x) => x.purged),
        [null, null, true],
      )
    })

    it('it waits for whoever is reviewing in the wiki, so the reason is not copied to a page behind it', async () => {
      const a = fresh()
      const under = await propose(cole.key, [create(a)])
      const id = await propose(factory.key, [edit(a, 1, 'By Factory.')], 'About Umbravia')
      assert.equal((await keep(hermes.key, id, 'Umbravia, as its source says.')).status, 200)
      assert.equal((await page(a))?.agent, 0, 'Cole’s change still waits under it')
      // A person keeps the one under it: the page takes the agent's review, and the purge comes before that is stored.
      let purging: Promise<void> | undefined
      await w.db.tx(async (db) => {
        await wikiTurn(db, String((await db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id))
        await db.query("UPDATE wiki_changes SET state = 'kept' WHERE id = $1", [under])
        await markAgentReviewed(db, under)
        purging = outside(() => purge(id))
        await new Promise((r) => setTimeout(r, 400))
      })
      await purging
      assert.equal((await page(a))?.agent, 2)
      assert.deepEqual(await left('Umbravia'), [])
    })

    it('it takes the «Kept by» lines of its own changes, and nothing of a later review', async () => {
      const kept = async () =>
        (await w.db.query("SELECT label FROM events WHERE label LIKE 'Kept by %: About %via'")).map((x) =>
          String(x.label).replace(/^.*: About /, ''),
        )
      const a = fresh()
      const first = await propose(factory.key, [create(a)], 'About Vexilvia')
      assert.equal((await keep(hermes.key, first, 'Fine.')).status, 200)
      const later = await propose(factory.key, [edit(a, 1, 'Better.')], 'About Wolvia')
      assert.equal((await keep(hermes.key, later, 'Better, as its source says.')).status, 200)
      assert.deepEqual((await kept()).sort(), ['Vexilvia', 'Wolvia'])
      await purge(first)
      assert.deepEqual(await kept(), ['Wolvia'])
      assert.equal((await changeOf(first)).agentReview?.reason, null)
      assert.equal((await changeOf(later)).agentReview?.reason, 'Better, as its source says.')
      const p = await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [a])
      assert.equal(p?.r, 'Better, as its source says.')
    })

    it('a keep and a purge at the same time: whichever is first, the reason does not stay', async () => {
      for (const first of ['keep', 'purge', 'keep', 'purge', 'keep', 'purge']) {
        const id = await propose(factory.key, [create(fresh())], 'About Tarkovia')
        const { fingerprint } = await read(hermes.key, id)
        const jobs = {
          keep: () => send(hermes.key, id, { fingerprint, reason: 'Tarkovia, as I read it.' }),
          purge: () => purge(id),
        }
        const [a, b] = first === 'keep' ? [jobs.keep, jobs.purge] : [jobs.purge, jobs.keep]
        const done = await Promise.all([a(), b()])
        const kept = done.find((x) => x !== undefined) as Call
        assert.ok(kept.status === 200 || kept.body.error?.code === 'change_changed', kept.text)
        assert.deepEqual(await left('Tarkovia'), [])
      }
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
