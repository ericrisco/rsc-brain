// Spec learning-memory C2 (plan §11.6.1, T019; CA-C14, «dos hechos a la vez … en cualquier orden»): 1 000 facts at once
// on 50 items from 20 accounts over 3 days, each in its own transaction; afterwards every count is 1 plus the sum of its
// register and every slot holds its invariant (recount is empty). The abuse case of gate C (H3): 50 sessions of one
// account on one day, at once, declaring the same item used — one fact. Seeded; RSC_EVIDENCE_SEEDS adds rounds.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { type EvidenceSession, type FactInput, recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'
import { asAccount, record, session } from './helpers.ts'

const DAY = 86_400_000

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

describe('evidence under concurrency (spec learning-memory C2)', { skip: skipPg }, () => {
  let w: World
  let brainId: string
  const items: string[] = []
  const accounts: string[] = []

  before(async () => {
    w = await world()
    const cur = await w.person('Cora')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'cc', purpose: 'Concurrency.' })
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'cc'"))?.id)
    for (let i = 0; i < 50; i++) {
      const r = await w.call(cur.key, 'POST', '/v1/brains/cc/entries', {
        type: 'fact',
        title: `Item ${i}`,
        content: `Fact ${i}.`,
      })
      items.push((r.body.receipt as { entryId: string }).entryId)
    }
    for (let a = 0; a < 20; a++) accounts.push((await w.person(`A${a}`)).id)
  })
  after(async () => w.close())

  const round = async (seed: number) => {
    const r = rng(seed)
    const sessions = new Map<string, EvidenceSession>()
    const start = w.clock().getTime()
    for (const [a, acc] of accounts.entries())
      for (let d = 0; d < 3; d++) {
        const id = `ses_${seed}_${a}_${d}`
        sessions.set(
          `${a}:${d}`,
          await session(w, { id, brainId, accountId: acc, at: new Date(start + d * DAY) }),
        )
      }
    const kinds: FactInput['fact'][] = ['used', 'useful', 'unused', 'unused', 'reinforced', 'misleading']
    const jobs = Array.from({ length: 1000 }, (_, n) => {
      const a = Math.floor(r() * accounts.length)
      const d = Math.floor(r() * 3)
      const f = kinds[Math.floor(r() * kinds.length)] as FactInput['fact']
      const s = sessions.get(`${a}:${d}`) as EvidenceSession
      const fact: FactInput = {
        brainId,
        kind: 'entry',
        itemId: items[Math.floor(r() * items.length)] as string,
        fact: f,
        session: s,
        cause: `seed:${seed}:${n}`,
        ...(f === 'misleading' ? { note: 'Wrong here.' } : {}),
      }
      return record(asAccount(w, accounts[a] as string), [fact])
    })
    await Promise.all(jobs)
    w.advance(4 * DAY)
  }

  it('CA-C14: 1 000 facts at once on 50 items, 20 accounts, 3 days: recount is empty', async () => {
    const extra = Number(process.env.RSC_EVIDENCE_SEEDS ?? 0) > 2000 ? 3 : 0
    for (let seed = 1; seed <= 1 + extra; seed++) {
      await round(seed)
      assert.deepEqual(await recount(w.db, brainId), [], `seed ${seed}`)
    }
    const lines = await w.db.one<{ n: number }>(
      'SELECT count(*)::int AS n FROM evidence WHERE brain_id = $1',
      [brainId],
    )
    assert.ok((lines?.n ?? 0) > 100, `lines ${lines?.n}`)
  })

  it('H3: 50 sessions of one account, one day, at once, all declaring the same item used: +0.5 once', async () => {
    const acc = accounts[0] as string
    const item = items[0] as string
    const before = await w.db.one<{ f: string }>('SELECT ev_for::text AS f FROM entries WHERE id = $1', [
      item,
    ])
    const ss = []
    for (let i = 0; i < 50; i++)
      ss.push(await session(w, { id: `ses_abuse_${i}`, brainId, accountId: acc, at: w.clock() }))
    await Promise.all(
      ss.map((s) =>
        record(asAccount(w, acc), [
          { brainId, kind: 'entry', itemId: item, fact: 'used', session: s, cause: `close:${s.id}` },
        ]),
      ),
    )
    const after = await w.db.one<{ f: string }>('SELECT ev_for::text AS f FROM entries WHERE id = $1', [item])
    assert.equal(Number(after?.f) - Number(before?.f), 0.5)
    assert.deepEqual(await recount(w.db, brainId), [])
  })
})
