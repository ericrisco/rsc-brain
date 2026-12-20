// e2e findings F25/F42: a person in the web (a PM without an agent, say) creates a wiki page with «New page». The same
// rules as every other change: a curator writes it directly, as an edit by hand; a contributor sends it as a
// proposal citing a note of theirs in the journal, which applies at once and waits in «Review later» for a curator
// (e2e Alex B02), or waits in Proposals when the brain asks first; a
// reader cannot. These are the two routes the web's button calls.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('a page made by a person in the web (F25, F42)', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let rita: { id: string; key: string }
  const page = (address: string) => ({
    op: 'create',
    address,
    type: 'guide',
    title: `Page ${address}`,
    summary: `How we do ${address}.`,
    body: `The steps of ${address}.`,
    tags: [],
    sources: [],
    links: [],
    reason: 'Written by hand in the web.',
  })

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    rita = await w.person('Rita')
    assert.equal((await w.call(cora.key, 'POST', '/v1/brains', { slug: 'np' })).status, 201)
    await w.member('np', cole.id, 'contributor')
    await w.member('np', rita.id, 'reader')
  })
  after(() => w.close())

  it('a curator writes it directly: the page is there, by hand', async () => {
    const web = await w.web(cora.id)
    const r = await w.callWeb(web, 'POST', '/v1/brains/np/wiki/changes', page('processes/conventions'))
    assert.equal(r.status, 201, r.text)
    // A curator's own gesture is reviewed: nothing for anyone to look at again.
    const later = await w.call(cora.key, 'GET', '/v1/brains/np/wiki/changes')
    assert.ok(!JSON.stringify(later.body).includes('processes/conventions'), later.text)
    const read = await w.call(cora.key, 'GET', '/v1/brains/np/pages/processes/conventions')
    assert.equal(read.status, 200, read.text)
    assert.equal((read.body.page as { title: string }).title, 'Page processes/conventions')
  })

  it("a contributor sends it as a proposal: it applies at once and waits in the curators' Review later", async () => {
    const web = await w.web(cole.id)
    // A contributor cannot write by hand…
    const direct = await w.callWeb(web, 'POST', '/v1/brains/np/wiki/changes', page('processes/rates'))
    assert.equal(direct.status, 403, direct.text)
    // …but proposes, as agents do: what they wrote goes to the journal first, and the new page cites it.
    const note = await w.callWeb(web, 'POST', '/v1/brains/np/entries', {
      type: 'note',
      title: 'Page processes/rates',
      content: 'The steps of processes/rates.',
    })
    assert.equal(note.status, 201, note.text)
    const entryId = (note.body.receipt as { entryId: string }).entryId
    const r = await w.callWeb(web, 'POST', '/v1/brains/np/proposals', {
      title: 'New page: Page processes/rates',
      reason: 'Written by hand in the web.',
      ops: [{ ...page('processes/rates'), sources: [{ entryId }] }],
    })
    assert.equal(r.status, 201, r.text)
    assert.equal(r.body.status, 'applied', r.text)
    assert.equal((await w.call(cole.key, 'GET', '/v1/brains/np/pages/processes/rates')).status, 200)
    // The curators learn of it (e2e Alex B02): a contributor's page waits in Review later, as an agent's change does.
    const later = await w.call(cora.key, 'GET', '/v1/brains/np/wiki/changes')
    assert.equal(later.status, 200, later.text)
    assert.ok(JSON.stringify(later.body).includes('processes/rates'), later.text)
    // Round 3 (B09): it says where it came from, the web, never «a key».
    const items = later.body.items as Array<{ keyName: string | null; pages?: unknown }>
    const mine = items.find((x) => JSON.stringify(x).includes('processes/rates'))
    assert.equal(mine?.keyName, 'the web', later.text)
    const unreviewed = await w.call(cora.key, 'GET', '/v1/brains/np/pages/processes/rates')
    assert.equal((unreviewed.body.page as { unreviewed?: boolean }).unreviewed, true, unreviewed.text)
    const log = await w.call(cora.key, 'GET', '/v1/brains/np/wiki/log')
    assert.ok(JSON.stringify(log.body).includes('processes/rates'), log.text)
  })

  it("in a brain that asks first, a contributor's page waits in Proposals", async () => {
    const curatorWeb = await w.web(cora.id)
    const set = await w.callWeb(curatorWeb, 'PUT', '/v1/brains/np/wiki/settings', { writeMode: 'ask_first' })
    assert.equal(set.status, 200, set.text)
    const web = await w.web(cole.id)
    const note = await w.callWeb(web, 'POST', '/v1/brains/np/entries', {
      type: 'note',
      title: 'Page processes/holidays',
      content: 'The steps of processes/holidays.',
    })
    const entryId = (note.body.receipt as { entryId: string }).entryId
    const r = await w.callWeb(web, 'POST', '/v1/brains/np/proposals', {
      title: 'New page: Page processes/holidays',
      ops: [{ ...page('processes/holidays'), sources: [{ entryId }] }],
    })
    assert.equal(r.status, 201, r.text)
    assert.equal((r.body.proposal as { status: string }).status, 'pending', r.text)
    assert.equal((await w.call(cole.key, 'GET', '/v1/brains/np/pages/processes/holidays')).status, 404)
    await w.callWeb(curatorWeb, 'PUT', '/v1/brains/np/wiki/settings', { writeMode: 'auto' })
  })

  it('a reader can do neither', async () => {
    const web = await w.web(rita.id)
    const direct = await w.callWeb(web, 'POST', '/v1/brains/np/wiki/changes', page('processes/x'))
    assert.equal(direct.status, 403)
    const proposed = await w.callWeb(web, 'POST', '/v1/brains/np/proposals', {
      title: 'New page',
      ops: [page('processes/x')],
    })
    assert.equal(proposed.status, 403)
  })
})
