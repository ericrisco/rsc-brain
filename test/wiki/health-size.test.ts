// Spec rsc-brain-health-for-agents, C5: with the 77,786 pages of a country's laws — long bodies, titles almost the same,
// links that lead nowhere, a journal that goes on about them — the health answers in under 2 seconds and in one answer.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Params } from '../../src/db/db.ts'
import { MAX_REPLY_CHARS } from '../../src/http/bounds.ts'
import { careSaving } from '../helpers/care.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const PAGES = 77_786
const LIMIT_MS = 2000

describe('the health of a very large wiki (C5)', { skip: skipPg }, () => {
  let w: World
  let key: string
  const path = '/v1/brains/laws/wiki/health'

  before(async () => {
    w = await world()
    const eric = await w.person('Eric')
    key = eric.key
    await w.call(key, 'POST', '/v1/brains', { slug: 'laws', purpose: 'Laws.' })
    // The words a search looks in are worked out for each page as it is written, which takes minutes here and has nothing
    // to do with the health.
    for (const r of await w.db.query(
      "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_name IN ('pages', 'entries') AND is_generated = 'ALWAYS'",
    ))
      await w.db.query(`ALTER TABLE ${r.t} ALTER COLUMN ${r.c} DROP EXPRESSION`)
    // A law every 40 pages and its articles, each linked to its law; one in 40 of the articles hangs from nothing.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, body, created_at, updated_at)
       SELECT 'l'||i, b.id, CASE WHEN i % 40 = 0 THEN 'l'||i ELSE 'l'||(i / 40 * 40)||'/art-'||(i % 40) END, 'topic',
              'Article '||(i % 40)||'. Modificació de la Llei '||(i / 40)||'/2013, del 9 de maig, sobre els requisits organitzatius de les entitats del sistema financer',
              CASE WHEN i % 350 = 0 THEN repeat('El text de la llei. ', 1100) ELSE 'El text de la llei.' END,
              $1::timestamptz - interval '200 days', $1::timestamptz - interval '200 days'
         FROM brains b CROSS JOIN generate_series(40, $2::int + 39) i WHERE b.slug = 'laws'`,
      [w.clock(), PAGES],
    )
    await w.db.query(`INSERT INTO page_addresses (brain_id, address, page_id, created_at)
      SELECT brain_id, address, id, created_at FROM pages`)
    await w.db.query(`INSERT INTO page_links (brain_id, from_page, kind, to_page)
      SELECT brain_id, id, 'part-of', 'l'||(substr(id, 2)::int / 40 * 40) FROM pages
       WHERE substr(id, 2)::int % 40 NOT IN (0, 7)`)
    await w.db.query(`INSERT INTO page_links (brain_id, from_page, kind, to_address)
      SELECT brain_id, id, 'mentions', 'nowhere/'||id FROM pages WHERE substr(id, 2)::int % 500 = 0`)
    const s = (
      await w.call(key, 'POST', '/v1/brains/laws/entries', { type: 'note', title: 'n', content: 'x' })
    ).body.receipt as { entryId: string }
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, state,
                            created_at, updated_at)
       SELECT 'ent_'||lpad(i::text, 12, '0'), e.brain_id, e.session_id, 'note', 'Note '||i,
              repeat('Sobre l’article i la seva reforma. ', 40)||' Vegeu l'||(i * 40)||'/art-3.', e.author_id, e.credential_id,
              'h'||i, 'active', e.created_at, e.created_at
         FROM entries e CROSS JOIN generate_series(1, 1500) i WHERE e.id = $1`,
      [s.entryId],
    )
    // Every page with its history, which is where a correction looks for the page that was at its address then.
    await w.db.query(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id,
                                   credential_id, created_at)
       SELECT p.id, 1, p.address, p.type, p.title, p.summary, p.body, '{}', p.status, 'direct', e.author_id, e.credential_id,
              p.created_at
         FROM pages p JOIN entries e ON e.id = $1`,
      [s.entryId],
    )
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, state, refs,
                            created_at, updated_at)
       SELECT 'ent_said'||i, e.brain_id, e.session_id, 'correction', 'Said '||i, 'It is so.', e.author_id, e.credential_id,
              'said'||i, 'active', ARRAY['page:l'||(i * 40)], e.created_at, e.created_at
         FROM entries e CROSS JOIN generate_series(1, 30) i WHERE e.id = $1`,
      [s.entryId],
    )
    await w.db.query('ANALYZE')
  })
  after(async () => w?.close())

  const timed = async (p: string, first: () => Promise<unknown> = async () => {}) => {
    // The best of three: the machine of the tests runs other things too.
    let best = Number.POSITIVE_INFINITY
    let r = await w.call(key, 'GET', p)
    for (let i = 0; i < 3; i += 1) {
      await first()
      const from = performance.now()
      r = await w.call(key, 'GET', p)
      best = Math.min(best, performance.now() - from)
    }
    assert.equal(r.status, 200, r.text.slice(0, 300))
    return { ms: best, body: r.body as Json, chars: r.text.length }
  }

  it('answers an agent, the web and whoever asks for everything, in time and in one answer', async (t) => {
    for (const q of ['?limit=20', '?limit=10', '', '?kind=orphans&offset=1000&limit=50']) {
      const r = await timed(path + q)
      t.diagnostic(`${q || 'no limit'}: ${Math.round(r.ms)} ms, ${r.chars} characters`)
      const c = r.body.counts as Record<string, number>
      assert.ok(r.chars <= MAX_REPLY_CHARS, `${q}: ${r.chars}`)
      assert.equal(r.body.cut, undefined)
      assert.ok(
        c.orphans && c.orphans > 1500 && c.long && c.long > 200 && c.broken && c.broken > 100,
        JSON.stringify(c),
      )
      assert.ok(c.stale && c.stale > 1400 && c.similarTitles && c.similarTitles >= 200, JSON.stringify(c))
      assert.ok(r.ms < LIMIT_MS, `${q}: ${r.ms} ms`)
    }
  })

  it('and the overview, the start of a session and the save that offers the care', async (t) => {
    for (const p of ['/v1/brains/laws/overview', '/v1/brains/laws/context']) {
      const r = await timed(p)
      t.diagnostic(`${p}: ${Math.round(r.ms)} ms`)
      assert.ok(r.ms < 2 * LIMIT_MS, `${p}: ${r.ms} ms`)
    }
    const unspent = () => w.db.query('UPDATE wiki_cleanup SET checked_at = NULL, checked_plain_at = NULL')
    const saving = async (offered: boolean) => {
      let best = Number.POSITIVE_INFINITY
      for (let i = 0; i < 3; i += 1) {
        await unspent()
        const from = performance.now()
        assert.equal(Boolean(await careSaving(w, key, 'laws')), offered)
        best = Math.min(best, performance.now() - from)
      }
      t.diagnostic(`a save, ${offered ? 'with' : 'without'} the offer: ${Math.round(best)} ms`)
      assert.ok(best < 2 * LIMIT_MS, `${best} ms`)
    }
    await saving(true)
    // An agent left it all for a person: the same is looked for again, and only something new is asked about.
    const { checkedAt } = (await w.call(key, 'GET', `${path}?limit=1`)).body
    const done = await w.call(key, 'POST', `${path}/done`, { note: 'Laws.', checkedAt })
    assert.ok((done.body.left as number) > 3000, done.text)
    await saving(false)
    // And looked for once a day: the rest of the saves do not pay for it (R8), nor does the start of a session, ever.
    // Counted, not timed: what the health asks the database, by the pages it sets aside.
    const { query } = w.db
    let looks = 0
    w.db.query = ((sql: string, params?: Params) => {
      if (sql.includes('held AS MATERIALIZED')) looks += 1
      return query(sql, params)
    }) as typeof query
    try {
      await careSaving(w, key, 'laws')
      await unspent()
      await w.call(key, 'GET', '/v1/brains/laws/context')
      assert.equal(looks, 0)
      await careSaving(w, key, 'laws')
      assert.ok(looks > 0, 'the count sees them')
    } finally {
      w.db.query = query
    }
  })
})
