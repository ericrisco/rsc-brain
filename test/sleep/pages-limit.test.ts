// The 20 pages of a Sleep (spec rsc-brain-sleep, S6, S11; plan §4): counted once each, whichever way it changes them, and
// what goes past them is refused whole. What it changes is kept as its own, and what waits for a person waits.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { type B, HOUR, type Json, type Sleep, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, ok, refused, pages, propose, write, edit, create, revision, cole, cora, fab } = kit

describe('the pages of a Sleep (S6, S11)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)
  const edits = (from: number, to: number, body?: string) =>
    range(from, to).map((i) => edit(`p/${i}`, 1, body))
  // How many pages it says it changed, as whoever does it is told.
  const changed = async (b: B, key = cole.key) => (await open(b, key)).sleep.pages
  const changes = async (b: B) =>
    (
      await w.db.query(
        'SELECT sleep_id FROM wiki_changes WHERE brain_id = $1 ORDER BY sleep_id NULLS FIRST',
        [b.id],
      )
    ).map((r) => r.sleep_id)
  const lastChange = async (b: B) =>
    (await w.db.one(
      'SELECT id, sleep_id FROM wiki_changes WHERE brain_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
      [b.id],
    )) as { id: string; sleep_id: string | null }
  const atOnce = (b: B, calls: (() => Promise<Call>)[]): Promise<Call[]> =>
    w.db
      .tx(async (db) => {
        await wikiTurn(db, b.id)
        const going = calls.map((f) => outside(f))
        assert.ok(await waitsFor(db, Promise.all(going), calls.length))
        return { going }
      })
      .then(({ going }) => Promise.all(going))

  it('S6: past 20 pages a change to another is refused with why, the 20 stay, and one of the 20 can change again', async () => {
    const b = await brain()
    await pages(b, 21)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, edits(0, 12)))
    ok(await propose(b, cole.key, edits(12, 20)))
    assert.deepEqual(await changed(b), { changed: 20, left: 0 })
    const e = refused(await propose(b, cole.key, edits(20, 21)), 409, 'sleep_full')
    assert.ok(e.message.includes('p/20') && !e.message.includes('p/19'), e.message)
    assert.match(e.howToProceed, /left/)
    assert.deepEqual(e.pages, ['p/20'])
    for (const i of [0, 19]) assert.equal(await revision(b, `p/${i}`), 2)
    assert.equal(await revision(b, 'p/20'), 1)
    ok(await propose(b, cole.key, [edit('p/3', 2)]))
    assert.equal(await revision(b, 'p/3'), 3)
    assert.deepEqual(await changed(b), { changed: 20, left: 0 })
    assert.deepEqual(await changes(b), [sleep.id, sleep.id, sleep.id])
    // The one refused left no proposal either.
    const kept = await w.db.query('SELECT sleep_id FROM proposals WHERE brain_id = $1', [b.id])
    assert.deepEqual(
      kept.map((r) => r.sleep_id),
      [sleep.id, sleep.id, sleep.id],
    )
  })

  it('S6: one that goes past with 18 done is refused whole, however it is sent: proposed, written, decided or undone', async () => {
    const b = await brain()
    await pages(b, 21)
    await kit.letWrite(b, cole.key)
    // Before the Sleep: a change to undo, and one that waits on three pages.
    const old = ok(await propose(b, fab.key, edits(18, 21))) as { undo: string }
    for (const i of [18, 19, 20])
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/${i}`, { protected: true }))
    const held = ok(
      await propose(
        b,
        fab.key,
        range(18, 21).map((i) => edit(`p/${i}`, 2)),
      ),
    ) as {
      status: string
      proposal: { id: string }
    }
    assert.equal(held.status, 'held')
    await open(b, cole.key)
    ok(await write(b, cole.key, edits(0, 18)))
    const three = range(18, 21).map((i) => edit(`p/${i}`, 2))
    const review = ok(await w.call(cole.key, 'GET', `/v1/proposals/${held.proposal.id}/review?view=compact`))
    const fingerprint = String(JSON.parse(JSON.stringify(review)).fingerprint)
    for (const r of [
      await write(b, cole.key, three),
      await propose(b, cole.key, three),
      await w.call(cole.key, 'POST', `/v1/proposals/${held.proposal.id}/approve`, { fingerprint }),
      await w.call(cole.key, 'POST', `/v1/wiki/changes/${old.undo}/undo`, {}),
    ])
      assert.deepEqual(refused(r, 409, 'sleep_full').pages, ['p/18', 'p/19', 'p/20'])
    for (const i of [18, 19, 20]) assert.equal(await revision(b, `p/${i}`), 2)
    assert.deepEqual(await changed(b), { changed: 18, left: 2 })
    ok(await write(b, cole.key, three.slice(0, 2)))
    assert.deepEqual(await changed(b), { changed: 20, left: 0 })
  })

  it('each way of changing a page counts it: written, decided and undone', async () => {
    const b = await brain()
    await pages(b, 3)
    await kit.letWrite(b, cole.key)
    const old = ok(await propose(b, fab.key, edits(1, 2))) as { undo: string }
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/2`, { protected: true }))
    const held = ok(await propose(b, fab.key, edits(2, 3))) as { proposal: { id: string } }
    const { sleep } = await open(b, cole.key)
    ok(await write(b, cole.key, edits(0, 1)))
    assert.equal((await changed(b)).changed, 1)
    ok(await w.call(cole.key, 'POST', `/v1/wiki/changes/${old.undo}/undo`, {}))
    assert.equal((await changed(b)).changed, 2)
    const seen = ok(await w.call(cole.key, 'GET', `/v1/proposals/${held.proposal.id}/review?view=compact`))
    ok(
      await w.call(cole.key, 'POST', `/v1/proposals/${held.proposal.id}/approve`, {
        fingerprint: seen.fingerprint,
      }),
    )
    assert.equal((await changed(b)).changed, 3)
    assert.deepEqual(await changes(b), [null, sleep.id, sleep.id, sleep.id])
  })

  it('a merge is two pages, and a page split in three is three', async () => {
    const b = await brain()
    await pages(b, 3)
    await open(b, cole.key)
    ok(
      await propose(b, cole.key, [
        { op: 'merge', address: 'p/0', from: 'p/1', baseRevision: 1, body: 'Both.', reason: 'The same.' },
      ]),
    )
    assert.equal((await changed(b)).changed, 2)
    ok(await propose(b, cole.key, [edit('p/2', 1, 'Short.'), create('p/2/a'), create('p/2/b')]))
    assert.equal((await changed(b)).changed, 5)
  })

  // As many changes as these, already in it.
  const filled = async (b: B, id: string, many: number) => {
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order)
       SELECT 'chg_f' || n || right(id, 6), brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order + n
         FROM (SELECT * FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1) c, generate_series(1, $2::int) n`,
      [id, many - (await changes(b)).filter((x) => x === id).length],
    )
  }

  it('past 40 changes another is refused, however it is sent, and nothing of it is there; what it changed it may undo', async () => {
    const b = await brain()
    await pages(b, 4)
    await kit.letWrite(b, cole.key)
    const old = ok(await propose(b, fab.key, edits(2, 3))) as { undo: string }
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/3`, { protected: true }))
    const held = ok(await propose(b, fab.key, edits(3, 4))) as { proposal: { id: string } }
    const { sleep } = await open(b, cole.key)
    const mine = ok(await propose(b, cole.key, edits(0, 1))) as { undo: string }
    await filled(b, sleep.id, 39)
    ok(await propose(b, cole.key, edits(1, 2)))
    const all = async () =>
      JSON.stringify(
        await Promise.all(
          ['wiki_changes', 'pages', 'proposals', 'wiki_log', 'sleeps', 'events', 'proposal_ops'].map((t) =>
            w.db.query(
              t === 'proposal_ops'
                ? 'SELECT to_jsonb(o) AS r FROM proposal_ops o JOIN proposals p ON p.id = o.proposal_id WHERE p.brain_id = $1 ORDER BY 1'
                : `SELECT to_jsonb(t) AS r FROM ${t} t WHERE brain_id = $1 ORDER BY 1`,
              [b.id],
            ),
          ),
        ),
      )
    const was = await all()
    const seen = ok(await w.call(cole.key, 'GET', `/v1/proposals/${held.proposal.id}/review?view=compact`))
    // A page it already changed, and one it did not.
    for (const r of [
      await propose(b, cole.key, [edit('p/1', 2)]),
      await write(b, cole.key, [edit('p/2', 2)]),
      await w.call(cole.key, 'POST', `/v1/proposals/${held.proposal.id}/approve`, {
        fingerprint: seen.fingerprint,
      }),
      await w.call(cole.key, 'POST', `/v1/wiki/changes/${old.undo}/undo`, {}),
    ]) {
      const e = refused(r, 409, 'sleep_full')
      assert.match(e.message, /40 changes/)
      // What to do now: close it, and leave the rest noted.
      assert.match(e.howToProceed, /Close this Sleep now/)
      assert.match(e.howToProceed, /"left"/)
    }
    assert.equal(await all(), was)
    // What it did itself it may take back, and that too, whichever number it is.
    const undone = await w.call(cole.key, 'POST', `/v1/wiki/changes/${mine.undo}/undo`, {
      overwrite: ['p/0'],
    })
    ok(undone)
    assert.equal((await changes(b)).filter((x) => x === sleep.id).length, 41)
    refused(await propose(b, cole.key, [edit('p/1', 2)]), 409, 'sleep_full')
  })

  it('undoing a change of its own spends none of the 40; undoing that undo does, so nobody passes them by going round', async () => {
    const b = await brain()
    await pages(b, 2)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const undo = async (id: unknown) => {
      const r = await w.call(cole.key, 'POST', `/v1/wiki/changes/${id}/undo`, {})
      const last = await w.db.one(
        'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1',
        [sleep.id],
      )
      return { ...r, change: last?.id }
    }
    const first = ok(await propose(b, cole.key, edits(0, 1))) as { undo: string }
    const back = await undo(first.undo)
    ok(back)
    // 38 of another page, and with the first one 39: the undo is none of them.
    const other = ok(await propose(b, cole.key, edits(1, 2))) as { undo: string }
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order)
       SELECT 'chg_g' || n || right(id, 6), brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order + n
         FROM (SELECT * FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1) c, generate_series(1, 37) n`,
      [sleep.id],
    )
    // The 40th, that brings the first change back; taking it away again would be one more.
    const again = await undo(back.change)
    ok(again)
    refused(await propose(b, cole.key, [edit('p/1', 2)]), 409, 'sleep_full')
    refused(await undo(again.change), 409, 'sleep_full')
    assert.equal(await revision(b, 'p/0'), 4)
    // One that it made and is there still is undone whole, as ever.
    ok(await undo(other.undo))
    assert.equal(await revision(b, 'p/1'), 3)
  })

  it('it undoes its own changes 40 times and no more, part by part or whole: that is not a way round either', async () => {
    const b = await brain()
    await pages(b, 3)
    const { sleep } = await open(b, cole.key)
    await kit.letWrite(b, cole.key)
    const three = ok(await propose(b, cole.key, edits(0, 3))) as { undo: string }
    const undo = (id: unknown, o: Json = {}) => w.call(cole.key, 'POST', `/v1/wiki/changes/${id}/undo`, o)
    const last = async () =>
      (
        await w.db.one('SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC LIMIT 1', [
          sleep.id,
        ])
      )?.id
    ok(await undo(three.undo, { parts: [0] }))
    // As many more of these as leave room for one, of the 40.
    const own = await w.db.one(
      `SELECT c.id, c.log_id, x.revision_after AS n, x.page_id FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id WHERE c.id = $1`,
      [await last()],
    )
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, sleep_order)
       SELECT 'chg_u' || n || right(id, 6), brain_id, log_id, actor_id, credential_id, key_name, created_at, sleep_id, 100 + n
         FROM wiki_changes, generate_series(1, 38) n WHERE id = $1`,
      [own?.id],
    )
    await w.db.query(
      `INSERT INTO wiki_change_parts (change_id, part, page_id, created, revision_before, revision_after, address_after, state)
       SELECT c.id, 0, $2, false, 1, $3, 'p/0', 'applied' FROM wiki_changes c WHERE c.id LIKE 'chg_u%' AND sleep_id = $1`,
      [sleep.id, own?.page_id, own?.n],
    )
    ok(await undo(three.undo, { parts: [1] }))
    const e = refused(await undo(three.undo, { parts: [2] }), 409, 'sleep_full')
    assert.match(e.message, /undoes its own changes 40 times/)
    assert.match(e.howToProceed, /Close this Sleep now/)
    assert.match(e.howToProceed, /a curator undoes all of it/)
    assert.equal(await revision(b, 'p/2'), 2)
    // What it changes is counted apart: it has made one.
    ok(await propose(b, cole.key, [edit('p/2', 2)]))
  })

  it('each of its 40 changes may be undone whole: none of these is refused', async () => {
    const b = await brain()
    await pages(b, 1)
    await kit.letWrite(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const made: string[] = []
    for (let i = 1; i <= 40; i++)
      made.push(String(ok(await propose(b, cole.key, [edit('p/0', i, `Text ${i}.`)])).undo))
    refused(await propose(b, cole.key, [edit('p/0', 41)]), 409, 'sleep_full')
    for (const id of made.reverse())
      ok(await w.call(cole.key, 'POST', `/v1/wiki/changes/${id}/undo`, { overwrite: ['p/0'] }))
    assert.equal((await changes(b)).length, 80)
    ok(await kit.undoSleep(sleep.id))
    const page = await w.db.one('SELECT body FROM pages WHERE brain_id = $1', [b.id])
    assert.equal(page?.body, 'Text of p/0.')
  })

  it('two writes at once with 18 done: one goes in, and the other is refused', async () => {
    const b = await brain()
    await pages(b, 22)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, edits(0, 18)))
    const both = await atOnce(b, [
      () => propose(b, cole.key, edits(18, 20)),
      () => propose(b, cole.key, edits(20, 22)),
    ])
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409])
    refused(both.find((r) => r.status === 409) as Call, 409, 'sleep_full')
    assert.equal(((await kit.row(sleep.id)).page_ids as string[]).length, 20)
    const written = await Promise.all(range(18, 22).map((i) => revision(b, `p/${i}`)))
    assert.deepEqual([...written].sort(), [1, 1, 2, 2])
  })

  it('a close that crosses a write: the write is of the Sleep, or comes after it, and what it says it changed is that', async () => {
    for (const first of ['write', 'close']) {
      const b = await brain()
      await pages(b, 1)
      const { sleep } = await open(b, cole.key)
      const calls = {
        write: () => propose(b, cole.key, edits(0, 1)),
        close: () => kit.tryDone(sleep.id, cole.key),
      }
      const order = first === 'write' ? [calls.write, calls.close] : [calls.close, calls.write]
      const both = await w.db
        .tx(async (db) => {
          await wikiTurn(db, b.id)
          // One behind the other, in this order.
          const one = outside(order[0] as () => Promise<Call>)
          assert.ok(await waitsFor(db, one))
          const two = outside(order[1] as () => Promise<Call>)
          assert.ok(await waitsFor(db, two, 2))
          return { going: [one, two] }
        })
        .then(({ going }) => Promise.all(going))
      for (const r of both) ok(r)
      const closed = both.find((r) => r.body.sleep)?.body.sleep as Sleep
      const of = (await lastChange(b)).sleep_id
      assert.deepEqual([of, closed.pages.changed], first === 'write' ? [sleep.id, 1] : [null, 0], first)
      assert.equal(((await kit.row(sleep.id)).page_ids as string[]).length, closed.pages.changed)
    }
  })

  it('once its 2 hours are over, what does not name it is ordinary; what does is still of it, until somebody takes it', async () => {
    const b = await brain()
    await pages(b, 4)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, edits(0, 1)))
    w.advance(2 * HOUR)
    ok(await propose(b, cole.key, edits(1, 2)))
    assert.equal((await lastChange(b)).sleep_id, null)
    w.advance(1000)
    ok(await propose(b, cole.key, edits(2, 3), { session: sleep.session }))
    assert.equal((await lastChange(b)).sleep_id, sleep.id)
    const taken = (await open(b, fab.key)).sleep
    refused(await propose(b, cole.key, edits(3, 4), { session: sleep.session }), 409, 'sleep_ended')
    assert.equal(await revision(b, 'p/3'), 1)
    // What the first one changed stays together, apart from the pages of the second.
    assert.deepEqual([(await kit.row(sleep.id)).state, taken.pages.changed], ['left', 0])
    assert.equal(((await kit.row(sleep.id)).page_ids as string[]).length, 2)
    w.advance(1000)
    ok(await propose(b, cole.key, edits(3, 4)))
    assert.equal((await lastChange(b)).sleep_id, null)
  })

  it('what the same key does in another session that it names is not of the Sleep, nor what other keys do', async () => {
    const b = await brain()
    await pages(b, 5)
    const mine = await kit.session(b, cole.key)
    const theirs = await kit.session(b, fab.key)
    const { sleep } = await open(b, cole.key)
    ok(await propose(b, cole.key, edits(0, 1), { session: mine }))
    ok(await propose(b, fab.key, edits(1, 2)))
    assert.deepEqual(await changes(b), [null, null])
    // A session that is not theirs, or is over, says nothing: it is of the Sleep.
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${mine}/end`))
    for (const [i, session] of [mine, theirs, 'ses_000000000000'].entries())
      ok(await propose(b, cole.key, edits(i + 2, i + 3), { session }))
    assert.equal(((await kit.row(sleep.id)).page_ids as string[]).length, 3)
  })

  it('a connection that changes its key halfway is held to the same: its pages, its group and what it may not do', async () => {
    const b = await brain()
    await pages(b, 21)
    const first = await w.app(cole.id, [b.id])
    const { sleep } = await open(b, first)
    ok(await propose(b, first, edits(0, 19)))
    const second = await kit.refreshed(first)
    ok(await propose(b, second, edits(19, 20)))
    assert.deepEqual(await changes(b), [sleep.id, sleep.id])
    refused(await propose(b, second, edits(20, 21)), 409, 'sleep_full')
    const mine = await kit.entry(b, second, 'Mine')
    refused(
      await w.call(second, 'POST', `/v1/entries/${mine}/forget`, { reason: 'Old.' }),
      403,
      'sleep_may_not',
    )
    assert.deepEqual(await changed(b, second), { changed: 20, left: 0 })
  })

  it('a session of the caller in another brain says nothing here, nor does the Sleep of another brain', async () => {
    const [a, b] = [await brain(), await brain()]
    await pages(b, 2)
    const there = (await open(a, cole.key)).sleep
    const elsewhere = await kit.session(a, cole.key)
    ok(await propose(b, cole.key, edits(0, 1), { session: there.session }))
    assert.deepEqual(await changes(b), [null])
    const { sleep } = await open(b, cole.key)
    for (const session of [elsewhere, there.session])
      ok(await propose(b, cole.key, [edit('p/1', await revision(b, 'p/1'))], { session }))
    assert.deepEqual(await changes(b), [null, sleep.id, sleep.id])
    assert.deepEqual((await kit.row(there.id)).page_ids, [])
  })

  it('writing, deciding, returning, saving with a date and purging take the session they name', async () => {
    const boss = await w.person('Ada', { isAdmin: true })
    const b = await brain()
    await w.member(b.slug, boss.id, 'curator')
    await pages(b, 4)
    await kit.letWrite(b, boss.key)
    for (const i of [1, 2, 3])
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/${i}`, { protected: true }))
    const held = async (i: number) =>
      (ok(await propose(b, fab.key, edits(i, i + 1))).proposal as { id: string }).id
    const [one, two, three] = [await held(1), await held(2), await held(3)]
    const mine = { session: await kit.session(b, boss.key) }
    const hours = { topic: 'port/hours', sessionId: mine.session }
    const kept = await kit.entry(b, boss.key, 'Hours', hours)
    const { sleep } = await open(b, boss.key)
    const decide = async (id: string, what: 'approve' | 'return', o: Json) => {
      const { fingerprint } = ok(await w.call(boss.key, 'GET', `/v1/proposals/${id}/review?view=compact`))
      return w.call(boss.key, 'POST', `/v1/proposals/${id}/${what}`, { fingerprint, ...o })
    }
    ok(await write(b, boss.key, edits(0, 1), mine))
    ok(await decide(one, 'approve', mine))
    ok(await decide(two, 'return', { comment: 'No.', ...mine }))
    assert.deepEqual(await changes(b), [null, null])
    const dated = { ...hours, content: 'From nine.', expiresAt: '2027-01-01' }
    assert.equal(await kit.entry(b, boss.key, 'Hours', dated), kept)
    // Without it, all of them are of the Sleep.
    const purge = (o: Json) =>
      w.call(boss.key, 'POST', `/v1/entries/${kept}/purge`, { reason: 'Private.', ...o })
    refused(await decide(three, 'return', { comment: 'No.' }), 403, 'sleep_may_not')
    refused(await purge({}), 403, 'sleep_may_not')
    ok(await purge(mine))
    ok(await decide(three, 'approve', {}))
    assert.deepEqual(await changes(b), [null, null, sleep.id])
  })

  it('a retry with the same request key counts once, and is answered the same once the Sleep is over', async () => {
    const b = await brain()
    await pages(b, 1)
    const { sleep } = await open(b, cole.key)
    const send = () => propose(b, cole.key, edits(0, 1), { requestKey: 'k', session: sleep.session })
    const one = ok(await send())
    assert.deepEqual((ok(await send()) as Json).pages, one.pages)
    assert.equal((await changed(b)).changed, 1)
    w.advance(2 * HOUR)
    await open(b, fab.key)
    assert.deepEqual((ok(await send()) as Json).pages, one.pages)
  })

  it('S11: on a page a person protected or corrected it waits, the rest applies, and closing says what waits', async () => {
    const b = await brain()
    await pages(b, 3)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/0`, { protected: true }))
    ok(
      await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, {
        title: 'It is so',
        content: 'As I say.',
        page: 'p/1',
      }),
    )
    const { sleep } = await open(b, cole.key)
    const r = ok(await propose(b, cole.key, edits(0, 3))) as {
      status: string
      held: { op: number }[]
      proposal: { id: string }
    }
    assert.deepEqual([r.status, r.held.map((h) => h.op)], ['applied', [0, 1]])
    assert.deepEqual(await Promise.all([0, 1, 2].map((i) => revision(b, `p/${i}`))), [1, 1, 2])
    assert.equal((await changed(b)).changed, 1)
    const out = await kit.done(sleep.id, cole.key, { left: 'Look at p/0.' })
    assert.deepEqual(out.waiting, [r.proposal.id])
    // What a person approves of it is theirs.
    const review = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${r.proposal.id}/review`))
    ok(
      await w.callWeb(cora.web, 'POST', `/v1/proposals/${r.proposal.id}/approve`, {
        fingerprint: review.fingerprint,
      }),
    )
    assert.equal(await revision(b, 'p/0'), 2)
    assert.equal(((await kit.row(sleep.id)).page_ids as string[]).length, 1)
    assert.deepEqual(await changes(b), [sleep.id])
  })

  it('closing says every proposal that waits, also one that waits whole, and none that was applied', async () => {
    const b = await brain()
    await pages(b, 2)
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/0`, { protected: true }))
    const { sleep } = await open(b, cole.key)
    const whole = ok(await propose(b, cole.key, edits(0, 1))) as { status: string; proposal: { id: string } }
    assert.equal(whole.status, 'held')
    ok(await propose(b, cole.key, edits(1, 2)))
    assert.deepEqual((await kit.done(sleep.id, cole.key)).waiting, [whole.proposal.id])
  })

  it('S11: also what a key with the permission writes over a person’s correction', async () => {
    const b = await brain()
    await pages(b, 2)
    await kit.letWrite(b, cole.key)
    const correction = { title: 'It is so', content: 'As I say.', page: 'p/0' }
    ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, correction))
    const { sleep } = await open(b, cole.key)
    const r = ok(await write(b, cole.key, edits(0, 2))) as { proposalId: string }
    assert.deepEqual([await revision(b, 'p/0'), await revision(b, 'p/1')], [1, 2])
    const kept = await w.db.one('SELECT sleep_id FROM proposals WHERE id = $1', [r.proposalId])
    assert.equal(kept?.sleep_id, sleep.id)
    assert.deepEqual((await kit.done(sleep.id, cole.key)).waiting, [r.proposalId])
  })

  describe('the notes it joins', () => {
    const relate = (b: B, from: string, to: string, o: Json = {}, key = cole.key) =>
      w.call(key, 'POST', `/v1/brains/${b.slug}/relations`, { from, to, kind: 'supersedes', ...o })
    const sleepOfRelation = async (r: Call) =>
      (await w.db.one('SELECT sleep_id FROM relations WHERE id = $1', [(ok(r).relation as Json).id]))
        ?.sleep_id

    it('are kept as its own, and those joined outside it are not', async () => {
      const b = await brain()
      const e: string[] = []
      for (const t of ['a', 'b', 'c', 'd']) e.push(await kit.entry(b, cole.key, t))
      const [x, y, z, v] = e as [string, string, string, string]
      const mine = await kit.session(b, cole.key)
      const { sleep } = await open(b, cole.key)
      assert.equal(await sleepOfRelation(await relate(b, x, y)), sleep.id)
      assert.equal(await sleepOfRelation(await relate(b, x, z, { session: mine })), null)
      assert.equal(await sleepOfRelation(await relate(b, x, v, {}, fab.key)), null)
    })

    it('200 at most: past them it is told to close, and what else is said of two entries goes on', async () => {
      const b = await brain()
      const e: string[] = []
      for (const t of ['a', 'b', 'c', 'd', 'e']) e.push(await kit.entry(b, cole.key, t))
      const [x, y, z, v, n] = e as [string, string, string, string, string]
      const { sleep } = await open(b, cole.key)
      ok(await relate(b, x, y))
      // As if it had joined these too.
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at,
           updated_at, superseded_by)
         SELECT id || 'n' || i, brain_id, session_id, type, 'T' || i, 'C' || i, author_id, credential_id, id || i, created_at, updated_at, id
           FROM entries, generate_series(1, 198) i WHERE id = $1`,
        [x],
      )
      await w.db.query(
        `INSERT INTO relations (id, brain_id, from_id, to_id, kind, status, created_by, credential_id, created_at, sleep_id)
         SELECT r.id || i, r.brain_id, r.from_id, r.from_id || 'n' || i, r.kind, r.status, r.created_by, r.credential_id, r.created_at, r.sleep_id
           FROM relations r, generate_series(1, 198) i WHERE r.sleep_id = $1`,
        [sleep.id],
      )
      // What it said of two entries that is no joining, and one taken apart again, are none of them.
      for (const [i, said] of ["'contradicts', 'active'", "'supersedes', 'rejected'"].entries())
        await w.db.query(
          `INSERT INTO relations (id, brain_id, from_id, to_id, kind, status, created_by, credential_id, created_at, sleep_id)
           SELECT id || 'no' || $2::text, brain_id, to_id, $3, ${said}, created_by, credential_id, created_at, sleep_id
             FROM relations WHERE sleep_id = $1 ORDER BY id LIMIT 1`,
          [sleep.id, i, v],
        )
      // 199: of two at once, one goes in.
      const both = await kit.oneByOneOf(
        (db) => db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`supersede:${b.id}`]),
        [() => relate(b, x, z), () => relate(b, v, n)],
      )
      assert.deepEqual(both.map((r) => r.status).sort(), [201, 409])
      const e409 = refused(both.find((r) => r.status === 409) as Call, 409, 'sleep_full')
      assert.match(e409.message, /joins 200 entries at most/)
      assert.match(e409.howToProceed, /Close this Sleep now \(brain_sleep_done\)/)
      assert.match(e409.howToProceed, /"left"/)
      const lost = await w.db.query(
        'SELECT id FROM entries WHERE brain_id = $1 AND superseded_by IS NOT NULL',
        [b.id],
      )
      assert.equal(lost.length, 200)
      // What joins nothing, and what is not of the Sleep.
      ok(await relate(b, z, v, { kind: 'contradicts' }))
      ok(await relate(b, y, n, {}, fab.key))
      await kit.done(sleep.id, cole.key)
      const out = ok(await kit.undoSleep(sleep.id))
      assert.equal((out.separated as Json[]).length, 200)
    })

    it('joining two while a change of the same Sleep that cites others is applied: neither waits for the other for ever', async () => {
      const b = await brain()
      const e: string[] = []
      for (const t of ['a', 'b', 'c', 'd']) e.push(await kit.entry(b, cole.key, t))
      const [x, y, z, v] = e.sort() as [string, string, string, string]
      const { sleep } = await open(b, cole.key)
      const cites = (address: string) => create(address, { sources: [{ entryId: x }, { entryId: y }] })
      const change = await w.db
        .tx(async (db) => {
          // The change has written its pages and counted them, and waits for the first entry it cites.
          await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [x])
          const going = outside(() => propose(b, cole.key, [cites('p/a')]))
          assert.ok(await waitsFor(db, going))
          const joins = outside(() => relate(b, y, z))
          assert.equal(await waitsFor(db, joins, 2), false, 'it does not wait for the change')
          return { going, joins }
        })
        .then(async ({ going, joins }) => {
          assert.equal(await sleepOfRelation(await joins), sleep.id)
          return going
        })
      ok(change)
      // And many of each, over the same entries, in whatever order they come.
      for (let i = 0; i < 10; i++)
        for (const r of await Promise.all([
          propose(b, cole.key, [cites(`q/${i}`)]),
          relate(b, i % 2 ? x : y, i % 2 ? y : x, { kind: 'not_related' }),
          relate(b, v, x, { kind: 'contradicts' }),
        ]))
          ok(r)
    })
  })
})
