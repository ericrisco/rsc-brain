// A change of «Review later» shows all it changed, not only the body (spec rsc-brain-agent-review, CA4: an agent keeps
// only what it read): the title, summary, type, tags, status, what supersedes it, sources, links and address, each
// before and after, and only those that changed. What was purged, or the caller may not read, is said and never shown.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Field = { field: string; before: unknown; after: unknown; purged?: true }
type Detail = {
  parts: Array<{ address: string; diff: string; created: boolean; fields: Field[] }>
  sourceEntries: Array<{ id: string; title: string | null; state: string }>
  fingerprint: string
}

describe('a change shows every field it changed', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let factory: { id: string; key: string }
  let hermes: { id: string; key: string }
  let coraWeb: string
  let entry: [string, string]
  let n = 0

  const fresh = () => {
    n += 1
    return `f/${n}`
  }
  const save = async (title: string) => {
    const r = await w.call(cora.key, 'POST', '/v1/brains/cf/entries', {
      type: 'fact',
      title,
      content: `${title}.`,
    })
    return (r.body.receipt as { entryId: string }).entryId
  }
  const byCora = async (op: Json) => {
    const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/cf/wiki/changes', { reason: 'By hand.', ...op })
    assert.equal(r.status, 201, r.text)
  }
  const page = async (extra: Json = {}) => {
    const address = fresh()
    await byCora({
      op: 'create',
      address,
      type: 'topic',
      title: 'Old title',
      summary: 'Old summary.',
      body: 'The body.',
      tags: ['old'],
      sources: [{ entryId: entry[0] }],
      ...extra,
    })
    return address
  }
  const propose = async (ops: Json[], title = 'A change') => {
    const r = await w.call(factory.key, 'POST', '/v1/brains/cf/proposals', {
      title,
      ops: ops.map((o) => ({ reason: 'R.', ...o })),
    })
    assert.equal(r.status, 201, r.text)
    return String(r.body.undo)
  }
  const read = async (id: string, key = hermes.key) => {
    const r = await w.call(key, 'GET', `/v1/wiki/changes/${id}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Detail
  }
  const only = async (id: string) => {
    const d = await read(id)
    assert.equal(d.parts.length, 1)
    return d.parts[0] as Detail['parts'][number]
  }

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    factory = await w.service('Factory')
    hermes = await w.service('Hermes')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'cf', purpose: 'Fields.' })
    for (const a of [factory, hermes]) await w.member('cf', a.id, 'contributor')
    coraWeb = await w.web(cora.id)
    for (const a of [factory, hermes]) {
      const k = await w.db.one('SELECT id FROM credentials WHERE account_id = $1', [a.id])
      assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/cf/wiki/writers/${k?.id}`)).status, 200)
    }
    entry = [await save('First entry'), await save('Second entry')]
  })
  after(async () => w?.close())

  const EDITS: Array<[string, Json, unknown, () => unknown]> = [
    ['title', { title: 'New title' }, 'Old title', () => 'New title'],
    ['summary', { summary: 'New summary.' }, 'Old summary.', () => 'New summary.'],
    ['type', { type: 'guide' }, 'topic', () => 'guide'],
    ['tags', { tags: ['new', 'old'] }, ['old'], () => ['new', 'old']],
  ]
  for (const [field, change, was, is] of EDITS)
    it(`only the ${field}: before and after, and an empty difference of the body`, async () => {
      const address = await page()
      const p = await only(await propose([{ op: 'edit', address, baseRevision: 1, ...change }]))
      assert.deepEqual([p.diff, p.fields], ['', [{ field, before: was, after: is() }]])
    })

  it('only the sources: the entries are named; a link, what it links', async () => {
    const [address, other] = [await page(), await page()]
    const id = await propose([
      {
        op: 'edit',
        address,
        baseRevision: 1,
        sources: [{ entryId: entry[1] }, { url: 'https://example.test/x', title: 'X' }],
      },
    ])
    const p = await only(id)
    assert.deepEqual(p.fields, [
      {
        field: 'sources',
        before: [{ entryId: entry[0] }],
        after: [{ entryId: entry[1] }, { url: 'https://example.test/x', title: 'X' }],
      },
    ])
    assert.deepEqual(
      new Map((await read(id)).sourceEntries.map((s) => [s.id, s])),
      new Map([
        [entry[0], { id: entry[0], title: 'First entry', state: 'active' }],
        [entry[1], { id: entry[1], title: 'Second entry', state: 'active' }],
      ]),
    )
    const link = await only(await propose([{ op: 'link', address, kind: 'related', to: other }]))
    assert.deepEqual(link.fields, [{ field: 'links', before: [], after: [{ kind: 'related', to: other }] }])
  })

  it('a status, what supersedes it, and an address', async () => {
    const [address, by] = [await page(), await page()]
    const stale = await only(await propose([{ op: 'status', address, status: 'stale' }]))
    assert.deepEqual(stale.fields, [{ field: 'status', before: 'current', after: 'stale' }])
    const id = await propose([
      { op: 'link', address: by, kind: 'supersedes', to: address },
      { op: 'status', address, status: 'superseded', supersededBy: by },
    ])
    const gone = (await read(id)).parts.find((p) => p.address === address)
    assert.deepEqual(gone?.fields, [
      { field: 'status', before: 'stale', after: 'superseded' },
      { field: 'supersededBy', before: null, after: by },
    ])
    const moved = await only(await propose([{ op: 'move', address: by, to: `${by}/moved` }]))
    assert.deepEqual(moved.fields, [{ field: 'address', before: by, after: `${by}/moved` }])
  })

  it('what supersedes it, from one page to another', async () => {
    const [address, first, second] = [await page(), await page(), await page()]
    const by = (x: string) => [
      { op: 'link', address: x, kind: 'supersedes', to: address },
      { op: 'status', address, status: 'superseded', supersededBy: x },
    ]
    await propose(by(first))
    const id = await propose(by(second))
    const gone = (await read(id)).parts.find((p) => p.address === address)
    assert.deepEqual(gone?.fields, [{ field: 'supersededBy', before: first, after: second }])
    // And its undo puts the first back.
    const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {})
    assert.equal(r.status, 200, r.text)
    const now = await w.db.one(
      'SELECT s.address FROM pages p JOIN pages s ON s.id = p.superseded_by WHERE p.address = $1',
      [address],
    )
    assert.equal(now?.address, first)
  })

  it('only the body: no field; several at once, written directly: each of them', async () => {
    const address = await page()
    const body = await only(await propose([{ op: 'edit', address, baseRevision: 1, body: 'Another.' }]))
    assert.deepEqual(body.fields, [])
    assert.match(body.diff, /\+Another\./)
    const r = await w.call(factory.key, 'POST', '/v1/brains/cf/wiki/write', {
      title: 'Direct',
      ops: [{ op: 'edit', address, baseRevision: 2, title: 'T2', summary: 'S2.', tags: [], reason: 'R.' }],
    })
    assert.ok(r.status < 300, r.text)
    const p = await only(String(r.body.undo))
    assert.deepEqual(
      p.fields.map((f) => [f.field, f.before, f.after]),
      [
        ['title', 'Old title', 'T2'],
        ['summary', 'Old summary.', 'S2.'],
        ['tags', ['old'], []],
      ],
    )
  })

  it('a new page: all it holds, with nothing before; what it does not hold is not said', async () => {
    const address = fresh()
    const create = { op: 'create', address, type: 'topic', title: 'New', summary: 'S.', body: 'B.' }
    const p = await only(await propose([{ ...create, sources: [{ entryId: entry[0] }] }]))
    assert.equal(p.created, true)
    assert.deepEqual(p.fields, [
      { field: 'type', before: null, after: 'topic' },
      { field: 'title', before: null, after: 'New' },
      { field: 'summary', before: null, after: 'S.' },
      { field: 'sources', before: null, after: [{ entryId: entry[0] }] },
    ])
  })

  it('a source forgotten since: its title only for a curator; purged, for nobody; in a conflict too', async () => {
    const [mine, lost] = [await save('Forgotten entry'), await save('Purged entry')]
    const address = await page()
    const id = await propose([
      { op: 'edit', address, baseRevision: 1, sources: [{ entryId: mine }, { entryId: lost }] },
    ])
    assert.equal(
      (await w.call(cora.key, 'POST', `/v1/entries/${mine}/forget`, { reason: 'wrong' })).status,
      200,
    )
    await w.db.query("UPDATE entries SET state = 'purged' WHERE id = $1", [lost])
    const named = (d: Detail) =>
      [mine, lost].map((x) => d.sourceEntries.find((s) => s.id === x)).map((s) => [s?.title, s?.state])
    assert.deepEqual(named(await read(id)), [
      [null, 'forgotten'],
      [null, 'purged'],
    ])
    assert.deepEqual(named(await read(id, cora.key)), [
      ['Forgotten entry', 'forgotten'],
      [null, 'purged'],
    ])
    const r = await w.call(hermes.key, 'POST', `/v1/wiki/changes/${id}/keep`, {
      fingerprint: 'an old one',
      reason: 'R.',
    })
    assert.equal(r.body.error?.code, 'change_changed')
    assert.deepEqual((r.body.error as unknown as { current: Detail }).current, await read(id))
    assert.doesNotMatch(r.text, /Forgotten entry|Purged entry/)
  })

  it('a purged revision: what was purged is said, not shown; its type, status and address stay', async () => {
    const address = await page()
    const id = await propose([
      { op: 'edit', address, baseRevision: 1, title: 'About Zerzura', type: 'guide', tags: ['zerzura'] },
    ])
    const admin = await w.person('Boss', { isAdmin: true })
    const r = await w.callWeb(await w.web(admin.id), 'POST', '/v1/brains/cf/wiki/purge', {
      address,
      revision: 2,
      text: ['Zerzura'],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    const p = await only(id)
    assert.equal(p.diff, 'purged')
    const gone = (field: string) => ({ field, before: null, after: null, purged: true })
    assert.deepEqual(p.fields, [
      { field: 'type', before: 'topic', after: 'guide' },
      ...['title', 'summary', 'tags', 'sources', 'links'].map(gone),
    ])
    assert.doesNotMatch(JSON.stringify(await read(id)), /zerzura|Old title/i)
  })

  it('the fingerprint moves when any of them changes after it was read', async () => {
    const other = await page()
    const by = await page()
    const after: Record<string, (address: string) => Json[]> = {
      title: (address) => [{ op: 'edit', address, baseRevision: 2, title: 'Later' }],
      summary: (address) => [{ op: 'edit', address, baseRevision: 2, summary: 'Later.' }],
      type: (address) => [{ op: 'edit', address, baseRevision: 2, type: 'guide' }],
      tags: (address) => [{ op: 'edit', address, baseRevision: 2, tags: ['later'] }],
      sources: (address) => [{ op: 'edit', address, baseRevision: 2, sources: [{ entryId: entry[1] }] }],
      links: (address) => [{ op: 'link', address, kind: 'related', to: other }],
      status: (address) => [{ op: 'status', address, status: 'stale' }],
      supersededBy: (address) => [
        { op: 'link', address: by, kind: 'supersedes', to: address },
        { op: 'status', address, status: 'superseded', supersededBy: by },
      ],
      address: (address) => [{ op: 'move', address, to: `${address}/later` }],
    }
    for (const [field, ops] of Object.entries(after)) {
      const address = await page()
      const id = await propose([{ op: 'edit', address, baseRevision: 1, body: 'Read.' }])
      const { fingerprint } = await read(id)
      assert.equal((await read(id)).fingerprint, fingerprint, 'it is the same while nothing changes')
      await propose(ops(address))
      assert.notEqual((await read(id)).fingerprint, fingerprint, field)
      const r = await w.call(hermes.key, 'POST', `/v1/wiki/changes/${id}/keep`, {
        fingerprint,
        reason: 'As read.',
      })
      assert.equal(r.body.error?.code, 'change_changed', field)
    }
  })
})
