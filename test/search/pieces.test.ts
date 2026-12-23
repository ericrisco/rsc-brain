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

  it('a brain excluded, or a text changed, between two parts of a long text: nothing more of it is sent', async () => {
    const embed = test.embed
    const web = await w.web(ada.id)
    for (const what of ['excluded', 'changed'] as const) {
      await brain(what)
      await page(what, what, 'Secret plans', `${filler(1700)}\n\nThe narrator.`)
      test.sent.length = 0
      let calls = 0
      test.embed = async (texts, o) => {
        calls += 1
        const got = await embed.call(test, texts, o)
        if (calls === 1) {
          if (what === 'excluded') {
            const r = await w.callWeb(web, 'PUT', `/v1/brains/${what}/wiki/settings`, {
              meaningExcluded: true,
            })
            assert.equal(r.status, 200, r.text)
          } else await w.db.query("UPDATE pages SET body = 'Gone.' WHERE id = 'pg_changed'")
        }
        return got
      }
      try {
        await embedPending(w.db, { test }, w.now)
      } finally {
        test.embed = embed
      }
      assert.deepEqual([calls, test.sent.length], [1, 32], what)
      assert.equal((await vectors(what)).length, 0)
      await prepare()
    }
  })

  it('one piece that the provider refuses does not keep out the rest of its text, nor is it all sent for ever', async () => {
    await brain('refused')
    await page('refused', 'r', 'Manual', `The viewers leave.\n\n${filler(1700)}\n\nForbidden words.`)
    test.refuse = (t) => t.includes('Forbidden')
    try {
      for (let i = 0; i < 4; i++) await embedPending(w.db, { test }, w.now).catch(() => {})
      const got = await vectors('r')
      assert.ok(got.length > 32 && got.every((v) => v.pieces === got.length + 1), `${got.length}`)
      assert.equal((await find('refused', 'audience')).items[0]?.id, 'pg_r')
      test.sent.length = 0
      assert.equal(await embedPending(w.db, { test }, w.now), 0)
      assert.equal(test.sent.length, 0)
      // A provider that goes down half way through is not one that refuses: nothing is taken for done.
      await page('refused', 's', 'Other', `The viewers stay.\n\n${filler(200)}`)
      await w.db.query(
        "INSERT INTO meaning_failures (kind, target_id, brain_id, attempts, at) SELECT 'page', 'pg_s', id, 2, $1 FROM brains WHERE slug = 'refused'",
        [w.now],
      )
      const embed = test.embed
      let calls = 0
      test.embed = async (texts, o) => {
        calls += 1
        if (calls > 3) throw new Error('provider down')
        return embed.call(test, texts, o)
      }
      await assert.rejects(() => embedPending(w.db, { test }, w.now))
      test.embed = embed
      assert.equal((await vectors('s')).length, 0)
      await prepare()
      assert.ok((await vectors('s')).length > 1)
    } finally {
      test.refuse = () => false
    }
  })

  it('the best piece is shown whatever form the word has there, and the closest when the words say nothing of where', async () => {
    const cases: [string, string, string][] = [
      ['col·lecció', 'La col·lecció de fusta.', 'col·lecció'],
      ["l'aigua", 'Tanca l’aigua a la nit.', 'aigua'],
      ['claro', 'Lo dice con voces claras.', 'claras'],
      ['stories', 'It tells a story of quartz.', 'story'],
      ['running', 'They run at dawn.', 'run'],
      ['actúa', 'Actuó de noche.', 'Actuó'],
      ['1.250,00', 'Cuesta 1.250,00 euros.', '1.250,00'],
    ]
    for (const [n, [q, text, shown]] of cases.entries()) {
      await brain(`form${n}`)
      await page(`form${n}`, `form${n}`, 'Handbook', `${filler(200)}\n\n${text}\n\n${filler(60)}`)
      const [is] = (await find(`form${n}`, q)).items
      assert.ok(
        is?.snippet.replace(/[«»]/g, '').includes(shown) && is.snippet.includes('«'),
        `${q}: ${is?.snippet}`,
      )
    }
    // «handbook» is only in the title and «workshop» in every piece: where to look is said by the meaning of the other word.
    await brain('where')
    await page(
      'where',
      'where',
      'Handbook',
      `${filler(400)}\n\n# End\n\nThe viewers leave.\n\n${filler(100)}`,
    )
    await prepare()
    for (const q of ['handbook audience', 'workshop audience']) {
      const [is] = (await find('where', q)).items
      assert.equal(is?.why, 'words+meaning', q)
      assert.ok(is.snippet.includes('The viewers leave'), `${q}: ${is.snippet}`)
    }
  })

  it('the «l·l» of Catalan is marked in what is shown, written with it or without', async () => {
    await brain('geminada')
    const texts = [
      'La col·laboració amb el comú.',
      'Una venda il·legal.',
      'La novel·la premiada.',
      'Una cèl·lula de crisi.',
    ]
    for (const [i, text] of texts.entries()) await page('geminada', `gem${i}`, `Nota ${i}`, text)
    for (const [q, shown] of [
      ['col·laboració', '«col·laboració»'],
      ['collaboracions', '«col·laboració»'],
      ['il·legals', '«il·legal»'],
      ['novel·les', '«novel·la»'],
      ['cèl·lules', '«cèl·lula»'],
    ] as const) {
      const [is] = (await find('geminada', q)).items
      assert.ok(is?.snippet.includes(shown), `${q}: ${is?.snippet}`)
    }
  })

  it('what a long title says at its end is found by its meaning', async () => {
    await brain('title')
    await page('title', 'title', `${'A manual of the workshop, '.repeat(14)}for viewers`, filler(80))
    await prepare()
    assert.equal((await find('title', 'audience')).items[0]?.id, 'pg_title')
  })

  it('turned off between two parts of a long text, nothing more of it is sent or stored', async () => {
    await brain('off')
    await page('off', 'off', 'Plans', `${filler(1700)}\n\nThe narrator.`)
    const web = await w.web(ada.id)
    const embed = test.embed
    let calls = 0
    test.embed = async (texts, o) => {
      calls += 1
      const got = await embed.call(test, texts, o)
      const r = await w.callWeb(web, 'DELETE', '/v1/admin/meaning')
      assert.ok(r.status < 300, r.text)
      return got
    }
    try {
      await embedPending(w.db, { test }, w.now)
    } finally {
      test.embed = embed
    }
    assert.equal(calls, 1)
    assert.equal((await vectors('off')).length, 0)
    const on = await w.callWeb(web, 'PUT', '/v1/admin/meaning', { provider: 'test', accept: true })
    assert.equal(on.status, 200, on.text)
    await prepare()
    assert.ok((await vectors('off')).length > 32)
  })

  it('a provider that gives fewer vectors than texts: none is stored for the wrong one', async () => {
    await brain('few')
    await page('few', 'few1', 'One', 'The logo.')
    await page('few', 'few2', 'Two', 'The narrator.')
    const embed = test.embed
    test.embed = async (texts, o) => (await embed.call(test, texts, o)).slice(1)
    await assert.rejects(() => embedPending(w.db, { test }, w.now))
    test.embed = embed
    assert.deepEqual([(await vectors('few1')).length, (await vectors('few2')).length], [0, 0])
    await prepare()
  })

  it('a word that only the summary of a long page has is still shown', async () => {
    await brain('sum')
    await page('sum', 'z', 'Manual', filler(200))
    await w.db.query("UPDATE pages SET summary = 'All about the zircon stock.' WHERE id = 'pg_z'")
    const [is] = (await find('sum', 'zircon')).items
    assert.ok(is?.snippet.includes('«zircon»'), is?.snippet)
  })

  it('a long stale page that is close in meaning is said to be left out', async () => {
    await brain('stale')
    await page('stale', 'aside', 'Manual', `${filler(200)}\n\nThe viewers.`, 'stale')
    await prepare()
    const { items, leftOut } = await find('stale', 'audience')
    assert.deepEqual([items, leftOut?.best.map((h) => h.id)], [[], ['pg_aside']])
  })
})
