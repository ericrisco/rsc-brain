// A change of «Review later» larger than one answer (spec rsc-brain-agent-review, CA4): it comes in parts of one same
// version, as reviews and maps do, and the web reads it whole.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { ChangeDetail } from '../../src/domain/wiki/changes.ts'
import { MAX_REPLY_CHARS } from '../../src/http/bounds.ts'
import { ApiError, createClient } from '../../web/src/api/client.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('large changes of «Review later»', { skip: skipPg }, () => {
  let w: World
  let session: string
  let key: string
  const text = '😀"\\\n'.repeat(19_000)
  const change = async (names: string[]) => {
    const r = await w.call(key, 'POST', '/v1/brains/large/proposals', {
      title: `Large ${names[0]}`,
      ops: names.map((address) => ({
        op: 'create',
        address,
        type: 'topic',
        title: address,
        summary: 'Large.',
        body: `${text}End of ${address}.`,
        sources: [{ url: 'https://example.test/evidence' }],
        reason: 'Evidence.',
      })),
    })
    assert.equal(r.status, 201, r.text)
    // The receipt repeats the pages, so it can be cut itself: the id is in the list.
    const list = await w.callWeb(session, 'GET', '/v1/brains/large/wiki/changes')
    const items = list.body.items as Array<{ id: string; title: string }>
    return String(items.find((x) => x.title === `Large ${names[0]}`)?.id)
  }
  // `between` runs after the first answer, before the second is asked for.
  const client = (urls: string[], between = async () => {}) =>
    createClient({
      here: () => '/',
      onSignedOut: () => assert.fail('unexpected sign-out'),
      transport: async (url) => {
        if (urls.length === 1) await between()
        urls.push(url)
        const r = await w.callWeb(session, 'GET', url)
        assert.ok(r.text.length <= MAX_REPLY_CHARS)
        return { status: r.status, text: async () => r.text }
      },
    })
  before(async () => {
    w = await world()
    const p = await w.person('Curator')
    key = p.key
    session = await w.web(p.id)
    assert.equal((await w.call(key, 'POST', '/v1/brains', { slug: 'large' })).status, 201)
  })
  after(async () => w?.close())

  it('the web reads every part and page of it, to the last line, with its fingerprint', async () => {
    const id = await change(['a', 'b', 'c'])
    const urls: string[] = []
    const d = await client(urls).call<ChangeDetail>('change', { path: { id } })
    assert.ok(urls.length > 1, 'it came in several answers')
    assert.deepEqual(
      d.parts.map((p) => [p.address, p.diff.includes(`\n+End of ${p.address}.`)]),
      [
        ['a', true],
        ['b', true],
        ['c', true],
      ],
    )
    assert.match(d.fingerprint, /^[a-f0-9]{64}$/)
    assert.equal(d.change.id, id)
  })

  it('a page written between two parts stops the reading; it never joins two versions', async () => {
    const id = await change(['d', 'e', 'f'])
    const write = async () => {
      const r = await w.callWeb(session, 'PATCH', '/v1/brains/large/pages/d', {
        body: 'New.',
        baseRevision: 1,
      })
      assert.equal(r.status, 200, r.text)
    }
    await assert.rejects(
      client([], write).call('change', { path: { id } }),
      (e) => e instanceof ApiError && e.status === 409 && e.code === 'change_changed',
    )
  })
})
