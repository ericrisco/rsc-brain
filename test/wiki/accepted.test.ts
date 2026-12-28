// Spec rsc-brain-trust-valid-keys: what comes in with a valid key is accepted on arrival (C1, C2). Nothing says it waits
// for anybody, on any channel; what does wait (a protected page, against a correction) still does, and is the only thing
// that counts (C3). No brain asks first any more (D8, C9). Undoing lives in the log of the wiki, for whoever may undo (C5).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Line = { summary: string; change: string | null; undoable: boolean; pages: string[]; kind: string }
type Change = { id: string; state: string; title: string }

describe('what comes in with a valid key is accepted', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let rita: { id: string; key: string }
  let factory: { id: string; key: string }
  let coraWeb: string
  let coleWeb: string
  let writer: string
  let source: string
  let n = 0

  const fresh = () => `p/${++n}`
  const create = (address: string, extra: Json = {}) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: `About ${address}.`,
    body: `Text of ${address} on wombatoid.`,
    sources: [{ entryId: source }],
    reason: 'From the journal.',
    ...extra,
  })
  const edit = (address: string, baseRevision: number, body: string) => ({
    op: 'edit',
    address,
    baseRevision,
    body,
    reason: 'Better.',
  })
  const get = async (path: string, key = cora.key) => {
    const r = await w.call(key, 'GET', path)
    assert.equal(r.status, 200, r.text)
    return r.body
  }
  const propose = async (key: string, ops: Json[], title = 'A change') => {
    w.advance(1000)
    const r = await w.call(key, 'POST', '/v1/brains/ok/proposals', { title, ops })
    assert.equal(r.status, 201, r.text)
    return r.body
  }
  const mcp = async (key: string, name: string, args: Json) => {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      }),
    })
    const body = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }
    const text = body.result.content[0]?.text ?? ''
    assert.equal(body.result.isError, false, text)
    return JSON.parse(text) as Json
  }
  const stats = async () =>
    (await get('/v1/brains/ok')).brain as { stats: { pendingReview: number; pendingProposals: number } }
  // The change is accepted, nobody decided on it, and no channel marks its page.
  const accepted = async (id: unknown, address: string) => {
    assert.match(String(id), /^chg_[0-9a-f]{12}$/)
    const { change } = (await get(`/v1/wiki/changes/${id}`)) as { change: Change & { decidedBy: unknown } }
    assert.deepEqual([change.state, change.decidedBy], ['accepted', null])
    const said: Array<[string, unknown]> = []
    const at = (items: unknown) => (items as Json[]).find((x) => x.address === address)
    const reading = await get(`/v1/brains/ok/pages/${address}`)
    said.push(['page', reading.page])
    said.push(['list', at((await get(`/v1/brains/ok/wiki/pages?prefix=${address}`)).items)])
    said.push(['search', at((await get('/v1/search?q=wombatoid&brains=ok&in=pages&limit=50')).items)])
    const map = (await get('/v1/brains/ok/wiki/map')).groups as Array<{ pages: Json[] }>
    said.push(['map', at(map.flatMap((g) => g.pages))])
    const copy = await w.call(cora.key, 'POST', '/v1/brains/ok/wiki/read', { addresses: [address] })
    said.push(['copy', at(copy.body.pages)])
    for (const [where, x] of said) {
      assert.ok(x, `${where}: ${address} is there`)
      const { unreviewed, reviewedByAgent } = x as Json
      assert.ok(!unreviewed && !reviewedByAgent, `${where}: ${JSON.stringify(x)}`)
    }
    const context = await get('/v1/brains/ok/context?task=wombatoid&max=128000')
    assert.ok(String(context.text).includes(`address=${address} `), 'in the context')
    assert.doesNotMatch(String(context.text), /reviewed=/)
    assert.equal((await stats()).stats.pendingReview, 0)
  }

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    rita = await w.person('Rita')
    factory = await w.service('Factory')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'ok', purpose: 'Trust.' })
    await w.member('ok', cole.id, 'contributor')
    await w.member('ok', rita.id, 'reader')
    await w.member('ok', factory.id, 'contributor')
    coraWeb = await w.web(cora.id)
    coleWeb = await w.web(cole.id)
    const t = await w.callWeb(coleWeb, 'POST', '/v1/me/tokens', {
      name: 'Cole writer',
      perm: 'write',
      brains: ['ok'],
      days: 30,
    })
    const token = t.body.token as { id: string; secret: string }
    writer = token.secret
    assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/wiki/writers/${token.id}`)).status, 200)
    const e = await w.call(cole.key, 'POST', '/v1/brains/ok/entries', {
      type: 'learning',
      title: 'Wombatoid',
      content: 'Wombatoid facts.',
    })
    source = (e.body.receipt as { entryId: string }).entryId
  })
  after(async () => w.close())

  describe('C1: by the API and by MCP', () => {
    it('a proposal by the API is accepted, and its receipt says nothing waits', async () => {
      const a = fresh()
      const r = await propose(cole.key, [create(a)])
      assert.deepEqual([r.status, r.review], ['applied', null])
      await accepted(r.undo, a)
      // And written again, by the same key.
      const again = await propose(cole.key, [edit(a, 1, 'Again on wombatoid.')])
      await accepted(again.undo, a)
    })

    it('and by MCP', async () => {
      const a = fresh()
      const r = await mcp(cole.key, 'brain_propose', { brain: 'ok', title: 'By MCP', ops: [create(a)] })
      assert.equal(r.review, null)
      await accepted(r.undo, a)
      const read = await mcp(cole.key, 'brain_page', { brain: 'ok', address: a })
      assert.deepEqual([(read.page as Json).unreviewed, (read.page as Json).reviewedByAgent], [false, false])
    })
  })

  describe('C2: every other way in', () => {
    it('a job of Factory, with the short key of its service', async () => {
      const k = await w.call(factory.key, 'POST', '/v1/keys/short', {
        writeBrain: 'ok',
        ref: 'run_1',
        agent: 'compiler',
        onBehalf: cole.id,
        ttlMinutes: 30,
      })
      const short = String((k.body.key as Json | undefined)?.secret ?? k.body.secret)
      const a = fresh()
      await accepted((await propose(short, [create(a)])).undo, a)
    })

    it('a direct write, by a key with the permission', async () => {
      const a = fresh()
      const r = await w.call(writer, 'POST', '/v1/brains/ok/wiki/write', { title: 'W', ops: [create(a)] })
      assert.equal(r.status, 201, r.text)
      await accepted(r.body.undo, a)
    })

    it('a contributor in the web', async () => {
      const a = fresh()
      const r = await w.callWeb(coleWeb, 'POST', '/v1/brains/ok/proposals', {
        title: 'By hand',
        ops: [create(a)],
      })
      assert.equal(r.status, 201, r.text)
      await accepted(r.body.undo, a)
    })

    it('what a key undoes, whole or in part: the change it undid waits for nobody either', async () => {
      const [a, b] = [fresh(), fresh()]
      const r = await propose(cole.key, [create(a), create(b)], 'Two pages')
      const undone = await w.call(writer, 'POST', `/v1/wiki/changes/${r.undo}/undo`, { parts: [1] })
      assert.equal(undone.status, 200, undone.text)
      assert.equal((undone.body.change as Change).state, 'partly_undone')
      const all = (await get('/v1/brains/ok/wiki/changes?limit=200')).items as Change[]
      assert.equal(all.find((c) => c.title.startsWith('Partly undone: '))?.state, 'accepted')
      assert.equal((await stats()).stats.pendingReview, 0)
      const page = (await get(`/v1/brains/ok/pages/${a}`)).page as Json
      assert.equal(page.unreviewed, false)
    })
  })

  describe('C3: what waits still waits, and is all that counts', () => {
    const held = async (ops: Json[], reason: string, address: string) => {
      const was = (await stats()).stats.pendingProposals
      const before = await w.db.one('SELECT revision FROM pages WHERE address = $1', [address])
      const r = await propose(cole.key, ops)
      assert.equal(r.status, 'held')
      assert.equal((r.held as Array<{ reason: string }>)[0]?.reason, reason)
      assert.deepEqual([r.undo, r.review], [null, null])
      const now = (await stats()).stats
      assert.deepEqual([now.pendingProposals, now.pendingReview], [was + 1, 0])
      assert.deepEqual(
        await w.db.one('SELECT revision FROM pages WHERE address = $1', [address]),
        before,
        'nothing was written',
      )
      return String((r.proposal as { id: string }).id)
    }

    it('a protected page; and what a key with the permission decides on it is accepted (C2)', async () => {
      const a = fresh()
      await propose(cole.key, [create(a)])
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/protection/${a}`, { protected: true })
      const id = await held([edit(a, 1, 'By an agent, on wombatoid.')], 'protected', a)
      const { fingerprint } = await get(`/v1/proposals/${id}/review`, writer)
      const ok = await w.call(writer, 'POST', `/v1/proposals/${id}/approve`, { fingerprint })
      assert.equal(ok.status, 200, ok.text)
      await accepted(ok.body.undo, a)
    })

    it('against the correction of a person', async () => {
      const a = fresh()
      await propose(cole.key, [create(a)])
      const c = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/corrections', {
        title: 'Not so',
        content: 'It is the other way round.',
        page: a,
      })
      assert.equal(c.status, 201, c.text)
      await held([edit(a, 1, 'As before.')], 'correction', a)
    })
  })

  describe('A1: a direct write by a key waits too when it goes against a correction', () => {
    type Written = {
      applied: boolean
      logId: string | null
      undo: string | null
      proposalId: string | null
      message: string | null
      revised: Array<{ index: number; address: string; revision: number }>
      held: Array<{ op: number; address: string; reason: string; detail: string }>
    }
    const write = async (ops: Json[], extra: Json = {}) => {
      w.advance(1000)
      const r = await w.call(writer, 'POST', '/v1/brains/ok/wiki/write', { title: 'Written', ops, ...extra })
      assert.equal(r.status, 201, r.text)
      return r.body as unknown as Written
    }
    const row = async (a: string) => {
      const r = await w.db.one('SELECT body, revision FROM pages WHERE address = $1', [a])
      return r && [r.body, r.revision]
    }
    const correctIt = async (page: string) => {
      const c = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/corrections', {
        title: 'Not 10',
        content: 'The price is 20.',
        page,
      })
      assert.equal(c.status, 201, c.text)
    }
    const corrected = async () => {
      const a = fresh()
      await propose(cole.key, [create(a, { body: 'Price is 10.' })])
      await correctIt(a)
      return a
    }
    const waiting = async () => (await stats()).stats.pendingProposals

    it('nothing is written; the answer says it waits, why and where, and it counts in «To review»', async () => {
      const a = await corrected()
      const was = await waiting()
      const lines = await w.db.one('SELECT count(*)::int AS n FROM wiki_log')
      const r = await write([edit(a, 1, 'Price is 10, sure.')])
      assert.deepEqual([r.applied, r.logId, r.undo, r.revised], [false, null, null, []])
      assert.deepEqual(r.held, [
        {
          op: 0,
          address: a,
          reason: 'correction',
          detail: `A person's correction points at the page "${a}": a person decides this part.`,
        },
      ])
      assert.match(String(r.proposalId), /^prp_[0-9a-f]{12}$/)
      assert.match(String(r.message), /^Nothing was written: 1 operation waits for a person/)
      assert.ok(String(r.message).includes(String(r.proposalId)))
      assert.deepEqual(await row(a), ['Price is 10.', 1])
      assert.deepEqual(await w.db.one('SELECT count(*)::int AS n FROM wiki_log'), lines)
      assert.equal(await waiting(), was + 1)
      // The curator decides it, as any other that waits.
      const { fingerprint } = (await w.callWeb(coraWeb, 'GET', `/v1/proposals/${r.proposalId}/review`)).body
      const ok = await w.callWeb(coraWeb, 'POST', `/v1/proposals/${r.proposalId}/approve`, { fingerprint })
      assert.equal(ok.status, 200, ok.text)
      assert.deepEqual(await row(a), ['Price is 10, sure.', 2])
      assert.equal(await waiting(), was)
    })

    it('the rest applies at once, but what needs a part that waits', async () => {
      const [a, free, also] = [await corrected(), fresh(), fresh()]
      const r = await write([
        create(free),
        edit(a, 1, 'Price is 10, sure.'),
        create(also),
        { op: 'link', address: a, to: also, kind: 'related', reason: 'R.' },
      ])
      assert.equal(r.applied, true)
      assert.deepEqual(
        r.revised.map((x) => [x.index, x.address, x.revision]),
        [
          [0, free, 1],
          [2, also, 1],
        ],
      )
      assert.deepEqual(
        r.held.map((h) => [h.op, h.address, h.reason]),
        [
          [1, a, 'correction'],
          [3, a, 'correction'],
        ],
      )
      assert.match(String(r.message), /^2 operations wait for a person/)
      assert.deepEqual(await row(a), ['Price is 10.', 1])
      await accepted(r.undo, free)
      const line = await w.db.one('SELECT key_name, proposal_id FROM wiki_log WHERE id = $1', [r.logId])
      assert.deepEqual({ ...line }, { key_name: 'Cole writer', proposal_id: r.proposalId })
    })

    // A write that waits in part, and one that is written whole, as their lines of the log say them.
    const halfWritten = async (reason?: string) => {
      const [a, free] = [await corrected(), fresh()]
      const r = await write([create(free), edit(a, 1, 'Price is 10, says Freedonix.')], {
        title: 'Prices of Freedonix',
        ...(reason === undefined ? {} : { reason }),
      })
      assert.deepEqual([r.applied, r.held.length], [true, 1])
      return { a, free, r }
    }
    const lineOf = async (logId: unknown) =>
      ((await get('/v1/brains/ok/wiki/log?kind=write&limit=200')).items as Json[]).find((l) => l.id === logId)

    it('what applied of it is in the log as what a key wrote directly, with its name; its undo works', async () => {
      for (const [reason, said] of [
        ['They changed.', 'They changed.'],
        [undefined, 'From the journal.'],
      ]) {
        const { free, r } = await halfWritten(reason)
        const line = await lineOf(r.logId)
        assert.ok(line, 'the filter of what keys wrote gives it')
        assert.deepEqual(
          [line.kind, line.summary, line.keyName, line.reason],
          ['write', 'Written directly by "Cole writer": Prices of Freedonix', 'Cole writer', said],
        )
        assert.equal(line.change, r.undo)
        const undo = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${r.undo}/undo`, {})
        assert.equal(undo.status, 200, undo.text)
        assert.equal(
          await w.db.one('SELECT status FROM pages WHERE address = $1', [free]).then((p) => p?.status),
          'retired',
        )
      }
    })

    it('a purge of its proposal reaches the text of the part that applied', async () => {
      const { r, free } = await halfWritten('Freedonix asked for it.')
      const boss = await w.web((await w.person('Berta', { isAdmin: true })).id)
      const purged = await w.callWeb(boss, 'POST', `/v1/proposals/${r.proposalId}/purge`, {
        reason: 'A name.',
      })
      assert.equal(purged.status, 200, purged.text)
      const line = await w.db.one('SELECT summary, reason FROM wiki_log WHERE id = $1', [r.logId])
      assert.deepEqual({ ...line }, { summary: '[purged proposal]', reason: null })
      const why = await w.db.query(
        'SELECT r.reason FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.address = $1',
        [free],
      )
      assert.deepEqual(
        why.map((x) => x.reason),
        [null],
      )
      assert.equal(
        (
          await w.db.query(
            "SELECT 1 FROM events WHERE label ~ 'Written.*Prices of Freedonix' AND target_id = $1",
            [r.proposalId],
          )
        ).length,
        0,
      )
    })

    it('a direct write does not count as an approval, whole or in part', async () => {
      const count = async () =>
        Number((await w.db.one('SELECT approvals_since AS n FROM wiki_settings LIMIT 1'))?.n ?? 0)
      const was = await count()
      await write([create(fresh())])
      assert.equal(await count(), was)
      const { a } = await halfWritten()
      const before = await count()
      assert.equal((await write([create(fresh()), edit(a, 1, 'Price is 10!')])).applied, true)
      assert.equal(await count(), before)
      await propose(cole.key, [create(fresh())])
      assert.equal(await count(), before + 1)
    })

    it('every other operation on it waits: a revert, a link taken off, a merge that takes it in, a page that contradicts it', async () => {
      const [a, b] = [fresh(), fresh()]
      await propose(cole.key, [create(b)])
      await propose(cole.key, [create(a, { body: 'Price is 9.', links: [{ kind: 'related', to: b }] })])
      await propose(cole.key, [edit(a, 1, 'Price is 10.')])
      await correctIt(a)
      for (const op of [
        { op: 'revert', address: a, toRevision: 1 },
        { op: 'unlink', address: a, to: b, kind: 'related' },
        { op: 'status', address: a, status: 'retired' },
        { op: 'merge', address: b, from: a, body: 'Both.' },
        { op: 'link', address: b, to: a, kind: 'contradicts' },
        create(fresh(), { links: [{ kind: 'supersedes', to: a }] }),
      ] as Json[]) {
        const r = await write([{ reason: 'R.', ...op }])
        assert.deepEqual([r.applied, r.held[0]?.reason], [false, 'correction'], String(op.op))
      }
      assert.deepEqual(await row(a), ['Price is 10.', 2])
    })

    it('by MCP too', async () => {
      const a = await corrected()
      const r = (await mcp(writer, 'brain_write', {
        brain: 'ok',
        title: 'By MCP',
        ops: [edit(a, 1, 'Price is 10, sure.')],
      })) as unknown as Written
      assert.deepEqual([r.applied, r.held[0]?.reason], [false, 'correction'])
      assert.deepEqual(await row(a), ['Price is 10.', 1])
    })

    it('a retry gets the same answer and waits once', async () => {
      const [a, free] = [await corrected(), fresh()]
      const was = await waiting()
      const send = () => write([create(free), edit(a, 1, 'Price is 10.!')], { requestKey: `held-${a}` })
      const one = await send()
      assert.deepEqual(await send(), one)
      assert.equal(await waiting(), was + 1)
      assert.deepEqual(await row(free), [`Text of ${free} on wombatoid.`, 1])
    })

    it('a retry of one kept before v0.16, whose receipt says nothing of what waits, gets the same answer', async () => {
      const free = fresh()
      const send = () => write([create(free)], { requestKey: `older-${free}` })
      const one = await send()
      assert.deepEqual([one.held, one.proposalId], [[], null])
      const older = await w.db.query(
        `UPDATE request_keys SET receipt = receipt - 'held' - 'proposalId' WHERE receipt ->> 'logId' = $1 RETURNING receipt`,
        [one.logId],
      )
      assert.equal(older.length, 1)
      assert.deepEqual(await send(), one)
    })

    it('a cleanup of which something waits is still a cleanup', async () => {
      const send = async (extra: Json) => {
        const [a, free] = [await corrected(), fresh()]
        const r = await write([create(free), edit(a, 1, 'Price is 10!')], extra)
        const line = await w.db.one('SELECT maintenance FROM wiki_log WHERE id = $1', [r.logId])
        const kept = await w.db.one('SELECT maintenance FROM proposals WHERE id = $1', [r.proposalId])
        return [line?.maintenance, kept?.maintenance]
      }
      assert.deepEqual(await send({ maintenance: true }), [true, true])
      assert.deepEqual(await send({}), [false, false])
    })

    it('a correction that expired, or that another took the place of, holds nothing more; one of an earlier address does', async () => {
      const about = (a: string) => [[`page:${a}`]]
      for (const [name, ends] of [
        ['expired', `UPDATE entries SET expires_at = created_at WHERE refs @> $1`],
        [
          'superseded',
          `UPDATE entries SET superseded_by = (SELECT id FROM entries WHERE type = 'learning' LIMIT 1) WHERE refs @> $1`,
        ],
      ] as const) {
        const a = await corrected()
        const undo = String(
          (await w.db.one('SELECT change_id AS id FROM wiki_log WHERE pages @> $1', [[a]]))?.id,
        )
        assert.equal((await write([edit(a, 1, 'Two.')])).held.length, 1, name)
        await w.db.query(ends, about(a))
        const state = await w.db.one('SELECT state FROM entries WHERE refs @> $1', about(a))
        assert.equal(state?.state, 'active', name)
        const r = await write([edit(a, 1, 'Two.')])
        assert.deepEqual([r.applied, r.held], [true, []], name)
        const undone = await w.call(writer, 'POST', `/v1/wiki/changes/${undo}/undo`, { overwrite: [a] })
        assert.equal(undone.status, 200, `${name}: ${undone.text}`)
      }
      // Written before the page moved, or after, by the address it had.
      for (const when of ['before', 'after']) {
        const [a, b] = [fresh(), fresh()]
        await propose(cole.key, [create(a, { body: 'Price is 10.' })])
        if (when === 'before') await correctIt(a)
        const moved = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', {
          op: 'move',
          address: a,
          to: b,
          reason: 'R.',
        })
        assert.ok(moved.status < 300, moved.text)
        w.advance(1000)
        if (when === 'after') {
          await correctIt(b)
          await w.db.query('UPDATE entries SET refs = $2 WHERE refs @> $1', [[`page:${b}`], [`page:${a}`]])
        }
        const r = await write([edit(b, 2, 'Two.')])
        assert.deepEqual([r.applied, r.held[0]?.reason], [false, 'correction'], when)
      }
    })

    it('the curators who asked for it get the mail of what waits, and of nothing else of the write', async () => {
      const a = await corrected()
      await w.setUpMail()
      await w.db.query('UPDATE memberships SET notify_proposals = true WHERE account_id = $1', [cora.id])
      const r = await write([create(fresh()), edit(a, 1, 'Price is 10, sure.')])
      assert.deepEqual([r.revised.length, r.held.length], [1, 1])
      const m = await w.mailTo('cora1@example.com', /New proposal/)
      assert.match(m.text, /1 change to the wiki/)
      await w.db.query('UPDATE memberships SET notify_proposals = false WHERE account_id = $1', [cora.id])
    })

    it('a protected page is written by the key as before (A3), and so is a page nobody corrected', async () => {
      const a = fresh()
      await propose(cole.key, [create(a)])
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/protection/${a}`, { protected: true })
      const r = await write([edit(a, 1, 'By a trusted key, on wombatoid.')])
      assert.deepEqual([r.applied, r.held, r.proposalId, r.message], [true, [], null, null])
      assert.deepEqual(await row(a), ['By a trusted key, on wombatoid.', 2])
    })

    it('a person in the web keeps writing directly', async () => {
      const a = await corrected()
      const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', edit(a, 1, 'Price is 20.'))
      assert.ok(r.status < 300, r.text)
      assert.deepEqual(await row(a), ['Price is 20.', 2])
    })
  })

  describe('A2: a key does not undo over a page a person protected or corrected', () => {
    // A change of an agent, and what a person wrote on the page after it.
    const over = async () => {
      const a = fresh()
      await propose(cole.key, [create(a, { body: 'One.' })])
      const { undo } = await propose(cole.key, [edit(a, 1, 'Two.')])
      const by = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', edit(a, 2, 'By Cora.'))
      assert.ok(by.status < 300, by.text)
      return { a, undo: String(undo) }
    }
    const correct = (page: string) =>
      w.callWeb(coraWeb, 'POST', '/v1/brains/ok/corrections', { title: 'No', content: 'One is wrong.', page })
    const protect = (page: string) =>
      w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/protection/${page}`, { protected: true })
    const undoIt = (id: string, body: Json, key = writer) =>
      w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, body)
    const body = async (a: string) => (await w.db.one('SELECT body FROM pages WHERE address = $1', [a]))?.body

    for (const [name, guard] of [
      ['protected', protect],
      ['corrected', correct],
    ] as const)
      it(`${name}: refused, and it says a person must do it; a person does`, async () => {
        const { a, undo } = await over()
        assert.ok((await guard(a)).status < 300)
        const r = await undoIt(undo, { overwrite: [a] })
        assert.equal(r.status, 403, r.text)
        assert.equal(r.body.error?.code, 'undo_needs_person')
        assert.ok(r.body.error?.message.includes(`"${a}"`), r.text)
        assert.match(String(r.body.error?.message), new RegExp(`${name}.*Nothing was undone\\.$`))
        assert.match(String(r.body.error?.howToProceed), /curator.*in the web/)
        assert.equal(await body(a), 'By Cora.')
        // Without «overwrite», over a correction it is the same refusal; on a protected page, the conflict it was, which
        // does not send the key to try it.
        const plain = await undoIt(undo, {})
        assert.equal(plain.body.error?.code, name === 'corrected' ? 'undo_needs_person' : 'undo_conflict')
        assert.doesNotMatch(String(plain.body.error?.howToProceed), /send again with "overwrite"/)
        assert.match(String(plain.body.error?.howToProceed), /curator.*in the web/)
        const person = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, { overwrite: [a] })
        assert.equal(person.status, 200, person.text)
        assert.equal(await body(a), 'One.')
      })

    for (const [name, guard] of [
      ['protected', protect],
      ['corrected', correct],
    ] as const)
      it(`${name}, once a person moved it: naming it by the address it had is refused too`, async () => {
        const { a, undo } = await over()
        const to = `${a}-b`
        const by = (op: Json) => w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', op)
        assert.ok((await by({ op: 'move', address: a, to, reason: 'R.' })).status < 300)
        assert.ok((await by(edit(to, 4, 'By Cora, there.'))).status < 300)
        assert.ok((await guard(to)).status < 300)
        for (const overwrite of [[a], [to]]) {
          const r = await undoIt(undo, { overwrite })
          assert.deepEqual([r.status, r.body.error?.code], [403, 'undo_needs_person'], r.text)
          assert.ok(r.body.error?.message.includes(`"${to}"`), r.text)
        }
        assert.equal(await body(to), 'By Cora, there.')
      })

    it('protected, and only a link into it changed since: a key is refused there too', async () => {
      const [a, from] = [fresh(), fresh()]
      await propose(cole.key, [create(a, { body: 'One.' }), create(from)])
      const undo = String((await propose(cole.key, [edit(a, 1, 'Two.')])).undo)
      await propose(cole.key, [{ op: 'link', address: from, to: a, kind: 'related', reason: 'R.' }])
      await protect(a)
      const r = await undoIt(undo, { overwrite: [a] })
      assert.deepEqual([r.status, r.body.error?.code], [403, 'undo_needs_person'], r.text)
      const plain = await undoIt(undo, {})
      assert.deepEqual([plain.status, plain.body.error?.code], [409, 'undo_conflict'], plain.text)
      assert.deepEqual(
        (plain.body.error as unknown as { pages: Array<{ differs: string[] }> }).pages.map((p) => p.differs),
        [['links_in']],
      )
      assert.equal(await body(a), 'Two.')
    })

    it('one page of several is enough: nothing of the change is undone', async () => {
      const [a, b] = [fresh(), fresh()]
      await propose(cole.key, [create(a, { body: 'One.' }), create(b, { body: 'One.' })])
      const { undo } = await propose(cole.key, [edit(a, 1, 'Two.'), edit(b, 1, 'Two.')])
      await propose(cole.key, [edit(a, 2, 'Three.'), edit(b, 2, 'Three.')])
      await correct(b)
      const r = await undoIt(String(undo), { overwrite: [a, b] })
      assert.equal(r.status, 403, r.text)
      assert.deepEqual([await body(a), await body(b)], ['Three.', 'Three.'])
      // The part on the page nobody corrected can go alone.
      assert.equal((await undoIt(String(undo), { parts: [0], overwrite: [a] })).status, 200)
      assert.equal(await body(a), 'One.')
    })

    it('a page nobody protected nor corrected is still written over; an exact undo on a protected one stays allowed', async () => {
      const { a, undo } = await over()
      assert.equal((await undoIt(undo, { overwrite: [a] })).status, 200)
      assert.equal(await body(a), 'One.')
      const c = fresh()
      await propose(cole.key, [create(c, { body: 'One.' })])
      const last = await propose(cole.key, [edit(c, 1, 'Two.')])
      await protect(c)
      assert.equal(await offered(String(last.undo)), true)
      assert.equal((await undoIt(String(last.undo), {})).status, 200)
      assert.equal(await body(c), 'One.')
    })

    // What the log offers to the key, and to a curator in the web.
    const offered = async (id: string, web = false) => {
      const path = '/v1/brains/ok/wiki/log?limit=200'
      const r = web ? await w.callWeb(coraWeb, 'GET', path) : await w.call(writer, 'GET', path)
      const l = (r.body.items as Line[]).find((x) => x.change === id && x.kind !== 'undo')
      return (l ?? (r.body.items as Line[]).find((x) => x.change === id))?.undoable
    }
    const refused = async (id: string, address: string, input: Json = {}) => {
      const wiki = async () =>
        JSON.stringify([
          await w.db.query('SELECT id, address, status, revision, body FROM pages ORDER BY id'),
          await w.db.one('SELECT count(*)::int AS n FROM wiki_log'),
        ])
      const before = await wiki()
      const r = await undoIt(id, input)
      assert.equal(r.status, 403, r.text)
      assert.equal(r.body.error?.code, 'undo_needs_person')
      assert.deepEqual((r.body.error as unknown as { pages: Json[] }).pages, [
        { address, reason: 'correction' },
      ])
      assert.equal(await wiki(), before)
      return String(r.body.error?.message)
    }

    it('corrected since, and nothing else changed: refused too, without «overwrite», and not offered', async () => {
      const a = fresh()
      await propose(cole.key, [create(a, { body: 'One.' })])
      const undo = String((await propose(cole.key, [edit(a, 1, 'Two.')])).undo)
      assert.equal(await offered(undo), true)
      await correct(a)
      const said = await refused(undo, a)
      assert.equal(
        said,
        `A person corrected the page "${a}". A key does not undo over it. Nothing was undone.`,
      )
      await refused(undo, a, { overwrite: [a] })
      assert.deepEqual([await offered(undo), await offered(undo, true)], [false, true])
      // As going back to the revision is held.
      const back = await w.call(writer, 'POST', '/v1/brains/ok/wiki/write', {
        title: 'Back',
        ops: [{ op: 'revert', address: a, toRevision: 1, reason: 'R.' }],
      })
      assert.equal((back.body.held as Json[])[0]?.reason, 'correction')
      const person = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, {})
      assert.equal(person.status, 200, person.text)
      assert.equal(await body(a), 'One.')
    })

    it('the creation of a corrected page is not undone by a key, nor one part of several', async () => {
      const [a, b] = [fresh(), fresh()]
      const undo = String((await propose(cole.key, [create(a), create(b)])).undo)
      await correct(b)
      await refused(undo, b)
      await refused(undo, b, { parts: [1] })
      assert.equal((await undoIt(undo, { parts: [0] })).status, 200)
    })

    // The pages a person never touched link to others: a merge moves those links, and its undo moves them back.
    const merged = async (extra: Json[] = [], into?: string) => {
      const [x, y, l] = [into ?? fresh(), fresh(), fresh()]
      await propose(cole.key, [
        ...(into ? [] : [create(x)]),
        create(y),
        create(l, { links: [{ kind: 'related', to: y }] }),
      ])
      const merge = { op: 'merge', address: x, from: y, body: 'Both.', reason: 'R.' }
      const undo = String((await propose(cole.key, [...extra, merge])).undo)
      return { x, y, l, undo }
    }
    const linksOf = async (l: string) =>
      (
        await w.db.query(
          `SELECT t.address FROM page_links k JOIN pages p ON p.id = k.from_page JOIN pages t ON t.id = k.to_page
            WHERE p.address = $1 ORDER BY 1`,
          [l],
        )
      ).map((r) => r.address)

    it('a merge that moved the links of a page a person corrected since: refused, naming that page', async () => {
      const { x, y, l, undo } = await merged()
      assert.equal(await offered(undo), true)
      await correct(l)
      const said = await refused(undo, l)
      assert.equal(
        said,
        `A person corrected the page "${l}", whose links this undo would write. A key does not undo over it. Nothing was undone.`,
      )
      assert.deepEqual([await offered(undo), await offered(undo, true)], [false, true])
      // Overwriting one page of the merge still writes them on the other.
      await refused(undo, l, { overwrite: [x] })
      await refused(undo, l, { overwrite: [y] })
      assert.deepEqual(await linksOf(l), [x])
      // As the merge sent again would wait for it.
      const person = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, {})
      assert.equal(person.status, 200, person.text)
      assert.deepEqual(await linksOf(l), [y])
    })

    it('so is one into a page the same change made, and the undo of the undo of a merge', async () => {
      const made = fresh()
      const one = await merged([create(made)], made)
      await correct(one.l)
      await refused(one.undo, one.l)
      assert.equal(await offered(one.undo), false)
      // The page it made is only taken away, with the links into it as they are: overwriting the other writes none.
      const forced = await undoIt(one.undo, { overwrite: [one.y] })
      assert.equal(forced.status, 200, forced.text)
      const left = await w.db.query(
        `SELECT 1 FROM page_links k JOIN pages p ON p.id = k.from_page JOIN pages t ON t.id = k.to_page
          WHERE p.address = $1 AND t.address = $2 AND t.status = 'retired'`,
        [one.l, made],
      )
      assert.equal(left.length, 1)

      const two = await merged()
      w.advance(1000)
      assert.equal((await undoIt(two.undo, {})).status, 200)
      assert.deepEqual(await linksOf(two.l), [two.y])
      const again = String(
        ((await get('/v1/brains/ok/wiki/changes?limit=1', writer)).items as Change[])[0]?.id,
      )
      await correct(two.l)
      await refused(again, two.l)
      assert.equal(await offered(again), false)
      assert.deepEqual(await linksOf(two.l), [two.y])
    })

    it('an undo that does not write its links goes on: another part, a page taken away, an overwrite, a page that is gone', async () => {
      const other = fresh()
      await propose(cole.key, [create(other, { body: 'One.' })])
      const one = await merged([edit(other, 1, 'Two.')])
      await correct(one.l)
      assert.equal((await undoIt(one.undo, { parts: [0] })).status, 200)
      assert.equal(await body(other), 'One.')
      await refused(one.undo, one.l)
      // Overwriting leaves the links of other pages as they are.
      const forced = await undoIt(one.undo, { overwrite: [one.x, one.y] })
      assert.equal(forced.status, 200, forced.text)
      assert.deepEqual(await linksOf(one.l), [one.x])

      // A page of the change itself, undone before it was corrected: its links are its own part's.
      const [x, y, mine] = [fresh(), fresh(), fresh()]
      await propose(cole.key, [create(x), create(y), create(mine)])
      const two = String(
        (
          await propose(cole.key, [
            { op: 'link', address: mine, to: y, kind: 'related', reason: 'R.' },
            { op: 'merge', address: x, from: y, body: 'Both.', reason: 'R.' },
          ])
        ).undo,
      )
      const parts = (await get(`/v1/wiki/changes/${two}`)).parts as Array<{ part: number; address: string }>
      const own = parts.find((p) => p.address === mine)?.part
      const first = await undoIt(two, { parts: [own] })
      assert.equal(first.status, 200, first.text)
      await correct(mine)
      assert.equal(await offered(two), true)
      const rest = await undoIt(two, {})
      assert.equal(rest.status, 200, rest.text)

      const [a, l] = [fresh(), fresh()]
      await propose(cole.key, [create(a), create(l, { links: [{ kind: 'related', to: a }] })])
      const away = String(
        (await propose(cole.key, [{ op: 'status', address: a, status: 'retired', reason: 'R.' }])).undo,
      )
      await correct(l)
      assert.equal(await offered(away), true)
      assert.equal((await undoIt(away, {})).status, 200)

      const gone = await merged()
      await correct(gone.l)
      const id = (await w.db.one('SELECT id FROM pages WHERE address = $1', [gone.l]))?.id
      for (const q of [
        'DELETE FROM page_links WHERE from_page = $1',
        'DELETE FROM page_sources WHERE page_id = $1',
        'DELETE FROM page_addresses WHERE page_id = $1',
        'DELETE FROM page_revisions WHERE page_id = $1',
        'DELETE FROM wiki_change_parts WHERE page_id = $1',
        'DELETE FROM pages WHERE id = $1',
      ])
        await w.db.query(q, [id])
      assert.equal(await offered(gone.undo), true)
      // The link the change left is not there: with «overwrite» the pages of the merge go back all the same.
      const r = await undoIt(gone.undo, { overwrite: [gone.x] })
      assert.equal(r.status, 200, r.text)
    })

    it('a page a person protected, whose links it writes: an exact undo is allowed, as on any protected page', async () => {
      const { x, y, l, undo } = await merged()
      await protect(l)
      assert.equal(await offered(undo), true)
      assert.equal((await undoIt(undo, {})).status, 200)
      assert.deepEqual(await linksOf(l), [y])
      // Its links changed since: a conflict; overwriting the pages of the merge leaves those links alone.
      const two = await merged()
      const off = { op: 'unlink', address: two.l, to: two.x, kind: 'related', reason: 'R.' }
      await propose(cole.key, [off])
      await protect(two.l)
      assert.equal((await undoIt(two.undo, {})).body.error?.code, 'undo_conflict')
      const r = await undoIt(two.undo, { overwrite: [two.x, two.y] })
      assert.equal(r.status, 200, r.text)
      assert.deepEqual(await linksOf(two.l), [])
      assert.notEqual(x, two.x)
    })

    it('undoing its own undo does not bring a page back to an address a person corrected', async () => {
      const a = fresh()
      const made = String((await propose(cole.key, [create(a, { body: 'One.' })])).undo)
      w.advance(1000)
      assert.equal((await undoIt(made, {})).status, 200)
      const again = (await get('/v1/brains/ok/wiki/changes?limit=1', writer)).items as Change[]
      const id = String(again[0]?.id)
      assert.notEqual(id, made)
      assert.equal(await offered(id), true)
      // A live correction that names the address, which no page has now.
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, author_id, credential_id, type, title, content, refs, norm_hash, created_at, updated_at)
         SELECT 'ent_00000000beef', brain_id, session_id, author_id, credential_id, 'correction', 'No', 'One is wrong.', $1, 'x', created_at, updated_at
           FROM entries WHERE id = $2`,
        [[`page:${a}`], source],
      )
      await refused(id, a)
      assert.equal(await offered(id), false)
      await w.db.query("DELETE FROM entries WHERE id = 'ent_00000000beef'")
      assert.equal((await undoIt(id, {})).status, 200)
      assert.equal(await body(a), 'One.')
    })

    it('a correction stays with its page when a person takes back the move that gave it that address', async () => {
      const [a, b] = [fresh(), fresh()]
      await propose(cole.key, [create(a, { body: 'One.' })])
      const moved = String((await propose(cole.key, [{ op: 'move', address: a, to: b, reason: 'R.' }])).undo)
      const undo = String((await propose(cole.key, [edit(b, 2, 'Two.')])).undo)
      assert.equal((await undoIt(undo, {})).status, 200)
      w.advance(1000)
      await correct(b)
      w.advance(1000)
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${moved}/undo`, { overwrite: [b] })
      assert.equal(r.status, 200, r.text)
      const page = await w.db.one('SELECT revision FROM pages WHERE address = $1', [a])
      const p = await propose(cole.key, [edit(a, Number(page?.revision), 'As before.')])
      assert.deepEqual((p.held as Array<{ reason: string }>)[0]?.reason, 'correction')
    })

    it('what the log reads for a key grows with the parts of the changes, not with their square', async () => {
      const PARTS = 200
      const CHANGES = 10
      const { undo } = await merged()
      // Changes of many parts: in half of them every part moved links, in the others none did.
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, revision, created_at, updated_at)
         SELECT 'pg_many_' || i, b.id, 'many/' || i, 'topic', 'M', '', 'M.', 1, $1, $1
           FROM brains b, generate_series(1, $2::int) i WHERE b.slug = 'ok'`,
        [w.clock(), PARTS],
      )
      await w.db.query(
        `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages, credential_id, change_id)
         SELECT 'wlg_many_' || c, l.brain_id, $2, l.actor_id, 'write', 'Many', '{many/1}', l.credential_id, 'chg_many_' || c
           FROM wiki_log l, generate_series(1, $3::int) c WHERE l.change_id = $1`,
        [undo, w.clock(), CHANGES],
      )
      await w.db.query(
        `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at)
         SELECT 'chg_many_' || c, brain_id, 'wlg_many_' || c, actor_id, credential_id, key_name, created_at
           FROM wiki_changes, generate_series(1, $2::int) c WHERE id = $1`,
        [undo, CHANGES],
      )
      await w.db.query(
        `INSERT INTO wiki_change_parts (change_id, part, page_id, created, revision_after, address_after, links_in_before, links_in_after)
         SELECT 'chg_many_' || c, i, 'pg_many_' || i, i = 1, 1, 'many/' || i, '[]',
                CASE c % 2 WHEN 0 THEN '[]' ELSE '[{"kind": "related", "fromPage": "pg_none"}]' END::jsonb
           FROM generate_series(1, $1::int) c, generate_series(1, $2::int) i`,
        [CHANGES, PARTS],
      )
      const query = w.db.query
      let named = 0
      w.db.query = (async (sql: string, params?: unknown[]) => {
        const rows = await query(sql, params)
        named += JSON.stringify(rows).split('pg_many_').length - 1
        return rows
      }) as typeof query
      try {
        assert.equal(await offered('chg_many_1'), true)
      } finally {
        w.db.query = query
      }
      // Each part names its page; a change that moved links (half of them), all of its own once more; and the guard, each
      // page once.
      const parts = PARTS * CHANGES
      assert.ok(named >= parts, `${named}`)
      assert.ok(named <= parts * 1.5 + PARTS * 2, `it read ${named} names of pages for ${parts} parts`)
      for (const t of ['wiki_change_parts', 'wiki_changes'])
        await w.db.query(
          `DELETE FROM ${t} WHERE ${t === 'wiki_changes' ? 'id' : 'change_id'} LIKE 'chg_many_%'`,
        )
      await w.db.query("DELETE FROM wiki_log WHERE id LIKE 'wlg_many_%'")
      await w.db.query("DELETE FROM pages WHERE id LIKE 'pg_many_%'")
    })

    it('a page that came to a corrected address after the correction, and left it, is not what was corrected', async () => {
      const [a, own] = [fresh(), fresh()]
      const { undo } = await propose(cole.key, [create(a, { body: 'One.' })])
      await propose(cole.key, [create(own, { body: 'Mine.' })])
      w.advance(1000)
      await correct(a)
      w.advance(1000)
      assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, {})).status, 200)
      // Another page moves there, by a key that may decide it, and a person takes the move back.
      const move = await propose(cole.key, [{ op: 'move', address: own, to: a, reason: 'R.' }])
      assert.equal(move.status, 'held')
      const { id } = move.proposal as { id: string }
      const { fingerprint } = (await w.call(writer, 'GET', `/v1/proposals/${id}/review`)).body
      const yes = await w.call(writer, 'POST', `/v1/proposals/${id}/approve`, { fingerprint })
      assert.equal(yes.status, 200, yes.text)
      const moved = await w.db.one('SELECT id FROM wiki_changes WHERE proposal_id = $1', [id])
      w.advance(1000)
      const back = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${moved?.id}/undo`, {})
      assert.equal(back.status, 200, back.text)
      const page = await w.db.one('SELECT revision FROM pages WHERE address = $1', [own])
      const r = await propose(cole.key, [edit(own, Number(page?.revision), 'Mine still.')])
      assert.equal(r.status, 'applied', JSON.stringify(r))
    })
  })

  describe('A1: an address a person corrected waits, also when no page has it', () => {
    // A page an agent made, a person corrected, and a person took away by undoing its creation: its address is free.
    const gone = async () => {
      const a = fresh()
      const { undo } = await propose(cole.key, [create(a, { body: 'One.' })])
      const c = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/corrections', {
        title: 'No',
        content: 'One is wrong.',
        page: a,
      })
      assert.equal(c.status, 201, c.text)
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, {})
      assert.equal(r.status, 200, r.text)
      assert.equal((await w.call(cora.key, 'GET', `/v1/brains/ok/pages/${a}`)).status, 404)
      return { a, correction: (c.body.receipt as { entryId: string }).entryId }
    }
    const heldOf = (r: Json) =>
      (r.held as Array<{ op: number; address: string; reason: string }>).map((h) => [
        h.op,
        h.address,
        h.reason,
      ])
    const write = (ops: Json[]) =>
      w.call(writer, 'POST', '/v1/brains/ok/wiki/write', { title: 'Written', ops }).then((r) => {
        assert.equal(r.status, 201, r.text)
        return r.body
      })

    it('made again: held, by proposal and by direct write; a person approves it', async () => {
      const { a } = await gone()
      const was = (await stats()).stats.pendingProposals
      const r = await propose(cole.key, [create(a, { body: 'One.' })])
      assert.equal(r.status, 'held')
      assert.deepEqual(heldOf(r), [[0, a, 'correction']])
      assert.deepEqual(heldOf(await write([create(a, { body: 'One.' })])), [[0, a, 'correction']])
      assert.equal((await w.call(cora.key, 'GET', `/v1/brains/ok/pages/${a}`)).status, 404)
      assert.equal((await stats()).stats.pendingProposals, was + 2)
      const id = (r.proposal as { id: string }).id
      const { fingerprint } = (await w.callWeb(coraWeb, 'GET', `/v1/proposals/${id}/review`)).body
      const ok = await w.callWeb(coraWeb, 'POST', `/v1/proposals/${id}/approve`, { fingerprint })
      assert.equal(ok.status, 200, ok.text)
      assert.equal((await w.call(cora.key, 'GET', `/v1/brains/ok/pages/${a}`)).status, 200)
    })

    it('a page moved there: held; and what needs a part that waits, waits with it', async () => {
      const [{ a }, b, other] = [await gone(), fresh(), fresh()]
      await propose(cole.key, [create(b, { body: 'One.' })])
      const move = { op: 'move', address: b, to: a, reason: 'R.' }
      assert.deepEqual(heldOf(await propose(cole.key, [move])), [[0, a, 'correction']])
      assert.deepEqual(heldOf(await write([move])), [[0, a, 'correction']])
      const r = await propose(cole.key, [
        create(a, { body: 'One.' }),
        create(other, { links: [{ kind: 'related', to: a }] }),
      ])
      assert.deepEqual(heldOf(r), [
        [0, a, 'correction'],
        [1, other, 'depends'],
      ])
    })

    it('a curator by hand writes there; so does anyone once the correction is forgotten', async () => {
      const [one, two] = [await gone(), await gone()]
      const { op, address, type, title, summary, body } = create(one.a)
      const by = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', {
        ...{ op, address, type, title, summary, body },
      })
      assert.ok(by.status < 300, by.text)
      const f = await w.callWeb(coraWeb, 'POST', `/v1/entries/${two.correction}/forget`, { reason: 'Old.' })
      assert.ok(f.status < 300, f.text)
      assert.equal((await propose(cole.key, [create(two.a)])).status, 'applied')
    })

    it('of a page that moved, the correction goes with it: its old address is still its own, and an address nobody corrected applies', async () => {
      const [a, b] = [fresh(), fresh()]
      await propose(cole.key, [create(a)])
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/corrections', { title: 'No', content: 'No.', page: a })
      const m = await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', {
        op: 'move',
        address: a,
        to: b,
      })
      assert.ok(m.status < 300, m.text)
      assert.deepEqual(heldOf(await propose(cole.key, [edit(b, 2, 'As before.')])), [[0, b, 'correction']])
      const again = await w.call(cole.key, 'POST', '/v1/brains/ok/proposals', {
        title: 'Again',
        ops: [create(a)],
      })
      assert.equal(again.status, 400, again.text)
      assert.match(again.text, /is reserved/)
      assert.equal((await propose(cole.key, [create(fresh())])).status, 'applied')
    })
  })

  describe('A7: nothing of a purged proposal stays waiting', () => {
    let boss: string
    const purge = (id: string) =>
      w.callWeb(boss, 'POST', `/v1/proposals/${id}/purge`, { reason: 'Personal data.' })
    const half = async () => {
      const [a, b] = [fresh(), fresh()]
      await propose(cole.key, [create(a)])
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/protection/${a}`, { protected: true })
      const r = await propose(cole.key, [edit(a, 1, 'It names Freedonix.'), create(b)])
      const { id, status } = r.proposal as { id: string; status: string }
      assert.equal(status, 'partially_applied')
      return { id, a, b, change: String(r.undo) }
    }
    const read = async (id: string) => {
      const r = await get(`/v1/proposals/${id}`)
      return [
        (r.proposal as { status: string }).status,
        ...(r.ops as Array<{ status: string }>).map((o) => o.status),
      ]
    }
    const approve = async (id: string) => {
      const { fingerprint } = (await w.callWeb(coraWeb, 'GET', `/v1/proposals/${id}/review`)).body
      return w.callWeb(coraWeb, 'POST', `/v1/proposals/${id}/approve`, { fingerprint })
    }
    before(async () => {
      boss = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    })

    it('applied in part: what waited is discarded and cannot be approved; what applied keeps its history', async () => {
      const { id, a, b, change } = await half()
      const was = (await stats()).stats.pendingProposals
      const waiting = async () =>
        ((await get('/v1/brains/ok/proposals?status=partially_applied&limit=100')).items as Json[]).some(
          (p) => p.id === id,
        )
      assert.equal(await waiting(), true)
      const r = await purge(id)
      assert.equal(r.status, 200, r.text)
      assert.deepEqual(await read(id), ['applied', 'undone', 'applied'])
      assert.equal(await waiting(), false)
      assert.equal((await stats()).stats.pendingProposals, was - 1)
      const no = await approve(id)
      assert.deepEqual([no.status, no.body.error?.code], [409, 'already_decided'])
      const rows = await w.db.query(
        'SELECT address, revision FROM pages WHERE address = ANY($1) ORDER BY address',
        [[a, b]],
      )
      assert.ok(rows.every((x) => x.revision === 1))
      // The change it made is still there, and still undone.
      assert.equal(((await get(`/v1/wiki/changes/${change}`)).change as Change).state, 'accepted')
      const undo = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${change}/undo`, {})
      assert.equal(undo.status, 200, undo.text)
      assert.deepEqual(await read(id), ['applied', 'undone', 'undone'])
    })

    it('all of it waiting: withdrawn, and none of its parts waits', async () => {
      const a = fresh()
      await propose(cole.key, [create(a)])
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ok/protection/${a}`, { protected: true })
      const { id } = (await propose(cole.key, [edit(a, 1, 'It names Freedonix.')])).proposal as { id: string }
      assert.equal((await purge(id)).status, 200)
      assert.deepEqual(await read(id), ['withdrawn', 'undone'])
      assert.equal((await approve(id)).status, 409)
    })

    it('a purged one still reads: decided in part, and sent again with its request key', async () => {
      const [a, b] = [fresh(), fresh()]
      const body = {
        title: 'Again',
        requestKey: `purged-${a}`,
        ops: [create(a, { links: [{ kind: 'related', to: b }] }), create(b)],
      }
      const send = () => w.call(cole.key, 'POST', '/v1/brains/ok/proposals', body)
      const { id } = (await send()).body.proposal as { id: string }
      await w.db.query("UPDATE proposals SET status = 'partially_approved' WHERE id = $1", [id])
      assert.equal((await purge(id)).status, 200)
      assert.deepEqual(await read(id), ['partially_approved', 'applied', 'applied'])
      const again = await send()
      assert.equal(again.status, 201, again.text)
      assert.deepEqual(again.body.warnings, [])
    })

    it('one an older version purged, and left waiting, is finished by purging it again', async () => {
      const { id } = await half()
      await w.db.query("UPDATE proposals SET title = '[purged]', purged_at = now() WHERE id = $1", [id])
      assert.equal((await purge(id)).status, 200)
      assert.deepEqual(await read(id), ['applied', 'undone', 'applied'])
    })
  })

  describe('D8: no wiki makes every change wait', () => {
    const path = '/v1/brains/ok/wiki/settings'
    it('the setting reads «auto»; asking for the old one is refused, and says what to do instead', async () => {
      assert.equal((await get(path)).writeMode, 'auto')
      const r = await w.callWeb(coraWeb, 'PUT', path, { writeMode: 'ask_first' })
      assert.equal(r.status, 400, r.text)
      assert.match(String(r.body.error?.message), /applies at once/)
      assert.match(String(r.body.error?.howToProceed), /protect the page/)
      assert.equal((await get(path)).writeMode, 'auto')
      // What an older client sends back as it read it does no harm.
      const same = await w.callWeb(coraWeb, 'PUT', path, { writeMode: 'auto', staleDays: 80 })
      assert.deepEqual([same.status, same.body.writeMode, same.body.staleDays], [200, 'auto', 80])
    })

    it('a brain whose settings still said so would apply at once all the same', async () => {
      await w.db.query("UPDATE wiki_settings SET write_mode = 'ask_first'")
      const a = fresh()
      await accepted((await propose(cole.key, [create(a)])).undo, a)
      await w.db.query("UPDATE wiki_settings SET write_mode = 'auto'")
    })
  })

  describe('D6: the changes are still there to read, the newest first', () => {
    it('all of them unless a state is asked for; no state says a change waits', async () => {
      const all = (await get('/v1/brains/ok/wiki/changes?limit=200')).items as Array<Change & { at: string }>
      assert.ok(all.length > 5)
      assert.deepEqual(
        all.map((c) => c.at),
        all
          .map((c) => c.at)
          .toSorted()
          .toReversed(),
      )
      assert.deepEqual([...new Set(all.map((c) => c.state))].sort(), ['accepted', 'partly_undone', 'undone'])
      const some = (await get('/v1/brains/ok/wiki/changes?limit=200&state=accepted')).items as Change[]
      assert.ok(some.length > 0 && some.every((c) => c.state === 'accepted'))
      const old = await w.call(cora.key, 'GET', '/v1/brains/ok/wiki/changes?state=pending_review')
      assert.equal(old.status, 400, old.text)
      // By parts, the second follows the first.
      const one = await get('/v1/brains/ok/wiki/changes?limit=3')
      const two = await get(
        `/v1/brains/ok/wiki/changes?limit=3&cursor=${encodeURIComponent(String(one.next))}`,
      )
      assert.deepEqual(
        [...(one.items as Change[]), ...(two.items as Change[])].map((c) => c.id),
        all.slice(0, 6).map((c) => c.id),
      )
    })
  })

  describe('C5: undoing from the log', () => {
    const line = async (id: unknown, call: () => Promise<{ status: number; body: Json; text: string }>) => {
      const r = await call()
      assert.equal(r.status, 200, r.text)
      return (r.body.items as Line[]).find((l) => l.change === id)
    }
    const path = '/v1/brains/ok/wiki/log?limit=200'

    it('a line says its change, and whether whoever asks can undo it', async () => {
      const a = fresh()
      const { undo } = await propose(cole.key, [create(a)], 'Undoable')
      for (const [who, call] of [
        ['a curator in the web', () => w.callWeb(coraWeb, 'GET', path)],
        ['a key with the permission', () => w.call(writer, 'GET', path)],
      ] as const)
        assert.equal((await line(undo, call))?.undoable, true, who)
      // The key of a curator reads the change, and undoes nothing (as before).
      assert.equal((await line(undo, () => w.call(cora.key, 'GET', path)))?.undoable, false)
      for (const [who, call] of [
        ['a contributor in the web', () => w.callWeb(coleWeb, 'GET', path)],
        ['a key without the permission', () => w.call(cole.key, 'GET', path)],
        ['a reader', () => w.call(rita.key, 'GET', path)],
      ] as const) {
        const r = await call()
        const items = r.body.items as Line[]
        assert.ok(
          items.some((l) => l.pages.includes(a)),
          who,
        )
        assert.ok(
          items.every((l) => l.change === null && l.undoable === false),
          who,
        )
      }
    })

    it('undone from there, the page is as it was; its line and that of the undo offer nothing more', async () => {
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: 'As it was.',
      })
      const { undo } = await propose(cole.key, [edit(a, 1, 'By an agent.')], 'To undo')
      w.advance(1000)
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, {})
      assert.equal(r.status, 200, r.text)
      const row = await w.db.one('SELECT body, revision FROM pages WHERE address = $1', [a])
      assert.deepEqual({ ...row }, { body: 'As it was.', revision: 3 })
      const items = (await w.callWeb(coraWeb, 'GET', path)).body.items as Line[]
      const of = items.filter((l) => l.pages.includes(a))
      assert.deepEqual(
        of.map((l) => [l.kind, l.change, l.undoable]),
        [
          ['undo', undo, false],
          ['proposal', undo, false],
          ['direct', null, false],
        ],
      )
    })

    it('one undone in part can be undone for the rest; one whose text before was purged cannot', async () => {
      const [a, b] = [fresh(), fresh()]
      const { undo } = await propose(cole.key, [create(a), create(b)], 'Two')
      w.advance(1000)
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${undo}/undo`, { parts: [0] })
      const items = (await w.callWeb(coraWeb, 'GET', path)).body.items as Line[]
      assert.deepEqual(
        items.filter((l) => l.change === undo).map((l) => [l.kind, l.undoable]),
        [
          ['undo', false],
          ['proposal', true],
        ],
      )
      const c = fresh()
      await propose(cole.key, [create(c, { body: 'It names Freedonix.' })])
      const later = await propose(cole.key, [edit(c, 1, 'It names nobody.')])
      const boss = await w.web((await w.person('Berta', { isAdmin: true })).id)
      const p = await w.callWeb(boss, 'POST', '/v1/brains/ok/wiki/purge', {
        address: c,
        revision: 1,
        text: ['Freedonix'],
        reason: 'Personal data.',
      })
      assert.equal(p.status, 200, p.text)
      assert.equal((await line(later.undo, () => w.callWeb(coraWeb, 'GET', path)))?.undoable, false)
    })

    it('nothing is undone in an archived brain', async () => {
      const { undo } = await propose(cole.key, [create(fresh())])
      assert.ok((await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/archive', {})).status < 300)
      assert.equal((await line(undo, () => w.callWeb(coraWeb, 'GET', path)))?.undoable, false)
      const toKey = (await w.call(writer, 'GET', path)).body.items as Line[]
      assert.ok(toKey.length > 0 && toKey.every((l) => l.undoable === false))
      // Nor by a key with the permission, however it asks.
      const r = await w.call(writer, 'POST', `/v1/wiki/changes/${undo}/undo`, {})
      assert.equal(r.status, 403, r.text)
      assert.match(String(r.body.error?.message), /archived/)
      assert.ok((await w.callWeb(coraWeb, 'POST', '/v1/brains/ok/unarchive', {})).status < 300)
      assert.equal(((await get(`/v1/wiki/changes/${undo}`)).change as Change).state, 'accepted')
    })
  })

  it('D4: keeping a change is no more, by the web, the API or MCP; nor the filter of unreviewed pages', async () => {
    const { undo } = await propose(cole.key, [create(fresh())])
    for (const p of [`/v1/wiki/changes/${undo}/keep`, '/v1/brains/ok/wiki/changes/keep'])
      assert.equal((await w.callWeb(coraWeb, 'POST', p, {})).status, 404, p)
    const { TOOLS } = await import('../../src/mcp/tools.ts')
    assert.ok(!TOOLS.some((t) => t.name === 'brain_keep'))
    // Asked for, the filter is refused: it does not answer with every page (A4).
    for (const v of ['1', 'nobody', '0', '']) {
      const r = await w.call(cora.key, 'GET', `/v1/brains/ok/wiki/pages?unreviewed=${v}`)
      assert.equal(r.status, 400, r.text)
      assert.match(String(r.body.error?.message), /"unreviewed"/)
    }
  })
})
