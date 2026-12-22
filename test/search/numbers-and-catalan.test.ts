// Spec rsc-brain-search-at-scale, CA1–CA4: a number is found as it is written, Catalan is read like Spanish and English,
// and a rare word goes before a common one. What search did before (forms, phrases, exclusions) stays.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { numberPairs, searchWords } from '../../src/domain/search-words.ts'
import { CATALAN, ENGLISH, SPANISH } from '../fixtures/word-forms.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '')

describe('the words of a search', () => {
  it('keeps what has a figure, however short, and a number with signs whole and in parts', () => {
    assert.deepEqual(searchWords('article 12 de la Llei 18/2026'), [
      'article',
      '12',
      'llei',
      '18/2026',
      '18',
      '2026',
    ])
    assert.deepEqual(searchWords('7 bis'), ['7', 'bis'])
    assert.deepEqual(searchWords('INV-2026-014, v0.9.0.'), [
      'inv-2026-014',
      'inv',
      '2026',
      '014',
      'v0.9.0',
      'v0',
      '9',
      '0',
    ])
    // Signs without a figure only separate.
    assert.deepEqual(searchWords('style/intros drop-off'), ['style', 'intros', 'drop', 'off'])
  })

  it('leaves out the words that only join others, and the ones of a question, in the three languages', () => {
    assert.deepEqual(searchWords('quina és la política amb els proveïdors?'), ['política', 'proveïdors'])
    assert.deepEqual(searchWords('¿cuándo se pagan las facturas de los proveedores?'), [
      'pagan',
      'facturas',
      'proveedores',
    ])
    assert.deepEqual(searchWords('which voice narrates'), ['voice', 'narrates'])
  })

  it('a search with nothing else looks for them', () => {
    assert.deepEqual(searchWords('què és això'), ['què', 'és', 'això'])
    assert.deepEqual(searchWords('  '), [])
    assert.deepEqual(searchWords('!!!'), [])
  })

  it('pairs each number with the word next to it, and nothing across a sign or a joining word', () => {
    assert.deepEqual(numberPairs('article 12 de la llei 18/2026'), ['article 12', 'llei 18/2026'])
    assert.deepEqual(numberPairs('llei 18 2026'), ['llei 18', '18 2026'])
    assert.deepEqual(numberPairs('article 7 bis'), ['article 7', '7 bis'])
    assert.deepEqual(numberPairs('sala 3, taula'), ['sala 3'])
    assert.deepEqual(numberPairs('retention hooks'), [])
  })
})

