// The last review of spec learning-memory tranche 2 before it is published: each finding as the requests that showed it.
//   S3 a short key reads the facts and the declarations of its own credential, not those of the other short keys of its
//      service, the ones of its run included (plan §11.2.8).
//   S4 why a lesson was rejected never repeats a secret written as its type: the answer is kept for retries.
//   S5 a page a key wrote with no session of its own open is written by that key: none of its sessions of that
//      day gives it evidence.
//   S6 rating what was forgotten since it was shown answers as what was purged, and as what never was.
//   C1 a save 0.10.0 took and never answered, sent again after the update, gets its receipt.
//   C4 an item the account used that day is not «unused» that day, though its use counted another day, in both orders.
//   C3 saying the same again declares more, never less: the ids join, each in the session that said them.
//   V1 a date by hand is of whoever wrote the entry and of the curators: nobody else's save moves it, it is saved apart.
//   W2 nor does a revision of its topic: the text is kept, the date stays, and the receipt says until when.
//   C2 an entry that absorbs a save lasts as long as the save would have, and never less than it would have itself.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Json = Record<string, unknown>
type Receipt = { entryId: string; deduplicated: boolean; used?: Json[]; lapsesAt?: string | null }

describe('the last review of tranche 2 (spec learning-memory)', { skip: skipPg, timeout: 120_000 }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let svc: { id: string; key: string }
  const B = '/v1/brains/fr'
  const save = async (key: string, body: Json) => {
    const r = await w.call(key, 'POST', `${B}/entries`, { type: 'fact', ...body })
    assert.equal(r.status, 201, r.text)
    return r.body.receipt as Receipt
  }
  const open = async (key: string, body: Json = {}) =>
    ((await w.call(key, 'POST', `${B}/sessions`, { purpose: 'w', ...body })).body.session as { id: string })
      .id
  const see = async (key: string, id: string, s?: string) =>
    assert.equal((await w.call(key, 'GET', `/v1/entries/${id}${s ? `?session=${s}` : ''}`)).status, 200)
  const rate = (key: string, body: Json) => w.call(key, 'POST', `${B}/ratings`, body)
  const mint = async (ref: string, run?: string) =>
    (
      await w.call(svc.key, 'POST', '/v1/keys/short', {
        writeBrain: 'fr',
        ref,
        ttlMinutes: 60,
        ...(run ? { run } : {}),
      })
    ).body.key as { id: string; secret: string }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'fr', purpose: 'Final review.' })
    await w.member('fr', con.id, 'contributor')
    await w.member('fr', svc.id, 'contributor')
    w.advance(DAY)
  })
  after(async () => {
    assert.deepEqual(await recount(w.db), [])
    await w.close()
  })

  it('S3: a short key sees nothing of the other short keys, of its run or not; the service sees them all', async () => {
    const x = (await save(cur.key, { title: 'Alpha', content: 'Alpha item.' })).entryId
    const [k1, same, other] = [await mint('s1', 'R1'), await mint('s2', 'R1'), await mint('s3', 'R2')]
    const facts = async (key: string) =>
      (await w.call(key, 'GET', `${B}/items/${x}/evidence`)).body.facts as { fact: string; note?: string }[]
    const declared = async (key: string, id: string) =>
      ((await w.call(key, 'GET', `/v1/entries/${id}`)).body.entry as { usedDeclared?: string[] }).usedDeclared
    // k1 is shown x and does not use it; then another step of k1 uses it and marks it.
    const s1 = await open(svc.key, { forKey: k1.id })
    await see(k1.secret, x)
    const e = await save(k1.secret, { title: 'By k1', content: 'Written by k1.', used: [x] })
    assert.equal(
      (await rate(k1.secret, { item: x, verdict: 'misleading', note: 'private note of k1' })).status,
      201,
    )
    for (const k of [same, other]) {
      assert.deepEqual(await facts(k.secret), [])
      assert.equal(await declared(k.secret, e.entryId), undefined)
    }
    assert.deepEqual((await facts(k1.secret)).map((f) => f.fact).sort(), ['misleading', 'used'])
    assert.deepEqual(await declared(k1.secret, e.entryId), [x])
    assert.equal((await facts(svc.key)).length, 2)
    assert.deepEqual(await declared(svc.key, e.entryId), [x])

    // What the service declares when it closes the session of the key is of that key's session.
    const y = (await save(cur.key, { title: 'Beta', content: 'Beta item.' })).entryId
    await see(k1.secret, y)
    await w.call(svc.key, 'POST', `/v1/sessions/${s1}/summary`, { content: 'Done.', used: [] })
    const ofY = async (key: string) =>
      (await w.call(key, 'GET', `${B}/items/${y}/evidence`)).body.facts as { fact: string }[]
    assert.deepEqual(
      (await ofY(k1.secret)).map((f) => f.fact),
      ['unused'],
    )
    // Another key uses it that day: it takes back the «unused» of k1, and sees only its own use.
    await see(other.secret, y)
    await save(other.secret, { title: 'By k3', content: 'Written by k3.', used: [y] })
    assert.deepEqual(
      (await ofY(other.secret)).map((f) => f.fact),
      ['used'],
    )
    assert.deepEqual(
      (await ofY(svc.key)).map((f) => f.fact),
      ['unused', 'unused_retracted', 'used'],
    )
  })
  it('S4: a secret written as the type of a lesson is not repeated, nor kept with the answer', async () => {
    const token = `ghp_${'aB3dE5gH7jK9mN1pQ3sT5vW7xY9zA1cD3eF5'}`
    const s = await open(con.key)
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      requestKey: 's4',
      learnings: [
        { type: token, title: 'a', content: 'b' },
        { type: 'poem', title: 'a', content: 'b' },
      ],
    })
    assert.equal(r.status, 201, r.text)
    const said = (r.body.closed as { learnings: { status: string; reason: string }[] }).learnings
    assert.deepEqual(
      said.map((l) => l.status),
      ['rejected', 'rejected'],
    )
    assert.match(said[1]?.reason ?? '', /Unknown entry type "poem"/)
    assert.ok(!r.text.includes(token), r.text)
    const kept = await w.db.query('SELECT 1 FROM request_keys WHERE receipt::text LIKE $1', [`%${token}%`])
    assert.equal(kept.length, 0)
    const saved = await w.call(con.key, 'POST', `${B}/entries`, { type: token, title: 'a', content: 'b' })
    assert.equal(saved.status, 400)
    assert.ok(!saved.text.includes(token), saved.text)
  })
  it('S6: rating what was forgotten since it was shown answers, byte for byte, as what was purged or invented', async () => {
    const admin = await w.person('Ada', { isAdmin: true })
    const gone = (await save(cur.key, { title: 'Gone', content: 'Gone item.' })).entryId
    const wiped = (await save(cur.key, { title: 'Wiped', content: 'Wiped item.' })).entryId
    const s = await open(con.key)
    await see(con.key, gone, s)
    await see(con.key, wiped, s)
    assert.equal((await w.call(cur.key, 'POST', `/v1/entries/${gone}/forget`, { reason: 'x' })).status, 200)
    assert.equal((await w.call(admin.key, 'POST', `/v1/entries/${wiped}/purge`, { reason: 'x' })).status, 200)
    for (const verdict of ['useful', 'misleading']) {
      const answers = []
      for (const item of [gone, wiped, 'ent_0123456789ab'])
        answers.push(await rate(con.key, { item, verdict, session: s, note: 'Why.' }))
      assert.deepEqual(
        answers.map((r) => [r.status, r.body.error?.code]),
        [
          [400, 'not_shown'],
          [400, 'not_shown'],
          [400, 'not_shown'],
        ],
      )
      assert.equal(new Set(answers.map((r) => r.text)).size, 1)
    }
    // Marked at the close, by the same steps.
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, {
      content: 'Done.',
      misleading: [gone, wiped].map((id) => ({ id, note: 'Why.' })),
    })
    assert.deepEqual(
      (r.body.closed as { misleading: Json[] }).misleading.map((x) => [x.status, x.reason]),
      [
        ['rejected', 'not shown in this session'],
        ['rejected', 'not shown in this session'],
      ],
    )
    // Brought back, it is rated as before.
    assert.equal((await w.call(cur.key, 'POST', `/v1/entries/${gone}/recover`, {})).status, 200)
    const t = await open(con.key)
    await see(con.key, gone, t)
    assert.equal((await rate(con.key, { item: gone, verdict: 'useful', session: t })).status, 201)
  })
  it('S5: a page written with no session open is the key’s: it gives it no evidence, in no session of it that day', async () => {
    const write = async (key: string, address: string) => {
      const r = await w.call(key, 'POST', `${B}/proposals`, {
        title: address,
        ops: [
          {
            op: 'create',
            address,
            type: 'topic',
            title: `Page ${address}`,
            summary: 's',
            body: 'Mine.',
            reason: 'r',
            sources: [{ url: 'https://example.com', title: 'x' }],
          },
        ],
      })
      assert.equal(r.status, 201, r.text)
      assert.equal((r.body.proposal as { status: string }).status, 'applied')
    }
    const read = async (key: string, address: string, s?: string) => {
      const r = await w.call(key, 'GET', `${B}/pages/${address}${s ? `?session=${s}` : ''}`)
      return (r.body.page as { id: string }).id
    }
    const own = 'written in this session'
    const dan = await w.person('Dan')
    await w.member('fr', dan.id, 'contributor')

    // No session at all: neither its session of the day nor one it opens later.
    await write(dan.key, 'own-one')
    const one = await read(dan.key, 'own-one')
    assert.equal((await rate(dan.key, { item: one, verdict: 'useful' })).body.evidence, own)
    const s = await open(dan.key)
    await read(dan.key, 'own-one', s)
    assert.equal((await rate(dan.key, { item: one, verdict: 'useful', session: s })).body.evidence, own)
    // With only its session of the day, which it did not open.
    const t0 = await open(dan.key)
    for (const x of [s, t0]) await w.call(dan.key, 'POST', `/v1/sessions/${x}/end`)
    await save(dan.key, { title: 'Of the day', content: 'Saved with no session.' })
    await write(dan.key, 'own-two')
    const t = await open(dan.key)
    const two = await read(dan.key, 'own-two', t)
    await read(dan.key, 'own-one', t)
    const closed = await w.call(dan.key, 'POST', `/v1/sessions/${t}/summary`, {
      content: 'Done.',
      used: [two],
    })
    const c = closed.body.closed as { used: Json[]; unused: number }
    assert.deepEqual(c.used, [{ id: two, status: 'no_evidence', reason: own }])
    assert.equal(c.unused, 0)
    // A step of a run: the page is the run's, for its other steps too, whoever closes their sessions.
    const [a, b] = [await mint('p1', 'RP'), await mint('p2', 'RP')]
    await write(a.secret, 'own-run')
    const sb = await open(svc.key, { forKey: b.id })
    const ofRun = await read(b.secret, 'own-run', sb)
    const byRun = await w.call(svc.key, 'POST', `/v1/sessions/${sb}/summary`, { content: 'x', used: [ofRun] })
    assert.deepEqual((byRun.body.closed as { used: Json[] }).used, [
      { id: ofRun, status: 'no_evidence', reason: own },
    ])
    // Another day it is a page like any other, as one written in a session is for the next (the hand count of the test brain).
    w.advance(DAY)
    const next = await open(dan.key)
    await read(dan.key, 'own-two', next)
    assert.equal(
      (await rate(dan.key, { item: two, verdict: 'useful', session: next })).body.evidence,
      'counted',
    )
    // Anyone else counts, and so does a later session of a key that wrote it in one it had opened.
    const others = await open(con.key)
    await read(con.key, 'own-one', others)
    assert.equal(
      (await rate(con.key, { item: one, verdict: 'useful', session: others })).body.evidence,
      'counted',
    )
    const first = await open(con.key)
    await write(con.key, 'own-session')
    await w.call(con.key, 'POST', `/v1/sessions/${first}/end`)
    const later = await open(con.key)
    const page = await read(con.key, 'own-session', later)
    assert.equal(
      (await rate(con.key, { item: page, verdict: 'useful', session: later })).body.evidence,
      'counted',
    )
  })
  it('C1: a request key kept by 0.10.0 answers its retry with the same receipt', async () => {
    const body = { type: 'fact', title: 'Kept across the update', content: 'Same text.', requestKey: 'c1' }
    const first = await w.call(con.key, 'POST', `${B}/entries`, body)
    assert.equal(first.status, 201, first.text)
    // The hash as 0.10.0 made it: the brain, the entry as it is kept, on whose behalf, and the session.
    const brain = (await w.db.one("SELECT id FROM brains WHERE slug = 'fr'"))?.id
    const kept = {
      type: 'fact',
      title: body.title,
      content: body.content,
      topic: null,
      appliesTo: null,
      tags: [],
      refs: [],
      reviewAfter: null,
      expiresAt: null,
      redactions: 0,
    }
    const sha = (s: string) => createHash('sha256').update(s).digest('hex')
    await w.db.query('UPDATE request_keys SET request_hash = $1 WHERE key = $2', [
      sha(JSON.stringify([brain, kept, null, null])),
      sha('c1'),
    ])
    const again = await w.call(con.key, 'POST', `${B}/entries`, body)
    assert.equal(again.status, 201, again.text)
    assert.equal(again.text, first.text)
    // What it says it used is part of the request all the same.
    const other = await w.call(con.key, 'POST', `${B}/entries`, { ...body, used: [] })
    assert.equal(other.status, 409)
    assert.equal(other.body.error?.code, 'request_key_reused')
  })
  it('C4: a run that used it yesterday uses it again today: another run that did not use it takes nothing off', async () => {
    const counts = async (id: string) => {
      const r = await w.db.one('SELECT ev_for::text AS f, ev_against::text AS a FROM entries WHERE id = $1', [
        id,
      ])
      return `${r?.f}/${r?.a}`
    }
    for (const order of ['use first', 'unused first', 'unused, used by a third run after'] as const) {
      const x = (await save(cur.key, { title: `Across midnight, ${order}`, content: `Item ${order}.` }))
        .entryId
      const step = async (run: string, n: number) => {
        const k = await mint(`${order} ${run} ${n}`, `${run} ${order}`)
        const s = await open(svc.key, { forKey: k.id })
        await see(k.secret, x, s)
        return async (used: string[]) => {
          const r = await w.call(k.secret, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used })
          assert.equal(r.status, 201, r.text)
        }
      }
      await (await step('A', 1))([x])
      assert.equal(await counts(x), '1.50/1.00')
      w.advance(DAY)
      const [a, b] = [await step('A', 2), await step('B', 1)]
      if (order === 'use first') {
        await a([x])
        await b([])
      } else {
        await b([])
        assert.equal(await counts(x), '1.50/1.25')
        await a([x])
      }
      assert.equal(await counts(x), '1.50/1.00', order)
      assert.deepEqual(await recount(w.db), [])
      // The day still has its one use to count, by a run that had not counted.
      if (order === 'unused, used by a third run after') {
        await (await step('C', 1))([x])
        assert.equal(await counts(x), '2.00/1.00')
        await (await step('D', 1))([])
        assert.equal(await counts(x), '2.00/1.00')
      }
    }
  })
  it('C3: an absorbed save keeps what the first one declared, and each session its own', async () => {
    const [x, y, z] = [
      (await save(cur.key, { title: 'Used one', content: 'First used.' })).entryId,
      (await save(cur.key, { title: 'Used two', content: 'Second used.' })).entryId,
      (await save(cur.key, { title: 'Used three', content: 'Third used.' })).entryId,
    ]
    const declared = async (key: string, id: string) =>
      ((await w.call(key, 'GET', `/v1/entries/${id}`)).body.entry as { usedDeclared?: string[] }).usedDeclared
    const close = async (s: string) => {
      const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done.', used: [] })
      const items = await w.db.query<{ item_id: string }>(
        'SELECT item_id FROM session_items WHERE session_id = $1 AND used',
        [s],
      )
      return {
        unused: (r.body.closed as { unused: number }).unused,
        used: items.map((i) => i.item_id).sort(),
      }
    }
    const lesson = { type: 'learning', title: 'Lesson', content: 'What was used helps.' }
    const s = await open(con.key)
    for (const id of [x, y]) await see(con.key, id, s)
    const first = await save(con.key, { ...lesson, sessionId: s, used: [x] })
    const again = await save(con.key, { ...lesson, sessionId: s, used: [] })
    assert.equal(again.deduplicated, true)
    assert.deepEqual(await declared(con.key, first.entryId), [x])
    await save(con.key, { ...lesson, sessionId: s, used: [y, x] })
    assert.deepEqual(await declared(con.key, first.entryId), [x, y])
    // Said again from another session, open at once: neither loses what it said.
    w.advance(60_000)
    const t = await open(con.key)
    await see(con.key, z, t)
    await save(con.key, { ...lesson, sessionId: t, used: [z] })
    assert.deepEqual(await declared(con.key, first.entryId), [x, y, z])
    assert.deepEqual(await declared(cur.key, first.entryId), [x, y, z])
    const [ofS, ofT] = [await close(s), await close(t)]
    assert.deepEqual(ofS, { unused: 0, used: [x, y].sort() })
    assert.equal(ofT.unused, 0)
    assert.ok(ofT.used.includes(z))
    // An empty declaration is one: «I used nothing».
    const none = await save(con.key, {
      type: 'learning',
      title: 'Nothing',
      content: 'Used nothing.',
      used: [],
    })
    assert.deepEqual(await declared(con.key, none.entryId), [])
  })
  it('C2: saying the same again renews it, as a new save would last; a date set by hand only moves later', async () => {
    const at = (days: number) => new Date(w.now.getTime() + days * DAY).toISOString()
    const lapses = async (id: string) =>
      ((await w.call(cur.key, 'GET', `/v1/entries/${id}`)).body.entry as { lapsesAt: string | null }).lapsesAt
    let n = 0
    // Saved now with one date and, 10 days later, the same again with another: when it lapses, in days from the second.
    const twice = async (type: string, first: number | null, second: number | null) => {
      n += 1
      const body = { type, title: `Lasting ${n}`, content: `How long ${n} lasts.` }
      const start = w.now
      const a = await save(cur.key, { ...body, ...(first === null ? {} : { expiresAt: at(first) }) })
      w.advance(10 * DAY)
      const b = await save(cur.key, { ...body, ...(second === null ? {} : { expiresAt: at(second) }) })
      assert.equal(b.entryId, a.entryId)
      const until = await lapses(a.entryId)
      assert.equal(b.lapsesAt, until, 'the receipt says it')
      const days = until === null ? null : (new Date(until).getTime() - w.now.getTime()) / DAY
      w.now = start
      return days
    }
    // A note lasts 30 days, a fact for ever. A date of the first save is said from the day it was made.
    assert.equal(await twice('note', null, null), 30)
    assert.equal(await twice('note', 12, null), 30)
    assert.equal(await twice('note', 100, null), 90)
    assert.equal(await twice('note', null, 90), 90)
    assert.equal(await twice('note', null, 1), 30)
    assert.equal(await twice('note', 12, 5), 5)
    assert.equal(await twice('note', 100, 5), 90)
    assert.equal(await twice('fact', 12, null), null)
    assert.equal(await twice('fact', null, 5), null)
    assert.equal(await twice('fact', 12, 60), 60)
    // Pinned, it does not lapse, and does not start to for being said again with a date.
    const p = await save(cur.key, { type: 'note', title: 'Pinned', content: 'It stays.' })
    assert.equal(
      (await w.call(cur.key, 'POST', `/v1/entries/${p.entryId}/pin`, { pinned: true })).status,
      200,
    )
    await save(con.key, { type: 'note', title: 'Pinned', content: 'It stays.', expiresAt: at(90) })
    assert.equal(await lapses(p.entryId), null)
  })
  it('V1: a date by hand is moved only by who may change it; a save of anybody else is an entry of its own', async () => {
    const at = (days: number) => new Date(w.now.getTime() + days * DAY).toISOString()
    const expires = async (id: string) =>
      ((await w.call(cur.key, 'GET', `/v1/entries/${id}`)).body.entry as { expiresAt: string | null })
        .expiresAt
    const eve = await w.person('Eve')
    await w.member('fr', eve.id, 'contributor')
    const note = (title: string) => ({ type: 'note', title, content: `What ${title} says.` })
    // Cole writes it with a date; Eve may not change it (the route that does says so).
    const until = at(5)
    const his = await save(con.key, { ...note('Dated'), expiresAt: until })
    const by = await w.call(eve.key, 'POST', `/v1/entries/${his.entryId}/schedule`, { expiresAt: null })
    assert.equal(by.status, 403, by.text)
    const hers = await save(eve.key, note('Dated'))
    assert.deepEqual([hers.deduplicated, hers.lapsesAt], [false, undefined])
    assert.notEqual(hers.entryId, his.entryId)
    assert.equal(await expires(his.entryId), until)
    // Said again by her, with a date: it is her own entry, and she may give it one.
    const dated = await save(eve.key, { ...note('Dated'), expiresAt: at(90) })
    assert.deepEqual([dated.entryId, dated.lapsesAt], [hers.entryId, at(90)])
    assert.equal(await expires(his.entryId), until)
    // Cole again: his own, renewed.
    const again = await save(con.key, note('Dated'))
    assert.deepEqual([again.entryId, again.lapsesAt], [his.entryId, at(30)])
    // One with no date by hand is not given one by whoever may not; a date that changes nothing is no reason to part.
    const plain = await save(con.key, note('Plain'))
    const longer = await save(eve.key, { ...note('Plain'), expiresAt: at(90) })
    assert.equal(longer.deduplicated, false)
    assert.equal(await expires(plain.entryId), null)
    assert.equal(await expires(longer.entryId), at(90))
    const other = await save(con.key, note('Another'))
    const shorter = await save(eve.key, { ...note('Another'), expiresAt: at(1) })
    assert.equal(shorter.entryId, other.entryId)
    // A curator may.
    const third = await save(con.key, { ...note('By a curator'), expiresAt: at(5) })
    const boss = await save(cur.key, note('By a curator'))
    assert.deepEqual([boss.entryId, boss.lapsesAt], [third.entryId, at(30)])
    assert.equal(await expires(third.entryId), null)
  })
  it('W2: a revision of its topic keeps a date by hand unless who saves may change it; the receipt says until when', async () => {
    const at = (days: number) => new Date(w.now.getTime() + days * DAY).toISOString()
    const read = async (id: string) =>
      (await w.call(cur.key, 'GET', `/v1/entries/${id}`)).body.entry as {
        content: string
        revision: number
        expiresAt: string | null
        lapsesAt: string | null
      }
    const ida = await w.person('Ida')
    await w.member('fr', ida.id, 'contributor')
    const put = (key: string, topic: string, content: string, expiresAt?: string) =>
      save(key, { type: 'note', title: topic, topic, content, ...(expiresAt ? { expiresAt } : {}) })
    const until = at(5)
    const his = await put(con.key, 'w2/dated', 'One.', until)
    // Ida may not change it: her text is the next revision, with no date, a later one or a sooner one.
    for (const [i, given] of [undefined, at(90), at(1)].entries()) {
      const hers = await put(ida.key, 'w2/dated', `Hers ${i}.`, given)
      const now = await read(his.entryId)
      assert.deepEqual([hers.entryId, hers.lapsesAt], [his.entryId, until])
      assert.deepEqual([now.content, now.revision, now.expiresAt], [`Hers ${i}.`, i + 2, until])
      assert.equal(now.lapsesAt, until)
    }
    // Nor does she give one to an entry of his that has none: it lasts what its type lasts, from now.
    const plain = await put(con.key, 'w2/plain', 'One.')
    w.advance(DAY)
    const longer = await put(ida.key, 'w2/plain', 'Two.', at(90))
    assert.deepEqual([longer.entryId, longer.lapsesAt], [plain.entryId, at(30)])
    assert.equal((await read(plain.entryId)).expiresAt, null)
    // Its author and a curator say the date with each save: another one, or none.
    const moved = await put(con.key, 'w2/dated', 'His.', at(60))
    assert.deepEqual([moved.entryId, moved.lapsesAt], [his.entryId, at(60)])
    const cleared = await put(con.key, 'w2/dated', 'His again.')
    assert.equal(cleared.lapsesAt, at(30))
    assert.equal((await read(his.entryId)).expiresAt, null)
    const boss = await put(cur.key, 'w2/dated', 'A curator.', at(7))
    assert.equal(boss.lapsesAt, at(7))
    const bossed = await put(cur.key, 'w2/dated', 'A curator again.')
    assert.equal(bossed.lapsesAt, at(30))
    // A date that has passed says nothing of the new text: it lasts what she says, or what its type lasts, and is found.
    const over = await put(con.key, 'w2/over', 'Frozen until Friday.', at(3))
    w.advance(5 * DAY)
    const ended = await put(ida.key, 'w2/over', 'The freeze is over.')
    assert.deepEqual([ended.entryId, ended.lapsesAt], [over.entryId, at(30)])
    const found = await w.call(ida.key, 'GET', '/v1/search?q=freeze+over&brains=fr&in=entries')
    assert.deepEqual(
      (found.body.items as { id: string }[]).map((x) => x.id),
      [over.entryId],
    )
    const again = await put(con.key, 'w2/over2', 'Until noon.', at(1))
    w.advance(DAY)
    assert.equal((await put(ida.key, 'w2/over2', 'Until May.', at(50))).lapsesAt, at(50))
    assert.equal((await read(again.entryId)).expiresAt, at(50))
    // The same request again answers the same.
    const retry = { type: 'note', title: 'Keyed', topic: 'w2/dated', content: 'Keyed.', requestKey: 'w2-k' }
    assert.deepEqual(await save(ida.key, retry), await save(ida.key, retry))
  })
  it('W2: nor does it move the date to review it, unless that has passed', async () => {
    const at = (days: number) => new Date(w.now.getTime() + days * DAY).toISOString()
    const review = async (id: string) =>
      ((await w.call(cur.key, 'GET', `/v1/entries/${id}`)).body.entry as { reviewAfter: string | null })
        .reviewAfter
    const uma = await w.person('Uma')
    await w.member('fr', uma.id, 'contributor')
    const put = (key: string, content: string, reviewAfter?: string) =>
      save(key, {
        title: 'Reviewed',
        topic: 'w2/review',
        content,
        ...(reviewAfter ? { reviewAfter } : {}),
      })
    const until = at(5)
    const { entryId } = await put(con.key, 'One.', until)
    for (const [i, given] of [undefined, at(90), at(1)].entries()) {
      assert.equal((await put(uma.key, `Hers ${i}.`, given)).entryId, entryId)
      assert.equal(await review(entryId), until)
    }
    // Its author and a curator say it with each save.
    await put(con.key, 'His.', at(8))
    assert.equal(await review(entryId), at(8))
    await put(cur.key, 'A curator.')
    assert.equal(await review(entryId), null)
    // Nor does she give one to an entry of his that has none.
    await put(uma.key, 'Hers with a date.', at(9))
    assert.equal(await review(entryId), null)
    // One that has passed asked for this very review: the date is hers, or there is none.
    await put(con.key, 'Until tomorrow.', at(1))
    w.advance(DAY)
    await put(uma.key, 'Reviewed by her.', at(20))
    assert.equal(await review(entryId), at(20))
    w.advance(20 * DAY)
    await put(uma.key, 'Reviewed again.')
    assert.equal(await review(entryId), null)
  })
})
