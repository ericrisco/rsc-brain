// «The latest» of the first screen (spec home-brains) with a clock that goes on, as a real one does: every time it is
// read it is a little later. What each line opens and says, whatever happened around it, and what is kept of a portrait.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { type HomeData, LATEST_LOOKED, LATEST_RUN } from '../../src/domain/home.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('the latest, with a clock that goes on', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let agent: { id: string; key: string }
  let web: string
  let source = ''
  let time = Date.parse('2026-10-29T10:00:00Z')
  const ids: Record<string, string> = {}
  const home = async (key: string) => {
    const r = await w.call(key, 'GET', '/v1/home')
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as HomeData
  }
  const latest = async (key = eric.key) => (await home(key)).latest
  // `ago`: seconds before now.
  const event = (
    slug: string,
    kind: string,
    ago: number,
    o: { who?: string; label?: string; client?: string; target?: string; credential?: string } = {},
  ) =>
    w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, label, client, target_id, credential_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        ids[slug],
        new Date(time - ago * 1000),
        kind,
        o.who ?? eric.id,
        o.label ?? null,
        o.client ?? null,
        o.target ?? null,
        o.credential ?? null,
      ],
    )
  const create = (address: string): Json => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: 'A page.',
    body: 'Text.',
    sources: [{ entryId: source }],
    reason: 'From the journal.',
  })
  const propose = async (title: string, ops: Json[]) => {
    const r = await w.call(agent.key, 'POST', '/v1/brains/law/proposals', { title, ops })
    assert.equal(r.status, 201, r.text)
    const id = String((r.body.proposal as Json).id)
    const review = await w.callWeb(web, 'GET', `/v1/proposals/${id}/review`)
    return { id, fingerprint: review.body.fingerprint }
  }
  const approve = async (title: string, ops: Json[]) => {
    const { id, fingerprint } = await propose(title, ops)
    const r = await w.callWeb(web, 'POST', `/v1/proposals/${id}/approve`, { fingerprint })
    assert.equal(r.status, 200, r.text)
    return id
  }
  const change = async (op: Json) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/law/wiki/changes', { reason: 'By hand.', ...op })
    assert.equal(r.status, 201, r.text)
  }

  before(async () => {
    w = await world({ askFirst: true })
    Object.defineProperty(w, 'now', {
      get: () => {
        time += 37
        return new Date(time)
      },
    })
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    agent = await w.service('Agent')
    for (const slug of ['law', 'crm'])
      assert.equal((await w.call(eric.key, 'POST', '/v1/brains', { slug })).status, 201)
    await w.member('law', ana.id, 'contributor')
    await w.member('law', agent.id, 'contributor')
    web = await w.web(eric.id)
    for (const r of await w.db.query('SELECT id, slug FROM brains')) ids[String(r.slug)] = String(r.id)
    const saved = await w.call(agent.key, 'POST', '/v1/brains/law/entries', {
      type: 'learning',
      title: 'One',
      content: 'One learning.',
    })
    source = (saved.body.receipt as { entryId: string }).entryId
  })
  beforeEach(async () => {
    await w.db.query('DELETE FROM events')
  })
  after(async () => w?.close())

  it('a change to a page opens the page, by hand or from a proposal that touched only it', async () => {
    await change(create('code/one'))
    assert.deepEqual((await latest())[0]?.to, { kind: 'page', id: 'code/one' })
    const id = await approve('Two', [create('code/two')])
    // The newest of each kind.
    const of = async () => new Map((await latest()).reverse().map((l) => [l.kind, l.to]))
    assert.deepEqual((await of()).get('wiki.changed'), { kind: 'page', id: 'code/two' })
    assert.deepEqual((await of()).get('proposal.decided'), { kind: 'proposal', id })
    const many = await approve('Three and four', [create('code/three'), create('code/four')])
    assert.deepEqual((await of()).get('wiki.changed'), { kind: 'proposal', id: many })
  })

  it('a page moved is one page: it opens where it is now', async () => {
    await change({ op: 'move', address: 'code/one', to: 'code/first' })
    assert.deepEqual((await latest())[0]?.to, { kind: 'page', id: 'code/first' })
  })

  it('a purge opens its page, when something of it is left', async () => {
    const boss = await w.person('Boss', { isAdmin: true })
    await change({ ...create('code/secret'), body: 'A secret word.' })
    await change({ op: 'edit', address: 'code/secret', baseRevision: 1, body: 'Plain words.' })
    const r = await w.callWeb(await w.web(boss.id), 'POST', '/v1/brains/law/wiki/purge', {
      address: 'code/secret',
      revision: 1,
      text: ['A secret word.'],
      reason: 'It should not be there.',
    })
    assert.equal(r.status, 200, r.text)
    const l = (await latest())[0]
    assert.deepEqual([l?.label, l?.to], ['purge', { kind: 'page', id: 'code/secret' }])
  })

  it('different actions are never one line', async () => {
    const n = 30
    for (let i = 0; i < 4; i++) await event('law', 'wiki.changed', n - i, { label: `Direct edit: a/${i}` })
    await event('law', 'wiki.changed', 20, { label: 'purge' })
    await event('crm', 'proposal.decided', 19, { label: 'approved' })
    await event('crm', 'proposal.decided', 18, { label: 'approved with the key "ci"' })
    await event('crm', 'proposal.decided', 17, { label: 'returned' })
    assert.deepEqual(
      (await latest()).map((l) => [l.label, l.times]),
      [
        ['returned', 1],
        ['approved with the key "ci"', 2],
        ['purge', 1],
        ['Direct edit: a/3', 4],
      ],
    )
    await w.db.query('DELETE FROM events')
    const different = [
      ['entry.changed', 'forgotten'],
      ['entry.changed', 'recovered'],
      ['entry.changed', 'A new title'],
      ['entry.changed', 'supersedes (added)'],
    ]
    for (const [i, [kind, label]] of different.entries())
      await event('law', kind as string, 10 - i, { label: label as string })
    assert.deepEqual(
      (await latest()).map((l) => l.times),
      [1, 1, 1, 1],
    )
  })

  it('two programs of one person are two lines', async () => {
    for (const [i, client] of ['Codex', 'Codex', 'Claude Code'].entries())
      await event('law', 'entry.saved', 10 - i, { client })
    assert.deepEqual(
      (await latest()).map((l) => [l.who, l.client, l.times]),
      [
        ['Eric', 'Claude Code', 1],
        ['Eric', 'Codex', 2],
      ],
    )
  })

  it('an agent that writes hundreds of times hides nothing else of that morning', async () => {
    await event('crm', 'entry.saved', 27 * 86_400, { label: 'A month ago' })
    for (const [i, label] of ['One', 'Two', 'Three', 'Four'].entries())
      await event('law', i % 2 ? 'entry.saved' : 'entry.revised', 5000 - i, { label, who: ana.id })
    await w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, label)
         SELECT $1, $2::timestamptz - i * interval '1 second', 'wiki.changed', $3, 'Written directly by "ci": P' || i
           FROM generate_series(1, 700) i`,
      [ids.law, new Date(time), agent.id],
    )
    assert.deepEqual(
      (await latest()).map((l) => [l.label, l.times]),
      [
        ['Written directly by "ci": P1', LATEST_RUN],
        ['Four', 1],
        ['Three', 1],
        ['Two', 1],
        ['One', 1],
      ],
    )
  })

  it('past what it looks at in a brain, it says fewer lines rather than wrong ones', async () => {
    await event('crm', 'entry.saved', 80_000, { label: 'Older than all that was looked at' })
    await event('crm', 'entry.saved', 5, { label: 'Of now', who: ana.id })
    await w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, label)
         SELECT $1, $2::timestamptz - i * interval '1 second', 'entry.saved', $3, 'E' FROM generate_series(1, $4::int) i`,
      [ids.law, new Date(time), agent.id, LATEST_LOOKED + 5],
    )
    assert.deepEqual((await latest()).map((l) => l.label).sort(), ['E', 'Of now'])
  })

  it('who an agent acted for is told apart, and the opening of a session is not told', async () => {
    const short = async (ref: string) => {
      const r = await w.call(agent.key, 'POST', '/v1/keys/short', { writeBrain: 'law', ref, ttlMinutes: 60 })
      assert.equal(r.status, 201, r.text)
      const id = String((await w.db.one('SELECT id FROM credentials WHERE ref = $1', [ref]))?.id)
      return id
    }
    const [forEric, forAna] = [await short('r_eric'), await short('r_ana')]
    await w.db.query('UPDATE credentials SET on_behalf_id = $2 WHERE id = $1', [forEric, eric.id])
    await w.db.query('UPDATE credentials SET on_behalf_id = $2 WHERE id = $1', [forAna, ana.id])
    await event('law', 'entry.saved', 9, { who: agent.id, credential: forEric })
    await event('law', 'entry.saved', 8, { who: agent.id, credential: forAna })
    await event('law', 'session.opened', 7, { who: agent.id, credential: forAna })
    assert.deepEqual(
      (await latest()).map((l) => [l.kind, l.onBehalf, l.times]),
      [
        ['entry.saved', 'Ana', 1],
        ['entry.saved', 'Eric', 1],
      ],
    )
  })

  it('the name of a program goes out redacted', async () => {
    await event('law', 'entry.saved', 5, { client: 'My agent postgres://ana:hunter2secret@db.local/x' })
    const l = (await latest())[0]
    assert.ok(l?.client?.startsWith('My agent') && !l.client.includes('hunter2secret'), String(l?.client))
  })

  it('a purged entry, or what is of another brain, opens for nobody', async () => {
    const save = async (slug: string, title: string) => {
      const r = await w.call(eric.key, 'POST', `/v1/brains/${slug}/entries`, {
        type: 'learning',
        title,
        content: `${title}: what we saw.`,
      })
      return (r.body.receipt as { entryId: string }).entryId
    }
    const gone = await save('law', 'Purged since')
    const other = await save('crm', 'Of the other brain')
    const session = String(
      (await w.db.one('SELECT session_id FROM entries WHERE id = $1', [other]))?.session_id,
    )
    await w.db.query("UPDATE entries SET state = 'purged' WHERE id = $1", [gone])
    await w.db.query('DELETE FROM events')
    await event('law', 'entry.saved', 9, { target: gone, label: 'Purged since' })
    await event('law', 'session.closed', 8, { target: session })
    await event('law', 'entry.revised', 7, { target: other })
    assert.deepEqual(
      (await latest()).map((l) => l.to),
      [null, null, null],
    )
    assert.ok(!JSON.stringify(await latest()).includes('Purged since'))
  })

  describe('what is kept of a portrait', () => {
    const law = async (key = eric.key) => (await home(key)).brains.find((b) => b.slug === 'law')
    it('a change to the wiki is drawn at once in a small brain; the words of its areas always are', async () => {
      const areas = async () => Object.fromEntries((await law())?.areas.map((a) => [a.area, a.title]) ?? [])
      await areas()
      await change(create('tax'))
      assert.equal((await areas()).tax, 'Page tax')
      // What is purged is purged here too: nothing is drawn again for it.
      await w.db.query("UPDATE pages SET title = '[purged]' WHERE brain_id = $1 AND address = 'tax'", [
        ids.law,
      ])
      assert.equal((await areas()).tax, '[purged]')
      await w.db.query("UPDATE pages SET status = 'retired' WHERE brain_id = $1 AND address = 'tax'", [
        ids.law,
      ])
      assert.equal((await areas()).tax ?? null, null)
    })

    it('a large one is not gone through again for some minutes; its use is of each person, every time', async () => {
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
           SELECT 'big' || i, $1, 'big/' || i, 'topic', 'x', 'current', now(), now() FROM generate_series(1, 3000) i`,
        [ids.law],
      )
      time += 6 * 60_000
      const count = async (key?: string) => (await law(key))?.areas.find((a) => a.area === 'big')?.count
      assert.equal(await count(), 3000)
      await w.db.query("DELETE FROM pages WHERE id = 'big1'")
      await change(create('code/five'))
      assert.equal(await count(), 3000, 'kept')
      await w.db.query(
        "INSERT INTO trail (brain_id, at, account_id, credential_id, kind) SELECT $1, $2, $3, id, 'read' FROM credentials WHERE account_id = $3 LIMIT 1",
        [ids.law, new Date(time), ana.id],
      )
      const uses = async (key: string) => (await law(key))?.week.at(-1)?.uses
      assert.deepEqual([await uses(eric.key), await uses(ana.key)], [1, 1])
      assert.deepEqual([(await law())?.own, (await law(ana.key))?.own], [false, true])
      // Who is not in the brain gets nothing of what is kept.
      const cy = await w.person('Cy')
      assert.deepEqual((await home(cy.key)).brains, [])
      time += 6 * 60_000
      assert.equal(await count(), 2999, 'and drawn again')
    })
  })
})
