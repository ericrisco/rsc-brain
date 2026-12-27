// What a curator sees of a Sleep (spec rsc-brain-sleep, S15): when it was, who did it, what it changed, which part of that was
// undone, what waits and what it leaves for a person. The same is told in how Sleep is, in Memory use and in the log of the
// wiki. Who does not curate the brain is told nothing of it (S12).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { ROUTES } from '../../src/http/app.ts'
import { openapi } from '../../src/http/openapi.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { validate } from '../web/fixture/schema.ts'
import { type B, HOUR, type Sleep, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, refused, propose, edit, entry, relate, undoSleep, cole, cora, fab, rita } = kit

type Told = Sleep & {
  undoneAt: string | null
  undoneBy: { id: string; name: string } | null
  summary: string | null
  changes: number
  changedPages: { address: string; title: string; undone: boolean }[]
  joined: number
  separated: number
  waiting: string[]
  undoable: boolean
}
type Line = { summary: string; kind: string; sleep: string | null; undoable: boolean; own: boolean }
type Log = { items: Line[]; sleeps: Record<string, Told> }

describe('what is told of a Sleep (S15)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const last = async (b: B) =>
    ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/sleep`)).last as Told | null
  const log = async (b: B, key?: string, q = '') => {
    const path = `/v1/brains/${b.slug}/wiki/log${q}`
    return ok(await (key ? w.call(key, 'GET', path) : w.callWeb(cora.web, 'GET', path))) as unknown as Log
  }
  const memory = async (b: B) => ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/memory/health`))
  const namedOf = (x: Record<string, unknown>) =>
    (x.notUndone as { address: string; why: string; editedBy?: string }[]).map((p) => [
      p.address,
      p.why,
      p.editedBy,
    ])
  const undoneOf = (t: Told | null) => t?.changedPages.map((p) => [p.address, p.undone])

  // Three pages in two changes, two entries that were the same, and a page that waits for a person.
  const slept = async () => {
    const b = await brain()
    await kit.pages(b, 4)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/3`, { protected: true }))
    const [one, two] = [await entry(b, cole.key, 'One'), await entry(b, cole.key, 'Same')]
    const { sleep } = await open(b, cole.key)
    const first = ok(await propose(b, cole.key, [edit('p/0', 1), edit('p/1', 1)])) as { undo: string }
    ok(await propose(b, cole.key, [edit('p/2', 1)]))
    const held = ok(await propose(b, cole.key, [edit('p/3', 1)])) as { proposal: { id: string } }
    ok(await relate(b, cole.key, one, two))
    return { b, sleep, first: first.undo, held: held.proposal.id }
  }

  it('none yet: nothing; while one goes on, it is not the last; closed, all of it', async () => {
    const { b, sleep, held } = await slept()
    assert.equal(await last(b), null)
    assert.equal((await memory(b)).sleep, null)
    await done(sleep.id, cole.key, { summary: 'Tidied three pages.', left: 'Is p/3 still so?' })
    const t = (await last(b)) as Told
    assert.deepEqual(
      [t.id, t.state, t.by.name, t.summary, t.left, t.changes, t.joined, t.separated, t.waiting, t.undoable],
      [sleep.id, 'closed', 'Cole', 'Tidied three pages.', 'Is p/3 still so?', 2, 1, 0, [held], true],
    )
    assert.deepEqual([t.undoneAt, t.undoneBy], [null, null])
    assert.deepEqual(t.changedPages, [
      { address: 'p/0', title: 'Page p/0', undone: false },
      { address: 'p/1', title: 'Page p/1', undone: false },
      { address: 'p/2', title: 'Page p/2', undone: false },
    ])
    const m = await memory(b)
    assert.deepEqual([m.sleep, m.availableFrom], [t, {}])
    assert.deepEqual((await log(b)).sleeps, { [sleep.id]: t })
  })

  it('a change undone by hand, and then all of it: which pages are as before, by whom and when, and there is nothing left to undo', async () => {
    const { b, sleep, first } = await slept()
    await done(sleep.id, cole.key)
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${first}/undo`, {}))
    let t = await last(b)
    assert.deepEqual(undoneOf(t), [
      ['p/0', true],
      ['p/1', true],
      ['p/2', false],
    ])
    assert.deepEqual([t?.undoneAt, t?.undoable], [null, true])
    w.advance(HOUR)
    ok(await undoSleep(sleep.id))
    t = await last(b)
    assert.deepEqual(
      undoneOf(t)?.map((x) => x[1]),
      [true, true, true],
    )
    assert.deepEqual(
      [t?.undoneAt, t?.undoneBy, t?.separated, t?.undoable],
      [w.clock().toISOString(), { id: cora.id, name: 'Cora' }, 1, false],
    )
  })

  it('what it undid itself is as before, and what it brought back is not', async () => {
    const b = await brain()
    await kit.pages(b, 2)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const change = ok(await propose(b, cole.key, [edit('p/0', 1)])).undo
    ok(await kit.undoChange(change, cole.key))
    let t = (await log(b)).sleeps[sleep.id] as Told
    assert.deepEqual([undoneOf(t), t.undoable, t.changes], [[['p/0', true]], false, 2])
    // Though a purge took the note that says what it undid.
    await w.db.tx(async (db) => {
      await db.query("SELECT set_config('rsc.purge', 'on', true)")
      await db.query(
        "UPDATE page_revisions r SET note = NULL FROM pages p WHERE p.id = r.page_id AND p.brain_id = $1 AND r.kind = 'undo'",
        [b.id],
      )
    })
    const { items, sleeps } = await log(b)
    assert.deepEqual(undoneOf(sleeps[sleep.id] as Told), [['p/0', true]])
    // Both are changes of its own, as many as it is told to have made.
    assert.deepEqual(
      items
        .filter((l) => l.sleep === sleep.id && l.own)
        .map((l) => l.kind)
        .sort(),
      ['proposal', 'undo'],
    )
    const undo = await w.db.one(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
      [sleep.id],
    )
    ok(await kit.undoChange(undo?.id, cole.key))
    t = (await log(b)).sleeps[sleep.id] as Told
    assert.deepEqual([undoneOf(t), t.undoable], [[['p/0', false]], true])
  })

  it('one undone whole that had undone part of a change of its own is told as undone, with nothing left to undo', async () => {
    const b = await brain()
    await kit.pages(b, 2)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const first = ok(await propose(b, cole.key, [edit('p/0', 1), edit('p/1', 1)])).undo
    ok(await propose(b, cole.key, [edit('p/0', 2, 'Over it.')]))
    // Over its later change, so all of it is undone one after the other, with that undo and what it had undone.
    ok(await kit.undoChange(first, cole.key, { parts: [0], overwrite: ['p/0'] }))
    await done(sleep.id, cole.key)
    assert.equal((await last(b))?.undoable, true)
    ok(await undoSleep(sleep.id))
    const t = await last(b)
    assert.deepEqual(undoneOf(t), [
      ['p/0', true],
      ['p/1', true],
    ])
    assert.equal(t?.undoable, false)
    assert.deepEqual(ok(await undoSleep(sleep.id)), { alreadyUndone: true })
  })

  it('what somebody brought back is there; written over since, it is there still, and is undone when they say so', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    ok(await kit.undoChange(ok(await propose(b, cole.key, [edit('p/0', 1)])).undo, cole.key))
    await done(sleep.id, cole.key)
    const [, undo] = await w.db.query(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order',
      [sleep.id],
    )
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undo?.id}/undo`, {}))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], true])
    await kit.byHand(b, edit('p/0', 4, 'By hand, over it.'))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], true])
    const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
    assert.deepEqual(namedOf(e), [['p/0', 'changed', 'Cora']])
    ok(await undoSleep(sleep.id, { overwrite: ['p/0'] }))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
    assert.deepEqual(ok(await undoSleep(sleep.id)), { alreadyUndone: true })
  })

  // The panel, the card of the log, the answer of the undo and alreadyUndone, of one page that is there again.
  for (const [who, later] of [
    ['a person', false],
    ['a person', true],
    ['the agent, in its Sleep', false],
    ['the agent, in its Sleep', true],
    ['the agent, after it', false],
  ] as const)
    it(`undone, and restored from its history by ${who}${later ? ', and written over' : ''}: told as there, and undone when they say so`, async () => {
      const b = await brain()
      await kit.pages(b, 3)
      await kit.letWrite(b, cole.key)
      const { sleep } = await open(b, cole.key)
      const first = ok(await propose(b, cole.key, [edit('p/0', 1, 'Slept.')])).undo
      ok(await propose(b, cole.key, [edit('p/1', 1)]))
      const its = who.endsWith('in its Sleep')
      const restore = { op: 'revert', address: 'p/0', toRevision: 2, reason: 'Better so.' }
      if (its) {
        ok(await kit.undoChange(first, cole.key))
        ok(await propose(b, cole.key, [restore]))
      }
      await done(sleep.id, cole.key)
      w.advance(1000)
      if (!its) {
        ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${first}/undo`, {}))
        assert.deepEqual(undoneOf(await last(b)), [
          ['p/0', true],
          ['p/1', false],
        ])
        if (who === 'a person') await kit.byHand(b, restore)
        else ok(await propose(b, cole.key, [restore]))
      }
      if (later) await kit.byHand(b, edit('p/0', 4, 'Slept, and more.'))
      const now = async () => {
        const [t, l] = [await last(b), (await log(b)).sleeps[sleep.id] as Told]
        assert.deepEqual([undoneOf(l), l.undoable], [undoneOf(t), t?.undoable])
        return [t?.changedPages.map((p) => p.undone), t?.undoable]
      }
      assert.deepEqual(await now(), [[false, false], true])
      const changed = !its || later
      if (changed) {
        const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
        const by = who === 'the agent, after it' ? 'Cole' : 'Cora'
        assert.deepEqual(namedOf(e), [['p/0', 'changed', by]])
        const out = ok(await undoSleep(sleep.id, { partial: true }))
        assert.deepEqual(namedOf(out), [['p/0', 'changed', by]])
        assert.deepEqual(await now(), [[false, true], true])
        // Asked again, it says it again: there is something to undo.
        assert.deepEqual(namedOf(ok(await undoSleep(sleep.id, { partial: true }))), [['p/0', 'changed', by]])
      }
      ok(await undoSleep(sleep.id, changed ? { overwrite: ['p/0'] } : {}))
      const page = await w.db.one("SELECT body FROM pages WHERE brain_id = $1 AND address = 'p/0'", [b.id])
      assert.equal(page?.body, 'Text of p/0.')
      assert.deepEqual(await now(), [[true, true], false])
      assert.deepEqual(ok(await undoSleep(sleep.id)), { alreadyUndone: true })
    })

  // Restoring a revision puts its text back, and no state, address nor link of others.
  it('what it did besides the text, brought back by undoing its undo, is there though an older text was restored over it', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const retire = { op: 'status', address: 'p/0', status: 'stale', reason: 'So.' }
    const change = ok(await propose(b, cole.key, [retire])).undo
    ok(await kit.undoChange(change, cole.key))
    const undo = await w.db.one(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
      [sleep.id],
    )
    ok(await kit.undoChange(undo?.id, cole.key))
    await done(sleep.id, cole.key)
    await kit.byHand(b, { op: 'revert', address: 'p/0', toRevision: 3, reason: 'As it was.' })
    const status = async () =>
      (await w.db.one("SELECT status FROM pages WHERE brain_id = $1 AND address = 'p/0'", [b.id]))?.status
    assert.equal(await status(), 'stale')
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], true])
    const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
    assert.deepEqual(namedOf(e), [['p/0', 'changed', 'Cora']])
    ok(await undoSleep(sleep.id, { overwrite: ['p/0'] }))
    assert.equal(await status(), 'current')
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
    assert.deepEqual(ok(await undoSleep(sleep.id)), { alreadyUndone: true })
  })

  it('brought back by its own undo, taken away by another key and brought back again, written over each time: told as it is', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    await kit.letWrite(b, fab.key)
    const { sleep } = await open(b, cole.key)
    const undoLast = async (key: string) => {
      const c = await w.db.one(
        `SELECT c.id FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id WHERE c.brain_id = $1
          ORDER BY x.revision_after DESC LIMIT 1`,
        [b.id],
      )
      ok(await kit.undoChange(c?.id, key, { overwrite: ['p/0'] }))
    }
    ok(await propose(b, cole.key, [edit('p/0', 1, 'Slept.')]))
    await undoLast(cole.key)
    await undoLast(cole.key)
    await done(sleep.id, cole.key)
    await undoLast(fab.key)
    await kit.byHand(b, edit('p/0', 5, 'By hand, over what was before.'))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
    assert.deepEqual(ok(await undoSleep(sleep.id, { overwrite: ['p/0'] })), { alreadyUndone: true })
    await undoLast(fab.key)
    // Nothing that undid what the Sleep did stands now, whatever is written over it.
    await kit.byHand(b, edit('p/0', 7, 'By hand, over the Sleep.'))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], true])
    const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
    assert.deepEqual(namedOf(e), [['p/0', 'changed', 'Cora']])
    ok(await undoSleep(sleep.id, { overwrite: ['p/0'] }))
    const page = await w.db.one("SELECT body FROM pages WHERE brain_id = $1 AND address = 'p/0'", [b.id])
    assert.equal(page?.body, 'Text of p/0.')
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
  })

  it('a page that stays, for its text before the last change of the Sleep was purged, is not offered for the one before', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1, 'Of Zoe.')]))
    ok(await propose(b, cole.key, [edit('p/0', 2, 'Second.')]))
    await done(sleep.id, cole.key)
    const boss = await w.web((await w.person('Lea', { isAdmin: true })).id)
    const purge = { address: 'p/0', revisions: [2], text: ['Of Zoe'], reason: 'Private.' }
    ok(await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge))
    const out = ok(await undoSleep(sleep.id, { partial: true, overwrite: ['p/0'] }))
    assert.deepEqual([out.undone, namedOf(out)], [[], [['p/0', 'purged', undefined]]])
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], false])
  })

  it('and one that the Sleep itself brought back may be undone, though it was written over since', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    ok(await kit.undoChange(ok(await propose(b, cole.key, [edit('p/0', 1)])).undo, cole.key))
    const undo = await w.db.one(
      'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
      [sleep.id],
    )
    ok(await kit.undoChange(undo?.id, cole.key))
    await done(sleep.id, cole.key)
    await kit.byHand(b, edit('p/0', 4, 'By hand, over it.'))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', false]], true])
    ok(await undoSleep(sleep.id, { overwrite: ['p/0'] }))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
  })

  it('a page whose text before the Sleep was purged once undone shows that of the Sleep, and is not told as before it', async () => {
    const boss = await w.web((await w.person('Bea', { isAdmin: true })).id)
    // Only the revision that the undo made, or with it the one it put back too, which cannot be put back again.
    for (const [text, undoable] of [
      ['Because of Zoe', true],
      ['Text of p/0', false],
    ] as const) {
      const b = await brain()
      await kit.pages(b, 1)
      await kit.letWrite(b, cole.key)
      const { sleep } = await open(b, cole.key)
      ok(await propose(b, cole.key, [edit('p/0', 1), kit.create('n/a')]))
      await done(sleep.id, cole.key)
      ok(await undoSleep(sleep.id, { comment: 'Because of Zoe.' }))
      assert.equal(
        (await last(b))?.changedPages.every((p) => p.undone),
        true,
      )
      for (const address of ['p/0', 'n/a'])
        ok(
          await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
            address,
            revisions: [address === 'p/0' ? 3 : 2],
            text: [address === 'p/0' ? text : 'n/a.'],
            reason: 'Private.',
          }),
        )
      const page = await w.db.one("SELECT body FROM pages WHERE brain_id = $1 AND address = 'p/0'", [b.id])
      assert.equal(page?.body, 'More of p/0.')
      const t = await last(b)
      // The page that it made is no more, whatever is left of its text.
      assert.deepEqual(
        [undoneOf(t), t?.undoable],
        [
          [
            ['p/0', false],
            ['n/a', true],
          ],
          undoable,
        ],
        text,
      )
    }
  })

  it('a page undone, and left by a purge with no text at all, has nothing of the Sleep', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1, 'Text of p/0, and more.')]))
    await done(sleep.id, cole.key)
    ok(await undoSleep(sleep.id))
    const boss = await w.web((await w.person('Ida', { isAdmin: true })).id)
    const purge = { address: 'p/0', revisions: [1, 2, 3], text: ['Text of p/0'], reason: 'Private.' }
    ok(await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge))
    assert.deepEqual([undoneOf(await last(b)), (await last(b))?.undoable], [[['p/0', true]], false])
  })

  it('one that changed nothing has nothing to undo; the text of one that was purged is not told, nor is it offered', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    await done(sleep.id, cole.key, { summary: 'Nothing to do.' })
    const t = (await last(b)) as Told
    assert.deepEqual([t.changedPages, t.changes, t.undoable, t.summary], [[], 0, false, 'Nothing to do.'])
    const summary = await w.db.one("SELECT id FROM entries WHERE session_id = $1 AND type = 'summary'", [
      sleep.session,
    ])
    const boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${summary?.id}/purge`, { reason: 'Private.' }))
    assert.deepEqual([(await last(b))?.summary, (await last(b))?.left], [null, null])

    // Nor is what cannot go back offered: the only page it changed, whose text before was purged.
    const c = await brain()
    await kit.pages(c, 1)
    const other = (await open(c, cole.key)).sleep
    ok(await propose(c, cole.key, [edit('p/0', 1)]))
    await done(other.id, cole.key)
    assert.equal((await last(c))?.undoable, true)
    const purge = { address: 'p/0', revision: 1, text: ['Text of p/0'], reason: 'Private.' }
    ok(await w.callWeb(boss, 'POST', `/v1/brains/${c.slug}/wiki/purge`, purge))
    assert.equal((await last(c))?.undoable, false)
  })

  it('one that only joined two entries has that to undo', async () => {
    const b = await brain()
    const [one, two] = [await entry(b, cole.key, 'One'), await entry(b, cole.key, 'Same')]
    const { sleep } = await open(b, cole.key)
    ok(await relate(b, cole.key, one, two))
    await done(sleep.id, cole.key)
    let t = await last(b)
    assert.deepEqual([t?.changes, t?.joined, t?.undoable], [0, 1, true])
    ok(await undoSleep(sleep.id))
    t = await last(b)
    assert.deepEqual([t?.separated, t?.undoable], [1, false])
  })

  it('of two Sleeps the last is told; one that only made a page has that to undo', async () => {
    const b = await brain()
    await kit.letWrite(b, cole.key)
    const one = (await open(b, cole.key)).sleep
    await done(one.id, cole.key)
    w.advance(HOUR)
    const two = (await open(b, cole.key)).sleep
    ok(await kit.write(b, cole.key, [kit.create('n/a')]))
    await done(two.id, cole.key)
    const t = await last(b)
    assert.deepEqual([t?.id, undoneOf(t), t?.undoable], [two.id, [['n/a', false]], true])
  })

  it('of what it said of entries, those it joined are told, and one that a person confirmed since is not offered', async () => {
    const b = await brain()
    const e: string[] = []
    for (let i = 0; i < 4; i++) e.push(await entry(b, cole.key, `Lamp ${i}`))
    const { sleep } = await open(b, cole.key)
    ok(await relate(b, cole.key, e[0] as string, e[1] as string))
    ok(await relate(b, cole.key, e[2] as string, e[3] as string, { kind: 'contradicts' }))
    await done(sleep.id, cole.key)
    let t = await last(b)
    assert.deepEqual([t?.joined, t?.separated, t?.undoable], [1, 0, true])
    await w.db.query("UPDATE relations SET decided_at = $2 WHERE sleep_id = $1 AND kind = 'supersedes'", [
      sleep.id,
      w.clock(),
    ])
    t = await last(b)
    assert.deepEqual([t?.joined, t?.undoable], [1, false])
  })

  it('once its summary is purged, no other entry of the Sleep is told in its place', async () => {
    const b = await brain()
    const { sleep } = await open(b, cole.key)
    await entry(b, cole.key, 'Said in it', { session: sleep.session })
    await done(sleep.id, cole.key)
    const its = await w.db.query('SELECT id, type FROM entries WHERE session_id = $1 ORDER BY type', [
      sleep.session,
    ])
    assert.deepEqual(
      its.map((x) => x.type),
      ['learning', 'summary'],
    )
    const boss = await w.web((await w.person('Eve', { isAdmin: true })).id)
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${its[1]?.id}/purge`, { reason: 'Private.' }))
    assert.equal((await last(b))?.summary, null)
  })

  it('its answers are as the description of the API says, before and after undoing it', async () => {
    const doc = openapi(ROUTES, 'http://localhost')
    const { b, sleep } = await slept()
    await done(sleep.id, cole.key, { left: 'One.' })
    const asDescribed = async () => {
      for (const path of ['sleep', 'wiki/log']) {
        const r = await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/${path}`)
        assert.deepEqual(validate(doc, 'GET', `/v1/brains/${b.slug}/${path}`, r.status, r.body), [], path)
      }
    }
    await asDescribed()
    const undo = `/v1/sleeps/${sleep.id}/undo`
    const r = await w.callWeb(cora.web, 'POST', undo, {})
    assert.deepEqual(validate(doc, 'POST', undo, r.status, r.body), [])
    await asDescribed()
  })

  it('one that somebody is doing is told as open in the log; once nobody can go on with it, as half done', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, [edit('p/0', 1)]))
    const told = async () => (await log(b)).sleeps[sleep.id] as Told
    assert.deepEqual([(await told()).state, (await told()).undoable, await last(b)], ['open', true, null])
    w.advance(2 * HOUR)
    assert.deepEqual([(await told()).state, (await last(b))?.state], ['left', 'left'])
    // So with a key that was revoked, before its hours are over.
    const c = await brain()
    await kit.pages(c, 1)
    const other = await open(c, cole.key)
    ok(await propose(c, cole.key, [edit('p/0', 1)]))
    await w.member(c.slug, cole.id, 'reader')
    assert.equal(((await log(c)).sleeps[other.sleep.id] as Told).state, 'left')
  })

  it('one left half done is the last there was, with what it changed', async () => {
    const { b, sleep } = await slept()
    w.advance(3 * HOUR)
    const t = await last(b)
    assert.deepEqual([t?.id, t?.summary, t?.changes, t?.undoable], [sleep.id, null, 2, true])
  })

  it('in the log each change says which Sleep it is of, and what undoes it in the web too; what others do is of none', async () => {
    const { b, sleep, first } = await slept()
    ok(await propose(b, fab.key, [kit.create('p/9')]))
    await done(sleep.id, cole.key)
    w.advance(1000)
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${first}/undo`, {}))
    const { items, sleeps } = await log(b)
    assert.deepEqual(
      items.filter((l) => l.sleep !== null).map((l) => [l.kind, l.sleep, l.own]),
      [
        ['undo', sleep.id, false],
        ['proposal', sleep.id, true],
        ['proposal', sleep.id, true],
      ],
    )
    assert.deepEqual(Object.keys(sleeps), [sleep.id])
    // The figures are of the whole Sleep, whatever part of it comes.
    const some = await log(b, undefined, '?limit=1')
    assert.deepEqual([some.items.length, some.sleeps[sleep.id]?.changes], [1, 2])
    assert.deepEqual((await log(b, undefined, '?page=p/9')).sleeps, {})
  })

  it('S12: a reader, who may only propose, and a read-only key are told nothing of it', async () => {
    const { b, sleep } = await slept()
    await done(sleep.id, cole.key)
    const read = await w.token(cora.id, { perm: 'read' })
    // Not even with the permission to write to the wiki, which reads the changes.
    await kit.letWrite(b, cole.key)
    for (const key of [rita.key, cole.key, read]) {
      const { items, sleeps } = await log(b, key)
      assert.deepEqual([sleeps, items.filter((l) => l.sleep !== null)], [{}, []])
    }
    // Who may not read the changes is not told either which lines are of one, by an agent or by its key.
    const seen = (await log(b, rita.key)).items as (Line & { change: string | null })[]
    assert.ok(seen.length > 0 && seen.every((l) => l.change === null && !l.own))
    assert.ok((await log(b)).items.some((l) => l.own))
    for (const path of ['sleep', 'memory/health'])
      refused(await w.call(read, 'GET', `/v1/brains/${b.slug}/${path}`), 403, 'forbidden')
    const { last, counts } = ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/sleep`))
    assert.deepEqual([last, counts], [undefined, undefined])
  })

  it('S15: once the brain is archived, a curator still sees it, and nothing is offered to undo', async () => {
    const { b, sleep } = await slept()
    await done(sleep.id, cole.key)
    ok(await w.call(cora.key, 'POST', `/v1/brains/${b.slug}/archive`))
    const t = (await last(b)) as Told
    assert.deepEqual([t.id, t.undoable], [sleep.id, false])
  })
})
