// The logic of the journal screens (spec B6 «Journal»; T023–T024), without a browser: how authorship
// reads, which actions a person has on an entry (the same rules as the server's can(), so the web never
// offers what the API refuses, nor hides what it allows), what a correction is about, how relations read,
// how a choice of relation becomes the request, and the filters of Sessions.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  aboutOf,
  byline,
  byRun,
  conflictActions,
  correctionAbout,
  dayOf,
  entryPowers,
  isImplicit,
  journalDraftKey,
  mayDecide,
  mergeById,
  relateBody,
  relationWords,
  sessionLabel,
  sessionQuery,
  sessionWhat,
  statusWord,
  stepOf,
  withoutSummaryNote,
} from '../../web/src/lib/journal.ts'
import { plainText } from '../../web/src/lib/markdown.ts'

const eric = { id: 'acc_eric', name: 'Eric' }

describe('byline', () => {
  it('names the agent and the person it writes for, as the spec says it', () => {
    assert.equal(
      byline({ author: eric, onBehalf: null, client: 'Claude Code', ref: null }),
      'Claude Code of Eric',
    )
    assert.equal(
      byline({
        author: { id: 'acc_f', name: 'RSC Factory' },
        onBehalf: eric,
        client: 'narrator',
        ref: 'run r_x, step 3',
      }),
      'RSC Factory (run r_x, step 3) on behalf of Eric',
    )
    assert.equal(byline({ author: eric, onBehalf: null, client: 'web', ref: null }), 'Eric, in the web')
    assert.equal(byline({ author: eric, onBehalf: null, client: null, ref: null }), 'Eric')
    assert.equal(
      byline({
        author: { id: 'a', name: 'RSC Factory' },
        onBehalf: null,
        client: 'narrator',
        ref: 'run r_1',
      }),
      'narrator of RSC Factory (run r_1)',
    )
  })
})

describe('entryPowers: the same rules as the server', () => {
  const entry = (o: Partial<{ type: string; state: string; authorId: string }> = {}) => ({
    type: 'learning',
    state: 'active',
    authorId: 'acc_ana',
    ...o,
  })
  const as = (role: string | null, me = 'acc_eric', archived = false) => ({ role, me, archived })

  it('a reader has no action at all', () => {
    const p = entryPowers(entry({ authorId: 'acc_rita' }), as('reader', 'acc_rita'))
    assert.deepEqual(Object.values(p).filter(Boolean), [])
  })

  it('a contributor corrects, dates and forgets only their own entries; relates and adds corrections', () => {
    const own = entryPowers(entry({ authorId: 'acc_ana' }), as('contributor', 'acc_ana'))
    assert.equal(own.correct, true)
    assert.equal(own.forget, true)
    assert.equal(own.schedule, true)
    assert.equal(own.relate, true)
    assert.equal(own.addCorrection, true)
    assert.equal(own.pin, false)
    assert.equal(own.recover, false)
    const other = entryPowers(entry({ authorId: 'acc_bob' }), as('contributor', 'acc_ana'))
    assert.equal(other.correct, false)
    assert.equal(other.forget, false)
    assert.equal(other.schedule, false)
    assert.equal(other.relate, true)
  })

  it('a curator does everything on an active entry, and recovers a forgotten one', () => {
    const p = entryPowers(entry(), as('curator'))
    assert.deepEqual(
      Object.entries(p)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .sort(),
      ['addCorrection', 'correct', 'forget', 'pin', 'relate', 'schedule'],
    )
    const gone = entryPowers(entry({ state: 'forgotten' }), as('curator'))
    assert.deepEqual(
      Object.entries(gone)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .sort(),
      ['addCorrection', 'recover'],
    )
    // Recovering is for curators only.
    assert.equal(
      entryPowers(entry({ state: 'forgotten', authorId: 'acc_ana' }), as('contributor', 'acc_ana')).recover,
      false,
    )
  })

  it('an archived brain is read-only for everyone, and a purged entry has no action', () => {
    assert.deepEqual(Object.values(entryPowers(entry(), as('curator', 'acc_eric', true))).filter(Boolean), [])
    const purged = entryPowers(entry({ state: 'purged' }), as('curator'))
    assert.equal(purged.correct || purged.forget || purged.recover || purged.pin || purged.relate, false)
  })
})

describe('what a correction is about, and its other references', () => {
  it('reads page:, entry: and keeps the rest', () => {
    assert.deepEqual(aboutOf(['page:style/intros', 'https://x.test/a', 'commit 1a2b']), {
      page: 'style/intros',
      entry: null,
      rest: ['https://x.test/a', 'commit 1a2b'],
    })
    assert.deepEqual(aboutOf(['entry:ent_1']), { page: null, entry: 'ent_1', rest: [] })
    assert.deepEqual(aboutOf([]), { page: null, entry: null, rest: [] })
  })
})

