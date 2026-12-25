// What each change of a key does to what a person marked as fine (spec rsc-brain-health-for-agents, A1, A6, D2; reviews of
// v0.20). What is written anew can make a mark lapse: the page is another. What takes the mark off, or goes back to what
// the person did not see, waits for a person, by every way in. The rest does not touch it: the mark goes with its page.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Mark = { kind: string; address: string; reason: string; keyName: string | null }
const KINDS = [
  'long',
  'orphans',
  'similarTitles',
  'stale',
  'conflicts',
  'broken',
  'unavailableSources',
] as const
type Kind = (typeof KINDS)[number]
// waits: held for a person. lapses: it goes in, and the page is another (D2). stays: it goes in, and the mark is as it was.
type Fate = 'waits' | 'lapses' | 'stays'

const FATES: Record<string, Record<Kind, Fate>> = {
  edit: {
    long: 'lapses',
    orphans: 'lapses',
    similarTitles: 'lapses',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  move: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  link: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  unlink: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'waits',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  // Into another page: the other of the pair, when the mark is of two.
  merge: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'waits',
    stale: 'stays',
    conflicts: 'waits',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  // Another page into it, with a long text.
  take: {
    long: 'lapses',
    orphans: 'lapses',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  revert: {
    long: 'waits',
    orphans: 'waits',
    similarTitles: 'waits',
    stale: 'stays',
    conflicts: 'waits',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  retire: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
  supersede: {
    long: 'stays',
    orphans: 'stays',
    similarTitles: 'stays',
    stale: 'stays',
    conflicts: 'stays',
    broken: 'stays',
    unavailableSources: 'stays',
  },
}
const BIG = 'word '.repeat(9000)
const LONG = 'word '.repeat(5000)
const FORTY_MORE = 'word '.repeat(7000)

describe('what a change of a key does to what a person marked', { skip: skipPg }, () => {
  let w: World
  let web = ''
  let key = ''
  let n = 0

  const web_ = async (path: string, body: Json, status = 201) => {
    const r = await w.callWeb(web, 'POST', `/v1/brains/marks/${path}`, body)
    assert.equal(r.status, status, r.text)
    return r.body
  }
  const change = (op: Json) => web_('wiki/changes', { reason: 'x', ...op })
  const make = (address: string, title: string, extra: Json = {}) =>
    change({ op: 'create', address, type: 'topic', title, summary: '', body: `About ${title}.`, ...extra })
  const pageOf = async (address: string) =>
    (await w.call(key, 'GET', `/v1/brains/marks/pages/${address}`)).body.page as Json
  const edit = async (address: string, x: Json) =>
    change({ op: 'edit', address, baseRevision: (await pageOf(address)).revision, ...x })
  const send = async (way: 'proposals' | 'wiki/write' | 'wiki/check', ops: Json[]) => {
    const r = await w.call(key, 'POST', `/v1/brains/marks/${way}`, { title: 'x', ops })
    assert.ok(r.status < 300, r.text)
    return r.body
  }
  const health = async () =>
    (await w.call(key, 'GET', '/v1/brains/marks/wiki/health')).body as unknown as {
      marked: { items: Mark[] }
    }
  const reasonOf = (address: string) => `I decided on ${address}.`
  const counts = async (address: string) =>
    (await health()).marked.items.some((m) => m.reason === reasonOf(address))
  // The mark is there, whether its page is a problem or not now; and nothing says that it went.
  const row = async (address: string) =>
    w.db.one(
      `SELECT EXISTS (SELECT 1 FROM wiki_health_ok WHERE reason = $1) OR EXISTS (SELECT 1 FROM wiki_debates WHERE reason = $1) AS there,
              (SELECT max(why) FROM wiki_health_ended WHERE reason = $1) AS gone`,
      [reasonOf(address)],
    )
  const other = (kind: Kind, page: string) =>
    kind === 'similarTitles' || kind === 'conflicts'
      ? { other: `${page}-two` }
      : kind === 'broken'
        ? { other: `${page}-none` }
        : kind === 'unavailableSources'
          ? { other: cited }
          : {}
  const mark = (kind: Kind, page: string) =>
    web_(
      'wiki/health/ok',
      {
        kind,
        ok: true,
        reason: reasonOf(page),
        checkedAt: w.clock().toISOString(),
        items: [{ address: page, ...other(kind, page) }],
      },
      200,
    )
  const linked = { links: [{ kind: 'part-of', to: 'hub' }] }

  let cited = ''
  const gone = async () => {
    const e = await web_('entries', { type: 'note', title: `e${n}`, content: `Entry ${n}.` })
    cited = (e.receipt as { entryId: string }).entryId
    return cited
  }
  // A page a person marked, whose first revision was another thing.
  const marked = async (kind: Kind, name: string): Promise<string> => {
    n += 1
    const page = `c${n}-${name}`
    const law = (y: number) => `Law ${y}/2013 of the valley number ${n} hundred`
    const first = {
      long: { body: BIG, ...linked },
      orphans: { body: 'x'.repeat(400) },
      similarTitles: linked,
      stale: linked,
      conflicts: linked,
      broken: { body: `See [[${page}-none]].`, ...linked },
      unavailableSources: {
        sources: [{ entryId: kind === 'unavailableSources' ? await gone() : '' }],
        ...linked,
      },
    }[kind]
    await make(page, `Page ${page}`, first)
    if (kind === 'long') await edit(page, { body: LONG })
    if (kind === 'orphans') await edit(page, { body: 'x'.repeat(40) })
    if (kind === 'similarTitles') {
      await make(`${page}-two`, law(9), linked)
      await edit(page, { title: law(8) })
    }
    if (kind === 'conflicts') {
      await make(`${page}-two`, `Other ${page}`, linked)
      await change({ op: 'link', address: page, kind: 'contradicts', to: `${page}-two` })
    }
    if (kind === 'stale') {
      await edit(page, { body: 'Of then.' })
      await w.db.query("UPDATE pages SET updated_at = updated_at - interval '100 days' WHERE address = $1", [
        page,
      ])
      await web_('entries', { type: 'note', title: `n${n}`, content: `More of [[${page}]].` })
    }
    if (kind === 'broken' || kind === 'unavailableSources') await edit(page, { summary: 'As it is now.' })
    if (kind === 'unavailableSources') {
      const r = await w.call(key, 'POST', `/v1/entries/${cited}/forget`, { reason: 'x' })
      assert.equal(r.status, 200, r.text)
    }
    await mark(kind, page)
    assert.equal(await counts(page), true, `${kind}: it is marked`)
    return page
  }
  const opsFor = async (op: string, kind: Kind, page: string): Promise<Json[]> => {
    const at = { address: page, reason: 'x' }
    const baseRevision = (await pageOf(page)).revision
    switch (op) {
      case 'edit':
        return [
          {
            op,
            ...at,
            baseRevision,
            ...(kind === 'long'
              ? { body: FORTY_MORE }
              : kind === 'orphans'
                ? { body: 'x'.repeat(100) }
                : kind === 'similarTitles'
                  ? { title: `Another thing ${page}` }
                  : { body: 'Of now.' }),
          },
        ]
      case 'move':
        return [{ op, ...at, to: `${page}-moved` }]
      case 'link':
        return [{ op, ...at, kind: 'related', to: 'hub' }]
      case 'unlink':
        if (kind === 'conflicts') return [{ op, ...at, kind: 'contradicts', to: `${page}-two` }]
        await change({ op: 'link', address: page, kind: 'depends-on', to: 'hub' })
        return [{ op, ...at, kind: 'depends-on', to: 'hub' }]
      case 'merge':
        return [
          {
            op,
            address: kind === 'similarTitles' || kind === 'conflicts' ? `${page}-two` : 'hub',
            from: page,
            body: 'Both.',
            reason: 'x',
          },
        ]
      case 'take':
        await make(`${page}-in`, `Taken ${page}`, linked)
        return [{ op: 'merge', ...at, from: `${page}-in`, body: BIG }]
      case 'revert':
        return [{ op, ...at, toRevision: 1 }]
      case 'retire':
        return [{ op: 'status', ...at, status: 'retired' }]
      default:
        return [{ op: 'status', ...at, status: 'superseded', supersededBy: 'hub' }]
    }
  }

  before(async () => {
    w = await world()
    const eric = await w.person('Eric')
    web = await w.web(eric.id)
    key = eric.key
    assert.equal((await w.call(key, 'POST', '/v1/brains', { slug: 'marks', purpose: 'x' })).status, 201)
    const id = (await w.db.one("SELECT id FROM credentials WHERE kind = 'token'"))?.id
    assert.equal((await w.callWeb(web, 'PUT', `/v1/brains/marks/wiki/writers/${id}`)).status, 200)
    await make('hub', 'Hub')
    await make('hub-two', 'Second', linked)
  })
  after(async () => w?.close())

  for (const [op, fates] of Object.entries(FATES))
    for (const kind of KINDS)
      it(`${op} × ${kind}: ${fates[kind]}`, async () => {
        const page = await marked(kind, op)
        const ops = await opsFor(op, kind, page)
        const held = (await send('wiki/check', ops)).held as Json[]
        assert.deepEqual(
          held.map((h) => h.reason),
          fates[kind] === 'waits' ? ['marked'] : [],
          'asked first',
        )
        if (fates[kind] === 'waits') {
          for (const way of ['proposals', 'wiki/write'] as const) {
            const r = await send(way, ops)
            assert.deepEqual(
              (r.held as Json[]).map((h) => h.reason),
              ['marked'],
              way,
            )
          }
          assert.equal(await counts(page), true)
          assert.deepEqual({ ...(await row(page)) }, { there: true, gone: null })
          return
        }
        const r = await send('proposals', ops)
        assert.equal(r.status, 'applied', JSON.stringify(r))
        assert.deepEqual(
          { ...(await row(page)) },
          { there: true, gone: fates[kind] === 'lapses' ? 'changed' : null },
        )
        if (fates[kind] === 'lapses') assert.equal(await counts(page), false)
        // And undone, it is all as it was.
        const back = await w.call(key, 'POST', `/v1/wiki/changes/${r.undo}/undo`, {})
        assert.equal(back.status, 200, back.text)
        // Unlinked, the page stands alone; linked again, it does not, marked or not. And a page just written is not stale.
        if (kind !== 'stale' && !(op === 'unlink' && kind === 'orphans'))
          assert.equal(await counts(page), true, 'it counts again')
        assert.deepEqual({ ...(await row(page)) }, { there: true, gone: null })
      })

  describe('an undo', () => {
    const offered = async (id: unknown) =>
      ((await w.call(key, 'GET', '/v1/brains/marks/wiki/log?limit=200')).body.items as Json[]).find(
        (l) => l.change === id,
      )?.undoable
    // The lines of the log are read from the last: those of the table were written before.
    before(() => w.advance(1000))
    const refused = async (id: unknown, page: string, kind: Kind) => {
      await mark(kind, page)
      assert.equal(await offered(id), false)
      const r = await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, {})
      const e = r.body.error as unknown as { code: string; pages: Json[] }
      assert.deepEqual([r.status, e.code], [403, 'undo_needs_person'], r.text)
      assert.deepEqual(e.pages[0]?.reason, 'marked')
      assert.equal(await counts(page), true)
      assert.equal(
        (await w.callWeb(web, 'POST', `/v1/wiki/changes/${id}/undo`, {})).status,
        200,
        'a person does',
      )
      assert.equal(await counts(page), false)
    }
    const write = async (op: Json) => {
      const r = await send('wiki/write', [{ reason: 'x', ...op }])
      assert.equal(r.applied, true, JSON.stringify(r))
      return r.undo
    }

    it('that would bring back a longer page than the one marked needs a person', async () => {
      await make('cut', 'Cut', { body: BIG, ...linked })
      await refused(await write({ op: 'edit', address: 'cut', baseRevision: 1, body: LONG }), 'cut', 'long')
      await make('cut-lone', 'Alone', { body: 'x'.repeat(400) })
      const undo = await write({ op: 'edit', address: 'cut-lone', baseRevision: 1, body: 'x'.repeat(40) })
      await refused(undo, 'cut-lone', 'orphans')
    })

    it('that would bring back another title than the one marked needs a person', async () => {
      await make('name', 'Something else', linked)
      await make('name-two', 'Law 9/2013 of the seven seas', linked)
      const title = 'Law 8/2013 of the seven seas'
      await refused(
        await write({ op: 'edit', address: 'name', baseRevision: 1, title }),
        'name',
        'similarTitles',
      )
    })

    it('that would make one page again of two a person said are different needs a person', async () => {
      await make('sea', 'Law 8/2013 of the cold oceans', linked)
      await make('sea-two', 'Law 9/2013 of the cold oceans', linked)
      const merge = await write({ op: 'merge', address: 'sea-two', from: 'sea', body: 'Both.' })
      const undone = await w.call(key, 'POST', `/v1/wiki/changes/${merge}/undo`, {})
      assert.equal(undone.status, 200, undone.text)
      // An undo of a key is a change of its own.
      const lines = (await w.call(key, 'GET', '/v1/brains/marks/wiki/log?kind=undo&page=sea')).body
        .items as Json[]
      const again = lines[0]
      assert.equal(again?.kind, 'undo')
      await refused(again?.change, 'sea', 'similarTitles')
    })

    it('that would make one again of two said to be different needs a person too when a title changed since', async () => {
      await make('lake', 'Law 8/2013 of the warm lakes', linked)
      await make('lake-two', 'Law 9/2013 of the warm lakes', linked)
      const merge = await write({ op: 'merge', address: 'lake-two', from: 'lake', body: 'Both.' })
      const undone = await w.call(key, 'POST', `/v1/wiki/changes/${merge}/undo`, {})
      assert.equal(undone.status, 200, undone.text)
      await mark('similarTitles', 'lake')
      // The mark lapses by the title of a page the undo does not touch: what it says of the pair does not.
      await w.db.query("UPDATE wiki_health_ok SET titles = 'other' WHERE reason = $1", [reasonOf('lake')])
      const [again] = (await w.call(key, 'GET', '/v1/brains/marks/wiki/log?kind=undo&page=lake')).body
        .items as Json[]
      assert.equal(await offered(again?.change), false)
      const r = await w.call(key, 'POST', `/v1/wiki/changes/${again?.change}/undo`, {})
      assert.deepEqual([r.status, (r.body.error as Json).code], [403, 'undo_needs_person'], r.text)
    })
  })

  it('two a person said are different are not merged by a key after a title changed, in one proposal or in two', async () => {
    const page = await marked('similarTitles', 'renamed')
    const merge = { op: 'merge', address: `${page}-two`, from: page, body: 'Both.', reason: 'x' }
    const rename = async (title: string) => ({
      op: 'edit',
      address: page,
      baseRevision: (await pageOf(page)).revision,
      title,
      reason: 'x',
    })
    const both = await send('proposals', [await rename('A new name altogether'), merge])
    assert.deepEqual(
      (both.held as Json[]).map((h) => [h.op, h.reason]),
      [
        [0, 'depends'],
        [1, 'marked'],
      ],
    )
    assert.equal((await send('proposals', [await rename('A new name altogether')])).status, 'applied')
    // The list goes by what the titles are now: the mark lapsed for it.
    assert.equal(await counts(page), false)
    for (const way of ['wiki/check', 'proposals', 'wiki/write'] as const)
      assert.deepEqual(
        ((await send(way, [merge])).held as Json[]).map((h) => h.reason),
        ['marked'],
        way,
      )
    // A person ends it, by merging them or by taking the mark off.
    const off = { kind: 'similarTitles', ok: false, items: [{ address: page, other: `${page}-two` }] }
    await web_('wiki/health/ok', off, 200)
    assert.deepEqual((await send('wiki/check', [merge])).held, [])
  })
})
