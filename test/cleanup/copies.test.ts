// The permission of a cleanup in what a brain goes through as a whole (spec rsc-brain-cleanup-with-permission; plan §3): a
// copy of the installation keeps what a person allowed and with which words, and not the list a key was shown; an export takes
// the setting and no history; a purge takes its words out; and deleting the brain leaves nothing.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { settingsOf } from '../../src/domain/wiki/pages.ts'
import { backup } from '../../src/ops/backup/backup.ts'
import { restore } from '../../src/ops/backup/restore.ts'
import { importTree } from '../../src/ops/import/import.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'
import { TEST_SECRET, type World } from '../helpers/world.ts'
import { type B, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, entry, session } = kit
const TABLES = [
  'cleanup_lists',
  'cleanup_refusals',
  'cleanup_permits',
  'cleanup_permit_items',
  'cleanup_marks',
  'cleanup_protection',
  'sleeps',
] as const

describe('a cleanup with permission in copies, exports, purges and deletions', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  // Written by hand: what matters is the rows.
  const cleaned = async (words: string): Promise<{ b: B; permit: string; one: string }> => {
    const b = await brain()
    const one = await entry(b, kit.cole.key, `The harbour closes at nine ${b.slug}`, {
      content: 'The gates of the harbour stay shut from nine in the evening until dawn.',
    })
    const ses = await session(b, kit.cole.key)
    await w.db.query(
      `INSERT INTO sleeps (id, brain_id, session_id, account_id, credential_id, key_id, key_name, state, opened_at, ends_at,
         ended_at, kind)
       SELECT $1, brain_id, id, account_id, credential_id, credential_id, 'test', 'closed', opened_at,
              opened_at + interval '2 hours', opened_at, 'cleanup' FROM sessions WHERE id = $2`,
      [`slp_${b.slug}`, ses],
    )
    await w.db.query(
      `INSERT INTO cleanup_lists (id, brain_id, key_id, account_id, made_at, purges, items, state_hash)
       VALUES ($1, $2, 'crd_x', $3, $4, 0, '[]', 'x')`,
      [`lst_${b.slug}`, b.id, kit.cora.id, w.clock()],
    )
    await w.db.query('INSERT INTO cleanup_refusals (brain_id, account_id, at) VALUES ($1, $2, $3)', [
      b.id,
      kit.cora.id,
      w.clock(),
    ])
    const permit = `prm_${b.slug}`
    await w.db.query(
      `INSERT INTO cleanup_permits (id, brain_id, sleep_id, account_id, key_id, list_id, request, at, purges, how, scope, words, seen_in)
       VALUES ($1, $2, $3, $4, 'crd_x', 'lst_x', 'r', $5, 0, 'told', 'all', $6, $7)`,
      [permit, b.id, `slp_${b.slug}`, kit.cora.id, w.clock(), words, one],
    )
    await w.db.query(
      `INSERT INTO cleanup_permit_items (permit_id, kind, target_id, version, pages, outcome)
       VALUES ($1, 'proposal', 'prp_x', 'v', '{"pg_x": {"r": 3}}', 'approved'), ($1, 'page', 'pg_x', NULL, '{"pg_x": {"r": 3}}', NULL)`,
      [permit],
    )
    // Two pages and a change of them, with what it took off.
    for (const a of ['m/a', 'm/b']) await kit.byHand(b, kit.create(a, { title: `The mark ${a}` }))
    const { undo } = kit.ok(await kit.propose(b, kit.cole.key, [kit.edit('m/a', 1)])) as { undo: string }
    await w.db.query(
      `INSERT INTO cleanup_marks (brain_id, change_id, gone, goes, page_a, page_b, acknowledged_by, acknowledged_at, reason)
       SELECT $1, $2, true, 0, min(id), max(id), $3, $4, 'On purpose.' FROM pages WHERE brain_id = $1 AND address LIKE 'm/%'`,
      [b.id, undo, kit.cora.id, w.clock()],
    )
    await w.db.query(
      `INSERT INTO cleanup_protection (brain_id, change_id, page_id, "on", protected_by, protected_at)
       SELECT $1, $2, id, true, $3, $4 FROM pages WHERE brain_id = $1 AND address = 'm/a'`,
      [b.id, undo, kit.cora.id, w.clock()],
    )
    return { b, permit, one }
  }
  const wordsOf = async (permit: string) =>
    (await w.db.one('SELECT words FROM cleanup_permits WHERE id = $1', [permit]))?.words
  const count = async (table: string, b: B) =>
    Number(
      (
        await w.db.one(
          table === 'cleanup_permit_items'
            ? 'SELECT count(*)::int AS n FROM cleanup_permit_items i JOIN cleanup_permits p ON p.id = i.permit_id WHERE p.brain_id = $1'
            : `SELECT count(*)::int AS n FROM ${table} WHERE brain_id = $1`,
          [b.id],
        )
      )?.n,
    )

  it('a copy restores what was allowed and its cleanup, and no list', async () => {
    const { b } = await cleaned('clean what is blocked too')
    await w.db.query(
      'INSERT INTO wiki_settings (brain_id, cleanup_enabled) VALUES ($1, false) ON CONFLICT (brain_id) DO UPDATE SET cleanup_enabled = false',
      [b.id],
    )
    const dir = await mkdtemp(join(tmpdir(), 'brain-cleanup-'))
    const target = await freshDatabase()
    try {
      const made = await backup.create(w.db, { dir, secret: TEST_SECRET, reason: 'manual', clock: w.clock })
      await restore(target.db, {
        file: join(dir, made.file),
        key: TEST_SECRET,
        targetSecret: TEST_SECRET,
        keepKeys: false,
        clock: w.clock,
      })
      const rows = (db: Db, table: string) =>
        db.query(`SELECT to_jsonb(x) AS r FROM ${table} x ORDER BY to_jsonb(x)::text`)
      for (const table of [
        'sleeps',
        'cleanup_refusals',
        'cleanup_permits',
        'cleanup_permit_items',
        'cleanup_marks',
        'cleanup_protection',
      ]) {
        assert.ok((await rows(w.db, table)).length)
        assert.deepEqual(await rows(target.db, table), await rows(w.db, table))
      }
      assert.equal((await settingsOf(target.db, b.id)).cleanupEnabled, false)
      assert.ok((await rows(w.db, 'cleanup_lists')).length)
      assert.deepEqual(await rows(target.db, 'cleanup_lists'), [])
    } finally {
      await target.drop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('an export takes the setting and none of its history, and an import has it', async () => {
    const { b } = await cleaned('clean what is blocked too')
    await w.db.query(
      'INSERT INTO wiki_settings (brain_id, cleanup_enabled) VALUES ($1, false) ON CONFLICT (brain_id) DO UPDATE SET cleanup_enabled = false',
      [b.id],
    )
    const into = await brain()
    const d = await download(w, { session: kit.cora.web }, `/v1/brains/${b.slug}/export?format=faithful`)
    await importTree(await kit.ctxOfWeb(), into.slug, treeFromZip(d.bytes), { from: 'out.zip' })
    assert.equal((await settingsOf(w.db, into.id)).cleanupEnabled, false)
    for (const table of TABLES) assert.equal(await count(table, into), 0)
  })

  it('purging an entry empties the words that quote it, and no others', async () => {
    const quotes = await cleaned('yes: the gates of the harbour stay shut from nine in the evening')
    const other = await cleaned('clean what is blocked too')
    // Not those that were also in it, which go with it.
    await w.db.query('UPDATE cleanup_permits SET seen_in = NULL')
    for (const x of [quotes, other])
      kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${x.one}/purge`, { reason: 'Private.' }))
    assert.equal(await wordsOf(quotes.permit), '[purged]')
    assert.equal(await wordsOf(other.permit), 'clean what is blocked too')
  })

  it('purging what the words are also in empties them, of a cleanup in any brain', async () => {
    const [far, near] = [await kit.brain(), await cleaned('Clean what is blocked too, all of it')]
    const id = await kit.entry(far, kit.cole.key, 'A note', { content: 'Nothing like that.' })
    await kit.byHand(far, kit.create('note'))
    const page = String(
      (await w.db.one("SELECT id FROM pages WHERE brain_id = $1 AND address = 'note'", [far.id]))?.id,
    )
    const other = await cleaned('Clean what is blocked too, please')
    const mark = (permit: string, seen: string) =>
      w.db.query('UPDATE cleanup_permits SET seen_in = $2 WHERE id = $1', [permit, seen])
    await mark(near.permit, id)
    await mark(other.permit, page)
    kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }))
    assert.deepEqual(
      [await wordsOf(near.permit), await wordsOf(other.permit)],
      ['[purged]', 'Clean what is blocked too, please'],
    )
    const r = await w.callWeb(boss, 'POST', `/v1/brains/${far.slug}/wiki/purge`, {
      address: 'note',
      revision: 1,
      text: ['Text of note'],
      reason: 'Private.',
    })
    assert.equal(r.status, 200, r.text)
    assert.equal(await wordsOf(other.permit), '[purged]')
  })

  it('purging a text of the wiki takes it out of the words, however many times they say it', async () => {
    const { b, permit } = await cleaned(`Clean. ${'Zoe '.repeat(60)}Zoe`)
    await kit.byHand(b, kit.create('about', { body: 'Zoe wrote it.' }))
    const r = await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
      address: 'about',
      revision: 1,
      text: ['Zoe'],
      reason: 'A private name.',
    })
    assert.equal(r.status, 200, r.text)
    assert.match(String(await wordsOf(permit)), /^Clean\. (\[purged\] ?){61}$/)
  })

  it('deleting the brain leaves nothing of it, and nothing of another goes', async () => {
    const [gone, stays] = [await cleaned('One.'), await cleaned('Two.')]
    kit.ok(await w.callWeb(boss, 'DELETE', `/v1/brains/${gone.b.slug}`, { confirm: gone.b.slug }))
    for (const table of TABLES) {
      assert.equal(await count(table, gone.b), 0, table)
      assert.ok((await count(table, stays.b)) > 0, table)
    }
  })
})
