// The changes of a wiki as people read them (spec learning-memory A2, usability T1): the pages and operations of each,
// what a part did and why, who wrote later on a page, what an overwrite replaced, and the comment of an undo.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('the changes of a wiki, as people read them (usability T1)', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let coraWeb: string

  const plant = (address: string, extra: Json = {}) =>
    w.callWeb(coraWeb, 'POST', '/v1/brains/ru/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title: address,
      summary: address,
      body: address,
      ...extra,
    })
  const propose = async (title: string, ops: Json[]) => {
    const r = await w.call(cole.key, 'POST', '/v1/brains/ru/proposals', { title, ops })
    assert.equal(r.status, 201, r.text)
    return String(r.body.undo)
  }
  const tray = async (query = '') =>
    (await w.callWeb(coraWeb, 'GET', `/v1/brains/ru/wiki/changes${query}`)).body as {
      items: Array<Json & { id: string; state: string; pages: Array<{ address: string; op: string | null }> }>
      total: number
    }
  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'ru', purpose: 'Usability.' })
    await w.member('ru', cole.id, 'contributor')
    coraWeb = await w.web(cora.id)
  })
  after(async () => w.close())

  it('M1 and M2: the list says the pages and operations; since filters; a part says what it did and why', async () => {
    await plant('m/target')
    await plant('m/old')
    const id = await propose('Link and move', [
      { op: 'link', address: 'm/target', kind: 'related', to: 'm/old', reason: 'They go together.' },
      { op: 'move', address: 'm/old', to: 'm/new', reason: 'A better name.' },
    ])
    const it = (await tray()).items.find((x) => x.id === id)
    assert.deepEqual(it?.pages, [
      { address: 'm/target', op: 'link' },
      { address: 'm/new', op: 'move' },
    ])
    const later = new Date(w.now.getTime() + 60_000).toISOString()
    assert.equal((await tray(`?since=${encodeURIComponent(later)}`)).items.length, 0)
    // The total counts with the same filter (closing review N2).
    assert.equal((await tray(`?since=${encodeURIComponent(later)}`)).total, 0)
    assert.ok((await tray()).total > 0)
    assert.ok(
      (await tray(`?since=${encodeURIComponent(w.now.toISOString())}`)).items.some((x) => x.id === id),
    )
    assert.equal((await w.callWeb(coraWeb, 'GET', '/v1/brains/ru/wiki/changes?since=yesterday')).status, 400)
    const parts = (await w.callWeb(coraWeb, 'GET', `/v1/wiki/changes/${id}`)).body.parts as Array<{
      operation: Json | null
    }>
    assert.deepEqual(parts[0]?.operation, {
      op: 'link',
      reason: 'They go together.',
      kind: 'related',
      to: 'm/old',
    })
    assert.deepEqual(parts[1]?.operation, {
      op: 'move',
      reason: 'A better name.',
      from: 'm/old',
      to: 'm/new',
    })
  })

  it('M4 and M5: a conflict names who wrote later and when; an overwrite says what it replaced; the comment and its correction stay', async () => {
    await plant('c/page')
    const id = await propose('Edit', [
      { op: 'edit', address: 'c/page', baseRevision: 1, body: 'Agent words.', reason: 'Clearer.' },
    ])
    w.advance(60_000)
    const at = w.now.toISOString()
    await w.callWeb(coraWeb, 'PATCH', '/v1/brains/ru/pages/c/page', { baseRevision: 2, body: 'Cora words.' })
    const clash = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {})
    assert.equal(clash.body.error?.code, 'undo_conflict')
    const pages = (clash.body.error as { pages?: Array<Json> }).pages ?? []
    assert.deepEqual(pages, [
      {
        address: 'c/page',
        changeRevision: 2,
        currentRevision: 3,
        editedBy: 'Cora',
        editedAt: at,
        differs: ['revision'],
        links: [],
      },
    ])
    const over = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {
      overwrite: ['c/page'],
      comment: 'Keep the page as it was.',
    })
    assert.equal(over.status, 200, over.text)
    assert.deepEqual(over.body.overwritten, [
      { address: 'c/page', revisions: [3], editedBy: ['Cora'], leftAsIs: [] },
    ])
    const change = (await w.callWeb(coraWeb, 'GET', `/v1/wiki/changes/${id}`)).body.change as Json
    assert.equal(change.comment, 'Keep the page as it was.')
    assert.equal(change.correction, over.body.correction)
  })
})
