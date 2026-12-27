// The update that writes down what was undone (migration 0060; spec rsc-brain-memory-candidates, CA-A28), on a brain with
// undone changes: it finds the same as the product writes when it undoes and when it brings back. Of the uses of before nobody knows when they
// were, so after an undo they do not count. A second time there is nothing to do.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, candidateKit } from '../memory/candidate-kit.ts'

const kit = candidateKit()
const { brain, save, uses, candidates, page, propose, byHand, undo, evidenceOf } = kit

describe('the update to 0060: the sources of what was undone', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w.close())

  // As the version before left it, and the update.
  const upgrade = async () => {
    await w.db.query('DROP TABLE undone_sources')
    await w.db.query('ALTER TABLE evidence_guards DROP COLUMN used_at')
    await w.db.query('ALTER TABLE entries DROP COLUMN undone_at')
    await w.db.query("DELETE FROM schema_migrations WHERE id = '0060_undone_sources'")
    assert.deepEqual(await migrate(w.db), ['0060_undone_sources'])
  }
  // The marks of a brain, with the last date each entry holds.
  const marksOf = (b: B) =>
    w.db.query(
      `SELECT u.entry_id, u.change_id, u.part, u.page_id, u.at, e.undone_at
         FROM entries e LEFT JOIN undone_sources u ON u.entry_id = e.id
        WHERE e.brain_id = $1 AND (u.at IS NOT NULL OR e.undone_at IS NOT NULL) ORDER BY 1, 2, 3`,
      [b.id],
    )
  const undoOf = async (change: string) =>
    String(
      (
        await w.db.one(
          `SELECT y.change_id AS id FROM wiki_change_parts x JOIN wiki_change_parts y
             ON y.page_id = x.page_id AND y.revision_after = x.undo_revision WHERE x.change_id = $1`,
          [change],
        )
      )?.id,
    )
  const status = (b: B, address: string, to: string) =>
    byHand(b, { op: 'status', address, status: to, reason: 'So.' })

  it('those undone by a person or a key are written down; not a merge, nor what its page cites again, nor what was purged', async () => {
    const b = await brain()
    const id: Record<string, string> = {}
    for (const t of ['person', 'key', 'merged', 'back', 'purged', 'applied']) id[t] = await save(b, `Of ${t}`)
    const of = (t: string) => id[t] as string
    for (const t of ['person', 'key', 'back']) {
      await w.db.query('UPDATE entries SET ev_for = 9 WHERE id = $1', [of(t)])
      await uses(b, of(t), 3, { sameDay: true })
    }
    for (const a of ['has', 'into']) await byHand(b, page(a, []))
    const c = await propose(b, [page('one', [of('person')]), page('two', [of('person'), of('purged')])])
    const k = await propose(b, [page('three', [of('key')])])
    const back = await propose(b, [
      {
        op: 'edit',
        address: 'has',
        baseRevision: 1,
        body: 'New.',
        sources: [{ entryId: of('back') }],
        reason: 'New.',
      },
    ])
    await propose(b, [page('from', [of('merged')]), page('stays', [of('applied')])])
    const m = await propose(b, [
      { op: 'merge', address: 'into', from: 'from', baseRevision: 1, body: 'Both.', reason: 'The same.' },
    ])
    await undo(m.undo)
    await undo(c.undo)
    for (const x of [k, back]) await undo(x.undo, {}, b.writer)
    await byHand(b, {
      op: 'edit',
      address: 'has',
      baseRevision: 3,
      body: 'Again.',
      sources: [{ entryId: of('back') }],
      reason: 'It was right.',
    })
    const admin = await w.person('Ada', { isAdmin: true })
    const gone = await w.call(admin.key, 'POST', `/v1/entries/${of('purged')}/purge`, { reason: 'Private.' })
    assert.equal(gone.status, 200, gone.text)
    const rows = () => marksOf(b)
    const was = await rows()
    assert.deepEqual([...new Set(was.map((r) => r.entry_id))].sort(), [of('person'), of('key')].sort())
    assert.equal(was.length, 3)

    await upgrade()
    assert.deepEqual(await rows(), was)
    assert.deepEqual(await candidates(b), [])
    assert.deepEqual(await migrate(w.db), [])
    await uses(b, of('key'), 3)
    assert.deepEqual(await candidates(b), [of('key')])
  })
  it('what a curator wrote again by hand at that address is brought back, and what an agent wrote again is not', async () => {
    const b = await brain()
    const id: Record<string, string> = {}
    for (const t of ['hand', 'handGone', 'agent', 'agentEdited', 'twoPages', 'twice', 'retired'])
      id[t] = await save(b, `Of ${t}`)
    const of = (t: string) => id[t] as string
    for (const t of ['hand', 'handGone', 'agent', 'agentEdited'])
      await undo((await propose(b, [page(t.toLowerCase(), [of(t)])])).undo)
    await byHand(b, page('hand', [of('hand')]))
    await byHand(b, page('handgone', [of('handGone')]))
    await status(b, 'handgone', 'retired')
    await propose(b, [page('agent', [of('agent')]), page('agentedited', [of('agentEdited')])])
    // A curator who writes on it, with the source an agent had put again, does not bring it back.
    await byHand(b, {
      op: 'edit',
      address: 'agentedited',
      baseRevision: 1,
      body: 'Better.',
      sources: [{ entryId: of('agentEdited') }],
      reason: 'Better.',
    })
    // One page of two brings back the change; one change of two, that one.
    const both = await propose(b, [page('two-a', [of('twoPages')]), page('two-b', [of('twoPages')])])
    await undo(both.undo)
    await byHand(b, page('two-a', [of('twoPages')]))
    for (const a of ['one', 'other']) await undo((await propose(b, [page(a, [of('twice')])])).undo)
    await byHand(b, page('one', [of('twice')]))
    // A change that stands, whose page a curator retired: nobody undid it.
    await propose(b, [page('retired', [of('retired')])])
    await status(b, 'retired', 'retired')
    const was = await marksOf(b)
    assert.deepEqual(was.map((r) => r.entry_id).sort(), [of('agent'), of('agentEdited'), of('twice')].sort())
    await upgrade()
    assert.deepEqual(await marksOf(b), was)
  })

  it('a curator who writes there without the source, or had cited it before, brings nothing back; who puts the page back does', async () => {
    const b = await brain()
    const edit = (address: string, baseRevision: number, sources: string[]) => ({
      op: 'edit',
      address,
      baseRevision,
      body: `Written at ${baseRevision}.`,
      sources: sources.map((entryId) => ({ entryId })),
      reason: 'New.',
    })
    const undone = async (address: string, base: number, id: string) =>
      undo((await propose(b, [edit(address, base, [id])])).undo)
    const [without, putBack, before, twice] = [
      await save(b, 'Written without'),
      await save(b, 'Put back'),
      await save(b, 'Cited before'),
      await save(b, 'Undone twice'),
    ]
    await byHand(b, page('without', []))
    await undone('without', 1, without)
    await byHand(b, edit('without', 3, []))
    // An agent puts it again, and a curator retires the page and puts it back: by their hand, it cites it.
    await byHand(b, page('put-back', []))
    await undone('put-back', 1, putBack)
    await propose(b, [edit('put-back', 3, [putBack])])
    await status(b, 'put-back', 'retired')
    await status(b, 'put-back', 'current')
    // A curator had it as a source, and took it out, before any of it.
    await byHand(b, page('before', [before]))
    w.advance(60_000)
    await byHand(b, edit('before', 1, []))
    w.advance(60_000)
    await undone('before', 2, before)
    for (const a of ['first', 'last']) {
      await undo((await propose(b, [page(a, [twice])])).undo)
      w.advance(60_000)
    }
    const was = await marksOf(b)
    assert.deepEqual(was.map((r) => r.entry_id).sort(), [without, before, twice, twice].sort())
    const dates = was.filter((r) => r.entry_id === twice)
    const last = Math.max(...dates.map((r) => (r.at as Date).getTime()))
    assert.notEqual(String(dates[0]?.at), String(dates[1]?.at))
    await upgrade()
    assert.deepEqual(await marksOf(b), was)
    for (const r of (await marksOf(b)).filter((x) => x.entry_id === twice))
      assert.equal((r.undone_at as Date).getTime(), last)
  })

  it('of a change undone by parts, what a curator wrote brings back what was undone by then, there, and nothing else', async () => {
    const b = await brain()
    // One page is undone and written again by hand, and then the other is undone.
    const later = await save(b, 'Undone later')
    const c = await propose(b, [page('pa', [later]), page('pb', [later])])
    await undo(c.undo, { parts: [0] })
    await byHand(b, page('pa', [later]))
    w.advance(60_000)
    await undo(c.undo, { parts: [1] })
    // One is undone; in the other a curator takes the source out and puts it again, and then that one is undone too.
    const there = await save(b, 'Written there')
    await byHand(b, page('pc', []))
    const edit = (baseRevision: number, sources: string[]) => ({
      op: 'edit',
      address: 'pc',
      baseRevision,
      body: `Written at ${baseRevision}.`,
      sources: sources.map((entryId) => ({ entryId })),
      reason: 'New.',
    })
    const d = await propose(b, [edit(1, [there]), page('pd', [there])])
    await undo(d.undo, { parts: [1] })
    await byHand(b, edit(2, []))
    await byHand(b, edit(3, [there]))
    w.advance(60_000)
    await undo(d.undo, { parts: [0], overwrite: ['pc'] })
    const was = await marksOf(b)
    assert.deepEqual(
      was.map((r) => [r.entry_id, r.part]).sort(),
      [
        [later, 1],
        [there, 0],
        [there, 1],
      ].sort(),
    )
    await upgrade()
    assert.deepEqual(await marksOf(b), was)
  })

  it('an undo that a key undid before the update is as if it had not been, and undoing that marks its sources', async () => {
    const b = await brain()
    const chain = async (a: string) => {
      const id = await save(b, `Chain ${a}`)
      const c = await propose(b, [page(a, [id])])
      await undo(c.undo, {}, b.writer)
      const back = await undoOf(c.undo)
      await undo(back, {}, b.writer)
      return { id, back: await undoOf(back) }
    }
    const [person, key, before] = [await chain('ca'), await chain('cb'), await chain('cc')]
    await undo(before.back, {}, b.writer)
    const was = await marksOf(b)
    assert.deepEqual(
      was.map((r) => [r.entry_id, r.change_id]),
      [[before.id, before.back]],
    )
    // Until 0.22.0 an undo had no source as added.
    const added = () =>
      w.db.query(
        `SELECT p.change_id, p.sources_added FROM wiki_change_parts p JOIN wiki_changes c ON c.id = p.change_id
           JOIN wiki_log l ON l.id = c.log_id WHERE c.brain_id = $1 AND l.kind = 'undo' ORDER BY 1`,
        [b.id],
      )
    const now = await added()
    await w.db.query("UPDATE wiki_change_parts SET sources_added = '[]' WHERE change_id = ANY($1::text[])", [
      now.map((r) => r.change_id),
    ])
    await upgrade()
    assert.deepEqual(await added(), now)
    assert.deepEqual(await marksOf(b), was)
    await undo(person.back)
    await undo(key.back, {}, b.writer)
    assert.deepEqual(
      (await marksOf(b)).map((r) => r.entry_id),
      [person.id, key.id, before.id].sort(),
    )
    assert.deepEqual(
      (await evidenceOf(b, person.id)).facts,
      [],
      'the undo of an undo says nothing of the sources',
    )
  })
})
