// Spec learning-memory D3 and D4: a long text is found by what any part of it says, takes one place, and shows that part; and
// what was there before is prepared again without the search stopping (CA-D11, CA-D12, CA-D19).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { embedPending, embedRound } from '../../src/domain/meaning.ts'
import { SNIPPET_WINDOW } from '../../src/domain/search.ts'
import { ollama, ProviderError } from '../../src/meaning/providers.ts'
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
    } finally {
      test.refuse = () => false
    }
  })

  // A text that failed twice already, so it goes without what the provider refuses of it.
  const failedTwice = (id: string, times = 2) =>
    w.db.query(
      "INSERT INTO meaning_failures (kind, target_id, brain_id, attempts, at) SELECT 'page', id, brain_id, $3, $2 FROM pages WHERE id = 'pg_' || $1",
      [id, w.now, times],
    )

  it('refused at the start, or many behind one another: the rest of the text goes, with few requests', async () => {
    await brain('start')
    const bad = (n: number) => `${'Forbidden '.repeat(190)}${n}.`
    await page(
      'start',
      'start',
      'Manual',
      [
        ...[1, 2, 3, 20, 21, 22, 23, 24].map(bad),
        filler(800),
        ...[4, 5, 6, 7, 8, 9, 10, 11, 12].map(bad),
        '# End\n\nThe viewers leave.',
        filler(300),
      ].join('\n\n'),
    )
    await failedTwice('start', 3)
    test.refuse = (t) => t.includes('Forbidden')
    const before = test.calls
    try {
      await embedPending(w.db, { test }, w.now)
    } finally {
      test.refuse = () => false
    }
    const got = await vectors('start')
    const left = Number(got[0]?.pieces) - got.length
    assert.ok(left >= 17 && left <= 19 && got.length > 30, `${left} ${got.length}`)
    assert.ok(test.calls - before < 90, `${test.calls - before}`)
    assert.equal((await find('start', 'audience')).items[0]?.id, 'pg_start')
  })

  it('refused whole, a text counts as failed; refused in the middle and at its end, the rest of it goes', async () => {
    await brain('both')
    await page('both', 'whole', 'Manual', filler(60))
    await failedTwice('whole', 3)
    test.refuse = (t) => t.includes('cleaned')
    try {
      await assert.rejects(() => embedPending(w.db, { test }, w.now))
      const f = await w.db.one("SELECT attempts FROM meaning_failures WHERE target_id = 'pg_whole'")
      assert.equal(f?.attempts, 4)
      await w.db.query("UPDATE pages SET status = 'retired' WHERE id = 'pg_whole'")
      const bad = (n: number) => `${'Forbidden '.repeat(190)}${n}.`
      const good = (n: number) => `${'Allowed '.repeat(230)}${n}.`
      const twelve = Array.from({ length: 12 }, (_, i) => i)
      await page(
        'both',
        'middle',
        'Manual',
        [...twelve.map(good), ...twelve.map(bad), good(50), ...twelve.map(bad)].join('\n\n'),
      )
      await failedTwice('middle', 3)
      test.refuse = (t) => t.includes('Forbidden')
      assert.equal(await embedPending(w.db, { test }, w.now), 1)
      const got = await vectors('middle')
      assert.deepEqual([got.length, Number(got[0]?.pieces) - got.length], [13, 24])
    } finally {
      test.refuse = () => false
    }
  })

  it('a provider that is busy, down or slow for a while refuses nothing: every piece is there in the end', async () => {
    await brain('busy')
    const slow = Object.assign(new Error('too long'), { name: 'TimeoutError' })
    // What it answers, from which request to which; how many pieces are there at once; and those once it answers again.
    const cases: [string, Error, number, number, 'all' | 'none'][] = [
      ['limit', new ProviderError(429), 2, 2, 'none'],
      ['key', new ProviderError(401), 2, 2, 'none'],
      ['nobody', new TypeError('fetch failed'), 2, 2, 'none'],
      ['away', new ProviderError(503), 2, 2, 'none'],
      ['down', new ProviderError(500), 2, 999, 'none'],
      ['moment', new ProviderError(500), 2, 9, 'all'],
      ['strange', new Error('strange'), 2, 2, 'all'],
      ['slow', slow, 1, 3, 'all'],
    ]
    const embed = test.embed
    for (const [id, err, from, to, at] of cases) {
      await page('busy', id, 'Manual', `${filler(1700)}\n\nThe viewers leave.`)
      await failedTwice(id)
      let calls = 0
      test.embed = async (texts, o) => {
        calls += 1
        if (calls >= from && calls <= to) throw err
        return embed.call(test, texts, o)
      }
      const run = embedPending(w.db, { test }, w.now)
      try {
        if (at === 'none') await assert.rejects(run)
        else await run
      } finally {
        test.embed = embed
      }
      assert.ok(calls < 40, `${id}: ${calls}`)
      const now = await vectors(id)
      assert.equal(now.length > 0, at === 'all', id)
      await prepare()
      const got = await vectors(id)
      assert.ok(got.length > 32 && got.every((v) => v.pieces === got.length), `${id}: ${got.length}`)
      if (at === 'all') assert.equal(now.length, got.length, id)
    }
  })

  it('a piece is left out only when the provider says it is the text, or refuses it in two rounds', async () => {
    await brain('sure')
    const embed = test.embed
    for (const [id, status, rounds] of [
      ['says', 400, 1],
      ['kind', 422, 1],
      ['large', 413, 1],
      ['fails', 500, 2],
    ] as const) {
      await page('sure', id, 'Manual', `${filler(60)}\n\n# End\n\nForbidden words.\n\n${filler(60)}`)
      await failedTwice(id)
      test.embed = async (texts, o) => {
        if (texts.some((t) => t.includes('Forbidden'))) throw new ProviderError(status)
        return embed.call(test, texts, o)
      }
      try {
        for (let i = 1; i < rounds; i++) await assert.rejects(() => embedPending(w.db, { test }, w.now))
        assert.equal((await vectors(id)).length, 0, id)
        assert.equal(await embedPending(w.db, { test }, w.now), 1, id)
      } finally {
        test.embed = embed
      }
      const got = await vectors(id)
      assert.equal(got[0]?.pieces, got.length + 1, id)
    }
  })

  it('a provider that goes down after refusing a piece, or refuses every one, leaves the text for another time', async () => {
    await brain('last')
    const body = `${filler(120)}\n\n# End\n\nForbidden words.`
    await page('last', 'last', 'Manual', body)
    await page('last', 'every', 'Manual', filler(1700))
    const embed = test.embed
    const attempts = async (id: string) =>
      Number(
        (await w.db.one("SELECT attempts FROM meaning_failures WHERE target_id = 'pg_' || $1", [id]))
          ?.attempts,
      )
    let calls = 0
    let down = false
    test.embed = async (texts, o) => {
      calls += 1
      if (down) throw new ProviderError(500)
      if (texts.some((t) => t.includes('Forbidden'))) {
        down = texts.length === 1
        throw new ProviderError(400)
      }
      return embed.call(test, texts, o)
    }
    try {
      await w.db.query("UPDATE pages SET status = 'retired' WHERE id = 'pg_every'")
      await failedTwice('last', 5)
      await assert.rejects(() => embedPending(w.db, { test }, w.now))
      assert.deepEqual([(await vectors('last')).length, await attempts('last'), down], [0, 6, true])
      await w.db.query(
        "UPDATE pages SET status = CASE id WHEN 'pg_every' THEN 'current' ELSE 'retired' END WHERE id IN ('pg_every', 'pg_last')",
      )
      await failedTwice('every', 5)
      calls = 0
      await assert.rejects(() => embedPending(w.db, { test }, w.now))
      assert.deepEqual([(await vectors('every')).length, await attempts('every')], [0, 6])
      assert.ok(calls <= 13, `${calls}`)
    } finally {
      test.embed = embed
    }
    await prepare()
    assert.ok((await vectors('every')).length > 32)
  })

  it('neither runs of spaces, nor characters that become many, nor thousands of words that begin alike, hold up the server', async () => {
    await brain('made')
    const word = (i: number) => `wor${i.toString(36).padStart(4, 'q')}`
    const names = Array.from({ length: 135 }, (_, i) => `b${i.toString(36).padStart(2, 'a')}`)
    const spaces = `${names.join(' ')} ${`${' '.repeat(1990)}x`.repeat(15)}`
    for (let i = 0; i < 5; i++) await page('made', `spaces${i}`, 'Manual', spaces)
    for (let n = 0; n < 30; n++)
      await page(
        'made',
        `words${n}`,
        'Manual',
        Array.from({ length: 3900 }, (_, i) => word(n * 3900 + i)).join(' '),
      )
    // The longest that something else waited while the search was made.
    const waited = async (q: string, limit: number) => {
      let longest = 0
      let last = performance.now()
      const beat = setInterval(() => {
        longest = Math.max(longest, performance.now() - last)
        last = performance.now()
      }, 1)
      const before = process.cpuUsage()
      const { items } = await find('made', q, `&limit=${limit}`)
      clearInterval(beat)
      const used = process.cpuUsage(before)
      assert.equal(items.length, limit)
      return { longest, used: (used.user + used.system) / 1000 }
    }
    const a = await waited(names.map((x) => `"\u00a8${x}"`).join(' '), 5)
    assert.ok(a.used < 1500, JSON.stringify(a))
    const b = await waited(Array.from({ length: 40 }, (_, i) => word(i * 2900)).join(' '), 30)
    assert.ok(b.used < 1500 && b.longest < 1000, JSON.stringify(b))
    // One character that becomes eighteen, with short words of its own alphabet asked for as phrases.
    const letters = [...'ابتثجحخدذرزسشصضطظعغفقكلمنهوي']
    const short = letters.flatMap((x) => letters.slice(0, 5).map((y) => x + y)).slice(0, 135)
    const grows = `${short.join(' ')} ${'\ufdfa '.repeat(15_000)}`
    for (let i = 0; i < 20; i++) await page('made', `grows${i}`, 'Manual', grows)
    const c = await waited(short.map((x) => `"${x}"`).join(' '), 20)
    assert.ok(c.used < 1500 && c.longest < 1000, JSON.stringify(c))
    await w.db.query(
      "UPDATE pages SET status = 'retired' WHERE brain_id = (SELECT id FROM brains WHERE slug = 'made')",
    )
  })

  it('a piece that always takes too long is left out in the end, and one slow answer leaves out none', async () => {
    await brain('slow')
    await page('slow', 'slowly', 'Manual', `${filler(120)}\n\n# End\n\nForbidden words.`)
    await failedTwice('slowly')
    const embed = test.embed
    test.embed = async (texts, o) => {
      if (texts.some((t) => t.includes('Forbidden')))
        throw Object.assign(new Error('too long'), { name: 'TimeoutError' })
      return embed.call(test, texts, o)
    }
    try {
      await assert.rejects(() => embedPending(w.db, { test }, w.now))
      assert.equal((await vectors('slowly')).length, 0)
      // It has failed three times now.
      assert.equal(await embedPending(w.db, { test }, w.now), 1)
    } finally {
      test.embed = embed
    }
    const got = await vectors('slowly')
    assert.equal(got[0]?.pieces, got.length + 1)
  })

  it('what a provider answers with is known by its status', async () => {
    const server = createServer((_, res) => {
      res.statusCode = 429
      res.end('{}')
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    try {
      const p = ollama(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      await assert.rejects(
        () => p.embed(['x'], { signal: AbortSignal.timeout(5000) }),
        (err) => err instanceof ProviderError && err.status === 429,
      )
    } finally {
      server.close()
    }
  })

  it('a text made of accents holds up nobody', async () => {
    await brain('accents')
    const run = `a${'\u0345\uFF9E'.repeat(500)}${'\u0334\u0345'.repeat(450)} `
    for (let i = 0; i < 6; i++)
      await page('accents', `accents${i}`, 'Manual', `The workshop. ${run.repeat(15)} workshops`)
    const at = performance.now()
    const { items } = await find('accents', 'workshops', '&limit=6')
    assert.equal(items.length, 6)
    assert.ok(performance.now() - at < 5000, `${performance.now() - at} ms`)
    await w.db.query("UPDATE pages SET status = 'retired' WHERE id LIKE 'pg_accents%'")
  })

  it('who keeps changing a text does not keep the others waiting', async () => {
    await brain('edits')
    // In the order they go: the one that changes is the first.
    await page('edits', 'a', 'Changing', `${filler(1700)}\n\nThe narrator.`)
    for (let i = 0; i < 5; i++) await page('edits', `b${i}`, `Other ${i}`, 'The viewers.')
    const embed = test.embed
    let n = 0
    test.embed = async (texts, o) => {
      const got = await embed.call(test, texts, o)
      if (texts.some((t) => t.startsWith('Changing')))
        await w.db.query("UPDATE pages SET body = body || $1 WHERE id = 'pg_a'", [` ${++n}`])
      return got
    }
    try {
      await embedRound(w.db, { test }, w.clock)
    } finally {
      test.embed = embed
    }
    for (let i = 0; i < 5; i++) assert.equal((await vectors(`b${i}`)).length, 1)
    assert.equal((await vectors('a')).length, 0)
    assert.ok(n < 6, `${n}`)
    await prepare()
    assert.ok((await vectors('a')).length > 32)
  })

  it('of ten long results, each one shows its best piece', async () => {
    await brain('ten')
    const near = ['The runner is new.', filler(35)].join('\n\n')
    for (let i = 0; i < 10; i++)
      await page(
        'ten',
        `ten${i}`,
        'Handbook',
        `${Array(6).fill(near).join('\n\n')}\n\n# End\n\nThey run at dawn.`,
      )
    const { items } = await find('ten', 'running')
    assert.deepEqual(
      items.map((x) => x.snippet.includes('They «run» at dawn')),
      Array(10).fill(true),
    )
  })

  it('of a quoted phrase, the piece that has it is shown, and not one with its words apart', async () => {
    await brain('phrase')
    const apart = 'The period of the year. Give notice of it, with the workshop key.'
    await page(
      'phrase',
      'phrase',
      'Contract',
      `${apart}\n\n${filler(150)}\n\n## End\n\nThe notice periods are of thirty days.\n\n${filler(100)}\n\n${apart}`,
    )
    for (const q of ['"notice period"', '"notice periods" workshop key', '"NOTICE PERIODS"']) {
      const [is] = (await find('phrase', q)).items
      assert.ok(
        is?.snippet.replace(/[«»]/g, '').includes('The notice periods are of'),
        `${q}: ${is?.snippet}`,
      )
    }
  })

  it('choosing what to show of long texts has the database read none of them again, or a little of them', async () => {
    await brain('cost')
    for (let i = 0; i < 30; i++)
      await page(
        'cost',
        `cost${i}`,
        `Manual ${i}`,
        `${filler(400)}\n\nThey run a story of quartz.\n\n${filler(50)}`,
      )
    const query = w.db.query
    let read = 0
    w.db.query = ((sql: string, params?: unknown[]) => {
      if (sql.includes('brain_tsv(text)')) read += String(params?.[1]).length
      return query.call(w.db, sql, params)
    }) as typeof query
    try {
      for (const [q, most] of [
        ['workshop', 0],
        ['quartz', 0],
        ['running stories', 0],
        ['"a story of quartz"', 0],
        ['story quartz', 0],
        ['"story of quartzes"', 60_000],
      ] as const) {
        read = 0
        const { items } = await find('cost', q, '&limit=30')
        assert.equal(items.length, 30, q)
        assert.ok(read <= most && (most === 0 || read > 0), `${q}: ${read}`)
        if (q !== 'workshop')
          for (const i of items)
            assert.ok(i.snippet.replace(/[«»]/g, '').includes('story of quartz'), `${q}: ${i.snippet}`)
      }
    } finally {
      w.db.query = query
    }
  })

  it('a word that only looks like the one asked is not taken for it', async () => {
    const cases: [string, string, string, string][] = [
      ['contract', 'The contrast is set here.', 'The contract is signed by both.', '«contract»'],
      [
        'contrato plazo',
        'El contraste se ve desde la plaza.',
        'El contrato tiene un plazo de diez días.',
        '«contrato»',
      ],
      [
        'contracte placa',
        'El contrast es veu des de la plaça.',
        'El contracte té una placa de metall.',
        '«contracte»',
      ],
      ['quartz', 'Every quarter we count.', 'The quartz is in the drawer.', '«quartz»'],
      ['marca', 'En marzo se cuenta.', 'La marca es azul.', '«marca»'],
      ['mesa', 'Cada mes se cuenta.', 'La mesa es azul.', '«mesa»'],
      ['mesas', 'Cada mes se cuenta.', 'La mesa es azul.', '«mesa»'],
      ['puerta', 'El puerto abre.', 'La puerta es azul.', '«puerta»'],
      [
        'llei 18/2026 termini',
        'La llei del 18 de març de 2026.',
        'La llei 18/2026 diu el termini.',
        '18/2026',
      ],
      ['18/2026', 'El 18 de març de 2026.', 'La llei 18/2026 diu el termini.', '18/2026'],
      ['v0.9.0', 'The v0 of 9 and 0.', 'It came with v0.9.0 in spring.', 'v0.9.0'],
      ['2026-03-18', 'In 2026, 03 and 18.', 'It was on 2026-03-18 in the yard.', '2026-03-18'],
      [
        'article 9',
        'The articulated lorry has 90 boxes.',
        'It is in article 9 of the rules.',
        '«article» «9»',
      ],
      ['article 18/2026', 'It is in article 18 of 2027.', 'It is in article 18/2026.', '18/2026'],
      ['18/2026', 'The 18/2026b and x18/2026.', 'It is 18/2026 here.', '«18/2026»'],
      ['18/2026', 'The 118 of 2026.', 'The 118/2026 and the 18/2026 goes.', '«18/2026»'],
      ['"art 9"', 'The smart 90, with art and 9.', 'The art 9 goes.', '«art» «9»'],
      ['contract', 'The contracts are kept.', 'The contract is signed.', '«contract»'],
      ['contracts', 'The contracting goes on.', 'The contracts and the contracting.', '«contracts»'],
      ['éxito', 'El exilio fue largo.', 'El éxito fue grande.', '«éxito»'],
      ['zinc "payments deadline"', 'The payment deadline is long.', 'The zinc payment deadline.', 'zinc'],
      ['going', 'The goat has a gown.', 'They go to the yard.', '«go»'],
    ]
    for (const [n, [q, looks, is_, shown]] of cases.entries()) {
      await brain(`looks${n}`)
      await page(
        `looks${n}`,
        `looks${n}`,
        'Manual',
        `${looks}\n\n${filler(150)}\n\n## End\n\n${is_}\n\n${filler(60)}`,
      )
      const [is] = (await find(`looks${n}`, q)).items
      assert.ok(is?.snippet.includes(shown), `${q}: ${is?.snippet}`)
    }
  })

  it('with thousands of words that begin alike the nearest are kept, and a full piece in Korean is read to its end', async () => {
    await brain('kept')
    const many = Array.from({ length: 3000 }, (_, i) => `qua${i.toString(36).padStart(4, 'z')}x`).join(' ')
    await page('kept', 'many', 'Manual', `${many}\n\n# End\n\nThe quartz is in it.`)
    assert.ok((await find('kept', 'quartz')).items[0]?.snippet.includes('«quartz»'))
    const line = '저녁에는 작업장을 청소하고 공구는 정해진 선반에 정리합니다. '
    const korean = `${line.repeat(Math.floor(1930 / line.length))}계약금은 돌려줍니다.`
    await page(
      'kept',
      'korean',
      'Manual',
      [line.repeat(55), line.repeat(55), korean, line.repeat(55), line.repeat(55)].join('\n\n'),
    )
    assert.ok((await find('kept', '계약금은')).items[0]?.snippet.includes('계약금은'))
  })

  it('close in meaning too, how a word is written does not put another piece before the closest', async () => {
    await brain('floor')
    await page(
      'floor',
      'floor',
      'Manual',
      `The workers.\n\n${filler(150)}\n\n# End\n\nThe viewers leave with the worker.\n\n${filler(60)}`,
    )
    await prepare()
    const [is] = (await find('floor', 'workers audience')).items
    assert.ok(is?.snippet.includes('The viewers leave'), is?.snippet)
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

  it('a phrase in Catalan is marked whole in what is shown', async () => {
    await brain('frases')
    await page('frases', 'contractes', 'Llei', 'La contractació pública dels ens locals.')
    await page('frases', 'collabora', 'Conveni', 'Cal una col·laboració pública estable.')
    for (const [q, shown] of [
      ['"contractació pública"', '«contractació» «pública»'],
      ['"collaboració pública"', '«col·laboració» «pública»'],
    ] as const) {
      const [is] = (await find('frases', q)).items
      assert.ok(is?.snippet.includes(shown), `${q}: ${is?.snippet}`)
    }
    // One that asks for nothing, before or after, takes nothing from the other.
    for (const q of [
      '"de la" "contractació pública"',
      '"contractació pública" "dels"',
      '"contractació pública" "..."',
    ])
      for (const x of (await find('frases', q)).items)
        assert.ok(x.snippet.includes('«contractació» «pública»'), `${q}: ${x.snippet}`)
    // Also when it is written with an accent, so that it is read as it was written.
    await page(
      'frases',
      'contratos',
      'Ley',
      'Él está, y no sé qué más. Ella dice all. La contratación pública de los municipios. Una votación ordinaria y otras votaciones.',
    )
    for (const q of [
      '"él está" "contratación pública"',
      '"contratación pública" "qué más"',
      '"ella" "all"',
      '"él"',
    ])
      assert.ok((await find('frases', q)).items.length > 0, q)
    // Up to three phrases, of up to eight words however they are parted, in any of their forms.
    await page(
      'frases',
      'lletra',
      'Grafia',
      'La lletra ĸ de Groenlàndia, i una novel·la nova. COL·LABORACIÓ PÚBLICA.',
    )
    await page(
      'frases',
      'junts',
      'Acta',
      'La contractació pública de tots els ens. Votació ordinària. Sessió pública. Decisió única.',
    )
    for (const [q, shown, not] of [
      ['"contractació pública" "votació ordinària"', '«Votació» «ordinària»', ''],
      ['"la contractació pública de tots els ens"', '«contractació» «pública»', ''],
      ['lletra', '«lletra» ĸ de Groenlàndia', ''],
      ['"novella nova"', '«novel·la» «nova»', ''],
      ['"COLLABORACIÓ PÚBLICA"', '«COL·LABORACIÓ» «PÚBLICA»', ''],
      ['votaciones "votación ordinaria"', '«votación» «ordinaria»', ''],
      // The fourth is found, and read only as it is asked in every search.
      [
        '"contractació pública" "votació ordinària" "sessió pública" "decisió única"',
        '«Votació»',
        '«Decisió»',
      ],
    ] as const) {
      const got = (await find('frases', q)).items.map((x) => x.snippet)
      assert.ok(
        got.some((x) => x.includes(shown)),
        `${q}: ${got.join(' | ')}`,
      )
      if (not)
        assert.ok(
          got.every((x) => !x.includes(not)),
          `${q}: ${got.join(' | ')}`,
        )
    }
    // «ll» that is a letter, next to one that is «l·l».
    await page('frases', 'llei', 'Llei', 'La llei de col·laboració pública.')
    const [llei] = (await find('frases', '"llei de collaboració"')).items
    assert.ok(llei?.snippet.includes('«llei» «de» «col·laboració»'), llei?.snippet)
    // The word asked for next to a phrase that is read in one way only is shown too, however far it is.
    await page(
      'frases',
      'lluny',
      'Port',
      `Un ajuntament petit. ${'Res de res, i prou. '.repeat(45)}Vora el mar gran.`,
    )
    const [far] = (await find('frases', 'ajuntament "mar gran"')).items
    assert.ok(/«ajuntament».*«mar» «gran»/s.test(far?.snippet ?? ''), far?.snippet)
    // Written with its point, in capitals, second of two, in the middle of a long text, and in the journal.
    await page('frases', 'alta', 'Avís', 'COL·LABORACIÓ PÚBLICA I PRIVADA.')
    const filler = 'Un altre paràgraf que no diu res de nou.\n\n'.repeat(300)
    await page(
      'frases',
      'llarga',
      'Manual',
      `${filler}El concurs és de contractació administrativa.\n\n${filler}`,
    )
    const opened = await w.call(ada.key, 'POST', '/v1/brains/frases/sessions', { purpose: 'x' })
    assert.ok(opened.status < 300, opened.text)
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, state, created_at, updated_at)
       SELECT 'ent_acta', brain_id, id, 'fact', 'Acta', 'La votació ordinària del consell.', account_id, 'h', 'active', $1, $1
         FROM sessions WHERE brain_id = (SELECT id FROM brains WHERE slug = 'frases')`,
      [w.now],
    )
    for (const [q, shown] of [
      ['"col·laboració pública"', '«col·laboració» «pública»'],
      ['"COL·LABORACIÓ PÚBLICA"', '«COL·LABORACIÓ» «PÚBLICA»'],
      ['"ens locals" "contractació pública"', '«contractació» «pública»'],
      ['"contractació administrativa"', '«contractació» «administrativa»'],
      ['"votació ordinària"', '«votació» «ordinària»'],
    ] as const) {
      const got = (await find('frases', q)).items.map((x) => x.snippet)
      assert.ok(
        got.some((x) => x.includes(shown)),
        `${q}: ${got.join(' | ')}`,
      )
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
