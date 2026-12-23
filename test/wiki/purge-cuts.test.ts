// A purge of wiki text and the names cut from it (last reviews of v0.12.0). A proposal is often named with the start of the
// title it writes, and the log and the activity say that name: the whole text is not there, and its start would stay. So
// that start goes from the names and the lines of what is purged, found by what they are of. In any other text the same
// words are somebody else's, and what is taken cannot come back: there only the whole text goes.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { withoutStarts } from '../../src/domain/wiki/cuts.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const NAME = 'Maria Quintana Puig'

describe('a name written to be slow to read', () => {
  it('is read at once, however many times it says that there is more', () => {
    const title = 'Maria Quintana Roca of the flat'
    // The first would take seconds, and the second, as long as a name can be, an hour, if «(cont)» could be read in two ways.
    for (const more of ['(cont)', '(cont.)', '(', '(3 waiting parts discarded)'])
      for (const size of [155, 200]) {
        const name = `Maria ${more.repeat(40)}`.slice(0, size - 2)
        const from = performance.now()
        assert.equal(withoutStarts(`${name} x`, [title], '[purged]'), `${name} x`)
        assert.ok(performance.now() - from < 2000, `${more} ${size}: ${performance.now() - from} ms`)
      }
    assert.equal(withoutStarts('Mari (cont.)', [title], '[purged]'), '[purged] (cont.)')
    assert.equal(withoutStarts('Mari cont)', [title], '[purged]'), '[purged] cont)')
  })
})

describe('the start of a purged text in a name', () => {
  const left = (line: string, ...texts: string[]) => withoutStarts(line, texts, '[#]')

  it('goes when it reaches the second word that says something, with a mark after it or none', () => {
    for (const end of [
      '…',
      '...',
      '',
      ' […]',
      ' (…)',
      '..',
      '--',
      ' (cont.)',
      ' \ufffd',
      ' … (1 waiting part discarded)',
    ])
      for (const start of ['Maria Q', 'Maria Quint', 'MARIA QUINTANA'])
        assert.equal(
          left(`Applied at once: New page: ${start}${end}`, NAME),
          `Applied at once: New page: [#]${end}`,
        )
    assert.equal(left('Flat of Maria Quintana, and more', NAME), 'Flat of [#], and more')
    assert.equal(left('Maria Quint and Maria Q', NAME), '[#] and [#]')
    // The cut left an accent out.
    assert.equal(left('Undone: Ana O', 'Ana Óscarez'), 'Undone: [#]')
    assert.equal(left('Undone: Ana O\u0301s', 'Ana Óscarez'), 'Undone: [#]')
  })

  it('a word broken at the end goes from its third letter, also when the text is one word', () => {
    assert.equal(left('Flat of Mar…', NAME), 'Flat of [#]…')
    assert.equal(left('Flat of Ma…', NAME), 'Flat of Ma…')
    assert.equal(left('New page: Maria Quint…', 'Quintana'), 'New page: Maria [#]…')
    assert.equal(left('Maria Quint is there', 'Quintana'), 'Maria Quint is there')
    assert.equal(left('Id 1234', '12345678Z'), 'Id [#]')
    assert.equal(left('担当は山田太…', '山田太郎'), '担当は[#]…')
  })

  it('one word alone stays, and what goes on in another way, and what the product writes before the name', () => {
    for (const [line, text] of [
      ['Flat of Maria…', NAME],
      ['Maria Quesada', NAME],
      ['Annamaria Quintana P', NAME],
      ['Contract of the…', 'Contract of the flat of Joan'],
      ['Applied at once: New page: Prices', 'Applied at home by Joan'],
      ['Applied at once: New page: Prices', 'New page layout of Joan'],
      ['Approved by Ana with the key "Maria Quint": Prices', NAME],
      ['Written directly by "the \\"Maria Q": Prices', NAME],
      ['[#]', '#1 of Ana'],
    ] as const)
      assert.equal(left(line, text), line)
    assert.equal(left('Maria Quintana Puig', NAME), NAME, 'the whole of it is for the scrub')
  })

  it('after a piece of the same text any letter goes', () => {
    const pieces = ['Rule on the flat of Maria', 'Quintana Puig, and the end']
    assert.equal(
      left('New page: Rule on the flat of Maria Q…', ...pieces),
      'New page: Rule on the flat of Maria [#]…',
    )
    assert.equal(left('Rule on the flat of Maria Quintana', ...pieces), 'Rule on the flat of Maria [#]')
    assert.equal(left('Rule on the flat of Maria', ...pieces), 'Rule on the flat of Maria')
    // A piece that ends inside a word.
    assert.equal(left('Rule on the fla…', 'Rule on the f', 'lat of Maria'), 'Rule on the f[#]…')
  })

  it('a mark is nobody’s word, and what was looked at once stays the same', () => {
    for (const line of ['New: [purged]', 'New: [pur', 'New: [purged] of'])
      assert.equal(withoutStarts(line, ['Purgedale of Ana', 'purging'], '[purged]'), line)
    const once = withoutStarts('Maria Quint…', [NAME], '[purged]')
    assert.equal(withoutStarts(once, [NAME], '[purged]'), once)
  })
})

