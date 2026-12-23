// Spec rsc-brain-search-at-scale, CA1–CA4: a number is found as it is written, Catalan is read like Spanish and English,
// and a rare word goes before a common one. What search did before (forms, phrases, exclusions) stays.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { askedIn, numberPairs, searchWords } from '../../src/domain/search-words.ts'
import { CATALAN, ENGLISH, HEAVY, SPANISH } from '../fixtures/word-forms.ts'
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

describe('what is asked, among what is said around it', () => {
  it('is the sentence with the question mark or, with none, the one with a word that asks', () => {
    const words = (s: string) => {
      const a = askedIn(s)
      return a && [...a].filter((x) => x.length > 3)
    }
    assert.deepEqual(words('The printer stopped. Which form is needed? Thanks a lot.'), [
      'which',
      'form',
      'needed',
    ])
    assert.deepEqual(words('S’ha aturat la impressora. Necessito saber quin formulari cal. Gràcies.'), [
      'necessito',
      'saber',
      'quin',
      'formulari',
    ])
    // Nothing told apart: one sentence, all questions, or none.
    // A mark inside code is no question.
    for (const s of [
      'which form is needed',
      'Which form? What date?',
      'One thing. Another thing.',
      'The call foo?bar fails. See /list?q=a too.',
      '',
    ])
      assert.equal(askedIn(s), null, s)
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

  it('CA2: the number next to its word, not the same number somewhere else in the title', async () => {
    await brain('pairs')
    await pages('pairs', [
      { address: 'right', title: 'Article 12 · Llei 18/2026', body: 'Objecte.' },
      { address: 'point', title: 'Article 5, punt 12 · Llei 18/2026', body: 'Objecte.' },
      { address: 'annex', title: 'Article 5 · Llei 18/2026 · annex 12', body: 'Objecte.' },
      ...Array.from({ length: 40 }, (_, i) => ({
        address: `a${i}`,
        title: `Article ${20 + i} · Llei ${30 + i}/2020`,
        body: 'Objecte.',
      })),
    ])
    assert.equal(await first('pairs', 'article 12 de la llei 18/2026'), 'right')
    assert.equal(await first('pairs', 'annex 12 de la llei 18/2026'), 'annex')
  })

  it('a Catalan stem is not the word of another language it looks like', async () => {
    await brain('mark')
    await pages('mark', [
      { address: 'san', title: 'San Marino', body: 'Un país.' },
      { address: 'sancio', title: 'La sanció', body: 'Una multa.' },
      { address: 'covid', title: 'Covid20', body: 'Un nom.' },
    ])
    const at = async (q: string) => (await find('mark', q)).map((h) => h.address)
    // The newer one would go first if both had the word.
    assert.equal((await at('san'))[0], 'san')
    assert.equal((await at('sancions'))[0], 'sancio')
    assert.ok((await at('marino multa -sancions')).includes('san'))
    assert.deepEqual(await at('covid19'), [])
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
    // Leaving a number out leaves out its parts of three characters or more, as before 0.12.0; quoted, only that number.
    const without = async (q: string) => (await find('kinds', q)).map((h) => h.address)
    assert.deepEqual(await without('invoice -INV-2026-014'), [])
    assert.deepEqual(await without('invoice -"INV-2026-014"'), ['i15'])
    assert.ok(!(await without('contract -12.3')).includes('amount'))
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

  it('a number written as an order, or with a sign that is part of it, as the number', async () => {
    await brain('orders')
    await pages('orders', [
      ...Array.from({ length: 40 }, (_, i) => ({
        address: `es/${i + 1}`,
        title: `Artículo ${i + 1}${i % 2 ? 'º' : '.º'}`,
        body: 'Contenido.',
      })),
      ...Array.from({ length: 40 }, (_, i) => ({
        address: `ca/${i + 1}`,
        title: `Capítol ${i + 1}${['r', 'n', 'r', 't'][i] ?? 'è'}`,
        body: 'Contingut.',
      })),
      { address: 'plain', title: 'Sala 30', body: 'Text.' },
      { address: 'area', title: 'Rent', body: 'It has 120 m² and costs 45€ at 5°C, 10% off: №7, x³.' },
    ])
    const both = ['es/30', 'ca/30', 'plain']
    for (const q of ['30', '30º', '30.º', '30è', '30a', '30ª', '30th'])
      assert.deepEqual((await find('orders', q)).map((h) => h.address).sort(), [...both].sort(), q)
    for (const [q, address] of [
      ['artículo 30º', 'es/30'],
      ['artículo 30.º', 'es/30'],
      ['artículo 30', 'es/30'],
      ['artículo de los 29', 'es/29'],
      ['capítol de les 28a', 'ca/28'],
      ['Artículo 29º', 'es/29'],
      ['capítol 30è', 'ca/30'],
      ['capítol 1r', 'ca/1'],
      ['capítol 1', 'ca/1'],
      ['artículo n.º 5', 'es/5'],
      ['m²', 'area'],
      ['m2', 'area'],
      ['x³', 'area'],
      ['45', 'area'],
      ['45 €', 'area'],
      ['sala 30ª', 'plain'],
    ] as const)
      assert.equal(await first('orders', q), address, q)
    assert.deepEqual(
      (await find('orders', '"5 C"')).map((h) => h.address),
      ['area'],
    )
  })

  it('a minus leaves out what is after it; a number of one or two characters is a number; one kept with its minus is not left out', async () => {
    await brain('minus')
    await pages('minus', [
      { address: 'cold', title: 'Freezer', body: 'Keep it at -20 degrees.' },
      { address: 'warm', title: 'Freezer', body: 'Keep it at 20 degrees.' },
      { address: 'code', title: 'Method not found', body: 'The server answers -32601.' },
      { address: 'port', title: 'Ports', body: 'The server answers on 32601.' },
      { address: 'both', title: 'Notes', body: 'The server answers -32601, on 32601.' },
      { address: 'year', title: 'Report 18/2026', body: 'The server of 2026.' },
      { address: 'other', title: 'Report 18/2025', body: 'The server of 2025.' },
    ])
    const at = async (q: string) => (await find('minus', q)).map((h) => h.address).sort()
    assert.deepEqual(await at('freezer -20'), ['cold', 'warm'])
    assert.deepEqual(await at('-20'), ['cold', 'warm'])
    assert.deepEqual(await at('freezer -"20"'), ['cold'])
    assert.deepEqual(await at('server answers -32601'), ['code', 'other', 'year'])
    assert.ok((await at('32601')).includes('code'))
    assert.deepEqual(await at('"answers -32601"'), ['both', 'code'])
    assert.deepEqual(await at('report server -2026'), ['both', 'code', 'other', 'port'])
    assert.deepEqual(await at('report -18/2026'), ['other'])
    assert.deepEqual(await at('freezer -degrees'), [])
  })

  it('a year after a minus is left out, alone, in two, or quoted', async () => {
    await brain('years')
    await pages(
      'years',
      [2019, 2020, 2021].map((y) => ({ address: `f${y}`, title: `Factures ${y}`, body: 'Pagades.' })),
    )
    const at = async (q: string) => (await find('years', q)).map((h) => h.address).sort()
    assert.deepEqual(await at('factures -2019'), ['f2020', 'f2021'])
    assert.deepEqual(await at('factures -2019/2020'), ['f2021'])
    assert.deepEqual(await at('factures -"2019"'), ['f2020', 'f2021'])
  })

  it('a phrase and what is left out read a number as it is written: «7a» is not «7» there', async () => {
    await brain('exact')
    await pages('exact', [
      { address: 'c7', title: 'Clause 7', body: 'Penalties.' },
      { address: 'c7a', title: 'Clause 7a', body: 'Penalties.' },
      { address: 'c7b', title: 'Clause 7bis', body: 'Penalties.' },
      { address: 'c100a', title: 'Hundred 100a', body: 'Fines.' },
      { address: 'c100e', title: 'Hundred 100è', body: 'Fines.' },
      ...Array.from({ length: 20 }, (_, i) => ({
        address: `n${i}`,
        title: `Clause ${i + 10}`,
        body: 'Terms.',
      })),
    ])
    const at = async (q: string) => (await find('exact', q)).map((h) => h.address)
    assert.deepEqual(await at('"clause 7a"'), ['c7a'])
    assert.deepEqual(await at('"clause 7"'), ['c7'])
    assert.deepEqual((await at('penalties -"7a"')).sort(), ['c7', 'c7b'])
    assert.deepEqual((await at('penalties -"7"')).sort(), ['c7a', 'c7b'])
    assert.deepEqual((await at('penalties -7bis')).sort(), ['c7', 'c7a'])
    assert.deepEqual(await at('fines -100a'), ['c100e'])
    // As words they find each other, and the one that is written so goes first.
    assert.deepEqual((await at('clause 7')).slice(0, 2), ['c7', 'c7a'])
    assert.deepEqual((await at('clause 7a')).slice(0, 2), ['c7a', 'c7'])
  })

  it('a word that joins in one language and says something in another is searched for', async () => {
    await brain('words')
    await pages('words', [
      { address: 'mes', title: 'Tancament', body: 'Es paga a final de mes.' },
      { address: 'fin', title: 'Final', body: 'Capítol final.' },
      { address: 'any', title: 'Pressupost', body: 'El tancament de l’any.' },
      { address: 'mas', title: 'El mas', body: 'Una casa.' },
    ])
    // Next to a word nothing has, so only this one can find them.
    assert.equal(await first('words', 'zzyzx de mes'), 'mes')
    assert.equal(await first('words', 'zzyzx any'), 'any')
    assert.equal(await first('words', 'zzyzx mas'), 'mas')
    assert.deepEqual(searchWords('més tancaments'), ['tancaments'])
  })

  it('a phrase is its words in that order, in whatever way they are read, and not across two texts', async () => {
    await brain('order')
    await pages('order', [
      { address: 'a', title: 'Mar Sol', body: 'Beach.' },
      { address: 'b', title: 'Sol Mar', body: 'Beach.' },
      { address: 'c/mar', title: 'About sol', body: 'Mar.' },
      { address: 'd', title: '12', body: '13 of them', summary: 'Mar de la' },
    ])
    const at = async (q: string) => (await find('order', q)).map((h) => h.address)
    assert.deepEqual(await at('"sol mar"'), ['b'])
    assert.deepEqual(await at('"mar sol"'), ['a'])
    assert.deepEqual(await at('"12 mar"'), [])
    assert.deepEqual(await at('"mar 13"'), [])
  })

  it('a word of any length is saved, and what is next to it found', async () => {
    await brain('long')
    for (const [i, long] of [
      ...[249, 250, 1999, 2000, 2001, 2044, 2045, 2046, 2047, 2048].map((n) => 'a'.repeat(n)),
      ...[499, 500, 511, 681, 682, 683].map((n) => '漢'.repeat(n)),
      ...[1022, 1023, 1024].map((n) => 'ç'.repeat(n)),
      '\u{20000}'.repeat(511),
    ].entries()) {
      const r = await w.call(key, 'POST', '/v1/brains/long/entries', {
        type: 'fact',
        topic: `long/n${i}`,
        title: i % 2 ? `Long ${i}` : `${long.slice(0, 190)} ${i}`,
        content: `Before${i} ${long} after${i}`,
        tags: ['long'],
      })
      assert.equal(r.status, 201, `${i}: ${r.text}`)
      assert.equal((await find('long', `after${i}`)).length, 1, String(i))
    }
  })

  it('a text the wiki takes is saved whatever it is made of, and found by its title and by how it starts', async () => {
    const web = await w.web(
      (await w.db.one<{ id: string }>("SELECT id FROM accounts WHERE name = 'Eric'"))?.id ?? '',
    )
    await brain('heavy')
    const whole = (t: string, n: number) => t.slice(0, n).replace(/[\uD800-\uDBFF]$/, '')
    for (const [i, body] of HEAVY.entries()) {
      const r = await w.callWeb(web, 'POST', '/v1/brains/heavy/wiki/changes', {
        op: 'create',
        address: `heavy/n${i}`,
        type: 'topic',
        title: `Heavy ${i}`,
        summary: '',
        body: `Beginning${i} ${whole(body, 99_900)}`,
      })
      assert.ok(r.status < 300, `${i}: ${r.status} ${r.text.slice(0, 200)}`)
      assert.equal(await first('heavy', `heavy ${i}`), `heavy/n${i}`)
      assert.equal(await first('heavy', `beginning${i}`), `heavy/n${i}`)
      const e = await w.call(key, 'POST', '/v1/brains/heavy/entries', {
        type: 'fact',
        title: `Entry ${i}`,
        content: whole(body, 19_000),
      })
      assert.equal(e.status, 201, `${i}: ${e.text.slice(0, 200)}`)
    }
  })

  it('entries too: by number, in Catalan, and marked', async () => {
    const r = await w.call(key, 'POST', '/v1/brains/stop/entries', {
      type: 'fact',
      title: 'Tiquet TCK-4711',
      content: 'Hi ha dues sancions pendents de la versió 2.10.',
    })
    assert.equal(r.status, 201, r.text)
    // By its topic too, which is not in its text.
    const t = await w.call(key, 'POST', '/v1/brains/stop/entries', {
      type: 'fact',
      topic: 'cisterna/nivell-3',
      title: 'Mesura',
      content: 'Sis pams.',
    })
    assert.equal(t.status, 201, t.text)
    for (const q of ['cisterna', 'cisternes', 'nivell 3'])
      assert.equal((await find('stop', q, '&in=entries'))[0]?.title, 'Mesura', q)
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
