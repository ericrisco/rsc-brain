// Sleep in what a brain goes through as a whole (spec rsc-brain-sleep; plan §1): a copy of the installation keeps the
// Sleeps, an export takes the settings and no history, a purge takes its words out of what was left for a person, and
// deleting the brain leaves nothing.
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
import { type B, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, entry, sessionOf, session } = kit

describe('Sleep in copies, exports, purges and deletions', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  // A brain with a Sleep that left a note, and two entries that look alike. Written by hand: what matters is the rows.
  const slept = async (left: string): Promise<{ b: B; one: string; two: string; id: string }> => {
    const b = await brain()
    const one = await entry(b, kit.cole.key, `The harbour closes at nine ${b.slug}`, {
      content: 'The gates of the harbour stay shut from nine in the evening until dawn.',
    })
    const two = await entry(b, kit.cole.key, `Opening hours ${b.slug}`)
    const id = `slp_${b.slug}`
    const ses = await session(b, kit.cole.key)
    await w.db.query(
      `INSERT INTO sleeps (id, brain_id, session_id, account_id, credential_id, key_id, key_name, state, opened_at, ends_at,
         ended_at, page_ids, shown, left_note)
       SELECT $1, brain_id, id, account_id, credential_id, credential_id, 'test', 'closed', opened_at,
              opened_at + interval '2 hours', opened_at, '{pg_x}', '{"entries": ["ent_x:1"]}', $3 FROM sessions WHERE id = $2`,
      [id, ses, left],
    )
    await w.db.query(
      `INSERT INTO sleep_state (brain_id, since, last_closed_at, last_sleep_id, seen, due_since, due_why, keeper_account_id, keeper_at)
       VALUES ($1, $2, $2, $3, '{"entries": ["ent_x:1"]}', $2, '{"candidates": 1}', $4, $2)`,
      [b.id, w.clock(), id, kit.fab.id],
    )
    const [a, z] = [one, two].sort()
    await w.db.query(
      "INSERT INTO entry_suspects (brain_id, a, b, rev_a, rev_b, score, why, left_at) VALUES ($1, $2, $3, 1, 1, 0.5, 'words', $4)",
      [b.id, a, z, w.clock()],
    )
    for (const e of [one, two]) {
      await w.db.query('INSERT INTO entry_bands (brain_id, band, entry_id) VALUES ($1, 7, $2)', [b.id, e])
      await w.db.query('UPDATE entry_sketches SET compared_at = $2 WHERE entry_id = $1', [e, w.clock()])
    }
    return { b, one, two, id }
  }
  const count = async (db: Db, table: string, b: B) =>
    Number((await db.one(`SELECT count(*)::int AS n FROM ${table} WHERE brain_id = $1`, [b.id]))?.n)

  it('a copy restores the Sleeps, what they had seen, who is in charge and the pairs; the sketches are worked out again', async () => {
    const { b, id, one, two } = await slept('Ask who holds the keys.')
    await w.db.query(
      `INSERT INTO relations (id, brain_id, from_id, to_id, kind, created_by, created_at, sleep_id)
       VALUES ('rel_slept', $1, $2, $3, 'supersedes', $4, $5, $6)`,
      [b.id, one, two, kit.cole.id, w.clock(), id],
    )
    const dir = await mkdtemp(join(tmpdir(), 'brain-sleep-'))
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
      for (const table of ['sleeps', 'sleep_state', 'entry_suspects', 'relations']) {
        const rows = (db: Db) =>
          db.query(`SELECT to_jsonb(x) AS r FROM ${table} x ORDER BY to_jsonb(x)::text`)
        assert.ok((await rows(w.db)).length)
        assert.deepEqual(await rows(target.db), await rows(w.db))
      }
      assert.equal(await count(target.db, 'entry_bands', b), 0)
      const waiting = await target.db.query(
        'SELECT entry_id FROM entry_sketches WHERE brain_id = $1 AND compared_at IS NULL ORDER BY entry_id',
        [b.id],
      )
      assert.deepEqual(
        waiting.map((r) => r.entry_id),
        [one, two].sort(),
      )
    } finally {
      await target.drop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('an export takes the settings and none of its history, and an import has them', async () => {
    const { b } = await slept('Nothing.')
    await w.db.query(
      'INSERT INTO wiki_settings (brain_id, sleep_enabled, sleep_hours, sleep_entries) VALUES ($1, false, 48, 7)',
      [b.id],
    )
    const into = await brain()
    const d = await download(w, { session: kit.cora.web }, `/v1/brains/${b.slug}/export?format=faithful`)
    await importTree(await kit.ctxOfWeb(), into.slug, treeFromZip(d.bytes), { from: 'out.zip' })
    const s = await settingsOf(w.db, into.id)
    assert.deepEqual([s.sleepEnabled, s.sleepHours, s.sleepEntries], [false, 48, 7])
    for (const table of ['sleeps', 'entry_suspects']) assert.equal(await count(w.db, table, into), 0)
  })

  it('purging an entry empties the note that quotes it, and takes its sketch and its pairs', async () => {
    const quotes = await slept(
      'Somebody says that the gates of the harbour stay shut from nine in the evening.',
    )
    const other = await slept('Ask who holds the keys.')
    assert.equal(await count(w.db, 'entry_suspects', quotes.b), 1)
    kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${quotes.one}/purge`, { reason: 'Private.' }))
    const note = async (id: string) =>
      (await w.db.one('SELECT left_note AS n FROM sleeps WHERE id = $1', [id]))?.n
    assert.equal(await note(quotes.id), '[purged]')
    assert.equal(await count(w.db, 'entry_suspects', quotes.b), 0)
    // Whichever of the two sides of the pair it is.
    for (const side of ['a', 'b']) {
      const { b } = await slept('Nothing.')
      const pair = await w.db.one(`SELECT ${side} AS id FROM entry_suspects WHERE brain_id = $1`, [b.id])
      kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${pair?.id}/purge`, { reason: 'Private.' }))
      assert.equal(await count(w.db, 'entry_suspects', b), 0, side)
    }
    assert.equal(await count(w.db, 'entry_bands', quotes.b), 1)
    assert.equal(await count(w.db, 'entry_sketches', quotes.b), 1)
    kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${other.one}/purge`, { reason: 'Private.' }))
    assert.equal(await note(other.id), 'Ask who holds the keys.')
  })

  it('purging the summary of a Sleep empties what it left for a person too; its title, which all have, is of nobody', async () => {
    const b = await brain()
    const { sleep } = await kit.open(b, kit.cole.key)
    const out = await kit.done(sleep.id, kit.cole.key, {
      summary: 'Joined two.',
      left: 'Ask who holds the keys.',
    })
    const other = await kit.open(b, kit.cole.key)
    await kit.done(other.sleep.id, kit.cole.key, { left: 'The page "Sleep" is long.' })
    kit.ok(
      await w.callWeb(boss, 'POST', `/v1/entries/${(out.receipt as { entryId: string }).entryId}/purge`, {
        reason: 'Private.',
      }),
    )
    assert.equal((await kit.row(sleep.id)).left_note, '[purged]')
    assert.equal((await kit.row(other.sleep.id)).left_note, 'The page "Sleep" is long.')
    // The words of a title somebody gave are theirs, also when the title is that one.
    const named = await entry(b, kit.cole.key, 'Sleep')
    kit.ok(await w.callWeb(boss, 'POST', `/v1/entries/${named}/purge`, { reason: 'Private.' }))
    assert.equal((await kit.row(other.sleep.id)).left_note, '[purged]')
  })

  it('purging a text of the wiki takes it out of the note, however many times it says it', async () => {
    const { b, id } = await slept(`Ask Zoe. ${'Zoe '.repeat(490)}`)
    await kit.byHand(b, kit.create('about', { body: 'Zoe wrote it.' }))
    const r = await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
      address: 'about',
      revision: 1,
      text: ['Zoe'],
      reason: 'A private name.',
    })
    assert.equal(r.status, 200, r.text)
    assert.match(
      String((await w.db.one('SELECT left_note AS n FROM sleeps WHERE id = $1', [id]))?.n),
      /^Ask \[purged\]\. \[purged\] /,
    )
  })

  it('deleting the brain leaves nothing of it, and nothing of another goes', async () => {
    const gone = await slept('One.')
    const stays = await slept('Two.')
    kit.ok(await w.callWeb(boss, 'DELETE', `/v1/brains/${gone.b.slug}`, { confirm: gone.b.slug }))
    for (const table of ['sleeps', 'sleep_state', 'entry_suspects', 'entry_bands', 'entry_sketches']) {
      assert.equal(await count(w.db, table, gone.b), 0, table)
      assert.ok((await count(w.db, table, stays.b)) > 0, table)
    }
    assert.ok(await sessionOf(stays.one))
  })
})
