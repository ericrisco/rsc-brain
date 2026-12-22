// The memory of use in a copy (spec learning-memory C2, spec B7): what was shown, what sessions said of it and every
// count travel whole, and go on where they were — the register is still append-only, and the caps still hold.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { recount } from '../../src/domain/evidence.ts'
import { backup } from '../../src/ops/backup/backup.ts'
import { restore } from '../../src/ops/backup/restore.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'
import { type Call, TEST_SECRET, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const TABLES = [
  'trail_items',
  'evidence',
  'evidence_slots',
  'evidence_guards',
  'session_marks',
  'session_writes',
  'session_items',
  'entry_declarations',
  'memory_alerts',
]

describe('the memory of use in a copy', { skip: skipPg }, () => {
  it('restored on an empty database: every row, every count, and it goes on where it was', async () => {
    const w = await world()
    const target = await freshDatabase()
    const dir = await mkdtemp(join(tmpdir(), 'rsc-brain-use-'))
    try {
      const good = (r: Call) => {
        assert.ok(r.status < 300, `${r.status} ${r.text}`)
        return r.body
      }
      const cora = await w.person('Cora')
      const cole = await w.person('Cole')
      good(await w.call(cora.key, 'POST', '/v1/brains', { slug: 'cp', purpose: 'Copies.' }))
      await w.member('cp', cole.id, 'contributor')
      const ids: string[] = []
      for (const title of ['One', 'Two', 'Three'])
        ids.push(
          String(
            (
              good(
                await w.call(cora.key, 'POST', '/v1/brains/cp/entries', {
                  type: 'fact',
                  title,
                  content: 'C.',
                }),
              ).receipt as Json
            ).entryId,
          ),
        )
      const [one, two, three] = ids as [string, string, string]
      const session = async () => {
        const s = String(
          (good(await w.call(cole.key, 'POST', '/v1/brains/cp/sessions', { purpose: 'S' })).session as Json)
            .id,
        )
        for (const id of ids) good(await w.call(cole.key, 'GET', `/v1/entries/${id}?session=${s}`))
        return s
      }
      // Two sessions of a day: what the first left unused, the second used, so a line takes another back.
      const [a, b] = [await session(), await session()]
      good(await w.call(cole.key, 'POST', `/v1/sessions/${a}/summary`, { content: 'Done.', used: [one] }))
      good(
        await w.call(cole.key, 'POST', '/v1/brains/cp/entries', {
          type: 'learning',
          title: 'Learnt',
          content: 'L.',
          sessionId: b,
          used: [two],
        }),
      )
      good(
        await w.call(cole.key, 'POST', `/v1/sessions/${b}/summary`, {
          content: 'Done.',
          used: [],
          misleading: [{ id: three, note: 'It is old.' }],
        }),
      )
      await w.db.query('INSERT INTO memory_alerts (brain_id, silence_at) SELECT id, now() FROM brains')
      const rows = async (db: Db) => {
        const out: Record<string, unknown> = {}
        for (const t of TABLES)
          out[t] = (await db.query(`SELECT to_jsonb(x) AS r FROM ${t} x ORDER BY to_jsonb(x)::text`)).map(
            (x) => x.r,
          )
        out.counts = await db.query(
          'SELECT id, ev_for::text, ev_against::text, ev_against_error::text, ev_used, ev_misleading, near_hash FROM entries ORDER BY id',
        )
        out.sessions = await db.query(
          'SELECT id, work, run_ref, evidence_key, declared FROM sessions ORDER BY id',
        )
        return out
      }
      const was = await rows(w.db)
      for (const t of TABLES) assert.ok((was[t] as unknown[]).length > 0, `${t} has something to copy`)
      assert.ok((was.evidence as Json[]).some((r) => r.retracts !== null))

      const info = await backup.create(w.db, { dir, secret: TEST_SECRET, reason: 'manual', clock: w.clock })
      await restore(target.db, {
        file: join(dir, info.file),
        key: TEST_SECRET,
        targetSecret: TEST_SECRET,
        keepKeys: false,
        clock: () => new Date(),
      })
      assert.deepEqual(await rows(target.db), was)
      assert.deepEqual(await recount(target.db), [])
      await assert.rejects(target.db.query('DELETE FROM evidence'), /append-only/)
      // The next line takes the next number, not one that is there.
      const next = await target.db.one<{ id: string }>(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, cause, at)
         SELECT brain_id, item_kind, item_id, 'used', 'for', 0.5, 'k', account_id, day, 'after', at FROM evidence LIMIT 1
         RETURNING id`,
      )
      const last = Math.max(...(was.evidence as Array<{ id: number }>).map((r) => r.id))
      assert.ok(Number(next?.id) > last)
    } finally {
      await rm(dir, { recursive: true, force: true })
      await target.drop()
      await w.close()
    }
  })
})
