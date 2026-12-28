// Undoing a whole Sleep (spec rsc-brain-sleep, S9; plan §8): every page, relation and entry as before it, or the answer says
// which are not and why. Every case that one of its changes may be in, alone and among the others.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { ROUTES } from '../../src/http/app.ts'
import { openapi } from '../../src/http/openapi.ts'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { validate } from '../web/fixture/schema.ts'
import { type B, type Json, type Sleep, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, refused, pages, propose, edit, create, entry, revision, relate, whole } = kit
const { undoSleep, undoChange, notAsWas, cole, cora, fab, rita } = kit

type Stays = { address: string; why: string; other?: string; editedBy?: string; editedAt?: string }
type Out = {
  sleep: string
  undone: { address: string; revision: number }[]
  notUndone: Stays[]
  separated: Json[]
  stillRelated: Json[]
  discarded: Json[]
  waiting: string[]
  correction?: string
  overwritten?: Json[]
  alreadyUndone?: true
}

describe('undoing a whole Sleep (S9)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const does = async (b: B, ops: Json[], o: Json = {}, key = cole.key) => {
    const r = ok(await propose(b, key, ops, o)) as Json & { status: string; undo: string }
    assert.equal(r.status, 'applied')
    return r.undo
  }
  const lastOf = async (b: B) =>
    String(
      (
        await w.db.one('SELECT id FROM wiki_changes WHERE brain_id = $1 ORDER BY sleep_order DESC LIMIT 1', [
          b.id,
        ])
      )?.id,
    )
  const undo = async (s: Sleep, o: Json = {}) => ok(await undoSleep(s.id, o)) as unknown as Out
  const byHand = kit.byHand
  const hand = async (b: B, address: string, body = 'By hand.') =>
    byHand(b, { op: 'edit', address, baseRevision: await revision(b, address), body, reason: 'Later.' })
  const whyOf = (out: { notUndone: Stays[] }) =>
    Object.fromEntries(out.notUndone.map((x) => [x.address, x.why]))
  const addresses = (out: Out) => out.undone.map((x) => x.address).sort()
  // A brain with some pages, what it says, and a Sleep that Cole does in it.
  const slept = async (many: number, does_: (b: B, s: Sleep) => Promise<unknown>) => {
    const b = await brain()
    await pages(b, many)
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    await does_(b, sleep)
    await done(sleep.id, cole.key)
    return { b, was, sleep }
  }

  it('S9: six pages it changed are as before, and two entries it joined are two again; the log says it, and twice is once', async () => {
    const b = await brain()
    await pages(b, 6)
    const [x, y] = [await entry(b, cole.key, 'One'), await entry(b, cole.key, 'Two')]
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    for (const i of [0, 1, 2]) await does(b, [edit(`p/${i}`, 1)])
    await does(b, [edit('p/3', 1), edit('p/4', 1), { op: 'move', address: 'p/5', to: 'q/5', reason: 'So.' }])
    ok(await relate(b, cole.key, x, y))
    await done(sleep.id, cole.key)
    assert.equal((await notAsWas(b, was)).length, 7)

    const out = await undo(sleep, { requestKey: 'k' })
    assert.deepEqual(await notAsWas(b, was), [])
    assert.deepEqual(addresses(out), ['p/0', 'p/1', 'p/2', 'p/3', 'p/4', 'p/5'])
    assert.deepEqual([out.notUndone, out.separated, out.stillRelated], [[], [{ from: x, to: y }], []])
    assert.deepEqual(out.undone.find((u) => u.address === 'p/0')?.revision, await revision(b, 'p/0'))
    const s = await kit.row(sleep.id)
    assert.deepEqual([s.undone_by, s.undone_at], [cora.id, w.clock()])
    const log = await w.db.query("SELECT change_id FROM wiki_log WHERE brain_id = $1 AND kind = 'undo'", [
      b.id,
    ])
    assert.equal(log.length, 4)
    // The same request again, and another.
    assert.deepEqual(await undo(sleep, { requestKey: 'k' }), out)
    refused(await undoSleep(sleep.id, { requestKey: 'k', partial: true }), 409, 'request_key_reused')
    w.advance(1000)
    assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    // By the id of its session too.
    assert.deepEqual(ok(await undoSleep(sleep.session)), { alreadyUndone: true })
    assert.notDeepEqual((await kit.row(sleep.id)).undone_at, w.clock())
  })

  it('the same request key with other pages to go over, or another comment, is another request', async () => {
    const { sleep } = await slept(1, async (b) => {
      await does(b, [edit('p/0', 1)])
    })
    const said = await undo(sleep, { requestKey: 'r', overwrite: ['p/0'] })
    assert.deepEqual(await undo(sleep, { requestKey: 'r', overwrite: ['p/0'] }), said)
    for (const o of [{}, { overwrite: [] }, { overwrite: ['p/1'] }, { overwrite: ['p/0'], comment: 'No.' }])
      refused(await undoSleep(sleep.id, { requestKey: 'r', ...o }), 409, 'request_key_reused')
  })

  it('a page that mentions itself, moved and then changed: the address it had is no link of it when it is moved back', async () => {
    const b = await brain()
    await byHand(b, create('p/0', { body: 'This is [[p/0]].' }))
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    await does(b, [{ op: 'move', address: 'p/0', to: 'm/0', reason: 'So.' }])
    await does(b, [edit('m/0', 2, 'It was [[p/0]].')])
    await does(b, [edit('m/0', 3, 'It is here.')])
    await done(sleep.id, cole.key)
    const out = await undo(sleep)
    assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
  })

  it('a page may be named by any address that leads to it, and by the one the Sleep left it at, though that leads to another', async () => {
    // It had been at o/0 before the Sleep, and at z/0 after it.
    const moved = async () => {
      const b = await brain()
      await byHand(b, create('o/0'))
      await byHand(b, { op: 'move', address: 'o/0', to: 'p/0', reason: 'So.' })
      const { sleep } = await open(b, cole.key)
      await does(b, [{ op: 'move', address: 'p/0', to: 'm/0', reason: 'So.' }])
      await done(sleep.id, cole.key)
      await byHand(b, { op: 'move', address: 'm/0', to: 'z/0', reason: 'So.' })
      return { b, sleep }
    }
    for (const a of ['z/0', 'm/0', 'p/0', 'o/0']) {
      const { sleep } = await moved()
      refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(addresses(await undo(sleep, { overwrite: [a] })), ['p/0'], a)
    }
    // Merged into another since: all its addresses lead there. Named, only the address is in the way.
    const { b, sleep } = await moved()
    await byHand(b, create('other'))
    await byHand(b, { op: 'merge', address: 'other', from: 'z/0', body: 'Both.', reason: 'So.' })
    assert.deepEqual(whyOf(await undo(sleep, { partial: true })), { 'z/0': 'changed' })
    assert.deepEqual(whyOf(await undo(sleep, { partial: true, overwrite: ['m/0'] })), {
      'z/0': 'address_taken',
    })
  })

  it('undoing one that is open says in the audit that it ended, and one that was closed does not', async () => {
    const b = await brain()
    await pages(b, 1)
    const said = async (s: Sleep) =>
      (
        await w.db.query(
          "SELECT actor_id FROM audit WHERE action = 'sleep.end' AND target = $1 AND brain_id = $2",
          [s.id, b.id],
        )
      ).map((r) => r.actor_id)
    const one = (await open(b, cole.key)).sleep
    await does(b, [edit('p/0', 1)])
    await undo(one)
    assert.deepEqual(await said(one), [cora.id])
    const two = (await open(b, cole.key, { again: true })).sleep
    await does(b, [edit('p/0', 3)])
    await done(two.id, cole.key)
    await undo(two)
    assert.deepEqual([await said(two), (await kit.row(two.id)).state], [[], 'closed'])
  })

  it('one that changed nothing has nothing to undo', async () => {
    const { sleep } = await slept(1, async () => {})
    assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    assert.equal((await kit.row(sleep.id)).undone_at, null)
  })

  it('a page it changed three times, in its text, its address and its state, among others', async () => {
    const { b, was, sleep } = await slept(3, async (b) => {
      await does(b, [edit('p/0', 1)])
      await does(b, [edit('p/1', 1), { op: 'move', address: 'p/0', to: 'q/0', reason: 'So.' }])
      await does(b, [
        edit('q/0', 3, 'Third [[p/1]].'),
        { op: 'status', address: 'p/2', status: 'stale', reason: 'So.' },
      ])
      await does(b, [{ op: 'link', address: 'p/2', kind: 'related', to: 'q/0', reason: 'So.' }])
    })
    const out = await undo(sleep)
    assert.deepEqual(await notAsWas(b, was), [])
    assert.deepEqual(addresses(out), ['p/0', 'p/1', 'p/2'])
  })

  it('pages it made, linked and split, are no more; one it merged is there again, with who linked it', async () => {
    const b = await brain()
    await pages(b, 5)
    await byHand(b, { op: 'link', address: 'p/4', kind: 'related', to: 'p/1', reason: 'So.' })
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    await does(b, [create('n/a')])
    await does(b, [edit('p/0', 1, 'Short.'), create('n/b', { links: [{ kind: 'part-of', to: 'p/0' }] })])
    await does(b, [{ op: 'link', address: 'p/2', kind: 'related', to: 'n/a', reason: 'So.' }])
    const merge = { op: 'merge', address: 'p/0', from: 'p/1', body: 'Both.', reason: 'The same.' }
    await does(b, [{ ...merge, baseRevision: 2 }])
    await does(b, [
      edit('p/0', 3, 'Both, better.'),
      { op: 'merge', address: 'n/a', from: 'n/b', baseRevision: 1, body: 'N.', reason: 'The same.' },
    ])
    await done(sleep.id, cole.key)
    await undo(sleep)
    assert.deepEqual(await notAsWas(b, was), [])
  })

  describe('what it undid itself', () => {
    it('is left alone, with its undo: the page has not the text that was wrong, now or in between', async () => {
      const { b, was, sleep } = await slept(2, async (b) => {
        await kit.letWrite(b, cole.key)
        const bad = await does(b, [edit('p/0', 1, 'Wrong.'), edit('p/1', 1)])
        ok(await undoChange(bad, cole.key, { parts: [0] }))
      })
      assert.deepEqual(await notAsWas(b, was), ['p/1'])
      const at = await revision(b, 'p/0')
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), addresses(out)], [[], ['p/1']])
      assert.equal(await revision(b, 'p/0'), at)
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    // How many revisions the pages of a brain have in all: what is left alone gets none.
    const written = async (b: B) =>
      Number(
        (
          await w.db.one(
            'SELECT count(*)::int AS n FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1',
            [b.id],
          )
        )?.n,
      )

    it('a page it made and took away is left alone: it is not taken away again', async () => {
      const { b, was, sleep } = await slept(1, async (b) => {
        await kit.letWrite(b, cole.key)
        ok(await undoChange(await does(b, [create('n/a')]), cole.key))
      })
      const had = await written(b)
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
      assert.deepEqual([await notAsWas(b, was), await written(b)], [[], had])
    })

    it('also in a page whose own text links others, there or not', async () => {
      const b = await brain()
      await pages(b, 2)
      await kit.letWrite(b, cole.key)
      await byHand(b, create('n/a', { body: 'See [[p/1]] and [[no/where]].' }))
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      ok(await undoChange(await does(b, [edit('n/a', 1, 'Wrong.')]), cole.key))
      await does(b, [edit('p/0', 1)])
      await done(sleep.id, cole.key)
      const at = await revision(b, 'n/a')
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), addresses(out)], [[], ['p/0']])
      assert.equal(await revision(b, 'n/a'), at)
    })

    it('and known by what it undid though a purge took away the note that says it', async () => {
      const { b, was, sleep } = await slept(2, async (b) => {
        await kit.letWrite(b, cole.key)
        ok(await undoChange(await does(b, [edit('p/0', 1, 'Wrong.')]), cole.key))
        await does(b, [edit('p/1', 1)])
      })
      await w.db.tx(async (db) => {
        await db.query("SELECT set_config('rsc.purge', 'on', true)")
        await db.query(
          "UPDATE page_revisions r SET note = NULL FROM pages p WHERE p.id = r.page_id AND p.brain_id = $1 AND r.kind = 'undo'",
          [b.id],
        )
      })
      const at = await revision(b, 'p/0')
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), addresses(out)], [[], ['p/1']])
      assert.equal(await revision(b, 'p/0'), at)
    })

    it('with other changes of the page before and after', async () => {
      const { b, was, sleep } = await slept(1, async (b) => {
        await kit.letWrite(b, cole.key)
        await does(b, [edit('p/0', 1, 'First.')])
        ok(await undoChange(await does(b, [edit('p/0', 2, 'Wrong.')]), cole.key))
        await does(b, [edit('p/0', 4, 'Last.')])
      })
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('in two parts, the second with another change between: each is left alone', async () => {
      const { b, was, sleep } = await slept(4, async (b) => {
        await kit.letWrite(b, cole.key)
        const bad = await does(b, [edit('p/0', 1, 'Wrong.'), edit('p/1', 1, 'Wrong.'), edit('p/2', 1)])
        ok(await undoChange(bad, cole.key, { parts: [0] }))
        await does(b, [edit('p/3', 1)])
        ok(await undoChange(bad, cole.key, { parts: [1] }))
      })
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), addresses(out)], [[], ['p/2', 'p/3']])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    it('with a change between that depends on it: each finds its pages as it left them', async () => {
      const { b, was, sleep } = await slept(4, async (b) => {
        await kit.letWrite(b, cole.key)
        const link = { op: 'link', address: 'p/0', kind: 'related', to: 'p/1', reason: 'So.' }
        const bad = await does(b, [link, edit('p/3', 1)])
        await does(b, [
          { op: 'merge', address: 'p/2', from: 'p/1', baseRevision: 1, body: 'Both.', reason: 'The same.' },
        ])
        ok(await undoChange(bad, cole.key, { overwrite: ['p/0'] }))
      })
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    it('and brought back, and undone again: by turns', async () => {
      for (const times of [1, 2, 3, 4]) {
        const { b, was, sleep } = await slept(1, async (b) => {
          await kit.letWrite(b, cole.key)
          let last = await does(b, [edit('p/0', 1, 'Agent.')])
          for (let i = 0; i < times; i++) {
            ok(await undoChange(last, cole.key))
            last = await lastOf(b)
          }
        })
        assert.deepEqual(await notAsWas(b, was), times % 2 ? [] : ['p/0'], `${times}`)
        const out = await undo(sleep)
        assert.deepEqual(await notAsWas(b, was), [], `${times}`)
        assert.deepEqual(out, times % 2 ? { alreadyUndone: true } : { ...out, notUndone: [] }, `${times}`)
        assert.deepEqual(await undo(sleep), { alreadyUndone: true }, `${times}`)
        // The one undone is the last: that of the agent is so by its own hand, and nobody says that its sources were wrong.
        const by = await w.db.query(
          `SELECT x.undone_by_person AS p FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id
            WHERE c.brain_id = $1 ORDER BY c.sleep_order`,
          [b.id],
        )
        assert.deepEqual(
          by.map((r) => r.p),
          [...Array(times).fill(false), times % 2 === 0],
        )
      }
    })

    it('over what a person wrote between: their text is there again, and what is under it is told', async () => {
      const b = await brain()
      await pages(b, 2)
      await kit.letWrite(b, cole.key)
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      const first = await does(b, [edit('p/0', 1, 'Agent.'), edit('p/1', 1)])
      await hand(b, 'p/0', 'A person, over it.')
      const mid = await whole(b)
      ok(await undoChange(first, cole.key, { overwrite: ['p/0'] }))
      await done(sleep.id, cole.key)
      refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      const out = await undo(sleep, { partial: true })
      assert.deepEqual([whyOf(out), await notAsWas(b, mid)], [{ 'p/0': 'changed' }, ['p/1']])
      assert.deepEqual(whyOf(await undo(sleep, { partial: true })), { 'p/0': 'changed' })
      await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('also a merge: the page it took in keeps its address through every turn', async () => {
      for (const times of [1, 2, 3]) {
        const { b, was, sleep } = await slept(3, async (b) => {
          await byHand(b, { op: 'link', address: 'p/2', kind: 'related', to: 'p/1', reason: 'So.' })
          await kit.letWrite(b, cole.key)
          let last = await does(b, [
            { op: 'merge', address: 'p/0', from: 'p/1', baseRevision: 1, body: 'Both.', reason: 'The same.' },
          ])
          const merged = await whole(b)
          for (let i = 1; i <= times; i++) {
            ok(await undoChange(last, cole.key))
            last = await lastOf(b)
            if (i % 2 === 0) assert.deepEqual(await notAsWas(b, merged), [], `merged again, ${i}`)
          }
        })
        await undo(sleep)
        // The link was put there by hand, meanwhile.
        assert.deepEqual(await notAsWas(b, was), ['p/2'], `${times}`)
      }
    })

    it('its undo of a merge is not undone by halves: the two pages of it go together', async () => {
      const b = await brain()
      await pages(b, 2)
      await kit.letWrite(b, cole.key)
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      const merge = {
        op: 'merge',
        address: 'p/0',
        from: 'p/1',
        baseRevision: 1,
        body: 'Both.',
        reason: 'The same.',
      }
      ok(await undoChange(await does(b, [merge]), cole.key))
      const mine = await lastOf(b)
      for (const part of [0, 1])
        refused(await undoChange(mine, cole.key, { parts: [part] }), 400, 'missing_dependencies')
      ok(await undoChange(mine, cole.key, { parts: [0, 1] }))
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('over a later change of its own: all of them go back, one after the other', async () => {
      const { b, was, sleep } = await slept(3, async (b) => {
        await kit.letWrite(b, cole.key)
        const first = await does(b, [edit('p/0', 1, 'First.'), edit('p/1', 1)])
        await does(b, [
          { op: 'merge', address: 'p/0', from: 'p/2', baseRevision: 2, body: 'Both.', reason: 'The same.' },
        ])
        ok(await undoChange(first, cole.key, { overwrite: ['p/0'] }))
      })
      assert.ok((await notAsWas(b, was)).includes('p/2'))
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    it('a move, whose address was linked: what was put back links to that page still, though it is free or of another', async () => {
      for (const taken of [false, true]) {
        const { b, was, sleep } = await slept(2, async (b) => {
          await kit.letWrite(b, cole.key)
          const moved = await does(b, [
            { op: 'move', address: 'p/0', to: 'm/0', reason: 'So.' },
            edit('p/1', 1, 'First.'),
          ])
          await does(b, [{ op: 'link', address: 'p/1', kind: 'related', to: 'm/0', reason: 'So.' }])
          ok(await undoChange(moved, cole.key, { parts: [0], overwrite: ['m/0'] }))
          if (taken) await does(b, [create('m/0')])
          await does(b, [edit('p/1', 3, 'Second.')])
        })
        const out = await undo(sleep)
        assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []], `taken: ${taken}`)
      }
    })

    it('a link, into a page that changed between: that page finds the link as it left it', async () => {
      const { b, was, sleep } = await slept(2, async (b) => {
        await kit.letWrite(b, cole.key)
        const link = { address: 'p/0', kind: 'related', to: 'p/1', reason: 'So.' }
        await does(b, [{ op: 'link', ...link }])
        const without = await does(b, [{ op: 'unlink', ...link }])
        await does(b, [edit('p/1', 1)])
        ok(await undoChange(without, cole.key))
      })
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
    })

    it('and a person brought that back after: undone again, asking twice changes nothing', async () => {
      const { b, was, sleep } = await slept(3, async (b) => {
        await kit.letWrite(b, cole.key)
        await does(b, [{ op: 'link', address: 'p/0', kind: 'related', to: 'p/1', reason: 'So.' }])
        const wrong = await does(b, [edit('p/1', 1, 'Wrong.'), edit('p/2', 1, 'Wrong.')])
        const inner = await does(b, [edit('p/0', 2, 'Inner.')])
        ok(await undoChange(inner, cole.key))
        ok(await undoChange(wrong, cole.key))
      })
      const its = await w.db.query('SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order', [
        sleep.id,
      ])
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${its[3]?.id}/undo`, {}))
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
      const at = [await revision(b, 'p/0'), await revision(b, 'p/1')]
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
      assert.deepEqual([await revision(b, 'p/0'), await revision(b, 'p/1')], at)
    })

    it('a merge that took a link to it with it, in a page it wrote after: the link is there as it was', async () => {
      const { b, was, sleep } = await slept(3, async (b) => {
        await kit.letWrite(b, cole.key)
        const merge = { op: 'merge', address: 'p/0', from: 'p/1', body: 'Both.', reason: 'The same.' }
        const merged = await does(b, [{ ...merge, baseRevision: 1 }])
        ok(await undoChange(merged, cole.key))
        const link = { op: 'link', address: 'p/2', kind: 'related', to: 'p/1', reason: 'So.' }
        await does(b, [link])
        // That undo is undone, over the link: it stays with the page that has no address now.
        const [, undid] = await w.db.query(
          'SELECT id FROM wiki_changes WHERE brain_id = $1 ORDER BY sleep_order',
          [b.id],
        )
        ok(await undoChange(undid?.id, cole.key, { overwrite: ['p/0', 'p/1'] }))
        await does(b, [edit('p/2', 2)])
      })
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
    })

    it('a merge, but not all of it: the links it left with the other page go back too', async () => {
      const { b, was, sleep } = await slept(3, async (b) => {
        await kit.letWrite(b, cole.key)
        await does(b, [{ op: 'link', address: 'p/2', kind: 'related', to: 'p/1', reason: 'So.' }])
        const merge = {
          op: 'merge',
          address: 'p/0',
          from: 'p/1',
          baseRevision: 1,
          body: 'Both.',
          reason: 'R.',
        }
        // «overwrite» leaves the links into a page as they are: those that the merge brought stay, beside those put back.
        ok(await undoChange(await does(b, [merge]), cole.key, { overwrite: ['p/0'] }))
      })
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    it('a page it made, taken away, brought back and taken away again leaves no link behind', async () => {
      const { b, was, sleep } = await slept(1, async (b) => {
        await kit.letWrite(b, cole.key)
        let last = await does(b, [create('n/a', { body: 'See [[p/0]].' })])
        for (let i = 0; i < 3; i++) {
          ok(await undoChange(last, cole.key))
          last = await lastOf(b)
        }
      })
      assert.deepEqual(await notAsWas(b, was), [])
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('a change from before the Sleep that it undid is there again', async () => {
      const b = await brain()
      await pages(b, 1)
      await kit.letWrite(b, cole.key)
      const old = await does(b, [edit('p/0', 1, 'Good.')])
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      ok(await undoChange(old, cole.key))
      assert.deepEqual(await notAsWas(b, was), ['p/0'])
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
    })
  })

  describe('what somebody undid of it before', () => {
    it('one change, by a person: the rest is undone, also what is before it in the same page', async () => {
      const ids: string[] = []
      const { b, was, sleep } = await slept(2, async (b) => {
        ids.push(await does(b, [edit('p/0', 1, 'First.')]))
        ids.push(await does(b, [edit('p/0', 2, 'Second.'), edit('p/1', 1)]))
      })
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${ids[1]}/undo`, { parts: [0] }))
      const out = await undo(sleep)
      assert.deepEqual([await notAsWas(b, was), addresses(out)], [[], ['p/0', 'p/1']])
    })

    it('and brought back after: it is undone again', async () => {
      const ids: string[] = []
      const { b, was, sleep } = await slept(1, async (b) => {
        ids.push(await does(b, [edit('p/0', 1, 'Agent.')]))
      })
      await kit.letWrite(b, fab.key)
      ok(await undoChange(ids[0], fab.key))
      const u = await w.db.one('SELECT id FROM wiki_changes WHERE brain_id = $1 AND sleep_id IS NULL', [b.id])
      ok(await undoChange(u?.id, fab.key))
      assert.deepEqual(await notAsWas(b, was), ['p/0'])
      await undo(sleep)
      assert.deepEqual(await notAsWas(b, was), [])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
    })

    it('over a later change of the Sleep: undoing the rest does not bring back what they undid', async () => {
      const ids: string[] = []
      const { b, was, sleep } = await slept(1, async (b) => {
        ids.push(await does(b, [edit('p/0', 1, 'First.')]))
        await does(b, [edit('p/0', 2, 'Second.')])
      })
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${ids[0]}/undo`, { overwrite: ['p/0'] }))
      refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(await notAsWas(b, was), [])
    })
  })

  describe('what changed after it', () => {
    const three = () =>
      slept(4, async (b) => {
        await does(b, [edit('p/0', 1), edit('p/1', 1)])
        await does(b, [edit('p/2', 1), edit('p/0', 2, 'Twice.')])
        await does(b, [edit('p/3', 1)])
      })

    it('is told all at once, with who and when, and nothing is undone', async () => {
      const { b, was, sleep } = await three()
      await hand(b, 'p/0')
      w.advance(1000)
      await hand(b, 'p/3')
      const now = JSON.stringify([...(await whole(b))])
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(
        (e.pages as Json[]).map((p) => [
          p.address,
          p.editedBy,
          p.changeRevision,
          p.currentRevision,
          p.differs,
        ]),
        [
          ['p/3', 'Cora', 2, 3, ['revision']],
          ['p/0', 'Cora', 3, 4, ['revision']],
        ],
      )
      assert.ok(e.message.includes('"p/0"') && e.message.includes('"p/3"'))
      assert.match(e.howToProceed, /"overwrite".*"partial"/)
      assert.deepEqual(
        (e.notUndone as Stays[]).map((x) => [x.address, x.why, x.editedBy]),
        [
          ['p/3', 'changed', 'Cora'],
          ['p/0', 'changed', 'Cora'],
        ],
      )
      assert.equal(JSON.stringify([...(await whole(b))]), now)
      assert.equal((await kit.row(sleep.id)).undone_at, null)
      assert.equal((await notAsWas(b, was)).length, 4)
    })

    it('is refused as the description of the API says: which pages stay and why, as the web reads it', async () => {
      const doc = openapi(ROUTES, 'http://localhost')
      const { b, sleep } = await three()
      await hand(b, 'p/0')
      const path = `/v1/sleeps/${sleep.id}/undo`
      const r = await undoSleep(sleep.id)
      refused(r, 409, 'undo_conflict')
      assert.deepEqual(validate(doc, 'POST', path, r.status, r.body), [])
      // And it would be told if it were another.
      const stays = (r.body.error as unknown as { notUndone: Json[] }).notUndone
      assert.deepEqual(Object.keys(stays[0] as Json).sort(), ['address', 'editedAt', 'editedBy', 'why'])
      for (const wrong of [{ address: 'p/0' }, { address: 'p/0', why: 'because' }, 'p/0'])
        assert.equal(
          validate(doc, 'POST', path, r.status, { error: { ...r.body.error, notUndone: [wrong] } }).length,
          1,
        )
    })

    it('goes when they say so, and only over the pages they name', async () => {
      const { b, was, sleep } = await three()
      await hand(b, 'p/0')
      await hand(b, 'p/3')
      const e = refused(await undoSleep(sleep.id, { overwrite: ['p/0'] }), 409, 'undo_conflict')
      assert.deepEqual(
        (e.pages as Json[]).map((p) => p.address),
        ['p/3'],
      )
      const out = await undo(sleep, { overwrite: ['p/0', 'p/3'] })
      assert.deepEqual([await notAsWas(b, was), out.notUndone], [[], []])
      assert.deepEqual(out.overwritten, [
        { address: 'p/3', revisions: [3], leftAsIs: [] },
        { address: 'p/0', revisions: [4], leftAsIs: [] },
      ])
    })

    it('and only over what changed: before it, the page goes back with the links that led to it', async () => {
      const b = await brain()
      await pages(b, 3)
      await byHand(b, { op: 'link', address: 'p/2', kind: 'related', to: 'p/1', reason: 'So.' })
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      const merge = {
        op: 'merge',
        address: 'p/0',
        from: 'p/1',
        baseRevision: 1,
        body: 'Both.',
        reason: 'The same.',
      }
      await does(b, [merge])
      await does(b, [edit('p/0', 2)])
      await hand(b, 'p/0')
      await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('of what it went over, only what others wrote is told, and by whom: nothing of its own, before the undo or in it', async () => {
      const b = await brain()
      await pages(b, 1)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1)])
      await hand(b, 'p/0')
      w.advance(1000)
      await does(b, [edit('p/0', 3, 'Again.')])
      await done(sleep.id, cole.key)
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(
        (e.notUndone as Stays[]).map((x) => x.editedBy),
        ['Cora'],
      )
      const out = await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(out.overwritten, [{ address: 'p/0', revisions: [3], leftAsIs: [] }])
    })

    it('stays when they ask for the rest, and the answer says so', async () => {
      const { b, was, sleep } = await three()
      await hand(b, 'p/0')
      const out = await undo(sleep, { partial: true })
      assert.deepEqual([await notAsWas(b, was), whyOf(out)], [['p/0'], { 'p/0': 'changed' }])
      assert.deepEqual(addresses(out), ['p/1', 'p/2', 'p/3'])
      assert.deepEqual(
        out.notUndone.map((x) => [x.editedBy, x.editedAt]),
        [['Cora', w.clock().toISOString()]],
      )
      // What stays can go later.
      assert.deepEqual(whyOf(await undo(sleep, { partial: true })), { 'p/0': 'changed' })
      await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('between two changes of it: the last goes, and the first stays with what is over it', async () => {
      const b = await brain()
      await pages(b, 1)
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1, 'First.')])
      await hand(b, 'p/0', 'A person.')
      const mid = await whole(b)
      await does(b, [edit('p/0', 3, 'Second.')])
      assert.equal((refused(await undoSleep(sleep.id), 409, 'undo_conflict').pages as Json[]).length, 1)
      const out = await undo(sleep, { partial: true })
      assert.deepEqual([addresses(out), whyOf(out)], [['p/0'], { 'p/0': 'changed' }])
      assert.deepEqual(await notAsWas(b, mid), [])
      await undo(sleep, { overwrite: ['p/0'] })
      assert.deepEqual(await notAsWas(b, was), [])
    })

    it('one that stays and was moved back is named as it is now', async () => {
      const b = await brain()
      await pages(b, 1)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1)])
      await hand(b, 'p/0')
      await does(b, [{ op: 'move', address: 'p/0', to: 'q/0', reason: 'So.' }])
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(
        (e.pages as Json[]).map((p) => p.address),
        ['q/0'],
      )
      const out = await undo(sleep, { partial: true })
      assert.deepEqual([addresses(out), whyOf(out)], [['p/0'], { 'p/0': 'changed' }])
    })

    it('one that stays is named as it is now, though it had gone to the address of one that is no more', async () => {
      const boss = await w.web((await w.person('Pat', { isAdmin: true })).id)
      for (let i = 0; i < 6; i++) {
        const { b, sleep } = await slept(2, async (b) => {
          await kit.letWrite(b, cole.key)
          await does(b, [edit('p/1', 1, 'First.')])
          ok(await undoChange(await does(b, [create('n/x')]), cole.key))
          await does(b, [edit('p/1', 2, 'Second.')])
        })
        await byHand(b, { op: 'move', address: 'p/1', to: 'n/x', reason: 'Mine.' })
        const page = await w.db.one(
          "SELECT id FROM pages WHERE brain_id = $1 AND status = 'current' AND address = 'n/x'",
          [b.id],
        )
        const purge = {
          address: 'n/x',
          pageId: page?.id,
          revisions: [1],
          text: ['Text of p/1'],
          reason: 'Private.',
        }
        ok(await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge))
        // Whichever of the two the database reads last: the one that is no more goes to another place of the table.
        for (let j = 0; j < 40 * i; j++)
          await w.db.query(
            "UPDATE pages SET updated_at = updated_at WHERE brain_id = $1 AND status = 'retired'",
            [b.id],
          )
        // Its last change goes, over that move; the first stays, for the text before it was purged.
        const out = await undo(sleep, { partial: true, overwrite: ['n/x'] })
        assert.deepEqual([addresses(out), whyOf(out)], [['p/1'], { 'p/1': 'purged' }])
      }
    })

    it('a page that needs one that stays, stays with it: the two of a merge, and one it made that another links', async () => {
      const { b, sleep } = await slept(5, async (b) => {
        await does(b, [create('n/a')])
        await does(b, [
          { op: 'merge', address: 'p/0', from: 'p/1', baseRevision: 1, body: 'Both.', reason: 'The same.' },
          edit('p/2', 1),
        ])
        await does(b, [
          { op: 'link', address: 'p/3', kind: 'related', to: 'n/a', reason: 'So.' },
          edit('p/4', 1),
        ])
      })
      await hand(b, 'p/0')
      await hand(b, 'p/3')
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      // Only those that somebody changed are asked about.
      assert.deepEqual((e.pages as Json[]).map((p) => p.address).sort(), ['p/0', 'p/3'])
      const out = await undo(sleep, { partial: true })
      assert.deepEqual(whyOf(out), { 'p/0': 'changed', 'p/1': 'linked', 'p/3': 'changed', 'n/a': 'linked' })
      assert.deepEqual(
        out.notUndone.filter((x) => x.why === 'linked').map((x) => [x.address, x.other]),
        [
          ['p/1', 'p/0'],
          ['n/a', 'p/3'],
        ],
      )
      assert.deepEqual(addresses(out), ['p/2', 'p/4'])
    })

    it('a link that somebody put into one of its pages counts, and names the page it comes from', async () => {
      const { b, was, sleep } = await slept(2, async (b) => {
        await does(b, [edit('p/0', 1)])
      })
      await byHand(b, { op: 'link', address: 'p/1', kind: 'related', to: 'p/0', reason: 'So.' })
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(
        (e.notUndone as Stays[]).map((x) => [x.address, x.why, x.other]),
        [['p/0', 'changed', 'p/1']],
      )
      await undo(sleep, { overwrite: ['p/0'] })
      // The page is; the link, which is of the other, stays.
      assert.deepEqual(await notAsWas(b, was), ['p/1'])
    })

    it('a page that somebody merged since into another of its pages goes with «overwrite», named as the refusal names it', async () => {
      const { b, was, sleep } = await slept(3, async (b) => {
        await does(b, [edit('p/0', 1), edit('p/1', 1)])
        await does(b, [edit('p/2', 1)])
      })
      await byHand(b, {
        op: 'merge',
        address: 'p/0',
        from: 'p/1',
        baseRevision: 2,
        body: 'All.',
        reason: 'The same.',
      })
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.match(e.howToProceed, /"overwrite": the addresses of those pages/)
      const named = (e.pages as Json[]).map((p) => String(p.address))
      assert.deepEqual([named.sort(), e.addresses], [['p/0', 'p/1'], undefined])
      // Each of them by itself, too.
      const one = refused(await undoSleep(sleep.id, { overwrite: ['p/1'] }), 409, 'undo_conflict')
      assert.deepEqual(
        (one.pages as Json[]).map((p) => p.address),
        ['p/0'],
      )
      const out = await undo(sleep, { overwrite: named })
      assert.deepEqual(
        [await notAsWas(b, was), out.notUndone, addresses(out)],
        [[], [], ['p/0', 'p/1', 'p/2']],
      )
    })

    it('an address that another page took is of that page, whatever they say', async () => {
      const { b, sleep } = await slept(2, async (b) => {
        ok(
          await propose(b, cole.key, [
            { op: 'move', address: 'p/0', to: 'q/0', reason: 'So.' },
            edit('p/1', 1),
          ]),
        )
      })
      // The old address is let go, and taken.
      await w.db.query("DELETE FROM page_addresses WHERE brain_id = $1 AND address = 'p/0'", [b.id])
      await byHand(b, create('p/0', { title: 'Another' }))
      const e = refused(await undoSleep(sleep.id, { overwrite: ['q/0'] }), 409, 'undo_conflict')
      assert.deepEqual(e.addresses, [{ address: 'p/0', heldBy: 'p/0' }])
      const out = await undo(sleep, { partial: true, overwrite: ['q/0'] })
      assert.deepEqual([addresses(out), whyOf(out)], [['p/1'], { 'q/0': 'address_taken' }])
    })

    // Of the Sleep itself, that undid what made the page and what it did to the other: the address is of the one that stays.
    it('an address that a page that stays has now is not taken from it, though both are of the same change', async () => {
      const { b, sleep } = await slept(2, async (b) => {
        await kit.letWrite(b, cole.key)
        const made = await does(b, [create('n/new'), edit('p/1', 1, 'Agent.')])
        await hand(b, 'n/new', 'Cora inside.')
        ok(await undoChange(made, cole.key, { overwrite: ['n/new'] }))
      })
      await byHand(b, { op: 'move', address: 'p/1', to: 'n/new', reason: 'Mine.' })
      const before = await whole(b)
      const its = new Map(
        (await w.db.query('SELECT id, status FROM pages WHERE brain_id = $1', [b.id])).map((p) => [
          p.id,
          p.status,
        ]),
      )
      const out = await undo(sleep, { partial: true })
      assert.deepEqual(
        out.notUndone.map((x) => [x.address, x.why]).sort(),
        [
          ['n/new', 'changed'],
          ['n/new', 'linked'],
        ].sort(),
      )
      assert.deepEqual(out.undone, [])
      // Both stay, the page that is there with its two addresses.
      assert.deepEqual(await whole(b), before)
      assert.deepEqual([...its.values()].sort(), ['current', 'current', 'retired'])
      const held = await w.db.query(
        'SELECT a.address, p.body FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 ORDER BY 1',
        [b.id],
      )
      assert.deepEqual(
        held.map((x) => [x.address, x.body]),
        [
          ['n/new', 'Text of p/1.'],
          ['p/0', 'Text of p/0.'],
          ['p/1', 'Text of p/1.'],
        ],
      )
    })

    it('a purge of what the Sleep wrote is no change of anybody: the page goes back without asking, whatever it mentions', async () => {
      const boss = await w.web((await w.person('Bo', { isAdmin: true })).id)
      for (const [text, wrote] of [
        ['Old text.', 'Of Zoe, see [[p/2]].'],
        ['Old, see [[p/2]].', 'Of Zoe.'],
      ] as const) {
        const { b, was, sleep } = await slept(3, async (b) => {
          await does(b, [edit('p/0', 1, text)])
          await does(b, [edit('p/0', 2, wrote)])
          await does(b, [edit('p/1', 1)])
        })
        const purge = { address: 'p/0', revisions: [3], text: ['Of Zoe'], reason: 'Private.' }
        ok(await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge))
        const out = await undo(sleep)
        assert.deepEqual([out.notUndone, out.overwritten, await notAsWas(b, was)], [[], undefined, []])
      }
      // But who wrote over it after is asked about, and named.
      const { b, sleep } = await slept(1, (b) => does(b, [edit('p/0', 1, 'Of Zoe, see [[p/0]].')]))
      await hand(b, 'p/0', 'Of Zoe again.')
      const purge = { address: 'p/0', revisions: [3], text: ['Of Zoe again'], reason: 'Private.' }
      ok(await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge))
      const e = refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.deepEqual(
        (e.notUndone as Stays[]).map((x) => [x.address, x.why, x.editedBy]),
        [['p/0', 'changed', 'Cora']],
      )
    })

    it('a text that was purged cannot come back: nothing is undone, or the rest is', async () => {
      const boss = await w.web((await w.person(`Ada-${Date.now()}`, { isAdmin: true })).id)
      const { b, sleep } = await slept(3, async (b) => {
        await does(b, [edit('p/0', 1), edit('p/1', 1)])
        await does(b, [edit('p/2', 1)])
      })
      const purge = { address: 'p/1', revision: 1, text: ['Text of p/1'], reason: 'Private.' }
      const r = await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, purge)
      assert.equal(r.status, 200, r.text)
      const now = await whole(b)
      const e = refused(await undoSleep(sleep.id, { overwrite: ['p/1'] }), 409, 'undo_purged')
      assert.ok(e.message.includes('p/1') && !e.message.includes('p/0'))
      assert.deepEqual(await notAsWas(b, now), [])
      const out = await undo(sleep, { partial: true })
      assert.deepEqual([addresses(out), whyOf(out)], [['p/0', 'p/2'], { 'p/1': 'purged' }])
    })
  })

  describe('with a key', () => {
    const byKey = (s: Sleep, o: Json = {}, key = fab.key) => w.call(key, 'POST', `/v1/sleeps/${s.id}/undo`, o)

    it('it undoes it too, when a curator let it write to the wiki, and each of its undos can be undone', async () => {
      const { b, was, sleep } = await slept(2, async (b) => {
        await does(b, [edit('p/0', 1)])
        await does(b, [edit('p/0', 2, 'Twice.'), edit('p/1', 1)])
      })
      refused(await byKey(sleep), 403, 'web_only')
      await kit.letWrite(b, fab.key)
      ok(await byKey(sleep))
      assert.deepEqual(await notAsWas(b, was), [])
      const made = await w.db.query('SELECT 1 FROM wiki_changes WHERE brain_id = $1 AND sleep_id IS NULL', [
        b.id,
      ])
      assert.equal(made.length, 2)
      assert.deepEqual(ok(await byKey(sleep)), { alreadyUndone: true })
    })

    // One with two changes of the key, still open.
    const going = async () => {
      const b = await brain()
      await pages(b, 2)
      await kit.letWrite(b, cole.key)
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1), edit('p/1', 1)])
      await does(b, [edit('p/0', 2, 'Twice.')])
      return { b, was, sleep }
    }
    const kept = async (b: B) =>
      (
        await w.db.query(
          'SELECT sleep_id IS NOT NULL AS its FROM wiki_changes WHERE brain_id = $1 ORDER BY sleep_order NULLS LAST',
          [b.id],
        )
      ).map((r) => r.its)

    it('that of the key itself while it does it: it ends there, half done, and its undos are of no Sleep', async () => {
      for (const named of [false, true]) {
        const { b, was, sleep } = await going()
        const before = await kit.stateOf(b)
        refused(await byKey(sleep, { comment: 'No.' }, cole.key), 403, 'sleep_may_not')
        const out = ok(await byKey(sleep, named ? { session: sleep.session } : {}, cole.key))
        assert.equal((out.undone as Json[]).length, 2)
        assert.deepEqual([await notAsWas(b, was), await kept(b)], [[], [true, true, false, false]])
        const s = await kit.row(sleep.id)
        assert.deepEqual([s.state, s.ended_at, s.undone_by], ['left', w.clock(), cole.id])
        const session = await w.db.one('SELECT status, closed_at FROM sessions WHERE id = $1', [
          sleep.session,
        ])
        assert.deepEqual({ ...session }, { status: 'closed_no_summary', closed_at: w.clock() })
        const said = await w.db.query(
          "SELECT 1 FROM events WHERE kind = 'session.closed' AND target_id = $1",
          [sleep.session],
        )
        assert.equal(said.length, 1)
        // The 24 hours do not start again, and another may begin.
        assert.deepEqual(await kit.stateOf(b), before)
        assert.deepEqual(ok(await byKey(sleep, {}, cole.key)), { alreadyUndone: true })
        assert.deepEqual(await kept(b), [true, true, false, false])
        refused(await kit.tryDone(sleep.id, cole.key), 409, 'sleep_ended')
        assert.equal((await open(b, cole.key)).resumed, false)
      }
    })

    it('one still open that a person undoes ends too, also when it changed nothing; refused, it goes on', async () => {
      const { b, was, sleep } = await going()
      await hand(b, 'p/0')
      refused(await undoSleep(sleep.id), 409, 'undo_conflict')
      assert.equal((await kit.row(sleep.id)).state, 'open')
      const session = async (id: string) =>
        (await w.db.one('SELECT status FROM sessions WHERE id = $1', [id]))?.status
      assert.equal(await session(sleep.session), 'open')
      const first = await undo(sleep, { partial: true })
      assert.deepEqual([addresses(first), whyOf(first)], [['p/1'], { 'p/0': 'changed' }])
      assert.equal((await kit.row(sleep.id)).state, 'left')
      assert.equal(await session(sleep.session), 'closed_no_summary')
      // Again: only what stayed is looked at.
      const at = await revision(b, 'p/1')
      const again = await undo(sleep, { partial: true })
      assert.deepEqual([addresses(again), whyOf(again)], [[], { 'p/0': 'changed' }])
      assert.deepEqual(addresses(await undo(sleep, { overwrite: ['p/0'] })), ['p/0'])
      assert.deepEqual([await notAsWas(b, was), await revision(b, 'p/1')], [[], at])
    })

    it('one still open of which nothing is undone goes on: whoever may not end it does not end it so', async () => {
      const { b, sleep } = await going()
      const told = async (id: string) =>
        JSON.stringify([
          await kit.row(id),
          await w.db.query('SELECT * FROM sessions WHERE brain_id = $1 ORDER BY id', [b.id]),
          await w.db.query('SELECT * FROM events WHERE brain_id = $1 ORDER BY id', [b.id]),
          await w.db.query("SELECT * FROM audit WHERE action = 'sleep.end' ORDER BY id"),
        ])
      // All of its pages were written again: with «partial», every one stays.
      for (const p of ['p/0', 'p/1']) await hand(b, p)
      const was = await told(sleep.id)
      await kit.letWrite(b, fab.key)
      for (let i = 0; i < 2; i++) {
        const out = ok(await byKey(sleep, { partial: true, requestKey: 'all' }, fab.key)) as unknown as Out
        assert.deepEqual([out.undone, whyOf(out)], [[], { 'p/0': 'changed', 'p/1': 'changed' }])
        assert.equal(await told(sleep.id), was)
      }
      // It is still theirs, and closes as any.
      assert.equal((await open(b, cole.key)).resumed, true)
      await done(sleep.id, cole.key)
      // Nor one that changed nothing.
      const none = (await open(b, cole.key)).sleep
      const at = await told(none.id)
      assert.deepEqual(ok(await byKey(none, {}, fab.key)), { alreadyUndone: true })
      assert.deepEqual(await undo(none), { alreadyUndone: true })
      assert.equal(await told(none.id), at)
      // With entries that it joined and nothing else, it ends.
      const [x, y] = [await entry(b, cole.key, 'X'), await entry(b, cole.key, 'Y')]
      ok(await relate(b, cole.key, x, y))
      assert.equal((await undo(none)).separated.length, 1)
      assert.equal((await kit.row(none.id)).state, 'left')
      // Also when somebody had joined them before, so they are not apart: what it said is taken back, and once.
      ok(await relate(b, fab.key, x, y))
      const again = (await open(b, cole.key, { again: true })).sleep
      ok(await relate(b, cole.key, x, y))
      assert.deepEqual((await undo(again)).separated, [])
      assert.equal((await kit.row(again.id)).state, 'left')
      assert.deepEqual(await undo(again), { alreadyUndone: true })
    })

    it('one before, undone in another Sleep of the key: that one goes on, and what is undone counts in it', async () => {
      const { b, was, sleep } = await going()
      await done(sleep.id, cole.key)
      const next = (await open(b, cole.key)).sleep
      ok(await byKey(sleep, {}, cole.key))
      assert.deepEqual(await notAsWas(b, was), [])
      assert.equal((await kit.row(next.id)).state, 'open')
      assert.equal((await open(b, cole.key)).sleep.pages.changed, 2)
      await undo(next)
      assert.equal((await notAsWas(b, was)).length, 2)
    })

    it('not over what a person corrected, protected or marked; the rest, if it asks for it', async () => {
      const b = await brain()
      await pages(b, 5)
      await kit.letWrite(b, fab.key)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1), edit('p/1', 1), edit('p/2', 1, 'x'.repeat(30))])
      await does(b, [{ op: 'link', address: 'p/3', kind: 'contradicts', to: 'p/4', reason: 'So.' }])
      await done(sleep.id, cole.key)
      const correction = { title: 'It is so', content: 'As I say.', page: 'p/0' }
      ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, correction))
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/1`, { protected: true }))
      await hand(b, 'p/1')
      const debate = { a: 'p/3', b: 'p/4', known: true }
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/debates`, debate))
      const now = await whole(b)
      const e = refused(await byKey(sleep, { overwrite: ['p/1'] }), 403, 'undo_needs_person')
      assert.deepEqual((e.pages as Json[]).map((p) => [p.address, p.reason]).sort(), [
        ['p/0', 'correction'],
        ['p/1', 'protected'],
        ['p/3', 'marked'],
        ['p/4', 'marked'],
      ])
      assert.deepEqual(await notAsWas(b, now), [])
      const out = ok(await byKey(sleep, { overwrite: ['p/1'], partial: true })) as unknown as Out
      assert.deepEqual(whyOf(out), { 'p/0': 'corrected', 'p/1': 'protected', 'p/3': 'marked' })
      assert.deepEqual(addresses(out), ['p/2'])
      // A person does.
      await undo(sleep, { overwrite: ['p/1'] })
    })
  })

  describe('the entries it joined', () => {
    const by = async (id: string) =>
      (await w.db.one('SELECT superseded_by AS by FROM entries WHERE id = $1', [id]))?.by
    const four = async (b: B) => {
      const out: string[] = []
      for (const t of ['a', 'b', 'c', 'd']) out.push(await entry(b, cora.key, `${t} ${b.slug}`))
      return out as [string, string, string, string]
    }
    const joins = async (b: B, key: string, from: string, to: string, o: Json = {}) => {
      w.advance(1000)
      ok(await relate(b, key, from, to, o))
    }

    it('go back to what superseded them before, and to nothing when nothing did', async () => {
      const b = await brain()
      const [x, y, z, v] = await four(b)
      await joins(b, cora.key, z, y)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, y)
      await joins(b, cole.key, v, y)
      await joins(b, cole.key, v, x)
      const out = await undo(sleep)
      assert.deepEqual([await by(y), await by(x)], [z, null])
      assert.deepEqual(out.separated, [
        { from: x, to: y },
        { from: v, to: y },
        { from: v, to: x },
      ])
      assert.deepEqual(out.stillRelated, [])
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
      // And they may be joined again, either way.
      ok(await relate(b, cole.key, y, x))
    })

    it('with nothing changed in the wiki, it says when and by whom it was undone; what was last said before it holds', async () => {
      const b = await brain()
      const [x, y, z, v] = await four(b)
      await joins(b, cora.key, z, y)
      await joins(b, cora.key, v, y)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, y)
      await done(sleep.id, cole.key)
      w.advance(1000)
      await undo(sleep)
      const s = await kit.row(sleep.id)
      assert.deepEqual([s.undone_by, s.undone_at, await by(y)], [cora.id, w.clock(), v])
    })

    it('one that a person turned down since is not said to be still there', async () => {
      const b = await brain()
      const x = await entry(b, cora.key, 'X')
      const made = ok(
        await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, {
          title: 'So',
          content: 'So.',
        }),
      )
      const correction = String((made.receipt as Json).entryId)
      await pages(b, 1)
      const { sleep } = await open(b, cole.key)
      await does(b, [edit('p/0', 1)])
      await joins(b, cole.key, x, correction)
      await done(sleep.id, cole.key)
      const no = { from: x, to: correction, kind: 'not_related' }
      ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/relations`, no))
      assert.deepEqual((await undo(sleep)).stillRelated, [])
    })

    it('one after another: each goes back to what superseded it, though that one was joined in turn', async () => {
      const b = await brain()
      const [x, y, z] = await four(b)
      await joins(b, cora.key, x, y)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, z, y)
      await joins(b, cole.key, y, x)
      await undo(sleep)
      assert.deepEqual([await by(x), await by(y), await by(z)], [null, x, null])
    })

    it('are left as somebody else says since, and the answer names it', async () => {
      const b = await brain()
      const [x, y, z, v] = await four(b)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, y)
      await joins(b, cole.key, x, z)
      await done(sleep.id, cole.key)
      await joins(b, cora.key, v, y)
      await joins(b, cora.key, x, z)
      const out = await undo(sleep)
      assert.deepEqual([await by(y), await by(z)], [v, x])
      assert.deepEqual(out.separated, [{ from: x, to: y }])
      assert.deepEqual(out.stillRelated, [
        { from: v, to: y, kind: 'supersedes', why: 'others' },
        { from: x, to: z, kind: 'supersedes', why: 'others' },
      ])
    })

    it('what was before does not come back in a circle', async () => {
      const b = await brain()
      const [x, y, z] = await four(b)
      await joins(b, cora.key, z, y)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, y)
      await done(sleep.id, cole.key)
      await joins(b, cora.key, y, z)
      await undo(sleep)
      assert.deepEqual([await by(y), await by(z)], [null, y])
    })

    it('what a person confirmed is theirs, what waits goes on waiting, and what is no joining stays; all are named', async () => {
      const b = await brain()
      const [x, y, z, v] = await four(b)
      const correct = async (title: string) =>
        String(
          (
            ok(
              await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, {
                title,
                content: `${title}.`,
              }),
            ).receipt as Json
          ).entryId,
        )
      const [one, two] = [await correct('First'), await correct('Second')]
      await joins(b, cora.key, x, z, { kind: 'contradicts' })
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, one)
      await joins(b, cole.key, x, two)
      await joins(b, cole.key, x, z)
      await joins(b, cole.key, y, v, { kind: 'not_related' })
      await done(sleep.id, cole.key)
      w.advance(1000)
      const said = { from: x, to: one, kind: 'supersedes' }
      ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/relations`, said))
      const open_ = async () =>
        (ok(await w.call(cora.key, 'GET', `/v1/brains/${b.slug}/conflicts`)) as Json).total
      const conflicts = await open_()
      const out = await undo(sleep)
      assert.equal(await by(one), x)
      assert.deepEqual(out.separated, [{ from: x, to: z }])
      assert.deepEqual(out.stillRelated, [
        { from: x, to: one, kind: 'supersedes', why: 'person' },
        { from: x, to: two, kind: 'supersedes', why: 'waits' },
        { from: y, to: v, kind: 'not_related', why: 'said' },
      ])
      // That they contradict each other is open again: the Sleep had settled it.
      assert.equal(await open_(), Number(conflicts) + 1)
    })

    it('with nothing changed in the wiki, and a comment: it teaches whoever did it', async () => {
      const b = await brain()
      const [x, y] = await four(b)
      const { sleep } = await open(b, cole.key)
      await joins(b, cole.key, x, y)
      const out = await undo(sleep, { comment: 'They are not the same.' })
      assert.deepEqual([await by(y), out.undone, addresses(out)], [null, [], []])
      const e = await w.db.one('SELECT type, content, applies_to, refs FROM entries WHERE id = $1', [
        out.correction,
      ])
      assert.deepEqual([e?.type, e?.applies_to, e?.refs], ['correction', 'Cole', [sleep.id]])
      assert.match(String(e?.content), /^They are not the same\./)
    })
  })

  // What a person undid, or an agent, of what each entry was a source of: as when each change is undone by itself.
  it('a merge and what else it does in the same change: each link, in and out, leads where it led', async () => {
    const b = await brain()
    await pages(b, 5)
    await kit.byHand(b, { op: 'link', address: 'p/0', kind: 'related', to: 'p/2', reason: 'So.' })
    await kit.byHand(b, { op: 'link', address: 'p/2', kind: 'part-of', to: 'p/3', reason: 'So.' })
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    await does(b, [
      { op: 'merge', address: 'p/1', from: 'p/2', baseRevision: 1, body: 'Both.', reason: 'The same.' },
      { op: 'status', address: 'p/0', status: 'stale', reason: 'Old.' },
      { op: 'move', address: 'p/3', to: 'm/3', reason: 'So.' },
    ])
    await done(sleep.id, cole.key)
    await undo(sleep)
    assert.deepEqual(await notAsWas(b, was), [])
  })

  it('a page that somebody merged since into another: what goes back links to the one that took it in', async () => {
    const b = await brain()
    await pages(b, 3)
    await kit.byHand(b, { op: 'link', address: 'p/0', kind: 'related', to: 'p/1', reason: 'So.' })
    const { sleep } = await open(b, cole.key)
    await does(b, [edit('p/0', 2)])
    await done(sleep.id, cole.key)
    await kit.byHand(b, {
      op: 'merge',
      address: 'p/2',
      from: 'p/1',
      baseRevision: 1,
      body: 'Both.',
      reason: 'R.',
    })
    await undo(sleep, { overwrite: ['p/0'] })
    const links = await w.db.query(
      'SELECT t.address FROM page_links l JOIN pages f ON f.id = l.from_page JOIN pages t ON t.id = l.to_page WHERE f.brain_id = $1',
      [b.id],
    )
    assert.deepEqual(
      links.map((l) => l.address),
      ['p/2'],
    )
  })

  it('its sources are marked, and count, exactly as when they undo its changes one by one, by a person and by a key', async () => {
    const said: string[] = []
    for (const who of ['person', 'key'] as const)
      for (const how of ['one by one', 'group'] as const) {
        const b = await brain()
        await kit.letWrite(b, fab.key)
        const e: string[] = []
        for (const t of ['a', 'b', 'c', 'd']) e.push(await entry(b, cora.key, `${t} of ${b.slug}`))
        const cites = (...n: number[]) => n.map((i) => ({ entryId: e[i] }))
        await byHand(b, create('p/0', { sources: cites(0) }))
        await byHand(b, create('p/1', { sources: cites(3) }))
        const { sleep } = await open(b, cole.key)
        const made = [
          await does(b, [{ ...edit('p/0', 1), sources: cites(0, 1) }]),
          await does(b, [
            { ...edit('p/0', 2, 'Twice.'), sources: cites(1, 2) },
            create('n/a', { sources: cites(2, 3) }),
          ]),
          await does(b, [
            { op: 'merge', address: 'p/1', from: 'n/a', baseRevision: 1, body: 'Both.', reason: 'So.' },
          ]),
        ]
        await done(sleep.id, cole.key)
        w.advance(1000)
        const comment = who === 'person' ? { comment: 'No.' } : {}
        const send = (path: string, o: Json = {}) =>
          who === 'person' ? w.callWeb(cora.web, 'POST', path, o) : w.call(fab.key, 'POST', path, o)
        if (how === 'group') ok(await send(`/v1/sleeps/${sleep.id}/undo`, comment))
        else
          for (const id of made.reverse())
            ok(await send(`/v1/wiki/changes/${id}/undo`, { overwrite: ['p/0', 'p/1', 'n/a'] }))
        if (how === 'one by one') made.reverse()
        // Told by the place of each entry and change, not by its id.
        const nth = (id: unknown) => e.indexOf(String(id))
        const marks = await w.db.query(
          'SELECT entry_id, change_id, part, at FROM undone_sources WHERE brain_id = $1',
          [b.id],
        )
        const lines = await w.db.query(
          'SELECT item_id, fact, side, weight::text, error, cause FROM evidence WHERE brain_id = $1',
          [b.id],
        )
        const counts = await w.db.query(
          `SELECT id, ev_for::text AS f, ev_against::text AS a, ev_against_error::text AS e, undone_at IS NOT NULL AS u, compiled
             FROM entries WHERE id = ANY($1)`,
          [e],
        )
        const change = (id: unknown) => made.indexOf(String(id))
        said.push(
          JSON.stringify([
            marks.map((r) => [nth(r.entry_id), change(r.change_id), r.part, r.at]).sort(),
            lines
              .map((r) => [
                nth(r.item_id),
                r.fact,
                r.side,
                r.weight,
                r.error,
                change(String(r.cause).split(':')[1]),
              ])
              .sort(),
            counts.map((r) => [nth(r.id), r.f, r.a, r.e, r.u, r.compiled]).sort(),
            (
              await w.db.query(
                'SELECT change_id, part, state, undone_by_person FROM wiki_change_parts WHERE change_id = ANY($1)',
                [made],
              )
            )
              .map((r) => [change(r.change_id), r.part, r.state, r.undone_by_person])
              .sort(),
          ]).replaceAll(/2026-[^"]*/g, 'then'),
        )
      }
    assert.equal(said[1], said[0], 'by a person')
    assert.equal(said[3], said[2], 'by a key')
    assert.notEqual(said[2], said[0])
    assert.match(String(said[0]), /person_error/)
    assert.deepEqual(await recount(w.db), [])
  })

  it('a source of what a person undid, that came back with another change of the Sleep, is undone again and counts once', async () => {
    const b = await brain()
    const e = await entry(b, cora.key, `Of ${b.slug}`)
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    const first = await does(b, [{ ...edit('p/0', 1), sources: [{ entryId: e }] }])
    await does(b, [{ ...edit('p/0', 2, 'Twice.'), sources: [] }])
    await done(sleep.id, cole.key)
    const error = async () =>
      (await w.db.one('SELECT ev_against_error::text AS n FROM entries WHERE id = $1', [e]))?.n
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${first}/undo`, { overwrite: ['p/0'] }))
    assert.equal(await error(), '2.00')
    await undo(sleep, { overwrite: ['p/0'] })
    assert.equal(await error(), '2.00')
    const said = await w.db.query('SELECT fact FROM evidence WHERE item_id = $1 ORDER BY id', [e])
    assert.deepEqual(
      said.map((r) => r.fact),
      ['person_error', 'person_error_retracted', 'person_error'],
    )
    assert.deepEqual(await recount(w.db), [])
  })

  it('the problems it had repaired are for a person again, as when they undo each change', async () => {
    const said: string[] = []
    for (const how of ['one by one', 'group']) {
      const b = await brain()
      await byHand(b, create('p/0', { body: 'See [[nowhere]].' }))
      await byHand(b, create('p/1', { body: 'See [[nothing]] too.' }))
      const { sleep } = await open(b, cole.key)
      const made = [await does(b, [edit('p/0', 1, 'See.')]), await does(b, [edit('p/1', 1, 'See too.')])]
      await done(sleep.id, cole.key)
      if (how === 'group') await undo(sleep, { comment: 'Leave them.' })
      else
        for (const id of made.reverse())
          ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, { comment: 'Leave them.' }))
      const rows = await w.db.query(
        `SELECT u.kind, p.address, u.to_address, u.comment, u.undone_by FROM wiki_health_undone u JOIN pages p ON p.id = u.page_id
          WHERE u.brain_id = $1 ORDER BY 1, 2, 3`,
        [b.id],
      )
      said.push(JSON.stringify(rows))
    }
    assert.equal(said[1], said[0])
    assert.match(String(said[0]), /nowhere.*nothing/)
  })

  it('what of its proposals waits stays, but for what needed what is undone; both are named', async () => {
    const b = await brain()
    await pages(b, 3)
    for (const i of [0, 1])
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/${i}`, { protected: true }))
    const { sleep } = await open(b, cole.key)
    const link = { op: 'link', address: 'p/1', kind: 'related', to: 'n/a', reason: 'So.' }
    const needs = ok(await propose(b, cole.key, [create('n/a'), link, edit('p/2', 1)])) as Json
    const waits = ok(await propose(b, cole.key, [edit('p/0', 1)])) as Json
    const id = (r: Json) => (r.proposal as Json).id
    const out = await undo(sleep)
    assert.deepEqual(out.discarded, [{ proposal: id(needs), parts: [1] }])
    assert.deepEqual(out.waiting, [id(waits)])
  })

  it('a proposal of it of which only a part applied waits still for the rest', async () => {
    const b = await brain()
    await pages(b, 2)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/0`, { protected: true }))
    const { sleep } = await open(b, cole.key)
    const r = ok(await propose(b, cole.key, [edit('p/0', 1), edit('p/1', 1)])) as Json
    const out = await undo(sleep)
    assert.deepEqual([addresses(out), out.waiting], [['p/1'], [(r.proposal as Json).id]])
  })

  it('a proposal that waited, approved in the Sleep, goes back with the rest of it', async () => {
    const b = await brain()
    await pages(b, 2)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/0`, { protected: true }))
    const held = ok(await propose(b, fab.key, [edit('p/0', 1)])) as Json
    const id = String((held.proposal as Json).id)
    await kit.letWrite(b, cole.key)
    const was = await whole(b)
    const { sleep } = await open(b, cole.key)
    await does(b, [edit('p/1', 1)])
    const seen = ok(await w.call(cole.key, 'GET', `/v1/proposals/${id}/review?view=compact`))
    ok(await w.call(cole.key, 'POST', `/v1/proposals/${id}/approve`, { fingerprint: seen.fingerprint }))
    assert.deepEqual(await notAsWas(b, was), ['p/0', 'p/1'])
    await done(sleep.id, cole.key)
    const out = await undo(sleep)
    assert.deepEqual([await notAsWas(b, was), addresses(out), out.waiting], [[], ['p/0', 'p/1'], []])
  })

  it('what is purged after it was undone goes as ever, also from the revisions of its undo, and asking again changes nothing', async () => {
    const boss = await w.web((await w.person(`Eve-${Date.now()}`, { isAdmin: true })).id)
    const secret = 'Zoe holds the keys'
    const holds = async (b: B) =>
      w.db.query(
        `SELECT 'page' AS t FROM pages WHERE brain_id = $1 AND body LIKE '%Zoe%'
         UNION ALL SELECT 'revision' FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1 AND r.body LIKE '%Zoe%'
         UNION ALL SELECT 'proposal' FROM proposal_ops o JOIN proposals p ON p.id = o.proposal_id WHERE p.brain_id = $1 AND o.op::text LIKE '%Zoe%'`,
        [b.id],
      )
    for (const what of ['proposal', 'page']) {
      const { b, sleep } = await slept(2, async (b) => {
        await does(b, [edit('p/0', 1, `${secret}.`)])
        await does(b, [edit('p/0', 2, `${secret}, and more.`), edit('p/1', 1)])
      })
      await undo(sleep)
      assert.ok((await holds(b)).length >= 4)
      if (what === 'proposal')
        for (const r of await w.db.query('SELECT proposal_id AS id FROM wiki_changes WHERE brain_id = $1', [
          b.id,
        ]))
          ok(await w.callWeb(boss, 'POST', `/v1/proposals/${r.id}/purge`, { reason: 'Private.' }))
      else
        ok(
          await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
            address: 'p/0',
            revision: 2,
            text: [secret],
            reason: 'Private.',
          }),
        )
      // Of a proposal, its words go; the revisions of the pages, which are purged by themselves, stay.
      const left = (await holds(b)).map((r) => r.t)
      assert.deepEqual(what === 'page' ? left : left.filter((t) => t !== 'revision'), [], what)
      const now = await whole(b)
      assert.deepEqual(await undo(sleep), { alreadyUndone: true })
      assert.deepEqual(await notAsWas(b, now), [])
    }
  })

  describe('its comment', () => {
    it('is one correction, for whoever did it, that the changes name', async () => {
      const { b, sleep } = await slept(2, async (b) => {
        await does(b, [edit('p/0', 1)])
        await does(b, [edit('p/1', 1)])
      })
      const out = await undo(sleep, { comment: 'It was better before.' })
      const e = await w.db.query(
        "SELECT id, title, content, applies_to FROM entries WHERE brain_id = $1 AND type = 'correction'",
        [b.id],
      )
      assert.deepEqual(
        [e.length, e[0]?.id, e[0]?.title, e[0]?.applies_to],
        [1, out.correction, 'Undone: Sleep', 'Cole'],
      )
      const of = await w.db.query(
        'SELECT correction_id AS c, comment FROM wiki_changes WHERE brain_id = $1',
        [b.id],
      )
      // Its words are kept with one of them.
      assert.equal(of.filter((r) => r.comment !== null).length, 1)
      assert.deepEqual(
        of.map((r) => r.c),
        [out.correction, out.correction],
      )
    })

    it('goes with the purge of any of the proposals it was said of', async () => {
      const boss = await w.web((await w.person(`Bo-${Date.now()}`, { isAdmin: true })).id)
      for (const which of [0, 1]) {
        const { b, sleep } = await slept(2, async (b) => {
          await does(b, [edit('p/0', 1)])
          await does(b, [edit('p/1', 1)])
        })
        const said = 'It says that Zoe holds the keys.'
        const out = await undo(sleep, { comment: said })
        const ids = await w.db.query(
          'SELECT proposal_id AS id FROM wiki_changes WHERE brain_id = $1 ORDER BY sleep_order',
          [b.id],
        )
        ok(await w.callWeb(boss, 'POST', `/v1/proposals/${ids[which]?.id}/purge`, { reason: 'Private.' }))
        const where = await w.db.query(
          `SELECT 'entry' AS t FROM entries WHERE brain_id = $1 AND content LIKE '%Zoe%'
           UNION ALL SELECT 'revision of it' FROM entry_revisions WHERE entry_id = $2
           UNION ALL SELECT 'change' FROM wiki_changes WHERE brain_id = $1 AND (comment LIKE '%Zoe%' OR correction_id IS NOT NULL)
           UNION ALL SELECT 'log' FROM wiki_log WHERE brain_id = $1 AND reason LIKE '%Zoe%'
           UNION ALL SELECT 'page' FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1 AND r.reason LIKE '%Zoe%'
           UNION ALL SELECT 'event' FROM events WHERE brain_id = $1 AND label LIKE '%Zoe%'
           UNION ALL SELECT 'health' FROM wiki_health_undone WHERE brain_id = $1 AND comment LIKE '%Zoe%'`,
          [b.id, out.correction],
        )
        assert.deepEqual(where, [], `${which}`)
      }
    })
  })

  it('whoever may not undo a change may not undo a Sleep, and outside the brain it does not exist', async () => {
    const { sleep } = await slept(1, async (b) => {
      await does(b, [edit('p/0', 1)])
    })
    const path = `/v1/sleeps/${sleep.id}/undo`
    const stranger = await w.person(`Sten-${Date.now()}`)
    refused(await w.call(rita.key, 'POST', path, {}), 403, 'web_only')
    refused(await w.call(cora.key, 'POST', path, {}), 403, 'web_only')
    refused(await w.callWeb(await w.web(cole.id), 'POST', path, {}), 403, 'forbidden')
    const none = await w.call(stranger.key, 'POST', '/v1/sleeps/slp_000000000000/undo', {})
    assert.equal((await w.call(stranger.key, 'POST', path, {})).text, none.text)
    refused(none as Call, 404, 'not_found')
  })
})
