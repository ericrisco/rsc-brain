// Spec learning-memory D3 and D4: a long text is found by what any part of it says, takes one place, and shows that part; and
// what was there before is prepared again without the search stopping (CA-D11, CA-D12, CA-D19).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { embedPending, embedRound } from '../../src/domain/meaning.ts'
import { SNIPPET_WINDOW } from '../../src/domain/search.ts'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Item = { id: string; snippet: string; why: string; factors: { relevance: number } }
type Found = { items: Item[]; next: number | null; leftOut?: { best: Item[] } }

const filler = (n: number) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i} of the manual says how the workshop is cleaned.`).join(
    '\n\n',
  )

describe('long texts, by pieces', { skip: skipPg, timeout: 300_000 }, () => {
  let w: World
  let test: FakeProvider
  let ada: { id: string; key: string }

  const brain = async (slug: string) => {
    const r = await w.call(ada.key, 'POST', '/v1/brains', { slug, purpose: 'P.' })
    assert.equal(r.status, 201, r.text)
  }
  const page = (slug: string, id: string, title: string, body: string, status = 'current') =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_' || $1, id, $1, 'topic', $2, '', $3, $4, $5, $5 FROM brains WHERE slug = $6`,
      [id, title, body, status, w.now, slug],
    )
  const prepare = async () => {
    while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
  }
  const find = async (slug: string, q: string, more = '') => {
    const r = await w.call(ada.key, 'GET', `/v1/search?brains=${slug}&q=${encodeURIComponent(q)}${more}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Found
  }
  const vectors = (id: string) =>
    w.db.query<{ piece: number; pieces: number | null; text_hash: string }>(
      "SELECT piece, pieces, text_hash FROM meaning_vectors WHERE target_id = 'pg_' || $1 ORDER BY piece",
      [id],
    )

  before(async () => {
    test = fakeProvider('test', 'fake-1')
    w = await world({ meaning: { test } })
    ada = await w.person('Ada', { isAdmin: true })
    const on = await w.callWeb(await w.web(ada.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
  })
  after(async () => {
    await w.close()
  })

  it('what is said only at the end of 30 000 characters is found by its meaning (CA-D12)', async () => {
    await brain('end')
    const body = `${filler(480)}\n\n## Last\n\nThe viewers leave when the narrator stops.`
    assert.ok(body.length > 30_000)
    await page('end', 'manual', 'Manual', body)
    for (let i = 0; i < 20; i++)
      await page('end', `o${i}`, `Other ${i}`, 'The workshop is cleaned on Mondays.')
    await prepare()
    const [first] = (await find('end', 'audience')).items
    assert.deepEqual([first?.id, first?.why], ['pg_manual', 'meaning'])
    assert.ok(first?.snippet.includes('The viewers leave'), first?.snippet)
    // The whole of it was sent, a piece at a time, and none longer than what a piece may be.
    assert.ok(test.sent.some((x) => x.includes('Manual\nLast') || x.includes('The viewers leave')))
    assert.ok(test.sent.every((x) => x.length <= 2400))
  })

  it('a text with several pieces that match takes one place, and shows the best of them (CA-D11)', async () => {
    await brain('one')
    const body = [
      `# A\n\nThe viewers.\n\n${filler(120)}`,
      `# B\n\nThe viewers and the zinc.\n\n${filler(120)}`,
      `# C\n\nThe viewers, the zinc and the quartz of the yard.\n\n${filler(120)}`,
    ].join('\n\n')
    await page('one', 'long', 'Long', body)
    await page('one', 'b', 'Note', 'The viewers.')
    await prepare()
    for (const limit of [1, 2, 10]) {
      const f = await find('one', 'audience zinc quartz', `&limit=${limit}`)
      assert.equal(f.items.filter((i) => i.id === 'pg_long').length, 1)
      assert.ok(
        /«zinc».*«quartz»/.test(f.items.find((i) => i.id === 'pg_long')?.snippet ?? ''),
        f.items[0]?.snippet,
      )
    }
    // Only by meaning: the closest piece, and one place too.
    const near = await find('one', 'audience')
    assert.deepEqual(near.items.map((i) => i.id).sort(), ['pg_b', 'pg_long'])
  })

  it('without meaning, what is far into a long text is shown too, in another form of the word', async () => {
    await brain('far')
    const start = filler(Math.ceil(SNIPPET_WINDOW / 60) + 40)
    await page(
      'far',
      'x',
      'Manual',
      `${start}\n\nLos tungstenos se guardan con el rodio en el armario.\n\n${filler(50)}`,
    )
    const [is] = (await find('far', 'tungsteno rodio')).items
    assert.ok(/tungstenos.*«rodio»/.test(is?.snippet ?? ''), is?.snippet)
  })

  it('what was prepared before there were pieces is used until its pieces are there, all at once (CA-D19)', async () => {
    await brain('old')
    const long = `${filler(100)}\n\nThe narrator.\n\n${filler(100)}`
    await page('old', 'aged', 'Viewers', long)
    await page('old', 'brief', 'Voices', 'The narrator.')
    await prepare()
    const pieces = (await vectors('aged')).length
    assert.ok(pieces > 1)
    // As the version before left them: one vector for each text, of how it begins.
    const was =
      "UPDATE meaning_vectors SET pieces = NULL WHERE brain_id = (SELECT id FROM brains WHERE slug = 'old')"
    await w.db.query("DELETE FROM meaning_vectors WHERE target_id = 'pg_aged' AND piece > 0")
    await w.db.query(was)
    assert.deepEqual(
      (await find('old', 'audience')).items.map((i) => i.id),
      ['pg_aged'],
    )
    // Cut short: the provider fails, and the one there was is still used.
    test.failing = true
    await assert.rejects(() => embedPending(w.db, { test }, w.now))
    test.failing = false
    assert.equal((await vectors('aged')).length, 1)
    assert.deepEqual(
      (await find('old', 'audience')).items.map((i) => i.id),
      ['pg_aged'],
    )
    // Then it goes on, and only with the long one: a short text had all it needs.
    test.sent.length = 0
    await prepare()
    assert.deepEqual(
      (await vectors('aged')).map((v) => [v.piece, v.pieces]),
      Array.from({ length: pieces }, (_, i) => [i, pieces]),
    )
    assert.ok(test.sent.length === pieces && test.sent.every((x) => x.startsWith('Viewers')))
    assert.deepEqual(
      (await vectors('brief')).map((v) => v.pieces),
      [null],
    )
    const progress = (await w.callWeb(await w.web(ada.id), 'GET', '/v1/admin/meaning')).body.progress as {
      done: number
      total: number
    }
    assert.equal(progress.done, progress.total)
  })

  it('a text of more pieces than go in a batch is stored whole or not at all; cut shorter, no piece of it stays', async () => {
    await brain('big')
    const body = `${filler(1700)}\n\nThe narrator.`
    assert.ok(body.length > 100_000)
    await page('big', 'big', 'Big', body)
    const embed = test.embed
    let calls = 0
    test.embed = async (texts, o) => {
      calls += 1
      if (calls === 2) throw new Error('provider down')
      return embed.call(test, texts, o)
    }
    await assert.rejects(() => embedPending(w.db, { test }, w.now))
    assert.equal((await vectors('big')).length, 0)
    await prepare()
    test.embed = embed
    const n = (await vectors('big')).length
    assert.ok(n > 32, `${n}`)
    assert.equal((await find('big', 'voice')).items[0]?.id, 'pg_big')
    await w.db.query("UPDATE pages SET body = 'The logo.' WHERE id = 'pg_big'")
    // The pieces of the old text say nothing of the new one.
    assert.deepEqual((await find('big', 'voice')).items, [])
    await prepare()
    assert.deepEqual(
      (await vectors('big')).map((v) => [v.piece, v.pieces]),
      [[0, 1]],
    )
    assert.deepEqual((await find('big', 'voice')).items, [])
  })

  it('a long stale page that is close in meaning is said to be left out', async () => {
    await brain('stale')
    await page('stale', 's', 'Manual', `${filler(200)}\n\nThe viewers.`, 'stale')
    await prepare()
    const { items, leftOut } = await find('stale', 'audience')
    assert.deepEqual([items, leftOut?.best.map((h) => h.id)], [[], ['pg_s']])
  })
})
