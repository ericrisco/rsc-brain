// The update that writes down what was undone (migration 0060; spec rsc-brain-memory-candidates, CA-A28), on a brain with
// undone changes: it finds the same as the product writes when it undoes. Of the uses of before nobody knows when they
// were, so after an undo they do not count. A second time there is nothing to do.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { candidateKit } from '../memory/candidate-kit.ts'

const kit = candidateKit()
const { brain, save, uses, candidates, page, propose, byHand, undo } = kit

describe('the update to 0060: the sources of what was undone', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w.close())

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
    const rows = () =>
      w.db.query(
        'SELECT brain_id, entry_id, change_id, part, page_id, at FROM undone_sources ORDER BY change_id, part',
      )
    const was = await rows()
    assert.deepEqual([...new Set(was.map((r) => r.entry_id))].sort(), [of('person'), of('key')].sort())
    assert.equal(was.length, 3)

    // As the version before left it.
    await w.db.query('DROP TABLE undone_sources')
    await w.db.query('ALTER TABLE evidence_guards DROP COLUMN used_at')
    await w.db.query("DELETE FROM schema_migrations WHERE id = '0060_undone_sources'")
    assert.deepEqual(await migrate(w.db), ['0060_undone_sources'])
    assert.deepEqual(await rows(), was)
    assert.deepEqual(await candidates(b), [])
    assert.deepEqual(await migrate(w.db), [])
    await uses(b, of('key'), 3)
    assert.deepEqual(await candidates(b), [of('key')])
  })
})
