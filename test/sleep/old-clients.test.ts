// Whoever opens no Sleep works as in v0.23.0 (spec rsc-brain-sleep, S14): the kind of work «sleep» of a session is only a
// label, a session named where it said nothing says nothing, and there are no limits of pages nor on what may be done.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { openMarks } from '../../src/domain/sleep-due.ts'
import { wikiHealth } from '../../src/domain/wiki/health.ts'
import { asAccount, session as makeSession, record } from '../evidence/helpers.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, ok, session, entry, cole, cora, fab } = kit

describe('whoever opens no Sleep (S14)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('a session of the kind «sleep», as many as they like: it opens no Sleep and stands in nobody’s way', async () => {
    const b = await brain()
    const mine = [
      await session(b, cole.key, { work: 'sleep' }),
      await session(b, cole.key, { work: 'sleep' }),
    ]
    await session(b, fab.key, { work: 'sleep' })
    assert.deepEqual(await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [b.id]), [])
    // It takes what its key writes, as always, and may forget.
    const e = await entry(b, cole.key, 'One')
    assert.ok(mine.includes(await kit.sessionOf(e)))
    ok(await w.call(cole.key, 'POST', `/v1/entries/${e}/forget`, { reason: 'Not so.' }))
    assert.equal((await open(b, fab.key)).resumed, false)
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${mine[0]}/summary`, { content: 'Done.' }))
  })

  it('it compiles and cares for the wiki past 20 pages, and nothing it does is of a Sleep, though another key does one', async () => {
    const b = await brain()
    await open(b, fab.key)
    const ops = Array.from({ length: 25 }, (_, i) => kit.create(`p/${i}`))
    const out = ok(await kit.propose(b, cole.key, ops, { maintenance: true, session: 'ses_000000000000' }))
    assert.equal((out.pages as Json[]).length, 25)
    // Whatever it said in "session", which these took no notice of, is no mistake now.
    for (const [i, session] of ['mine', 'x'.repeat(300), 42, null, { id: 1 }].entries())
      ok(await kit.propose(b, cole.key, [kit.edit(`p/${i}`, 1)], { session }))
    const e = await entry(b, cole.key, 'Two')
    ok(await w.call(cole.key, 'POST', `/v1/entries/${e}/forget`, { reason: 'Not so.' }))
    const of = await w.db.one(
      `SELECT (SELECT count(*)::int FROM wiki_changes WHERE brain_id = $1 AND sleep_id IS NULL) AS free,
              (SELECT count(*)::int FROM wiki_changes WHERE brain_id = $1) AS all`,
      [b.id],
    )
    assert.deepEqual({ ...of }, { free: 6, all: 6 })
  })

  // A merge of p/0 into p/1 by a key, undone by the key. `undid`: that undo, and the part of each page in it.
  const mergedAndBack = async () => {
    const b = await brain()
    await kit.pages(b, 3)
    await kit.letWrite(b, cole.key)
    await kit.byHand(b, { op: 'link', address: 'p/2', kind: 'related', to: 'p/0', reason: 'So.' })
    const was = await kit.whole(b)
    const merge = {
      op: 'merge',
      address: 'p/1',
      from: 'p/0',
      baseRevision: 1,
      body: 'Both.',
      reason: 'The same.',
    }
    ok(await kit.undoChange((ok(await kit.propose(b, cole.key, [merge])) as Json).undo, cole.key))
    assert.deepEqual(await kit.notAsWas(b, was), [])
    const parts = await w.db.query(
      `SELECT x.change_id, x.part, p.address FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id
         JOIN wiki_log l ON l.id = c.log_id AND l.kind = 'undo' JOIN pages p ON p.id = x.page_id WHERE c.brain_id = $1`,
      [b.id],
    )
    const part = (address: string) => Number(parts.find((x) => x.address === address)?.part)
    return { b, undid: String(parts[0]?.change_id), into: part('p/1'), from: part('p/0') }
  }
  const pageAt = async (b: B, address: string) => {
    const r = await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/pages/${address}`)
    return r.status === 200 ? String((r.body.page as Json).address) : r.status
  }
  const holder = async (b: B, address: string) =>
    (
      await w.db.one(
        'SELECT p.address FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 AND a.address = $2',
        [b.id, address],
      )
    )?.address

  it('the undo of a merge, undone in one of its two pages: the other holds its address still, and what is done to it is done to it', async () => {
    for (const by of ['a key', 'the web']) {
      const { b, undid, into } = await mergedAndBack()
      const path = `/v1/wiki/changes/${undid}/undo`
      const r =
        by === 'a key'
          ? await w.call(cole.key, 'POST', path, { parts: [into] })
          : await w.callWeb(cora.web, 'POST', path, { parts: [into] })
      assert.equal(r.status, 200, r.text)
      assert.deepEqual([await pageAt(b, 'p/0'), await pageAt(b, 'p/1')], ['p/0', 'p/1'], by)
      await kit.byHand(b, { op: 'status', address: 'p/0', status: 'stale', reason: 'Old.' })
      const states = await w.db.query(
        "SELECT address, status FROM pages WHERE brain_id = $1 AND address <> 'p/2' ORDER BY address",
        [b.id],
      )
      assert.deepEqual(
        states.map((x) => [x.address, x.status]),
        [
          ['p/0', 'stale'],
          ['p/1', 'current'],
        ],
        by,
      )
    }
  })

  it('and undone whole, it is merged again: its address, and who links there, lead to the page that took it in', async () => {
    const { b, undid, into, from } = await mergedAndBack()
    // Also asked by its two parts, one by one named.
    ok(await kit.undoChange(undid, cole.key, { parts: [into, from] }))
    assert.deepEqual([await holder(b, 'p/0'), await pageAt(b, 'p/0')], ['p/1', 'p/1'])
    const links = await w.db.query(
      `SELECT t.address FROM page_links l JOIN pages f ON f.id = l.from_page JOIN pages t ON t.id = l.to_page
        WHERE f.brain_id = $1 AND f.address = 'p/2'`,
      [b.id],
    )
    assert.deepEqual(
      links.map((l) => l.address),
      ['p/1'],
    )
  })

  it('one that others took the address of since is undone whole as before, and they keep it', async () => {
    const { b, undid } = await mergedAndBack()
    await kit.byHand(b, {
      op: 'merge',
      address: 'p/2',
      from: 'p/0',
      baseRevision: 2,
      body: 'All.',
      reason: 'So.',
    })
    ok(await kit.undoChange(undid, cole.key, { overwrite: ['p/0', 'p/1'] }))
    assert.equal(await holder(b, 'p/0'), 'p/2')
  })

  it('what is left of one may be undone by a key though a person corrected the other page, and the log says so', async () => {
    const { b, undid, into, from } = await mergedAndBack()
    const correction = { title: 'It is so', content: 'As I say.', page: 'p/0' }
    ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, correction))
    const offered = async () =>
      (ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/wiki/log`)).items as Json[]).some(
        (l) => l.change === undid && l.undoable === true,
      )
    assert.equal(await offered(), false)
    kit.refused(await kit.undoChange(undid, cole.key), 403, 'undo_needs_person')
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undid}/undo`, { parts: [from] }))
    assert.equal(await offered(), true)
    ok(await kit.undoChange(undid, cole.key, { parts: [into] }))
  })

  it('no part of what they undo keeps where its links led: that is of the Sleeps', async () => {
    const { b } = await mergedAndBack()
    const kept = await w.db.query(
      'SELECT 1 FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id WHERE c.brain_id = $1 AND x.links_out_before IS NOT NULL',
      [b.id],
    )
    assert.deepEqual(kept, [])
  })

  it('two merges of one change undone at once: a link between the two pages merged leads where it led', async () => {
    for (const [from, to] of [
      ['p/1', 'p/3'],
      ['p/3', 'p/1'],
    ] as const) {
      const b = await brain()
      await kit.pages(b, 4)
      await kit.byHand(b, { op: 'link', address: from, kind: 'related', to, reason: 'So.' })
      const was = await kit.whole(b)
      const merge = (address: string, into: string) => ({
        op: 'merge',
        address: into,
        from: address,
        baseRevision: 1,
        body: 'Both.',
        reason: 'The same.',
      })
      const both = [merge('p/1', 'p/0'), merge('p/3', 'p/2')]
      const { undo } = ok(await kit.propose(b, cole.key, both)) as Json
      ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undo}/undo`, {}))
      assert.deepEqual(await kit.notAsWas(b, was), [], `${from} to ${to}`)
    }
  })

  it('the same request key with other parts, or other pages to go over, is another request', async () => {
    const b = await brain()
    await kit.pages(b, 2)
    const { undo } = ok(await kit.propose(b, cole.key, [kit.edit('p/0', 1), kit.edit('p/1', 1)])) as Json
    const send = (o: Json) =>
      w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undo}/undo`, { requestKey: 'r', ...o })
    const said = ok(await send({ parts: [0] }))
    assert.deepEqual(ok(await send({ parts: [0] })), said)
    for (const o of [{}, { parts: [1] }, { parts: [0], overwrite: ['p/0'] }])
      kit.refused(await send(o), 409, 'request_key_reused')
  })

  it('a session closed again with its request key is answered as the first time, whatever it says now', async () => {
    const b = await brain()
    const id = await session(b, cole.key)
    const close = (content: string) =>
      w.call(cole.key, 'POST', `/v1/sessions/${id}/summary`, { content, requestKey: `close ${b.slug}` })
    const first = ok(await close('One.')).receipt as Json
    assert.equal((ok(await close('Two.')).receipt as Json).entryId, first.entryId)
  })

  // What a Sleep made faster, or took out to share, says what it said.
  it('the pages given to compile: those of the corrections too, none retired, by their ids', async () => {
    const b = await brain()
    for (const a of ['c/of-correction', 'e/of-entry-1', 'e/of-entry-2', 'e/gone', 't/gone'])
      await kit.byHand(b, kit.create(a, { title: `Zz${a.replace(/[^a-z0-9]/g, '')}` }))
    const web = await w.web(cora.id)
    ok(
      await w.callWeb(web, 'POST', `/v1/brains/${b.slug}/corrections`, {
        title: 'So',
        content: 'See [[c/of-correction]].',
      }),
    )
    await entry(b, cole.key, 'Plain', {
      topic: 't/gone',
      content: 'See [[e/of-entry-1]], [[e/of-entry-2]] and [[e/gone]].',
    })
    await w.db.query("UPDATE pages SET status = 'retired' WHERE brain_id = $1 AND address LIKE '%/gone'", [
      b.id,
    ])
    const p = ok(await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/wiki/compile`))
    const inOrder = await w.db.query(
      "SELECT address FROM pages WHERE brain_id = $1 AND status <> 'retired' ORDER BY id",
      [b.id],
    )
    assert.equal(inOrder.length, 3)
    assert.deepEqual(
      (p.pages as Json[]).map((x) => [x.address, x.why]),
      inOrder.map((r) => [r.address, 'mentioned']),
    )
  })

  it('a page is behind the journal by what was written since its own text, however old the others; what was forgotten is no news', async () => {
    const b = await brain()
    const ago = (days: number) => new Date(w.clock().getTime() - days * 24 * HOUR)
    for (const [a, days] of [
      ['h/older', 300],
      ['h/newer', 150],
      ['h/quiet', 200],
    ] as const) {
      await kit.byHand(b, kit.create(a, { title: `T${a.slice(2)}` }))
      await w.db.query(
        'UPDATE pages SET created_at = $3, updated_at = $3 WHERE brain_id = $1 AND address = $2',
        [b.id, a, ago(days)],
      )
    }
    const said = await entry(b, cole.key, 'Between', { content: 'See [[h/older]] and [[h/newer]].' })
    const gone = await entry(b, cole.key, 'Gone', { content: 'See [[h/quiet]].' })
    await w.db.query('UPDATE entries SET created_at = $2, updated_at = $2 WHERE id = $1', [said, ago(250)])
    await w.db.query('UPDATE entry_revisions SET created_at = $2 WHERE entry_id = $1', [said, ago(250)])
    ok(await w.call(cole.key, 'POST', `/v1/entries/${gone}/forget`, { reason: 'No.' }))
    const { stale } = await wikiHealth(await kit.ctxOf(cora.key), b.slug)
    assert.deepEqual(
      stale.map((x) => [x.address, x.newEntries]),
      [['h/older', 1]],
    )
  })

  it('a mark is corrected by what a person corrected of that very thing, then or after, and stands: no other brain, no note', async () => {
    const [b, other] = [await brain(), await brain()]
    let n = 0
    const says = async (id: string, kind: 'entry' | 'page' = 'entry') => {
      n += 1
      const s = await makeSession(w, { id: `ses_m${n}`, brainId: b.id, accountId: cora.id, at: w.clock() })
      await record(asAccount(w, cora.id), [
        { brainId: b.id, kind, itemId: id, fact: 'misleading', session: s, cause: s.id, note: 'No.' },
      ])
    }
    const web = await w.web(cora.id)
    const correct = async (o: Json, of: B = b) => {
      n += 1
      return ok(
        await w.callWeb(web, 'POST', `/v1/brains/${of.slug}/corrections`, {
          title: 'So',
          content: `It is so ${n}.`,
          ...o,
        }),
      )
    }
    const open = async () => (await openMarks({ db: w.db, clock: w.clock }, b.id)).map((m) => m.title).sort()
    const [x, y, z] = [
      await entry(b, cole.key, 'X'),
      await entry(b, cole.key, 'Y'),
      await entry(b, cole.key, 'Z'),
    ]
    // Before the marks.
    await correct({ entry: x })
    await correct({ entry: z })
    w.advance(1000)
    for (const id of [x, y, z]) await says(id)
    // A note that names an entry is no correction of it.
    const note = await entry(b, cole.key, 'Names it')
    await w.db.query('UPDATE entries SET refs = $2 WHERE id = $1', [note, [`entry:${y}`]])
    assert.deepEqual(await open(), ['X', 'Y', 'Z'])
    // The last of its corrections is what counts.
    await correct({ entry: x })
    assert.deepEqual(await open(), ['Y', 'Z'])
    for (const [a, title] of [
      ['m/page', 'Page'],
      ['m/fixed', 'Fixed'],
    ] as const) {
      await kit.byHand(b, kit.create(a, { title }))
      const p = await w.db.one('SELECT id FROM pages WHERE brain_id = $1 AND address = $2', [b.id, a])
      await says(String(p?.id), 'page')
    }
    // One that is out of date is in force.
    await w.db.query("UPDATE pages SET status = 'stale' WHERE brain_id = $1 AND address = 'm/page'", [b.id])
    // Of the page at the same address in another brain.
    await kit.byHand(other, kit.create('m/fixed', { title: 'Fixed' }))
    await correct({ page: 'm/fixed' }, other)
    assert.deepEqual(await open(), ['Fixed', 'Page', 'Y', 'Z'])
    await correct({ page: 'm/fixed' })
    assert.deepEqual(await open(), ['Page', 'Y', 'Z'])
    // One that was forgotten corrects nothing.
    await w.db.query("UPDATE entries SET state = 'forgotten' WHERE brain_id = $1 AND type = 'correction'", [
      b.id,
    ])
    assert.deepEqual(await open(), ['Fixed', 'Page', 'X', 'Y', 'Z'])
  })
})
