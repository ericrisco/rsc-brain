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
  inBrains,
  needsSql,
  type Ranking,
  rankingOf,
  reaching,
  rowsAbout,
  scoreSql,
  textIndexOnly,
} from '../../src/domain/rarity.ts'
import { type Include, parseQuery, search } from '../../src/domain/search.ts'
import { searchWords } from '../../src/domain/search-words.ts'
import { corpusPage, otherSearches, SLICE } from '../fixtures/company-corpus.ts'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

describe('the best result is never lost for the time it takes', { skip: skipPg, timeout: 2_400_000 }, () => {
  let w: World
  let eric: { id: string; key: string }

  // Every row that scores so much, or more, has what `reaching` says it needs: with the score of the best, of the tenth,
  // of the one in the middle, of the last and of some more. Answers how many rows it left out in all.
  const holds = async (r: Ranking, brain: string, what: string, table: 'pages' | 'entries' = 'pages') => {
    const query = async (rest: (p: (v: unknown) => string) => string) => {
      const params: unknown[] = [brain]
      const p = (v: unknown) => `$${params.push(v)}`
      return w.db.query<{ id: string; s: number }>(
        `SELECT p.id, ${scoreSql('p.search', r, p)} AS s FROM ${table} p WHERE p.brain_id = $1 AND ${rest(p)} ORDER BY s DESC`,
        params,
      )
    }
    const all = await query((p) => needsSql('p.search', r, everything(r), undefined, p))
    let out = 0
    for (const at of new Set([0, 3, 9, 25, all.length >> 1, all.length - 1])) {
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
      // Not asked for, the stale ones are said to be left out where one of them would have gone first, and only there.
      for (const rows of [1, Number.POSITIVE_INFINITY])
        for (let n = 4; n <= 26; n++) {
          cut.rows = rows
          const q = `zinc xq${String.fromCharCode(96 + n)}k`
          const f = await search(ctx, { q, brains: ['lift'], limit: 1 })
          assert.equal(f.leftOut?.count ?? 0, n < 9 ? 0 : 1, `${q}, ${rows}`)
        }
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

  it('nor of the same word twice, with its accent and without it', async () => {
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'lift'"))?.id)
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5('twice' || x.a), $2, x.a, 'topic', x.t, '', x.b, $1, $1 FROM
         (SELECT 'twice/' || i AS a, CASE WHEN i <= 5 THEN 'Sanción' ELSE 'Note' END AS t,
                 CASE WHEN i <= 5 THEN 'x' WHEN i % 2 = 0 THEN 'fence gate' ELSE 'sanción' END AS b FROM generate_series(1, 60) i) x`,
      [w.now, brain],
    )
    for (const words of [
      ['sanción', 'sancion', 'fence', 'gate'],
      ['sanción', 'sancion', 'sanciòn', 'fence'],
    ]) {
      const r = (await rankingOf(w.db, ['pages'], [brain], words, words.join(' '))).get('pages')
      assert.ok(r)
      await holds(r, brain, words.join(' '))
    }
  })

  it('nor of a number and its word that are only in the text, nor of one whose number adds nothing by itself', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'below', purpose: 'Numbers in the text.' })
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'below'"))?.id)
    const rare = Array.from({ length: 26 }, (_, i) => `rare${String.fromCharCode(97 + i)}x`)
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5('below' || i), $2, 'b/' || i, 'topic', 'Note', '',
              CASE WHEN i <= 4 THEN 'chapter 77' WHEN i <= 6 THEN repeat('chapter 77 chapter 78 ', 30) WHEN i <= 40 THEN 'chapter one, and 77' WHEN i <= 66 THEN ($3::text[])[i - 40] ELSE 'x' END,
              $1, $1 FROM generate_series(1, 300) i`,
      [w.now, brain, rare],
    )
    // With so many rarer words, neither «chapter» nor 77 adds to the score by itself: only the two together.
    for (const q of ['chapter 77', 'chapter 77 chapter 78 chapter', `chapter 77 ${rare.join(' ')}`]) {
      const r = (await rankingOf(w.db, ['pages'], [brain], searchWords(q), q)).get('pages')
      assert.ok(r)
      assert.equal(r.words.find((x) => x.word === '77')?.top === 0, q.includes('rare'), q)
      assert.ok(r.pairs.some((x) => x.weight > 0))
      await holds(r, brain, q)
    }
  })

  it('nor a newer page that is about as relevant, nor what is left out for its state', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'even', purpose: 'About as relevant.' })
    // Two words about as rare, the pages of the second newer; and stale pages with the second and a commoner one, which
    // score a little more than what goes last.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_' || md5('even' || x.a), b.id, x.a, 'topic', x.t, '', 'x', x.s, x.at, x.at FROM brains b,
         (SELECT 'o/' || n || '/' || i AS a, 'xo' || chr(96 + n) || 'k' AS t, 'current' AS s, $1::timestamptz AS at
            FROM generate_series(1, 20) n, generate_series(1, 20 + n) i
          UNION ALL SELECT 'n/' || n || '/' || i, 'xn' || chr(96 + n) || 'k', 'current', $1::timestamptz + interval '1 day'
            FROM generate_series(1, 20) n, generate_series(1, 18 + n) i
          UNION ALL SELECT 's/' || n || '/' || i, 'xn' || chr(96 + n) || 'k xs' || chr(96 + n) || 'k', 'stale', $1::timestamptz
            FROM generate_series(1, 20) n, generate_series(1, 3) i
          UNION ALL SELECT 'c/' || n || '/' || i, 'xs' || chr(96 + n) || 'k', 'current', $1::timestamptz
            FROM generate_series(1, 20) n, generate_series(1, 100 + 5 * n) i) x WHERE b.slug = 'even'`,
      [w.now],
    )
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const was = cut.rows
    const ask = async (rows: number, q: string) => {
      cut.rows = rows
      const f = await search(ctx, { q, brains: ['even'], limit: 5 })
      return { items: f.items.map((h) => h.id), titles: f.items.map((h) => h.title), leftOut: f.leftOut }
    }
    try {
      let newer = 0
      let left = 0
      for (let n = 1; n <= 20; n++) {
        const c = String.fromCharCode(96 + n)
        const q = `xo${c}k xn${c}k xs${c}k`
        const all = await ask(Number.POSITIVE_INFINITY, q)
        assert.deepEqual(await ask(1, q), all, q)
        if (all.titles[0] === `xn${c}k`) newer += 1
        // Of the three stale ones, all go before what is last here.
        assert.equal(all.leftOut?.count, 3, q)
        left += 1
      }
      assert.ok(newer > 3 && left > 3, `${newer} with a newer page first, ${left} that leave something out`)
    } finally {
      cut.rows = was
    }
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

  it('nor the place of what is found both by words and by meaning, nor what is left out then', async () => {
    const test = fakeProvider('test', 'fake-1')
    const m = await world({ meaning: { test } })
    const was = cut.rows
    try {
      const ada = await m.person('Ada', { isAdmin: true })
      await m.call(ada.key, 'POST', '/v1/brains', { slug: 'close', purpose: 'Meaning.' })
      const on = await m.callWeb(await m.web(ada.id), 'PUT', '/v1/admin/meaning', {
        provider: 'test',
        accept: true,
      })
      assert.equal(on.status, 200)
      // Pages about viewers, close in meaning to «audience», with none, one or two of the words, among many with the words.
      await m.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
         SELECT 'pg_' || replace(x.a, '/', '_'), b.id, x.a, 'topic', x.t, '', x.b, x.s, $1::timestamptz - make_interval(mins => x.i), $1::timestamptz - make_interval(mins => x.i)
           FROM brains b, (SELECT 'inv/' || i AS a, 'Invoice' AS t, 'rules' AS b, CASE WHEN i % 9 = 0 THEN 'stale' ELSE 'current' END AS s, i FROM generate_series(1, 210) i
            UNION ALL SELECT 'sup/' || i, 'Supplier', 'rules', CASE WHEN i % 7 = 0 THEN 'stale' ELSE 'current' END, i FROM generate_series(1, 230) i
            UNION ALL SELECT 'other/' || i, 'Note', 'nothing here', 'current', i FROM generate_series(1, 300) i
            UNION ALL SELECT 'v/' || i, (ARRAY['How long people wait', 'Note', 'Invoice of a supplier', 'Supplier'])[1 + i % 4],
                             (ARRAY['viewers. Said by the supplier', 'viewers viewers logo', 'viewers logo', 'viewers and an invoice'])[1 + i % 4],
                             CASE WHEN i % 5 = 0 THEN 'stale' ELSE 'current' END, i FROM generate_series(1, 24) i) x WHERE b.slug = 'close'`,
        [m.now],
      )
      for (let i = 0; i < 40; i++) await embedRound(m.db, { test }, m.clock)
      const ask = async (rows: number, q: string, limit: number) => {
        cut.rows = rows
        const r = await m.call(
          ada.key,
          'GET',
          `/v1/search?brains=close&limit=${limit}&q=${encodeURIComponent(q)}`,
        )
        assert.equal(r.body.meaning, 'on', r.text)
        return {
          items: (r.body.items as { id: string }[]).map((h) => h.id),
          next: r.body.next,
          leftOut: r.body.leftOut,
        }
      }
      let left = 0
      for (const q of [
        'invoice supplier audience',
        'supplier audience',
        'audience invoice rules',
        'note audience supplier',
      ])
        for (const limit of [1, 5, 10, 30]) {
          const all = await ask(Number.POSITIVE_INFINITY, q, limit)
          if (all.leftOut) left += 1
          for (const rows of [1, 200, 260])
            assert.deepEqual(await ask(rows, q, limit), all, `${q}, ${limit}, ${rows}`)
        }
      assert.ok(left > 3, `${left} leave something out`)
    } finally {
      cut.rows = was
      await m.close()
    }
  })

  it('with meaning, of pages that say the same those in force go first, and the others are said to be left out', async () => {
    const test = fakeProvider('test', 'fake-1')
    const m = await world({ meaning: { test } })
    const was = cut.rows
    try {
      const ada = await m.person('Ada', { isAdmin: true })
      await m.call(ada.key, 'POST', '/v1/brains', { slug: 'same', purpose: 'Meaning.' })
      const on = await m.callWeb(await m.web(ada.id), 'PUT', '/v1/admin/meaning', {
        provider: 'test',
        accept: true,
      })
      assert.equal(on.status, 200)
      // Three in force and two stale ones, newer, with the same text; and three hundred about something else.
      await m.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
         SELECT 'pg_same' || i, b.id, 's/' || i, 'topic', CASE WHEN i <= 5 THEN 'Invoice' ELSE 'Note' END, '',
                CASE WHEN i <= 5 THEN 'viewers' ELSE 'nothing here' END, CASE WHEN i IN (4, 5) THEN 'stale' ELSE 'current' END,
                $1::timestamptz + make_interval(mins => i), $1::timestamptz + make_interval(mins => i)
           FROM brains b, generate_series(1, 305) i WHERE b.slug = 'same'`,
        [m.now],
      )
      for (let i = 0; i < 20; i++) await embedRound(m.db, { test }, m.clock)
      const ask = async (rest: string) => {
        const r = await m.call(ada.key, 'GET', `/v1/search?brains=same&limit=5&q=invoice%20audience${rest}`)
        assert.equal(r.body.meaning, 'on', r.text)
        const items = (r.body.items as { address: string }[]).map((h) => h.address)
        const left = r.body.leftOut as { count: number; best: { address: string }[] } | undefined
        return { items: items.slice(0, 5), left: left && [left.count, ...left.best.map((h) => h.address)] }
      }
      for (const rows of [1, 200, Number.POSITIVE_INFINITY]) {
        cut.rows = rows
        const stale = await ask('&include=stale')
        assert.deepEqual(stale.items, ['s/3', 's/2', 's/1', 's/5', 's/4'], String(rows))
        const is = await ask('')
        assert.deepEqual(is.items.slice(0, 3), ['s/3', 's/2', 's/1'], String(rows))
        assert.deepEqual(is.left, [2, 's/5', 's/4'], String(rows))
      }
    } finally {
      cut.rows = was
      await m.close()
    }
  })

  it('nor what is left out for its state of a search that is only a phrase', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'phrase', purpose: 'Phrases.' })
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_phrase' || i, b.id, 'p/' || i, 'topic', CASE WHEN i = 1 THEN 'Payment deadline' ELSE 'Note' END, '',
              CASE WHEN i BETWEEN 2 AND 16 THEN 'the payment deadline' ELSE 'a note' END, CASE WHEN i = 1 THEN 'stale' ELSE 'current' END,
              $1, $1 FROM brains b, generate_series(1, 60) i WHERE b.slug = 'phrase'`,
      [w.now],
    )
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    for (const q of ['"payment deadline"', '"payment deadline" note'])
      for (const limit of [5, 10, 20]) {
        const f = await search(ctx, { q, brains: ['phrase'], limit })
        assert.equal(f.items.length, Math.min(limit, 15), `${q}, ${limit}`)
        assert.deepEqual(
          f.leftOut?.best.map((h) => h.address),
          ['p/1'],
          `${q}, ${limit}`,
        )
      }
  })

  it('nor a newer page whose words, of so many, add nothing', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'nought', purpose: 'Words that add nothing.' })
    const rare = Array.from({ length: 24 }, (_, i) => `rare${String.fromCharCode(97 + i)}qx`).join(' ')
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_nought' || i, b.id, 'n/' || i, 'topic', 'Note', '',
              CASE WHEN i <= 3 THEN $2 WHEN i <= 303 THEN 'alphaword' WHEN i <= 613 THEN 'betaword' ELSE 'x' END,
              $1, $1::timestamptz + make_interval(mins => i) FROM brains b, generate_series(1, 1600) i WHERE b.slug = 'nought'`,
      [w.now, rare],
    )
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const was = cut.rows
    try {
      for (const rows of [1, 200, Number.POSITIVE_INFINITY]) {
        cut.rows = rows
        const f = await search(ctx, { q: `${rare} alphaword betaword`, brains: ['nought'], limit: 5 })
        const got = f.items.map((h) => h.address)
        assert.deepEqual(got, ['n/3', 'n/2', 'n/1', 'n/613', 'n/612'], String(rows))
      }
    } finally {
      cut.rows = was
    }
  })

  it('nor what is in one title only, in pages and in entries; nor a word said many times in a summary', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'single', purpose: 'One title.' })
    const session = await w.call(eric.key, 'POST', '/v1/brains/single/sessions', { purpose: 'x' })
    assert.equal(session.status, 201, session.text)
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'single'"))?.id)
    const words = ['alder', 'birch', 'cedar', 'larch', 'maple', 'poplar']
    // Six words, each in a hundred texts, and all of them in one title, and in no address, which counts as a title does;
    // and twelve titles with a rarer one.
    const rows = `(SELECT 'best' AS a, $3 AS t, 'x' AS b UNION ALL SELECT 'r/' || i, 'Rhodium', 'x' FROM generate_series(1, 12) i
            UNION ALL SELECT 'n' || n || '/' || i, 'Note', x FROM unnest($4::text[]) WITH ORDINALITY w(x, n), generate_series(1, 100) i) x`
    const values = [w.now, brain, words.join(' '), words]
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_single_' || x.a, $2, x.a, 'topic', x.t, '', x.b, $1, $1 FROM ${rows}`,
      values,
    )
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, created_at, updated_at)
       SELECT 'ent_single_' || x.a, $2, s.id, 'fact', x.a, x.t, x.b, s.account_id, x.a, $1, $1 FROM sessions s, ${rows} WHERE s.brain_id = $2`,
      values,
    )
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const q = `rhodium ${words.join(' ')}`
    const was = cut.rows
    try {
      for (const rows of [1, Number.POSITIVE_INFINITY]) {
        cut.rows = rows
        for (const kind of ['pages', 'entries'] as const) {
          const f = await search(ctx, { q, brains: ['single'], in: kind, limit: 1 })
          assert.match(String(f.items[0]?.id), /_best$/, `${kind}, ${rows}`)
          const x = kind === 'pages' ? "p.status = 'current'" : "e.state = 'active'"
          const got = await rowsAbout(w.db, kind, brain, q, { where: x, params: [], limit: 2 })
          assert.match(String(got[0]), /_best$/, `${kind} about it, ${rows}`)
        }
      }
    } finally {
      cut.rows = was
    }
    // The most a word gives below the top.
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_single_z' || i, $2, 'z/' || i, 'topic', 'Other', repeat('zinc ', 55), 'zinc', $1, $1 FROM generate_series(1, 5) i`,
      [w.now, brain],
    )
    for (const kind of ['pages', 'entries'] as const) {
      const r = (await rankingOf(w.db, [kind], [brain], searchWords(q), q)).get(kind)
      assert.ok(r)
      await holds(r, brain, `${q}, ${kind}`, kind)
    }
    const r = (await rankingOf(w.db, ['pages'], [brain], ['zinc'], 'zinc')).get('pages')
    assert.ok(r)
    await holds(r, brain, 'zinc')
  })

  it('nor what is left out for its state, when what was superseded is asked for', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'depth', purpose: 'Superseded.' })
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_depth_' || x.a, b.id, x.a, 'topic', x.t, x.s, x.b, x.st, $1, $1 FROM brains b,
         (VALUES ('c1', 'Note', '', 'once zinc', 'current'), ('c2', 'Note', '', 'once zinc', 'current'), ('new', 'Else', '', 'x', 'current'),
                 ('old', 'Zinc zinc zinc', '', 'zinc', 'superseded'), ('stale', 'Note', repeat('zinc ', 20), 'other', 'stale')) x(a, t, s, b, st)
        WHERE b.slug = 'depth'`,
      [w.now],
    )
    await w.db.query("UPDATE pages SET superseded_by = 'pg_depth_new' WHERE id = 'pg_depth_old'")
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const f = await search(ctx, { q: 'zinc', brains: ['depth'], limit: 2, include: ['superseded'] })
    assert.deepEqual(
      f.leftOut?.best.map((x) => x.address),
      ['stale'],
    )
  })

  it('nothing is there twice, though the text index gives again what it was told to leave out', async () => {
    // It does while it takes in what was just saved: here, always.
    const again = (db: Db): Db => ({
      ...db,
      query: (sql, params) =>
        db.query(
          sql,
          params?.map((x) => (typeof x === 'string' ? x.replace(/^\((.*)\) & !\([^&]*\)$/s, '$1') : x)),
        ),
      tx: (fn) => db.tx((t) => fn(again(t))),
    })
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'company'"))?.id)
    const about = { where: "p.status = 'current'", params: [], limit: 5 }
    let twice = 0
    for (const { q } of otherSearches().slice(0, 40)) {
      const ask = (db: Db) => search({ ...ctx, db }, { q, brains: ['company'], limit: 10 })
      const [is, was] = [await ask(again(w.db)), await ask(w.db)]
      assert.deepEqual([is.items, is.next, is.leftOut], [was.items, was.next, was.leftOut], q)
      const pages = await rowsAbout(again(w.db), 'pages', brain, q, about)
      assert.deepEqual(pages, await rowsAbout(w.db, 'pages', brain, q, about), q)
      twice += 1
    }
    assert.ok(twice > 0)
  })

  it('nor for what is not a search: the start context of a task, and the pack to compile', async () => {
    const was = cut.rows
    const about = (rows: number, q: string) => {
      cut.rows = rows
      return rowsAbout(w.db, 'pages', brain, q, { where: "p.status = 'current'", params: [], limit: 5 })
    }
    const brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'company'"))?.id)
    try {
      let some = 0
      for (const s of otherSearches().slice(60, 120)) {
        const all = await about(Number.POSITIVE_INFINITY, s.q)
        assert.deepEqual(await about(1, s.q), all, s.q)
        some += all.length
      }
      assert.ok(some > 100, `${some} found`)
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

  it('a word too long to be kept at the top is asked for all the same, and no word is remembered', async () => {
    // With its mark, one byte more than what a query takes.
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    for (const n of [681, 682, 683])
      assert.deepEqual((await search(ctx, { q: '日'.repeat(n), brains: ['company'] })).items, [], String(n))
    // Many searches at once, of more words than a server could remember, and one word in all of them.
    const one = (await search(ctx, { q: 'contract', brains: ['company'] })).items.map((h) => h.id)
    assert.ok(one.length > 0)
    const words = (i: number) => Array.from({ length: 39 }, (_, j) => `zq${i}x${j}`).join(' ')
    for (let i = 0; i < 140; i += 4)
      await Promise.all(
        [0, 1, 2, 3].map(async (k) => {
          const f = await search(ctx, { q: `contract ${words(i + k)}`, brains: ['company'] })
          assert.deepEqual(
            f.items.map((h) => h.id),
            one,
          )
        }),
      )
  })

  it('a large brain is not read whole: only what may go among the results', async () => {
    const ctx: Ctx = { db: w.db, clock: w.clock, tz: 'UTC', who: await principalOfKey(w, eric.key) }
    const many = String((await w.db.one("SELECT id FROM brains WHERE slug = 'many'"))?.id)
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_lantern' || i, $2, 'l/' || i, 'topic', 'Lantern', '', 'x', $1, $1 FROM generate_series(1, 300) i`,
      [w.now, many],
    )
    await w.db.query('ANALYZE pages')
    // Nearly every page says one of these, 11 000 say four, and the 300 with the rarest in their title go first.
    const q = 'contract supplier payment deadline note lantern'
    const read = (of: (db: Db) => Promise<unknown>) =>
      w.db.tx(async (db) => {
        // What several processes read is not counted here.
        await db.query("SELECT set_config('max_parallel_workers_per_gather', '0', true)")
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
    const counting = await read(async (db) => {
      await textIndexOnly(db)
      await rankingOf(db, ['pages'], [many], searchWords(q), q)
    })
    const all = await read((db) => search({ ...ctx, db }, { q, brains: ['many'] }))
    assert.ok(all - counting < 2000, `${all - counting} pages read, besides counting`)
    // Whatever the planner thinks here, the index of the brain cannot serve it; in a small brain it may.
    const r = (await rankingOf(w.db, ['pages'], [many], ['lantern'], 'lantern')).get('pages')
    assert.ok(r && r.size > 40_000)
    assert.equal(inBrains('p.brain_id = $1', r), '(p.brain_id = $1) IS TRUE')
    assert.equal(inBrains('p.brain_id = $1', { ...r, size: 100 }), 'p.brain_id = $1')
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
