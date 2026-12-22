// Purging revisions of a page (spec B2 «Historia», CA25; review of v0.10.0, third round): a purge that answers 200 leaves
// no word of the purged revision on the page, whatever put it there: being the newest, being the one an earlier purge
// fell back to, or being put back by an undo or a revert.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('a purged revision is not on the page', { skip: skipPg }, () => {
  let w: World
  let web: string
  let key: string
  let n = 0
  before(async () => {
    w = await world()
    const bruna = await w.person('Bruna', { isAdmin: true })
    key = bruna.key
    await w.call(key, 'POST', '/v1/brains', { slug: 'ar', purpose: 'Purges.' })
    web = await w.web(bruna.id)
  })
  after(async () => w.close())

  const act = async (body: Json) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/ar/wiki/changes', body)
    assert.equal(r.status, 201, r.text)
  }
  // A page whose revision n has the title «Title n», the body «Body n <word n>» and a source of its own.
  const word = (k: number) => `Name${k}word`
  const pageOf = async (revisions: number) => {
    n += 1
    const address = `page/${n}`
    const said = (k: number) => ({
      title: `Title ${k}`,
      summary: `Summary ${k}.`,
      body: `Body ${k} ${word(k)}.`,
      sources: [{ url: `https://example.com/${k}` }],
    })
    await act({ op: 'create', address, type: 'topic', ...said(1) })
    for (let k = 2; k <= revisions; k++)
      await act({ op: 'edit', address, baseRevision: k - 1, reason: 'R.', ...said(k) })
    return address
  }
  const revert = (address: string, toRevision: number) =>
    act({ op: 'revert', address, toRevision, reason: 'R.' })
  const purge = async (address: string, revisions: number[], text: string) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/ar/wiki/purge', {
      address,
      revisions,
      text: [text],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    return r.body as { revisions: number[] }
  }
  const shows = async (address: string) => {
    const r = await w.call(key, 'GET', `/v1/brains/ar/pages/${address}`)
    assert.equal(r.status, 200, r.text)
    const { page, sources } = r.body as { page: Json; sources?: Array<{ url?: string }> }
    return [page.title, page.summary, page.body, (sources ?? []).map((s) => s.url).filter(Boolean)]
  }
  const like = (k: number, body = `Body ${k} ${word(k)}.`) => [
    `Title ${k}`,
    `Summary ${k}.`,
    body,
    [`https://example.com/${k}`],
  ]
  const restores = async (address: string) =>
    (
      await w.db.query(
        'SELECT r.revision, r.restores FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.address = $1 ORDER BY 1',
        [address],
      )
    ).map((r) => r.restores)

  it('the one an earlier purge fell back to, one after the other, down to nothing', async () => {
    const a = await pageOf(4)
    await purge(a, [4], word(4))
    assert.deepEqual(await shows(a), like(3))
    // One that is not shown changes nothing on the page.
    await purge(a, [2], word(2))
    assert.deepEqual(await shows(a), like(3))
    await purge(a, [3], word(3))
    assert.deepEqual(await shows(a), like(1))
    assert.deepEqual(await restores(a), [null, null, null, 1], 'and it says whose words they are')
    await purge(a, [1], word(1))
    const p = await w.db.one('SELECT title, summary, body, status FROM pages WHERE address = $1', [a])
    assert.deepEqual({ ...p }, { title: '[purged]', summary: '', body: '', status: 'retired' })
    assert.deepEqual(await restores(a), [null, null, null, null])
  })

  it('the one a revert put back, also through another: what is a copy of it goes with it, and the answer says so', async () => {
    const a = await pageOf(3)
    await revert(a, 2)
    await act({ op: 'edit', address: a, baseRevision: 4, body: 'Five.', reason: 'R.' })
    await revert(a, 4)
    assert.deepEqual((await shows(a)).slice(0, 3), like(2).slice(0, 3))
    const r = await purge(a, [2], word(2))
    assert.deepEqual(r.revisions, [2, 4, 6])
    assert.deepEqual((await shows(a)).slice(0, 3), ['Title 2', 'Summary 2.', 'Five.'])
    const history = await w.db.query(
      'SELECT r.revision, r.body FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.address = $1 ORDER BY 1',
      [a],
    )
    assert.deepEqual(
      history.map((x) => x.body !== ''),
      [true, false, true, false, true, false],
    )
  })

  it('a page written again since keeps what it says', async () => {
    const a = await pageOf(3)
    await revert(a, 2)
    await act({ op: 'edit', address: a, baseRevision: 4, body: 'Written anew.', title: 'New', reason: 'R.' })
    await purge(a, [2], word(2))
    assert.deepEqual((await shows(a)).slice(0, 3), ['New', 'Summary 2.', 'Written anew.'])
  })

  // The same words are the same words, whatever wrote them again: nothing of what was purged stays on the page.
  it('a page undone when it was new, and that undone: every revision that says the same goes', async () => {
    const a = 'undone/new'
    // The undo of a key is a change of its own, which can be undone.
    const mine = await w.db.one("SELECT id FROM credentials WHERE kind = 'token'")
    const may = await w.callWeb(web, 'PUT', `/v1/brains/ar/wiki/writers/${mine?.id}`)
    assert.equal(may.status, 200, may.text)
    const p = await w.call(key, 'POST', '/v1/brains/ar/proposals', {
      title: 'New',
      ops: [
        {
          op: 'create',
          address: a,
          type: 'topic',
          title: 'Title 1',
          summary: 'Summary 1.',
          body: `Body 1 ${word(1)}.`,
          sources: [{ url: 'https://example.com/1' }],
          reason: 'R.',
        },
      ],
    })
    assert.equal(p.status, 201, p.text)
    const undo = async (id: unknown) => {
      const r = await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, {})
      assert.equal(r.status, 200, r.text)
      return (await w.db.one('SELECT id FROM wiki_changes ORDER BY created_at DESC, id DESC LIMIT 1'))?.id
    }
    w.advance(1000)
    const first = await undo(p.body.undo)
    w.advance(1000)
    await undo(first)
    assert.deepEqual((await shows(a)).slice(0, 3), like(1).slice(0, 3))
    assert.deepEqual((await purge(a, [1], word(1))).revisions, [1, 2, 3])
    const left = await w.db.one('SELECT title, summary, body, status FROM pages WHERE address = $1', [a])
    assert.deepEqual({ ...left }, { title: '[purged]', summary: '', body: '', status: 'retired' })
  })

  it('a change of the status alone after it, whichever of the two is named', async () => {
    for (const named of [2, 3]) {
      const a = await pageOf(2)
      await act({ op: 'status', address: a, status: 'stale', reason: 'R.' })
      assert.deepEqual((await purge(a, [named], word(2))).revisions, [2, 3])
      assert.deepEqual((await shows(a)).slice(0, 3), like(1).slice(0, 3))
    }
  })

  it('a copy of a copy that an older version had purged on its own', async () => {
    const a = await pageOf(3)
    await revert(a, 1)
    await act({ op: 'edit', address: a, baseRevision: 4, body: 'Five.', reason: 'R.' })
    await revert(a, 4)
    // As v0.9 purged the first copy: it alone, and with none of its words.
    await w.db.query(
      `UPDATE page_revisions r SET title = '[purged]', summary = '', body = '', note = NULL, purged_at = now(),
         purged_by = author_id, purged_reason = 'R' FROM pages p WHERE p.id = r.page_id AND p.address = $1 AND r.revision = 4`,
      [a],
    )
    // The first was written over since, so only the chain says that the last is a copy of it.
    await w.db.query(
      "UPDATE page_revisions r SET summary = 'Scrubbed.' FROM pages p WHERE p.id = r.page_id AND p.address = $1 AND r.revision = 1",
      [a],
    )
    assert.deepEqual((await purge(a, [1], word(1))).revisions, [1, 6])
    assert.deepEqual((await shows(a)).slice(0, 3), ['Title 1', 'Summary 1.', 'Five.'])
  })
})
