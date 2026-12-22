// A refusal is written to the audit, and it was written through a second connection of the pool while its transaction
// held the first (review of v0.10.0, second round). With the pool full of requests waiting for the turn it held, nobody
// ever ended: every request of the installation unanswered until a restart. Over real HTTP, with the ten connections an
// installation has.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

// Far more than any of these takes: past it, it hangs.
const HANGS_MS = 12_000

describe('refusals never leave the others waiting for ever', { skip: skipPg }, () => {
  let w: World
  let cole: { id: string; key: string }
  let rita: { id: string; key: string }
  let coleWeb: string
  before(async () => {
    w = await world({ pool: 10 })
    const cora = await w.person('Cora')
    cole = await w.person('Cole')
    rita = await w.person('Rita')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'ar', purpose: 'Refusals.' })
    await w.member('ar', cole.id, 'contributor')
    await w.member('ar', rita.id, 'reader')
    coleWeb = await w.web(cole.id)
  })
  after(async () => w.close())

  let n = 0
  const propose = (key: string) => {
    n += 1
    return w.call(key, 'POST', '/v1/brains/ar/proposals', {
      title: `P ${n}`,
      ops: [
        {
          op: 'create',
          address: `p/${n}`,
          type: 'topic',
          title: 'T',
          summary: 'S.',
          body: 'B.',
          sources: [{ url: 'https://example.com/a' }],
          reason: 'R.',
        },
      ],
    })
  }
  const all = async (jobs: Promise<Call>[]): Promise<number[]> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error('nobody answers')), HANGS_MS)
    })
    try {
      return (await Promise.race([Promise.all(jobs), late])).map((r) => r.status)
    } finally {
      clearTimeout(timer)
    }
  }
  const denials = async () =>
    Number((await w.db.one("SELECT count(*)::int AS n FROM audit WHERE outcome = 'denied'"))?.n)

  it('a refused proposal among many allowed ones', async () => {
    for (let round = 0; round < 6; round++) {
      const said = await all(Array.from({ length: 24 }, (_, i) => propose(i % 8 === 3 ? rita.key : cole.key)))
      assert.deepEqual(
        said,
        Array.from({ length: 24 }, (_, i) => (i % 8 === 3 ? 403 : 201)),
      )
    }
  })

  it('more refusals at once than the pool has connections, each one in the audit', async () => {
    const before = await denials()
    // A contributor in the web asks to mark a debate, which only a curator does: refused inside its transaction.
    const debate = () =>
      w.callWeb(coleWeb, 'PUT', '/v1/brains/ar/wiki/debates', { a: 'x', b: 'y', known: true })
    const relation = () =>
      w.call(rita.key, 'POST', '/v1/brains/ar/entries', { type: 'learning', title: 'T', content: 'C.' })
    const said = await all([
      ...Array.from({ length: 30 }, () => propose(rita.key)),
      ...Array.from({ length: 15 }, debate),
      ...Array.from({ length: 15 }, relation),
    ])
    assert.deepEqual([...new Set(said)], [403])
    assert.equal((await denials()) - before, 60)
  })
})
