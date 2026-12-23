// Spec rsc-brain-search-at-scale «Orden sin extensiones»: a search in a large brain does not read every row with a common
// word, and what it answers is, all the same, what ranking every row would answer.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import type { Ctx } from '../../src/domain/context.ts'
import { embedRound } from '../../src/domain/meaning.ts'
import {
  cut,
  everything,
  type Forms,
  formsOf,
  needsSql,
  type Ranking,
  rankingOf,
  reaching,
  rowsAbout,
  scoreSql,
} from '../../src/domain/rarity.ts'
import { type Include, parseQuery, search } from '../../src/domain/search.ts'
import { searchWords } from '../../src/domain/search-words.ts'
import { corpusPage, otherSearches, SLICE } from '../fixtures/company-corpus.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

describe('the best result is never lost for the time it takes', { skip: skipPg, timeout: 600_000 }, () => {
  let w: World
  let eric: { id: string; key: string }

  // Every row that scores so much, or more, has what `reaching` says it needs: with the score of the best, of the tenth,
  // of the one in the middle and of the last. Answers how many rows it left out in all.
  const holds = async (r: Ranking, brain: string, what: string) => {
    const query = async (rest: (p: (v: unknown) => string) => string) => {
      const params: unknown[] = [brain]
      const p = (v: unknown) => `$${params.push(v)}`
      return w.db.query<{ id: string; s: number }>(
        `SELECT p.id, ${scoreSql('p.search', r, p)} AS s FROM pages p WHERE p.brain_id = $1 AND ${rest(p)} ORDER BY s DESC`,
        params,
      )
    }
    const all = await query((p) => needsSql('p.search', r, everything(r), undefined, p))
    let out = 0
    for (const at of new Set([0, 9, all.length >> 1, all.length - 1])) {
      const need = all[at]?.s
      if (need === undefined) continue
      const read = reaching(r, need)
      assert.ok(read, `${what}: some row scores ${need}`)
      const has = new Set((await query((p) => needsSql('p.search', r, read, undefined, p))).map((x) => x.id))
      const lost = all.filter((x) => x.s >= need && !has.has(x.id))
      assert.deepEqual(lost, [], `${what}: with ${need}, needs ${JSON.stringify(read)}`)
      out += all.length - has.size
    }
    return out
  }

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    for (const slug of ['many', 'company', 'lift'])
      await w.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'Many pages.' })
  })
  after(async () => w.close())

  it('a page with all the common words in its title goes before those with only the rare one', async () => {
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || x.address, b.id, x.address, 'topic', x.title, '', x.body, $1, $1 FROM brains b,
         (SELECT 'c/' || i AS address, 'Document ' || i AS title,
                 CASE WHEN i <= 11000 THEN 'contract supplier payment deadline' ELSE 'note' END AS body FROM generate_series(1, 40000) i
          UNION ALL SELECT 'z/' || i, 'Minutes ' || i, 'somebody said please at the door' FROM generate_series(1, 30) i
          UNION ALL SELECT 'best', 'Contract supplier payment deadline', 'sixty days') x WHERE b.slug = 'many'`,
      [w.now],
    )
    for (const q of ['contract supplier payment deadline', 'contract supplier payment deadline please']) {
      const r = await w.call(eric.key, 'GET', `/v1/search?brains=many&q=${encodeURIComponent(q)}`)
      assert.equal((r.body.items as { address: string }[])[0]?.address, 'best', q)
    }
  })

  it('whatever is read first, the answer is the one of reading everything', async () => {
    const pages = Array.from({ length: SLICE }, (_, i) => corpusPage(i))
    // One page in nine is no longer in force, and one in five is a note of the journal too.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_' || md5(j->>'address'), b.id, j->>'address', j->>'type', j->>'title', j->>'summary', j->>'body',
              CASE i % 9 WHEN 0 THEN 'stale' ELSE 'current' END, x.at, x.at
         FROM brains b, jsonb_array_elements($1::jsonb) WITH ORDINALITY y(j, i),
              LATERAL (SELECT $2::timestamptz - ((j->>'age') || ' minutes')::interval AS at) x WHERE b.slug = 'company'`,
      [JSON.stringify(pages), w.now],
    )
    const saved = await w.call(eric.key, 'POST', '/v1/brains/company/entries', {
      type: 'fact',
      title: 'First',
      content: 'First.',
    })
    assert.equal(saved.status, 201, saved.text)
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, created_at, updated_at)
       SELECT 'ent_' || md5(p.address), p.brain_id, s.id, 'fact', p.address, p.title, left(p.body, 600), s.account_id,
              p.address, p.updated_at, p.updated_at
         FROM pages p, sessions s WHERE s.brain_id = p.brain_id AND hashtext(p.address) % 5 = 0`,
    )
    await w.db.query('ANALYZE')
    // Words the pages share, from one to twelve of them, by chance but always the same: the searches the shortcut is for.
    let seed = 7
    const next = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * n)
    }
    const wordAt = () => {
      const p = pages[next(pages.length)]
      const ws = (next(3) ? p?.body : p?.title)?.split(/\s+/) ?? []
      return ws[next(ws.length)] ?? ''
    }
    const asked = [
      ...Array.from({ length: 160 }, () => Array.from({ length: 1 + next(12) }, wordAt).join(' ')),
      ...otherSearches()
        .slice(0, 60)
        .map((s) => s.q),
    ].map((q) => q.replace(/"/g, ' '))
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const was = cut.rows
    const answer = async (rows: number, q: string, i: number) => {
      cut.rows = rows
      const f = await search(ctx, {
        q,
        brains: ['company'],
        limit: [1, 5, 10, 1][i % 4] ?? 1,
        offset: i % 7 ? 0 : 10,
        include: (i % 2 ? [] : ['stale']) as Include[],
      })
      return { items: f.items.map((h) => h.id), next: f.next, leftOut: f.leftOut }
    }
    try {
      for (const [i, q] of asked.entries())
        assert.deepEqual(await answer(i % 3 ? 1 : 100, q, i), await answer(Number.POSITIVE_INFINITY, q, i), q)
    } finally {
      cut.rows = was
    }
  })

  it('nor a page in force that goes before a stale one that scores a little more', async () => {
    // «zinc» in three stale pages; each other word, a little less rare, in pages in force: titles that say nothing else.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_' || md5('lift' || x.address), b.id, x.address, 'topic', x.title, '', 'x', x.status, $1, $1 FROM brains b,
         (SELECT 'z/' || i AS address, repeat('zinc ', 20) AS title, 'stale' AS status FROM generate_series(1, 3) i
          UNION ALL SELECT 'w/' || n || '/' || i, repeat('xq' || chr(96 + n) || 'k ', 20), 'current'
            FROM generate_series(4, 26) n, generate_series(1, n) i
          UNION ALL SELECT 'other/' || i, 'Other', 'current' FROM generate_series(1, 2000) i) x WHERE b.slug = 'lift'`,
      [w.now],
    )
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const was = cut.rows
    const best = async (rows: number, n: number) => {
      cut.rows = rows
      const f = await search(ctx, {
        q: `zinc xq${String.fromCharCode(96 + n)}k`,
        brains: ['lift'],
        limit: 1,
        include: ['stale'],
      })
      return f.items[0]?.state
    }
    try {
      const all: (string | undefined)[] = []
      for (let n = 4; n <= 26; n++) {
        all.push(await best(Number.POSITIVE_INFINITY, n))
        assert.equal(await best(1, n), all.at(-1), String(n))
      }
      assert.deepEqual([all[0], all.at(-1)], ['current', 'stale'])
    } finally {
      cut.rows = was
    }
  })

  it('every row that scores enough has what it is said to need', async () => {
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'company'"))?.id)
    let out = 0
    for (const [i, s] of otherSearches('bound').slice(0, 60).entries()) {
      // One, two or three words, and all of them.
      const words = searchWords(s.q).slice(0, i % 4 || undefined)
      const r = (await rankingOf(w.db, ['pages'], [brain], words, words.join(' '))).get('pages')
      assert.ok(r)
      out += await holds(r, brain, words.join(' '))
    }
    assert.ok(out > 1000, `it left out ${out} rows`)
  })

  it('nor with a number and its word, which count together, however many there are', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'articles', purpose: 'Articles.' })
    const run = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => `Article ${from + i}`).join(' ')
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5('art' || x.a), b.id, x.a, 'topic', x.t, '', x.t || '. ' || x.t, $1, $1 FROM brains b,
         (SELECT 'a/' || i AS a, 'Article ' || i AS t FROM generate_series(1, 300) i
          UNION ALL SELECT 'many', $2) x WHERE b.slug = 'articles'`,
      [w.now, run(10, 12)],
    )
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'articles'"))?.id)
    for (const q of ['article 12', '12 13', 'sala 12', 'article 12 article 13', run(10, 4), run(10, 12)]) {
      const r = (await rankingOf(w.db, ['pages'], [brain], searchWords(q), q)).get('pages')
      assert.ok(r)
      assert.ok(r.pairs.length > 0 && r.pairs.length <= 5, q)
      await holds(r, brain, q)
    }
  })

  it('nor with search by meaning on, for what is only found by words', async () => {
    const test = fakeProvider('test', 'fake-1')
    const m = await world({ meaning: { test } })
    const was = cut.rows
    try {
      const ada = await m.person('Ada', { isAdmin: true })
      await m.call(ada.key, 'POST', '/v1/brains', { slug: 'close', purpose: 'Meaning.' })
      const web = await m.web(ada.id)
      const made = await m.callWeb(web, 'POST', '/v1/brains/close/wiki/changes', {
        op: 'create',
        address: 'retention',
        type: 'topic',
        title: 'Retention',
        summary: '',
        body: 'How viewers stay to the end of a video.',
      })
      assert.ok(made.status < 300, made.text)
      assert.equal(
        (await m.callWeb(web, 'PUT', '/v1/admin/meaning', { provider: 'test', accept: true })).status,
        200,
      )
      for (let i = 0; i < 3; i++) await embedRound(m.db, { test }, m.clock)
      await m.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
         SELECT 'pg_' || x.a, b.id, x.a, 'topic', x.t, '', 'note', $1, $1 FROM brains b,
           (SELECT 'c/' || i AS a, (ARRAY['Contract', 'Supplier', 'Payment', 'Deadline'])[1 + i % 4] || ' ' || i AS t
              FROM generate_series(1, 800) i
            UNION ALL SELECT 'z/' || i, 'Drop ' || i FROM generate_series(1, 120) i
            UNION ALL SELECT 'best', 'Contract supplier payment deadline') x WHERE b.slug = 'close'`,
        [m.now],
      )
      const ask = async (rows: number) => {
        cut.rows = rows
        const q = 'contract supplier payment deadline audience drop'
        const r = await m.call(ada.key, 'GET', `/v1/search?brains=close&limit=5&q=${encodeURIComponent(q)}`)
        assert.equal(r.body.meaning, 'on')
        return (r.body.items as { address: string }[]).map((h) => h.address)
      }
      const all = await ask(Number.POSITIVE_INFINITY)
      assert.ok(all.includes('best') && all.includes('retention'), all.join())
      assert.deepEqual(await ask(1), all)
      // Stale, and with none of the words, while those that have them score all that their words can give.
      await m.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
         SELECT 'pg_zinc' || i, b.id, 'zinc/' || i, 'topic', repeat('zinc ', 20), '', 'x', $1, $1
           FROM brains b, generate_series(1, 12) i WHERE b.slug = 'close'`,
        [m.now],
      )
      await m.db.query("UPDATE pages SET status = 'stale' WHERE address = 'retention'")
      const r = await m.call(ada.key, 'GET', '/v1/search?brains=close&limit=5&q=zinc%20audience')
      const { best } = (r.body.leftOut ?? { best: [] }) as { best: { address: string }[] }
      assert.deepEqual(
        best.map((h) => h.address),
        ['retention'],
        r.text,
      )
    } finally {
      cut.rows = was
      await m.close()
    }
  })

  it('nor for what is not a search: the start context of a task, and the pack to compile', async () => {
    const was = cut.rows
    const about = (rows: number, q: string) => {
      cut.rows = rows
      return rowsAbout(w.db, 'pages', brain, q, { where: "p.status = 'current'", params: [], limit: 5 })
    }
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'company'"))?.id)
    try {
      for (const s of otherSearches().slice(60, 120))
        assert.deepEqual(await about(1, s.q), await about(Number.POSITIVE_INFINITY, s.q), s.q)
    } finally {
      cut.rows = was
    }
  })

  it('a word is asked for as the database reads it', async () => {
    const words = [
      'sanción',
      'sanciones',
      '30',
      '30a',
      '7',
      '18/2026',
      'v0.9.0',
      '-20',
      "d'aigua",
      'covid19',
      'l·l',
      '!!',
    ]
    const forms = await formsOf(w.db, words)
    const rows = await w.db.query(
      `SELECT w, brain_word(w)::text AS any, brain_word(w, false)::text AS exact, brain_other(w)::text AS other,
              brain_any('{}', ARRAY[w])::text AS top FROM unnest($1::text[]) w`,
      [words],
    )
    // The same forms, in whatever order.
    const sorted = (q: unknown) => (q === null ? null : String(q).split(' | ').sort())
    for (const { w: word, ...is } of rows)
      for (const [which, q] of Object.entries(is))
        assert.deepEqual(
          sorted(forms.get(String(word))?.[which as keyof Forms] ?? null),
          sorted(q),
          `${word}: ${which}`,
        )
    assert.ok(rows.some((x) => x.other !== null) && rows.some((x) => x.any === null))
  })

  it('a large brain is not read whole: only what may go among the results', async () => {
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const many = String((await w.db.one("SELECT id FROM brains WHERE slug = 'many'"))?.id)
    // Every page says one of these, and 11 000 say the four.
    const q = 'contract supplier payment deadline note'
    const read = (of: (db: Db) => Promise<unknown>) =>
      w.db.tx(async (db) => {
        const n = async () =>
          Number(
            (
              await db.one(
                "SELECT seq_tup_read + idx_tup_fetch AS n FROM pg_stat_xact_user_tables WHERE relname = 'pages'",
              )
            )?.n,
          )
        const was = await n()
        await of(db)
        return (await n()) - was
      })
    const counting = await read((db) => rankingOf(db, ['pages'], [many], searchWords(q), q))
    const all = await read((db) => search({ ...ctx, db }, { q, brains: ['many'] }))
    assert.ok(all - counting < 2000, `${all - counting} pages read, besides counting`)
  })

  it('a search of many words is ranked by the rarest; the others still find', async () => {
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'company'"))?.id)
    const text = Array.from({ length: 40 }, (_, i) => String(i + 1)).join(' ')
    const r = (await rankingOf(w.db, ['pages'], [brain], searchWords(text), text)).get('pages')
    assert.ok(r)
    const scored = r.words.filter((x) => x.weight > 0)
    assert.deepEqual([r.words.length, scored.length, r.pairs.length], [40, 24, 5])
    const n = (word: string) => r.rows.get(word)?.top ?? 0
    const least = Math.max(...scored.map((x) => n(x.word)))
    assert.ok(r.words.filter((x) => x.weight === 0).every((x) => n(x.word) >= least))
    // What only has a word that does not count is found all the same.
    const [plain] = r.words.filter((x) => x.weight === 0)
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'few', purpose: 'Two notes.' })
    for (const [title, content] of [
      ['Alone', `Only ${plain?.word}.`],
      ['Nothing', 'Here.'],
    ])
      await w.call(eric.key, 'POST', '/v1/brains/few/entries', { type: 'fact', title, content })
    const got = await w.call(eric.key, 'GET', `/v1/search?brains=few&q=${encodeURIComponent(text)}`)
    assert.deepEqual(
      (got.body.items as { title: string }[]).map((h) => h.title),
      ['Alone'],
    )
  })

  it('a phrase said many times is one phrase', async () => {
    const q = parseQuery('"a" "A" "à." "a b" "a, b" -"c" -"C" -d -D '.repeat(30))
    assert.deepEqual([q.phrases.length, q.excludedPhrases.length], [2, 1])
    const many = Array.from({ length: 200 }, (_, i) => `"p${i}"`).join(' ')
    // All of them have to be there; a few are enough to rank what has them.
    assert.equal(parseQuery(many).phrases.length, 200)
    const r = (await rankingOf(w.db, ['pages'], [], [], '', parseQuery(many).phrases)).get('pages')
    assert.equal(r?.phrases.length, 5)
  })
})
