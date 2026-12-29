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
    parts: {
      index: number
      op: string
      address: string
      from?: string
      to?: string
      why: string[]
      older?: { base: number; current: number }
      blocked: { address: string; why: string[] }[]
    }[]
  }[]
  tooLong?: { id: string; title: string; why: string }[]
  pages: {
    id: string
    address: string
    revision: number
    why: string[]
    corrections: string[]
    moreCorrections?: number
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
  // What a person marks of a page as fine in its health, or not any more.
  const mark = async (b: B, address: string, other: string, fine = true, reason = 'It will come.') =>
    ok(
      await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/wiki/health/ok`, {
        kind: 'broken',
        ok: fine,
        items: [{ address, other }],
        ...(fine ? { reason } : {}),
      }),
    )
  // That two pages contradict each other on purpose.
  const debate = async (b: B, x: string, y: string) =>
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/debates`, { a: x, b: y, known: true }))
  // That two titles that are the same are of two things: written by hand, with who marked it.
  const different = async (b: B, x: string, y: string, key: string | null = null) => {
    const [p, q] = [await idOf(b, x), await idOf(b, y)].sort()
    await w.db.query(
      `INSERT INTO wiki_health_ok (brain_id, kind, page_id, other_page, chars, titles, reason, marked_by, marked_at, covers, key_name)
       SELECT $1, 'similarTitles', $2, $3, 1, brain_title_pair(p.title, q.title), 'Two things.', $4, $5, $5, $6
         FROM pages p, pages q WHERE p.id = $2 AND q.id = $3`,
      [b.id, p, q, cora.id, w.clock(), key],
    )
  }
  const settings = async (b: B, s: Json) =>
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, s))
  const end = (id: string) => w.callWeb(cora.web, 'POST', `/v1/sleeps/${id}/end`, {})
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
  // What the agent does in the cleanup: every call names its session.
  const inIt = (b: B, session: string, ops: Json[], o: Json = {}, key = cora.key) =>
    kit.propose(b, key, ops, { session, ...o })
  const review = (id: string, key = cora.key) => w.call(key, 'GET', `/v1/proposals/${id}/review`)
  // Reads the proposal and decides it.
  const decide = async (
    id: string,
    how: 'approve' | 'return',
    session: string | undefined,
    o: Json = {},
    key = cora.key,
  ) => {
    const { fingerprint } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${id}/review`)) as Json
    return w.call(key, 'POST', `/v1/proposals/${id}/${how}`, {
      fingerprint,
      ...(session === undefined ? {} : { session }),
      ...(how === 'return' ? { comment: 'It says nothing new.' } : {}),
      ...o,
    })
  }
  const correctionsOf = (b: B) =>
    w.db.query("SELECT title FROM entries WHERE brain_id = $1 AND type = 'correction' ORDER BY id", [b.id])
  const outcomes = async (b: B): Promise<Json> =>
    Object.fromEntries(
      (
        await w.db.query(
          `SELECT coalesce(g.address, i.target_id) AS what, i.outcome FROM cleanup_permit_items i JOIN cleanup_permits p ON p.id = i.permit_id
             LEFT JOIN pages g ON g.id = i.target_id WHERE p.brain_id = $1 ORDER BY 1`,
          [b.id],
        )
      ).map((r) => [String(r.what), r.outcome]),
    )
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
    mark,
    debate,
    different,
    settings,
    end,
    waits,
    tryList,
    list,
    tryClean,
    clean,
    inIt,
    review,
    decide,
    correctionsOf,
    outcomes,
    idOf,
    permit,
    rows,
  }
}
