// What a purge of a proposal reaches in a brain that came from another installation (review of v0.10.0, third round). A
// faithful export carries no changes of «Review later», so there the undos of a proposal are told by what they left: the
// notes of their revisions, their lines of the log and their corrections. With an export the real v0.9.0 made
// (test/fixtures/v0.9.0-undos.make.ts), whose undos of undos do not say which proposal they came from, and with one of
// this version. After purging, nothing of it is left, whoever looks.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, describe, it } from 'node:test'
import { importTree } from '../../src/ops/import/import.ts'
import { type FileTree, treeFromZip } from '../../src/ops/import/tree.ts'
import { undosWithTheirProposal } from '../../src/ops/import/undos.ts'
import { download } from '../helpers/download.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { updatedFromV09 } from '../helpers/v09.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const V09 = new URL('../fixtures/v0.9.0-undos.zip', import.meta.url)

describe('a purge in a brain that was imported', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let web: string
  let n = 0
  before(async () => {
    w = await world()
    cora = await w.person('Cora', { isAdmin: true })
    web = await w.web(cora.id)
  })
  after(async () => w.close())

  const bring = async (tree: FileTree): Promise<string> => {
    n += 1
    const slug = `in-${n}`
    await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'Arrives.' })
    await importTree({ db: w.db, clock: w.clock, who: await principalOfSession(w, web) }, slug, tree, {
      from: 'old.zip',
    })
    return slug
  }
  const purgeAll = async (slug: string) => {
    for (const p of await w.db.query(
      'SELECT p.id FROM proposals p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1',
      [slug],
    )) {
      const r = await w.callWeb(web, 'POST', `/v1/proposals/${p.id}/purge`, { reason: 'Personal data.' })
      assert.equal(r.status, 200, r.text)
    }
  }
  const left = async (slug: string, word: string) =>
    (
      await w.db.query<{ at: string }>(
        `WITH b AS (SELECT id FROM brains WHERE slug = $1)
         SELECT 'wiki_log' AS at FROM wiki_log WHERE brain_id = (TABLE b) AND concat_ws(' ', summary, reason) ILIKE $2
         UNION ALL SELECT 'page_revisions' FROM page_revisions r JOIN pages p ON p.id = r.page_id
           WHERE p.brain_id = (TABLE b) AND concat_ws(' ', r.reason, r.note) ILIKE $2
         UNION ALL SELECT 'proposals' FROM proposals WHERE brain_id = (TABLE b) AND concat_ws(' ', title, reason) ILIKE $2
         UNION ALL SELECT 'entries' FROM entries WHERE brain_id = (TABLE b) AND concat_ws(' ', title, content) ILIKE $2
         UNION ALL SELECT 'entry_revisions' FROM entry_revisions r JOIN entries e ON e.id = r.entry_id
           WHERE e.brain_id = (TABLE b) AND concat_ws(' ', r.title, r.content) ILIKE $2`,
        [slug, `%${word}%`],
      )
    ).map((x) => x.at)

  // The second time its ids are taken, so every one is made new and what names them follows.
  it('from v0.9.0, once and again: every undo has its proposal, and nothing of a purged one is left', async () => {
    for (const time of [1, 2]) {
      const slug = await bring(treeFromZip(await readFile(V09)))
      const lost = await w.db.query(
        `SELECT l.summary FROM wiki_log l JOIN brains b ON b.id = l.brain_id
          WHERE b.slug = $1 AND l.kind = 'undo' AND l.proposal_id IS NULL`,
        [slug],
      )
      assert.deepEqual(lost, [], `time ${time}`)
      const words = ['Alphavia', 'Betavia', 'Gammavia', 'Deltavia', 'Thetavia', 'Iotavia']
      for (const x of words) assert.ok((await left(slug, x)).length > 0, x)
      await purgeAll(slug)
      for (const x of words) assert.deepEqual(await left(slug, x), [], `${x}, time ${time}`)
      // Written by hand, it only names one of the changes.
      const mine = await w.db.one(
        `SELECT e.state FROM entries e JOIN brains b ON b.id = e.brain_id WHERE b.slug = $1 AND e.title = 'Cora on Alphonsia'`,
        [slug],
      )
      assert.equal(mine?.state, 'active')
    }
  })

  // Corrections of v0.9.0 name the change they are of, and both copies keep that id.
  it('the same export twice, side by side: purging one leaves the other whole', async () => {
    const [one, two] = [
      await bring(treeFromZip(await readFile(V09))),
      await bring(treeFromZip(await readFile(V09))),
    ]
    const words = ['Alphavia', 'Betavia', 'Deltavia', 'Thetavia', 'Iotavia']
    const whole = () => Promise.all(words.map((x) => left(two, x)))
    const was = await whole()
    assert.ok(was.flat().includes('entries'))
    await purgeAll(one)
    assert.deepEqual(
      await Promise.all(words.map((x) => left(one, x))),
      words.map(() => []),
    )
    assert.deepEqual(await whole(), was)
  })

  it('a brain imported before this update, exported and imported again: its undos are joined then', async () => {
    const old = await bring(treeFromZip(await readFile(V09)))
    // As the import of v0.9 left it.
    await w.db.query(
      `UPDATE wiki_log SET proposal_id = NULL WHERE summary LIKE '%ndone: Undone: %'
          AND brain_id = (SELECT id FROM brains WHERE slug = $1)`,
      [old],
    )
    await w.db.query(
      `UPDATE page_revisions r SET proposal_id = NULL FROM pages p JOIN brains b ON b.id = p.brain_id
        WHERE p.id = r.page_id AND b.slug = $1 AND r.kind = 'undo' AND r.reason !~ '(round 1|by a key|once|both|part)\\.$'`,
      [old],
    )
    const zip = await download(w, { session: web }, `/v1/brains/${old}/export?format=faithful`)
    const slug = await bring(treeFromZip(zip.bytes))
    await purgeAll(slug)
    for (const x of ['Alphavia', 'Betavia', 'Thetavia', 'Iotavia'])
      assert.deepEqual(await left(slug, x), [], x)
  })

  it('from v0.9.0, a page a purge had left with the revision before: purging that one takes it off the page', async () => {
    const slug = await bring(treeFromZip(await readFile(V09)))
    const body = async () =>
      ((await w.call(cora.key, 'GET', `/v1/brains/${slug}/pages/epsilon`)).body.page as Json).body
    assert.equal(await body(), 'What Cole says.')
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, {
      address: 'epsilon',
      revision: 2,
      text: ['Cole says'],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    assert.equal(await body(), 'As it was.')
  })

  it('from v0.9.0, a revision purged on a page of undos goes with every one that says the same', async () => {
    const slug = await bring(treeFromZip(await readFile(V09)))
    const body = String(
      (
        await w.db.one(
          "SELECT p.body FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 AND p.address = 'alpha'",
          [slug],
        )
      )?.body,
    )
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, {
      address: 'alpha',
      revision: 1,
      text: [body],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.body.revisions, [1, 2, 3, 4, 5])
    const page = await w.db.one(
      "SELECT p.title, p.summary, p.body FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 AND p.address = 'alpha'",
      [slug],
    )
    assert.deepEqual({ ...page }, { title: '[purged]', summary: '', body: '' })
  })

  it('from v0.9.0, which revision each one puts back is what the update in place says', async () => {
    const slug = await bring(treeFromZip(await readFile(V09)))
    const brought = await w.db.query(
      `SELECT p.address, r.revision, r.restores FROM page_revisions r JOIN pages p ON p.id = r.page_id
         JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1 ORDER BY 1, 2`,
      [slug],
    )
    const x = await updatedFromV09()
    try {
      const inPlace = await x.db.query(
        `SELECT p.address, r.revision, r.restores FROM page_revisions r JOIN pages p ON p.id = r.page_id ORDER BY 1, 2`,
      )
      assert.ok(inPlace.filter((r) => r.restores !== null).length > 8)
      assert.deepEqual(brought, inPlace)
    } finally {
      await x.close()
    }
  })

  it('from this version: the corrections of its undos and of its return go; one that only names it stays', async () => {
    const cole = await w.person('Cole')
    const factory = await w.service('Factory')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'out', purpose: 'Leaves.' })
    await w.member('out', cole.id, 'contributor')
    await w.member('out', factory.id, 'contributor')
    const create = (address: string) => ({
      op: 'create',
      address,
      type: 'topic',
      title: 'T',
      summary: 'S.',
      body: 'B.',
      sources: [{ url: 'https://example.com/a' }],
      reason: 'R.',
    })
    const p = await w.call(cole.key, 'POST', '/v1/brains/out/proposals', {
      title: 'About Omegavia',
      ops: [create('omega')],
    })
    const pid = String((p.body.proposal as Json).id)
    const undone = await w.callWeb(web, 'POST', `/v1/wiki/changes/${p.body.undo}/undo`, {
      comment: 'Omegavia is wrong.',
    })
    assert.equal(undone.status, 200, undone.text)
    const relayed = await w.call(factory.key, 'POST', '/v1/brains/out/corrections/relay', {
      title: 'By hand',
      content: 'Written by Cora.',
      refs: [pid],
      onBehalf: cora.id,
    })
    assert.equal(relayed.status, 201, relayed.text)
    const zip = await download(w, { session: web }, '/v1/brains/out/export?format=faithful')
    const slug = await bring(treeFromZip(zip.bytes))
    assert.ok((await left(slug, 'Omegavia')).includes('entries'))
    await purgeAll(slug)
    assert.deepEqual(await left(slug, 'Omegavia'), [])
    const found = await w.call(cora.key, 'GET', `/v1/search?q=Omegavia&brains=${slug}`)
    assert.deepEqual(found.body.items, [])
    assert.deepEqual(await left(slug, 'Written by Cora'), ['entries', 'entry_revisions'])
    // The brain it came from is another one: nothing of it goes.
    assert.ok((await left('out', 'Omegavia')).length > 3)
  })
})

