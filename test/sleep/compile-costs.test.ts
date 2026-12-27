// What is given to compile (wiki/compile.ts), now that a Sleep gives it too (spec rsc-brain-sleep, S14, S16): the same as in
// v0.23.0, and the text of the entries that do not fit is not read from the database to be thrown away.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { waitsToCompile } from '../../src/domain/candidates.ts'
import { compilePack } from '../../src/domain/wiki/compile.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
import type { World } from '../helpers/world.ts'
import { type B, candidateKit } from '../memory/candidate-kit.ts'

const kit = candidateKit()

describe('what is given to compile reads what it gives', { skip: skipPg }, () => {
  let w: World
  let b: B
  before(async () => {
    w = await kit.start()
    b = await kit.brain()
    const used: string[] = []
    for (let i = 0; i < 6; i++)
      used.push(await kit.save(b, `Useful ${i}`, { content: 'u'.repeat(i === 0 ? 5000 : 700 * i) }))
    for (const id of used) await kit.uses(b, id, 4)
    // Two at the same moment, long and short ones, and letters that count as two for JavaScript and as one for PostgreSQL.
    const one = String(used[0])
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, state,
                            compiled, created_at, updated_at)
       SELECT 'ent_w' || lpad((301 - i)::text, 11, '0'), e.brain_id, e.session_id,
              CASE WHEN i % 10 = 0 THEN 'correction' WHEN i % 7 = 0 THEN 'summary' ELSE 'note' END, 'Waits ' || i,
              repeat('😀 so ', CASE WHEN i IN (1, 10) THEN 1000 ELSE (i * 37) % 400 END), e.author_id, e.credential_id, 'w' || i,
              CASE WHEN i % 11 = 0 THEN 'forgotten' ELSE 'active' END, i % 13 = 0,
              e.created_at + (i / 2) * interval '1 second', e.created_at
         FROM entries e CROSS JOIN generate_series(1, 300) i WHERE e.id = $1`,
      [one],
    )
  })
  after(async () => w?.close())

  const asCole = async (db = w.db) => ({
    db,
    clock: w.clock,
    tz: 'UTC',
    who: await principalOfKey(w, kit.cole.key),
  })

  // As v0.23.0 did it: everything that waits, with its text, and then as much of it as fits.
  const before023 = async (maxChars: number) => {
    const rows = (sql: string, p: unknown[]) =>
      w.db.query<{ id: string; title: string; content: string }>(sql, [b.id, ...p])
    const size = (e: { title: string; content: string }) => e.title.length + e.content.length + 200
    const candidates = await kit.candidates(b)
    const near = await rows(
      'SELECT * FROM entries WHERE brain_id = $1 AND id = ANY($2) ORDER BY array_position($2, id)',
      [candidates],
    )
    const rest = (
      await rows(
        `SELECT * FROM entries e WHERE brain_id = $1 AND type <> 'correction' AND NOT compiled
            AND ${waitsToCompile('e', 'ARRAY[$1]', '$2')} ORDER BY created_at, id`,
        [w.clock()],
      )
    ).filter((r) => !candidates.includes(r.id))
    const said = await rows(
      "SELECT * FROM entries WHERE brain_id = $1 AND state = 'active' AND NOT compiled AND type = 'correction' ORDER BY created_at, id",
      [],
    )
    let used = 0
    const take = (list: typeof rest, limit: number) => {
      const out: string[] = []
      for (const e of list) {
        if (out.length > 0 && used + size(e) > limit) break
        out.push(e.id)
        used += size(e)
      }
      return out
    }
    const corrections = take(said, Math.floor(maxChars / 2))
    const promoted = take(near, rest.length > 0 ? used + Math.floor((maxChars - used) / 2) : maxChars)
    const entries = [...promoted, ...take(rest, maxChars)]
    return {
      corrections,
      candidates: promoted,
      entries,
      remaining: candidates.length + rest.length - entries.length,
      remainingCandidates: candidates.length - promoted.length,
      remainingCorrections: said.length - corrections.length,
    }
  }

  it('S14: the same entries in the same order, and the same is said to be left, whatever the size', async () => {
    const seen = new Set<string>()
    assert.equal((await kit.candidates(b)).length, 6)
    for (const maxChars of [4000, 4100, 9000, 20_000, 60_000, 150_000, 400_000]) {
      const p = await compilePack(await asCole(), b.slug, { maxChars })
      const now = {
        corrections: p.corrections.map((e) => e.id),
        candidates: p.candidates,
        entries: p.entries.map((e) => e.id),
        remaining: p.remaining,
        remainingCandidates: p.remainingCandidates,
        remainingCorrections: p.remainingCorrections,
      }
      assert.deepEqual(now, await before023(maxChars), `${maxChars}`)
      seen.add(JSON.stringify([now.remaining, now.remainingCandidates, now.remainingCorrections]))
    }
    // The sizes tell apart: from almost nothing to everything.
    assert.ok(seen.size >= 5 && seen.has('[0,0,0]'), [...seen].join(' '))
  })

  it('S16: no more text leaves the database than fits, and one more of each list', async () => {
    let read = 0
    const db = {
      ...w.db,
      query: (async (sql: string, params?: unknown[]) => {
        const rows = await w.db.query<{ content?: string }>(sql, params)
        for (const r of rows) read += r.content?.length ?? 0
        return rows
      }) as typeof w.db.query,
    }
    const p = await compilePack(await asCole(db), b.slug, { maxChars: 4000 })
    assert.ok(p.remaining > 100)
    assert.ok(read < 3 * (4000 + 5000), `${read} characters read for a pack of 4000`)
  })
})
