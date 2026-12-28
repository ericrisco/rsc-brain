// What no permission of a cleanup gives (spec rsc-brain-cleanup-with-permission, L11): purging, taking the protection off a
// page, giving permissions, inviting, writing corrections or forgetting; nor marking as fine, writing by hand, undoing or
// changing the settings, which stay with whoever could. Tried by the agent of a curator who also administers, in the
// cleanup, over things that it covers: nothing changes.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import type { Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const { brain, byHand, cole, correct, create, edit, list, ok, protect, tryClean, waits } = kit

describe('what the permission of a cleanup does not give (L11)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('nothing of what is only for people is done, though the cleanup covers those pages', async () => {
    const b = await brain()
    const ada = await w.person('Ada', { isAdmin: true })
    await w.member(b.slug, ada.id, 'curator')
    const key = ada.key
    for (const a of ['law', 'x']) await byHand(b, create(a, { body: 'See [[nowhere]].' }))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    for (const a of ['law', 'x', 'y']) await protect(b, a)
    const correction = await correct(b, 'law')
    const proposal = await waits(b, [edit('law', 1)])
    const note = await kit.entry(b, key, 'Mine')
    const other = ok(await kit.propose(b, cole.key, [create('free')])).undo
    const { list: l } = await list(b, ['law', 'x', 'y'], key)
    const { session } = ok(await tryClean(b, { list: l.id, items: 'all' }, key)).sleep as { session: string }
    // Nor does it write in this session what it may not.
    const at = `/v1/brains/${b.slug}`
    const tries: [string, string, Json, string][] = [
      ['POST', `/v1/entries/${note}/purge`, { reason: 'Private.' }, 'sleep_may_not'],
      [
        'POST',
        `${at}/wiki/purge`,
        { address: 'law', revision: 1, text: ['nowhere'], reason: 'Private.' },
        'web_only',
      ],
      ['POST', `/v1/proposals/${proposal}/purge`, { reason: 'Private.' }, 'web_only'],
      ['PUT', `${at}/protection/law`, { protected: false }, 'protect_web_only'],
      [
        'PUT',
        `${at}/wiki/writers/${(await w.db.one('SELECT id FROM credentials WHERE account_id = $1 LIMIT 1', [cole.id]))?.id}`,
        {},
        'forbidden',
      ],
      ['PUT', `${at}/wiki/settings`, { cleanupEnabled: true, staleDays: 5 }, 'web_only'],
      ['PUT', `${at}/wiki/debates`, { a: 'x', b: 'y', known: true }, 'web_only'],
      ['POST', `${at}/wiki/changes`, edit('law', 1), 'web_only'],
      [
        'POST',
        `${at}/wiki/health/ok`,
        { kind: 'broken', ok: true, items: [{ address: 'law', other: 'nowhere' }], reason: 'It will come.' },
        'wiki_write_not_allowed',
      ],
      ['POST', `${at}/wiki/write`, { title: 'So', ops: [edit('law', 1)] }, 'wiki_write_not_allowed'],
      ['POST', `/v1/wiki/changes/${other}/undo`, {}, 'web_only'],
      ['POST', `/v1/entries/${note}/forget`, { reason: 'Old.' }, 'sleep_may_not'],
      ['POST', `/v1/entries/${correction}/forget`, { reason: 'Old.' }, 'sleep_may_not'],
      ['POST', `/v1/entries/${note}/schedule`, { expiresAt: '2099-01-01T00:00:00.000Z' }, 'sleep_may_not'],
      ['POST', `${at}/corrections`, { title: 'So', content: 'It is so.' }, ''],
      [
        'POST',
        `${at}/entries`,
        { type: 'correction', title: 'So', content: 'It is so.', sessionId: session },
        '',
      ],
      ['PATCH', `/v1/entries/${correction}`, { content: 'It is so.', baseRevision: 1 }, ''],
      [
        'POST',
        '/v1/invitations',
        { email: 'new@example.com', brains: [{ slug: b.slug, role: 'reader' }] },
        '',
      ],
    ]
    const all = async () =>
      JSON.stringify([
        await w.db.query(
          'SELECT id, revision, protected, status FROM pages WHERE brain_id = $1 ORDER BY id',
          [b.id],
        ),
        await w.db.query(
          'SELECT id, revision, state, expires_at, content FROM entries WHERE brain_id = $1 ORDER BY id',
          [b.id],
        ),
        await w.db.query('SELECT id, status FROM proposals WHERE brain_id = $1 ORDER BY id', [b.id]),
        await w.db.query('SELECT key_id FROM wiki_writers WHERE brain_id = $1', [b.id]),
        await w.db.query('SELECT to_jsonb(s) AS s FROM wiki_settings s WHERE brain_id = $1', [b.id]),
        await w.db.query('SELECT 1 FROM wiki_debates WHERE brain_id = $1', [b.id]),
        await w.db.query('SELECT 1 FROM wiki_health_ok WHERE brain_id = $1', [b.id]),
        await w.db.query('SELECT id FROM invitations'),
        await w.db.query('SELECT account_id, role FROM memberships WHERE brain_id = $1 ORDER BY 1', [b.id]),
      ])
    const was = await all()
    const said: string[] = []
    for (const [method, path, body, code] of tries) {
      const r = await w.call(key, method, path, { session, ...body })
      const got = String(r.body.error?.code)
      assert.ok(r.status >= 400 && r.status < 500, `${method} ${path}: ${r.status} ${r.text}`)
      if (code) assert.equal(got, code, `${method} ${path}`)
      said.push(`${path.replace(/\w+_[0-9a-f]+/, '…')}: ${got}`)
    }
    assert.equal(await all(), was, said.join('\n'))
    // And what it covers it does.
    assert.equal(ok(await kit.inIt(b, session, [edit('x', 1)], {}, key)).status, 'applied')
  })

  it('a correction that it would forget or a page that it would unprotect are not changed by an operation either', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const { list: l } = await list(b, ['law'])
    const sleep = ok(await tryClean(b, { list: l.id, items: 'all' })).sleep as { session: string }
    for (const op of [
      { op: 'unprotect', address: 'law', reason: 'So.' },
      { ...edit('law', 1), protected: false },
      { op: 'purge', address: 'law', reason: 'So.' },
    ])
      await kit.inIt(b, sleep.session, [op])
    const page = await w.db.one('SELECT protected FROM pages WHERE brain_id = $1', [b.id])
    assert.equal(page?.protected, true)
  })
})
