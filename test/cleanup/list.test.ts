// The list of what is blocked (spec rsc-brain-cleanup-with-permission, «Paso 1», L4; plan §2.1): what waits for a person and
// why, 100 things at most, remembered as it was and with no words; it changes nothing.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { LIST } from '../../src/domain/wiki/cleanup-list.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { cleanupKit, type Listed, type Opened } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  cole,
  cora,
  correct,
  create,
  debate,
  different,
  edit,
  list,
  ok,
  protect,
  refused,
  tryClean,
  tryList,
  waits,
} = kit

describe('what is blocked, for the agent of a curator', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const stored = async (b: B) =>
    (await w.db.one('SELECT * FROM cleanup_lists WHERE brain_id = $1', [b.id])) as Json
  // A part of a proposal: why it waits now, page by page.
  const part = (
    index: number,
    op: string,
    address: string,
    why: Record<string, string[]>,
    more: Json = {},
  ) => ({
    index,
    op,
    address,
    ...more,
    why: [...new Set(Object.values(why).flat())],
    blocked: Object.entries(why).map(([at, w]) => ({ address: at, why: w })),
  })
  const addresses = (l: Listed) => l.pages.map((p) => p.address)

  it('the proposals that wait, the oldest first, each with the parts that wait and why', async () => {
    const b = await brain()
    for (const a of ['law', 'port', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    await correct(b, 'port')
    const one = await waits(b, [edit('free', 1), edit('law', 1)], { title: 'Two', reason: 'It is old.' })
    w.advance(1000)
    const two = await waits(b, [edit('port', 1)], { title: 'One' })
    const l = await list(b)
    assert.deepEqual([l.list.total, l.list.remaining], [2, 0])
    assert.deepEqual(
      l.proposals.map((p) => [p.id, p.title, p.reason, p.parts]),
      [
        [one, 'Two', 'It is old.', [part(1, 'edit', 'law', { law: ['protected'] })]],
        [two, 'One', '', [part(0, 'edit', 'port', { port: ['corrected'] })]],
      ],
    )
    assert.match(l.guide, /Show this to the person.*ask.*Only what they type to you here counts/)
  })

  it('the pages with something to fix that a person protected or corrected, and not those a proposal is about', async () => {
    const b = await brain()
    // Each mentions a page that is not there; none but these two is linked.
    for (const a of ['law', 'port', 'held', 'free']) await byHand(b, create(a, { body: 'See [[nowhere]].' }))
    await byHand(b, create('well', { body: 'See [[law]], [[port]], [[held]] and [[free]].' }))
    for (const a of ['law', 'held', 'well']) await protect(b, a)
    const said = await correct(b, 'port')
    await waits(b, [edit('held', 1)])
    const l = await list(b)
    assert.deepEqual(
      l.pages.map((p) => [p.address, p.revision, p.why, p.corrections, p.problems]),
      [
        ['law', 1, ['protected'], [], [{ kind: 'broken', other: 'nowhere' }]],
        ['port', 1, ['corrected'], [said], [{ kind: 'broken', other: 'nowhere' }]],
      ],
    )
    assert.deepEqual([l.proposals.length, l.list.total], [1, 3])
  })

  it('of two pages that contradict each other, the one that is blocked; and nothing a person undid', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await byHand(b, create('port', { links: [{ kind: 'contradicts', to: 'law' }] }))
    await protect(b, 'law')
    assert.deepEqual(
      (await list(b)).pages.map((p) => [p.address, p.problems]),
      [['law', [{ kind: 'conflicts', other: 'port' }]]],
    )
    // An agent repairs a page and a person puts it back: it waits for them, and not because the page is blocked.
    const c = await brain()
    await byHand(c, create('law', { body: 'See [[nowhere]].' }))
    await byHand(c, create('port', { body: 'See [[law]].' }))
    const { undo } = ok(await kit.propose(c, cole.key, [edit('law', 1, 'Nothing.')])) as Json
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undo}/undo`, {}))
    assert.equal((await list(c)).list.total, 0)
    await protect(c, 'law')
    assert.equal((await list(c)).list.total, 0, 'nor once it is protected too')
  })

  it('of a page with many problems, the first ones and how many more', async () => {
    const b = await brain()
    const many = Array.from({ length: 8 }, (_, i) => `[[gone/${i}]]`).join(' ')
    await byHand(b, create('law', { body: `See ${many}.` }))
    await byHand(b, create('port', { body: 'See [[law]].' }))
    await protect(b, 'law')
    const [page] = (await list(b)).pages
    assert.deepEqual([page?.problems.length, page?.moreProblems], [5, 3])
  })

  it('the pages the person names go first, whether they have a problem or not; and which are free or are not there', async () => {
    const b = await brain()
    for (const a of ['law', 'port', 'free']) await byHand(b, create(a))
    await byHand(b, create('sick', { body: 'See [[nowhere]], [[law]], [[port]] and [[free]].' }))
    for (const a of ['law', 'sick']) await protect(b, a)
    await correct(b, 'port')
    const l = await list(b, ['port', 'free', 'gone', 'law'])
    assert.deepEqual(addresses(l), ['port', 'law', 'sick'])
    assert.deepEqual([l.pages[0]?.problems, l.free, l.unknown], [[], ['free'], ['gone']])
    refused(
      await tryList(
        b,
        cora.key,
        Array.from({ length: 21 }, (_, i) => `p/${i}`),
      ),
      400,
      'invalid_request',
    )
  })

  it('100 things at most, and how many are left; the room of one kind is of the other when it has none', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const many = async (table: string, n: number, sets: string) =>
      w.db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(x, ${sets})).* FROM ${table} x, generate_series(1, $2::int) i WHERE x.${table === 'proposals' ? 'id' : 'proposal_id'} = $1`,
        [id, n],
      )
    await many('proposals', 129, "jsonb_build_object('id', 'prp_x' || i)")
    await many('proposal_ops', 129, "jsonb_build_object('proposal_id', 'prp_x' || i)")
    const proposals = await list(b)
    assert.deepEqual(
      [proposals.proposals.length, proposals.list],
      [100, { ...proposals.list, total: 130, remaining: 30 }],
    )

    for (let i = 0; i < 45; i++) {
      await byHand(b, create(`sick/${i}`, { body: 'See [[nowhere]].' }))
      await protect(b, `sick/${i}`)
    }
    const both = await list(b)
    assert.deepEqual(
      [both.proposals.length, both.pages.length, both.list.total, both.list.remaining],
      [100, 0, 175, 75],
      'the proposals go first',
    )
    await w.db.query("DELETE FROM proposals WHERE id LIKE 'prp_x%'")
    const pages = await list(b)
    assert.deepEqual([pages.proposals.length, pages.pages.length, pages.list.remaining], [1, 45, 0])
  })

  it('with nothing blocked it says so, and asks for nothing', async () => {
    const b = await brain()
    await byHand(b, create('free', { body: 'See [[nowhere]].' }))
    const l = await list(b)
    assert.deepEqual([l.list.total, l.proposals, l.pages], [0, [], []])
    assert.match(l.guide, /^Nothing is blocked/)
  })

  it('it is remembered for its key: ids, numbers and digests, and no words; a new one takes its place', async () => {
    const b = await brain()
    await byHand(b, create('zorbelina/law', { body: 'Zorbelina wrote it.' }))
    await protect(b, 'zorbelina/law')
    await correct(b, 'zorbelina/law', 'Zorbelina says no.')
    const id = await waits(
      b,
      [
        edit('zorbelina/law', 1),
        create('zorbelina/new', { links: [{ kind: 'supersedes', to: 'zorbelina/law' }] }),
      ],
      { title: 'Zorbelina again' },
    )
    const first = await list(b, ['zorbelina/law'])
    const row = await stored(b)
    assert.deepEqual([row.id, row.account_id], [first.list.id, cora.id])
    assert.doesNotMatch(JSON.stringify(row), /zorbelina/i)
    const [proposal, page] = row.items as Json[]
    const law = await kit.idOf(b, 'zorbelina/law')
    assert.deepEqual([proposal?.kind, proposal?.id, page?.kind, page?.id], ['proposal', id, 'page', law])
    // Of the proposal: the page it writes, and the address it would give.
    const pages = proposal?.pages as Record<string, { r: number }>
    assert.deepEqual(
      Object.values(pages)
        .map((s) => s.r)
        .sort(),
      [0, 1],
    )
    assert.equal(pages[law]?.r, 1)
    // That the person was asked, and what they said, outlives the list; the question itself does not.
    await w.db.query(
      "UPDATE cleanup_lists SET state_hash = 'x', asked_at = $2, answer = 'decline', answered_at = $2 WHERE brain_id = $1",
      [b.id, w.clock()],
    )
    const again = await list(b)
    assert.notEqual(again.list.id, first.list.id)
    const now = await stored(b)
    assert.deepEqual([now.id, now.state_hash, now.answer], [again.list.id, null, 'decline'])
    // Another key has its own.
    await list(b, [], await w.token(cora.id))
    const lists = await w.db.query('SELECT id FROM cleanup_lists WHERE brain_id = $1', [b.id])
    assert.equal(lists.length, 2)
  })

  it('a merge writes in the pages that link to the one it takes in: how each is goes with it', async () => {
    const b = await brain()
    await byHand(b, create('old'))
    await byHand(b, create('law'))
    await byHand(b, create('linked', { links: [{ kind: 'related', to: 'old' }] }))
    await protect(b, 'linked')
    await waits(b, [{ op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'The same.' }])
    await list(b)
    const [proposal] = (await stored(b)).items as Json[]
    const ids = await Promise.all(['old', 'law', 'linked'].map((a) => kit.idOf(b, a)))
    assert.deepEqual(Object.keys(proposal?.pages as Json).sort(), ids.sort())
  })

  it('of each part, every page it writes that is blocked, with all that blocks it now and not when it was sent', async () => {
    const b = await brain()
    for (const a of ['free', 'secret', 'law', 'new-old']) await byHand(b, create(a))
    await byHand(b, create('linker', { links: [{ kind: 'related', to: 'secret' }] }))
    for (const a of ['secret', 'linker', 'law']) await protect(b, a)
    const merge = await waits(b, [
      { op: 'merge', address: 'free', from: 'secret', body: 'Both.', reason: 'So.' },
    ])
    w.advance(1000)
    const several = await waits(b, [
      { op: 'move', address: 'linker', to: 'elsewhere', reason: 'So.' },
      { op: 'link', address: 'free', kind: 'supersedes', to: 'law', reason: 'So.' },
      { op: 'status', address: 'law', status: 'stale', reason: 'So.' },
      create('born', { links: [{ kind: 'supersedes', to: 'law' }] }),
    ])
    // Corrected since: one that it writes, one that it goes against, and an address with no page.
    await correct(b, 'secret')
    await correct(b, 'elsewhere', 'Not there.', true)
    await correct(b, 'law')
    const of = new Map((await list(b)).proposals.map((p) => [p.id, p.parts]))
    assert.deepEqual(of.get(merge), [
      part(
        0,
        'merge',
        'free',
        { secret: ['protected', 'corrected'], linker: ['protected'] },
        { from: 'secret' },
      ),
    ])
    const law = { law: ['protected', 'corrected'] }
    assert.deepEqual(of.get(several), [
      part(0, 'move', 'linker', { linker: ['protected'], elsewhere: ['corrected'] }, { to: 'elsewhere' }),
      part(1, 'link', 'free', law, { kind: 'supersedes', to: 'law' }),
      part(2, 'status', 'law', law, { status: 'stale' }),
      part(3, 'create', 'born', law),
    ])
  })

  it('a contradiction that a person said is on purpose: both its pages, when a part would take the link off', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    await waits(b, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }])
    assert.deepEqual((await list(b)).proposals[0]?.parts, [
      part(0, 'unlink', 'y', { y: ['marked'], x: ['marked'] }, { kind: 'contradicts', to: 'x' }),
    ])
  })

  it('what does not fit in the answer is not on the list: nothing is allowed that was not sent', async () => {
    const b = await brain()
    const long = (i: number) => `a${i}/${'x'.repeat(180)}`
    for (let i = 0; i < 50; i++) {
      await byHand(b, create(long(i)))
      await protect(b, long(i))
    }
    const all: string[] = []
    for (let j = 0; j < 12; j++)
      all.push(
        await waits(
          b,
          Array.from({ length: 50 }, (_, i) => edit(long(i), 1, `t${j}`)),
        ),
      )
    const r = await tryList(b)
    assert.ok(r.text.length < 128_000, `${r.text.length} characters`)
    const l = ok(r) as unknown as Listed
    const sent = l.proposals.map((p) => p.id)
    assert.ok(sent.length > 0 && sent.length < all.length, `${sent.length}`)
    for (const p of l.proposals) assert.equal(p.parts.length, 50, 'each of them whole')
    assert.deepEqual([l.list.total, l.list.remaining], [12, 12 - sent.length])
    assert.deepEqual(
      ((await stored(b)).items as Json[]).map((x) => x.id),
      sent,
    )
    const o = ok(await tryClean(b, { list: l.list.id, items: 'all' })) as unknown as Opened
    assert.deepEqual(o.permit.proposals.sort(), [...sent].sort())
  })

  it('one that never fits is said apart, and the next ones are listed', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const big = await waits(b, [edit('law', 1)], { title: 'Big' })
    w.advance(1000)
    const small = await waits(b, [edit('law', 1)])
    const was = LIST.chars
    // As if it wrote in thousands of blocked pages.
    await w.db.query(
      `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
       SELECT $1, i, op, status, hold_reason FROM proposal_ops, generate_series(1, 30) i WHERE proposal_id = $1 AND idx = 0`,
      [big],
    )
    try {
      LIST.chars = 1500
      const l = await list(b)
      assert.deepEqual(
        [l.proposals.map((p) => p.id), l.tooLong, l.list.total, l.list.remaining],
        [[small], [{ id: big, title: 'Big', why: 'list' }], 2, 0],
      )
      assert.match(l.guide, /tooLong.*To review/)
    } finally {
      LIST.chars = was
    }
    assert.equal('tooLong' in (await list(b)), false)
  })

  // C3. What one list does not have, the next one has.
  const seenIn = async (b: B, first = '') => {
    const all: { ids: string[]; l: Listed }[] = []
    for (let after = first; all.length < 20; ) {
      const l = ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup${after}`)) as unknown as Listed
      all.push({ ids: [...l.proposals, ...l.pages].map((x) => x.id), l })
      if (l.list.remaining === 0) break
      after = `?after=${l.list.id}`
    }
    return all
  }

  it('C3: going on after a list shows what was not shown yet, once each, until there is no more', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    for (const [table, key] of [
      ['proposals', 'id'],
      ['proposal_ops', 'proposal_id'],
    ])
      await w.db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(x, jsonb_build_object('${key}', 'prp_x' || i))).* FROM ${table} x, generate_series(1, 129) i WHERE x.${key} = $1`,
        [id],
      )
    for (let i = 0; i < 3; i++) {
      await byHand(b, create(`sick/${i}`, { body: 'See [[nowhere]].' }))
      await protect(b, `sick/${i}`)
    }
    const lists = await seenIn(b)
    assert.deepEqual(
      lists.map(({ l }) => [l.proposals.length, l.pages.length, l.list.total, l.list.remaining]),
      [
        [100, 0, 133, 33],
        [30, 3, 133, 0],
      ],
    )
    assert.equal(new Set(lists.flatMap((x) => x.ids)).size, 133)
    assert.match(lists[0]?.l.guide ?? '', /33 more.*"after"/)
    assert.doesNotMatch(lists[1]?.l.guide ?? '', /"after"/)
    // What is allowed is what the last one showed, and nothing of the one before.
    const [first, last] = lists as [(typeof lists)[0], (typeof lists)[0]]
    refused(await tryClean(b, { list: first.l.list.id, items: 'all' }), 409, 'list_over')
    refused(
      await tryClean(b, { list: last.l.list.id, items: [first.ids[0] as string] }),
      400,
      'invalid_request',
    )
    const o = ok(await tryClean(b, { list: last.l.list.id, items: 'all' })) as unknown as Opened
    assert.equal(o.permit.proposals.length, 30)
    // Going on after it, in the same cleanup, there is nothing; from the start, all of it again.
    const more = ok(
      await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${last.l.list.id}`),
    ) as unknown as Listed
    assert.deepEqual([more.proposals.length + more.pages.length, more.list.remaining], [0, 0])
    assert.match(more.guide, /all of what is blocked was shown/)
    assert.equal((await list(b)).proposals.length, 100)
  })

  const going = async (b: B) => {
    const get = async (after?: string) =>
      ok(
        await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup${after ? `?after=${after}` : ''}`),
      ) as unknown as Listed
    let last = (await get()).list.id
    return async () => {
      const l = await get(last)
      last = l.list.id
      return l
    }
  }
  const shownIn = (l: Listed) => [...l.proposals.map((p) => p.title), ...addresses(l)]

  it('C3: going on, what changed since it was shown comes again, once; and what is the same does not', async () => {
    const b = await brain()
    for (const a of ['law', 'port', 'sick'])
      await byHand(b, create(a, { title: `Of ${a}`, body: a === 'sick' ? 'See [[nowhere]].' : 'Nothing.' }))
    for (const a of ['law', 'port', 'sick']) await protect(b, a)
    await waits(b, [edit('law', 1)], { title: 'One' })
    await waits(b, [edit('port', 1)], { title: 'Two' })
    const next = await going(b)
    assert.deepEqual(shownIn(await next()), [])
    await byHand(b, edit('law', 1, 'By hand.'))
    const l = await next()
    assert.deepEqual([shownIn(l), l.list.remaining], [['One'], 0])
    assert.deepEqual(l.proposals[0]?.parts[0]?.older, { base: 1, current: 2 })
    assert.doesNotMatch(l.guide, /all of what is blocked was shown/)
    const none = await next()
    assert.deepEqual([shownIn(none), none.list.remaining], [[], 0])
    assert.match(none.guide, /all of what is blocked was shown/)
    await correct(b, 'sick')
    assert.deepEqual(shownIn(await next()), ['sick'])
    assert.deepEqual(shownIn(await next()), [])
    // A purge: the person may have been shown a text that is gone.
    await w.db.query('UPDATE brains SET wiki_purges = wiki_purges + 1 WHERE id = $1', [b.id])
    assert.deepEqual(shownIn(await next()).sort(), ['One', 'Two', 'sick'])
  })

  it('C3: and what a person marked since', async () => {
    const b = await brain()
    await byHand(b, create('law', { body: 'See [[nowhere]].' }))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)], { title: 'One' })
    const after = async (l: Listed) =>
      ok(
        await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${l.list.id}`),
      ) as unknown as Listed
    const one = await after(await list(b))
    assert.deepEqual(one.proposals, [])
    await kit.mark(b, 'law', 'nowhere')
    const two = await after(one)
    assert.deepEqual(
      two.proposals.map((p) => p.title),
      ['One'],
    )
    assert.deepEqual((await after(two)).proposals, [])
  })

  it('C3: what the cleanup itself changes makes it come again once, when it would replace the newer text', async () => {
    const b = await brain()
    await byHand(b, create('law', { title: 'Law' }))
    await byHand(b, create('port', { title: 'Port' }))
    await protect(b, 'law')
    for (const title of ['One', 'Two']) {
      await waits(b, [edit('law', 1)], { title })
      w.advance(1000)
    }
    await waits(b, [{ op: 'link', address: 'law', kind: 'related', to: 'port', reason: 'So.' }], {
      title: 'Link',
    })
    const l = await list(b, ['law'])
    const o = ok(await tryClean(b, { list: l.list.id, items: 'all' })) as unknown as Opened
    let last = l.list.id
    const next = async () => {
      const x = ok(
        await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${last}`),
      ) as unknown as Listed
      last = x.list.id
      return [shownIn(x), x.list.remaining]
    }
    assert.deepEqual(await next(), [[], 0])
    // Its agent goes on writing in the page: the list ends all the same.
    ok(await kit.inIt(b, o.sleep.session, [edit('law', 1, 'Mine 1.')]))
    assert.deepEqual(await next(), [['One', 'Two'], 0])
    for (let i = 2; i < 6; i++) {
      ok(await kit.inIt(b, o.sleep.session, [edit('law', i, `Mine ${i}.`)]))
      assert.deepEqual(await next(), [[], 0], `${i}`)
    }
    // Somebody else's change is another thing: all of it comes again.
    await byHand(b, edit('law', 6, 'By hand.'))
    assert.deepEqual(await next(), [['One', 'Two', 'Link'], 0])
    assert.deepEqual(await next(), [[], 0])
  })

  it('C3: what was never shown goes before what changed', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)], { title: 'P' })
    for (const [table, key] of [
      ['proposals', 'id'],
      ['proposal_ops', 'proposal_id'],
    ])
      await w.db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(x, jsonb_build_object('${key}', 'prp_y' || i))).* FROM ${table} x, generate_series(1, 149) i WHERE x.${key} = $1`,
        [id],
      )
    const one = await list(b)
    await byHand(b, edit('law', 1, 'By hand.'))
    const get = async (after: string) =>
      ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${after}`)) as unknown as Listed
    const [two, was] = [await get(one.list.id), new Set(one.proposals.map((p) => p.id))]
    const news = two.proposals.map((p) => !was.has(p.id))
    assert.deepEqual([news.filter(Boolean).length, news.lastIndexOf(true), two.list.remaining], [50, 49, 50])
    const three = await get(two.list.id)
    assert.deepEqual([three.proposals.length, three.list.remaining], [50, 0])
    assert.equal((await get(three.list.id)).proposals.length, 0)
  })

  it('C4: two pages that a person said are different, each merged into another since: the reason, and it can be allowed', async () => {
    const b = await brain()
    for (const [a, title] of [
      ['a', 'Port hours'],
      ['b', 'Port hours'],
      ['c', 'Zeta'],
      ['d', 'Omega'],
    ] as const)
      await byHand(b, create(a, { title }))
    await different(b, 'a', 'b')
    const merge = (address: string, from: string) => ({
      op: 'merge',
      address,
      from,
      body: 'Both.',
      reason: 'So.',
    })
    await byHand(b, merge('c', 'a'))
    await byHand(b, merge('d', 'b'))
    const id = await waits(b, [merge('c', 'd')])
    const l = await list(b, ['c', 'd'])
    assert.deepEqual(l.proposals[0]?.parts, [
      part(0, 'merge', 'c', { c: ['marked'], d: ['marked'] }, { from: 'd' }),
    ])
    assert.deepEqual([addresses(l).sort(), l.free], [['c', 'd'], []])
    const o = ok(await tryClean(b, { list: l.list.id, items: 'all' })) as unknown as Opened
    ok(await kit.decide(id, 'approve', o.sleep.session))
    ok(await kit.undoSleep(o.sleep.id))
    // Also of the page that a part does not name.
    await byHand(b, create('e', { title: 'Sigma' }))
    await protect(b, 'e')
    const other = await waits(b, [merge('c', 'e')])
    assert.deepEqual(
      (await list(b)).proposals
        .find((p) => p.id === other)
        ?.parts[0]?.blocked.map((x) => [x.address, x.why])
        .sort(),
      [
        ['c', ['marked']],
        ['d', ['marked']],
        ['e', ['protected']],
      ],
    )
    assert.deepEqual(
      (await list(b, ['c', 'd'])).pages.map((p) => p.why),
      [['marked'], ['marked']],
    )
  })

  it('C3: only after the last list of the key, and in its 2 hours', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)])
    const one = await list(b)
    const two = await list(b)
    const after = (id: string, key = cora.key) =>
      w.call(key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${id}`)
    refused(await after(one.list.id), 409, 'list_over')
    refused(await after('lst_nothing'), 409, 'list_over')
    refused(await after(two.list.id, await w.token(cora.id)), 409, 'list_over')
    assert.equal((await stored(b)).id, two.list.id, 'a refusal changes nothing')
    w.advance(LIST.ms)
    refused(await after(two.list.id), 409, 'list_over')
  })

  it('C3: proposals named by their ids go first, also one shown before; and which wait no more', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const ids: string[] = []
    for (let i = 0; i < 4; i++) {
      ids.push(await waits(b, [edit('law', 1)]))
      w.advance(1000)
    }
    const [one, two, three, four] = ids as [string, string, string, string]
    const get = async (q: string) =>
      ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?${q}`)) as unknown as Listed
    const l = await get(`proposals=${three},prp_none,${two}&pages=law`)
    assert.deepEqual(
      [l.proposals.map((p) => p.id), addresses(l), l.unknown],
      [[three, two, one, four], ['law'], ['prp_none']],
    )
    const again = await get(`after=${l.list.id}&proposals=${four}`)
    assert.deepEqual([again.proposals.map((p) => p.id), again.pages, again.list.remaining], [[four], [], 0])
    // One of another brain is not said to be there.
    const c = await brain()
    await byHand(c, create('law'))
    await protect(c, 'law')
    const other = await waits(c, [edit('law', 1)])
    assert.deepEqual((await get(`proposals=${other}`)).unknown, [other])
    refused(
      await w.call(
        cora.key,
        'GET',
        `/v1/brains/${b.slug}/cleanup?proposals=${Array.from({ length: 21 }, (_, i) => `prp_${i}`).join()}`,
      ),
      400,
      'invalid_request',
    )
  })

  it('C6: one that fits only by itself is shown, before the blocked pages and after others', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    for (let i = 0; i < 6; i++) {
      await byHand(b, create(`sick/${i}`, { body: 'See [[nowhere]].' }))
      await protect(b, `sick/${i}`)
    }
    const small = await waits(b, [edit('law', 1)])
    w.advance(1000)
    const big = await waits(b, [edit('law', 1)], { title: 'Big' })
    await w.db.query(
      `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
       SELECT $1, i, op, status, hold_reason FROM proposal_ops, generate_series(1, 9) i WHERE proposal_id = $1 AND idx = 0`,
      [big],
    )
    const was = LIST.chars
    try {
      LIST.chars = JSON.stringify((await list(b)).proposals[1]).length + 10
      const lists = await seenIn(b)
      assert.ok(
        lists[0]?.ids.includes(small) && !lists[0].ids.includes(big),
        'it does not fit beside the first',
      )
      assert.equal(lists[1]?.ids[0], big)
      assert.equal(new Set(lists.flatMap((x) => x.ids)).size, 8)
      assert.ok(lists.every((x) => x.l.tooLong === undefined))
      // And by its name, at once.
      const l = ok(
        await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?proposals=${big}`),
      ) as unknown as Listed
      assert.equal(l.proposals[0]?.id, big)
    } finally {
      LIST.chars = was
    }
  })

  it('C4: one that writes more than a cleanup may is said apart, with which limit', async () => {
    const b = await brain()
    for (let i = 0; i < 20; i++) await byHand(b, create(`law/${i}`))
    await w.db.query('UPDATE pages SET protected = true WHERE brain_id = $1', [b.id])
    const replacing = (name: string, many: number, each: number) =>
      Array.from({ length: many }, (_, i) =>
        create(`${name}/${i}`, {
          links: Array.from({ length: each }, (_, k) => ({ kind: 'supersedes', to: `law/${(i + k) % 20}` })),
        }),
      )
    // 50 new pages, each in place of others: with those, 70 pages; and 50 × 16 + 50 writes.
    const writes = await waits(b, replacing('w', 50, 16), { title: 'Many times' })
    w.advance(1000)
    const fits = await waits(b, replacing('f', 50, 15), { title: 'Just' })
    w.advance(1000)
    const pages = await waits(b, [edit('law/0', 1)], { title: 'Many pages' })
    // As if it had 101 parts, each of a new page: no proposal of now has so many, and one of before may.
    await w.db.query(
      `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
       SELECT $1, i, jsonb_build_object('op', 'create', 'address', 'n/' || i, 'type', 'topic', 'title', 'T', 'summary', '', 'body', '',
              'tags', '[]'::jsonb, 'sources', '[]'::jsonb, 'links', '[]'::jsonb, 'reason', 'R.'), 'pending', 'depends' FROM generate_series(1, 100) i`,
      [pages],
    )
    const l = await list(b)
    assert.deepEqual(
      [l.proposals.map((p) => p.id), l.tooLong],
      [
        [fits],
        [
          { id: writes, title: 'Many times', why: 'writes' },
          { id: pages, title: 'Many pages', why: 'pages' },
        ],
      ],
    )
    assert.match(l.guide, /"pages".*100 pages.*"writes".*800/)
    // It is not on the list, so nobody allows it; and it is said once.
    refused(await tryClean(b, { list: l.list.id, items: [writes] }), 400, 'invalid_request')
    const more = ok(
      await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/cleanup?after=${l.list.id}`),
    ) as unknown as Listed
    assert.deepEqual([more.tooLong, more.list.remaining], [undefined, 0])
    // The largest that fits is approved.
    const { sleep } = await kit.clean(b)
    ok(await kit.decide(fits, 'approve', sleep.session))
  })

  it('a page leaves the list when a proposal that waits writes in it, and not when it only links to it', async () => {
    const b = await brain()
    for (const a of ['law', 'sick']) await byHand(b, create(a, { body: 'See [[nowhere]].' }))
    await byHand(b, create('hub', { body: 'See [[law]] and [[sick]].' }))
    for (const a of ['law', 'sick', 'hub']) await protect(b, a)
    await waits(b, [
      { op: 'link', address: 'hub', kind: 'related', to: 'sick', reason: 'It is.' },
      edit('law', 1),
    ])
    assert.deepEqual(addresses(await list(b)), ['sick'])
    // Of a merge, the page it takes in; of a new page, the one it takes the place of.
    const c = await brain()
    for (const a of ['one', 'two', 'three']) await byHand(c, create(a, { body: 'See [[nowhere]].' }))
    await byHand(c, create('hub', { body: 'See [[one]], [[two]] and [[three]].' }))
    for (const a of ['one', 'two', 'three', 'hub']) await protect(c, a)
    await waits(c, [{ op: 'merge', address: 'hub', from: 'one', body: 'All.', reason: 'So.' }])
    await waits(c, [create('new', { links: [{ kind: 'supersedes', to: 'two' }] })])
    assert.deepEqual(addresses(await list(c)), ['three'])
  })

  it('a mark of a pair is of its two pages, asked together or alone; what an agent marked is of none', async () => {
    const same = { title: 'The same title of both' }
    const b = await brain()
    await byHand(b, create('x', same))
    await byHand(b, create('y', { ...same, links: [{ kind: 'contradicts', to: 'x' }] }))
    const why = async (...a: string[]) => (await list(b, a)).pages.map((p) => p.why)
    await debate(b, 'x', 'y')
    assert.deepEqual(
      [await why('x', 'y'), await why('x'), await why('y')],
      [[['marked'], ['marked']], [['marked']], [['marked']]],
    )
    await w.db.query("UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1", [b.id])
    assert.deepEqual(await why('x', 'y'), [])
    await different(b, 'x', 'y')
    assert.deepEqual(
      [await why('x', 'y'), await why('x'), await why('y')],
      [[['marked'], ['marked']], [['marked']], [['marked']]],
    )
    await w.db.query("UPDATE wiki_health_ok SET key_name = 'k' WHERE brain_id = $1", [b.id])
    assert.deepEqual(await why('x', 'y'), [])
  })

  it('a reason of 300 characters is whole and a longer one is cut; 20 names are taken', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)], { reason: 'r'.repeat(300) })
    w.advance(1000)
    await waits(b, [edit('law', 1)], { reason: 'r'.repeat(301) })
    const l = await list(
      b,
      Array.from({ length: 20 }, (_, i) => `p/${i}`),
    )
    assert.deepEqual(
      l.proposals.map((p) => p.reason),
      ['r'.repeat(300), `${'r'.repeat(299)}…`],
    )
    assert.equal(l.unknown.length, 20)
  })

  it('of two pages that contradict each other, one blocked and the other written by a proposal: that goes first', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await byHand(b, create('port', { links: [{ kind: 'contradicts', to: 'law' }] }))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)])
    await w.db.query(
      "UPDATE proposal_ops SET op = jsonb_set(op, '{address}', '\"port\"') WHERE proposal_id IN (SELECT id FROM proposals WHERE brain_id = $1)",
      [b.id],
    )
    const l = await list(b)
    assert.deepEqual([l.proposals.length, addresses(l)], [1, []])
  })

  it('during maintenance it is read, and nothing is written', async () => {
    const b = await brain()
    await byHand(b, create('law', { body: 'See [[nowhere]].' }))
    await protect(b, 'law')
    await w.db.query('UPDATE installation SET maintenance_until = $1', [
      new Date(w.clock().getTime() + 60_000),
    ])
    try {
      assert.equal((await list(b)).list.total, 1)
      assert.equal(await stored(b), undefined)
    } finally {
      await w.db.query('UPDATE installation SET maintenance_until = NULL')
    }
  })
})
