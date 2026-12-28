// A brain with things blocked in it (spec rsc-brain-cleanup-with-permission), on the kit of the Sleep: Cora curates it, and
// her agent has a key, read + write, without the permission to write to the wiki.
import type { World } from '../helpers/world.ts'
import { type B, type Json, type Sleep, sleepKit } from '../sleep/kit.ts'

export type Listed = {
  list: { id: string; until: string; total: number; remaining: number }
  guide: string
  proposals: {
    id: string
    title: string
    reason: string
    parts: { index: number; address: string; why: string }[]
  }[]
  pages: {
    id: string
    address: string
    revision: number
    why: string[]
    corrections: string[]
    problems: { kind: string; other: string | null }[]
    moreProblems: number
  }[]
  unknown: string[]
  free: string[]
}
export function cleanupKit() {
  const kit = sleepKit()
  const { ok, cora, cole } = kit
  let w: World
  const start = async (o: Parameters<typeof kit.start>[0] = {}) => {
    w = await kit.start(o)
    return w
  }
  const protect = async (b: B, address: string, on = true) =>
    ok(
      await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/${address}`, {
        protected: on,
      }),
    )
  // Cora corrects what a page says, in the web. `gone`: with no page at that address any more.
  const correct = async (b: B, address: string, content = 'It is not so.', gone = false) => {
    const r = await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/corrections`, {
      title: `About ${address}`,
      content,
      ...(gone ? {} : { page: address }),
    })
    const id = (ok(r).receipt as { entryId: string }).entryId
    if (gone) await w.db.query('UPDATE entries SET refs = $2 WHERE id = $1', [id, [`page:${address}`]])
    return id
  }
  // A change of Cole's agent that waits, of a protected page or a corrected one.
  const waits = async (b: B, ops: Json[], o: Json = {}) => {
    const r = ok(await kit.propose(b, cole.key, ops, o))
    return (r.proposal as { id: string }).id
  }
  const path = (b: B) => `/v1/brains/${b.slug}/cleanup`
  const tryList = (b: B, key = cora.key, pages: string[] = []) =>
    w.call(key, 'GET', `${path(b)}${pages.length ? `?pages=${pages.join(',')}` : ''}`)
  const list = async (b: B, pages: string[] = [], key = cora.key) =>
    ok(await tryList(b, key, pages)) as unknown as Listed
  const idOf = async (b: B, address: string) =>
    String((await w.db.one('SELECT id FROM pages WHERE brain_id = $1 AND address = $2', [b.id, address]))?.id)
  return {
    ...kit,
    start,
    protect,
    correct,
    waits,
    tryList,
    list,
    idOf,
  }
}
