// A brain where use speaks for entries, for the tests of candidates (spec learning-memory A5): Cora is its curator, and
// whoever uses things; Cole, whose agent saves and proposes; `writer`, a key of Cole's that may write to the wiki.
import assert from 'node:assert/strict'
import type { FactInput } from '../../src/domain/evidence.ts'
import { asAccount, record, session } from '../evidence/helpers.ts'
import { type World, world } from '../helpers/world.ts'

export type Json = Record<string, unknown>
type Listed = { id: string; title: string; type: string; usefulness: number; sessions: number }
type Pack = {
  entries: { id: string }[]
  candidates: string[]
  remaining: number
  remainingCandidates: number
}
export const DAY = 86_400_000

export type B = { slug: string; id: string; writer: string }

export function candidateKit() {
  let w: World
  const cora = { id: '', key: '' }
  const cole = { id: '', key: '' }
  let n = 0
  const start = async (o: Parameters<typeof world>[0] = {}): Promise<World> => {
    w = await world(o)
    Object.assign(cora, await w.person('Cora'))
    Object.assign(cole, await w.person('Cole'))
    return w
  }

  // Each test has a brain of its own, on the same clock.
  const brain = async (): Promise<B> => {
    n += 1
    const slug = `cand-${n}`
    cora.key = await w.token(cora.id, { days: 365 })
    cole.key = await w.token(cole.id, { days: 365 })
    assert.equal((await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'Try.' })).status, 201)
    await w.member(slug, cole.id, 'contributor')
    const t = await w.callWeb(await w.web(cole.id), 'POST', '/v1/me/tokens', {
      name: `writer ${n}`,
      perm: 'write',
      brains: [slug],
      days: 90,
    })
    const tok = t.body.token as { id: string; secret: string }
    const allowed = await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${slug}/wiki/writers/${tok.id}`)
    assert.equal(allowed.status, 200, allowed.text)
    const id = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
    return { slug, id, writer: tok.secret }
  }
  const save = async (b: B, title: string, o: Json = {}) => {
    const r = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, {
      type: 'learning',
      title,
      content: `What we know of ${title}.`,
      ...o,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  // `times` sessions of Cora, a day each, that use the entry.
  const uses = async (b: B, id: string, times: number, o: { key?: string; sameDay?: boolean } = {}) => {
    for (let i = 0; i < times; i++) {
      n += 1
      const s = await session(w, {
        id: `ses_c${n}`,
        brainId: b.id,
        accountId: cora.id,
        at: w.clock(),
        ...(o.key ? { evidenceKey: o.key } : {}),
      })
      await fact(b, id, s, 'used')
      if (!o.sameDay) w.advance(DAY)
    }
  }
  const fact = (b: B, id: string, s: FactInput['session'], f: FactInput['fact']) =>
    record(asAccount(w, cora.id), [
      { brainId: b.id, kind: 'entry', itemId: id, fact: f, session: s, cause: `test:${s.id}:${f}` },
    ])
  // Saying the same again speaks for it, and is not a use.
  const repeated = async (b: B, id: string, times: number) => {
    for (let i = 0; i < times; i++) {
      n += 1
      await fact(
        b,
        id,
        await session(w, { id: `ses_c${n}`, brainId: b.id, accountId: cora.id, at: w.clock() }),
        'reinforced',
      )
      w.advance(DAY)
    }
  }
  const pack = async (b: B, q = ''): Promise<Pack> => {
    const r = await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/wiki/compile${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Pack
  }
  const health = async (b: B) => {
    const r = await w.callWeb(await w.web(cora.id), 'GET', `/v1/brains/${b.slug}/memory/health`)
    assert.equal(r.status, 200, r.text)
    return r.body as Json & {
      candidates: { count: number; items: Listed[] }
      mostUseful: (Json & { id: string; usefulness: number })[]
    }
  }
  const candidates = async (b: B) => (await health(b)).candidates.items.map((x) => x.id)
  const lapses = async (id: string) =>
    ((await w.call(cole.key, 'GET', `/v1/entries/${id}`)).body.entry as { lapsesAt: string | null }).lapsesAt
  const found = async (b: B, word: string) =>
    (
      (await w.call(cole.key, 'GET', `/v1/search?q=${word}&brains=${b.slug}&in=entries`)).body.items as {
        id: string
      }[]
    ).map((x) => x.id)
  const page = (address: string, sources: string[], o: Json = {}) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `About ${address}`,
    summary: 'What we know.',
    body: `All of ${address}.`,
    sources: sources.map((entryId) => ({ entryId })),
    reason: 'From the journal.',
    ...o,
  })
  const propose = async (b: B, ops: Json[], collected: string[] = []) => {
    const r = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/proposals`, {
      title: 'A change',
      ops,
      collected,
    })
    assert.equal(r.status, 201, r.text)
    return r.body as { undo: string; status: string }
  }
  const byHand = async (b: B, op: Json) => {
    const r = await w.callWeb(await w.web(cora.id), 'POST', `/v1/brains/${b.slug}/wiki/changes`, op)
    assert.ok(r.status < 300, r.text)
  }
  const undo = async (change: string, body: Json = {}, key?: string) => {
    const path = `/v1/wiki/changes/${change}/undo`
    const r = key
      ? await w.call(key, 'POST', path, body)
      : await w.callWeb(await w.web(cora.id), 'POST', path, body)
    assert.equal(r.status, 200, r.text)
    // The log and the sessions after it have a time of their own.
    w.advance(60_000)
  }
  const evidenceOf = async (b: B, id: string) => {
    const r = await w.callWeb(await w.web(cora.id), 'GET', `/v1/brains/${b.slug}/items/${id}/evidence`)
    assert.equal(r.status, 200, r.text)
    return r.body as {
      counts: { for: string; against: string; againstError: string }
      facts: { fact: string; error: boolean; session: string }[]
    }
  }
  const usefulnessOf = async (id: string) =>
    Number(
      (
        await w.db.one<{ u: number }>(
          'SELECT brain_usefulness(ev_for, ev_against, ev_against_error, ev_used, ev_misleading) AS u FROM entries WHERE id = $1',
          [id],
        )
      )?.u,
    )

  return {
    start,
    cora,
    cole,
    brain,
    save,
    uses,
    fact,
    repeated,
    pack,
    health,
    candidates,
    lapses,
    found,
    page,
    propose,
    byHand,
    undo,
    evidenceOf,
    usefulnessOf,
  }
}
