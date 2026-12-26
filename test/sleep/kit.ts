// A brain to do Sleep in (spec rsc-brain-sleep): Cora curates it, Cole's agent and Fab's (a service) work in it with keys,
// and Rita reads it.
import assert from 'node:assert/strict'
import { hashSecret, newSecret } from '../../src/auth/secrets.ts'
import type { Ctx } from '../../src/domain/context.ts'
import { candidateKeys, entryKey, openMarks, type Seen } from '../../src/domain/sleep-due.ts'
import { problemsNow } from '../../src/domain/wiki/health.ts'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { outside, waitsFor } from '../helpers/pg.ts'
import { principalOfKey, principalOfSession } from '../helpers/principal.ts'
import { type Call, type World, world } from '../helpers/world.ts'

export type Json = Record<string, unknown>
export const HOUR = 3_600_000
export type B = { slug: string; id: string }
export type Sleep = {
  id: string
  session: string
  state: string
  by: { id: string; name: string }
  key: string
  openedAt: string
  until: string
  endedAt: string | null
  pages: { changed: number; left: number }
  left: string | null
}

export function sleepKit() {
  let w: World
  let n = 0
  const cora = { id: '', key: '', web: '' }
  const cole = { id: '', key: '' }
  const rita = { id: '', key: '' }
  const fab = { id: '', key: '' }

  const start = async (o: Parameters<typeof world>[0] = {}): Promise<World> => {
    w = await world(o)
    Object.assign(cora, await w.person('Cora'))
    Object.assign(cole, await w.person('Cole'))
    Object.assign(rita, await w.person('Rita'))
    Object.assign(fab, await w.service('Fab'))
    return w
  }
  // Each test has a brain of its own, and its keys outlive whatever it advances the clock.
  const brain = async (): Promise<B> => {
    n += 1
    const slug = `sleep-${n}`
    for (const p of [cora, cole, rita]) p.key = await w.token(p.id, { days: 365 })
    cora.web = await w.web(cora.id)
    ok(await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'Try.' }))
    await w.member(slug, cole.id, 'contributor')
    await w.member(slug, fab.id, 'contributor')
    await w.member(slug, rita.id, 'reader')
    return { slug, id: String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id) }
  }
  const ok = (r: Call) => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r.body as Json
  }
  const refused = (r: Call, status: number, code: string) => {
    assert.deepEqual([r.status, r.body.error?.code], [status, code], r.text)
    assert.ok(r.body.error?.howToProceed)
    return r.body.error as Json & { message: string; howToProceed: string }
  }
  const tryOpen = (b: B, key: string) => w.call(key, 'POST', `/v1/brains/${b.slug}/sleep`, {})
  const open = async (b: B, key: string) =>
    ok(await tryOpen(b, key)) as unknown as { sleep: Sleep; resumed: boolean }
  const tryDone = (id: string, key: string, body: Json = {}) =>
    w.call(key, 'POST', `/v1/sleeps/${id}/done`, { summary: 'Went through it.', ...body })
  const done = async (id: string, key: string, body: Json = {}) => ok(await tryDone(id, key, body))
  const row = async (id: string) => (await w.db.one('SELECT * FROM sleeps WHERE id = $1', [id])) as Json
  const stateOf = async (b: B) => await w.db.one('SELECT * FROM sleep_state WHERE brain_id = $1', [b.id])

  const entry = async (b: B, key: string, title: string, o: Json = {}) => {
    const r = await w.call(key, 'POST', `/v1/brains/${b.slug}/entries`, {
      type: 'learning',
      title,
      content: `What we know of ${title}.`,
      ...o,
    })
    return (ok(r).receipt as { entryId: string }).entryId
  }
  const sessionOf = async (entryId: string) =>
    String((await w.db.one('SELECT session_id AS s FROM entries WHERE id = $1', [entryId]))?.s)
  const session = async (b: B, key: string, o: Json = {}) =>
    (
      ok(await w.call(key, 'POST', `/v1/brains/${b.slug}/sessions`, { purpose: 'Work', ...o }))
        .session as Json
    ).id as string

  const create = (address: string, o: Json = {}) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: `About ${address}.`,
    body: `Text of ${address}.`,
    sources: [{ url: 'https://example.com' }],
    reason: 'So.',
    ...o,
  })
  const edit = (address: string, baseRevision: number, body = `More of ${address}.`) => ({
    op: 'edit',
    address,
    baseRevision,
    body,
    reason: 'Better.',
  })
  const byHand = async (b: B, op: Json) =>
    ok(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/wiki/changes`, op))
  // Pages a person wrote, p/0 to p/<many - 1>.
  const pages = async (b: B, many: number) => {
    for (let i = 0; i < many; i++) await byHand(b, create(`p/${i}`))
  }
  const propose = (b: B, key: string, ops: Json[], o: Json = {}) =>
    w.call(key, 'POST', `/v1/brains/${b.slug}/proposals`, { title: 'A change', ops, ...o })
  const write = (b: B, key: string, ops: Json[], o: Json = {}) =>
    w.call(key, 'POST', `/v1/brains/${b.slug}/wiki/write`, { title: 'A change', ops, ...o })
  const revision = async (b: B, address: string) =>
    Number(
      (await w.db.one('SELECT revision FROM pages WHERE brain_id = $1 AND address = $2', [b.id, address]))
        ?.revision ?? 0,
    )
  // Lets a key write to the wiki directly.
  const letWrite = async (b: B, key: string) => {
    const { credential } = await principalOfKey(w, key)
    ok(
      await w.callWeb(
        cora.web,
        'PUT',
        `/v1/brains/${b.slug}/wiki/writers/${credential.grantId ?? credential.id}`,
      ),
    )
  }
  // The key a refresh hands out: another of the same connection.
  const refreshed = async (key: string) => {
    const secret = newSecret()
    await w.db.query(
      `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, brain_ids, grant_id, created_at,
         expires_at, epoch)
       SELECT id || 'r', account_id, kind, name, $2, last4, perm, all_brains, brain_ids, grant_id, $3::timestamptz,
              $3::timestamptz + interval '1 day', epoch FROM credentials WHERE secret_hash = $1`,
      [hashSecret(key), hashSecret(secret), w.clock()],
    )
    return secret
  }
  // The turn of the wiki is taken until each of these waits for it, one behind the other, and then they go, in this order.
  const oneByOne = async <T>(b: B, calls: (() => Promise<T>)[]): Promise<T[]> => {
    const { going } = await w.db.tx(async (db) => {
      await wikiTurn(db, b.id)
      const going: Promise<T>[] = []
      for (const call of calls) {
        const one = outside(call)
        going.push(one)
        assert.ok(await waitsFor(db, one, going.length))
      }
      return { going }
    })
    return Promise.all(going)
  }
  // What there is in a brain now, as a Sleep that was given all of it would say.
  const thereIs = async (b: B): Promise<Seen> => {
    const at = { db: w.db, clock: w.clock }
    const entries = await w.db.query<{ id: string; revision: number }>(
      `SELECT id, revision FROM entries WHERE brain_id = $1 AND state = 'active' AND NOT compiled AND type <> 'summary'`,
      [b.id],
    )
    return {
      candidates: (await candidateKeys(at, b.id)).map((c) => c.key),
      entries: entries.map(entryKey),
      marks: (await openMarks(at, b.id)).map((m) => m.key),
      health: (await problemsNow(at, b.id)).map((p) => p.key),
    }
  }
  const ctxOf = async (key: string): Promise<Ctx> => ({
    db: w.db,
    clock: w.clock,
    tz: 'UTC',
    who: await principalOfKey(w, key),
  })
  const ctxOfWeb = async (): Promise<Ctx> => ({
    db: w.db,
    clock: w.clock,
    tz: 'UTC',
    who: await principalOfSession(w, cora.web),
  })

  return {
    start,
    brain,
    cora,
    cole,
    rita,
    fab,
    ok,
    refused,
    tryOpen,
    open,
    tryDone,
    done,
    row,
    stateOf,
    entry,
    sessionOf,
    session,
    create,
    edit,
    byHand,
    pages,
    propose,
    write,
    revision,
    letWrite,
    refreshed,
    oneByOne,
    thereIs,
    ctxOf,
    ctxOfWeb,
  }
}
