// A brain with things blocked in it (spec rsc-brain-cleanup-with-permission), on the kit of the Sleep: Cora curates it, and
// her agent has a key, read + write, without the permission to write to the wiki.
import type { Ctx } from '../../src/domain/context.ts'
import { type Permit, permitFor } from '../../src/domain/wiki/permit.ts'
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
export type Opened = {
  sleep: Sleep & { kind?: 'cleanup' }
  resumed: boolean
  permit: {
    id: string
    how: string
    until: string
    proposals: string[]
    pages: { id: string; address: string }[]
  }
  again: { kind: string; id: string }[]
  guide: string
}
export const WORDS = 'clean what is blocked too'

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
  const tryClean = (b: B, body: Json, key = cora.key) =>
    w.call(key, 'POST', path(b), { words: WORDS, ...body })
  // Lists what is blocked and opens the cleanup with all of it, or with these things.
  const clean = async (b: B, items: 'all' | string[] = 'all', o: Json = {}) => {
    const { list: l } = await list(b)
    return ok(await tryClean(b, { list: l.id, items, ...o })) as unknown as Opened
  }
  const idOf = async (b: B, address: string) =>
    String((await w.db.one('SELECT id FROM pages WHERE brain_id = $1 AND address = $2', [b.id, address]))?.id)
  // The permission as a call with this key and this session would have it.
  const permit = async (b: B, session: string | undefined, key = cora.key): Promise<Permit | null> => {
    const c: Ctx = { ...(await kit.ctxOf(key)), ...(session === undefined ? {} : { session }) }
    const brain = { ...b, status: 'active' } as unknown as Parameters<typeof permitFor>[1]
    return permitFor(c, brain)
  }
  // How many rows there are of all that a refused call might have written.
  const rows = async () =>
    (await w.db.one(
      `SELECT (SELECT count(*)::int FROM sleeps) AS sleeps, (SELECT count(*)::int FROM sessions) AS sessions,
              (SELECT count(*)::int FROM cleanup_lists) AS lists, (SELECT count(*)::int FROM cleanup_permits) AS permits,
              (SELECT count(*)::int FROM wiki_changes) AS changes, (SELECT count(*)::int FROM events) AS events`,
    )) as Json
  return {
    ...kit,
    start,
    protect,
    correct,
    waits,
    tryList,
    list,
    tryClean,
    clean,
    idOf,
    permit,
    rows,
  }
}
