// Several calls of a cleanup at once, as an agent sends them, and a person who stops it or undoes it meanwhile (spec
// rsc-brain-cleanup-with-permission): they go one after the other, and none waits for one that waits for it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { allowedNow } from '../../src/domain/wiki/permit.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import type { B } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const { brain, byHand, clean, cora, create, edit, end, inIt, list, ok, protect, review, revision, settings } =
  kit
const TIMES = 6

describe('several calls of a cleanup at once', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start({ pool: 10 })
  })
  after(async () => w?.close())

  // Protected pages p/0, p/1…, a proposal that waits for each of the first ones, and a cleanup of all of it.
  const cleaning = async (pages: number, proposals: number) => {
    w.advance(5000)
    const b = await brain()
    const ids: string[] = []
    for (let i = 0; i < pages; i++) {
      await byHand(b, create(`p/${i}`))
      await protect(b, `p/${i}`)
    }
    for (let i = 0; i < proposals; i++) ids.push(await kit.waits(b, [edit(`p/${i}`, 1, 'Theirs.')]))
    const { list: l } = await list(
      b,
      Array.from({ length: pages - proposals }, (_, i) => `p/${proposals + i}`),
    )
    const { sleep } = ok(await kit.tryClean(b, { list: l.id, items: 'all' })) as unknown as Awaited<
      ReturnType<typeof clean>
    >
    const approve: (() => Promise<Call>)[] = []
    for (const id of ids) {
      const { fingerprint } = ok(await review(id))
      approve.push(() =>
        w.call(cora.key, 'POST', `/v1/proposals/${id}/approve`, { fingerprint, session: sleep.session }),
      )
    }
    return { b, sleep, approve }
  }
  const said = (r: Call) => `${r.status} ${r.body.error?.code ?? ''}`.trim()

  for (const n of [2, 5])
    it(`${n} approvals: all of them are made`, async () => {
      for (let i = 0; i < TIMES; i++) {
        const { b, approve } = await cleaning(n, n)
        const all = await Promise.all(approve.map((f) => f()))
        assert.deepEqual(all.map(said), Array(n).fill('200'))
        for (let p = 0; p < n; p++) assert.equal(await revision(b, `p/${p}`), 2)
      }
    })

  it('an approval, and a change of another page that it covers', async () => {
    for (let i = 0; i < TIMES; i++) {
      const { sleep, b, approve } = await cleaning(2, 1)
      const both = await Promise.all([
        approve[0]?.() as Promise<Call>,
        inIt(b, sleep.session, [edit('p/1', 1)]),
      ])
      assert.deepEqual(both.map(said), ['200', '201'])
      assert.deepEqual(both[1]?.body.held, [])
    }
  })

  for (const [what, stop] of [
    ['undoes it', (id: string) => kit.undoSleep(id)],
    ['ends it', (id: string) => end(id)],
  ] as const)
    it(`an approval while a curator ${what} in the web: either goes first, and nothing is left half done`, async () => {
      for (let i = 0; i < TIMES; i++) {
        const { b, sleep, approve } = await cleaning(1, 1)
        const [yes, over] = await Promise.all([approve[0]?.() as Promise<Call>, stop(sleep.id)])
        assert.equal(over.status, 200, over.text)
        assert.ok(['200', '403 web_only'].includes(said(yes)), said(yes))
        const row = await kit.row(sleep.id)
        assert.equal(row.state, 'left')
        const wrote = yes.status === 200
        const undone = what === 'undoes it' && wrote
        assert.equal(await revision(b, 'p/0'), wrote ? (undone ? 3 : 2) : 1)
      }
    })

  // Whoever takes the permission back waits for what is being done with it.
  const holding = async (then: (b: B, id: string) => Promise<unknown>) => {
    const { b, sleep } = await cleaning(1, 0)
    const c = { ...(await kit.ctxOf(cora.key)), session: sleep.session }
    const { going } = await w.db.tx(async (db: Db) => {
      assert.ok(await allowedNow({ ...c, db }, { ...b, status: 'active' }))
      const going = outside(() => then(b, sleep.id))
      assert.ok(await waitsFor(db, going), 'it did not wait')
      return { going }
    })
    await going
  }
  it('turning it off waits for a write that uses the permission', () =>
    holding((b) => settings(b, { cleanupEnabled: false })))
  it('and so does ending it', () => holding(async (_, id) => ok(await end(id))))
  it('and so does whoever takes the row of the Sleep with no turn, as the sweep does', () =>
    holding((_, id) => w.db.query('UPDATE sleeps SET ended_at = ended_at WHERE id = $1', [id])))
})