describe('numbers, Catalan and rare words (CA1–CA4)', { skip: skipPg }, () => {
  let w: World
  let key: string
  let n = 0

  const brain = async (slug: string) => {
    const r = await w.call(key, 'POST', '/v1/brains', { slug, purpose: `Brain ${slug}.` })
    assert.equal(r.status, 201, r.text)
  }
  // Straight to the table: hundreds of pages, each newer than the last, so date alone never explains the order.
  const pages = async (
    slug: string,
    ps: { address: string; title: string; body: string; summary?: string }[],
  ) => {
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || md5($1 || (j->>'address')), b.id, j->>'address', 'topic', j->>'title', coalesce(j->>'summary', ''),
              j->>'body', $3::timestamptz + ($4 + i) * interval '1 minute', $3::timestamptz + ($4 + i) * interval '1 minute'
         FROM brains b, jsonb_array_elements($2::jsonb) WITH ORDINALITY x(j, i) WHERE b.slug = $1`,
      [slug, JSON.stringify(ps), w.now, n],
    )
    n += ps.length
  }
  const find = async (slug: string, q: string, extra = '') => {
    const r = await w.call(key, 'GET', `/v1/search?brains=${slug}&q=${encodeURIComponent(q)}${extra}`)
    assert.equal(r.status, 200, r.text)
    return r.body.items as { address: string; title: string; snippet: string; id: string }[]
  }
  const first = async (slug: string, q: string) => (await find(slug, q))[0]?.address

  before(async () => {
    w = await world()
    key = (await w.person('Eric')).key
    await brain('rules')
    const rules = [18, 17, 8, 1].flatMap((no) =>
      [2026, 2025, 2018].flatMap((year) =>
        [1, 11, 12, 18, 26, 112].map((a) => ({
          address: `r${no}-${year}/a${a}`,
          title: `Article ${a}. Objecte · Llei ${no}/${year}, de bases`,
          body: `Aquest article s’aplica des del ${year}. Vegeu l’article 12 de la Llei 18/2026 i l’article ${a + 1} de la mateixa llei.`,
        })),
      ),
    )
    await pages('rules', [
      { address: 'llei-18-2026', title: 'Llei 18/2026', body: 'De bases.' },
      ...rules,
      ...Array.from({ length: 60 }, (_, i) => ({
        address: `minutes/${i}`,
        title: `Acta 18 de la reunió ${i}`,
        body: `El 18 de març de 2026 es parla de la llei. Punt 18. Any 2026, any 2026. Llei ${i}/2024.`,
      })),
    ])
  })
  after(async () => w.close())

  it('CA1: «18/2026» finds the page that is it, before others with 18 or with 2026', async () => {
    for (const q of ['18/2026', 'Llei 18/2026', 'llei 18 2026', '18-2026'])
      assert.equal(await first('rules', q), 'llei-18-2026', q)
    // What matched is marked, and the number is read as it was written.
    assert.match((await find('rules', '18/2026'))[0]?.snippet ?? '', /«18\/2026»/)
  })

  it('CA2: an article of one rule, not the same number of another, nor 112 for 12', async () => {
    assert.equal(await first('rules', 'article 12 de la llei 18/2026'), 'r18-2026/a12')
    assert.equal(await first('rules', 'article 112 de la llei 18/2026'), 'r18-2026/a112')
    assert.equal(await first('rules', 'article 12 de la llei 17/2025'), 'r17-2025/a12')
    assert.equal(await first('rules', 'l’article 1, llei 8/2018'), 'r8-2018/a1')
  })

  it('invoices, versions, amounts and «7 bis», as they are written', async () => {
    await brain('kinds')
    await pages('kinds', [
      { address: 'i14', title: 'Invoice INV-2026-014', body: 'Paid.' },
      { address: 'i15', title: 'Invoice INV-2026-015', body: 'Replaces 014 of 2026.' },
      { address: 'v9', title: 'Release v0.9.0', body: 'Undo.' },
      { address: 'v90', title: 'Release v0.0.9', body: 'Nine fixes, 0 breaks.' },
      { address: 's7b', title: 'Section 7 bis. Urgent cases', body: 'As in 3.' },
      { address: 's7', title: 'Section 7. Cases', body: 'Not the bis one.' },
      { address: 'amount', title: 'Rent', body: 'It is 1.234,56 euros in clause 12.3 of the contract.' },
      {
        address: 'other',
        title: 'Rent, before',
        body: 'It was 1.234,65 euros in clause 3.12 of the contract, 56 times.',
      },
    ])
    for (const [q, address] of [
      ['INV-2026-014', 'i14'],
      ['inv 2026 014', 'i14'],
      ['2026-014', 'i14'],
      ['v0.9.0', 'v9'],
      ['0.9.0', 'v9'],
      ['7 bis', 's7b'],
      ['1.234,56', 'amount'],
      ['clause 12.3', 'amount'],
    ] as const)
      assert.equal(await first('kinds', q), address, q)
    // Left out as it is written: the pages with one of its parts stay.
    const without = (await find('kinds', 'invoice -INV-2026-014')).map((h) => h.address)
    assert.deepEqual(without, ['i15'])
    // A phrase with a number inside, and a file or a web address by a part of it.
    assert.deepEqual(
      (await find('kinds', '"clause 12.3"')).map((h) => h.address),
      ['amount'],
    )
  })

  it('CA3: 29 of the 30 Catalan pairs, with accents and without, both ways; Spanish and English as before', async () => {
    await brain('forms')
    const all = [...CATALAN, ...SPANISH, ...ENGLISH]
    await pages(
      'forms',
      all.flatMap(([a, b], i) => [
        { address: `f${i}/a`, title: 'T', body: `Diu ${a}, avui.` },
        { address: `f${i}/b`, title: 'T', body: `Diu ${b}, avui.` },
        { address: `f${i}/pa`, title: 'T', body: `Diu ${plain(a)}, avui.` },
        { address: `f${i}/pb`, title: 'T', body: `Diu ${plain(b).toUpperCase()}, avui.` },
      ]),
    )
    const missed: string[] = []
    for (const [i, [a, b]] of all.entries())
      for (const q of [a, b, plain(a), plain(b)]) {
        const got = (await find('forms', q, `&prefix=f${i}`)).map((h) => h.address)
        if (got.length !== 4) missed.push(`${a}/${b}: ${q} finds ${got.join(' ')}`)
      }
    const pairs = new Set(missed.map((m) => m.split(':')[0]))
    assert.deepEqual([...pairs], ['amic/amiga'], missed.join('\n'))
  })

  it('Catalan with a straight or a curly apostrophe, with «l·l» any way it is typed', async () => {
    await brain('apos')
    await pages('apos', [
      { address: 'curly', title: 'T', body: 'L’assegurança de l’edifici i la col·lecció.' },
      { address: 'straight', title: 'T', body: "L'assegurança de l'edifici i la coŀlecció." },
    ])
    for (const q of ["l'assegurança", 'l’assegurances', 'EDIFICIS', 'col·leccions', 'coleccio col·leccio'])
      assert.equal((await find('apos', q)).length, 2, q)
  })

  it('CA4: what has the rare word goes before what has the common one, in the title too', async () => {
    await brain('rare')
    const many = Array.from({ length: 10_000 }, (_, i) => ({
      address: `c${i}`,
      title: i % 3 ? `Contracte ${i}` : `Contracte, contracte i més contracte ${i}`,
      summary: 'Un contracte.',
      body: `El contracte ${i}. `.repeat(1 + (i % 4)),
    }))
    await pages('rare', [
      ...[1, 2, 3].map((i) => ({
        address: `r${i}`,
        title: `Nota ${i}`,
        body: `${'Es parla de moltes altres coses del dia a dia de l’oficina. '.repeat(10)}Porta bergamota.`,
      })),
      ...many,
    ])
    const got = (await find('rare', 'contracte bergamota')).map((h) => h.address)
    assert.deepEqual(got.slice(0, 3).sort(), ['r1', 'r2', 'r3'], got.join(' '))
    // What only has the common word is still found, after them, and page after page nothing comes twice.
    const more = (await find('rare', 'contracte bergamota', '&limit=50')).map((h) => h.address)
    const next = (await find('rare', 'contracte bergamota', '&limit=50&offset=50')).map((h) => h.address)
    assert.equal(new Set([...more, ...next]).size, 100)
    assert.deepEqual(more.slice(0, 10), got)
  })

  it('more of the words wins over one of them many times', async () => {
    await brain('cover')
    await pages('cover', [
      { address: 'both', title: 'Notes', body: `Kumquat with rambutan. ${'Other things here. '.repeat(20)}` },
      { address: 'one', title: 'Notes', body: 'Kumquat kumquat kumquat kumquat kumquat kumquat kumquat.' },
      { address: 'two', title: 'Notes', body: 'Rambutan rambutan rambutan rambutan rambutan rambutan.' },
    ])
    assert.equal(await first('cover', 'kumquat rambutan'), 'both')
  })

  it('a search of joining words only finds what has them', async () => {
    await brain('stop')
    await pages('stop', [
      { address: 'a', title: 'To be', body: 'To be or not to be.' },
      { address: 'b', title: 'Other', body: 'Nothing here.' },
    ])
    assert.deepEqual(
      (await find('stop', 'to be or not')).map((h) => h.address),
      ['a'],
    )
  })

  it('phrases and excluded words as before', async () => {
    await brain('phrases')
    await pages('phrases', [
      { address: 'title', title: 'The blue door', body: 'Opens at 8.' },
      { address: 'body', title: 'Doors', body: 'We painted the blue door again, after the red one.' },
      { address: 'apart', title: 'Doors', body: 'A door that is blue, the only one.' },
    ])
    const at = async (q: string) => (await find('phrases', q)).map((h) => h.address)
    assert.deepEqual(await at('"blue door"'), ['title', 'body'])
    // With words beside it, one of them has to be there too.
    assert.deepEqual(await at('"blue door" red'), ['body'])
    assert.deepEqual(await at('"blue door" zzyzx'), [])
    assert.deepEqual(await at('door -red'), ['title', 'apart'])
    assert.deepEqual(await at('door -"blue door"'), ['apart'])
    // Leaving out a word that only joins others leaves out nothing.
    assert.equal((await at('door -the')).length, 3)
  })

  it('entries too: by number, in Catalan, and marked', async () => {
    const r = await w.call(key, 'POST', '/v1/brains/stop/entries', {
      type: 'fact',
      title: 'Tiquet TCK-4711',
      content: 'Hi ha dues sancions pendents de la versió 2.10.',
    })
    assert.equal(r.status, 201, r.text)
    for (const q of ['tck 4711', 'sancio', '2.10']) {
      const got = await find('stop', q, '&in=entries')
      assert.equal(got.length, 1, q)
      assert.match(got[0]?.snippet ?? '', /«/, q)
    }
  })

  it('the start context for a task, and the pack to compile, find their pages the same way', async () => {
    const c = await w.call(
      key,
      'GET',
      `/v1/brains/rules/context?task=${encodeURIComponent('revisar l’article 12 de la llei 17/2025')}`,
    )
    assert.equal(c.status, 200, c.text)
    const about = (c.body.items as { section: string; address?: string }[]).filter((x) => x.address)
    assert.equal(about[0]?.address, 'r17-2025/a12', JSON.stringify(about))
    const e = await w.call(key, 'POST', '/v1/brains/rules/entries', {
      type: 'fact',
      title: 'L’article 26 de la llei 8/2018',
      content: 'S’ha llegit.',
    })
    assert.equal(e.status, 201, e.text)
    const pack = await w.call(key, 'GET', '/v1/brains/rules/wiki/compile')
    assert.equal(pack.status, 200, pack.text)
    assert.equal((pack.body.pages as { address: string }[])[0]?.address, 'r8-2018/a26')
  })
})
