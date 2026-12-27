// What the closing review of Sleep found with no test of its own (v0.25.0): text that a chain of undos brings back, an id that
// is only of the inside, and names in the messages that agents read.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hasHidden } from '../../src/core/invisible.ts'
import { nameInMessage } from '../../src/domain/wiki/labels.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, cole, cora, create, done, edit, ok, open, propose, undoSleep } = kit

describe('undoing a Sleep whose changes were undone and brought back', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('undone in it, restored in it, and the last change undone by a person: all goes, with nobody asked', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const first = ok(await propose(b, cole.key, [edit('p/0', 1, 'Slept.')])).undo
    ok(await kit.undoChange(first, cole.key))
    ok(await propose(b, cole.key, [edit('p/0', 3, 'Another.')]))
    ok(await propose(b, cole.key, [{ op: 'revert', address: 'p/0', toRevision: 2, reason: 'Better so.' }]))
    const last = ok(await propose(b, cole.key, [edit('p/0', 5, 'Last.')])).undo
    await done(sleep.id, cole.key)
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${last}/undo`, {}))
    const r = await undoSleep(sleep.id)
    const p = await w.db.one("SELECT body FROM pages WHERE brain_id = $1 AND address = 'p/0'", [b.id])
    assert.deepEqual([r.status, p?.body], [200, 'Text of p/0.'], r.text)
  })

  it('the page that another needs is told by its address, and never by its id: refused, and undone in part', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const link = { op: 'link', address: 'p/0', kind: 'related', to: 'n/a', reason: 'So.' }
    const c = ok(await propose(b, cole.key, [create('n/a'), link])).undo
    ok(await kit.undoChange(c, cole.key))
    const u = await w.db.one(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
      [sleep.id],
    )
    await done(sleep.id, cole.key)
    // A person brings it back, and writes over the page that links: the other stays with it.
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${u?.id}/undo`, {}))
    await kit.byHand(b, edit('p/0', await kit.revision(b, 'p/0'), 'By hand.'))
    const no = await undoSleep(sleep.id)
    assert.equal(no.status, 409, no.text)
    const some = ok(await undoSleep(sleep.id, { partial: true })) as { undone: Json[]; notUndone: Json[] }
    const links = await w.db.query('SELECT 1 FROM page_links WHERE brain_id = $1', [b.id])
    assert.deepEqual([some.undone, links.length], [[], 1])
    const said = [(no.body.error as unknown as { notUndone: Json[] }).notUndone, some.notUndone]
    for (const x of said)
      assert.deepEqual(
        x.map(({ address, why, other }) => [address, why, other]).sort(),
        [
          ['n/a', 'linked', 'p/0'],
          ['p/0', 'changed', undefined],
        ],
        JSON.stringify(x),
      )
    assert.doesNotMatch(JSON.stringify([no.body, some]), /otherId|"pag_/)
  })
})

it('a name in a message: what ends its line, or hides or turns what comes after, is a space', () => {
  assert.equal(nameInMessage('a\u202eb\u0085c\u2066d\u200fe'), '"a b c d e"')
  for (const c of '\t\n\r\u00ad\u061c\u115f\u180e\u200b\u200c\u200e\u2028\u2060\u2800\u3164\ufeff\u{e0041}\u{1d159}') {
    const said = nameInMessage(`ci${c}key`)
    assert.equal(said, '"ci key"', c.codePointAt(0)?.toString(16))
    assert.equal(hasHidden(said), false)
  }
  // What a normal name needs stays.
  for (const name of ['Ana \u{1f469}\u200d\u{1f4bb}', 'عل\u06cc\u200cرضا', 'Zoë, 李小龍'])
    assert.equal(nameInMessage(name), JSON.stringify(name))
})
