// Whoever does not use the cleanup with permission sees no difference (spec rsc-brain-cleanup-with-permission, L14; plan §10):
// the same calls, of agents with and without the permission to write, of a Sleep and of a curator in the web, are answered as
// in v0.25.0, and leave the wiki as they did. What v0.25.0 answered is in as-before.json: of each call its status, its code and
// its fields; and of the wiki, all that it says of its pages. A field may be added to an answer since, but not one of the
// cleanup; none may be gone.
//
// It was written by this same file on the code of v0.25.0, with AS_BEFORE=write. Only a decision to change what those calls do
// is a reason to write it again, and then on the code of the version before that decision.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from '../sleep/kit.ts'

const FILE = new URL('./as-before.json', import.meta.url)
// What the cleanup adds to the answers of whoever does one.
const ITS_FIELDS =
  /(^|\.)(older|dropsCorrection|changed|permit|waitingAgain|toCleaner|question|permits|protectedPages)(\.|$)/
type Told = { did: string; status: number; code?: string; fields: string[]; says: string[] }
type Scene = { calls: Told[]; wiki: unknown; tools?: unknown }

const kit = sleepKit()
const { brain, byHand, cole, cora, create, edit, propose, write } = kit

// Every field there is in an answer, by its path; of a list, those of all that is in it.
const fieldsOf = (x: unknown, at = ''): string[] => {
  if (Array.isArray(x)) return x.flatMap((y) => fieldsOf(y, at))
  if (x === null || typeof x !== 'object') return []
  return Object.entries(x).flatMap(([k, v]) => [`${at}${k}`, ...fieldsOf(v, `${at}${k}.`)])
}

// What is said to whoever reads it: why something waits or is refused, and what to do about it.
const saidIn = (x: unknown): string[] => {
  if (Array.isArray(x)) return x.flatMap(saidIn)
  if (x === null || typeof x !== 'object') return []
  return Object.entries(x).flatMap(([k, v]) =>
    ['message', 'howToProceed', 'detail', 'note', 'guide', 'reminder'].includes(k) && typeof v === 'string'
      ? [`${k}: ${v}`]
      : saidIn(v),
  )
}