describe('relations in words', () => {
  const other = { id: 'ent_2', title: 'Ten seconds', type: 'learning', state: 'active' }
  it('says the relation from this entry’s side, and what waits', () => {
    assert.equal(
      relationWords({ kind: 'contradicts', direction: 'out', status: 'active', other }),
      'Contradicts',
    )
    assert.equal(
      relationWords({ kind: 'contradicts', direction: 'in', status: 'active', other }),
      'Contradicted by',
    )
    assert.equal(
      relationWords({ kind: 'supersedes', direction: 'out', status: 'active', other }),
      'Supersedes',
    )
    assert.equal(
      relationWords({ kind: 'supersedes', direction: 'in', status: 'active', other }),
      'Superseded by',
    )
    assert.equal(
      relationWords({ kind: 'not_related', direction: 'in', status: 'active', other }),
      'Not related to',
    )
    assert.equal(
      relationWords({ kind: 'supersedes', direction: 'in', status: 'pending_person', other }),
      'Superseded by (an agent asked; waits for a person)',
    )
    assert.equal(
      relationWords({ kind: 'supersedes', direction: 'out', status: 'rejected', other }),
      'Supersedes (turned down)',
    )
  })

  it('turns a choice into the request: this entry first, unless the other one wins', () => {
    assert.deepEqual(relateBody('contradicts', 'a', 'b'), { from: 'a', to: 'b', kind: 'contradicts' })
    assert.deepEqual(relateBody('supersedes', 'a', 'b'), { from: 'a', to: 'b', kind: 'supersedes' })
    assert.deepEqual(relateBody('superseded', 'a', 'b'), { from: 'b', to: 'a', kind: 'supersedes' })
    assert.deepEqual(relateBody('not_related', 'a', 'b'), { from: 'a', to: 'b', kind: 'not_related' })
  })
})

describe('sessions', () => {
  it('a session without a purpose says what it is', () => {
    assert.equal(sessionLabel({ purpose: 'Intros', day: null }), 'Intros')
    assert.equal(sessionLabel({ purpose: '', day: null }), 'Session with no purpose given')
    // E2E finding 6: with no purpose, the first line of the summary names it.
    assert.equal(
      sessionLabel({ purpose: '', day: null, summary: '\n## Quantization papers read\n\nMore below.' }),
      'Quantization papers read',
    )
    assert.equal(sessionLabel({ purpose: 'Intros', day: null, summary: 'Other words' }), 'Intros')
    assert.match(sessionLabel({ purpose: '', day: null, summary: 'x'.repeat(200) }), /^x{89}…$/)
    assert.equal(sessionLabel({ purpose: '', day: null, summary: '  ' }), 'Session with no purpose given')
  })

  // The final review of B6: one name for the session a key gets by writing without opening one.
  it('work without a session is «Unnamed work · <client>»; in the web, «Web edits · <person>»', () => {
    assert.equal(
      sessionLabel({ purpose: 'implicit', day: '2026-10-29', client: 'claude-code/2.1.3', author: eric }),
      'Unnamed work · Claude Code',
    )
    assert.equal(sessionLabel({ purpose: '', day: '2026-10-29', client: null }), 'Unnamed work · an agent')
    assert.equal(
      sessionLabel({ purpose: '', day: '2026-10-29', client: 'web', author: eric }),
      'Web edits · Eric',
    )
    assert.equal(
      sessionLabel({ purpose: '', day: '2026-10-29', client: 'web', who: 'Ana' }),
      'Web edits · Ana',
    )
  })

  it('filters become the query, empty ones left out and uncompiled as 1', () => {
    assert.deepEqual(
      sessionQuery({
        status: 'open',
        client: '',
        author: 'acc_1',
        type: '',
        ref: ' r_7 ',
        from: '2026-10-01',
        to: '2026-10-02',
        uncompiled: '1',
      }),
      {
        status: 'open',
        author: 'acc_1',
        ref: 'r_7',
        // Whole days where the person is (round 3): from the start of the 1st to the end of the 2nd.
        from: new Date(2026, 9, 1).toISOString(),
        to: new Date(new Date(2026, 9, 3).getTime() - 1).toISOString(),
        uncompiled: '1',
      },
    )
    assert.deepEqual(sessionQuery({ uncompiled: '' }), {})
  })

  it('a later page adds what the first does not already hold', () => {
    const a = [{ id: '1' }, { id: '2' }]
    assert.deepEqual(
      mergeById(a, [{ id: '2' }, { id: '3' }]).map((x) => x.id),
      ['1', '2', '3'],
    )
  })
})

