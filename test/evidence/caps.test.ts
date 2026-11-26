// Review round 1 (E1, E2) of spec learning-memory C2: the daily cap is on the real day of the fact in the installation's
// zone, and a separate guard keeps each evidence key (a session, or a whole run) to one contribution per item. Proven by
// properties: random runs with reused run ids, steps across midnight, a zone that is not UTC; afterwards, per account,
// item and real day at most +0.5 for or +0.25 against, per evidence key and item the same, and recount empty. A run id is
// scoped to its account: another account naming the same run shares nothing. RSC_EVIDENCE_SEEDS adds seeds (default 12).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Principal } from '../../src/auth/principal.ts'
import { type FactInput, recordFacts, recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const HOUR = 3_600_000
const TZ = 'Europe/Madrid'

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('the two caps of evidence (review round 1, E1 and E2)', { skip: skipPg }, () => {
  let w: World
  let brainId: string
  const items: string[] = []
  const accounts: string[] = []

  before(async () => {
    w = await world()
    const cur = await w.person('Cora')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'cp', purpose: 'Caps.' })
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'cp'"))?.id)
    for (let i = 0; i < 4; i++) {
      const r = await w.call(cur.key, 'POST', '/v1/brains/cp/entries', {
        type: 'fact',
        title: `Cap ${i}`,
        content: `Fact ${i}.`,
      })
      items.push((r.body.receipt as { entryId: string }).entryId)
    }
    for (let a = 0; a < 3; a++) accounts.push((await w.service(`S${a}`)).id)
  })
  after(async () => w.close())

  const record = (accountId: string, fact: FactInput) =>
    w.db.tx((tx) =>
      recordFacts(
        tx,
        {
          db: tx,
          clock: w.clock,
          tz: TZ,
          who: { accountId, credential: { id: `crd_${accountId}`, kind: 'main' } } as unknown as Principal,
        },
        [fact],
      ),
    )

  it('random runs, reused run ids, midnight in Madrid: per account·item·day and per key·item, one contribution at most', async () => {
    const seeds = Math.max(12, Number(process.env.RSC_EVIDENCE_SEEDS ?? 0) / 200)
    let facts = 0
    for (let seed = 1; seed <= seeds; seed++) {
      const r = rng(seed)
      // Start a little before midnight in Madrid (22:xx UTC in winter), and walk across two days.
      w.now = new Date(Date.UTC(2026, 11, 1 + seed * 3, 22, 40))
      for (let n = 0; n < 60; n++) {
        w.advance(Math.floor(r() * 2 * HOUR))
        const a = Math.floor(r() * accounts.length)
        const acc = accounts[a] as string
        // Run ids from a small set, reused across days; sometimes a session of its own.
        const key = r() < 0.7 ? `run:${acc}:r${Math.floor(r() * 3)}` : `ses_${seed}_${n}`
        const fact = (['used', 'useful', 'unused', 'unused', 'reinforced'] as const)[
          Math.floor(r() * 5)
        ] as FactInput['fact']
        await record(acc, {
          brainId,
          kind: 'entry',
          itemId: items[Math.floor(r() * items.length)] as string,
          fact,
          session: { id: key, evidenceKey: key, work: 'task' },
          cause: `p:${seed}:${n}`,
        })
        facts += 1
      }
    }
    const use = "fact IN ('used', 'useful', 'unused', 'unused_retracted')"
    const perDay = await w.db.query(
      `SELECT account_id, item_id, day, sum(weight) FILTER (WHERE side = 'for') AS f, sum(weight) FILTER (WHERE side = 'against') AS a
         FROM evidence WHERE brain_id = $1 AND ${use} GROUP BY 1, 2, 3`,
      [brainId],
    )
    const perKey = await w.db.query(
      `SELECT evidence_key, item_id, sum(weight) FILTER (WHERE side = 'for') AS f, sum(weight) FILTER (WHERE side = 'against') AS a
         FROM evidence WHERE brain_id = $1 AND ${use} GROUP BY 1, 2`,
      [brainId],
    )
    const allowed = (f: unknown, a: unknown) => {
      const x = [Number(f ?? 0), Number(a ?? 0)].join()
      return ['0,0', '0.5,0', '0,0.25'].includes(x)
    }
    for (const row of perDay) assert.ok(allowed(row.f, row.a), `day ${JSON.stringify(row)}`)
    for (const row of perKey) assert.ok(allowed(row.f, row.a), `key ${JSON.stringify(row)}`)
    const reinforced = await w.db.query(
      `SELECT evidence_key, item_id FROM evidence WHERE brain_id = $1 AND fact = 'reinforced' GROUP BY 1, 2 HAVING count(*) > 1`,
      [brainId],
    )
    assert.deepEqual(reinforced, [])
    assert.deepEqual(await recount(w.db, brainId), [])
    // Days are those of Madrid: a fact at 23:30 UTC on the 1st is a fact of the 2nd.
    w.now = new Date(Date.UTC(2027, 0, 1, 23, 30))
    const s = `ses_madrid`
    await record(accounts[0] as string, {
      brainId,
      kind: 'entry',
      itemId: items[0] as string,
      fact: 'used',
      session: { id: s, evidenceKey: s, work: 'task' },
      cause: 'madrid',
    })
    const d = await w.db.one<{ day: string }>("SELECT day::text AS day FROM evidence WHERE cause = 'madrid'")
    assert.equal(d?.day, '2027-01-02')
    assert.ok(facts >= 720)
  })

  it('E1: replaying an old run id does not open a slot on a past day', async () => {
    const acc = accounts[1] as string
    w.now = new Date(Date.UTC(2030, 1, 10, 12))
    // An old session of the run, opened days before: under the first rule its facts went to that past day.
    await w.db.query(
      `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
       VALUES ('crd_old', $1, 'main', 'm', 'hh', 'abcd', 'write', false, $2, NULL) ON CONFLICT DO NOTHING`,
      [acc, new Date(Date.UTC(2030, 0, 1))],
    )
    await w.db.query(
      `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at, evidence_key)
       VALUES ('ses_old', $1, $2, 'crd_old', $3, $3, $4)`,
      [brainId, acc, new Date(Date.UTC(2030, 0, 1)), `run:${acc}:old`],
    )
    const fresh = await w.db.one<{ id: string }>(
      "SELECT id FROM entries WHERE brain_id = $1 AND title = 'Cap 3'",
      [brainId],
    )
    items[1] = String(fresh?.id)
    const key = `run:${acc}:old`
    const before = await w.db.one<{ f: string }>('SELECT ev_for::text AS f FROM entries WHERE id = $1', [
      items[1],
    ])
    for (let i = 0; i < 15; i++)
      await record(acc, {
        brainId,
        kind: 'entry',
        itemId: items[1] as string,
        fact: 'used',
        session: { id: `${key}:${i}`, evidenceKey: key, work: 'task' },
        cause: `replay:${i}`,
      })
    const after = await w.db.one<{ f: string }>('SELECT ev_for::text AS f FROM entries WHERE id = $1', [
      items[1],
    ])
    assert.equal(Number(after?.f) - Number(before?.f), 0.5)
  })

  it('E2: two accounts naming the same run share no key: each marks its own misleading', async () => {
    const svcA = await w.service('A')
    const svcB = await w.service('B')
    await w.member('cp', svcA.id, 'contributor')
    await w.member('cp', svcB.id, 'contributor')
    const keys = []
    for (const s of [svcA, svcB]) {
      const k = await w.call(s.key, 'POST', '/v1/keys/short', {
        writeBrain: 'cp',
        ref: 'x',
        ttlMinutes: 60,
        run: 'r1',
      })
      const id = (k.body.key as { id: string }).id
      const ses = await w.call(s.key, 'POST', '/v1/brains/cp/sessions', { forKey: id })
      keys.push((ses.body.session as { evidenceKey: string }).evidenceKey)
    }
    assert.notEqual(keys[0], keys[1])
    const out = []
    for (const [i, acc] of [svcA.id, svcB.id].entries())
      out.push(
        ...(await record(acc, {
          brainId,
          kind: 'entry',
          itemId: items[2] as string,
          fact: 'misleading',
          note: 'Wrong.',
          session: { id: `s${i}`, evidenceKey: keys[i] as string, work: 'task' },
          cause: `mis:${i}`,
        })),
      )
    assert.deepEqual(
      out.map((o) => o.status),
      ['counted', 'counted'],
    )
  })
})
