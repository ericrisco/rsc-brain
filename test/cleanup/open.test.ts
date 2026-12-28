// Opening a cleanup with the permission of a person, and until when it is good (spec rsc-brain-cleanup-with-permission, L1,
// L2, L4, L6, L10; plan §2.3, §2.4): it covers what was on the list, as it was, in the calls that name its session.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { permitFor } from '../../src/domain/wiki/permit.ts'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json } from '../sleep/kit.ts'
import { cleanupKit, type Opened, WORDS } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  clean,
  cole,
  cora,
  correct,
  create,
  different,
  edit,
  end,
  idOf,
  list,
  mark,
  ok,
  permit,
  protect,
  refused,
  settings,
  tryClean,
  waits,
} = kit

describe('a cleanup with the permission of a person', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  // Two pages, one of them with a proposal that waits, and the other with something to fix.
  const blocked = async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await byHand(b, create('sick', { body: 'See [[nowhere]] and [[law]].' }))
    await byHand(b, create('other', { links: [{ kind: 'contradicts', to: 'sick' }] }))
    for (const a of ['law', 'sick']) await protect(b, a)
    return { b, proposal: await waits(b, [edit('law', 1)]), sick: await idOf(b, 'sick') }
  }
  const covers = async (b: B, session: string | undefined, key?: string) => {
    const p = await permit(b, session, key)
    return p && [[...p.proposals.keys()], [...p.pages.keys()]]
  }
  const rowsOf = async (b: B) =>
    w.db.query('SELECT how, scope, words, seen_in FROM cleanup_permits WHERE brain_id = $1 ORDER BY at, id', [
      b.id,
    ])

  it('L1: with all of the list it opens one, for a key with no standing permission, and says what it covers', async () => {
    const { b, proposal, sick } = await blocked()
    const o = await clean(b)
    assert.deepEqual([o.sleep.kind, o.sleep.state, o.resumed, o.again], ['cleanup', 'open', false, []])
    assert.deepEqual(o.sleep.pages, { changed: 0, left: 100 })
    assert.deepEqual(
      [o.permit.proposals, o.permit.pages, o.permit.how, o.permit.until],
      [[proposal], [{ id: sick, address: 'sick' }], 'told', o.sleep.until],
    )
    assert.match(o.guide, /Name "session" in every call/)
    assert.deepEqual(await rowsOf(b), [{ how: 'told', scope: 'all', words: WORDS, seen_in: null }])
    assert.deepEqual(await covers(b, o.sleep.session), [[proposal], [sick]])
    // The log of the administration says that it was opened, and never the words.
    const line = await w.db.one(
      "SELECT target, detail FROM audit WHERE action = 'cleanup.open' AND brain_id = $1",
      [b.id],
    )
    assert.deepEqual({ ...line }, { target: o.sleep.id, detail: 'told; 1 proposals and 1 pages' })
    for (const table of ['audit', 'events', 'request_keys', 'wiki_log'])
      assert.equal(
        (await w.db.query(`SELECT 1 FROM ${table} x WHERE x::text LIKE '%${WORDS}%'`)).length,
        0,
        table,
      )
  })

  it('for a part, it covers that part', async () => {
    const { b, proposal, sick } = await blocked()
    const o = await clean(b, [sick])
    assert.deepEqual([o.permit.proposals, o.permit.pages.map((p) => p.id)], [[], [sick]])
    assert.deepEqual(await covers(b, o.sleep.session), [[], [sick]])
    assert.equal((await rowsOf(b))[0]?.scope, 'some')
    // The person agrees to the rest: the same cleanup, with no more time.
    w.advance(HOUR)
    const { list: l } = await list(b)
    const more = ok(await tryClean(b, { list: l.id, items: [proposal] })) as unknown as Opened
    assert.deepEqual([more.resumed, more.sleep.id, more.permit.until], [true, o.sleep.id, o.sleep.until])
    assert.deepEqual(await covers(b, o.sleep.session), [[proposal], [sick]])
  })

  it('it joins the Sleep that the key is doing, which goes on being one; not that of somebody else', async () => {
    const { b, sick } = await blocked()
    const { sleep } = await kit.open(b, cora.key)
    w.advance(HOUR)
    const o = await clean(b)
    assert.deepEqual([o.resumed, o.sleep.id, 'kind' in o.sleep], [true, sleep.id, false])
    assert.equal(o.sleep.until, sleep.until)
    assert.deepEqual((await covers(b, sleep.session))?.[1], [sick])
    assert.deepEqual(o.sleep.pages, { changed: 0, left: 20 })

    const other = await blocked()
    await kit.open(other.b, cole.key)
    const { list: l } = await list(other.b)
    const was = await kit.rows()
    refused(await tryClean(other.b, { list: l.id, items: 'all' }), 409, 'sleep_taken')
    assert.deepEqual(await kit.rows(), was)
  })

  it('what is sent wrong opens nothing', async () => {
    const { b, sick } = await blocked()
    const { list: l } = await list(b)
    const was = await kit.rows()
    for (const [body, what] of [
      [{ list: l.id, items: [] }, 'nothing'],
      [{ list: l.id }, 'no items'],
      [{ list: l.id, items: 'some' }, 'a word'],
      [{ list: l.id, items: 'all', words: ' ' }, 'no words'],
      [{ list: l.id, items: 'all', words: 'x'.repeat(501) }, 'too many words'],
      [{ items: 'all' }, 'no list'],
    ] as const)
      assert.equal(refused(await tryClean(b, body), 400, 'invalid_request').code, 'invalid_request', what)
    const e = refused(await tryClean(b, { list: l.id, items: [sick, 'prp_other'] }), 400, 'invalid_request')
    assert.deepEqual(e.problems, [{ id: 'prp_other' }])
    refused(await tryClean(b, { list: 'lst_000000000000', items: 'all' }), 409, 'list_over')
    // Who says that they were asked is not believed.
    const o = ok(
      await tryClean(b, { list: l.id, items: 'all', how: 'asked', answered: true }),
    ) as unknown as Opened
    assert.equal(o.permit.how, 'told')
    assert.deepEqual((await kit.rows()).sleeps, (was.sleeps as number) + 1)
  })

  it('a secret in the words is not kept', async () => {
    const { b } = await blocked()
    const secret = `ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}`
    await clean(b, 'all', { words: `yes, with ${secret}` })
    assert.doesNotMatch(String((await rowsOf(b))[0]?.words), /ghp_/)
  })

  it('L4: what changed since the person was shown it has no permission, and it says which', async () => {
    const changes: Record<string, (x: Awaited<ReturnType<typeof blocked>>) => Promise<unknown>> = {
      'the page was edited by hand': ({ b }) => byHand(b, edit('sick', 1)),
      'somebody corrected it': ({ b }) => correct(b, 'sick'),
      'its protection was taken off': ({ b }) => protect(b, 'sick', false),
      'a person said that it disagrees with another on purpose': async ({ b }) =>
        ok(
          await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/debates`, {
            a: 'sick',
            b: 'other',
            known: true,
          }),
        ),
      'a person marked something of it': async ({ b }) =>
        ok(
          await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/wiki/health/ok`, {
            kind: 'broken',
            ok: true,
            items: [{ address: 'sick', other: 'nowhere' }],
            reason: 'It will come.',
          }),
        ),
    }
    for (const [what, change] of Object.entries(changes)) {
      const x = await blocked()
      const { list: l } = await list(x.b)
      await change(x)
      const o = ok(await tryClean(x.b, { list: l.id, items: 'all' })) as unknown as Opened
      assert.deepEqual(o.again, [{ kind: 'page', id: x.sick }], what)
      assert.deepEqual([o.permit.proposals, o.permit.pages], [[x.proposal], []], what)
      assert.deepEqual(await covers(x.b, o.sleep.session), [[x.proposal], []], what)
    }
  })

  it('L4: nor a proposal that is another by now, or whose page is', async () => {
    const changes: Record<string, (x: Awaited<ReturnType<typeof blocked>>) => Promise<unknown>> = {
      'its page was edited': ({ b }) => byHand(b, edit('law', 1)),
      'its page was corrected': ({ b }) => correct(b, 'law'),
      'its author replaced it': async ({ b, proposal }) =>
        waits(b, [edit('law', 1)], { supersedes: proposal }),
      'its author withdrew it': async ({ proposal }) =>
        ok(await w.call(cole.key, 'POST', `/v1/proposals/${proposal}/withdraw`)),
      'a curator decided it': async ({ proposal }) => {
        const r = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${proposal}/review`)) as Json
        ok(
          await w.callWeb(cora.web, 'POST', `/v1/proposals/${proposal}/approve`, {
            fingerprint: r.fingerprint,
          }),
        )
      },
    }
    for (const [what, change] of Object.entries(changes)) {
      const x = await blocked()
      const { list: l } = await list(x.b)
      await change(x)
      const o = ok(await tryClean(x.b, { list: l.id, items: 'all' })) as unknown as Opened
      assert.deepEqual(o.again, [{ kind: 'proposal', id: x.proposal }], what)
    }
    // One that applied in part, and a person undid that part.
    {
      const b = await brain()
      for (const a of ['law', 'free']) await byHand(b, create(a))
      await protect(b, 'law')
      const r = ok(await kit.propose(b, cole.key, [edit('free', 1), edit('law', 1)])) as Json
      const { list: l } = await list(b)
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${r.undo}/undo`, {}))
      const e = refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed')
      assert.deepEqual(e.again, [{ kind: 'proposal', id: (r.proposal as Json).id }])
    }
    // One that goes against a page that a person corrected, and does not write in it.
    {
      const b = await brain()
      for (const a of ['law', 'free']) await byHand(b, create(a))
      await correct(b, 'law')
      const against = await waits(b, [
        { op: 'link', address: 'free', kind: 'contradicts', to: 'law', reason: 'It does.' },
      ])
      await waits(b, [edit('law', 1)])
      const { list: l } = await list(b)
      await byHand(b, edit('law', 1))
      const e = refused(await tryClean(b, { list: l.id, items: [against] }), 409, 'list_changed')
      assert.deepEqual(e.again, [{ kind: 'proposal', id: against }])
    }
    // A page that links to the one a merge takes in, and an address that somebody corrected with no page there.
    const b = await brain()
    for (const a of ['old', 'law']) await byHand(b, create(a))
    await byHand(b, create('linked', { links: [{ kind: 'related', to: 'old' }] }))
    await protect(b, 'law')
    const merge = await waits(b, [{ op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'So.' }])
    w.advance(1000)
    const makes = await waits(b, [create('new', { links: [{ kind: 'supersedes', to: 'law' }] })])
    const { list: l } = await list(b)
    await byHand(b, edit('linked', 1))
    await correct(b, 'new', 'Not that one.', true)
    const e = refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed')
    assert.deepEqual(
      e.again,
      [merge, makes].map((id) => ({ kind: 'proposal', id })),
    )
    assert.equal((await rowsOf(b)).length, 0, 'and with nothing left, none is opened')
    assert.equal((await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [b.id])).length, 0)
  })

  it('L4: with a purge in between, all of it has to be shown again; and one after it was opened takes the permission', async () => {
    const { b, proposal, sick } = await blocked()
    const about: Record<string, string> = { Zoe: 'about/one', Kim: 'about/two' }
    for (const [name, address] of Object.entries(about))
      await byHand(b, create(address, { body: `${name} wrote it. See [[law]].` }))
    const purge = async (text: string) => {
      const r = await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
        address: about[text],
        revision: 1,
        text: [text],
        reason: 'Private.',
      })
      assert.equal(r.status, 200, r.text)
    }
    const { list: l } = await list(b)
    await purge('Zoe')
    refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed')
    const o = await clean(b)
    assert.deepEqual(await covers(b, o.sleep.session), [[proposal], [sick]])
    await purge('Kim')
    const p = await permit(b, o.sleep.session)
    assert.deepEqual(
      [p?.proposals.size, p?.pages.size, [...(p?.lapsed ?? [])].sort()],
      [0, 0, [proposal, sick].sort()],
    )
    // Shown again, they are covered again.
    await clean(b)
    assert.deepEqual(await covers(b, o.sleep.session), [[proposal], [sick]])
    assert.equal((await permit(b, o.sleep.session))?.lapsed.size, 0)
  })

  it('a list is good for 2 hours, for the key it was given to, and until the next one', async () => {
    const { b } = await blocked()
    const first = (await list(b)).list.id
    const second = (await list(b)).list.id
    refused(await tryClean(b, { list: first, items: 'all' }), 409, 'list_over')
    refused(await tryClean(b, { list: second, items: 'all' }, await w.token(cora.id)), 409, 'list_over')
    w.advance(2 * HOUR)
    refused(await tryClean(b, { list: second, items: 'all' }), 409, 'list_over')
    const third = (await list(b)).list.id
    w.advance(2 * HOUR - 1)
    ok(await tryClean(b, { list: third, items: 'all' }))
  })

  it('L2: until it is closed, or its 2 hours are over, also for whoever names its session', async () => {
    const { b } = await blocked()
    const o = await clean(b)
    w.advance(2 * HOUR - 60_000)
    assert.ok(await covers(b, o.sleep.session))
    w.advance(2 * 60_000)
    assert.equal(await covers(b, o.sleep.session), null)
    // The Sleep itself still takes in what names it: the permission does not.
    assert.equal((await kit.row(o.sleep.id)).state, 'open')

    const again = await clean(b)
    assert.notEqual(again.sleep.id, o.sleep.id)
    assert.ok(await covers(b, again.sleep.session))
    await kit.done(again.sleep.id, cora.key)
    assert.equal(await covers(b, again.sleep.session), null)
  })

  it('only in the calls that name its session, with the key that opened it, in its brain', async () => {
    const { b } = await blocked()
    const o = await clean(b)
    assert.equal(await covers(b, undefined), null)
    assert.equal(await covers(b, await kit.session(b, cora.key)), null)
    assert.equal(await covers(b, o.sleep.session, await w.token(cora.id)), null, 'another key of hers')
    assert.equal(await covers(b, o.sleep.session, cole.key), null)
    const key = cora.key
    assert.equal(await covers(await brain(), o.sleep.session, key), null, 'another brain')
    assert.ok(await covers(b, o.sleep.session, key))
  })

  it('L6, L10: it stops at once when they curate no more, or when it is turned off, and nothing else is refused', async () => {
    const { b } = await blocked()
    const o = await clean(b)
    const key = cora.key
    await w.member(b.slug, cora.id, 'contributor')
    assert.equal(await covers(b, o.sleep.session, key), null)
    await w.member(b.slug, cora.id, 'curator')
    assert.ok(await covers(b, o.sleep.session, key))
    const set = async (on: boolean) =>
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { cleanupEnabled: on }))
    await set(false)
    assert.equal(await covers(b, o.sleep.session, key), null)
    await set(true)
    assert.ok(await covers(b, o.sleep.session, key))
  })

  it('L10: turned off, neither the list nor the cleanup, and it says where it is turned on', async () => {
    const { b } = await blocked()
    const { list: l } = await list(b)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { cleanupEnabled: false }))
    const was = await kit.rows()
    for (const r of [await kit.tryList(b), await tryClean(b, { list: l.id, items: 'all' })])
      assert.match(refused(r, 403, 'cleanup_off').howToProceed, /Settings/)
    assert.deepEqual(await kit.rows(), was)
  })

  it('a person stops it: its agent does not open another by itself, nor with the list from before', async () => {
    const { b } = await blocked()
    const o = await clean(b)
    const { list: l } = await list(b)
    w.advance(1000)
    ok(await end(o.sleep.id))
    assert.equal(await covers(b, o.sleep.session), null)
    assert.match(
      refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'sleep_stopped').message,
      /stopped that cleanup/,
    )
    refused(await tryClean(b, { list: l.id, items: 'all', again: true }), 409, 'list_over')
    w.advance(1000)
    const next = await clean(b, 'all', { again: true })
    assert.equal(next.resumed, false)
    // After a Sleep that they stopped, the same.
    await kit.done(next.sleep.id, cora.key)
    w.advance(1000)
    ok(await end((await kit.open(b, cora.key)).sleep.id))
    w.advance(1000)
    const { list: after } = await list(b)
    refused(await tryClean(b, { list: after.id, items: 'all' }), 409, 'sleep_stopped')
  })

  it('two that open at once are of one cleanup', async () => {
    const { b, proposal, sick } = await blocked()
    const { list: l } = await list(b)
    const both = await kit.oneByOne(b, [
      () => tryClean(b, { list: l.id, items: [proposal] }),
      () => tryClean(b, { list: l.id, items: [sick] }),
    ])
    const [x, y] = both.map((r) => ok(r) as unknown as Opened)
    assert.equal(x?.sleep.id, y?.sleep.id)
    assert.deepEqual([x?.resumed, y?.resumed], [false, true])
    assert.deepEqual(await covers(b, x?.sleep.session), [[proposal], [sick]])
  })

  const purgeEntry = async (id: string) =>
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }))

  it('L4: the purge of an entry counts as any other: before it opens, and while it is open', async () => {
    const { b, proposal, sick } = await blocked()
    const one = await kit.entry(b, cole.key, 'The harbour')
    const { list: l } = await list(b)
    await purgeEntry(one)
    refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed')
    const two = await kit.entry(b, cole.key, 'The lighthouse')
    const o = await clean(b)
    await purgeEntry(two)
    assert.deepEqual(await covers(b, o.sleep.session), [[], []])
    assert.deepEqual([...((await permit(b, o.sleep.session))?.lapsed ?? [])].sort(), [proposal, sick].sort())
  })

  it('words that waited behind the purge of the entry they quote are not kept', async () => {
    const { b } = await blocked()
    const said = 'the gates of the harbour stay shut from nine in the evening until dawn'
    const id = await kit.entry(b, cole.key, 'Harbour', { content: `Know that ${said}.` })
    const { list: l } = await list(b)
    const [purge, open] = await kit.oneByOne(b, [
      () => w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }),
      () => tryClean(b, { list: l.id, items: 'all', words: `Yes, ${said}.` }),
    ])
    assert.equal(purge?.status, 200)
    assert.match(refused(open as never, 409, 'purged_meanwhile').howToProceed, /written anew/)
    assert.deepEqual(await rowsOf(b), [])
  })

  it('L10: turning it off waits for whoever holds the permission, whether the brain had settings or not', async () => {
    for (const had of [false, true]) {
      const { b } = await blocked()
      if (had) await settings(b, { staleDays: 31 })
      const o = await clean(b)
      const c = { ...(await kit.ctxOf(cora.key)), session: o.sleep.session }
      const { off } = await w.db.tx(async (db) => {
        assert.ok(await permitFor({ ...c, db }, { ...b, status: 'active' } as never, true))
        const off = outside(() => settings(b, { cleanupEnabled: false }))
        assert.ok(await waitsFor(db, off), `with settings: ${had}`)
        return { off }
      })
      await off
      assert.equal(await covers(b, o.sleep.session), null)
    }
  })

  it('one list is for one cleanup: once that is over, by itself or by a person, it opens no other', async () => {
    const ways: Record<string, (o: Opened) => Promise<unknown>> = {
      closed: (o) => kit.done(o.sleep.id, cora.key),
      'out of time': async () => w.advance(2 * HOUR - 1000),
      stopped: (o) => end(o.sleep.id),
      undone: (o) => kit.undoSleep(o.sleep.id),
    }
    for (const [what, over] of Object.entries(ways)) {
      const { b } = await blocked()
      const { list: l } = await list(b)
      w.advance(2000)
      const o = ok(await tryClean(b, { list: l.id, items: 'all' })) as unknown as Opened
      // The list itself is still in its 2 hours, though the cleanup is not.
      if (what === 'out of time')
        await w.db.query('UPDATE cleanup_lists SET made_at = $2 WHERE brain_id = $1', [b.id, w.clock()])
      await over(o)
      if (what === 'out of time') w.advance(1000)
      const was = await kit.rows()
      refused(await tryClean(b, { list: l.id, items: 'all', again: true }), 409, 'list_over')
      assert.deepEqual(await kit.rows(), was, what)
      w.advance(1000)
      assert.equal((await clean(b, 'all', { again: true })).resumed, false, what)
    }
  })

  it('closed by its agent and undone by a person after another list: the one from before is no good either', async () => {
    const { b } = await blocked()
    const { list: l } = await list(b)
    const o = ok(await tryClean(b, { list: l.id, items: 'all' })) as unknown as Opened
    await kit.done(o.sleep.id, cora.key)
    ok(await kit.undoSleep(o.sleep.id))
    refused(await tryClean(b, { list: l.id, items: 'all', again: true }), 409, 'list_over')
  })

  it('the same request again, while it is open, adds nothing and gets the same answer', async () => {
    const { b, proposal, sick } = await blocked()
    const { list: l } = await list(b)
    await byHand(b, edit('law', 1))
    const first = ok(await tryClean(b, { list: l.id, items: 'all' })) as unknown as Opened
    const was = await kit.rows()
    const again = ok(await tryClean(b, { list: l.id, items: 'all' })) as unknown as Opened
    assert.deepEqual([again.permit, again.again, again.resumed], [first.permit, first.again, true])
    assert.deepEqual(again.again, [{ kind: 'proposal', id: proposal }])
    assert.deepEqual(await kit.rows(), was)
    // The same things by their names, in another order; and other things are another yes.
    const { b: c, proposal: p, sick: s } = await blocked()
    const { list: m } = await list(c)
    for (const items of [
      [p, s],
      [s, p],
    ])
      ok(await tryClean(c, { list: m.id, items }))
    assert.equal((await rowsOf(c)).length, 1)
    ok(await tryClean(c, { list: m.id, items: [s] }))
    assert.equal((await rowsOf(c)).length, 2)
    assert.ok(sick)
  })

  it('a person stops it: no key of whoever opened it opens another, until its 2 hours are over or they ask again', async () => {
    const { b } = await blocked()
    const other = await w.token(cora.id)
    const o = await clean(b)
    w.advance(1000)
    ok(await end(o.sleep.id))
    w.advance(1000)
    const open = async (key: string, more: Json = {}) =>
      tryClean(b, { list: (await list(b, [], key)).list.id, items: 'all', ...more }, key)
    assert.match(refused(await open(other), 409, 'sleep_stopped').message, /stopped that cleanup/)
    // A Sleep of that other key is as it was: each key is told of its own.
    await kit.done((await kit.open(b, other)).sleep.id, other)
    // Another curator is another person.
    const dora = await w.person('Dora')
    await w.member(b.slug, dora.id, 'curator')
    const hers = ok(await open(dora.key)) as unknown as Opened
    await kit.done(hers.sleep.id, dora.key)
    const next = ok(await open(other, { again: true })) as unknown as Opened
    await kit.done(next.sleep.id, other)
    w.advance(1000)
    ok(await open(cora.key))

    const { b: c } = await blocked()
    const first = await clean(c)
    ok(await end(first.sleep.id))
    w.advance(2 * HOUR)
    ok(await tryClean(c, { list: (await list(c)).list.id, items: 'all' }))
  })

  it('a list from before the stop is no good for another key of theirs either, nor one of the same moment', async () => {
    const { b } = await blocked()
    const other = await w.token(cora.id)
    const o = await clean(b)
    const { list: l } = await list(b, [], other)
    const { list: mine } = await list(b)
    ok(await end(o.sleep.id))
    refused(await tryClean(b, { list: l.id, items: 'all', again: true }, other), 409, 'list_over')
    refused(await tryClean(b, { list: mine.id, items: 'all', again: true }), 409, 'list_over')
    // That somebody else's was stopped says nothing of this one.
    const { b: c } = await blocked()
    const { list: m } = await list(c)
    w.advance(1000)
    ok(await end((await kit.open(c, cole.key)).sleep.id))
    ok(await tryClean(c, { list: m.id, items: 'all' }))
  })

  it('undoing one that changed nothing ends it, and its permission; a Sleep goes on', async () => {
    const { b } = await blocked()
    const o = await clean(b)
    assert.equal(ok(await kit.undoSleep(o.sleep.id)).alreadyUndone, true)
    const row = await kit.row(o.sleep.id)
    assert.deepEqual([row.state, row.stopped_by], ['left', cora.id])
    assert.equal(await covers(b, o.sleep.session), null)
    refused(await tryClean(b, { list: (await list(b)).list.id, items: 'all' }), 409, 'sleep_stopped')

    const { b: c } = await blocked()
    const { sleep } = await kit.open(c, cole.key)
    ok(await kit.undoSleep(sleep.id))
    assert.equal((await kit.row(sleep.id)).state, 'open')
    // Whoever may undo and may not end one does not end it so.
    const { b: d } = await blocked()
    const p = await clean(d)
    await kit.letWrite(d, cole.key)
    ok(await w.call(cole.key, 'POST', `/v1/sleeps/${p.sleep.id}/undo`, {}))
    assert.equal((await kit.row(p.sleep.id)).state, 'open')
  })

  it('a connected app is one key across those its refreshes hand out', async () => {
    const { b, sick } = await blocked()
    const first = await w.app(cora.id, [b.id])
    const k1 = typeof first === 'string' ? first : (first as { key: string }).key
    const { list: l } = await list(b, [], k1)
    const k2 = await kit.refreshed(k1)
    const o = ok(await tryClean(b, { list: l.id, items: 'all' }, k2)) as unknown as Opened
    assert.ok((await permit(b, o.sleep.session, await kit.refreshed(k2)))?.pages.has(sick))
  })

  it('what the permission holds is each thing as it was shown last', async () => {
    const { b, proposal, sick } = await blocked()
    const o = await clean(b)
    const of = async () =>
      (await permit(b, o.sleep.session)) as NonNullable<Awaited<ReturnType<typeof permit>>>
    const thing = (await of()).proposals.get(proposal)?.thing
    assert.match(String(thing?.version), /^[0-9a-f]{64}$/)
    assert.deepEqual(
      Object.values(thing?.pages ?? {}).map((s) => s.r),
      [1],
    )
    assert.ok(thing?.pages[await idOf(b, 'law')])
    const stored = await w.db.one('SELECT version FROM cleanup_permit_items WHERE target_id = $1', [proposal])
    assert.equal(stored?.version, thing?.version)
    w.advance(1000)
    await byHand(b, edit('sick', 1, 'See [[nowhere]] and [[law]] still.'))
    const { permit: later } = await clean(b)
    assert.deepEqual(
      [(await of()).pages.get(sick)?.state.r, (await of()).pages.get(sick)?.permit],
      [2, later.id],
    )
  })

  it('L4: what else changes a thing, and what does not', async () => {
    // A page that links since to the one a merge takes in.
    const b = await brain()
    for (const a of ['old', 'law']) await byHand(b, create(a))
    await protect(b, 'law')
    const merge = await waits(b, [{ op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'So.' }])
    const { list: l } = await list(b)
    await byHand(b, create('late', { links: [{ kind: 'related', to: 'old' }] }))
    assert.deepEqual(refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed').again, [
      { kind: 'proposal', id: merge },
    ])
    // The correction of the page, or of an address with no page, says another thing.
    const c = await brain()
    for (const a of ['law', 'port']) await byHand(c, create(a))
    await protect(c, 'law')
    const [of, there] = [await correct(c, 'port'), await correct(c, 'new', 'Not that one.', true)]
    const makes = await waits(c, [create('new'), edit('law', 1)])
    const { list: m } = await list(c, ['port'])
    for (const id of [of, there])
      ok(
        await w.callWeb(cora.web, 'PATCH', `/v1/entries/${id}`, {
          content: 'It is quite another thing.',
          baseRevision: 1,
        }),
      )
    assert.deepEqual(refused(await tryClean(c, { list: m.id, items: 'all' }), 409, 'list_changed').again, [
      { kind: 'proposal', id: makes },
      { kind: 'page', id: await idOf(c, 'port') },
    ])
    // A mark taken off and made again.
    const { b: d, sick } = await blocked()
    await mark(d, 'sick', 'nowhere')
    const { list: n } = await list(d, ['sick'])
    w.advance(5000)
    await mark(d, 'sick', 'nowhere', false)
    await mark(d, 'sick', 'nowhere', true, 'Of another day.')
    assert.deepEqual((ok(await tryClean(d, { list: n.id, items: 'all' })) as unknown as Opened).again, [
      { kind: 'page', id: sick },
    ])
    // What an agent marked changes nothing, nor a part that applied already and went on.
    const { b: e } = await blocked()
    await different(e, 'sick', 'law', 'k')
    const { list: q } = await list(e)
    await w.db.query(
      "UPDATE wiki_health_ok SET marked_at = marked_at + interval '1 day' WHERE brain_id = $1",
      [e.id],
    )
    assert.deepEqual((ok(await tryClean(e, { list: q.id, items: 'all' })) as unknown as Opened).again, [])
    const f = await brain()
    for (const a of ['law', 'free']) await byHand(f, create(a))
    await protect(f, 'law')
    ok(await kit.propose(f, cole.key, [edit('free', 1), edit('law', 1)]))
    const { list: g } = await list(f)
    await byHand(f, edit('free', 2, 'By hand.'))
    assert.deepEqual((ok(await tryClean(f, { list: g.id, items: 'all' })) as unknown as Opened).again, [])
  })

  it('500 characters of words are kept whole; and the event of one left half done calls it a cleanup', async () => {
    const { b } = await blocked()
    const o = await clean(b, 'all', { words: 'x'.repeat(500) })
    assert.equal(String((await rowsOf(b))[0]?.words).length, 500)
    ok(await end(o.sleep.id))
    const event = await w.db.one(
      "SELECT label FROM events WHERE kind = 'session.closed' AND target_id = $1",
      [o.sleep.session],
    )
    assert.equal(event?.label, 'Cleanup left half done')
  })

  it('purging the summary of a cleanup takes its own title for no text', async () => {
    for (const words of ['Cleanup', 'Yes, a "Cleanup" of all.']) {
      const { b } = await blocked()
      const o = await clean(b, 'all', { words })
      await kit.done(o.sleep.id, cora.key, { summary: 'It went through some private matter of the gates.' })
      const s = await w.db.one('SELECT summary_entry_id AS id FROM sessions WHERE id = $1', [o.sleep.session])
      await purgeEntry(String(s?.id))
      assert.equal((await rowsOf(b))[0]?.words, words)
    }
  })

  it('whoever curates no more while it waits for its turn opens nothing', async () => {
    const { b } = await blocked()
    const { list: l } = await list(b)
    const { going } = await w.db.tx(async (db) => {
      await wikiTurn(db, b.id)
      const going = outside(() => tryClean(b, { list: l.id, items: 'all' }))
      assert.ok(await waitsFor(db, going))
      await outside(() => w.member(b.slug, cora.id, 'contributor'))
      return { going }
    })
    refused(await going, 403, 'forbidden')
    assert.equal((await rowsOf(b)).length, 0)
    await w.member(b.slug, cora.id, 'curator')
  })
})
