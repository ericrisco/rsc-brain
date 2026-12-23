// Spec rsc-brain-search-at-scale, CA10: the title of a page holds up to 700 characters, and everything that reads or
// writes one takes it whole. Journal entries, and what a proposal is called, keep their 200.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { boundJson } from '../../src/http/bounds.ts'
import { importTree } from '../../src/ops/import/import.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

// A title as those of real rules: whole sentences, and what somebody asks for at the end.
const RULE =
  'Rule on the use, the upkeep and the inspection of the common stores and of whoever works in them, '
const TITLE = (n: number, end: string) => {
  const start = RULE.repeat(8).slice(0, n - end.length - 1)
  return `${start.replace(/ $/, 's')} ${end}`
}

describe('the title of a page, up to 700 characters (CA10)', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let web: string
  const long = TITLE(700, 'societat 18/2026')

  const change = (op: Record<string, unknown>, slug = 'lt') =>
    w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, { reason: 'r', ...op })
  const page = async (address: string, slug = 'lt') =>
    (await w.call(eric.key, 'GET', `/v1/brains/${slug}/pages/${address}`)).body.page as {
      title: string
      revision: number
    }
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${eric.key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
    return { error: body.result.isError === true, text: body.result.content[0]?.text ?? '' }
  }

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    web = await w.web(eric.id)
    for (const slug of ['lt', 'copy', 'docs', 'rank'])
      await w.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'Long titles.' })
    await w.member('lt', ana.id, 'contributor')
    const r = await change({
      op: 'create',
      address: 'rules/a',
      type: 'topic',
      title: long,
      summary: '',
      body: 'A.',
    })
    assert.equal(r.status, 201, r.text)
  })
  after(async () => w.close())

  it('700 are kept whole; 701 are refused as before, when it is made and when it is edited', async () => {
    assert.equal(long.length, 700)
    assert.equal((await page('rules/a')).title, long)
    for (const op of [
      { op: 'create', address: 'rules/b', type: 'topic', title: `${long}x`, summary: '', body: 'B.' },
      { op: 'edit', address: 'rules/a', baseRevision: 1, title: `${long}x` },
    ]) {
      const r = await change(op)
      assert.ok(r.status === 400 || r.status === 422, `${r.status} ${r.text}`)
      assert.match(r.text, /title.*longer than 700 characters/i)
    }
    const m = await mcp('brain_write', {
      brain: 'lt',
      title: 'Another',
      reason: 'r',
      ops: [{ op: 'edit', address: 'rules/a', baseRevision: 1, title: `${long}x`, reason: 'r' }],
    })
    assert.ok(m.error && /700/.test(m.text), m.text)
  })

  it('an entry and the name of a proposal keep their 200', async () => {
    const save = (title: string) =>
      w.call(eric.key, 'POST', '/v1/brains/lt/entries', { type: 'fact', title, content: 'c' })
    assert.equal((await save('x'.repeat(200))).status, 201)
    assert.equal((await save('x'.repeat(201))).status, 400)
    const propose = (title: string) =>
      w.call(ana.key, 'POST', '/v1/brains/lt/proposals', {
        title,
        ops: [{ op: 'edit', address: 'rules/a', baseRevision: 1, summary: 'S', reason: 'r' }],
      })
    const r = await propose('x'.repeat(201))
    assert.equal(r.status, 400, r.text)
    assert.match(r.text, /1 to 200 characters/)
  })

  it('edited, proposed, approved and undone, it stays whole', async () => {
    const other = TITLE(650, 'cooperativa')
    assert.equal(
      (await change({ op: 'edit', address: 'rules/a', baseRevision: 1, title: other })).status,
      201,
    )
    assert.equal((await page('rules/a')).title, other)
    const p = await w.call(ana.key, 'POST', '/v1/brains/lt/proposals', {
      title: 'Its name back',
      reason: 'It was better.',
      ops: [{ op: 'edit', address: 'rules/a', baseRevision: 2, title: long, reason: 'r' }],
    })
    assert.equal(p.status, 201, p.text)
    assert.equal((await page('rules/a')).title, long)
    const list = await w.callWeb(web, 'GET', '/v1/brains/lt/wiki/changes')
    const mine = (list.body.items as { id: string; title: string }[]).find((x) => x.title === 'Its name back')
    assert.ok(mine, list.text)
    const seen = await w.callWeb(web, 'GET', `/v1/wiki/changes/${mine?.id}`)
    assert.equal(seen.status, 200, seen.text)
    assert.ok(
      seen.text.includes(JSON.stringify(long).slice(1, -1)) &&
        seen.text.includes(JSON.stringify(other).slice(1, -1)),
    )
    const undo = await w.callWeb(web, 'POST', `/v1/wiki/changes/${mine?.id}/undo`, {
      fingerprint: (seen.body as { fingerprint?: string }).fingerprint,
    })
    assert.equal(undo.status, 200, undo.text)
    assert.equal((await page('rules/a')).title, other)
    assert.equal((await change({ op: 'edit', address: 'rules/a', baseRevision: 4, title: long })).status, 201)
    // The activity names what follows the names in the line.
    const events = await w.db.query<{ label: string }>("SELECT label FROM events WHERE kind = 'wiki.changed'")
    assert.ok(events.length > 0 && events.every((e) => (e.label ?? '').length <= 200))
    assert.ok(
      events.some((e) => e.label?.endsWith('Its name back')),
      JSON.stringify(events),
    )
  })

  it('a word of its end counts and is found: brain_pages, brain_page, search, the graph and the list of the web', async () => {
    const listed = JSON.parse((await mcp('brain_pages', { brain: 'lt', q: 'societat' })).text)
    assert.deepEqual([listed.total, listed.items[0].title], [1, long])
    const read = await mcp('brain_page', { brain: 'lt', address: 'rules/a' })
    assert.ok(read.text.includes(long), read.text.slice(0, 300))
    for (const q of ['societat', '"societat 18/2026"', 'societat 18/2026']) {
      const r = await w.call(eric.key, 'GET', `/v1/search?brains=lt&q=${encodeURIComponent(q)}`)
      assert.equal((r.body.items as { title: string }[])[0]?.title, long, q)
    }
    for (const url of ['wiki/graph?q=societat', 'wiki/pages?q=societat', 'wiki/map']) {
      const r = await w.callWeb(web, 'GET', `/v1/brains/lt/${url}`)
      assert.equal(r.status, 200, r.text)
      assert.ok(r.text.includes(long), url)
    }
  })

  it('a title with secrets in it counts with what is put in their place: written, or refused by the same rule', async () => {
    const make = (address: string, times: number) =>
      change({
        op: 'create',
        address,
        type: 'topic',
        title: `${'password=hunter2x '.repeat(times)}end`,
        summary: '',
        body: 'S.',
      })
    const over = await make('rules/s', 38)
    assert.equal(over.status, 400, over.text)
    assert.match(over.text, /\\"title\\" is longer than 700 characters\./)
    const fits = await make('rules/s', 12)
    assert.equal(fits.status, 201, fits.text)
    assert.ok((await page('rules/s')).title.length > 220)
    assert.ok(!`${over.text}${fits.text}${(await page('rules/s')).title}`.includes('hunter2x'))
  })

  it('an answer over the limit shortens the titles of its lists, and never those of what may be written back', () => {
    const title = 't'.repeat(290)
    const sources = [{ url: 'https://example.com/a', title }]
    const op = { op: 'edit', address: 'a', title: long, sources }
    const at = {
      address: 'a',
      title: long,
      body: 'b'.repeat(200_000),
      sources,
      from: Array(100).fill({ title: long }),
    }
    const { text, cut } = boundJson({ page: at, ops: Array(20).fill(op) })
    const back = JSON.parse(text)
    assert.equal(cut, false)
    assert.deepEqual(
      [back.page.title, back.page.sources, back.page.from[0].title.length],
      [long, sources, 200],
    )
    assert.deepEqual(back.ops[19], op)
  })

  it('200 titles of 600 come in answers of a reasonable size, whole, with the exact total', async (t) => {
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_many' || i, b.id, 'many/n-' || lpad(i::text, 3, '0'), 'topic', $2 || lpad(i::text, 3, '0'), repeat('s', 300), 'x', $1, $1
         FROM brains b, generate_series(1, 200) i WHERE b.slug = 'lt'`,
      [w.now, TITLE(597, 'end')],
    )
    const seen = new Set<string>()
    let cursor: string | undefined
    const sizes: number[] = []
    do {
      const text = (
        await mcp('brain_pages', { brain: 'lt', prefix: 'many', limit: 200, ...(cursor ? { cursor } : {}) })
      ).text
      assert.ok(text.length <= 60_000, String(text.length))
      const r = JSON.parse(text) as {
        items: { address: string; title: string }[]
        total: number
        next: string | null
      }
      assert.equal(r.total, 200)
      for (const x of r.items) {
        assert.equal(x.title.length, 600)
        seen.add(x.address)
      }
      cursor = r.next ?? undefined
      sizes.push(text.length)
    } while (cursor && sizes.length < 50)
    assert.equal(seen.size, 200)
    t.diagnostic(`brain_pages, 200 titles of 600: ${sizes.join(' + ')} characters`)
  })

  it('the start context does not spend its map on them', async () => {
    const c = await w.call(eric.key, 'GET', '/v1/brains/lt/context?max=8000')
    assert.equal(c.status, 200, c.text)
    const lines = String(c.body.text)
      .split('\n')
      .filter((l) => l.startsWith('- many/'))
    assert.ok(lines.length > 15, String(lines.length))
    assert.ok(lines.every((l) => l.length <= 240 && l.endsWith('…')))
  })

  it('a long title takes its page neither up nor down: its first 200 characters are a title, the rest a text', async () => {
    const make = async (address: string, title: string, body: string) => {
      const r = await change({ op: 'create', address, type: 'topic', title, summary: '', body }, 'rank')
      assert.equal(r.status, 201, r.text)
    }
    const filler = RULE.repeat(3)
    // About what is asked, in a short title; what is asked in passing, at the end of a long one; the same words as a text.
    await make('r/short', 'Balustrade repairs', 'How they are done.')
    await make('r/passing', `${filler}and the balustrade repairs of the north yard`, 'How they are done.')
    await make('r/text', `${filler.slice(0, 190)}`, `${filler}and the balustrade repairs of the north yard`)
    // What it is about comes first in a long title too: its length does not take from it.
    await make('r/start', `Turnstile keys, ${filler}${filler}`, 'Who has them.')
    await make('r/mention', 'Doors', 'Who has the turnstile keys, and who has not.')
    // So does what comes a hundred characters after its start.
    await make('r/late', `${RULE}for the lighthouse lanterns, ${filler}`, 'Who lights them.')
    await make('r/aside', 'Walks', 'Past the lighthouse lanterns, and back.')
    // A phrase that is half in the first 200 characters and half after them.
    const across = `${RULE.repeat(2).slice(0, 188)} quarterly cooperage dues of all`
    assert.ok(across.indexOf('cooperage') < 200 && across.indexOf('cooperage dues') + 14 > 200)
    await make('r/across', across, 'x')
    const found = async (q: string) =>
      (
        (await w.call(eric.key, 'GET', `/v1/search?brains=rank&q=${encodeURIComponent(q)}`)).body.items as {
          address: string
          score?: number
        }[]
      ).map((x) => x.address)
    const repairs = await found('balustrade repairs')
    assert.equal(repairs[0], 'r/short')
    assert.deepEqual(repairs.slice(1).sort(), ['r/passing', 'r/text'])
    assert.deepEqual(await found('turnstile keys'), ['r/start', 'r/mention'])
    assert.deepEqual(await found('lighthouse lanterns'), ['r/late', 'r/aside'])
    assert.deepEqual(await found('"quarterly cooperage dues"'), ['r/across'])
    const marks = await w.db.query(
      `SELECT address, search @@ '^turnstil'::tsquery AS top, search @@ '^balustrad'::tsquery AS top2 FROM pages
        WHERE address IN ('r/passing', 'r/start') ORDER BY 1`,
    )
    assert.deepEqual(marks, [
      { address: 'r/passing', top: false, top2: false },
      { address: 'r/start', top: true, top2: false },
    ])
  })

  it('a purge takes its words from the long titles of other pages, and nothing else', async () => {
    const name = 'Joan Ferrer Vidal'
    const titles = [240, 261, 400, 700].map((n) => TITLE(n, `by ${name}, who keeps them`))
    for (const [i, title] of titles.entries())
      assert.equal(
        (await change({ op: 'create', address: `gone/n${i}`, type: 'topic', title, summary: '', body: 'x' }))
          .status,
        201,
      )
    await change({ op: 'create', address: 'gone/one', type: 'topic', title: 'One', summary: '', body: 'x' })
    const said = await change({ op: 'edit', address: 'gone/one', baseRevision: 1, body: name })
    assert.equal(said.status, 201, said.text)
    await change({ op: 'edit', address: 'gone/one', baseRevision: 2, body: 'y' })
    const boss = await w.web((await w.person('Bela', { isAdmin: true })).id)
    const r = await w.callWeb(boss, 'POST', '/v1/brains/lt/wiki/purge', {
      address: 'gone/one',
      revision: 2,
      text: [name],
      reason: 'Private.',
    })
    assert.equal(r.status, 200, r.text)
    for (const [i, title] of titles.entries())
      assert.equal((await page(`gone/n${i}`)).title, title.replaceAll(name, '[purged]'))
  })

  it('a purge that takes a page back to an earlier revision, or makes its title longer, answers and keeps it whole', async () => {
    const boss = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    const purge = async (address: string, revision: number, text: string) => {
      const r = await w.callWeb(boss, 'POST', '/v1/brains/lt/wiki/purge', {
        address,
        revision,
        text: [text],
        reason: 'Private.',
      })
      assert.equal(r.status, 200, r.text)
    }
    await change({ op: 'create', address: 'back/a', type: 'topic', title: long, summary: '', body: 'x' })
    await change({ op: 'edit', address: 'back/a', baseRevision: 1, title: 'Short', body: 'Of Pere Mas Riu.' })
    await purge('back/a', 2, 'Pere Mas Riu')
    assert.equal((await page('back/a')).title, long)
    // The mark is longer than what it takes the place of: 87 names become more than 700 characters.
    const names = Array(87).fill('Anna Pi')
    await change({
      op: 'create',
      address: 'back/b',
      type: 'topic',
      title: names.join(' '),
      summary: '',
      body: 'x',
    })
    await change({ op: 'create', address: 'back/c', type: 'topic', title: 'C', summary: '', body: 'x' })
    await change({ op: 'edit', address: 'back/c', baseRevision: 1, body: 'Anna Pi' })
    await change({ op: 'edit', address: 'back/c', baseRevision: 2, body: 'y' })
    await purge('back/c', 2, 'Anna Pi')
    assert.equal((await page('back/b')).title, names.map(() => '[purged]').join(' '))
  })

  it('exported and imported, both ways, it is the same', async () => {
    const who = await principalOfSession(w, web)
    // Another page that links to it, so its title goes in a link too.
    const r = await change({
      op: 'create',
      address: 'rules/c',
      type: 'topic',
      title: 'Short',
      summary: '',
      body: 'See [[rules/a]].',
      links: [{ kind: 'related', to: 'rules/a' }],
    })
    assert.equal(r.status, 201, r.text)
    for (const [mode, slug] of [
      ['faithful', 'copy'],
      ['readable', 'docs'],
    ] as const) {
      const d = await download(w, { session: web }, `/v1/brains/lt/export?format=${mode}`)
      assert.equal(d.status, 200)
      await importTree({ db: w.db, clock: w.clock, who }, slug, await treeFromZip(d.bytes), { from: 'x' })
      assert.equal((await page('rules/a', slug)).title, long, mode)
      const links = await w.db.query(
        `SELECT l.kind FROM page_links l JOIN pages p ON p.id = l.from_page JOIN brains b ON b.id = p.brain_id
          WHERE b.slug = $1 AND p.address = 'rules/c' ORDER BY 1`,
        [slug],
      )
      assert.deepEqual(
        links.map((l) => l.kind),
        ['mentions', 'related'],
        mode,
      )
    }
  })
})
