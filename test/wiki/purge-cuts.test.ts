// A purge takes away the copies of a text that were cut too (last review of v0.12.0): the name of a proposal, a line of
// the log and a label of the activity keep only the start of a long title, and the start of a name is enough to know
// whose it is. What ends in «…» and is of something else is left as it is.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { Cuts } from '../../src/domain/wiki/cuts.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('the start of a purged text, where a cut left it', () => {
  // What is left of `text`, once `learnt` said where each purged text stood whole.
  const left = (texts: string[], text: string, o: { full?: boolean; learnt?: string[] } = {}) => {
    const cuts = new Cuts(texts)
    for (const l of o.learnt ?? [])
      for (const [i, t] of texts.entries()) if (l.includes(t)) cuts.learn(l, l.indexOf(t), i)
    let out = text
    for (const s of cuts.find(text, o.full ?? false, []).reverse())
      out = `${out.slice(0, s.from)}#${out.slice(s.to)}`
    return out
  }
  const NAME = 'Maria Quintana'

  it('goes from the first letter of its second word that says something', () => {
    assert.equal(left([NAME], 'New page: Maria Quint…'), 'New page: #')
    assert.equal(left([NAME], 'New page: MARIA q…'), 'New page: #')
    assert.equal(left([NAME], 'Rooms of Maria Quint...'), 'Rooms of #')
    assert.equal(
      left([NAME], 'Undone: Maria Quin… (1 waiting part discarded)'),
      'Undone: # (1 waiting part discarded)',
    )
    assert.equal(left([NAME], 'Rooms of Maria Quin', { full: true }), 'Rooms of #')
    assert.equal(left(['Report on the flat of Maria'], 'Approved: Report on the fl…'), 'Approved: #')
    // An accent the cut left out, or half a letter.
    assert.equal(left(['Ana Óscarez'], 'Ana O…'), '#')
    assert.equal(left(['Ana 🦊fox'], `Ana \ufffd`, { full: true }), 'Ana \ufffd')
  })

  it('a word alone stays, and so does what is not cut or goes on in another way', () => {
    for (const [text, said] of [
      [NAME, 'New page: Maria…'],
      [NAME, 'New page: Maria Quint'],
      [NAME, 'New page: Mariana Quint…'],
      [NAME, 'New page: Maria Puig…'],
      [NAME, 'New page: Annamaria Quint…'],
      ['Installation of the boiler of Ana', 'Guide to the installation…'],
      ['Installation of the boiler of Ana', 'Guide to the installation of the…'],
      ['Installation of the boiler of Ana', 'Guide to the installati…'],
      ['Torres', 'We live in the torre…'],
      ['Quintana', 'The quinta…'],
      ['12345678Z', 'It cost 1234…'],
    ] as const)
      assert.equal(left([text], said), said)
  })

  it('one word goes when the one before it is that of where it stood whole, or from its eighth letter', () => {
    const learnt = ['Rules for the flat of Maria Quintana and others']
    assert.equal(left(['Quintana'], 'New page: Maria Quint…', { learnt }), 'New page: Maria #')
    assert.equal(left(['Quintana'], 'New page: Maria Q…', { learnt }), 'New page: Maria #')
    assert.equal(left(['Quintana'], 'New page: Maria Quint…'), 'New page: Maria Quint…')
    assert.equal(left(['Quintana'], 'The nice Quint…', { learnt }), 'The nice Quint…')
    assert.equal(left(['Quintanilla'], 'The Quintanil…'), 'The #')
    assert.equal(left(['12345678Z'], 'The id 12345…'), 'The id #')
  })

  it('the second piece of a text purged in two, however little of it is left, also when a word was parted', () => {
    const whole = 'Rules for the common stores and whoever works in them'
    for (const at of [20, 23, 24, 32]) {
      const pieces = [whole.slice(0, at), whole.slice(at)].map((p) => p.trim())
      const second = whole.indexOf(pieces[1] as string, at)
      const cuts = new Cuts(pieces)
      cuts.learn(whole, second, 1)
      const said = `${whole.slice(0, second + 1)}…`
      const word = whole.slice(second).split(' ')[0] as string
      const found = cuts.find(said, false, [{ from: 0, to: (pieces[0] as string).length }])
      // «the common…» says something from its fourth letter: «t» alone says nothing.
      if (['the', 'and'].includes(word)) assert.deepEqual(found, [])
      else assert.deepEqual([found[0]?.from, found[0]?.to], [second, said.length], pieces.join('|'))
    }
  })

  it('what somebody else wrote says as much of it as it goes on after, and a cut copy says nothing', () => {
    const cuts = new Cuts([`${NAME} Puig`])
    assert.deepEqual(cuts.own(['The flat of Maria Quintanilla'], []), ['Maria Quintan'.length])
    assert.deepEqual(cuts.own(['Maria Quin'], []), ['Maria Quin'.length])
    for (const said of ['Maria Quin…', 'Of Maria Quint… (1 part)'])
      assert.deepEqual(cuts.own([said], []), [0])
    assert.deepEqual(cuts.own(['Maria Quin'], [10]), [0])
  })

  it('a text that says itself again and again takes no longer for it', () => {
    const cuts = new Cuts(['ab '.repeat(166).trim()])
    const at = performance.now()
    cuts.find(`${'ab '.repeat(40_000)}…`, false, [])
    assert.ok(performance.now() - at < 2000)
  })
})