// The link is rebuilt only from what cannot be read two ways: the words the undo put back, and its line of the log.
describe('which proposal an undo of an older export comes from', () => {
  const rev = (revision: number, o: Json = {}): Json => ({
    page_id: 'pg_a',
    revision,
    address: 'a',
    type: 'topic',
    title: 'T',
    summary: 'S.',
    body: `Text ${revision}`,
    tags: [],
    kind: 'direct',
    author: 'p1',
    proposal_id: null,
    note: null,
    created_at: `2026-10-29T10:${String(revision).padStart(2, '0')}:00+00:00`,
    purged_at: null,
    ...o,
  })
  const undo = (revision: number, body: string, o: Json = {}) => rev(revision, { kind: 'undo', body, ...o })
  const line = (revision: number, summary: string, o: Json = {}): Json => ({
    id: `wlg_${revision}`,
    at: `2026-10-29T10:${String(revision).padStart(2, '0')}:00+00:00`,
    actor: 'p1',
    kind: 'undo',
    proposal_id: null,
    summary,
    pages: ['a'],
    reason: null,
    ...o,
  })
  const linked = (page_revisions: Json[], wiki_log: Json[]) => {
    const r = undosWithTheirProposal({ page_revisions, wiki_log })
    return [
      (r.wiki_log ?? []).map((x) => x.proposal_id),
      (r.page_revisions ?? []).filter((x) => x.kind === 'undo').map((x) => x.proposal_id),
    ]
  }

  it('one undone over what somebody wrote since takes its own, not that of the undo before it', () => {
    // P edits (2), undone (3); Q edits (4), undone (5); and the undo of P is undone over all of it (6).
    const got = linked(
      [
        rev(1),
        rev(2, { proposal_id: 'prp_p' }),
        undo(3, 'Text 1', { proposal_id: 'prp_p' }),
        rev(4, { proposal_id: 'prp_q' }),
        undo(5, 'Text 1', { proposal_id: 'prp_q' }),
        undo(6, 'Text 2'),
      ],
      [
        line(3, 'Undone: About P', { proposal_id: 'prp_p' }),
        line(5, 'Undone: About Q', { proposal_id: 'prp_q' }),
        line(6, 'Undone: Undone: About P'),
      ],
    )
    assert.deepEqual(got, [
      ['prp_p', 'prp_q', 'prp_p'],
      ['prp_p', 'prp_q', 'prp_p'],
    ])
  })

  it('its line of the log tells two with the same words apart, also when a purge took the words', () => {
    const lines = [
      line(3, 'Undone: About P', { proposal_id: 'prp_p' }),
      line(5, 'Undone: About Q (1 waiting part discarded)', { proposal_id: 'prp_q' }),
      line(6, 'Partly undone: Undone: About Q (1 waiting part discarded) (2 waiting parts discarded)'),
    ]
    for (const o of [
      { body: 'Same' },
      { body: '', title: '[purged]', purged_at: '2026-10-29T11:00:00+00:00' },
    ]) {
      const got = linked(
        [
          rev(1, o),
          rev(2, { proposal_id: 'prp_p', ...o }),
          undo(3, 'Same', { proposal_id: 'prp_p', ...o }),
          rev(4, { proposal_id: 'prp_q', ...o }),
          undo(5, 'Same', { proposal_id: 'prp_q', ...o }),
          undo(6, 'Same', o),
        ],
        lines,
      )
      assert.equal(got[0]?.[2], 'prp_q')
      assert.equal(got[1]?.[2], 'prp_q')
    }
    // Neither the words nor the line are left to say it.
    const nothing = linked(
      [
        rev(1),
        rev(2, { proposal_id: 'prp_p', purged_at: '2026-10-29T11:00:00+00:00' }),
        undo(3, 'Text 1', { proposal_id: 'prp_p' }),
        undo(4, 'Text 2'),
      ],
      [line(3, '[purged proposal]', { proposal_id: 'prp_p' }), line(4, 'Undone: Undone: About P')],
    )
    assert.equal(nothing[0]?.[1], null)
  })

  it('two that could be, and one written directly, are left as they came', () => {
    const same = linked(
      [
        rev(1, { body: 'Same' }),
        rev(2, { proposal_id: 'prp_p', body: 'Same' }),
        undo(3, 'Same', { proposal_id: 'prp_p' }),
        rev(4, { proposal_id: 'prp_q', body: 'Same' }),
        undo(5, 'Same', { proposal_id: 'prp_q' }),
        undo(6, 'Same'),
      ],
      [
        line(3, 'Undone: About it', { proposal_id: 'prp_p' }),
        line(5, 'Undone: About it', { proposal_id: 'prp_q' }),
        line(6, 'Undone: Undone: About it'),
      ],
    )
    assert.equal(same[0]?.[2], null)
    const direct = linked(
      [rev(1), rev(2), undo(3, 'Text 1'), undo(4, 'Text 2')],
      [line(3, 'Undone: Written directly by X: Y'), line(4, 'Undone: Undone: Written directly by X: Y')],
    )
    assert.deepEqual(direct[0], [null, null])
  })

  it('the revision an undo puts back: never the change it undoes, nor one of a page it retires', () => {
    const restores = (page_revisions: Json[]) =>
      (undosWithTheirProposal({ page_revisions, wiki_log: [] }).page_revisions ?? []).map(
        (r) => r.restores ?? null,
      )
    const [current, retired] = [{ status: 'current' }, { status: 'retired' }]
    // Only a link changed, and that was undone: the three say the same.
    assert.deepEqual(
      restores([rev(1, current), rev(2, { ...current, body: 'Text 1' }), undo(3, 'Text 1', current)]),
      [null, null, 1],
    )
    // The same, and then the creation of the page is undone: nothing comes back.
    assert.deepEqual(
      restores([rev(1, current), rev(2, { ...current, body: 'Text 1' }), undo(3, 'Text 1', retired)]),
      [null, null, null],
    )
  })

  it('two lines that fit one undo are none: neither gets a proposal', () => {
    const rows = [
      rev(1),
      rev(2, { proposal_id: 'prp_p' }),
      undo(3, 'Text 1', { proposal_id: 'prp_p' }),
      undo(4, 'Text 2'),
    ]
    const first = line(3, 'Undone: About P', { proposal_id: 'prp_p' })
    const its = line(4, 'Undone: Undone: About P')
    assert.deepEqual(linked(rows, [first, its]), [
      ['prp_p', 'prp_p'],
      ['prp_p', 'prp_p'],
    ])
    assert.deepEqual(linked(rows, [first, its, { ...its }]), [
      ['prp_p', null, null],
      ['prp_p', null],
    ])
  })

  it('a line cut at 500 characters still says which undo it undid', () => {
    const long = `Undone: ${'x'.repeat(600)}`
    // Two undos of another proposal left the same words: only the lines tell them apart.
    const rows = (said: string) =>
      linked(
        [
          rev(1, { body: 'Same' }),
          rev(2, { proposal_id: 'prp_p', body: 'Same' }),
          undo(3, 'Same', { proposal_id: 'prp_p' }),
          rev(4, { proposal_id: 'prp_q', body: 'Same' }),
          undo(5, 'Same', { proposal_id: 'prp_q' }),
          undo(6, 'Same'),
        ],
        [
          line(3, long.slice(0, 500), { proposal_id: 'prp_p' }),
          line(5, 'Undone: Another', { proposal_id: 'prp_q' }),
          line(6, said),
        ],
      )[1]?.[2]
    assert.equal(rows(`Undone: ${long}`.slice(0, 500)), 'prp_p')
    // One that is not cut names what it says whole, and no undo has that name.
    assert.equal(rows(`Undone: ${long}`.slice(0, 499)), null)
  })

  it('an undo of a change whose words were purged: its line says it', () => {
    const purged = { purged_at: '2026-10-29T11:00:00+00:00', title: '[purged]', body: '' }
    const got = linked(
      [
        rev(1),
        rev(2, { proposal_id: 'prp_p', ...purged }),
        undo(3, 'Text 1', { proposal_id: 'prp_p' }),
        undo(4, 'Text 2'),
      ],
      [line(3, 'Undone: About P', { proposal_id: 'prp_p' }), line(4, 'Undone: Undone: About P')],
    )
    assert.deepEqual(got, [
      ['prp_p', 'prp_p'],
      ['prp_p', 'prp_p'],
    ])
  })

  it('what a purge left on the page, with moments that are the same one', () => {
    const at = (h: number) => `2026-11-0${h}T10:00:00.000Z`
    const restores = (rows: Array<[created: number, purged?: number]>) =>
      (
        undosWithTheirProposal({
          page_revisions: rows.map(([c, p], i) => ({
            page_id: 'pg_1',
            revision: i + 1,
            kind: 'direct',
            created_at: at(c),
            purged_at: p === undefined ? null : at(p),
          })),
          wiki_log: [],
        }).page_revisions ?? []
      ).map((r) => r.restores ?? null)
    // Two purged at once: the page went back past both.
    assert.deepEqual(restores([[1], [1, 2], [1, 2]]), [null, null, 1])
    // One written at the very moment of the purge, or before it, was there already; one after it was not.
    assert.deepEqual(restores([[1], [1, 2], [2]]), [null, null, null])
    assert.deepEqual(restores([[1], [1, 2], [3], [1]]), [null, null, null, null])
    assert.deepEqual(restores([[1], [1, 2], [3], [4]]), [null, 1, null, null])
  })

  it('odd rows never break it', () => {
    const odd = { page_id: 7, revision: 'x', kind: 'undo', created_at: null, body: {}, note: 3 }
    assert.doesNotThrow(() => linked([odd, rev(1)], [{ kind: 'undo', at: 5, pages: 'a', summary: null }]))
    assert.deepEqual(undosWithTheirProposal({}), {})
  })
})
