// The undo of a part of what a change did to several pages (changes.ts, asEachFound). An undo is a change of its own when a key
// makes it, and a part of one is undone to how that part found its page, after the ones before it, as v0.23.0 did. That is
// of undos, and out of a Sleep: any other change, and those of a Sleep, go back to how all of it was.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, ok, refused, propose, edit, create, byHand, cole, cora } = kit

describe('undoing parts of an undo, and of what is none', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const prepared = async (many: number) => {
    const b = await brain()
    await kit.pages(b, many)
    await kit.letWrite(b, cole.key)
    return b
  }
  const merge = (address: string, from: string) => ({
    op: 'merge',
    address,
    from,
    body: 'Both.',
    reason: 'So.',
  })
  const undo = (id: unknown, o: Json) => w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, o)
  // The undo of the key, which is a change, and which part of it is of each page.
  const theUndo = async (b: B) => {
    const r = await w.db.query(
      `SELECT c.id, x.part, p.address FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id
         JOIN wiki_log l ON l.id = c.log_id AND l.kind = 'undo' JOIN pages p ON p.id = x.page_id WHERE c.brain_id = $1`,
      [b.id],
    )
    return { id: r[0]?.id, part: (a: string) => Number(r.find((x) => x.address === a)?.part) }
  }
  const holder = async (b: B, address: string) =>
    (
      await w.db.one(
        'SELECT p.address FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 AND a.address = $2',
        [b.id, address],
      )
    )?.address

  it('a change that is no undo: a page it merged, whose address went on to another since, is not undone without it', async () => {
    const b = await prepared(3)
    const made = ok(await propose(b, cole.key, [create('n/a'), merge('n/a', 'p/0')]))
    await byHand(b, merge('p/2', 'n/a'))
    assert.equal(await holder(b, 'p/0'), 'p/2')
    const e = refused(await undo(made.undo, { overwrite: ['p/0', 'n/a', 'p/2'] }), 409, 'undo_conflict')
    assert.deepEqual(e.addresses, [{ address: 'p/0', heldBy: 'p/2' }])
    assert.equal(await holder(b, 'p/0'), 'p/2')
  })

  // Out of a Sleep: v0.23.0 took the address from the page that stayed.
  it('one part, whose address the page of another part has now: that page stays as it is, with it', async () => {
    const b = await prepared(2)
    const made = ok(await propose(b, cole.key, [create('n/new'), edit('p/1', 1)]))
    ok(await kit.undoChange(made.undo, cole.key))
    await byHand(b, { op: 'move', address: 'p/1', to: 'n/new', reason: 'Mine.' })
    const u = await w.db.one(
      `SELECT c.id, x.part FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id JOIN wiki_log l ON l.id = c.log_id
        JOIN pages p ON p.id = x.page_id WHERE c.brain_id = $1 AND l.kind = 'undo' AND p.status = 'retired'`,
      [b.id],
    )
    const wiki = await kit.whole(b)
    const e = refused(await undo(u?.id, { parts: [u?.part], overwrite: ['n/new'] }), 409, 'undo_conflict')
    assert.deepEqual(e.addresses, [{ address: 'n/new', heldBy: 'n/new' }])
    assert.deepEqual(await kit.whole(b), wiki)
    // With both, each has its own.
    ok(await undo(u?.id, { overwrite: ['n/new'] }))
    assert.deepEqual(
      (
        await w.db.query('SELECT address FROM pages WHERE brain_id = $1 AND status = $2 ORDER BY 1', [
          b.id,
          'current',
        ])
      ).map((p) => p.address),
      ['n/new', 'p/0', 'p/1'],
    )
  })

  it('undone by parts, what was said with the first is kept when nothing is said with the second', async () => {
    const b = await prepared(2)
    const made = ok(await propose(b, cole.key, [edit('p/0', 1), edit('p/1', 1)]))
    ok(await undo(made.undo, { parts: [0], comment: 'The price was right.' }))
    ok(await undo(made.undo, { parts: [1] }))
    const r = await w.db.one('SELECT state, comment FROM wiki_changes WHERE id = $1', [made.undo])
    assert.deepEqual(r, { state: 'undone', comment: 'The price was right.' })
  })

  it('a page that another supersedes since is told to have changed its state, though its state is the same', async () => {
    const b = await prepared(3)
    const by = (address: string) => ({ op: 'link', address, kind: 'supersedes', to: 'p/1', reason: 'So.' })
    const made = ok(await propose(b, cole.key, [by('p/0')]))
    await byHand(b, by('p/2'))
    const e = refused(await undo(made.undo, {}), 409, 'undo_conflict')
    const pages = e.pages as { address: string; differs: string[] }[]
    assert.ok(pages.find((p) => p.address === 'p/1')?.differs.includes('status'), JSON.stringify(pages))
  })

  it('the undo of a «supersedes», in a Sleep, is not undone by halves: neither page without the other', async () => {
    const b = await prepared(2)
    await kit.open(b, cole.key)
    const link = { op: 'link', address: 'p/0', kind: 'supersedes', to: 'p/1', reason: 'So.' }
    ok(await kit.undoChange(ok(await propose(b, cole.key, [link])).undo, cole.key))
    const u = await theUndo(b)
    for (const a of ['p/0', 'p/1'])
      refused(await undo(u.id, { parts: [u.part(a)] }), 400, 'missing_dependencies')
    ok(await undo(u.id, {}))
    const p = await w.db.one("SELECT status FROM pages WHERE brain_id = $1 AND address = 'p/1'", [b.id])
    assert.equal(p?.status, 'superseded')
  })

  it('the undo of a merge, in a Sleep: with an address that others took since, all of it is refused', async () => {
    const b = await prepared(3)
    const { sleep } = await kit.open(b, cole.key)
    const made = ok(await propose(b, cole.key, [merge('p/1', 'p/0')]))
    ok(await kit.undoChange(made.undo, cole.key))
    await kit.done(sleep.id, cole.key)
    await byHand(b, merge('p/2', 'p/0'))
    const e = refused(await undo((await theUndo(b)).id, { overwrite: ['p/0', 'p/1'] }), 409, 'undo_conflict')
    assert.deepEqual(e.addresses, [{ address: 'p/0', heldBy: 'p/2' }])
  })

  it('a page that linked to it before the undo, and not after, says nothing of it, though it was written since', async () => {
    const b = await prepared(4)
    const made = ok(
      await propose(b, cole.key, [
        { op: 'link', address: 'p/0', kind: 'related', to: 'p/1', reason: 'So.' },
        edit('p/1', 1),
        merge('p/2', 'p/3'),
      ]),
    )
    // The undo takes that link off, and then puts p/1 back, which had it still when the undo began.
    ok(await kit.undoChange(made.undo, cole.key))
    await byHand(b, edit('p/0', 3, 'By hand.'))
    const u = await theUndo(b)
    assert.ok(u.part('p/0') < u.part('p/1'))
    // v0.23.0 answered 200.
    ok(await undo(u.id, { parts: [u.part('p/1')] }))
    const page = await w.db.one("SELECT body FROM pages WHERE brain_id = $1 AND address = 'p/1'", [b.id])
    assert.equal(page?.body, 'More of p/1.')
  })
})
