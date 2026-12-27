// When a Sleep is due (spec rsc-brain-sleep, S1, S2, S3, S12, S17; plan §2): its hours are over since the last one, and there
// is something new that the ones before were not given. Who is told what, and what the sweep of the server keeps.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { lookAt, sleepRound } from '../../src/domain/sleep-due.ts'
import { waitingNear } from '../../src/domain/wiki/compile.ts'
import { asAccount, session as makeSession, record } from '../evidence/helpers.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, entry, open, done, ok, refused, stateOf, cole, cora, rita, fab } = kit

const MIN = 60_000
// What a look has, in a round where something never ends: enough for the rest of it in a machine that is busy.
const LIMIT = 500

type Status = {
  enabled: boolean
  due: boolean
  since: string | null
  why: string[]
  running: Json | null
  counts?: Json
  nextFrom?: string | null
  last?: (Json & { id: string; state: string }) | null
}

describe('when a Sleep is due', { skip: skipPg }, () => {
  let w: World
  let n = 0
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const asked = (b: B, key = cora.key) => w.call(key, 'GET', `/v1/brains/${b.slug}/sleep`)
  const status = async (b: B, key = cora.key) => ok(await asked(b, key)) as unknown as Status
  const why = async (b: B) => {
    const s = await status(b)
    assert.equal(s.due, s.why.length > 0)
    return s.why
  }
  // A fact that Cora says of an entry or a page, in a session of hers.
  const says = async (b: B, id: string, fact: 'used' | 'misleading', kind: 'entry' | 'page' = 'entry') => {
    n += 1
    const s = await makeSession(w, { id: `ses_d${n}`, brainId: b.id, accountId: cora.id, at: w.clock() })
    await record(asAccount(w, cora.id), [
      {
        brainId: b.id,
        kind,
        itemId: id,
        fact,
        session: s,
        cause: `test:${s.id}`,
        ...(fact === 'misleading' ? { note: 'It is not so.' } : {}),
      },
    ])
  }
  const candidate = async (b: B, title: string) => {
    const id = await entry(b, cole.key, title)
    for (let i = 0; i < 3; i++) await says(b, id, 'used')
    await w.db.query('UPDATE entries SET ev_for = 9 WHERE id = $1', [id])
    return id
  }
  // A page that nothing links to, with no other problem; its source is a web address.
  const orphan = (b: B, address = 'alone') => kit.byHand(b, kit.create(address))
  const pageId = async (b: B, address: string) =>
    String((await w.db.one('SELECT id FROM pages WHERE brain_id = $1 AND address = $2', [b.id, address]))?.id)
  // Closes a Sleep that was given this.
  const slept = async (b: B, shown: Json = {}) => {
    const { sleep } = await open(b, cole.key)
    await w.db.query('UPDATE sleeps SET shown = $2 WHERE id = $1', [sleep.id, JSON.stringify(shown)])
    await done(sleep.id, cole.key)
    return sleep.id
  }
  const day = () => w.advance(24 * HOUR)
  const set = async (b: B, o: Json) =>
    ok(await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/wiki/settings`, o))
  // Where what is asked of these brains with these words never ends, inside a transaction.
  const slowIn = (...these: [B, string][]): World['db'] => ({
    ...w.db,
    tx: ((fn: Parameters<World['db']['tx']>[0]) =>
      w.db.tx((t) =>
        fn({
          ...t,
          query: ((sql: string, params?: unknown[]) =>
            these.some(([b, words]) => params?.[0] === b.id && sql.includes(words))
              ? t.query('SELECT pg_sleep(60)')
              : t.query(sql, params)) as typeof t.query,
        }),
      )) as World['db']['tx'],
  })

  it('S17: a new brain, or one that was there, is not due until its hours are over, whatever it has', async () => {
    const b = await brain()
    await orphan(b)
    assert.deepEqual(await why(b), [])
    w.advance(24 * HOUR - 1)
    assert.deepEqual(await why(b), [])
    w.advance(1)
    assert.deepEqual(await why(b), ['health'])
    // As the update leaves one that existed: from the update, and not from when it was made.
    const old = await brain()
    await orphan(old)
    day()
    await w.db.query('INSERT INTO sleep_state (brain_id, since) VALUES ($1, $2)', [old.id, w.clock()])
    assert.deepEqual(await why(old), [])
    day()
    assert.deepEqual(await why(old), ['health'])
    // And one that was imported, from then.
    const imported = await brain()
    await orphan(imported)
    day()
    await w.db.query('UPDATE brains SET imported_at = $2 WHERE id = $1', [imported.id, w.clock()])
    assert.deepEqual(await why(imported), [])
    day()
    assert.deepEqual(await why(imported), ['health'])
  })

  it('S1: with nothing new it is not due, and each reason alone makes it due and is said', async () => {
    const [none, cand, mark, page, health] = [
      await brain(),
      await brain(),
      await brain(),
      await brain(),
      await brain(),
    ]
    await entry(none, cole.key, 'One')
    await candidate(cand, 'Useful')
    await says(mark, await entry(mark, cole.key, 'Wrong'), 'misleading')
    // Two pages that link to each other: a wiki with no problem.
    await orphan(page, 'a')
    await kit.byHand(page, kit.create('b', { title: 'Another thing', body: 'See [[a]].' }))
    await orphan(health)
    day()
    assert.deepEqual(await why(none), [])
    assert.deepEqual(await why(cand), ['candidates'])
    assert.deepEqual(await why(mark), ['misleading'])
    assert.deepEqual(await why(page), [])
    await says(page, await pageId(page, 'a'), 'misleading', 'page')
    assert.deepEqual(await why(page), ['misleading'])
    assert.deepEqual(await why(health), ['health'])
    assert.deepEqual((await status(health)).counts, { candidates: 0, entries: 0, misleading: 0, health: 1 })
  })

  it('S1: with 19 entries it is not due, and with 20 it is, or with as many as the brain says', async () => {
    const b = await brain()
    for (let i = 0; i < 19; i++) await entry(b, cole.key, `Note ${i}`)
    // What does not wait to be compiled is no entry of these.
    const s = await kit.session(b, cole.key)
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.' }))
    ok(
      await w.call(cole.key, 'POST', `/v1/entries/${await entry(b, cole.key, 'No')}/forget`, {
        reason: 'No.',
      }),
    )
    day()
    assert.deepEqual(await why(b), [])
    cora.web = await w.web(cora.id)
    const set = async (sleepEntries: number) =>
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { sleepEntries }))
    await set(19)
    assert.deepEqual(await why(b), ['entries'])
    await set(20)
    assert.deepEqual(await why(b), [])
    await entry(b, cole.key, 'Note 19')
    assert.deepEqual(await why(b), ['entries'])
    assert.deepEqual((await status(b)).counts, { candidates: 0, entries: 20, misleading: 0, health: 0 })
  })

  it('S2: closed 2 hours ago, it is not due with new things until 24 hours, or as many as the brain says', async () => {
    const b = await brain()
    day()
    await slept(b)
    w.advance(2 * HOUR)
    await orphan(b)
    let s = await status(b)
    assert.deepEqual([s.due, s.nextFrom], [false, new Date(w.clock().getTime() + 22 * HOUR).toISOString()])
    w.advance(22 * HOUR - 1)
    assert.deepEqual(await why(b), [])
    w.advance(1)
    s = await status(b)
    assert.deepEqual([s.due, s.why, s.since], [true, ['health'], w.clock().toISOString()])
    // Since then, however later it is asked.
    w.advance(3 * HOUR)
    assert.equal((await status(b)).since, s.since)
    ok(await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { sleepHours: 48 }))
    assert.deepEqual(await why(b), [])
  })

  it('one left half done does not start the hours again, nor is what it was given seen', async () => {
    const b = await brain()
    await orphan(b)
    day()
    assert.deepEqual(await why(b), ['health'])
    const { sleep } = await open(b, cole.key)
    const all = (await kit.thereIs(b)).health
    await w.db.query('UPDATE sleeps SET shown = $2 WHERE id = $1', [
      sleep.id,
      JSON.stringify({ health: all }),
    ])
    ok(await w.call(cole.key, 'POST', `/v1/sessions/${sleep.session}/end`, {}))
    assert.deepEqual(await why(b), ['health'])
    assert.equal((await status(b)).last?.state, 'left')
  })

  it('S3: what the last one was given and left does not count, of each kind, until there is something else', async () => {
    const b = await brain()
    await orphan(b)
    const useful = await candidate(b, 'Useful')
    await says(b, await entry(b, cole.key, 'Wrong'), 'misleading')
    for (let i = 0; i < 20; i++) await entry(b, cole.key, `Note ${i}`, { topic: `t/${i}` })
    day()
    assert.deepEqual(await why(b), ['candidates', 'entries', 'misleading', 'health'])
    const there = await kit.thereIs(b)
    await slept(b, there)
    day()
    assert.deepEqual(await why(b), [])
    day()
    // Another Sleep, that was given nothing: what the one before left is still seen.
    await slept(b)
    day()
    assert.deepEqual(await why(b), [])
    // One more of each, and nineteen with a new text beside one that never was there.
    await orphan(b, 'alone-too')
    assert.deepEqual(await why(b), ['health'])
    await slept(b, await kit.thereIs(b))
    day()
    assert.deepEqual(await why(b), [])
    for (let i = 0; i < 19; i++) await entry(b, cole.key, `Note ${i} again`, { topic: `t/${i}` })
    assert.deepEqual(await why(b), [])
    await entry(b, cole.key, 'Another')
    assert.deepEqual(await why(b), ['entries'])
    await slept(b, await kit.thereIs(b))
    // The candidate says something else: it is another.
    await w.db.query('UPDATE entries SET revision = revision + 1 WHERE id = $1', [useful])
    day()
    assert.deepEqual(await why(b), ['candidates'])
  })

  it('S3: an entry that was given among the rest, and use makes a candidate later, is new', async () => {
    const b = await brain()
    const id = await entry(b, cole.key, 'Quiet')
    day()
    await slept(b, { entries: [`${id}:1`] })
    for (let i = 0; i < 3; i++) await says(b, id, 'used')
    await w.db.query('UPDATE entries SET ev_for = 9 WHERE id = $1', [id])
    day()
    assert.deepEqual(await why(b), ['candidates'])
  })

  it('S3: what was seen, went and came back is new', async () => {
    const b = await brain()
    await orphan(b)
    const there = await kit.thereIs(b)
    day()
    await slept(b, there)
    // Somebody links it, before the Sleep ends or after; and takes the link off.
    await kit.byHand(b, kit.create('b', { body: 'See [[alone]].' }))
    day()
    assert.deepEqual(await why(b), [])
    await kit.byHand(b, kit.edit('b', 1, 'Nothing.'))
    assert.deepEqual(await why(b), ['health'])
    // The same, when it was gone by the time the Sleep closed.
    const c = await brain()
    await orphan(c)
    const had = await kit.thereIs(c)
    await kit.byHand(c, kit.create('b', { body: 'See [[alone]].' }))
    day()
    await slept(c, had)
    assert.deepEqual((await stateOf(c))?.seen, { candidates: [], entries: [], marks: [], health: [] })
  })

  it('a problem that waits for a person makes none due, nor a mark that was corrected or whose entry is not in force', async () => {
    const b = await brain()
    await orphan(b)
    ok(
      await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/protection/alone`, {
        protected: true,
      }),
    )
    const [fixed, gone, old] = [
      await entry(b, cole.key, 'Fixed'),
      await entry(b, cole.key, 'Gone'),
      await entry(b, cole.key, 'Old'),
    ]
    for (const id of [fixed, gone, old]) await says(b, id, 'misleading')
    day()
    assert.deepEqual(await why(b), ['misleading'])
    assert.equal((await status(b)).counts?.misleading, 3)
    ok(
      await w.callWeb(await w.web(cora.id), 'POST', `/v1/brains/${b.slug}/corrections`, {
        title: 'So',
        content: 'It is so.',
        entry: fixed,
      }),
    )
    ok(await w.call(cole.key, 'POST', `/v1/entries/${gone}/forget`, { reason: 'No.' }))
    assert.equal((await status(b)).counts?.misleading, 1)
    ok(
      await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/relations`, {
        from: await entry(b, cole.key, 'New'),
        to: old,
        kind: 'supersedes',
      }),
    )
    assert.deepEqual(await why(b), [])
  })

  it('S10: off, it is never due; a person may still ask for one', async () => {
    const b = await brain()
    await orphan(b)
    day()
    assert.deepEqual(await why(b), ['health'])
    ok(
      await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/wiki/settings`, {
        sleepEnabled: false,
      }),
    )
    const s = await status(b)
    assert.deepEqual([s.enabled, s.due, s.since, s.nextFrom], [false, false, null, null])
    await sleepRound(w.db, w.clock)
    assert.equal((await stateOf(b))?.due_since, null)
    await open(b, cole.key)
  })

  it('S12: whoever may propose is told whether, why and who has it, and no figure nor what was done; a curator, all', async () => {
    const b = await brain()
    await orphan(b)
    day()
    const { sleep } = await open(b, fab.key)
    const s = await status(b, cole.key)
    assert.deepEqual(Object.keys(s), ['enabled', 'due', 'since', 'why', 'running'])
    // Since when, neither: due for something that misled somebody, it says when that was, and beside the sessions who it was.
    assert.deepEqual([s.due, s.since], [true, null])
    assert.notEqual((await status(b)).since, null)
    assert.deepEqual(s.running, {
      by: sleep.by,
      key: sleep.key,
      since: sleep.openedAt,
      until: sleep.until,
    })
    await done(sleep.id, fab.key, { left: 'Ask Cora.' })
    assert.equal((await status(b, cole.key)).running, null)
    const all = await status(b)
    assert.deepEqual([all.last?.id, all.last?.left], [sleep.id, 'Ask Cora.'])
    // One that ran out of time is nobody's.
    await open(b, fab.key)
    w.advance(2 * HOUR)
    assert.equal((await status(b)).running, null)
  })

  it('S12: a reader, a read-only key and an outsider are refused; a curator reads that of an archived brain', async () => {
    const b = await brain()
    await orphan(b)
    day()
    refused(await asked(b, rita.key), 403, 'forbidden')
    refused(await asked(b, await w.token(cora.id, { perm: 'read' })), 403, 'forbidden')
    refused(await asked(b, (await w.person('Sten')).key), 404, 'brain_not_found')
    ok(await w.call(cora.key, 'POST', `/v1/brains/${b.slug}/archive`))
    const s = await status(b)
    assert.deepEqual([s.due, s.last], [false, null])
  })

  it('the sweep keeps since when, for each brain whose hours are over, once an hour at most', async () => {
    const [b, early, archived] = [await brain(), await brain(), await brain()]
    await orphan(b)
    await orphan(archived)
    ok(await w.call(cora.key, 'POST', `/v1/brains/${archived.slug}/archive`))
    day()
    await orphan(early)
    await w.db.query('UPDATE brains SET created_at = $2 WHERE id = $1', [early.id, w.clock()])
    await sleepRound(w.db, w.clock)
    const first = await stateOf(b)
    assert.deepEqual([first?.due_since, first?.due_why], [w.clock(), { health: 1 }])
    for (const x of [early, archived]) assert.equal(await stateOf(x), undefined)
    const at = w.clock()
    // Repaired, and not looked at again until an hour goes by.
    await kit.byHand(b, kit.create('b', { body: 'See [[alone]].' }))
    w.advance(HOUR - 1)
    await sleepRound(w.db, w.clock)
    assert.deepEqual((await stateOf(b))?.due_since, at)
    w.advance(1)
    await sleepRound(w.db, w.clock)
    const later = await stateOf(b)
    assert.deepEqual([later?.due_since, later?.due_why, later?.checked_at], [null, null, w.clock()])
  })

  it('one that takes too long does not stop the others', async () => {
    const [slow, b] = [await brain(), await brain()]
    await orphan(b)
    day()
    const failed: unknown[] = []
    const db = slowIn([slow, 'page_links'])
    await sleepRound(db, w.clock, { checkMs: LIMIT, failed: (e) => failed.push(e) })
    assert.equal(failed.length, 1)
    assert.ok((await stateOf(b))?.due_since)
    assert.deepEqual([(await stateOf(slow))?.due_since, (await stateOf(slow))?.checked_at], [null, w.clock()])
  })

  it('a mark of what lapsed since makes none due, and what was superseded or lapsed is none of the 20 entries', async () => {
    const b = await brain()
    const until = new Date(w.clock().getTime() + HOUR).toISOString()
    await says(b, await entry(b, cole.key, 'Wrong for an hour', { expiresAt: until }), 'misleading')
    for (let i = 0; i < 18; i++) await entry(b, cole.key, `Note ${i}`)
    const old = await entry(b, cole.key, 'Old')
    // Its type lasts a week.
    await entry(b, cole.key, 'Step', { type: 'step' })
    assert.equal((await lookAt({ db: w.db, clock: w.clock }, b.id)).counts?.misleading, 1)
    day()
    assert.deepEqual([await why(b), (await status(b)).counts?.entries], [['entries'], 20])
    ok(await kit.relate(b, cole.key, await entry(b, cole.key, 'New'), old))
    assert.equal((await status(b)).counts?.entries, 20)
    w.advance(6 * 24 * HOUR)
    assert.deepEqual([await why(b), (await status(b)).counts?.entries], [[], 19])
  })

  it('what was repaired and breaks again before its hours are over is new, if the sweep looked in between', async () => {
    const b = await brain()
    await orphan(b)
    day()
    await slept(b, await kit.thereIs(b))
    const seen = async () => ((await stateOf(b))?.seen as { health: string[] } | undefined)?.health.length
    const looked = async () => (await stateOf(b))?.checked_at
    const closed = w.clock()
    // Nothing was written since: it is not looked at.
    w.advance(2 * HOUR)
    await sleepRound(w.db, w.clock)
    assert.deepEqual([await looked(), await seen()], [closed, 1])
    await kit.byHand(b, kit.create('b', { body: 'See [[alone]].' }))
    w.advance(1)
    await sleepRound(w.db, w.clock)
    assert.deepEqual([await looked(), await seen(), (await stateOf(b))?.due_since], [w.clock(), 0, null])
    await kit.byHand(b, kit.edit('b', 1, 'Nothing.'))
    w.advance(22 * HOUR)
    assert.deepEqual(await why(b), ['health'])
    // With nothing of the health seen, nor with Sleep off, there is nothing to forget: it waits for its hours.
    const [none, off] = [await brain(), await brain()]
    for (const x of [none, off]) await orphan(x)
    await slept(none)
    await slept(off, await kit.thereIs(off))
    await set(off, { sleepEnabled: false })
    const at = w.clock()
    w.advance(2 * HOUR)
    for (const x of [none, off]) await kit.byHand(x, kit.create('b', { body: 'See [[alone]].' }))
    w.advance(1)
    await sleepRound(w.db, w.clock)
    for (const x of [none, off]) assert.deepEqual((await stateOf(x))?.checked_at, at)
  })

  it('looked at just before its hours are over, it is looked at again as soon as they are', async () => {
    const b = await brain()
    await orphan(b)
    day()
    await slept(b, await kit.thereIs(b))
    w.advance(24 * HOUR - 5 * MIN)
    await orphan(b, 'other')
    w.advance(1)
    await sleepRound(w.db, w.clock)
    assert.equal((await stateOf(b))?.due_since, null)
    w.advance(5 * MIN)
    await sleepRound(w.db, w.clock)
    assert.deepEqual((await stateOf(b))?.due_since, w.clock())
  })

  it('not to know how the health is does not say that it is well: after a look that ran out of time, it is looked at', async () => {
    const b = await brain()
    await orphan(b)
    day()
    await sleepRound(slowIn([b, 'page_links']), w.clock, { checkMs: LIMIT })
    assert.deepEqual([(await stateOf(b))?.due_since, (await stateOf(b))?.checked_at], [null, w.clock()])
    assert.deepEqual(await why(b), ['health'])
    // Nor does one that ran out of time take back what was known.
    const since = (await stateOf(b))?.due_since
    assert.ok(since)
    w.advance(HOUR)
    await sleepRound(slowIn([b, 'page_links']), w.clock, { checkMs: LIMIT })
    assert.deepEqual([(await stateOf(b))?.due_since, (await stateOf(b))?.due_why], [since, { health: 1 }])
  })

  it('off, a round of the sweep, and on again a moment later: it is due as before', async () => {
    const b = await brain()
    await orphan(b)
    day()
    assert.deepEqual(await why(b), ['health'])
    await set(b, { sleepEnabled: false })
    await sleepRound(w.db, w.clock)
    w.advance(5 * MIN)
    await set(b, { sleepEnabled: true })
    assert.deepEqual(await why(b), ['health'])
  })

  it('a brain whose look always runs out of time is due all the same: at once by what costs little, and by the rest the second time', async () => {
    const [b, busy, stuck] = [await brain(), await brain(), await brain()]
    for (const x of [b, busy, stuck]) await orphan(x)
    for (let i = 0; i < 20; i++) await entry(busy, cole.key, `Note ${i}`)
    // Of the last one nothing at all is found out in time.
    const db = slowIn([b, 'page_links'], [busy, 'page_links'], [stuck, 'evidence_guards'])
    day()
    const seen = { health: ['x'], marks: ['7'] }
    for (const x of [b, stuck])
      await w.db.query(
        'INSERT INTO sleep_state (brain_id, since, seen) SELECT id, created_at, $2 FROM brains WHERE id = $1',
        [x.id, JSON.stringify(seen)],
      )
    const first = w.clock()
    await sleepRound(db, w.clock, { checkMs: LIMIT })
    for (const x of [b, stuck])
      assert.deepEqual([(await stateOf(x))?.due_since, (await stateOf(x))?.checked_at], [null, first])
    assert.deepEqual(
      [(await stateOf(busy))?.due_since, (await stateOf(busy))?.due_why],
      [first, { entries: 20 }],
    )
    w.advance(HOUR)
    await sleepRound(db, w.clock, { checkMs: LIMIT })
    for (const x of [b, stuck])
      assert.deepEqual(
        [(await stateOf(x))?.due_since, (await stateOf(x))?.due_why],
        [w.clock(), { health: 1 }],
      )
    assert.deepEqual((await stateOf(busy))?.due_since, first)
    // What was not found out is not forgotten.
    assert.deepEqual(((await stateOf(b))?.seen as Json | undefined)?.health, seen.health)
    assert.deepEqual((await stateOf(stuck))?.seen, { candidates: [], entries: [], ...seen })
    // Nor does it stay due once somebody finds out that there is nothing.
    await kit.byHand(b, kit.create('b', { body: 'See [[alone]].' }))
    assert.deepEqual([await why(b), (await stateOf(b))?.due_since], [[], null])
  })

  it('what was found of the health stands 10 minutes from when it was looked at, and no more; nor forgets what was seen', async () => {
    const b = await brain()
    await kit.byHand(b, kit.create('alone', { body: 'word '.repeat(400) }))
    day()
    const health = async () => (await status(b)).counts?.health
    assert.equal(await health(), 1)
    const at = (await stateOf(b))?.health_at
    // A page of 2 000 characters is long now.
    await w.db.query('INSERT INTO wiki_settings (brain_id, long_chars) VALUES ($1, 1000)', [b.id])
    w.advance(6 * MIN)
    assert.deepEqual([await health(), (await stateOf(b))?.health_at], [1, at])
    w.advance(4 * MIN)
    assert.equal(await health(), 2)
    // Asked twice in those minutes: what the last Sleep left is seen still.
    await slept(b, await kit.thereIs(b))
    day()
    await status(b)
    await status(b)
    w.advance(11 * MIN)
    assert.deepEqual(await why(b), [])
  })

  it('S1: a candidate that was seen is none of the 20 entries, and no more are counted than are enough', async () => {
    const b = await brain()
    const useful = await candidate(b, 'Useful')
    for (let i = 0; i < 19; i++) await entry(b, cole.key, `Note ${i}`)
    day()
    await slept(b, { candidates: [`${useful}:1`] })
    day()
    assert.deepEqual([await why(b), (await status(b)).counts?.entries], [[], 19])
    for (let i = 0; i < 5; i++) await entry(b, cole.key, `More ${i}`)
    assert.equal((await status(b)).counts?.entries, 20)
  })

  it('S3: of the candidates, the entries and the marks too, what was seen and went is new when it comes back', async () => {
    const b = await brain()
    const useful = await candidate(b, 'Useful')
    const [plain, wrong] = [await entry(b, cole.key, 'Plain'), await entry(b, cole.key, 'Wrong')]
    await says(b, wrong, 'misleading')
    day()
    const there = await kit.thereIs(b)
    assert.deepEqual([there.candidates.length, there.entries.length, there.marks.length], [1, 3, 1])
    await slept(b, there)
    day()
    assert.deepEqual(await why(b), [])
    const { seen } = (await stateOf(b)) as { seen: typeof there }
    assert.deepEqual({ ...seen, entries: seen.entries.sort() }, { ...there, entries: there.entries.sort() })
    for (const id of [useful, plain, wrong])
      ok(await w.call(cole.key, 'POST', `/v1/entries/${id}/forget`, { reason: 'No.' }))
    await status(b)
    assert.deepEqual((await stateOf(b))?.seen, { candidates: [], entries: [], marks: [], health: [] })
    for (const id of [useful, wrong])
      ok(await w.callWeb(await w.web(cora.id), 'POST', `/v1/entries/${id}/recover`, {}))
    assert.deepEqual(await why(b), ['candidates', 'misleading'])
  })

  it('S3: a problem that was seen, and waits for a person for a while, is seen still when it does not', async () => {
    const b = await brain()
    await orphan(b)
    day()
    await slept(b, await kit.thereIs(b))
    day()
    for (const isProtected of [true, false]) {
      ok(
        await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/protection/alone`, {
          protected: isProtected,
        }),
      )
      w.advance(11 * MIN)
      assert.deepEqual(await why(b), [])
    }
  })

  it('the sweep goes by the hours of each brain, from the update or the import too, not by those that are off; and it compares', async () => {
    const [short, long, off, old, imported] = [
      await brain(),
      await brain(),
      await brain(),
      await brain(),
      await brain(),
    ]
    for (const b of [short, long, off, old, imported]) await orphan(b)
    await set(short, { sleepHours: 1 })
    await set(long, { sleepHours: 48 })
    await set(off, { sleepEnabled: false })
    await entry(short, cole.key, 'Waits to be compared')
    w.advance(HOUR)
    await sleepRound(w.db, w.clock)
    assert.deepEqual((await stateOf(short))?.due_why, { health: 1 })
    assert.deepEqual(
      await w.db.query('SELECT 1 FROM entry_sketches WHERE brain_id = $1 AND compared_at IS NULL', [
        short.id,
      ]),
      [],
    )
    w.advance(23 * HOUR)
    await w.db.query('INSERT INTO sleep_state (brain_id, since) VALUES ($1, $2)', [old.id, w.clock()])
    await w.db.query('UPDATE brains SET imported_at = $2 WHERE id = $1', [imported.id, w.clock()])
    await sleepRound(w.db, w.clock)
    for (const b of [long, off, old, imported])
      assert.equal((await stateOf(b))?.checked_at ?? null, null, b.slug)
    day()
    await sleepRound(w.db, w.clock)
    for (const b of [long, old, imported]) assert.deepEqual((await stateOf(b))?.due_since, w.clock())
    assert.equal(await stateOf(off), undefined)
  })

  it('one that takes too long waits an hour, whether or not it had a row; and comparing that fails does not stop the looking', async () => {
    const [b, c, d] = [await brain(), await brain(), await brain()]
    for (const x of [b, c, d]) await orphan(x)
    day()
    await w.db.query(
      'INSERT INTO sleep_state (brain_id, since) SELECT id, created_at FROM brains WHERE id = $1',
      [b.id],
    )
    const tried: unknown[] = []
    const slow = slowIn([b, 'page_links'], [c, 'page_links'])
    const round = () => sleepRound(slow, w.clock, { checkMs: LIMIT, failed: (e) => tried.push(e) })
    await round()
    assert.equal(tried.length, 2)
    for (const x of [b, c]) assert.deepEqual((await stateOf(x))?.checked_at, w.clock())
    w.advance(HOUR - 1)
    await round()
    assert.equal(tried.length, 2)
    w.advance(1)
    await round()
    assert.equal(tried.length, 4)
    w.advance(HOUR)
    const failed: unknown[] = []
    const db = {
      ...w.db,
      query: ((sql: string, params?: unknown[]) =>
        sql.includes('FROM entry_sketches')
          ? Promise.reject(new Error('no'))
          : w.db.query(sql, params)) as World['db']['query'],
    }
    await sleepRound(db, w.clock, { failed: (e) => failed.push(e) })
    assert.equal(failed.length, 1)
    assert.deepEqual((await stateOf(d))?.checked_at, w.clock())
  })

  it('a Sleep that closes while somebody looks is not said to be due', async () => {
    const b = await brain()
    await orphan(b)
    day()
    let closed = false
    const db = {
      ...w.db,
      query: (async (sql: string, params?: unknown[]) => {
        const rows = await w.db.query(sql, params)
        if (!closed && sql.includes('page_links')) {
          closed = true
          await slept(b)
        }
        return rows
      }) as World['db']['query'],
    }
    const s = await lookAt({ db, clock: w.clock }, b.id)
    assert.ok(closed)
    assert.deepEqual([s.since, (await stateOf(b))?.due_since], [null, null])
  })

  it('during maintenance it is told and nothing is written', async () => {
    const b = await brain()
    await orphan(b)
    day()
    await w.db.query(
      "UPDATE installation SET maintenance_until = $1::timestamptz + interval '10 minutes', maintenance_reason = 'update' WHERE id = 1",
      [w.clock()],
    )
    try {
      assert.deepEqual(await why(b), ['health'])
      assert.equal(await stateOf(b), undefined)
    } finally {
      await w.db.query('UPDATE installation SET maintenance_until = NULL, maintenance_reason = NULL')
    }
  })

  // Nothing new in it but what each test puts, and its hours over.
  const later = async (hours = 25) => {
    const b = await brain()
    w.advance(hours * HOUR)
    return b
  }
  const look = (b: B, o: Parameters<typeof lookAt>[2] = {}) => lookAt({ db: w.db, clock: w.clock }, b.id, o)
  const kept = async (b: B) => (await stateOf(b)) as Json

  it('one look that ran out of time after one that found nothing is no reason; the second in a row is', async () => {
    const b = await later()
    assert.equal((await look(b)).since, null)
    w.advance(HOUR)
    assert.equal((await look(b, { skip: 'health' })).since, null)
    w.advance(HOUR)
    const { since } = await look(b, { skip: 'health' })
    assert.deepEqual(since, w.clock())
    assert.deepEqual((await kept(b)).due_why, { health: 1 })
  })

  it('whoever asks with what was found a moment before does not count as a look', async () => {
    const b = await later()
    await look(b)
    const { checked_at } = await kept(b)
    w.advance(MIN)
    await look(b, { health: 0 })
    assert.deepEqual((await kept(b)).checked_at, checked_at)
    w.advance(HOUR)
    assert.equal((await look(b, { skip: 'health' })).since, null)
  })

  it('a look with no time for anything leaves it as due as it was, since when and why', async () => {
    const b = await later()
    await kit.candidate(b, 'Used')
    const { since } = await look(b)
    assert.notEqual(since, null)
    const { due_why } = await kept(b)
    w.advance(HOUR)
    assert.deepEqual((await look(b, { skip: 'all' })).since, since)
    assert.deepEqual((await kept(b)).due_why, due_why)
  })

  it('a look before its hours were over, with no time, does not make the next one the second', async () => {
    const b = await later(20)
    await look(b, { skip: 'health' })
    w.advance(5 * HOUR)
    assert.equal((await look(b, { skip: 'health' })).since, null)
  })

  it('S3: an entry that was given and left is new once it says something else, and not for what it said before', async () => {
    const b = await brain()
    ok(
      await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${b.slug}/wiki/settings`, { sleepEntries: 1 }),
    )
    const id = await entry(b, cole.key, 'One')
    const says = async (baseRevision: number) =>
      ok(
        await w.call(cole.key, 'PATCH', `/v1/entries/${id}`, {
          baseRevision,
          content: `Said ${baseRevision}.`,
        }),
      )
    await says(1)
    const { sleep } = await open(b, cole.key)
    await done(sleep.id, cole.key)
    w.advance(25 * HOUR)
    cole.key = await w.token(cole.id, { days: 365 })
    assert.equal((await look(b)).since, null)
    await says(2)
    assert.notEqual((await look(b)).since, null)
  })

  it('an entry past its lifetime that its use keeps waits for a Sleep as any', async () => {
    const b = await brain()
    const [used, not] = [await kit.candidate(b, 'Kept by use'), await entry(b, cole.key, 'Not used')]
    await w.db.query('UPDATE entries SET lapse_from = $2 WHERE id = ANY($1)', [
      [used, not],
      new Date(w.clock().getTime() - 4000 * 24 * HOUR),
    ])
    const near = await waitingNear(w.db, b.id, w.clock(), { corrections: false, inForce: true }, 10_000)
    assert.deepEqual([near.count, near.entries.map((x) => x.id)], [1, [used]])
  })

  it('the round forgets what was repaired before its hours are over, also when it is not known if the wiki changed', async () => {
    const b = await brain()
    await w.db.query(
      'INSERT INTO sleep_state (brain_id, since, seen, last_closed_at) VALUES ($1, $2, $3, $2)',
      [b.id, w.clock(), JSON.stringify({ health: ['gone'] })],
    )
    w.advance(2 * HOUR)
    await sleepRound(w.db, w.clock)
    assert.deepEqual(((await kept(b)).seen as Json).health, [])
  })

  it('the round takes off that it is due in a brain that was archived', async () => {
    const b = await later()
    await kit.candidate(b, 'Used')
    assert.notEqual((await look(b)).since, null)
    await w.db.query("UPDATE brains SET status = 'archived' WHERE id = $1", [b.id])
    await sleepRound(w.db, w.clock)
    const { due_since, due_why } = await kept(b)
    assert.deepEqual([due_since, due_why], [null, null])
  })

  it('a round where nothing could be compared says so, and looks at the brains all the same', async () => {
    const b = await later()
    await kit.candidate(b, 'Used')
    const failed: unknown[] = []
    const db: typeof w.db = {
      ...w.db,
      query: (text, params) =>
        text.includes('entry_sketches')
          ? Promise.reject(new Error('no comparing'))
          : w.db.query(text, params),
    }
    await sleepRound(db, w.clock, { failed: (err) => failed.push((err as Error).message) })
    assert.deepEqual(failed, ['no comparing'])
    assert.notEqual((await kept(b)).due_since, null)
  })
})