describe('dates and drafts', () => {
  it('a date field shows the day of a date-only value, in UTC as it is kept', () => {
    assert.equal(dayOf('2026-11-30T00:00:00.000Z'), '2026-11-30')
    assert.equal(dayOf(null), '')
  })

  it('a draft key is per person, brain and thing, in hex (no word a secret guard refuses)', () => {
    const k = journalDraftKey('acc_1', 'yt', 'entry:ent_code')
    assert.match(k, /^journal\.[0-9a-f]{8}$/)
    assert.notEqual(k, journalDraftKey('acc_2', 'yt', 'entry:ent_code'))
    assert.notEqual(k, journalDraftKey('acc_1', 'yt', 'correction'))
  })
})

// Review of PR20: what a person met using the journal.
describe('review of PR20', () => {
  it('a preview keeps underscores and dots inside words: identifiers read as written', () => {
    for (const id of ['past_due', 'stripe_invoice_id', 'invoices.retry_at']) {
      assert.equal(plainText(`The status is ${id} now.`), `The status is ${id} now.`)
    }
    // Emphasis around words still goes.
    assert.equal(plainText('_really_ and __bold__ and *this*'), 'really and bold and this')
  })

  it('the session of a day has the same name whatever form its day comes in', () => {
    for (const day of ['2026-10-29', '2026-10-29T00:00:00.000Z', 'nonsense'])
      assert.equal(sessionLabel({ purpose: 'implicit', day, client: 'codex' }), 'Unnamed work · Codex', day)
  })

  it('superseding an entry or dismissing a correction: its author or a curator, as the server decides', () => {
    const contributor = { role: 'contributor', me: 'acc_ana', archived: false }
    const curator = { role: 'curator', me: 'acc_eric', archived: false }
    const mine = { authorId: 'acc_ana', type: 'learning' }
    const bobs = { authorId: 'acc_bob', type: 'learning' }
    const ericsCorrection = { authorId: 'acc_eric', type: 'correction' }
    assert.equal(mayDecide(mine, contributor), true)
    assert.equal(mayDecide(bobs, contributor), false)
    assert.equal(mayDecide(bobs, curator), true)
    assert.equal(mayDecide(mine, { ...contributor, archived: true }), false)
    assert.equal(mayDecide(mine, { ...contributor, role: 'reader' }), false)
    // A conflict between Ana's entry and Eric's correction, read by Ana: she may keep the correction (hers
    // loses), not keep hers (his would be superseded), and not dismiss it (it is a correction not hers).
    assert.deepEqual(conflictActions({ from: mine, to: ericsCorrection }, contributor), {
      keepFrom: false,
      keepTo: true,
      notRelated: false,
    })
    assert.deepEqual(conflictActions({ from: mine, to: bobs }, contributor), {
      keepFrom: false,
      keepTo: true,
      notRelated: true,
    })
    assert.deepEqual(conflictActions({ from: mine, to: ericsCorrection }, curator), {
      keepFrom: true,
      keepTo: true,
      notRelated: true,
    })
  })

  it('the author of a correction keeps it against what an agent asked; nothing asked, nothing offered', () => {
    const eric = { role: 'contributor', me: 'acc_eric', archived: false }
    const anas = { authorId: 'acc_ana', type: 'learning' }
    const ericsCorrection = { authorId: 'acc_eric', type: 'correction' }
    // An agent asked that Ana's entry supersede Eric's correction: it waits for a person.
    const waiting = { kind: 'supersedes', status: 'pending_person' }
    assert.deepEqual(conflictActions({ from: anas, to: ericsCorrection, relation: waiting }, eric), {
      keepFrom: true,
      keepTo: true,
      notRelated: true,
    })
    // A plain contradiction: keeping his correction would supersede Ana's entry, which is not his.
    const contra = { kind: 'contradicts', status: 'active' }
    assert.deepEqual(conflictActions({ from: anas, to: ericsCorrection, relation: contra }, eric), {
      keepFrom: true,
      keepTo: false,
      notRelated: true,
    })
  })

  it('a code span reads as written in a preview', () => {
    assert.equal(
      plainText('Set `_id` and call `__init__`, not _this_.'),
      'Set _id and call __init__, not this.',
    )
    assert.equal(plainText('Use ``a `b` _c_`` here'), 'Use a `b` _c_ here')
  })
})

