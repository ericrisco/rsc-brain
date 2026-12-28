// Spec learning-memory C1 (plan §11.2.1, T018): every item served by a context, a search or a read is a row of its
// retrieval, with its position in the answer, the way it was found, its origin, and whether it reached the agent. What
// did not fit a context is served and not shown (CA-C1, C5). A retrieval may name the session it belongs to. The query
// is redacted (CA-C24). After 90 days only counters remain (CA-C25). The trail shows the items to whom it shows lines.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { embedRound } from '../../src/domain/meaning.ts'
import { foldTrail } from '../../src/domain/trail.ts'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
const LEAK = `ghp_${'a1B2'.repeat(9)}`
type Row = {
  position: number
  item_id: string
  item_type: string
  via: string
  origin: string
  shown: boolean
}

describe('the register of retrievals (spec learning-memory C1)', { skip: skipPg }, () => {
  let w: World
  let test: FakeProvider
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let web: string
  const ids: Record<string, string> = {}

  const save = async (name: string, body: Record<string, unknown>, key = cur.key) => {
    const r = await w.call(key, 'POST', '/v1/brains/rt/entries', body)
    assert.equal(r.status, 201, r.text)
    ids[name] = (r.body.receipt as { entryId: string }).entryId
    w.advance(60_000)
  }
  const lastTrail = async () =>
    (await w.db.one<{ id: string; session_id: string | null; query: string | null }>(
      'SELECT id, session_id, query FROM trail ORDER BY id DESC LIMIT 1',
    )) as { id: string; session_id: string | null; query: string | null }
  const itemsOf = async (trailId: string) =>
    w.db.query<Row>(
      'SELECT position, item_id, item_type, via, origin, shown FROM trail_items WHERE trail_id = $1 ORDER BY position',
      [trailId],
    )
  const name = (id: string) => Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id

  before(async () => {
    test = fakeProvider('test', 'fake-1')
    w = await world({ meaning: { test } })
    cur = await w.person('Cora')
    con = await w.person('Cole')
    const admin = await w.person('Admin', { isAdmin: true })
    assert.equal(
      (await w.call(cur.key, 'POST', '/v1/brains', { slug: 'rt', purpose: 'Retrievals.' })).status,
      201,
    )
    await w.member('rt', con.id, 'contributor')
    web = await w.web(cur.id)
    const on = await w.callWeb(await w.web(admin.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
    // Three entries too long for a small context, five short ones; the newest first among those worth the same (learning-memory D2).
    for (const n of [1, 2, 3])
      await save(`big${n}`, {
        type: 'note',
        title: `Big ${n}`,
        content: `Long note ${n}. ${'Filler words here. '.repeat(250)}`,
      })
    for (const n of [1, 2, 3, 4, 5])
      await save(`small${n}`, { type: 'fact', title: `Small ${n}`, content: `Short fact ${n}.` })
  })
  after(async () => w.close())

  it('CA-C1: a context serving 8 items where 5 fit leaves 8 rows of one retrieval, 5 shown, with position and way', async () => {
    const r = await w.call(con.key, 'GET', '/v1/brains/rt/context?max=4000')
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.body.omitted, { entries: 3 })
    const t = await lastTrail()
    const rows = await itemsOf(t.id)
    assert.equal(rows.length, 8)
    assert.deepEqual(
      rows.map((x) => x.position),
      [1, 2, 3, 4, 5, 6, 7, 8],
    )
    assert.deepEqual(
      rows.filter((x) => x.shown).map((x) => name(x.item_id)),
      ['small5', 'small4', 'small3', 'small2', 'small1'],
      'what fit, in the order of the text',
    )
    assert.deepEqual(
      rows.filter((x) => !x.shown).map((x) => name(x.item_id)),
      ['big3', 'big2', 'big1'],
      'what did not fit, after',
    )
    assert.ok(rows.every((x) => x.via === 'recent' && x.origin === 'entry'))
    assert.deepEqual(new Set(rows.map((x) => x.item_type)), new Set(['fact', 'note']))
    // The trail line keeps naming only what was shown, as before.
    const line = await w.db.one<{ result_ids: string[] }>('SELECT result_ids FROM trail WHERE id = $1', [
      t.id,
    ])
    assert.equal(line?.result_ids.length, 5)
  })

  it('a context gives each thing its way: pinned «priority», the task «words», what it depends on «link», no more (D2)', async () => {
    await save('pinned', { type: 'decision', title: 'Pinned rule', content: 'Always pin this.' })
    assert.equal((await w.callWeb(web, 'POST', `/v1/entries/${ids.pinned}/pin`)).status < 300, true)
    const page = async (address: string, title: string, body: string, links: unknown[] = []) => {
      const p = await w.callWeb(web, 'POST', '/v1/brains/rt/wiki/changes', {
        op: 'create',
        address,
        type: 'topic',
        title,
        summary: '',
        body,
        links,
      })
      assert.equal(p.status, 201, p.text)
      ids[address] = (p.body.page as { page: { id: string } }).page.id
    }
    await page('base', 'Base', 'What everything rests on.')
    await page('walrus', 'Walrus', 'The walrus process.', [{ kind: 'depends-on', to: 'base' }])
    const r = await w.call(con.key, 'GET', '/v1/brains/rt/context?max=128000&task=walrus')
    assert.equal(r.status, 200, r.text)
    const rows = await itemsOf((await lastTrail()).id)
    const via = Object.fromEntries(rows.map((x) => [name(x.item_id), x.via]))
    assert.equal(via.pinned, 'priority')
    assert.equal(via.walrus, 'words')
    assert.equal(via.base, 'link')
    assert.equal(via.small1, undefined)
    assert.ok(rows.every((x) => x.shown))
    assert.equal(rows.find((x) => name(x.item_id) === 'walrus')?.origin, 'page_reviewed')
  })

  it('a search: every result shown, by words, by meaning, or by both; an empty one «recent»; neighbours «link»', async () => {
    for (let i = 0; i < 10; i++) await embedRound(w.db, { test }, w.clock)
    // Not too close to «Stay» in meaning, or it would be absorbed as almost the same (spec learning-memory B1).
    await save('both', {
      type: 'learning',
      title: 'Retention',
      content: 'Retention of viewers and audience.',
    })
    await save('meaningOnly', {
      type: 'learning',
      title: 'Stay',
      content: 'How long people stay before the drop.',
    })
    for (let i = 0; i < 10; i++) await embedRound(w.db, { test }, w.clock)
    const s = await w.call(con.key, 'GET', '/v1/search?brains=rt&in=entries&q=retention')
    assert.equal(s.status, 200, s.text)
    const rows = await itemsOf((await lastTrail()).id)
    const via = Object.fromEntries(rows.map((x) => [name(x.item_id), x.via]))
    assert.equal(via.both, 'words+meaning', JSON.stringify(rows))
    assert.equal(via.meaningOnly, 'meaning', JSON.stringify(rows))
    assert.ok(rows.every((x) => x.shown))
    await w.call(con.key, 'GET', '/v1/search?brains=rt&in=entries&q=')
    assert.ok((await itemsOf((await lastTrail()).id)).every((x) => x.via === 'recent' && x.shown))
    await w.call(con.key, 'GET', '/v1/search?brains=rt&in=pages&q=walrus&neighbours=1')
    const n = await itemsOf((await lastTrail()).id)
    assert.deepEqual(
      n.map((x) => [name(x.item_id), x.via]),
      [
        ['walrus', 'words'],
        ['base', 'link'],
      ],
    )
  })

  it('a read by id or address is «direct»; a page is «page_reviewed», also one an agent has just changed', async () => {
    await w.call(con.key, 'GET', `/v1/entries/${ids.small1}`)
    assert.deepEqual(
      (await itemsOf((await lastTrail()).id)).map((x) => [name(x.item_id), x.via, x.origin, x.shown]),
      [['small1', 'direct', 'entry', true]],
    )
    const p = await w.call(con.key, 'POST', '/v1/brains/rt/proposals', {
      title: 'Edit',
      ops: [
        {
          op: 'edit',
          address: 'base',
          baseRevision: 1,
          body: 'What everything rests on, edited.',
          reason: 'More.',
        },
      ],
    })
    assert.equal(p.status, 201, p.text)
    await w.call(con.key, 'GET', '/v1/brains/rt/pages/base')
    assert.deepEqual(
      (await itemsOf((await lastTrail()).id)).map((x) => [name(x.item_id), x.via, x.origin, x.item_type]),
      [['base', 'direct', 'page_reviewed', 'topic']],
    )
  })

  it('a retrieval names its session; a session of someone else or of another brain answers as one that does not exist', async () => {
    const s = await w.call(con.key, 'POST', '/v1/brains/rt/sessions', { purpose: 'work' })
    const sid = (s.body.session as { id: string }).id
    // Another key of the same person may name it (the start hook's token, the agent's connection).
    const other = await w.token(con.id)
    const c = await w.call(other, 'GET', `/v1/brains/rt/context?max=4000&session=${sid}`)
    assert.equal(c.status, 200, c.text)
    const t = await lastTrail()
    assert.equal(t.session_id, sid)
    assert.ok(
      (await w.db.query('SELECT session_id FROM trail_items WHERE trail_id = $1', [t.id])).every(
        (x) => x.session_id === sid,
      ),
    )
    for (const path of [
      `/v1/entries/${ids.small2}?session=${sid}`,
      `/v1/brains/rt/pages/base?session=${sid}`,
    ]) {
      assert.equal((await w.call(other, 'GET', path)).status, 200)
      assert.equal((await lastTrail()).session_id, sid, path)
    }
    // Not hers: the same 404 as a session that never existed.
    const stranger = await w.call(cur.key, 'GET', `/v1/brains/rt/context?session=${sid}`)
    const none = await w.call(cur.key, 'GET', '/v1/brains/rt/context?session=ses_nothere')
    assert.equal(stranger.status, 404)
    assert.equal(stranger.text, none.text)
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'rt2', purpose: 'Another.' })
    await w.member('rt2', con.id, 'contributor')
    const elsewhere = await w.call(con.key, 'GET', `/v1/brains/rt2/context?session=${sid}`)
    assert.equal(elsewhere.status, 404)
    // Without a session, the rule of before: the key's own open session.
    await w.call(con.key, 'GET', `/v1/entries/${ids.small3}`)
    assert.equal((await lastTrail()).session_id, sid)
  })

  it('CA-C24: the query of a retrieval is stored redacted', async () => {
    await w.call(con.key, 'GET', `/v1/search?brains=rt&q=${encodeURIComponent(`token ${LEAK}`)}`)
    const t = await lastTrail()
    assert.ok(!String(t.query).includes(LEAK))
    assert.match(String(t.query), /\[redacted secret\]/)
  })

  it('the trail shows each line with its items, to whom it shows lines', async () => {
    const mine = await w.call(con.key, 'GET', '/v1/brains/rt/trail?limit=200')
    assert.equal(mine.status, 200, mine.text)
    const lines = mine.body.items as Array<{
      kind: string
      items: Array<{ position: number; id: string; via: string; shown: boolean }>
    }>
    const ctx = lines.find((l) => l.kind === 'context')
    assert.equal(ctx?.items.length, 8)
    assert.equal(ctx?.items.filter((x) => x.shown).length, 5)
    assert.deepEqual(Object.keys(ctx?.items[0] ?? {}).sort(), ['id', 'kind', 'position', 'shown', 'via'])
  })

  it('CA-C25: after 90 days only counters remain, with what was served and what was shown', async () => {
    assert.equal((await w.call(con.key, 'GET', '/v1/brains/rt/context?max=128000')).status, 200)
    const before = await w.db.one<{ served: string; shown: string }>(
      'SELECT count(*)::text AS served, count(*) FILTER (WHERE shown)::text AS shown FROM trail_items WHERE item_id = $1',
      [ids.big1],
    )
    // Served in every context without a task, and shown only where everything fits.
    assert.ok(
      Number(before?.served) > Number(before?.shown) && Number(before?.shown) > 0,
      JSON.stringify(before),
    )
    w.advance(91 * DAY)
    while ((await foldTrail(w.db, w.clock())) > 0) {}
    assert.equal((await w.db.one('SELECT count(*)::int AS n FROM trail'))?.n, 0)
    assert.equal((await w.db.one('SELECT count(*)::int AS n FROM trail_items'))?.n, 0)
    const big = await w.db.one('SELECT served, shown FROM trail_counts WHERE target_id = $1', [ids.big1])
    assert.deepEqual({ ...big }, { ...before })
    const small = await w.db.one<{ served: string; shown: string }>(
      'SELECT served, shown FROM trail_counts WHERE target_id = $1',
      [ids.small1],
    )
    assert.ok(Number(small?.served) > 0 && small?.served === small?.shown)
  })

  it('a retrieval is its line and its items, or nothing: with no room for the items, no line says it was shown', async () => {
    const lines = async () => (await w.db.one('SELECT count(*)::int AS n FROM trail'))?.n
    const token = await w.token(con.id)
    await w.db.query(`
      CREATE FUNCTION test_no_items() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'no room for what was served';
      END $$;
      CREATE TRIGGER test_no_items BEFORE INSERT ON trail_items FOR EACH ROW EXECUTE FUNCTION test_no_items();`)
    try {
      const was = await lines()
      const r = await w.call(token, 'GET', `/v1/entries/${ids.small1}`)
      assert.equal(r.status, 500, r.text)
      assert.equal(await lines(), was)
    } finally {
      await w.db.query('DROP TRIGGER test_no_items ON trail_items; DROP FUNCTION test_no_items();')
    }
  })
})
