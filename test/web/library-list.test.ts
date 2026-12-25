// A list of the pages and how it spreads are asked for at different paces (live/library.ts): neither ever puts back what the
// other brought, whatever the order they answer in (review of v0.22.0).
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { api } from '../../web/src/api/index.ts'
import { resetResources } from '../../web/src/api/resource.ts'
import { askCounts, askRows, listedResource, spreadOf } from '../../web/src/screens/wiki/data.ts'

type Asked = { full: boolean; go: (n: number) => void; fail: () => void }

describe('a list and its counts', () => {
  const real = api.call
  let asked: Asked[] = []
  const soon = () => new Promise((go) => setTimeout(go, 2))
  beforeEach(() => {
    resetResources()
    asked = []
    api.call = ((_op: string, c: { query: Record<string, string> }) =>
      new Promise<unknown>((go, no) =>
        asked.push({
          full: c.query.facets === '1',
          // As the server was at the moment `n`.
          go: (n) =>
            go({
              items: [{ address: 'a', title: `t${n}` }],
              next: null,
              total: n,
              ...(c.query.facets === '1' ? { facets: { types: { agent: n } } } : {}),
            }),
          fail: () => no(new Error('down')),
        }),
      )) as typeof api.call
  })
  afterEach(() => {
    api.call = real
  })
  const open = async () => {
    const r = listedResource('growth', { sort: 'title', facets: '1', limit: '50' })
    asked[0]?.go(1)
    await soon()
    const now = () => [r.data.value?.items[0]?.title, r.data.value?.total, spreadOf(r).value?.types.agent]
    assert.deepEqual(now(), ['t1', 1, 1])
    return { r, now }
  }

  for (const first of ['counts', 'rows'] as const)
    for (const comes of ['counts', 'rows'] as const)
      it(`${first} asked first, ${comes} first to come: both end as the server is`, async () => {
        const { r, now } = await open()
        const counts = () => void askCounts(r)
        const rows = () => void askRows(r)
        first === 'counts' ? (counts(), rows()) : (rows(), counts())
        const [c, w] = [asked.slice(1).find((x) => x.full), asked.slice(1).find((x) => !x.full)]
        assert.ok(c && w)
        comes === 'counts' ? c.go(2) : w.go(2)
        await soon()
        comes === 'counts' ? w.go(2) : c.go(2)
        await soon()
        assert.deepEqual(now(), ['t2', 2, 2])
      })

  it('the whole list asked for again, and its rows after: the counts of the first stay, and its older rows do not', async () => {
    const { r, now } = await open()
    void r.reload()
    void askRows(r)
    asked[2]?.go(3)
    await soon()
    asked[1]?.go(2)
    await soon()
    assert.deepEqual(now(), ['t3', 3, 2])
  })

  it('counts that come late never put back older ones, and those that failed say so', async () => {
    const { r, now } = await open()
    const old = askCounts(r)
    const late = askCounts(r)
    asked[2]?.go(3)
    await soon()
    asked[1]?.go(2)
    assert.deepEqual([await old, await late], [true, true])
    assert.deepEqual(now(), ['t1', 1, 3])
    const no = askCounts(r)
    asked[3]?.fail()
    assert.equal(await no, false)
    assert.deepEqual(now(), ['t1', 1, 3])
  })
})