// PR26, the usage pass: in a new brain the form asked for a page that could not exist yet, and sending
// put the keyboard on an empty picker. With no page in the wiki it starts on «Nothing in particular».
describe('what a new correction is about, at first', () => {
  it('what the person came from wins; then a page if the wiki has any; else nothing in particular', () => {
    assert.equal(correctionAbout({ fromEntry: 'ent_1', fromPage: '', pages: 0 }), 'entry')
    assert.equal(correctionAbout({ fromEntry: '', fromPage: 'a/b', pages: 0 }), 'page')
    assert.equal(correctionAbout({ fromEntry: '', fromPage: '', pages: 12 }), 'page')
    assert.equal(correctionAbout({ fromEntry: '', fromPage: '', pages: 0 }), 'nothing')
    // Not known yet (the brain is loading): a page, as before.
    assert.equal(correctionAbout({ fromEntry: '', fromPage: '', pages: undefined }), 'page')
  })
})

// Review of PR26: a purge removes the entry's text, its versions and its place in search; copies quoted
// elsewhere (a page, a proposal, a comment) are not swept (aplazado a la spec de privacidad). The words say
// exactly that, never «gone for good».
describe('the words of a purged entry', () => {
  it('say what is removed and what is not', async () => {
    const { T } = await import('../../web/src/text.ts')
    const w = T.journal.statePurged
    assert.doesNotMatch(w, /gone for good|for ever|forever/i)
    assert.match(w, /versions/)
    assert.match(w, /search/)
    assert.match(w, /quoted elsewhere/)
  })
})

describe('sessions the web or a key opened by writing (e2e finding 6)', () => {
  it('are ongoing, never open and waiting for a summary', () => {
    const implicit = { status: 'open', day: '2026-10-29' }
    assert.equal(isImplicit(implicit), true)
    assert.equal(isImplicit({ status: 'open', day: null }), false)
    assert.equal(isImplicit({ status: 'closed', day: '2026-10-29' }), false)
    assert.equal(statusWord(implicit, { open: 'Open' }), 'Ongoing')
    assert.equal(statusWord({ status: 'open', day: null }, { open: 'Open' }), 'Open')
    assert.match(withoutSummaryNote(implicit, 'still open', 'closed'), /no summary is expected/)
    assert.equal(withoutSummaryNote({ status: 'open', day: null }, 'still open', 'closed'), 'still open')
    assert.equal(withoutSummaryNote({ status: 'closed', day: null }, 'still open', 'closed'), 'closed')
  })
})

describe('a session by what it did (spec web-decidir-brain-factory, B6)', () => {
  const run = { purpose: 'Implementer of the store', day: null, ref: 'run r_1, step 3' }
  it('a run names every session by its role: it goes by the last thing it wrote, the role after it', () => {
    assert.deepEqual(sessionWhat({ ...run, headline: 'The cart keeps its **total**' }), {
      title: 'The cart keeps its total',
      as: 'Implementer of the store',
    })
    assert.deepEqual(sessionWhat({ ...run, headline: null }), { title: 'Implementer of the store', as: null })
  })
  it('what a person or an agent called it stays; one with no name goes by what it wrote', () => {
    const named = { purpose: 'Fix the emails', day: null, ref: null, headline: 'Sent twice' }
    assert.deepEqual(sessionWhat(named), { title: 'Fix the emails', as: null })
    assert.deepEqual(sessionWhat({ ...named, purpose: '' }), { title: 'Sent twice', as: null })
    assert.deepEqual(sessionWhat({ ...named, purpose: '', day: '2026-10-29', client: 'Codex' }), {
      title: 'Sent twice',
      as: null,
    })
    const mention = { ...named, ref: 'repo web, branch emails, run r_0b' }
    assert.equal(sessionWhat(mention).title, 'Fix the emails', 'a reference that mentions a run is no run')
    const web = { purpose: '', day: '2026-10-29', client: 'web', author: eric, ref: null, headline: 'x' }
    assert.equal(sessionWhat(web).title, 'Web edits · Eric')
    assert.ok(sessionWhat({ ...named, purpose: '', headline: 'word '.repeat(60) }).title.length <= 90)
  })
  it('the sessions of a run that follow each other go together; the others stay alone and in order', () => {
    const s = (id: string, ref: string | null) => ({ id, ref })
    const list = [
      s('a', 'run r_1, step 2'),
      s('b', 'run r_1 step 1'),
      s('c', null),
      s('d', 'run r_1'),
      s('e', 'x'),
    ]
    assert.deepEqual(
      byRun(list).map((g) => [g.run, g.items.map((i) => i.id).join('')]),
      [
        ['r_1', 'ab'],
        [null, 'c'],
        ['r_1', 'd'],
        [null, 'e'],
      ],
    )
    assert.deepEqual(
      [stepOf('run r_1, step 3'), stepOf('run r_1 step 2'), stepOf('issue 4'), stepOf(null)],
      ['3', '2', null, null],
    )
  })
})