describe('a purge and the copies that were cut', { skip: skipPg }, () => {
  let w: World
  let web: string
  let ana: { id: string; key: string }
  let reader: { id: string; key: string }
  let slugs = 0
  const good = <T extends { status: number; text: string }>(r: T): T => {
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
    return r
  }
  before(async () => {
    w = await world()
    web = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    ana = await w.person('Ana')
    reader = await w.person('Rita')
  })
  after(async () => w?.close())

  const brain = async () => {
    slugs += 1
    const slug = `cut${slugs}`
    good(await w.callWeb(web, 'POST', '/v1/brains', { slug, purpose: 'Cuts.' }))
    await w.member(slug, ana.id, 'contributor')
    await w.member(slug, reader.id, 'reader')
    return slug
  }
  // A page proposed with this title, and the name the proposal is given.
  const propose = async (slug: string, address: string, title: string, name: string) => {
    const note = good(
      await w.call(ana.key, 'POST', `/v1/brains/${slug}/entries`, {
        type: 'note',
        title: `N ${address}`,
        content: 'x',
      }),
    ).body as { receipt: { entryId: string } }
    const r = good(
      await w.call(ana.key, 'POST', `/v1/brains/${slug}/proposals`, {
        title: name,
        reason: 'R.',
        ops: [
          {
            op: 'create',
            address,
            type: 'topic',
            title,
            summary: '',
            body: `B ${address}.`,
            reason: 'R.',
            sources: [{ entryId: note.receipt.entryId }],
          },
        ],
      }),
    ).body as { proposal: { id: string; status: string } }
    if (r.proposal.status === 'pending')
      good(await w.callWeb(web, 'POST', `/v1/proposals/${r.proposal.id}/approve`, {}))
    return r.proposal.id
  }
  const purge = (slug: string, address: string, text: string[]) =>
    w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, {
      address,
      revisions: [1],
      text,
      reason: 'Private.',
    })
  // Every text the wiki of a brain keeps, and its activity.
  const kept = async (slug: string) => {
    const id = (await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id
    const out: string[] = []
    for (const [t, where] of [
      ['pages', 'brain_id = $1'],
      ['page_revisions', 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)'],
      ['proposals', 'brain_id = $1'],
      ['proposal_ops', 'proposal_id IN (SELECT id FROM proposals WHERE brain_id = $1)'],
      ['wiki_log', 'brain_id = $1'],
      ['events', 'brain_id = $1'],
      ['evidence', 'brain_id = $1'],
    ])
      for (const { r } of await w.db.query<{ r: Json }>(
        `SELECT to_jsonb(x) - 'search' AS r FROM ${t} x WHERE ${where}`,
        [id],
      ))
        out.push(`${t} ${JSON.stringify(r)}`)
    return out
  }
  const START = 'Rule on the use of the flat of Maria Quintana Puig and of whoever lives in it with her, '
  const LONG = `${START.repeat(8).slice(0, 690)} the end`

  it('the name of the proposal, the line of the log and the labels: nobody reads the start of the title', async () => {
    const slug = await brain()
    // As v0.12.0 named them in the web, as an agent may, and one that a label and an undo cut again.
    await propose(slug, 'p/a', LONG, `New page: ${LONG.slice(0, 179)}…`)
    await propose(slug, 'p/b', 'Other', `${LONG.slice(0, 197)}...`)
    await propose(slug, 'p/c', 'Another', LONG.slice(0, 200))
    assert.match((await kept(slug)).join('\n'), /Rule on the use/)
    good(await purge(slug, 'p/a', [LONG.slice(0, 500), LONG.slice(500)]))
    const log = good(await w.call(reader.key, 'GET', `/v1/brains/${slug}/wiki/log`))
    assert.match(log.text, /New page: \[purged\]/)
    for (const text of [log.text, ...(await kept(slug))])
      assert.doesNotMatch(text, /Rule on|use of the|flat|Maria|Quint/, text)
  })

  it('a title purged in two pieces, cut a letter into the second', async () => {
    for (const at of [100, 101, 131]) {
      const slug = await brain()
      const title = LONG.slice(0, 260).trim()
      await propose(slug, 'p/a', title, `New: ${title.slice(0, at + 12)}…`)
      good(await purge(slug, 'p/a', [title.slice(0, at).trim(), title.slice(at).trim()]))
      const all = (await kept(slug)).join('\n')
      assert.doesNotMatch(all, /Rule on|Maria|Quint|whoever|lives/)
      assert.match(all, /New: \[purged\]/)
    }
  })

  it('only a name of the title is purged, and it fell on the cut', async () => {
    for (const text of ['Maria Quintana Puig', 'Quintana']) {
      const slug = await brain()
      const before = START.indexOf('Quint')
      const title = `${START}for a year`
      await propose(slug, 'p/a', title, `New page: ${title.slice(0, before + 3)}…`)
      good(await purge(slug, 'p/a', [text]))
      const all = (await kept(slug)).join('\n')
      assert.doesNotMatch(all, /Qui/)
      assert.match(all, /New page: Rule on the use of the flat of (Maria )?\[purged\]/)
    }
  })

  it('a label cut at its 200 and a line of the log at its 500, with no mark that says so', async () => {
    const slug = await brain()
    const lead = 'x'.repeat(150)
    const id = await propose(slug, 'p/a', `${START} a`, `${lead} ${START.slice(0, 49)}`)
    await w.db.query('UPDATE wiki_log SET summary = $2 WHERE proposal_id = $1', [
      id,
      `${'y '.repeat(228)}${START.slice(0, 44)}`,
    ])
    assert.equal(
      (await w.db.one('SELECT length(summary) AS n FROM wiki_log WHERE proposal_id = $1', [id]))?.n,
      500,
    )
    const cut = await w.db.query('SELECT label FROM events WHERE target_id = $1 AND length(label) = 200', [
      id,
    ])
    assert.ok(cut.length > 0)
    good(await purge(slug, 'p/a', ['Maria Quintana Puig', 'the use of the flat']))
    assert.doesNotMatch((await kept(slug)).join('\n'), /Maria|flat/)
  })

  it('the page was given another title that begins the same: what was cut of the first one goes all the same', async () => {
    const slug = await brain()
    await propose(slug, 'p/a', LONG, `New page: ${LONG.slice(0, 179)}…`)
    const again = `${LONG.slice(0, 300)}, without a name`
    good(
      await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, {
        op: 'edit',
        address: 'p/a',
        baseRevision: 1,
        title: again,
        reason: 'R.',
      }),
    )
    good(await purge(slug, 'p/a', [LONG.slice(0, 500), LONG.slice(500)]))
    const all = await kept(slug)
    assert.ok(all.some((r) => r.startsWith('pages ') && r.includes(again)))
    assert.doesNotMatch(all.filter((r) => /^(proposals|wiki_log|events)/.test(r)).join('\n'), /Rule on/)
  })

  it('a second purge knows the text was cut, though the first left it shorter', async () => {
    const slug = await brain()
    const name = 'Aurelia Montenegro Vilanova'
    const id = await propose(slug, 'p/a', `Of ${name}, and ${START}`, 'A name')
    await w.db.query('UPDATE events SET label = $2 WHERE target_id = $1', [
      id,
      `Of ${name}, ${'z '.repeat(63)}${START.slice(0, 42)}`,
    ])
    assert.equal((await w.db.one('SELECT length(label) AS n FROM events WHERE target_id = $1', [id]))?.n, 200)
    good(await purge(slug, 'p/a', [name]))
    const label = async () =>
      String((await w.db.one('SELECT label FROM events WHERE target_id = $1', [id]))?.label)
    assert.match(await label(), /Maria Quint…$/)
    good(await purge(slug, 'p/a', ['Maria Quintana']))
    assert.match(await label(), /of the flat of \[purged\]$/)
  })

  it('what an older version left is finished by purging again, and a text that is nowhere is still refused', async () => {
    const slug = await brain()
    await propose(slug, 'p/a', LONG.slice(0, 400), `New page: ${LONG.slice(0, 150)}…`)
    await propose(slug, 'p/b', 'Other', 'Rule on the use of the flat of Mar…')
    // Not purged yet, a text that is only the start of what is there was mistyped.
    const wrong = await purge(slug, 'p/a', ['Rule on the use of the flat of Marta Soler'])
    assert.equal(wrong.status, 409, wrong.text)
    // As v0.11.0 left it.
    await w.db.query(
      "UPDATE page_revisions SET title = '[purged]', body = '', purged_at = now() WHERE page_id IN (SELECT p.id FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1)",
      [slug],
    )
    await w.db.query('UPDATE proposal_ops SET op = op || \'{"title": "[purged]"}\'')
    await w.db.query("UPDATE pages SET title = '[purged]' WHERE address = 'p/a'")
    good(await purge(slug, 'p/a', [LONG.slice(0, 400)]))
    assert.doesNotMatch((await kept(slug)).join('\n'), /Rule on|Maria/)
  })

  it('not one row of anybody else changes, though it ends in «…», or begins the same', async () => {
    const slug = await brain()
    await propose(slug, 'p/a', LONG, `New page: ${LONG.slice(0, 179)}…`)
    // The title of another page begins with the same 300 characters: what was cut of it is of it.
    const twin = `${LONG.slice(0, 300)} written for somebody else`
    const others = [
      await propose(slug, 'o/twin', twin, `New page: ${twin.slice(0, 179)}…`),
      await propose(slug, 'o/word', 'A rule…', 'What the rule…'),
      await propose(slug, 'o/on', 'More on it…', 'A rule on the…'),
      await propose(slug, 'o/maria', 'Maria…', 'Rooms of Maria...'),
      await propose(slug, 'o/full', 'F', `${'word '.repeat(39)}Rule`),
    ]
    await w.db.query(
      'UPDATE wiki_settings SET guide = $1 WHERE brain_id = (SELECT id FROM brains WHERE slug = $2)',
      ['Each rule… has a page, and so on...', slug],
    )
    const of = async () => {
      const ids = await w.db.query("SELECT id FROM pages WHERE address LIKE 'o/%'")
      const its = [...others, ...ids.map((r) => String(r.id))]
      return (await kept(slug)).filter((r) => its.some((id) => r.includes(id))).sort()
    }
    const was = await of()
    assert.ok(was.length > 25, String(was.length))
    good(await purge(slug, 'p/a', [LONG.slice(0, 500), LONG.slice(500)]))
    assert.deepEqual(await of(), was)
    const guide = await w.db.one(
      'SELECT guide FROM wiki_settings s JOIN brains b ON b.id = s.brain_id WHERE slug = $1',
      [slug],
    )
    if (guide) assert.equal(guide.guide, 'Each rule… has a page, and so on...')
  })
})
