// When a Sleep is due (spec rsc-brain-sleep, S1, S2, S3, S12, S17; plan §2): its hours are over since the last one, and there
// is something new that the ones before were not given. Who is told what, and what the sweep of the server keeps.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { lookAt, sleepRound } from '../../src/domain/sleep-due.ts'
import { asAccount, session as makeSession, record } from '../evidence/helpers.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, entry, open, done, ok, refused, stateOf, cole, cora, rita, fab } = kit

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
    // Its health waits for ever: whoever looks at its links does.
    const db = {
      ...w.db,
      tx: ((fn: Parameters<World['db']['tx']>[0]) =>
        w.db.tx((t) =>
          fn({
            ...t,
            query: ((sql: string, params?: unknown[]) =>
              params?.[0] === slow.id && sql.includes('page_links')
                ? t.query('SELECT pg_sleep(60)')
                : t.query(sql, params)) as typeof t.query,
          }),
        )) as World['db']['tx'],
    }
    await sleepRound(db as World['db'], w.clock, { checkMs: 200, failed: (e) => failed.push(e) })
    assert.equal(failed.length, 1)
    assert.ok((await stateOf(b))?.due_since)
    assert.deepEqual([(await stateOf(slow))?.due_since, (await stateOf(slow))?.checked_at], [null, w.clock()])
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
})