describe('a purge, the names cut from what goes, and everybody else', { skip: skipPg }, () => {
  let w: World
  let web: string
  let ana: { id: string; key: string }
  let hermes: { id: string; key: string }
  let iris: { id: string; key: string }
  let reader: { id: string; key: string }
  let n = 0
  const good = <T extends { status: number; text: string }>(r: T): T => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r
  }
  before(async () => {
    w = await world()
    web = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    ana = await w.person('Ana')
    reader = await w.person('Rita')
    hermes = await w.service('Hermes')
    iris = await w.service('Iris')
  })
  after(async () => w?.close())

  const brain = async () => {
    n += 1
    const slug = `cut${n}`
    good(await w.callWeb(web, 'POST', '/v1/brains', { slug, purpose: 'Cuts.' }))
    for (const a of [ana, hermes, iris]) await w.member(slug, a.id, 'contributor')
    await w.member(slug, reader.id, 'reader')
    for (const a of [hermes, iris]) {
      const key = (await w.db.one('SELECT id FROM credentials WHERE account_id = $1', [a.id]))?.id
      good(await w.callWeb(web, 'PUT', `/v1/brains/${slug}/wiki/writers/${key}`))
    }
    return slug
  }
  const change = async (slug: string, op: Json) =>
    good(await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, { reason: 'R.', ...op }))
  const create = (slug: string, address: string, title: string, body = 'B.', summary = '') =>
    change(slug, { op: 'create', address, type: 'topic', title, summary, body })
  const pageOp = (address: string, title: string, body = 'B.') => ({
    op: 'create',
    address,
    type: 'topic',
    title,
    summary: '',
    body,
    reason: 'R.',
    sources: [{ url: 'https://example.com/a' }],
  })
  const propose = async (slug: string, title: string, ops: Json[]) =>
    good(await w.call(ana.key, 'POST', `/v1/brains/${slug}/proposals`, { title, reason: 'R.', ops }))
      .body as {
      proposal: { id: string; status: string }
      undo: string
    }
  const write = async (slug: string, title: string, ops: Json[]) =>
    good(await w.call(hermes.key, 'POST', `/v1/brains/${slug}/wiki/write`, { title, reason: 'R.', ops }))
      .body as {
      undo: string
    }
  const keep = async (id: string) => {
    const { fingerprint } = good(await w.call(iris.key, 'GET', `/v1/wiki/changes/${id}`)).body
    good(await w.call(iris.key, 'POST', `/v1/wiki/changes/${id}/keep`, { fingerprint, reason: 'Right.' }))
  }
  const purge = (slug: string, address: string, text: string[], revisions = [1]) =>
    w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, { address, revisions, text, reason: 'Private.' })

  // Every row of every table with a primary key; not what the server notes on its own.
  const everything = async () => {
    const out = new Map<string, Json>()
    for (const { t, cols } of await w.db.query<{ t: string; cols: string[] }>(
      `SELECT c.relname::text AS t, array_agg(a.attname::text ORDER BY a.attnum) AS cols
         FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
        WHERE i.indisprimary AND c.relnamespace = 'public'::regnamespace GROUP BY c.relname`,
    )) {
      if (['audit', 'credentials', 'schema_migrations'].includes(t)) continue
      for (const { r } of await w.db.query<{ r: Json }>(
        `SELECT to_jsonb(x) - 'seq' - 'search' AS r FROM ${t} x`,
      ))
        out.set(`${t} ${cols.map((c) => r[c]).join(' ')}`, r)
    }
    return out
  }
  const moved = (was: Map<string, Json>, is: Map<string, Json>) =>
    [...was.keys()].filter((k) => JSON.stringify(was.get(k)) !== JSON.stringify(is.get(k))).sort()
  const pageId = async (slug: string, address: string) =>
    String(
      (
        await w.db.one(
          'SELECT p.id FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 AND p.address = $2',
          [slug, address],
        )
      )?.id,
    )
  // What is said in the log and the activity of a brain, and how its proposals are called.
  const lines = async (slug: string) =>
    (
      await w.db.query<{ s: string }>(
        `SELECT x.s FROM brains b, LATERAL (
           SELECT 'log ' || summary AS s FROM wiki_log WHERE brain_id = b.id
           UNION ALL SELECT 'name ' || title FROM proposals WHERE brain_id = b.id
           UNION ALL SELECT kind || ' ' || label FROM events WHERE brain_id = b.id AND label IS NOT NULL) x WHERE b.slug = $1`,
        [slug],
      )
    ).map((r) => r.s)

  const START = `Rule on the use of the flat of ${NAME} and of whoever lives in it with her, `
  const LONG = `${START.repeat(8).slice(0, 690)} the end`

  // What others wrote that has a start of what goes, or looks like it: [what is purged, their words].
  const THEIRS: [string, string][] = [
    ['Article 12 signed by Joan Ferrer Vidal', 'Contents\n\nArticle 1 ........ 5\nArticle 2 ........ 9'],
    ['Article 12 signed by Joan Ferrer Vidal', 'See Article 1... Article 9.'],
    ['Article 12 signed by Joan Ferrer Vidal', 'They said that Article 12 signed… was never read.'],
    ['Article 12 signed by Joan Ferrer Vidal', 'Which one is Article 1…'],
    [
      'Conveni de col·laboració amb Maria Quintana Roca',
      'Tots els documents comencen igual: Conveni de col·laboració… i després el nom de cada empresa',
    ],
    ['Conveni de col·laboració amb Maria Quintana Roca', 'Conveni de col·laboració amb... (posa-hi el nom)'],
    [
      'Conveni de col·laboració amb Maria Quintana Roca',
      'It says Conveni de col·laboració… but since May… Ask Joan before you use it.',
    ],
    [NAME, 'Maria Quesada has the garden. Ask Maria Q… before you go in.'],
    [NAME, 'When Maria Q… is away'],
    [NAME, 'It is of Maria Quintana'],
    [
      'Rule on the use of the common room by Ana Pi',
      'We never agreed a rule on the use of… well, of anything.',
    ],
    ['Rule on the use of the common room by Ana Pi', 'The rule on the use… is right, this is not'],
  ]

  it('no word of anybody else goes: pages, revisions, operations, the guide, notes; nor of the page itself', async () => {
    for (const text of new Set(THEIRS.map(([t]) => t))) {
      const slug = await brain()
      const theirs = THEIRS.filter(([t]) => t === text).map(([, x]) => x)
      await create(slug, 'p/a', 'Keys', `Held: ${text}.`)
      // Whole titles as long as a column or a name can be.
      for (const [i, size] of [200, 260].entries())
        await create(slug, `o/size-${i}`, `${'z'.repeat(size - 9)} Rule Mar`)
      const session = String(
        (
          good(await w.call(ana.key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'work' })).body
            .session as Json
        )?.id,
      )
      for (const [i, said] of theirs.entries()) {
        await create(slug, `o/${i}`, said.replace(/\n/g, ' '), said, said.replace(/\n/g, ' '))
        await change(slug, {
          op: 'edit',
          address: `o/${i}`,
          baseRevision: 1,
          body: `${said} Again.`,
          reason: said,
        })
        await propose(slug, `Other ${i}`, [pageOp(`q/${i}`, said.replace(/\n/g, ' '), said)])
        await change(slug, {
          op: 'edit',
          address: 'p/a',
          baseRevision: i + 1,
          summary: said.replace(/\n/g, ' '),
          body: said,
        })
        const item = await pageId(slug, `o/${i}`)
        good(await w.call(ana.key, 'GET', `/v1/brains/${slug}/pages/o/${i}?session=${session}`))
        good(
          await w.call(ana.key, 'POST', `/v1/brains/${slug}/ratings`, {
            item,
            verdict: 'misleading',
            note: said,
            session,
          }),
        )
      }
      await w.db.query(
        `INSERT INTO wiki_settings (brain_id, guide, map_intro) SELECT id, $2, $2 FROM brains WHERE slug = $1
         ON CONFLICT (brain_id) DO UPDATE SET guide = $2, map_intro = $2`,
        [slug, theirs.join(' ')],
      )
      const was = await everything()
      good(await purge(slug, 'p/a', [text]))
      const is = await everything()
      const page = await pageId(slug, 'p/a')
      const brainRow = `brains ${was.get(`pages ${page}`)?.brain_id}`
      assert.ok(was.size > 60)
      assert.deepEqual(moved(was, is), [brainRow, `page_revisions ${page} 1`], text)
    }
  })

  it('the name, the log and the labels of what is purged lose the start of the title, however it was cut', async () => {
    const title = LONG.slice(0, 300)
    const names = [
      `New page: ${title.slice(0, 180)}…`,
      title.slice(0, 200).trim(),
      `${title.slice(0, 60)} […]`,
      `${title.slice(0, 41)} (…)`,
      `${title.slice(0, 44)}..`,
      `Add: ${title.slice(0, 38)}--`,
      `${title.slice(0, 50)} (cont.)`,
      'Rul…',
    ]
    for (const name of names) {
      const slug = await brain()
      await propose(slug, name, [pageOp('p/a', title)])
      assert.match((await lines(slug)).join('\n'), /Rul/)
      good(await purge(slug, 'p/a', [title]))
      const log = good(await w.call(reader.key, 'GET', `/v1/brains/${slug}/wiki/log`)).text
      for (const text of [log, ...(await lines(slug))])
        assert.doesNotMatch(text, /Rul|Maria|Quint|flat/, name)
      assert.match(log, /Applied at once: (New page: |Add: )?\[purged\]/)
    }
  })

  it('a title purged in two pieces, wherever it was cut; and a name alone that fell on the cut', async () => {
    const title = LONG.slice(0, 260).trim()
    for (const at of [40, 41, 100, 131]) {
      const slug = await brain()
      await propose(slug, `New: ${title.slice(0, at + 3)}`, [pageOp('p/a', title)])
      good(await purge(slug, 'p/a', [title.slice(0, at).trim(), title.slice(at).trim()]))
      assert.doesNotMatch((await lines(slug)).join('\n'), /Rule|Maria|Quint|whoever|lives|Puig/)
    }
    // One letter of the second piece is left.
    const one = await brain()
    await propose(one, `New: ${title.slice(0, 41)}…`, [pageOp('p/a', title)])
    good(await purge(one, 'p/a', [title.slice(0, 40).trim(), title.slice(40).trim()]))
    assert.ok((await lines(one)).includes('name New: [purged][purged]…'), (await lines(one)).join('\n'))
    for (const text of [NAME, 'Quintana']) {
      const slug = await brain()
      await propose(slug, `New page: ${title.slice(0, title.indexOf('Quint') + 4)}…`, [pageOp('p/a', title)])
      good(await purge(slug, 'p/a', [text]))
      assert.doesNotMatch((await lines(slug)).join('\n'), /Quin/)
    }
  })

  it('a label or a line that was full, a second look after a mark that is longer, and half a letter at the cut', async () => {
    const slug = await brain()
    const { proposal } = await propose(slug, 'A name', [pageOp('p/a', `Of ${START}`)])
    const full = `${'Ann '.repeat(100)}${'y '.repeat(27)}${START}`.slice(0, 500)
    await w.db.query('UPDATE wiki_log SET summary = $2 WHERE proposal_id = $1', [proposal.id, full])
    await w.db.query('UPDATE events SET label = $2 WHERE target_id = $1', [
      proposal.id,
      `${'x'.repeat(157)} ${START}`.slice(0, 199).concat('\ufffd'),
    ])
    good(await purge(slug, 'p/a', [START.trim()]))
    assert.doesNotMatch((await lines(slug)).join('\n'), /Rule|Maria/)
    // The mark fits whole in a label that was full.
    assert.ok((await lines(slug)).some((l) => /x \[purged\]\ufffd$/.test(l)))
    const again = await brain()
    const p = await propose(again, 'A name', [pageOp('p/a', `Ann ${START}`)])
    await w.db.query('UPDATE wiki_log SET summary = $2 WHERE proposal_id = $1', [p.proposal.id, full])
    // Every «Ann» becomes a longer mark, so the line is cut again: now it ends in three letters of the rule.
    const rulers = `${'Ann '.repeat(20)}${'y'.repeat(316)} Rulers and more`
    await w.db.query('UPDATE wiki_log SET summary = $2 WHERE proposal_id = $1', [p.proposal.id, rulers])
    good(await purge(again, 'p/a', ['Ann', START.trim()]))
    assert.doesNotMatch((await lines(again)).join('\n'), /Rule|Maria|Ann/)
  })

  it('what a key wrote directly, what an agent kept, what was undone: also the labels that do not say what they are of', async () => {
    const title = LONG.slice(0, 300)
    const name = `${title.slice(0, 120)}…`
    const slug = await brain()
    const direct = await write(slug, name, [pageOp('p/a', title)])
    await keep(direct.undo)
    const direct2 = await write(slug, `Again: ${name}`, [
      { op: 'edit', address: 'p/a', baseRevision: 1, body: 'C.', reason: 'R.' },
    ])
    good(await w.call(hermes.key, 'POST', `/v1/wiki/changes/${direct2.undo}/undo`, { comment: 'No.' }))
    const p = await propose(slug, name, [pageOp('p/b', `${title.slice(0, 250)} of another`)])
    await keep(p.undo)
    good(await w.callWeb(web, 'POST', `/v1/wiki/changes/${p.undo}/undo`, { comment: 'No.' }))
    const said = await lines(slug)
    assert.ok(said.filter((l) => /Rule on/.test(l)).length >= 9, said.join('\n'))
    good(await purge(slug, 'p/a', [title]))
    // What is said of the other page, which had the same title, is not of this one.
    const its = (await lines(slug)).filter((l) => /Rule on/.test(l))
    assert.ok(its.length > 0)
    assert.ok(!its.some((l) => /directly|Again/.test(l)), its.join('\n'))
    const { id } = p.proposal
    const rows = await w.db.query(
      `SELECT 1 FROM events e WHERE label LIKE '%Rule on%' AND brain_id = (SELECT id FROM brains WHERE slug = $2)
          AND target_id IS DISTINCT FROM $1 AND target_id NOT IN (SELECT correction_id FROM wiki_changes WHERE proposal_id = $1)`,
      [id, slug],
    )
    assert.deepEqual(rows, [])
  })

  it('what was proposed for that page and not applied, and what was done to it later under such a name', async () => {
    const slug = await brain()
    const title = LONG.slice(0, 300)
    await create(slug, 'p/a', title)
    await change(slug, { op: 'edit', address: 'p/a', baseRevision: 1, title: 'Short' })
    const edit = (more: Json) => ({ op: 'edit', address: 'p/a', reason: 'R.', ...more })
    // Written on an old revision: it is returned, and nothing of it is on the page.
    const back = await propose(slug, `${title.slice(0, 90)}…`, [edit({ baseRevision: 1, title })])
    assert.notEqual(back.proposal.status, 'applied')
    const later = await propose(slug, `After ${title.slice(0, 80)}`, [edit({ baseRevision: 2, body: 'C.' })])
    assert.equal(later.proposal.status, 'applied')
    // One a curator approved is no change to review: its line says of which page it is.
    good(await w.callWeb(web, 'PUT', `/v1/brains/${slug}/protection/p/a`, { protected: true }))
    const approved = await propose(slug, `Then ${title.slice(0, 70)}`, [
      edit({ baseRevision: 3, body: 'D.' }),
    ])
    const review = good(await w.callWeb(web, 'GET', `/v1/proposals/${approved.proposal.id}/review`)).body
    good(
      await w.callWeb(web, 'POST', `/v1/proposals/${approved.proposal.id}/approve`, {
        fingerprint: review.fingerprint,
      }),
    )
    good(await purge(slug, 'p/a', [title]))
    // Of the later ones only the names are left: they wrote nothing of what is purged.
    assert.deepEqual((await lines(slug)).filter((l) => /Rule/.test(l)).sort(), [
      `name After ${title.slice(0, 80)}`.trim(),
      `name Then ${title.slice(0, 70)}`.trim(),
      `proposal.submitted After ${title.slice(0, 80)}`.trim(),
      `proposal.submitted Then ${title.slice(0, 70)}`.trim(),
    ])
  })

  it('a label that may be of another line too is left', async () => {
    const title = LONG.slice(0, 600)
    const slug = await brain()
    // The same key, the same minute, and labels cut to the same words.
    const name = title.slice(0, 199)
    await write(slug, name, [pageOp('p/a', title)])
    await write(slug, name, [pageOp('o/a', `${title.slice(0, 300)} of somebody else`)])
    const labels = async () => (await lines(slug)).filter((l) => /^wiki.changed Written/.test(l))
    assert.equal(new Set(await labels()).size, 1)
    good(await purge(slug, 'p/a', [title.slice(0, 500), title.slice(500)]))
    assert.equal((await labels()).filter((l) => /Rule on/.test(l)).length, 2)
    const log = (await lines(slug)).filter((l) => /^log Written/.test(l))
    assert.equal(log.filter((l) => /Rule on/.test(l)).length, 1)
  })

  it('a change of several pages is one line about them all; the names of others that begin the same stay', async () => {
    const slug = await brain()
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const own = await propose(slug, 'Contract of the flat of Joan… and the garden', [
      pageOp('p/a', text),
      pageOp('p/garden', 'The garden'),
    ])
    const others = [
      await propose(slug, 'Contract of the flat of Joan…', [
        pageOp('o/a', 'Contract of the flat of Joan Mas'),
      ]),
      await propose(slug, 'Contract of the…', [pageOp('o/b', 'Contract of the car')]),
      await propose(slug, 'Contract of the flat of Joan F', [
        pageOp('o/c', 'Contract of the flat of Joan Font'),
      ]),
    ]
    const page = await pageId(slug, 'p/a')
    const was = await everything()
    good(await purge(slug, 'p/a', [text]))
    const is = await everything()
    const of = (k: string) => was.get(k) ?? {}
    const changed = moved(was, is)
    const expected = [
      `brains ${of(`pages ${page}`).brain_id}`,
      `pages ${page}`,
      `page_revisions ${page} 1`,
      `proposals ${own.proposal.id}`,
      `proposal_ops ${own.proposal.id} 0`,
      ...[...was.keys()].filter(
        (k) =>
          (k.startsWith('wiki_log ') && of(k).proposal_id === own.proposal.id) ||
          (k.startsWith('events ') && of(k).target_id === own.proposal.id),
      ),
    ].sort()
    const its = (k: string) => !/^(page_sources|evidence|session_|trail_)/.test(k)
    assert.deepEqual(changed.filter(its), expected)
    assert.equal(is.get(`proposals ${own.proposal.id}`)?.title, '[purged]… and the garden')
    for (const o of others)
      assert.deepEqual(is.get(`proposals ${o.proposal.id}`), was.get(`proposals ${o.proposal.id}`))
  })

  describe('what had the words at a page that was merged goes too, whenever it was said', () => {
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const cut = `${text.slice(0, 30)}…`
    const merge = (
      slug: string,
      from: string,
      baseRevision: number,
      fromRevision: number,
      body = 'Merged.',
    ) => change(slug, { op: 'merge', address: 'p/a', from, baseRevision, fromRevision, body })
    // Against a revision that is not the last: it stays waiting, and nothing of it is written.
    const late = (slug: string) =>
      propose(slug, cut, [
        { op: 'edit', address: 'o/w', baseRevision: 1, body: `About ${text}.`, reason: 'R.' },
      ])
    const left = async (slug: string) => (await lines(slug)).filter((l) => /Contract/.test(l))

    it('proposed between two merges', async () => {
      const slug = await brain()
      await create(slug, 'p/a', text)
      await create(slug, 'o/w', 'The garden')
      await merge(slug, 'o/w', 1, 1)
      w.advance(200_000)
      await late(slug)
      w.advance(200_000)
      await create(slug, 'o/x', 'The door')
      await merge(slug, 'o/x', 2, 1)
      assert.ok((await left(slug)).length > 0)
      good(await purge(slug, 'p/a', [text]))
      assert.deepEqual(await left(slug), [])
    })

    it('after a merge whose revision was purged', async () => {
      const slug = await brain()
      await create(slug, 'p/a', 'The flat')
      await create(slug, 'o/w', 'The garden')
      await merge(slug, 'o/w', 1, 1, 'Phone 600123123.')
      w.advance(200_000)
      await late(slug)
      await change(slug, { op: 'edit', address: 'p/a', baseRevision: 2, title: text, body: 'Now this.' })
      good(await purge(slug, 'p/a', ['600123123'], [2]))
      good(await purge(slug, 'p/a', [text], [3]))
      assert.deepEqual(await left(slug), [])
    })
  })

  // Three ways for a page that had the words not to show them any more when it is purged with the one it was merged into.
  describe('a page that had the words, merged into the purged one: what a key wrote to it under them goes', () => {
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const cut = `${text.slice(0, 30)}…`
    const merged = async (slug: string, fromRevision: number, body: string) => {
      w.advance(200_000)
      await change(slug, { op: 'merge', address: 'p/a', from: 'o/w', baseRevision: 1, fromRevision, body })
      w.advance(200_000)
    }
    const flat = async () => {
      const slug = await brain()
      await create(slug, 'p/a', 'The flat')
      w.advance(200_000)
      return slug
    }
    const gone = async (slug: string) => {
      const found = async () => (await lines(slug)).filter((l) => /Contract/.test(l))
      assert.ok((await found()).length > 1)
      good(await purge(slug, 'p/a', [text], [2]))
      assert.deepEqual(await found(), [])
    }

    it('it was given another title before', async () => {
      const slug = await flat()
      await write(slug, 'New', [pageOp('o/w', text)])
      await change(slug, { op: 'edit', address: 'o/w', baseRevision: 1, title: 'Old', body: 'x' })
      w.advance(200_000)
      await write(slug, cut, [{ op: 'edit', address: 'o/w', baseRevision: 2, body: 'y', reason: 'R.' }])
      await merged(slug, 3, `Of ${text}.`)
      await gone(slug)
    })

    it('its revision was purged before, for something else', async () => {
      const slug = await flat()
      await write(slug, cut, [pageOp('o/w', text, 'Phone 600123123.')])
      await merged(slug, 1, `Of ${text}.`)
      good(await purge(slug, 'o/w', ['600123123'], [1]))
      await gone(slug)
    })

    it('they were only in the title of a source', async () => {
      const slug = await flat()
      const sources = [{ url: 'https://example.com/a', title: text }]
      await write(slug, cut, [{ ...pageOp('o/w', 'Keys'), sources }])
      await merged(slug, 1, 'Merged.')
      await gone(slug)
    })
  })

  // Approved by a person: no change says which page that line of the log is of, only the address.
  describe('an address the purged page left, now of another page: what was approved for that one stays', () => {
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const theirs = 'Contract of the flat of Joan Mas'
    const undo = async (id: string) =>
      good(await w.callWeb(web, 'POST', `/v1/wiki/changes/${id}/undo`, { comment: 'No.' }))
    const approved = async (slug: string, address: string) => {
      w.advance(200_000)
      const of = '(SELECT id FROM brains WHERE slug = $1)'
      await w.db.query(
        `INSERT INTO wiki_settings (brain_id, write_mode) VALUES (${of}, 'ask_first')
           ON CONFLICT (brain_id) DO UPDATE SET write_mode = 'ask_first'`,
        [slug],
      )
      const { proposal } = await propose(slug, theirs, [pageOp(address, theirs)])
      const { fingerprint } = good(await w.callWeb(web, 'GET', `/v1/proposals/${proposal.id}/review`)).body
      good(await w.callWeb(web, 'POST', `/v1/proposals/${proposal.id}/approve`, { fingerprint }))
      w.advance(200_000)
      const said = (await lines(slug)).filter((l) => l.includes(theirs))
      assert.ok(said.length > 2)
      return async () =>
        assert.deepEqual(
          (await lines(slug)).filter((l) => l.includes('Joan Mas') || l.includes('[purged] Mas')),
          said,
        )
    }

    it('it moved away, and the move was undone', async () => {
      const slug = await brain()
      await write(slug, 'New', [pageOp('p/a', text)])
      const ops = [{ op: 'move', address: 'p/a', to: 'o/x', baseRevision: 1, reason: 'R.' }]
      await undo((await write(slug, 'Moved', ops)).undo)
      const same = await approved(slug, 'o/x')
      good(await purge(slug, 'p/a', [text], [1]))
      await same()
    })

    it('its creation was undone', async () => {
      const slug = await brain()
      const { undo: made } = await write(slug, 'New', [pageOp('p/x', text)])
      const old = await pageId(slug, 'p/x')
      await undo(made)
      const same = await approved(slug, 'p/x')
      const body = { address: 'p/x', pageId: old, revisions: [1], text: [text], reason: 'P.' }
      good(await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, body))
      await same()
    })
  })

  it('a page made at the address of another that was undone: what was said before of the other stays', async () => {
    const slug = await brain()
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const theirs = 'Contract of the flat of Joan Mas'
    const other = await write(slug, theirs, [pageOp('o/x', theirs)])
    good(await w.callWeb(web, 'POST', `/v1/wiki/changes/${other.undo}/undo`, { comment: 'No.' }))
    const of = async () => (await lines(slug)).filter((l) => /Joan Mas|\[purged\] Mas/.test(l))
    const was = await of()
    assert.ok(was.length > 2)
    w.advance(200_000)
    await write(slug, 'New', [pageOp('o/x', text)])
    const { id } = (await w.db.one(
      'SELECT p.id FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 AND p.title = $2',
      [slug, text],
    )) as { id: string }
    const body = { address: 'o/x', pageId: id, revisions: [1], text: [text], reason: 'P.' }
    good(await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, body))
    assert.deepEqual(await of(), was)
  })

  it('nothing of another brain goes, with a page at the same address and the same words proposed for it', async () => {
    const [slug, other] = [await brain(), await brain()]
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const theirs = 'Contract of the flat of Joan Mas'
    await write(slug, 'New', [pageOp('p/a', text)])
    await write(other, theirs, [pageOp('p/a', theirs, `Not that of ${text}.`)])
    await propose(other, `${theirs}, again`, [
      { op: 'edit', address: 'p/a', baseRevision: 1, body: `Nor of ${text}.`, reason: 'R.' },
    ])
    // A line that no change stands for, as those from before v0.8, too.
    await w.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, kind, summary, pages, actor_id)
         SELECT 'log_older', brain_id, at, kind, $2, pages, actor_id FROM wiki_log
          WHERE brain_id = (SELECT id FROM brains WHERE slug = $1) AND 'p/a' = ANY(pages) LIMIT 1`,
      [other, `Older: ${theirs}`],
    )
    const was = await lines(other)
    assert.ok(was.some((l) => l.includes(`Older: ${theirs}`)))
    assert.ok(was.filter((l) => l.includes(theirs)).length > 4)
    good(await purge(slug, 'p/a', [text]))
    assert.deepEqual(await lines(other), was)
  })

  // The scrub reads 500 rows at a time.
  it('more rows than it reads at a time: none is left in any table', async () => {
    const slug = await brain()
    await create(slug, 'p/a', NAME)
    const { id } = (await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug])) as { id: string }
    const one = (await w.db.one("SELECT id FROM pages WHERE brain_id = $1 AND address = 'p/a'", [id]))?.id
    const by = (await w.db.one('SELECT author_id FROM page_revisions WHERE page_id = $1', [one]))?.author_id
    const [many, said] = [1203, `Of ${NAME}.`]
    const page =
      '(id, brain_id, address, type, title, summary, body, status, revision, created_at, updated_at)'
    const history =
      '(page_id, revision, address, type, title, summary, body, tags, status, kind, author_id, credential_id, created_at, reason)'
    for (const [sql, ...values] of [
      [
        `WITH p AS (INSERT INTO pages ${page} SELECT 'pg_' || $1 || i, $1, 'many/n' || i, 'topic', 'T', '', $3, 'current', 1, now(), now()
             FROM generate_series(1, $2::int) i RETURNING *)
         INSERT INTO page_revisions ${history}
           SELECT id, 1, address, type, title, summary, body, tags, status, 'import', $4, 'crd', now(), NULL FROM p`,
        id,
        many,
        said,
        by,
      ],
      // Many revisions of one page, and many operations of one proposal: its rows are in two readings or more.
      [
        `INSERT INTO page_revisions ${history}
           SELECT 'pg_' || $1 || 1, i + 1, 'many/n1', 'topic', 'T', '', 'B.', '{}', 'current', 'import', $4, 'crd', now(), $3
             FROM generate_series(1, $2::int) i`,
        id,
        many,
        said,
        by,
      ],
      [
        `INSERT INTO wiki_log (id, brain_id, at, kind, summary, pages, actor_id)
           SELECT 'log_' || $1 || i, $1, now(), k.kind, $3, '{}', $4 FROM generate_series(1, $2::int) i, (SELECT kind FROM wiki_log LIMIT 1) k`,
        id,
        many,
        said,
        by,
      ],
      [
        "INSERT INTO events (at, brain_id, kind, target_id, label) SELECT now(), $1, 'entry.saved', 'ent_' || i, $3 FROM generate_series(1, $2::int) i",
        id,
        many,
        said,
      ],
      [
        "INSERT INTO trail (at, brain_id, account_id, credential_id, kind, query) SELECT now(), $1, 'acc', 'crd', 'search', $3 FROM generate_series(1, $2::int) i",
        id,
        many,
        said,
      ],
    ] as [string, ...unknown[]][])
      await w.db.query(sql, values)
    const p = await propose(slug, 'Many', [pageOp('p/z', 'Many')])
    await w.db.query(
      `INSERT INTO proposal_ops SELECT (jsonb_populate_record(o, jsonb_build_object('idx', o.idx + i, 'op', o.op || jsonb_build_object('body', $2::text)))).*
         FROM proposal_ops o, generate_series(1, $3::int) i WHERE o.proposal_id = $1 AND o.idx = 0`,
      [p.proposal.id, said, many],
    )
    good(await purge(slug, 'p/a', [NAME]))
    for (const [table, column] of [
      ['pages', 'body'],
      ['page_revisions', 'body'],
      ['page_revisions', 'reason'],
      ['proposal_ops', 'op::text'],
      ['wiki_log', 'summary'],
      ['events', 'label'],
      ['trail', 'query'],
    ]) {
      const n = async (like: string) =>
        Number(
          (await w.db.one(`SELECT count(*) AS n FROM ${table} WHERE ${column} LIKE $1`, [`%${like}%`]))?.n,
        )
      assert.equal(await n(said), 0, `${table}.${column}`)
      assert.ok((await n('Of [purged].')) >= many, `${table}.${column}`)
    }
  })

  describe('the labels that do not say what they are of, and those of others', () => {
    const text = 'Contract of the flat of Joan Ferrer Vidal'
    const theirs = 'Contract of the flat of Joan Mas'
    const cut = 'Contract of the flat of Joan…'
    const labels = async (slug: string) => (await lines(slug)).filter((l) => /^(wiki|entry)\./.test(l))
    // How many say the start of what was purged.
    const said = async (slug: string) => (await labels(slug)).filter((l) => /Contract/.test(l)).length

    it('those of another brain stay, written and kept by the same keys, in the same minute, under the same name', async () => {
      const [slug, other] = [await brain(), await brain()]
      const own = await write(slug, cut, [pageOp('p/a', text)])
      const another = await write(other, cut, [pageOp('o/a', theirs)])
      await keep(own.undo)
      await keep(another.undo)
      const was = await labels(other)
      assert.equal(await said(slug), 2)
      assert.equal(await said(other), 2)
      good(await purge(slug, 'p/a', [text]))
      assert.deepEqual(await labels(other), was)
      // And what is there does not keep those of this brain.
      assert.equal(await said(slug), 0, (await labels(slug)).join('\n'))
    })

    it('the kept change of another page stays, under a name that begins the same', async () => {
      const slug = await brain()
      await keep((await write(slug, `${text.slice(0, 30)}…`, [pageOp('p/a', text)])).undo)
      w.advance(600_000)
      const name = `${theirs.slice(0, 30)}…`
      await keep((await write(slug, name, [pageOp('o/a', theirs)])).undo)
      assert.equal(await said(slug), 4)
      good(await purge(slug, 'p/a', [text]))
      const left = (await labels(slug)).filter((l) => /Contract/.test(l))
      assert.equal(left.length, 2, (await labels(slug)).join('\n'))
      assert.ok(left.every((l) => l.includes(name)))
    })

    it('two kept in one minute under one name: whose is each cannot be told, and both stay', async () => {
      const slug = await brain()
      const one = await write(slug, cut, [pageOp('p/a', text)])
      const two = await write(slug, cut, [pageOp('o/a', theirs)])
      await keep(one.undo)
      await keep(two.undo)
      const was = await labels(slug)
      good(await purge(slug, 'p/a', [text]))
      assert.deepEqual(
        (await labels(slug)).filter((l) => /Contract/.test(l)),
        was.filter((l) => /Contract/.test(l)),
      )
      assert.equal(await said(slug), 4)
    })

    it('the correction left by undoing the change of another page stays', async () => {
      const slug = await brain()
      await propose(slug, `${text.slice(0, 29)}…`, [pageOp('p/a', text)])
      const other = await propose(slug, `${theirs.slice(0, 30)}…`, [pageOp('o/a', theirs)])
      good(await w.callWeb(web, 'POST', `/v1/wiki/changes/${other.undo}/undo`, { comment: 'No.' }))
      const correction = async () =>
        (
          await w.db.one(
            'SELECT e.label FROM wiki_changes c JOIN events e ON e.target_id = c.correction_id WHERE c.id = $1',
            [other.undo],
          )
        )?.label
      const was = await correction()
      assert.match(String(was), /Contract of the flat of Joan M/)
      good(await purge(slug, 'p/a', [text]))
      assert.equal(await correction(), was)
    })
  })
})
