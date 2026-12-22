// The last review of spec learning-memory tranche 2 before it is published: each finding as the requests that showed it.
//   S3 a short key reads the facts and the declarations of its own credential, not those of the other short keys of its
//      service, the ones of its run included (plan §11.2.8).
//   S4 why a lesson was rejected never repeats a secret written as its type: the answer is kept for retries.
//   S6 rating what was forgotten since it was shown answers as what was purged, and as what never was.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Json = Record<string, unknown>
type Receipt = { entryId: string; deduplicated: boolean; used?: Json[] }

describe('the last review of tranche 2 (spec learning-memory)', { skip: skipPg }, () => {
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
})
