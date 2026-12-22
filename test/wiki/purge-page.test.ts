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
})
