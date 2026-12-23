// What an agent reviews (spec rsc-brain-agent-review) in a brain that learns from use (spec learning-memory C1, C2, E):
// keeping a change says that it is right, not that it was used, so it leaves no evidence, no mark and no «written by»;
// the page is still one no person has seen; and Memory use counts what waits for a person as Review later does.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const USE = [
  'evidence',
  'evidence_slots',
  'evidence_guards',
  'session_marks',
  'session_items',
  'session_writes',
  'entry_declarations',
]

describe('an agent’s review is not evidence of use', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let hermes: { id: string; key: string }
  let coraWeb: string
  const good = (r: Call) => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r.body
  }
  const propose = async (...addresses: string[]) => {
    const b = good(
      await w.call(cole.key, 'POST', '/v1/brains/rv/proposals', {
        title: 'P',
        ops: addresses.map((address) => ({
          op: 'create',
          address,
          type: 'topic',
          title: address,
          summary: 'S.',
          body: 'B.',
          sources: [{ url: 'https://example.com/a' }],
          reason: 'R.',
        })),
      }),
    )
    return String(b.undo)
  }
  const session = async () =>
    String(
      (good(await w.call(hermes.key, 'POST', '/v1/brains/rv/sessions', { purpose: 'S' })).session as Json).id,
    )
  const keep = async (id: string) => {
    const { fingerprint } = good(await w.call(hermes.key, 'GET', `/v1/wiki/changes/${id}`))
    good(
      await w.call(hermes.key, 'POST', `/v1/wiki/changes/${id}/keep`, {
        fingerprint,
        reason: 'It is right.',
      }),
    )
  }
  const rows = async () => {
    const out: Record<string, number> = {}
    for (const t of USE) out[t] = Number((await w.db.one(`SELECT count(*)::int AS n FROM ${t}`))?.n)
    return out
  }
  const waiting = async () => {
    const health = good(await w.callWeb(coraWeb, 'GET', '/v1/brains/rv/memory/health'))
    const later = good(await w.callWeb(coraWeb, 'GET', '/v1/brains/rv/wiki/changes'))
    return [health.awaitingReview, (later.items as unknown[]).length]
  }

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    hermes = await w.service('Hermes')
    good(await w.call(cora.key, 'POST', '/v1/brains', { slug: 'rv', purpose: 'Review.' }))
    await w.member('rv', cole.id, 'contributor')
    await w.member('rv', hermes.id, 'contributor')
    coraWeb = await w.web(cora.id)
    const k = await w.db.one("SELECT id FROM credentials WHERE account_id = $1 AND kind = 'main'", [
      hermes.id,
    ])
    good(await w.callWeb(coraWeb, 'PUT', `/v1/brains/rv/wiki/writers/${k?.id}`))
  })
  after(async () => w?.close())

  it('keeping leaves no evidence; its close does not count the page either; the page is still unreviewed by a person', async () => {
    const change = await propose('kept')
    const s = await session()
    const was = await rows()
    await keep(change)
    assert.deepEqual(await rows(), was)
    // Reading the change to review it is not being shown the page: nothing of it is «unused» at the close.
    const closed = good(
      await w.call(hermes.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Reviewed.', used: [] }),
    ).closed as Json
    assert.equal(closed.unused, 0)
    const p = await w.db.one(
      "SELECT ev_for::text AS f, ev_against::text AS a, ev_used AS u FROM pages WHERE address = 'kept'",
    )
    assert.deepEqual({ ...p }, { f: '1.00', a: '1.00', u: 0 })

    const again = await session()
    good(await w.call(hermes.key, 'GET', `/v1/brains/rv/pages/kept?session=${again}`))
    const line = await w.db.query<{ origin: string }>(
      'SELECT origin FROM trail_items WHERE session_id = $1 AND shown',
      [again],
    )
    assert.deepEqual(line, [{ origin: 'page_unreviewed' }])
    // What it kept and did not write, it may use as anyone.
    good(
      await w.call(hermes.key, 'POST', `/v1/sessions/${again}/summary`, {
        content: 'Used it.',
        used: [String((await w.db.one("SELECT id FROM pages WHERE address = 'kept'"))?.id)],
      }),
    )
    const after = await w.db.one("SELECT ev_for::text AS f FROM pages WHERE address = 'kept'")
    assert.equal(after?.f, '1.50')
    assert.deepEqual(await recount(w.db), [])
  })

  it('Memory use says as many changes wait as Review later lists: not what an agent kept, and what is left of one undone in part', async () => {
    assert.deepEqual(await waiting(), [0, 0])
    const parted = await propose('part-one', 'part-two')
    assert.deepEqual(await waiting(), [1, 1])
    good(
      await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${parted}/undo`, {
        parts: [0],
        comment: 'Not this.',
      }),
    )
    assert.equal(
      (await w.db.one('SELECT state FROM wiki_changes WHERE id = $1', [parted]))?.state,
      'partly_undone',
    )
    assert.deepEqual(await waiting(), [1, 1])
    await keep(parted)
    assert.deepEqual(await waiting(), [0, 0])
  })
})
