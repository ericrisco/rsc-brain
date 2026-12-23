// Spec learning-memory D5, CA-D13 (it was CA14 and CA15 of v0.6, by the places in two lists): with meaning search on, what
// is found by words and is close in meaning too is worth more than what is found one way only, and its relevance is still
// from 0 to 1; a superseded page still goes after the page that replaced it. On the three databases (with pgvector,
// closeness is its operator's).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { limitSearchFeatures, searchFeatures } from '../../src/db/extensions.ts'
import { embedRound } from '../../src/domain/meaning.ts'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { skipPg, TEST_SEARCH } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Hit = {
  address?: string
  why: string
  reason: string
  score?: number
  factors?: { relevance: number }
}

describe('found by words and by meaning (v0.6, learning-memory D5)', { skip: skipPg }, () => {
  let w: World
  let test: FakeProvider
  let eric: { id: string; key: string }
  let web: string

  const page = async (address: string, title: string, body: string) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/mx/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title,
      summary: '',
      body,
    })
    assert.equal(r.status, 201, r.text)
    w.advance(60_000)
  }
  const find = async (q: string, extra = '') => {
    const r = await w.call(
      eric.key,
      'GET',
      `/v1/search?brains=mx&in=pages&q=${encodeURIComponent(q)}${extra}`,
    )
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.meaning, 'on', r.text)
    return r.body.items as Hit[]
  }
  const process = async () => {
    for (let i = 0; i < 10; i++) await embedRound(w.db, { test }, w.clock)
  }

  before(async () => {
    test = fakeProvider('test', 'fake-1')
    w = await world({ meaning: { test } })
    eric = await w.person('Eric')
    const admin = await w.person('Admin', { isAdmin: true })
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'mx', purpose: 'Mixing.' })
    web = await w.web(eric.id)
    const on = await w.callWeb(await w.web(admin.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
    // Found both ways: the word once, and close in meaning.
    await page('both', 'Both', 'Retention of a video, said once.')
    // Found by meaning only: no word of the search, the same concept.
    await page('meaning-only', 'Stay', 'How long people stay before the drop.')
    await process()
    // Found by words only, and the most by words: written after the vectors were made.
    await page('words-only', 'Retention', 'Retention retention retention: retention, retention.')
  })
  after(async () => w.close())

  it('CA14: found both ways, once in the text, it goes before what is only close in meaning', async () => {
    const got = await find('retention')
    const at = (a: string) => got.findIndex((h) => h.address === a)
    // Its title says nothing else, and that is worth more than being close.
    assert.deepEqual([at('words-only'), at('both'), at('meaning-only')], [0, 1, 2], JSON.stringify(got))
    assert.equal(got[1]?.reason, 'matched by words and meaning')
    assert.equal(got.find((h) => h.address === 'meaning-only')?.why, 'meaning')
  })

  it('CA-D13: of two that say the same, the one that is close in meaning too goes first, and none goes over 1', async () => {
    await page('said', 'Papaya', 'Papaya, and what people do: they leave.')
    await page('close', 'Papaya', 'Papaya, and what people do: they stay.')
    await process()
    const got = await find('papaya retention')
    const of = (a: string) => got.find((h) => h.address === a)
    assert.deepEqual([of('close')?.why, of('said')?.why], ['words+meaning', 'words'])
    assert.ok(Number(of('close')?.score) > Number(of('said')?.score), JSON.stringify(got))
    for (const h of got) assert.ok(Number(h.factors?.relevance) > 0 && Number(h.factors?.relevance) <= 1)
  })

  // Review of feat/v06 (5): when pgvector's operator fails (here a stored vector it refuses), closeness is worked
  // out the other way, and meaning search stays on.
  it('pgvector failing: the closeness is the sum of products, and meaning stays on', async (t) => {
    if (!(await searchFeatures(w.db)).vector) return t.skip('pgvector is not used on this database')
    const p = await w.db.one<{ id: string; brain_id: string }>(
      "SELECT id, brain_id FROM pages WHERE address = 'words-only'",
    )
    const nan = [Number.NaN, ...new Array(31).fill(0)]
    await w.db.query(
      `INSERT INTO meaning_vectors (kind, target_id, brain_id, provider, model, text_hash, vec, updated_at)
       VALUES ('page', $1, $2, 'test', 'fake-1', 'not this text', $3::real[], now())`,
      [p?.id, p?.brain_id, nan],
    )
    try {
      const got = await find('retention')
      assert.ok(
        got.some((h) => h.address === 'meaning-only' && h.why === 'meaning'),
        JSON.stringify(got),
      )
    } finally {
      await w.db.query("DELETE FROM meaning_vectors WHERE text_hash = 'not this text'")
    }
  })

  it('closeness is the same with pgvector as without it', async () => {
    const order = async () => (await find('retention')).map((h) => `${h.address}:${h.why}`)
    const withAll = await order()
    limitSearchFeatures(w.db, { vector: false })
    try {
      assert.deepEqual(await order(), withAll)
    } finally {
      limitSearchFeatures(w.db, TEST_SEARCH === 'bm25' ? { vector: false } : {})
    }
  })

  it('CA15: with meaning on, a superseded page still goes after the page that replaced it', async () => {
    await page('old-retention', 'Retention retention', 'Retention retention retention retention.')
    await page('new-retention', 'Audience', 'People stay.')
    const r = await w.callWeb(web, 'POST', '/v1/brains/mx/wiki/changes', {
      op: 'status',
      address: 'old-retention',
      status: 'superseded',
      supersededBy: 'new-retention',
      reason: 'Replaced.',
    })
    assert.equal(r.status < 300, true, r.text)
    await process()
    const got = (await find('retention', '&include=superseded')).map((h) => h.address)
    assert.ok(got.includes('new-retention') && got.includes('old-retention'), got.join(', '))
    assert.ok(got.indexOf('new-retention') < got.indexOf('old-retention'), got.join(', '))
  })
})
