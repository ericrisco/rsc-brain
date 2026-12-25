// Spec rsc-brain-health-for-agents (A20): the care of the wiki is offered once the tool has done its work. If offering it
// fails, what was asked for is answered as done, without `care`, and the failure goes to the log without its message.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { hashSecret } from '../../src/auth/secrets.ts'
import { makeLog } from '../../src/core/log.ts'
import { busy, type Db } from '../../src/db/db.ts'
import { MODERN } from '../../src/mcp/server.ts'
import { careSaving } from '../helpers/care.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const slug = 'cut'
// The turn of the day: the offer and whoever is caring already both take it.
const LOOK = /INSERT INTO wiki_cleanup AS c/

describe('the offer of care fails once the tool has done its work', { skip: skipPg }, () => {
  let w: World
  let key = ''
  let web = ''
  let failing: unknown = null
  let failed = 0
  const lines: string[] = []

  async function mcp(name: string, args: Json) {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      }),
    })
    const text = await res.text()
    const { result } = JSON.parse(text) as { result?: { isError: boolean; content: { text: string }[] } }
    const ok = result?.isError === false
    return {
      status: res.status,
      ok,
      text,
      body: ok ? (JSON.parse(result?.content[0]?.text ?? '{}') as Json) : {},
    }
  }
  // The connection drops, with a message that quotes what must not be told.
  const dropped = () =>
    Object.assign(new Error('terminated: postgres://brain:hunter2@db and Boats'), { code: '57P01' })

  before(async () => {
    w = await world({
      log: makeLog((l) => lines.push(l)),
      serve: (db) => {
        const one: Db['one'] = (sql, p) => {
          if (!failing || !LOOK.test(sql)) return db.one(sql, p)
          failed += 1
          return Promise.reject(failing)
        }
        return { ...db, one }
      },
    })
    const eric = await w.person('Eric', { isAdmin: true })
    key = eric.key
    web = await w.web(eric.id)
    assert.equal((await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'x' })).status, 201)
    const id = await w.db.one<{ id: string }>('SELECT id FROM credentials WHERE secret_hash = $1', [
      hashSecret(key),
    ])
    const may = await w.callWeb(web, 'PUT', `/v1/brains/${slug}/wiki/writers/${id?.id}`)
    assert.equal(may.status, 200, may.text)
    for (const [address, title] of [
      ['one', 'Boats'],
      ['two', 'Cellar'],
    ]) {
      const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, {
        reason: 'x',
        op: 'create',
        address,
        type: 'topic',
        title,
        summary: '',
        body: `About ${title}.`,
      })
      assert.equal(r.status, 201, r.text)
    }
  })
  after(async () => {
    await w?.close()
  })
  const fresh = (err: unknown) => {
    failing = err
    failed = 0
    lines.length = 0
  }
  beforeEach(() => fresh(null))
  // One line, of the failure and nothing else.
  const logged = (code: string, name: string) => {
    const said = lines.map((l) => JSON.parse(l) as Json).filter((l) => l.event !== 'request')
    assert.deepEqual(
      said.map((l) => [l.level, l.event, l.code]),
      [['warn', 'afterwards_failed', code]],
      name,
    )
    assert.doesNotMatch(lines.join('\n'), /hunter2|Boats/)
  }

  for (const [what, err, code] of [
    ['its connection drops', dropped(), '57P01'],
    ['no connection is free', busy(new Error('timeout exceeded when trying to connect')), 'busy'],
  ] as const)
    it(`each tool that saves answers that it did, without "care", when ${what}`, async () => {
      const end = code.toLowerCase()
      const page = (address: string) => ({
        brain: slug,
        title: 'x',
        ops: [
          {
            op: 'create',
            address: `${address}-${end}`,
            type: 'topic',
            title: `Of ${address} ${end}`,
            body: 'x',
            sources: [{ url: 'http://localhost/x' }],
            links: [{ kind: 'part-of', to: 'one' }],
            reason: 'x',
          },
        ],
      })
      const mine = await w.call(key, 'POST', `/v1/brains/${slug}/entries`, {
        type: 'fact',
        title: `Mine ${end}`,
        content: 'It is mine.',
      })
      const id = (mine.body.receipt as Json).entryId
      for (const [name, args] of [
        ['mem_save', { brain: slug, type: 'fact', title: `Saved ${end}`, content: 'It is so.' }],
        ['mem_update', { id, baseRevision: 1, content: 'It is mine, still.' }],
        ['brain_propose', page('from-propose')],
        ['brain_write', page('from-write')],
      ] as [string, Json][]) {
        fresh(err)
        const r = await mcp(name, args)
        assert.equal(failed, 1, `${name}: the offer was tried`)
        assert.deepEqual([r.status, r.ok, 'care' in r.body], [200, true, false], `${name}: ${r.text}`)
        logged(code, name)
      }
      const pages = await w.db.query('SELECT address FROM pages WHERE address LIKE $1 ORDER BY 1', [
        `%-${end}`,
      ])
      assert.deepEqual(
        pages.map((p) => p.address),
        [`from-propose-${end}`, `from-write-${end}`],
      )
    })

  it('an offer that failed before its turn was taken comes with the next thing that is saved', async () => {
    assert.match(String(await careSaving(w, key, slug)), /needs a little care/)
  })

  it('reading the health, marking, and saying that it is done are answered as done too', async () => {
    fresh(dropped())
    const read = await mcp('brain_health', { brain: slug })
    assert.deepEqual([read.status, read.ok, failed], [200, true, 1], read.text)
    logged('57P01', 'brain_health')
    for (const [name, args] of [
      ['brain_health_ok', { kind: 'orphans', items: [{ address: 'two' }], ok: true, reason: 'It is so.' }],
      ['brain_health_done', { note: 'The rest is yours.', checkedAt: read.body.checkedAt }],
    ] as [string, Json][]) {
      fresh(dropped())
      const r = await mcp(name, { brain: slug, ...args })
      assert.deepEqual([r.status, r.ok, failed], [200, true, 1], `${name}: ${r.text}`)
      logged('57P01', name)
    }
  })
})
