// The rules of candidates and undone sources at their edges (spec rsc-brain-memory-candidates; review of its first round):
// what a person undoes is not agents saying what they used (CA-E4); what was undone earns its place with later uses only,
// whatever text it has now, until it is brought back (CA-A28); what is counted is what is given; the limits of the lists,
// of the days and of the room (CA-A14, B14, E7, X1); and no two that lock entries wait for each other.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { warnSilence } from '../../src/domain/silence.ts'
import { session } from '../evidence/helpers.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, candidateKit, DAY, type Json } from './candidate-kit.ts'

const kit = candidateKit()
const { cora, cole, brain, save, uses, fact, pack, health, candidates, lapses, found, page } = kit
const { propose, byHand, undo, evidenceOf, repeated } = kit

describe('candidates and undone sources, at their edges', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w.close())

  const web = async () => w.web(cora.id)
  // What use says of it, set by hand: the counts, not the sessions.
  const worth = (id: string, f: number, a = 1) =>
    w.db.query('UPDATE entries SET ev_for = $2, ev_against = $3 WHERE id = $1', [id, f, a])
  // Useful, and used in three sessions of today.
  const strong = async (b: B, title: string, o: Json = {}, f = 9) => {
    const id = await save(b, title, o)
    await worth(id, f)
    await uses(b, id, 3, { sameDay: true })
    await worth(id, f)
    return id
  }
  const against = async (b: B, id: string) => (await evidenceOf(b, id)).counts.against
  const status = (b: B, address: string, to: string) =>
    byHand(b, { op: 'status', address, status: to, reason: 'So.' })
  const undoOf = async (change: string) =>
    String(
      (
        await w.db.one(
          `SELECT y.change_id AS id FROM wiki_change_parts x JOIN wiki_change_parts y
             ON y.page_id = x.page_id AND y.revision_after = x.undo_revision WHERE x.change_id = $1`,
          [change],
        )
      )?.id,
    )

  it('CA-E4: a person’s undo does not quiet the warning of silence, nor dates what agents last said', async () => {
    const b = await brain()
    await w.db.query('UPDATE installation SET memory_since = $1', [w.clock()])
    const id = await save(b, 'Silent')
    const c = await propose(b, [page('silent', [id])])
    w.advance(8 * DAY)
    cole.key = await w.token(cole.id, { days: 365 })
    const s = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/sessions`, { purpose: 'w' })
    const sid = (s.body.session as { id: string }).id
    assert.equal(
      (await w.call(cole.key, 'POST', `/v1/sessions/${sid}/summary`, { content: 'Said nothing.' })).status,
      201,
    )
    await undo(c.undo)
    await byHand(b, page('silent', [id]))
    assert.equal((await evidenceOf(b, id)).facts.length, 2, 'the error, and that it was taken back')
    const h = (await health(b)) as unknown as {
      weeks: { facts: number }[]
      silence: { lastFactAt: string | null }
    }
    assert.equal(h.silence.lastFactAt, null)
    assert.ok(h.weeks.every((x) => x.facts === 0))
    await warnSilence(w.db, w.clock, undefined)
    const told = await w.db.query("SELECT 1 FROM notices WHERE kind = 'memory_silence' AND brain_id = $1", [
      b.id,
    ])
    assert.equal(told.length, 1)
    assert.equal(((await health(b)) as unknown as { silence: { alert: boolean } }).silence.alert, true)
  })

  // What each place says waits to be compiled, which is what the pack gives and says does not fit.
  const waiting = async (b: B) => {
    const p = (await pack(b)) as Awaited<ReturnType<typeof pack>> & {
      corrections: { id: string }[]
      remainingCorrections: number
    }
    const get = async (path: string) =>
      (await w.callWeb(await web(), 'GET', `/v1/brains/${b.slug}${path}`)).body
    const list = (await get('/uncompiled')) as { total: number; items: { id: string }[] }
    const given = [...p.entries, ...p.corrections].map((e) => e.id).sort()
    assert.deepEqual(list.items.map((e) => e.id).sort(), given)
    const n = given.length + p.remaining + p.remainingCorrections
    const stats = ((await get('/overview')) as { stats: { uncompiled: number } }).stats
    assert.deepEqual([list.total, stats.uncompiled], [n, n])
    // The sessions with something to compile are those of what waits, one by one (nothing is left out for its size here).
    assert.equal(p.remaining + p.remainingCorrections, 0)
    const sessions = (await get('/sessions?uncompiled=1')) as { total: number; items: { id: string }[] }
    const of = await w.db.query<{ id: string }>(
      'SELECT DISTINCT session_id AS id FROM entries WHERE id = ANY($1::text[]) ORDER BY 1',
      [given],
    )
    assert.deepEqual(
      [sessions.total, sessions.items.map((x) => x.id).sort()],
      [of.length, of.map((x) => x.id)],
    )
    return p.entries.map((e) => e.id)
  }

  it('CA-A28: the source of an undone change does not come back because its text was revised; one never undone does', async () => {
    const b = await brain()
    const id = await save(b, 'Undone topic', { topic: 'ops/undone' })
    const fine = await save(b, 'Fine topic', { topic: 'ops/fine' })
    const c = await propose(b, [page('undone', [id])], [fine])
    assert.deepEqual(await waiting(b), [])
    await undo(c.undo)
    const revise = async (topic: string) =>
      save(b, `Revised ${topic}`, { topic, content: `Other words of ${topic}, ${w.now.getTime()}.` })
    assert.equal(await revise('ops/undone'), id)
    assert.equal(await revise('ops/fine'), fine)
    assert.deepEqual(await waiting(b), [fine], 'only what was not undone')
    // A person's correction waits too, and is counted; a collected candidate is given, so it is counted.
    const r = await w.callWeb(await web(), 'POST', `/v1/brains/${b.slug}/corrections`, {
      title: 'No',
      content: 'It is not so.',
    })
    assert.equal(r.status, 201, r.text)
    await worth(id, 9)
    await uses(b, id, 2)
    assert.deepEqual(await waiting(b), [fine])
    await uses(b, id, 1)
    assert.deepEqual(await waiting(b), [id, fine], 'it earned it')
    await propose(b, [page('other', [fine])], [id])
    assert.deepEqual(await waiting(b), [id], 'collected, and in no page')
  })

  it('CA-A28: only what used it after the undo counts, not a run or a session that goes on', async () => {
    const b = await brain()
    const id = await strong(b, 'Run source')
    for (const r of ['r1', 'r2', 'r3']) await uses(b, id, 1, { key: `run:x:${r}-${b.slug}`, sameDay: true })
    await undo((await propose(b, [page('runs', [id])])).undo)
    // Each run opens a session more, which does not use it.
    for (const r of ['r1', 'r2', 'r3'])
      await session(w, {
        id: `ses_${b.slug}_${r}`,
        brainId: b.id,
        accountId: cora.id,
        at: w.clock(),
        evidenceKey: `run:x:${r}-${b.slug}`,
      })
    assert.deepEqual(await candidates(b), [])
    // A run that uses it again does count, once; and so do the sessions of a day that had its use counted.
    await uses(b, id, 2, { key: `run:x:r1-${b.slug}`, sameDay: true })
    await uses(b, id, 1, { sameDay: true })
    assert.deepEqual(await candidates(b), [])
    await uses(b, id, 1, { sameDay: true })
    assert.deepEqual(
      (await health(b)).candidates.items.map((x) => [x.id, x.sessions]),
      [[id, 3]],
    )
    // Nobody knows when a guard of before the update was used.
    await w.db.query('UPDATE evidence_guards SET used_at = NULL WHERE item_id = $1', [id])
    assert.deepEqual(await candidates(b), [])
  })

  it('CA-A28: brought back, it is undone no more: the undo undone by a key, or its page written by a curator', async () => {
    const b = await brain()
    const byKey = await strong(b, 'By key')
    const byPerson = await strong(b, 'By person')
    const edited = await strong(b, 'Edited in')
    await byHand(b, page('has', []))
    const c = await propose(b, [page('k', [byKey])])
    const e = await propose(b, [
      {
        op: 'edit',
        address: 'has',
        baseRevision: 1,
        body: 'New.',
        sources: [{ entryId: edited }],
        reason: 'New.',
      },
    ])
    const d = await propose(b, [page('p', [byPerson])])
    await undo(c.undo, {}, b.writer)
    await undo(e.undo, {}, b.writer)
    await undo(d.undo)
    assert.deepEqual(await candidates(b), [])
    const again = [await undoOf(c.undo), await undoOf(e.undo)] as const
    for (const x of again) await undo(x, {}, b.writer)
    await byHand(b, page('p', [byPerson]))
    assert.deepEqual(await candidates(b), [], 'cited')
    for (const a of ['k', 'has', 'p']) await status(b, a, 'retired')
    assert.deepEqual((await candidates(b)).sort(), [byKey, edited, byPerson].sort())
    // And undone once more, it is undone again.
    for (const a of ['k', 'has']) await status(b, a, 'current')
    const f = await strong(b, 'Once more')
    const g = await propose(b, [page('m', [f])])
    await undo(g.undo, {}, b.writer)
    const back = await undoOf(g.undo)
    await undo(back, {}, b.writer)
    await undo(await undoOf(back), {}, b.writer)
    assert.equal(
      (await w.db.one("SELECT status FROM pages WHERE brain_id = $1 AND title = 'About m'", [b.id]))?.status,
      'retired',
    )
    assert.deepEqual(await candidates(b), [byPerson])
  })

  it('CA-A28: an agent that writes the page again brings nothing back', async () => {
    const b = await brain()
    const id = await strong(b, 'Insisted')
    await undo((await propose(b, [page('i', [id])])).undo)
    await propose(b, [page('i', [id])])
    await status(b, 'i', 'retired')
    assert.deepEqual(await candidates(b), [])
  })

  it('CA-A28: nor does a key that undoes a change which took the source out', async () => {
    const b = await brain()
    const id = await strong(b, 'Taken out')
    await undo((await propose(b, [page('t', [id])])).undo)
    await propose(b, [page('t', [id])])
    const out = await propose(b, [
      { op: 'edit', address: 't', baseRevision: 1, body: 'Without.', sources: [], reason: 'Not needed.' },
    ])
    await undo(out.undo, {}, b.writer)
    assert.equal((await w.db.query('SELECT 1 FROM page_sources WHERE entry_id = $1', [id])).length, 2)
    await status(b, 't', 'retired')
    assert.deepEqual(await candidates(b), [])
  })

  it('CA-A28: a person’s correction still waits, though a page that cited it was undone', async () => {
    const b = await brain()
    const r = await w.callWeb(await web(), 'POST', `/v1/brains/${b.slug}/corrections`, {
      title: 'Not so',
      content: 'It is this way.',
    })
    const id = (r.body.receipt as { entryId: string }).entryId
    await undo((await propose(b, [page('corrected', [id])])).undo)
    await w.db.query('UPDATE entries SET compiled = false WHERE id = $1', [id])
    assert.deepEqual(await waiting(b), [], 'it goes among the corrections, and all agree')
  })

  it('CA-A28: a merge that is undone leaves its sources as they were, also when their text is revised', async () => {
    const b = await brain()
    const id = await save(b, 'Merged', { topic: 'ops/merged' })
    await byHand(b, page('into', []))
    await propose(b, [page('from', [id])])
    const m = await propose(b, [
      { op: 'merge', address: 'into', from: 'from', baseRevision: 1, body: 'Both.', reason: 'The same.' },
    ])
    await undo(m.undo)
    await save(b, 'Merged', { topic: 'ops/merged', content: 'Other words.' })
    assert.deepEqual(await waiting(b), [id])
  })

  it('CA-A15: undone in two changes, two errors; brought back at once, none', async () => {
    const b = await brain()
    const id = await save(b, 'Twice')
    for (let i = 0; i < 2; i++) await undo((await propose(b, [page('same', [id])])).undo)
    assert.equal(await against(b, id), '3.00')
    await byHand(b, page('same', [id]))
    assert.equal(await against(b, id), '1.00')
    assert.deepEqual(await recount(w.db, b.id), [])
  })

  it('CA-A15: a curator who writes again what a key undid takes back nothing a person said', async () => {
    const b = await brain()
    const id = await save(b, 'Parts')
    const c = await propose(b, [page('pk', [id]), page('pp', [id])])
    await undo(c.undo, { parts: [0] }, b.writer)
    await undo(c.undo, { parts: [1] })
    assert.equal(await against(b, id), '2.00')
    await byHand(b, page('pk', [id]))
    assert.equal(await against(b, id), '2.00')
    await byHand(b, page('pp', [id]))
    assert.equal(await against(b, id), '1.00')
  })

  it('CA-A15, A22: a curator who retires a page and puts it back has it cite its sources by their hand', async () => {
    const b = await brain()
    const id = await strong(b, 'Put back')
    await byHand(b, page('r', []))
    const add = (rev: number) =>
      propose(b, [
        {
          op: 'edit',
          address: 'r',
          baseRevision: rev,
          body: 'New.',
          sources: [{ entryId: id }],
          reason: 'New.',
        },
      ])
    await undo((await add(1)).undo)
    await add(3)
    assert.equal(await against(b, id), '2.00', 'an agent put it again')
    await status(b, 'r', 'retired')
    assert.equal(await against(b, id), '2.00')
    await status(b, 'r', 'current')
    assert.equal(await against(b, id), '1.00')
    assert.deepEqual(await candidates(b), [])
    await status(b, 'r', 'stale')
    assert.deepEqual(await candidates(b), [], 'a page out of date cites it too')
    await status(b, 'r', 'retired')
    assert.deepEqual(await candidates(b), [id])
  })

  it('CA-B9, B14: a date by hand wins over being a candidate, before and after it', async () => {
    const b = await brain()
    const at = new Date(w.now.getTime() + 20 * DAY).toISOString()
    const id = await strong(b, 'Datedite', { type: 'step', expiresAt: at })
    const free = await strong(b, 'Datedite free', { type: 'step' })
    const seen = async () => {
      cole.key = await w.token(cole.id, { days: 365 })
      const context = String(
        (await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/context?task=datedite`)).body.text,
      )
      const plain = String((await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/context`)).body.text)
      const all = await w.call(
        cole.key,
        'GET',
        `/v1/search?q=datedite&brains=${b.slug}&in=entries&include=expired`,
      )
      return {
        found: (await found(b, 'datedite')).sort(),
        context: [id, free].filter((x) => context.includes(x)).sort(),
        plain: [id, free].filter((x) => plain.includes(x)).sort(),
        state: (all.body.items as { id: string; state: string }[]).find((x) => x.id === id)?.state,
        candidates: (await candidates(b)).sort(),
      }
    }
    const both = [id, free].sort()
    assert.deepEqual([await lapses(id), await lapses(free)], [at, null])
    w.advance(19 * DAY)
    assert.deepEqual(await seen(), {
      found: both,
      context: both,
      plain: both,
      state: 'active',
      candidates: both,
    })
    w.advance(2 * DAY)
    const one = [free]
    assert.deepEqual(await seen(), {
      found: one,
      context: one,
      plain: one,
      state: 'expired',
      candidates: one,
    })
    assert.equal(await lapses(id), at)
  })

  it('CA-B14: one search over two brains keeps the candidate of each, whatever days each gives its steps', async () => {
    const [a, b] = [await brain(), await brain()]
    const days = await w.callWeb(await web(), 'PUT', `/v1/brains/${a.slug}/wiki/settings`, {
      entryLifetimes: { step: 30 },
    })
    assert.equal(days.status, 200, days.text)
    const ids = {
      a: await strong(a, 'Bothite', { type: 'step' }),
      b: await strong(b, 'Bothite', { type: 'step' }),
      plainA: await save(a, 'Bothite plain', { type: 'step' }),
      plainB: await save(b, 'Bothite plain', { type: 'step' }),
    }
    const search = async () => {
      cole.key = await w.token(cole.id, { days: 365 })
      const out = []
      for (const brains of [`${a.slug},${b.slug}`, `${b.slug},${a.slug}`]) {
        const r = await w.call(cole.key, 'GET', `/v1/search?q=bothite&in=entries&brains=${brains}`)
        out.push((r.body.items as { id: string }[]).map((x) => x.id).sort())
      }
      assert.deepEqual(out[0], out[1])
      return out[0]
    }
    // Past the 7 days of the steps of one, before the shortest days the other has (14, of an attempt); and past both.
    for (let i = 0; i < 2; i++) {
      w.advance(10 * DAY)
      assert.deepEqual(await search(), [ids.a, ids.b, ids.plainA].sort())
    }
    w.advance(20 * DAY)
    assert.deepEqual(await search(), [ids.a, ids.b].sort())
  })

  it('CA-E7: 25 candidates: all are counted, the 20 most useful given; the most useful are 10, of what is in force', async () => {
    const b = await brain()
    const lapsed = await save(b, 'Lapsed', { type: 'step' })
    await worth(lapsed, 80)
    w.advance(8 * DAY)
    const ids: string[] = []
    for (let i = 0; i < 25; i++) ids.push(await strong(b, `Many ${i}`, {}, 10 + i))
    for (const a of ['old', 'gone']) await byHand(b, page(a, []))
    await w.db.query("UPDATE pages SET ev_for = 90 WHERE brain_id = $1 AND address IN ('old', 'gone')", [
      b.id,
    ])
    await status(b, 'old', 'stale')
    await status(b, 'gone', 'retired')
    const h = await health(b)
    const best = [...ids].reverse()
    assert.equal(h.candidates.count, 25)
    assert.deepEqual(
      h.candidates.items.map((x) => x.id),
      best.slice(0, 20),
    )
    assert.deepEqual(
      h.mostUseful.map((x) => x.title),
      ['About old', ...Array.from({ length: 9 }, (_, i) => `Many ${24 - i}`)],
    )
  })

  it('CA-A14: a session shown it that did not use it does not count', async () => {
    const b = await brain()
    const id = await save(b, 'Shown')
    await worth(id, 9)
    await uses(b, id, 1)
    for (let i = 0; i < 3; i++) {
      const s = await session(w, {
        id: `ses_${b.slug}_u${i}`,
        brainId: b.id,
        accountId: cora.id,
        at: w.clock(),
      })
      assert.equal((await fact(b, id, s, 'unused'))[0]?.status, 'counted')
      w.advance(DAY)
    }
    assert.deepEqual(await candidates(b), [])
    await uses(b, id, 2)
    assert.deepEqual(await candidates(b), [id])
  })

  it('CA-A14: 1.47 of usefulness is not enough, and 1.5 is', async () => {
    const b = await brain()
    const id = await strong(b, 'Edge')
    await worth(id, 3.5, 1.25)
    assert.deepEqual(await candidates(b), [])
    await worth(id, 3.75, 1.25)
    assert.deepEqual(await candidates(b), [id])
  })

  it('CA-X1: half of the room of the entries for the candidates while another waits, the most useful first; all of it if none does', async () => {
    const b = await brain()
    const small = (i: number) => ({ content: `${String(i).padStart(2, '0')} ${'x'.repeat(290)}` })
    const ids: string[] = []
    // Each takes 500: its title, its text and 200 more. The last saved is the most useful.
    for (let i = 0; i < 12; i++)
      ids.push(await strong(b, `Smol ${String(i).padStart(2, '0')}`, small(i), 10 + i))
    const best = [...ids].reverse()
    const ask = async (max: number) => {
      const p = await pack(b, `?maxChars=${max}`)
      return { ids: p.entries.map((e) => e.id), left: [p.remainingCandidates, p.remaining] }
    }
    assert.deepEqual(await ask(6000), { ids: best, left: [0, 0] })
    const other = await save(b, 'Another', small(99))
    assert.deepEqual(await ask(4000), { ids: [...best.slice(0, 4), other], left: [8, 8] })
    assert.deepEqual(await ask(6000), { ids: [...best.slice(0, 6), other], left: [6, 6] })
    const r = await w.callWeb(await web(), 'POST', `/v1/brains/${b.slug}/corrections`, {
      title: 'Long',
      content: 'y'.repeat(1700),
    })
    assert.equal(r.status, 201, r.text)
    // 1 904 for the correction; half of the other 2 096 is two of them.
    assert.deepEqual(await ask(4000), { ids: [...best.slice(0, 2), other], left: [10, 10] })
  })

  // An entry saved in a session of its own.
  const apart = async (b: B, id: string) => {
    const s = await session(w, { id: `ses_of_${id}`, brainId: b.id, accountId: cole.id, at: w.clock() })
    await w.db.query('UPDATE entries SET session_id = $2 WHERE id = $1', [id, s.id])
    return id
  }
  const editOf = (address: string, baseRevision: number, sources: string[]) => ({
    op: 'edit',
    address,
    baseRevision,
    body: `Written at ${baseRevision}.`,
    sources: sources.map((entryId) => ({ entryId })),
    reason: 'New.',
  })

  it('CA-X1: a collected candidate waits until a page cites it, another replaces it or its date passes', async () => {
    const b = await brain()
    const other = await save(b, 'In a page')
    const one = async (title: string, o: Json = {}) => apart(b, await strong(b, title, o))
    const cited = await one('To be cited')
    const replaced = await one('To be replaced')
    const at = new Date(w.now.getTime() + 2 * DAY).toISOString()
    const dated = await one('To pass its date', { expiresAt: at })
    await propose(b, [page('first', [other])], [cited, replaced, dated])
    assert.deepEqual((await waiting(b)).sort(), [cited, replaced, dated].sort())
    await propose(b, [page('cites', [cited])])
    assert.deepEqual((await waiting(b)).sort(), [replaced, dated].sort())
    const r = await w.callWeb(await web(), 'POST', `/v1/brains/${b.slug}/relations`, {
      from: other,
      to: replaced,
      kind: 'supersedes',
    })
    assert.ok(r.status < 300, r.text)
    assert.deepEqual(await waiting(b), [dated], 'alone, and collected')
    w.advance(3 * DAY)
    cole.key = await w.token(cole.id, { days: 365 })
    assert.deepEqual(await waiting(b), [])
  })

  it('CA-X1: the list of brains counts for each what waits in it, and no more', async () => {
    const [a, b] = [await brain(), await brain()]
    const collected = await strong(a, 'Collected here')
    await propose(a, [page('some', [await save(a, 'Some')])], [collected])
    await undo((await propose(a, [page('gone', [await save(a, 'Undone here')])])).undo)
    await w.db.query('UPDATE entries SET compiled = false WHERE brain_id = $1 AND id <> $2', [
      a.id,
      collected,
    ])
    const there = await strong(b, 'Collected there')
    await propose(b, [page('some', [await save(b, 'Some there')])], [there])
    for (const t of ['One', 'Two', 'Three']) await save(b, `${t} there`)
    await undo((await propose(b, [page('gone', [await save(b, 'Undone there')])])).undo)
    const list = (await w.callWeb(await web(), 'GET', '/v1/brains')).body.brains as {
      slug: string
      stats: { uncompiled: number }
    }[]
    const n = (x: B) => list.find((y) => y.slug === x.slug)?.stats.uncompiled
    assert.deepEqual([n(a), n(b)], [(await waiting(a)).length, (await waiting(b)).length])
    assert.deepEqual([n(a), n(b)], [2, 4])
  })

  it('CA-A28: what a page in force cites waits when its topic is revised, though an older change that cited it was undone', async () => {
    const b = await brain()
    const id = await save(b, 'Topic', { topic: 'ops/again' })
    await undo((await propose(b, [page('bad', [id])])).undo, {}, b.writer)
    await propose(b, [page('good', [id])])
    assert.deepEqual(await waiting(b), [])
    const revise = (content: string) => save(b, 'Topic', { topic: 'ops/again', content })
    assert.equal(await revise('A new fact.'), id)
    assert.deepEqual(await waiting(b), [id], 'or the page would stay behind, and nobody know')
    await status(b, 'good', 'stale')
    assert.deepEqual(await waiting(b), [id])
    await status(b, 'good', 'retired')
    assert.deepEqual(await waiting(b), [])
  })

  it('CA-A28: a key lifts only the marks of the undo it undoes, never those a person left', async () => {
    const b = await brain()
    const id = await strong(b, 'Of a person')
    await undo((await propose(b, [page('p', [id])])).undo)
    const again = await propose(b, [page('p', [id])])
    await undo(again.undo, {}, b.writer)
    await undo(await undoOf(again.undo), {}, b.writer)
    await propose(b, [editOf('p', 3, [])])
    assert.deepEqual(await candidates(b), [], 'a person undid it, and nothing used it since')
    // By parts: of one change, a person undid a page and a key the other.
    const two = await strong(b, 'By both')
    const c = await propose(b, [page('x', [two]), page('y', [two])])
    await undo(c.undo, { parts: [0] })
    await undo(c.undo, { parts: [1] }, b.writer)
    const [{ change_id: undone }] = (await w.db.query(
      `SELECT y.change_id FROM wiki_change_parts x JOIN wiki_change_parts y
         ON y.page_id = x.page_id AND y.revision_after = x.undo_revision WHERE x.change_id = $1 AND x.part = 1`,
      [c.undo],
    )) as [{ change_id: string }]
    await undo(undone, {}, b.writer)
    await status(b, 'y', 'retired')
    assert.deepEqual(await candidates(b), [])
    // The person who brings it back by hand lifts them all.
    await byHand(b, page('x', [two]))
    await status(b, 'x', 'retired')
    assert.deepEqual((await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [two])).length, 0)
    assert.ok((await candidates(b)).includes(two))
  })

  it('CA-A28: nor the mark a person left on the same page', async () => {
    const b = await brain()
    const id = await strong(b, 'Same page')
    await byHand(b, page('same', []))
    await undo((await propose(b, [editOf('same', 1, [id])])).undo)
    const again = await propose(b, [editOf('same', 3, [id])])
    await undo(again.undo, {}, b.writer)
    await undo(await undoOf(again.undo), {}, b.writer)
    await propose(b, [editOf('same', 6, [])])
    assert.equal((await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [id])).length, 1)
    assert.deepEqual(await candidates(b), [])
  })

  it('CA-A28: of three undone changes, the uses count from the last that is left', async () => {
    const b = await brain()
    const id = await strong(b, 'Thrice')
    await undo((await propose(b, [page('t1', [id])])).undo)
    await uses(b, id, 3, { sameDay: true })
    assert.deepEqual(await candidates(b), [id])
    w.advance(60_000)
    for (const a of ['t2', 't3']) await undo((await propose(b, [page(a, [id])])).undo)
    await byHand(b, page('t3', [id]))
    await status(b, 't3', 'retired')
    assert.equal((await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [id])).length, 2)
    assert.deepEqual(await candidates(b), [], 'nothing used it since the second')
  })

  it('CA-A28: a step of a run opened before the undo does not count because the run went on after it', async () => {
    const b = await brain()
    const id = await strong(b, 'First step')
    const step = (r: string, n: string) =>
      session(w, {
        id: `ses_${b.slug}_${r}${n}`,
        brainId: b.id,
        accountId: cora.id,
        at: w.clock(),
        evidenceKey: `run:x:${r}-${b.slug}`,
      })
    const runs = ['f1', 'f2', 'f3']
    const first = []
    for (const r of runs) first.push(await step(r, 'a'))
    w.advance(60_000)
    await undo((await propose(b, [page('fs', [id])])).undo)
    const later = []
    for (const r of runs) later.push(await step(r, 'b'))
    for (const s of first) await fact(b, id, s, 'used')
    assert.deepEqual(await candidates(b), [])
    for (const s of later) await fact(b, id, s, 'used')
    assert.deepEqual(await candidates(b), [id])
  })

  it('CA-A28: bringing back one page of a change brings its source back; one of two changes, only that one', async () => {
    const b = await brain()
    const whole = await strong(b, 'Two pages')
    await undo((await propose(b, [page('w1', [whole]), page('w2', [whole])])).undo)
    await byHand(b, page('w1', [whole]))
    await status(b, 'w1', 'retired')
    assert.deepEqual(await candidates(b), [whole])
    const twice = await strong(b, 'Two changes')
    const marks = () => w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [twice])
    for (const a of ['c1', 'c2']) await undo((await propose(b, [page(a, [twice])])).undo)
    assert.equal((await marks()).length, 2)
    await byHand(b, page('c1', [twice]))
    await status(b, 'c1', 'retired')
    assert.equal((await marks()).length, 1)
    assert.deepEqual(await candidates(b), [whole])
    await byHand(b, page('c2', [twice]))
    await status(b, 'c2', 'retired')
    assert.deepEqual((await candidates(b)).sort(), [whole, twice].sort())
  })

  it('CA-A28: a session opened before the undo does not count, whenever it says so; a later step of a run does', async () => {
    const b = await brain()
    const id = await strong(b, 'Read before')
    const open: string[] = []
    for (let i = 0; i < 3; i++) {
      const s = await w.call(cora.key, 'POST', `/v1/brains/${b.slug}/sessions`, { purpose: 'work' })
      open.push((s.body.session as { id: string }).id)
      assert.equal((await w.call(cora.key, 'GET', `/v1/entries/${id}?session=${open[i]}`)).status, 200)
    }
    const c = await propose(b, [page('rb', [id])])
    w.advance(60_000)
    await undo(c.undo)
    for (const sid of open) {
      const r = await w.call(cora.key, 'POST', `/v1/sessions/${sid}/summary`, {
        content: 'Done.',
        used: [id],
      })
      assert.ok(r.status < 300, r.text)
    }
    assert.deepEqual(await candidates(b), [], 'they had read it before')
    // Three runs: a step before the undo, and one after. The one of before says it last: the latest is kept.
    const at = new Date(w.now.getTime() - 10 * 60_000)
    for (const r of ['s1', 's2', 's3']) {
      const evidenceKey = `run:x:${r}-${b.slug}`
      const of = { brainId: b.id, accountId: cora.id, evidenceKey }
      const before = await session(w, { ...of, id: `ses_${b.slug}_${r}a`, at })
      const later = await session(w, { ...of, id: `ses_${b.slug}_${r}b`, at: w.clock() })
      assert.deepEqual(await candidates(b), [])
      await fact(b, id, before, 'used')
      await fact(b, id, later, 'used')
      await fact(b, id, { ...before }, 'useful')
    }
    assert.deepEqual(
      (await health(b)).candidates.items.map((x) => [x.id, x.sessions]),
      [[id, 3]],
    )
  })

  it('CA-A15: an agent puts back a page a curator had retired, and a person undoes it: its old sources get no error', async () => {
    const b = await brain()
    const id = await save(b, 'Old source')
    await byHand(b, page('back', [id]))
    await status(b, 'back', 'retired')
    const c = await propose(b, [{ op: 'status', address: 'back', status: 'current', reason: 'Needed.' }])
    await undo(c.undo)
    assert.equal(await against(b, id), '1.00')
    assert.deepEqual(await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [id]), [])
  })

  // Two that lock the same two entries: one, as `relate` does, in the order of their ids; the other, a curator in the web,
  // who takes back what an undo said of the last one and marks, or accuses, the first.
  const atOnce = async (b: B, a: string, z: string, act: () => Promise<{ status: number; text: string }>) => {
    const lock = 'SELECT id FROM entries WHERE id = $1 FOR NO KEY UPDATE'
    let acting: Promise<{ status: number; text: string }> | undefined
    await w.db.tx(async (tx) => {
      await tx.query(lock, [a])
      acting = act()
      const [{ pid }] = (await tx.query('SELECT pg_backend_pid() AS pid')) as [{ pid: number }]
      for (let i = 0; ; i++) {
        const [{ n }] = (await tx.query(
          'SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND $1 = ANY(pg_blocking_pids(pid))',
          [pid],
        )) as [{ n: number }]
        if (n > 0) break
        if (i >= 400)
          assert.fail(`nobody came to wait: ${JSON.stringify(await Promise.race([acting, 'still going']))}`)
        await new Promise((r) => setTimeout(r, 10))
      }
      await tx.query("SET LOCAL lock_timeout = '3s'")
      await tx.query(lock, [z])
    })
    const r = (await acting) as { status: number; text: string }
    assert.ok(r.status < 300, r.text)
    assert.equal(await against(b, z), '1.00')
  }
  const pair = async (b: B) => [await save(b, 'Left'), await save(b, 'Right')].sort() as [string, string]

  it('a curator who brings a source back locks all it touches in order: nobody waits for the other for ever', async () => {
    const b = await brain()
    const [a, z] = await pair(b)
    await undo((await propose(b, [page('locks', [z])])).undo)
    const session = await web()
    await atOnce(b, a, z, () =>
      w.callWeb(session, 'POST', `/v1/brains/${b.slug}/proposals`, {
        title: 'Again',
        ops: [page('locks', [z])],
        collected: [a],
      }),
    )
  })

  it('and so does an undo that brings one back and speaks against another', async () => {
    const b = await brain()
    const [a, z] = await pair(b)
    await undo((await propose(b, [page('locks', [z])])).undo)
    await propose(b, [page('locks', [z])])
    const c = await propose(b, [
      {
        op: 'edit',
        address: 'locks',
        baseRevision: 1,
        body: 'New.',
        sources: [{ entryId: a }],
        reason: 'New.',
      },
    ])
    const session = await web()
    await atOnce(b, a, z, () => w.callWeb(session, 'POST', `/v1/wiki/changes/${c.undo}/undo`, {}))
    assert.equal(await against(b, a), '2.00')
    await repeated(b, a, 1)
  })

  it('and a curator who writes a page with a source that is undone and another, and one who approves what waited', async () => {
    const b = await brain()
    // Undone by a key: a mark, and no error.
    const [a, z] = await pair(b)
    const cited = async (address: string) => undo((await propose(b, [page(address, [z])])).undo, {}, b.writer)
    await cited('mine')
    const s = await web()
    await atOnce(b, a, z, () =>
      w.callWeb(s, 'POST', `/v1/brains/${b.slug}/wiki/changes`, page('mine', [z, a])),
    )
    const marks = async () =>
      (await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [z])).length
    assert.equal(await marks(), 0)

    await byHand(b, page('kept', []))
    // And by a person: the error too.
    await undo((await propose(b, [editOf('kept', 1, [z])])).undo)
    assert.equal(await marks(), 1)
    const p = await w.callWeb(s, 'PUT', `/v1/brains/${b.slug}/protection/kept`, { protected: true })
    assert.ok(p.status < 300, p.text)
    const waits = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/proposals`, {
      title: 'Waits',
      ops: [editOf('kept', 3, [z])],
      collected: [a],
    })
    assert.equal(waits.body.status, 'held', waits.text)
    const id = (waits.body.proposal as { id: string } | undefined)?.id ?? String(waits.body.id)
    const { fingerprint } = (await w.callWeb(s, 'GET', `/v1/proposals/${id}/review`)).body
    await atOnce(b, a, z, () =>
      w.callWeb(s, 'POST', `/v1/proposals/${id}/approve`, { fingerprint, approve: [0] }),
    )
    assert.equal(await marks(), 0)
  })

  it('and a curator who puts back a page with a source that was undone, and collects another', async () => {
    const b = await brain()
    const [a, z] = await pair(b)
    await byHand(b, page('put', []))
    await undo((await propose(b, [editOf('put', 1, [a])])).undo, {}, b.writer)
    await propose(b, [editOf('put', 3, [a])])
    await status(b, 'put', 'retired')
    const s = await web()
    // What is brought back is the first of the two, and what is collected the last.
    await atOnce(b, a, z, () =>
      w.callWeb(s, 'POST', `/v1/brains/${b.slug}/proposals`, {
        title: 'Back',
        ops: [{ op: 'status', address: 'put', status: 'current', reason: 'It was fine.' }],
        collected: [z],
      }),
    )
    assert.deepEqual(await w.db.query('SELECT 1 FROM undone_sources WHERE entry_id = $1', [a]), [])
  })

  it('and a key that undoes an undo: what it brings back and what it takes out, together', async () => {
    const b = await brain()
    const [a, z] = await pair(b)
    await byHand(b, page('both', [a]))
    // The change takes `a` out and puts `z`: undone, `z` is marked; undone again, `z` is back and `a` is marked.
    const c = await propose(b, [editOf('both', 1, [z])])
    await undo(c.undo, {}, b.writer)
    const back = await undoOf(c.undo)
    await atOnce(b, a, z, () => w.call(b.writer, 'POST', `/v1/wiki/changes/${back}/undo`, {}))
    const marked = await w.db.query('SELECT entry_id FROM undone_sources WHERE brain_id = $1', [b.id])
    assert.deepEqual(
      marked.map((r) => r.entry_id),
      [a],
    )
  })

  it('and the same when what it brings back is the first of the two', async () => {
    const b = await brain()
    const [a, z] = await pair(b)
    await byHand(b, page('both', [z]))
    const c = await propose(b, [editOf('both', 1, [a])])
    await undo(c.undo, {}, b.writer)
    const back = await undoOf(c.undo)
    await atOnce(b, a, z, () => w.call(b.writer, 'POST', `/v1/wiki/changes/${back}/undo`, {}))
    const marked = await w.db.query('SELECT entry_id FROM undone_sources WHERE brain_id = $1', [b.id])
    assert.deepEqual(
      marked.map((r) => r.entry_id),
      [z],
    )
  })
})