describe('L14: without a cleanup with permission, as in v0.25.0', { skip: skipPg }, () => {
  let w: World
  const now: Record<string, Scene> = {}
  before(async () => {
    w = await kit.start()
  })
  after(async () => {
    if (process.env.AS_BEFORE === 'write') writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`)
    await w?.close()
  })

  const wikiOf = async (b: B) => {
    const at = '(SELECT address FROM pages x WHERE x.id = '
    return {
      pages: await w.db.query(
        `SELECT p.address, p.title, p.summary, p.body, p.status, p.revision, p.protected, ${at}p.superseded_by) AS by,
                ARRAY(SELECT a.address FROM page_addresses a WHERE a.page_id = p.id ORDER BY 1) AS addresses,
                ARRAY(SELECT l.kind || ' ' || coalesce(${at}l.to_page), '@' || l.to_address) FROM page_links l WHERE l.from_page = p.id ORDER BY 1) AS links
           FROM pages p WHERE p.brain_id = $1 ORDER BY p.address, p.revision`,
        [b.id],
      ),
      debates: (
        await w.db.query(
          `SELECT ARRAY(SELECT address FROM pages WHERE id IN (page_a, page_b) ORDER BY 1) AS of, key_name IS NOT NULL AS key
             FROM wiki_debates WHERE brain_id = $1`,
          [b.id],
        )
      )
        .map((r) => JSON.stringify(r))
        .sort(),
      ended: (
        await w.db.query(
          `SELECT ARRAY(SELECT address FROM pages WHERE id IN (page_id, other_page) ORDER BY 1) AS of, kind, why
             FROM wiki_health_ended WHERE brain_id = $1`,
          [b.id],
        )
      )
        .map((r) => JSON.stringify(r))
        .sort(),
      proposals: await w.db.query(
        `SELECT p.title, p.status, p.comment, ARRAY(SELECT o.status || ' ' || coalesce(o.hold_reason, '') FROM proposal_ops o
                  WHERE o.proposal_id = p.id ORDER BY o.idx) AS parts
           FROM proposals p WHERE p.brain_id = $1 ORDER BY p.created_at, p.title`,
        [b.id],
      ),
      corrections: await w.db.query(
        "SELECT title, content FROM entries WHERE brain_id = $1 AND type = 'correction' ORDER BY created_at, title",
        [b.id],
      ),
    }
  }

  // Pages that a person protected, corrected and marked, and who writes in them.
  const scenes: Record<string, (b: B, did: (what: string, r: Call) => Json) => Promise<unknown>> = {
    'an agent without the permission to write': async (b, did) => {
      await byHand(b, edit('far', 1, 'By hand.'))
      const sent = did(
        'proposes',
        await propose(b, cole.key, [
          edit('law', 1),
          edit('port', 1),
          { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'R.' },
          edit('free', 1),
          edit('far', 1),
        ]),
      )
      const id = (sent.proposal as { id: string }).id
      did('reviews', await w.call(cole.key, 'GET', `/v1/proposals/${id}/review`))
      did('approves', await w.call(cole.key, 'POST', `/v1/proposals/${id}/approve`, { fingerprint: 'x' }))
      did('writes', await write(b, cole.key, [edit('free', 2)]))
      did('undoes', await kit.undoChange(sent.undo, cole.key))
      did('its proposals', await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/proposals?mine=1`))
      // A curator decides in the web, a part of it.
      const { fingerprint } = did(
        'the web reviews',
        await w.callWeb(cora.web, 'GET', `/v1/proposals/${id}/review`),
      )
      did(
        'the web approves a part',
        await w.callWeb(cora.web, 'POST', `/v1/proposals/${id}/approve`, {
          fingerprint,
          approve: [0],
          comment: 'Not the rest.',
        }),
      )
    },
    'an agent with the permission to write': async (b, did) => {
      await kit.letWrite(b, cole.key)
      did('writes', await write(b, cole.key, [edit('law', 1), edit('port', 1)]))
      const merged = did(
        'merges a protected page',
        await write(b, cole.key, [
          { op: 'merge', address: 'free', from: 'law', body: 'Both.', reason: 'The same.' },
        ]),
      )
      const back = did('undoes it', await kit.undoChange(merged.undo, cole.key))
      assert.ok(back)
      const one = did('proposes', await propose(b, cole.key, [edit('port', 1)]))
      w.advance(1000)
      const two = did('proposes', await propose(b, cole.key, [edit('port', 1, 'Other.')]))
      const decide = async (sent: Json, how: 'approve' | 'return', more: Json = {}) => {
        const at = `/v1/proposals/${(sent.proposal as { id: string }).id}`
        const { fingerprint } = did('reviews', await w.call(cole.key, 'GET', `${at}/review`))
        did(how, await w.call(cole.key, 'POST', `${at}/${how}`, { fingerprint, ...more }))
      }
      await decide(one, 'approve')
      await decide(two, 'approve')
      await decide(two, 'approve', { baseReviewed: [0] })
      const last = did(
        'proposes',
        await propose(b, cole.key, [
          { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'R.' },
        ]),
      )
      await decide(last, 'approve')
      await decide(last, 'return', { comment: 'No.' })
    },
    'a Sleep, undone': async (b, did) => {
      await kit.letWrite(b, cole.key)
      const { sleep } = did('opens', await kit.tryOpen(b, cole.key)) as unknown as {
        sleep: { id: string; session: string }
      }
      const { session } = sleep
      await w.db.query("UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1", [b.id])
      did(
        'merges two of a debate',
        await propose(
          b,
          cole.key,
          [
            { op: 'merge', address: 'free', from: 'x', body: 'Both.', reason: 'The same.' },
            { op: 'merge', address: 'far', from: 'y', body: 'Both.', reason: 'The same.' },
          ],
          { session },
        ),
      )
      did('writes', await write(b, cole.key, [edit('law', 1), edit('port', 1)], { session }))
      did('closes', await kit.tryDone(sleep.id, cole.key))
      did('the log', await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/wiki/log`))
      did('is undone', await kit.undoSleep(sleep.id))
      did('again', await kit.undoSleep(sleep.id))
    },
  }

  for (const [name, play] of Object.entries(scenes))
    it(name, async () => {
      const b = await brain()
      const titled: [string, string][] = [
        ['law', 'Boats'],
        ['port', 'Cranes'],
        ['free', 'Tides'],
        ['far', 'Nets'],
        ['x', 'Sails'],
        ['y', 'Ropes'],
      ]
      for (const [a, title] of titled) await byHand(b, create(a, { title }))
      await byHand(b, { op: 'link', address: 'y', kind: 'contradicts', to: 'x', reason: 'R.' })
      const web = async (method: 'PUT' | 'POST', path: string, body: Json) =>
        kit.ok(await w.callWeb(cora.web, method, `/v1/brains/${b.slug}${path}`, body))
      await web('PUT', '/protection/law', { protected: true })
      await web('POST', '/corrections', { title: 'Of port', content: 'It is not so.', page: 'port' })
      await web('PUT', '/wiki/debates', { a: 'x', b: 'y', known: true })
      w.advance(1000)
      const calls: Told[] = []
      const did = (what: string, r: Call): Json => {
        const code = r.body.error?.code as string | undefined
        calls.push({
          did: what,
          status: r.status,
          ...(code ? { code } : {}),
          fields: [...new Set(fieldsOf(r.body))].sort(),
          says: [...new Set(saidIn(r.body))],
        })
        return r.body as Json
      }
      await play(b, did)
      // With no ids, which are others each time; nor in the order of them, as the two pages of a mark are named.
      const told = JSON.stringify({ calls, wiki: await wikiOf(b) })
        .replace(/_[0-9a-f]{12}/g, '_id')
        .replaceAll('\\"x\\" and \\"y\\"', '\\"y\\" and \\"x\\"')
      now[name] = JSON.parse(told) as Scene
      if (process.env.AS_BEFORE === 'write') return
      const was = (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Scene>)[name] as Scene
      const is = now[name] as Scene
      assert.deepEqual(
        is.calls.map(({ did, status, code }) => [did, status, code]),
        was.calls.map(({ did, status, code }) => [did, status, code]),
      )
      for (const [i, { did, fields, says }] of is.calls.entries()) {
        assert.deepEqual(says, was.calls[i]?.says, `${did}: what it says`)
        const had = was.calls[i]?.fields ?? []
        assert.deepEqual(
          had.filter((f) => !fields.includes(f)),
          [],
          `${did}: gone`,
        )
        assert.deepEqual(
          fields.filter((f) => !had.includes(f) && ITS_FIELDS.test(f)),
          [],
          `${did}: of the cleanup`,
        )
      }
      assert.deepEqual(is.wiki, was.wiki)
      const kept = ['cleanup_lists', 'cleanup_permits', 'cleanup_marks', 'cleanup_protection']
      for (const t of kept)
        assert.deepEqual(await w.db.query(`SELECT 1 FROM ${t} WHERE brain_id = $1`, [b.id]), [], t)
    })

  it('the tools of whoever has no key of a curator, and their words', async () => {
    const b = await brain()
    await kit.letWrite(b, cole.key)
    const tools: Record<string, unknown> = {}
    for (const [who, key] of [
      ['may write to the wiki', cole.key],
      ['reads', kit.rita.key],
      ['a service', kit.fab.key],
      ['a curator, read-only', await w.token(cora.id, { perm: 'read' })],
      ['a curator', await w.token(cora.id)],
    ] as const) {
      const res = await fetch(`${w.base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'mcp-protocol-version': MODERN,
          'mcp-method': 'tools/list',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
        }),
      })
      const { result } = (await res.json()) as { result: { tools: { name: string; description: string }[] } }
      // Their words, of those that a cleanup has something to do with.
      tools[who] = result.tools.map(({ name, description }) =>
        // Of a curator's that writes, only which there are: they say more to them.
        who !== 'a curator' && /^brain_(review|decide|propose|write|undo|sleep|proposals|health)/.test(name)
          ? [name, description]
          : [name],
      )
    }
    now.tools = { calls: [], wiki: null, tools }
    if (process.env.AS_BEFORE === 'write') return
    // What a cleanup adds, for the only key that can do one.
    const MORE = ['brain_cleanup_list', 'brain_cleanup', 'brain_review', 'brain_decide']
    const its = tools['a curator'] as [string][]
    assert.deepEqual(its.flatMap(([name]) => (MORE.includes(name) ? [name] : [])).sort(), [...MORE].sort())
    tools['a curator'] = its.filter(([name]) => !MORE.includes(name))
    assert.deepEqual(tools, (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Scene>).tools?.tools)
  })
})
