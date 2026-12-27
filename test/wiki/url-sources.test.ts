// The sources of a page that are web addresses, whenever it is edited or an edit is undone: one that it no longer cites goes,
// one whose title changed says the new one, and what did not change is not written again (apply.ts, setSources).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, ok, entry, edit, cole } = kit

describe('the web addresses that a page cites', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const url = (name: string, title: string | null = name) => ({
    url: `https://example.com/${name}`,
    ...(title === null ? {} : { title }),
  })
  const cited = async (b: B) =>
    (
      await w.db.query(
        `SELECT coalesce(s.entry_id, substr(s.url, 21) || ' ' || coalesce(s.title, '-')) AS s
           FROM page_sources s JOIN pages p ON p.id = s.page_id WHERE p.brain_id = $1 ORDER BY s.url NULLS FIRST`,
        [b.id],
      )
    ).map((r) => r.s)
  const prepared = async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    return b
  }
  // By a key, so it can be undone from the log.
  const cites = async (b: B, revision: number, sources: Json[]) =>
    ok(await kit.propose(b, cole.key, [{ ...edit('p/0', revision), sources }])).undo

  it('one that it no longer cites goes, and comes back when that is undone; the rest stays', async () => {
    const b = await prepared()
    const e = await entry(b, cole.key, 'One')
    await cites(b, 1, [{ entryId: e }, url('a'), url('b')])
    assert.deepEqual(await cited(b), [e, 'a a', 'b b'])
    const undo = await cites(b, 2, [{ entryId: e }, url('b')])
    assert.deepEqual(await cited(b), [e, 'b b'])
    ok(await kit.undoChange(undo, cole.key))
    assert.deepEqual(await cited(b), [e, 'a a', 'b b'])
  })

  it('its title changes, appears and goes with the edit, and is as it was once undone', async () => {
    const b = await prepared()
    await cites(b, 1, [url('a', 'Good')])
    for (const [title, says] of [
      ['Bad', 'a Bad'],
      [null, 'a -'],
    ] as const) {
      const undo = await cites(b, await kit.revision(b, 'p/0'), [url('a', title)])
      assert.deepEqual(await cited(b), [says])
      ok(await kit.undoChange(undo, cole.key))
      assert.deepEqual(await cited(b), ['a Good'])
    }
  })
})
