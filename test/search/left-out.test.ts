// Spec rsc-brain-search-at-scale, CA8 «Lo que se calla se dice»: a search leaves out what is superseded, expired or stale.
// When some of it would have been among the results asked for, the answer says how many, in which state, how to ask for
// them, and names the best three. Never what whoever searches cannot see, nor anything retired, forgotten or purged.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type LeftOut = {
  count: number
  states: Record<string, number>
  include: string
  best: {
    kind: string
    brain: string
    id: string
    address?: string
    title: string
    state: string
    supersededBy?: { id: string; address?: string; title: string }
  }[]
}
type Found = {
  items: { id: string; address?: string; state: string }[]
  next: number | null
  note?: string
  leftOut?: LeftOut
}

describe('what a search leaves out is said (CA8)', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let web: string

  const find = async (q: string, extra = '', key = eric.key) => {
    const r = await w.call(key, 'GET', `/v1/search?q=${encodeURIComponent(q)}${extra}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Found
  }
  const change = async (op: Record<string, unknown>, slug = 'lo') => {
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, op)
    assert.ok(r.status < 300, r.text)
    w.advance(1000)
  }
  const page = (address: string, title: string, body: string, slug = 'lo', type = 'topic') =>
    change({ op: 'create', address, type, title, summary: '', body }, slug)
  const status = (address: string, to: string, by?: string) =>
    change({ op: 'status', address, status: to, reason: 'r', ...(by ? { supersededBy: by } : {}) })
  const save = async (body: Record<string, unknown>) => {
    const r = await w.call(eric.key, 'POST', '/v1/brains/lo/entries', { type: 'fact', ...body })
    assert.equal(r.status, 201, r.text)
    w.advance(1000)
    return (r.body.receipt as { entryId: string }).entryId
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
    assert.ok(!body.result.isError, JSON.stringify(body))
    return JSON.parse(body.result.content[0]?.text ?? '') as Found
  }

  const soon = () => new Date(w.now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10)

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    for (const slug of ['lo', 'closed'])
      await w.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'What is left out.' })
    await w.member('lo', ana.id, 'reader')
    web = await w.web(eric.id)
    // The best answer, replaced since; and a dozen pages in force that say one of the words.
    await page('rules/old', 'Quarry permit 18/2020', 'The quarry permit of 2020, article by article.')
    await page('rules/new', 'Mining permit 7/2025', 'Takes the place of the one of 2020.')
    await status('rules/old', 'superseded', 'rules/new')
    for (let i = 0; i < 12; i++) await page(`notes/${i}`, `Note ${i}`, 'A permit is asked for at the desk.')
  })
  after(async () => w.close())

  it('the best page, superseded: not a result, but said, with what replaced it', async () => {
    const f = await find('quarry permit 18/2020', '&brains=lo')
    assert.equal(f.items.length, 10)
    assert.ok(!f.items.some((h) => h.address === 'rules/old'))
    assert.deepEqual(
      [f.leftOut?.count, f.leftOut?.states, f.leftOut?.include],
      [1, { superseded: 1 }, 'superseded'],
    )
    const [best] = f.leftOut?.best ?? []
    assert.deepEqual(
      [best?.kind, best?.brain, best?.address, best?.title, best?.state, best?.supersededBy?.address],
      ['page', 'lo', 'rules/old', 'Quarry permit 18/2020', 'superseded', 'rules/new'],
    )
    assert.match(f.note ?? '', /1 superseded.*include=superseded/)
  })

  it('what replaced it is what is in force now, not what replaced it first; and a loop ends', async () => {
    for (const n of ['one', 'two', 'three']) await page(`chain/${n}`, `Granite ${n}`, `Of granite, ${n}.`)
    await status('chain/one', 'superseded', 'chain/two')
    await status('chain/two', 'superseded', 'chain/three')
    const by = async (q: string) =>
      (await find(q, '&brains=lo&limit=1')).leftOut?.best.map((b) => [b.address, b.supersededBy?.address])
    assert.deepEqual(await by('granite one'), [['chain/one', 'chain/three']])
    // The last one retired: what is in between was replaced too, so nothing is named.
    await status('chain/three', 'retired')
    assert.deepEqual(await by('granite one'), [['chain/one', undefined]])
    const first = await save({ topic: 'chain/a', title: 'Basalt one', content: 'Basalt, one.' })
    const second = await save({ topic: 'chain/b', title: 'Basalt two', content: 'Basalt, two.' })
    await w.db.query('UPDATE entries SET superseded_by = $2 WHERE id = $1', [first, second])
    await w.db.query('UPDATE entries SET superseded_by = $1 WHERE id = $2', [first, second])
    const loop = (await find('basalt', '&brains=lo')).leftOut?.best ?? []
    assert.deepEqual(
      loop.map((b) => [b.id, b.supersededBy]).sort(),
      [
        [first, undefined],
        [second, undefined],
      ].sort(),
    )
    // However long it is.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, superseded_by, created_at, updated_at)
       SELECT 'pg_long' || i, b.id, 'long/' || i, 'topic', CASE i WHEN 1 THEN 'Gypsum' ELSE 'Step ' || i END, '', 'x',
              CASE i WHEN 60 THEN 'current' ELSE 'superseded' END, CASE i WHEN 60 THEN NULL ELSE 'pg_long' || i + 1 END, $1, $1
         FROM brains b, generate_series(60, 1, -1) i WHERE b.slug = 'lo'`,
      [w.now],
    )
    assert.deepEqual(await by('gypsum'), [['long/1', 'long/60']])
  })

  it('it is there when asked for as the answer says', async () => {
    const f = await find('quarry permit 18/2020', '&brains=lo&limit=50&include=superseded')
    assert.ok(f.items.some((h) => h.address === 'rules/old' && h.state === 'superseded'))
    assert.equal(f.leftOut, undefined)
  })

  it('with no results too, and with nothing left out it says nothing', async () => {
    const f = await find('quarry', '&brains=lo')
    assert.deepEqual(f.items, [])
    assert.equal(f.leftOut?.count, 1)
    assert.match(f.note ?? '', /No results.*1 superseded/)
    const none = await find('desk', '&brains=lo')
    assert.ok(none.items.length > 0)
    assert.deepEqual([none.leftOut, none.note], [undefined, undefined])
    const nothing = await find('zzyzx', '&brains=lo')
    assert.equal(nothing.leftOut, undefined)
  })

  it('only what would be on the page of results asked for', async () => {
    // Said once in a long text: every note goes before it, so it belongs to the second page of ten.
    await page('weak/old', 'Something else', `${'Many other things are said here. '.repeat(60)} A permit.`)
    await status('weak/old', 'superseded', 'rules/new')
    const one = await find('permit desk', '&brains=lo&in=pages&prefix=notes')
    assert.equal(one.leftOut, undefined, 'the filters hold for what is left out')
    const first = await find('permit desk', '&brains=lo&in=pages')
    assert.ok(!first.leftOut?.best.some((b) => b.address === 'weak/old'), JSON.stringify(first.leftOut))
    const second = await find('permit desk', '&brains=lo&in=pages&offset=10')
    assert.ok(
      second.leftOut?.best.some((b) => b.address === 'weak/old'),
      JSON.stringify(second),
    )
  })

  it('stale pages, expired entries, and an entry that is both superseded and expired', async () => {
    await page('kelp/stale', 'Kelp', 'kelp farming')
    await status('kelp/stale', 'stale')
    const expired = await save({ title: 'Kelp price', content: 'kelp is cheap', expiresAt: '2026-11-05' })
    const both = await save({ title: 'Kelp boats', content: 'kelp needs a boat', expiresAt: '2026-11-05' })
    const newer = await save({ title: 'Boats', content: 'no boat is needed now' })
    const rel = await w.call(eric.key, 'POST', '/v1/brains/lo/relations', {
      from: newer,
      to: both,
      kind: 'supersedes',
    })
    assert.equal(rel.status, 201, rel.text)
    w.advance(30 * 86_400_000)
    web = await w.web(eric.id)
    const f = await find('kelp', '&brains=lo')
    assert.deepEqual(f.items, [])
    assert.deepEqual(f.leftOut?.states, { superseded: 1, expired: 1, stale: 1 })
    assert.equal(f.leftOut?.include, 'superseded,expired,stale')
    assert.deepEqual(
      new Set(f.leftOut?.best.map((b) => b.address ?? b.id)),
      new Set(['kelp/stale', expired, both]),
    )
    assert.equal(f.leftOut?.best.find((b) => b.id === both)?.supersededBy?.id, newer)
    const all = await find('kelp', `&brains=lo&include=${f.leftOut?.include}`)
    assert.equal(all.items.length, 3)
    assert.equal(all.leftOut, undefined)
    // Asked for in part, what is still missing is said, with everything to ask for.
    const part = await find('kelp', '&brains=lo&include=stale')
    assert.deepEqual(
      [part.items.length, part.leftOut?.count, part.leftOut?.include],
      [1, 2, 'superseded,expired,stale'],
    )
  })

  it('names the best three, best first', async () => {
    // Saved from the best to the worst, so the date alone would put them the other way round.
    const ways: [string, string][] = [
      ['Tapir', 'tapir, and more on the tapir'],
      ['Tapir and other animals of the forest', 'short'],
      ['Zoo', 'a tapir lives here'],
      ['Notes of the visit', `${'Many other animals are here too. '.repeat(40)} One tapir.`],
      ['Notes of the other visit', `${'Many other animals are here too. '.repeat(40)} One tapir.`],
    ]
    for (const [i, [title, body]] of ways.entries()) {
      await page(`tapir/${i}`, title, body)
      await status(`tapir/${i}`, 'stale')
    }
    const f = await find('tapir', '&brains=lo')
    assert.equal(f.leftOut?.count, 5)
    assert.deepEqual(
      f.leftOut?.best.map((b) => b.address),
      ['tapir/0', 'tapir/1', 'tapir/2'],
    )
  })

  it('names three at most, and counts them all', async () => {
    for (let i = 0; i < 5; i++) {
      await page(`moss/${i}`, `Moss ${i}`, 'moss on the wall')
      await status(`moss/${i}`, 'stale')
    }
    const f = await find('moss', '&brains=lo')
    assert.deepEqual([f.leftOut?.count, f.leftOut?.best.length], [5, 3])
  })

  it('never what is retired, forgotten or purged, nor what whoever searches cannot see', async () => {
    await page('fern/gone', 'Fern', 'fern in the garden')
    await status('fern/gone', 'retired')
    const forgotten = await save({ title: 'Fern', content: 'fern to forget', expiresAt: '2026-12-01' })
    const r = await w.call(eric.key, 'POST', `/v1/entries/${forgotten}/forget`, { reason: 'wrong' })
    assert.equal(r.status, 200, r.text)
    await page('fern/secret', 'Fern', 'fern of the other brain', 'closed')
    await change({ op: 'status', address: 'fern/secret', status: 'stale', reason: 'r' }, 'closed')
    w.advance(20 * 86_400_000)
    web = await w.web(eric.id)
    assert.equal((await find('fern', '&brains=lo')).leftOut, undefined)
    assert.equal((await find('fern', '&brains=lo&include=forgotten')).leftOut, undefined)
    // The curator of the other brain is told of its page; who is not in it, nothing.
    assert.equal((await find('fern')).leftOut?.best[0]?.address, 'fern/secret')
    assert.equal((await find('fern', '', ana.key)).leftOut, undefined)
    // What replaced something is named only while it can be read.
    await page('ivy/old', 'Ivy', 'ivy on the wall')
    await page('ivy/new', 'Climbers', 'plants')
    await status('ivy/old', 'superseded', 'ivy/new')
    await status('ivy/new', 'retired')
    const f = await find('ivy', '&brains=lo')
    assert.equal(f.leftOut?.best[0]?.address, 'ivy/old')
    assert.equal(f.leftOut?.best[0]?.supersededBy, undefined)
    const heron = await save({ title: 'Heron', content: 'heron nests' })
    const birds = await save({ title: 'A name to forget', content: 'birds' })
    const rel = await w.call(eric.key, 'POST', '/v1/brains/lo/relations', {
      from: birds,
      to: heron,
      kind: 'supersedes',
    })
    assert.equal(rel.status, 201, rel.text)
    assert.equal((await find('heron', '&brains=lo')).leftOut?.best[0]?.supersededBy?.id, birds)
    const gone = await w.call(eric.key, 'POST', `/v1/entries/${birds}/forget`, { reason: 'wrong' })
    assert.equal(gone.status, 200, gone.text)
    const after = await find('heron', '&brains=lo')
    assert.equal(after.leftOut?.best[0]?.id, heron)
    assert.ok(!JSON.stringify(after).includes('A name to forget'), JSON.stringify(after.leftOut))
  })

  it('one that is both, alone: what the answer says to ask for brings it', async () => {
    const lynx = await save({ title: 'Lynx', content: 'lynx in the hills', expiresAt: soon() })
    const cat = await save({ title: 'Wild cats', content: 'in the hills' })
    const rel = await w.call(eric.key, 'POST', '/v1/brains/lo/relations', {
      from: cat,
      to: lynx,
      kind: 'supersedes',
    })
    assert.equal(rel.status, 201, rel.text)
    w.advance(5 * 86_400_000)
    web = await w.web(eric.id)
    const f = await find('lynx', '&brains=lo')
    assert.deepEqual([f.leftOut?.states, f.leftOut?.include], [{ superseded: 1 }, 'superseded,expired'])
    assert.deepEqual(
      (await find('lynx', `&brains=lo&include=${f.leftOut?.include}`)).items.map((h) => h.id),
      [lynx],
    )
  })

  it('the filters hold for what is left out: type and tag, of pages and of entries', async () => {
    const plum = await save({ title: 'Plum', content: 'plum', tags: ['fruit'], expiresAt: soon() })
    await page('plum/old', 'Plum tree', 'plum')
    await status('plum/old', 'stale')
    await w.db.query("UPDATE pages SET tags = '{tree}' WHERE address = 'plum/old'")
    w.advance(5 * 86_400_000)
    web = await w.web(eric.id)
    const left = async (extra: string) =>
      ((await find('plum', `&brains=lo${extra}`)).leftOut?.best ?? []).map((b) => b.address ?? b.id).sort()
    assert.deepEqual(await left(''), [plum, 'plum/old'].sort())
    assert.deepEqual(await left('&tags=fruit'), [plum])
    assert.deepEqual(await left('&tags=tree'), ['plum/old'])
    assert.deepEqual(await left('&tags=other'), [])
    assert.deepEqual(await left('&types=fact'), [plum])
    assert.deepEqual(await left('&types=topic'), ['plum/old'])
    assert.deepEqual(await left('&types=decision'), [])
  })

  it('an empty search looks for nothing, so nothing is left out of it', async () => {
    assert.equal((await find('', '&brains=lo')).leftOut, undefined)
  })

  it('over MCP too, with the parameter to ask for them, and what is named counts as shown', async () => {
    const f = await mcp('mem_search', { q: 'quarry permit 18/2020', brains: ['lo'] })
    assert.equal(f.leftOut?.best[0]?.address, 'rules/old')
    const all = await mcp('mem_search', {
      q: 'quarry',
      brains: ['lo'],
      include: (f.leftOut?.include ?? '').split(','),
    })
    assert.equal(all.items[0]?.address, 'rules/old')
    // Asked for with words of its own, so nothing else can have shown it.
    const alone = await mcp('mem_search', { q: 'permit of a quarry in 2020', brains: ['lo'] })
    assert.ok(!alone.items.some((h) => h.address === 'rules/old'))
    assert.equal(alone.leftOut?.best[0]?.address, 'rules/old')
    const shown = await w.db.query<{ item_id: string }>(
      `SELECT i.item_id FROM trail_items i JOIN trail t ON t.id = i.trail_id
        WHERE t.query = 'permit of a quarry in 2020' AND i.shown AND i.item_id = $1`,
      [alone.leftOut?.best[0]?.id],
    )
    assert.ok(shown.length > 0)
  })
})
