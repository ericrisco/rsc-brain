// Spec learning-memory A5, A2 and B2 (tranche 3c): what use has shown to be worth a page of the wiki. CA-A14: usefulness of
// 1.5 or more and three sessions that used it make an entry a candidate, first in the pack to compile and not lapsing.
// CA-A22: a page in force that cites it ends that. CA-A15, A16: a person's undo speaks against the sources the change
// added, a key's does not, and bringing the change back takes it back. CA-A28: what was undone is not given to compile
// again. CA-B14 (the candidate), CA-C23 (a run is one session), CA-E7 (the lists of Memory use).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { earned, earnedIn } from '../../src/domain/candidates.ts'
import { type FactInput, recount } from '../../src/domain/evidence.ts'
import { asAccount, record, session } from '../evidence/helpers.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Listed = { id: string; title: string; type: string; usefulness: number; sessions: number }
type Pack = {
  entries: { id: string }[]
  candidates: string[]
  remaining: number
  remainingCandidates: number
}
const DAY = 86_400_000

describe('candidates and promotion (spec learning-memory A5)', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let writer: string
  let n = 0

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
  })
  after(async () => w.close())

  // Each test has a brain of its own, on the same clock.
  const brain = async () => {
    n += 1
    const slug = `cand-${n}`
    cora.key = await w.token(cora.id, { days: 365 })
    cole.key = await w.token(cole.id, { days: 365 })
    assert.equal((await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'Try.' })).status, 201)
    await w.member(slug, cole.id, 'contributor')
    const t = await w.callWeb(await w.web(cole.id), 'POST', '/v1/me/tokens', {
      name: `writer ${n}`,
      perm: 'write',
      brains: [slug],
      days: 90,
    })
    const tok = t.body.token as { id: string; secret: string }
    writer = tok.secret
    const allowed = await w.callWeb(await w.web(cora.id), 'PUT', `/v1/brains/${slug}/wiki/writers/${tok.id}`)
    assert.equal(allowed.status, 200, allowed.text)
    const id = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
    return { slug, id }
  }
  type B = Awaited<ReturnType<typeof brain>>
  const save = async (b: B, title: string, o: Json = {}) => {
    const r = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, {
      type: 'learning',
      title,
      content: `What we know of ${title}.`,
      ...o,
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  // `times` sessions of Cora, a day each, that use the entry.
  const uses = async (b: B, id: string, times: number, o: { key?: string; sameDay?: boolean } = {}) => {
    for (let i = 0; i < times; i++) {
      n += 1
      const s = await session(w, {
        id: `ses_c${n}`,
        brainId: b.id,
        accountId: cora.id,
        at: w.clock(),
        ...(o.key ? { evidenceKey: o.key } : {}),
      })
      await fact(b, id, s, 'used')
      if (!o.sameDay) w.advance(DAY)
    }
  }
  const fact = (b: B, id: string, s: FactInput['session'], f: FactInput['fact']) =>
    record(asAccount(w, cora.id), [
      { brainId: b.id, kind: 'entry', itemId: id, fact: f, session: s, cause: `test:${s.id}:${f}` },
    ])
  // Saying the same again speaks for it, and is not a use.
  const repeated = async (b: B, id: string, times: number) => {
    for (let i = 0; i < times; i++) {
      n += 1
      await fact(
        b,
        id,
        await session(w, { id: `ses_c${n}`, brainId: b.id, accountId: cora.id, at: w.clock() }),
        'reinforced',
      )
      w.advance(DAY)
    }
  }
  const pack = async (b: B, q = ''): Promise<Pack> => {
    const r = await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/wiki/compile${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Pack
  }
  const health = async (b: B) => {
    const r = await w.callWeb(await w.web(cora.id), 'GET', `/v1/brains/${b.slug}/memory/health`)
    assert.equal(r.status, 200, r.text)
    return r.body as Json & {
      candidates: { count: number; items: Listed[] }
      mostUseful: (Json & { id: string; usefulness: number })[]
    }
  }
  const candidates = async (b: B) => (await health(b)).candidates.items.map((x) => x.id)
  const lapses = async (id: string) =>
    ((await w.call(cole.key, 'GET', `/v1/entries/${id}`)).body.entry as { lapsesAt: string | null }).lapsesAt
  const found = async (b: B, word: string) =>
    (
      (await w.call(cole.key, 'GET', `/v1/search?q=${word}&brains=${b.slug}&in=entries`)).body.items as {
        id: string
      }[]
    ).map((x) => x.id)
  const page = (address: string, sources: string[], o: Json = {}) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `About ${address}`,
    summary: 'What we know.',
    body: `All of ${address}.`,
    sources: sources.map((entryId) => ({ entryId })),
    reason: 'From the journal.',
    ...o,
  })
  const propose = async (b: B, ops: Json[], collected: string[] = []) => {
    const r = await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/proposals`, {
      title: 'A change',
      ops,
      collected,
    })
    assert.equal(r.status, 201, r.text)
    return r.body as { undo: string; status: string }
  }
  const byHand = async (b: B, op: Json) => {
    const r = await w.callWeb(await w.web(cora.id), 'POST', `/v1/brains/${b.slug}/wiki/changes`, op)
    assert.ok(r.status < 300, r.text)
  }
  const undo = async (change: string, body: Json = {}, key?: string) => {
    const path = `/v1/wiki/changes/${change}/undo`
    const r = key
      ? await w.call(key, 'POST', path, body)
      : await w.callWeb(await w.web(cora.id), 'POST', path, body)
    assert.equal(r.status, 200, r.text)
    // The log and the sessions after it have a time of their own.
    w.advance(60_000)
  }
  const evidenceOf = async (b: B, id: string) => {
    const r = await w.callWeb(await w.web(cora.id), 'GET', `/v1/brains/${b.slug}/items/${id}/evidence`)
    assert.equal(r.status, 200, r.text)
    return r.body as {
      counts: { for: string; against: string; againstError: string }
      facts: { fact: string; error: boolean; session: string }[]
    }
  }
  const usefulnessOf = async (id: string) =>
    Number(
      (
        await w.db.one<{ u: number }>(
          'SELECT brain_usefulness(ev_for, ev_against, ev_against_error, ev_used, ev_misleading) AS u FROM entries WHERE id = $1',
          [id],
        )
      )?.u,
    )

  it('CA-A14: used in sessions of four days, closed over the API, it goes first in the pack, collected or not, and does not lapse', async () => {
    const b = await brain()
    const id = await save(b, 'Marmotite')
    for (let i = 0; i < 4; i++) {
      if (i > 0) assert.deepEqual(await candidates(b), [], `after ${i}`)
      const s = await w.call(cora.key, 'POST', `/v1/brains/${b.slug}/sessions`, { purpose: 'work' })
      const sid = (s.body.session as { id: string }).id
      assert.equal((await w.call(cora.key, 'GET', `/v1/entries/${id}?session=${sid}`)).status, 200)
      const c = await w.call(cora.key, 'POST', `/v1/sessions/${sid}/summary`, {
        content: 'Done.',
        used: [id],
      })
      assert.ok(c.status < 300, c.text)
      w.advance(DAY)
    }
    const older = await save(b, 'Older one')
    await w.db.query("UPDATE entries SET created_at = created_at - interval '300 days' WHERE id = $1", [
      older,
    ])
    let p = await pack(b)
    assert.deepEqual([p.entries[0]?.id, p.candidates], [id, [id]])
    assert.ok(p.entries.some((e) => e.id === older))
    assert.equal(await lapses(id), null)
    // Collected, and in no page: it is still the first.
    await propose(b, [page('other', [older])], [id])
    assert.equal((await w.db.one('SELECT compiled FROM entries WHERE id = $1', [id]))?.compiled, true)
    p = await pack(b)
    assert.deepEqual([p.entries[0]?.id, p.candidates], [id, [id]])
  })

  it('CA-A14: it takes both, 1.5 of usefulness and three sessions; three in one day are three', async () => {
    const b = await brain()
    const liked = await save(b, 'Repeated often')
    await repeated(b, liked, 4)
    assert.ok((await usefulnessOf(liked)) >= 1.5)
    await uses(b, liked, 2, { sameDay: true })
    assert.deepEqual(await candidates(b), [], 'two sessions')
    await uses(b, liked, 1, { sameDay: true })
    assert.deepEqual(await candidates(b), [liked], 'three, though the day counts one use')
    const used = await save(b, 'Used three times')
    w.advance(DAY)
    await uses(b, used, 3)
    assert.ok((await usefulnessOf(used)) < 1.5)
    assert.deepEqual(await candidates(b), [liked], '1.43 is not enough')
  })

  it('CA-A14: only what is compiled and in force: no summary, forgotten, replaced or past its date by hand', async () => {
    const b = await brain()
    const ids = {
      good: await save(b, 'Good'),
      summary: await save(b, 'Sum', { type: 'summary' }),
      correction: await save(b, 'Corr'),
      forgotten: await save(b, 'Forgotten'),
      replaced: await save(b, 'Replaced'),
      dated: await save(b, 'Dated', { expiresAt: new Date(w.now.getTime() + 2 * DAY).toISOString() }),
    }
    for (const id of Object.values(ids)) await w.db.query('UPDATE entries SET ev_for = 5 WHERE id = $1', [id])
    await w.db.query("UPDATE entries SET type = 'correction' WHERE id = $1", [ids.correction])
    for (const id of Object.values(ids)) await uses(b, id, 3, { sameDay: true })
    assert.deepEqual((await candidates(b)).sort(), [ids.good, ids.forgotten, ids.replaced, ids.dated].sort())
    await w.db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [ids.forgotten])
    await w.db.query('UPDATE entries SET superseded_by = $2 WHERE id = $1', [ids.replaced, ids.good])
    w.advance(3 * DAY)
    assert.deepEqual(await candidates(b), [ids.good])
    assert.deepEqual((await pack(b)).candidates, [ids.good])
  })

  it('candidates take at most half of what the entries of a pack may take, so they never keep the rest out', async () => {
    const b = await brain()
    const many = []
    for (let i = 0; i < 6; i++) many.push(await save(b, `Big ${i}`, { content: `${i} ${'x'.repeat(900)}` }))
    await w.db.query('UPDATE entries SET ev_for = 5 WHERE id = ANY($1)', [many])
    for (const id of many) await uses(b, id, 3, { sameDay: true })
    const p0 = await pack(b, '?maxChars=4000')
    assert.equal(p0.entries.length, 3, 'with nothing else, all of it is theirs')
    const plain = await save(b, 'Plain')
    const p = await pack(b, '?maxChars=4000')
    assert.equal(p.candidates.length, 1)
    assert.deepEqual(
      p.entries.map((e) => e.id),
      [...p.candidates, plain],
    )
    assert.deepEqual([p.remainingCandidates, p.remaining], [5, 5])
  })

  it('CA-A22: a page in force that cites it ends it, and it does not lapse; without that page it is one again', async () => {
    const b = await brain()
    const id = await save(b, 'Pikaite', { type: 'step' })
    await uses(b, id, 4)
    assert.deepEqual(await candidates(b), [id])
    const c = await propose(b, [page('pikaite', [id])])
    assert.equal(c.status, 'applied')
    assert.deepEqual(await candidates(b), [])
    assert.deepEqual((await pack(b)).entries, [])
    w.advance(30 * DAY)
    assert.equal(await lapses(id), null)
    assert.deepEqual(await found(b, 'pikaite'), [id])
    await byHand(b, { op: 'status', address: 'pikaite', status: 'retired', reason: 'Old.' })
    assert.deepEqual(await candidates(b), [id])
  })

  it('CA-B14: a step that is a candidate still comes out after 30 days, in the search and in the context', async () => {
    const b = await brain()
    const id = await save(b, 'Tenrecite', { type: 'step' })
    const plain = await save(b, 'Tenrecite plain', { type: 'step' })
    await uses(b, id, 4)
    w.advance(30 * DAY)
    cole.key = await w.token(cole.id, { days: 365 })
    assert.deepEqual(await found(b, 'tenrecite'), [id])
    const past = await w.call(
      cole.key,
      'GET',
      `/v1/search?q=tenrecite&brains=${b.slug}&in=entries&include=expired`,
    )
    assert.deepEqual(
      Object.fromEntries((past.body.items as { id: string; state: string }[]).map((x) => [x.id, x.state])),
      { [id]: 'active', [plain]: 'expired' },
    )
    const c = await w.call(cole.key, 'GET', `/v1/brains/${b.slug}/context?task=tenrecite`)
    assert.ok(String(c.body.text).includes(id))
    assert.ok(!String(c.body.text).includes(plain))
    assert.equal(await lapses(id), null)
    // No longer useful enough, it lapses from its last use on.
    await w.db.query('UPDATE entries SET ev_against = 4 WHERE id = $1', [id])
    assert.deepEqual(await found(b, 'tenrecite'), [])
  })

  it('CA-B14: a candidate saved again with a date by hand goes on not lapsing, where any other takes the date', async () => {
    const b = await brain()
    const id = await save(b, 'Again')
    const plain = await save(b, 'Again plain')
    await uses(b, id, 4)
    const expiresAt = new Date(w.now.getTime() + 200 * DAY).toISOString()
    assert.equal(await save(b, 'Again', { expiresAt }), id)
    assert.equal(await save(b, 'Again plain', { expiresAt }), plain)
    assert.deepEqual([await lapses(id), await lapses(plain)], [null, expiresAt])
  })

  it('CA-C23: the four steps of a run are one session for the promotion', async () => {
    const b = await brain()
    const id = await save(b, 'Run thing')
    await repeated(b, id, 4)
    await uses(b, id, 4, { key: 'run:x:r1' })
    assert.deepEqual(await candidates(b), [])
    await uses(b, id, 1, { key: 'run:x:r2' })
    assert.deepEqual(await candidates(b), [])
    await uses(b, id, 1, { key: 'run:x:r3' })
    assert.deepEqual(
      (await health(b)).candidates.items.map((x) => [x.id, x.sessions]),
      [[id, 3]],
    )
  })

  it('CA-A15: undone by a curator, each entry the page cited has one fact of error, 0.67; brought back by the curator, 1', async () => {
    const b = await brain()
    const one = await save(b, 'One')
    const two = await save(b, 'Two')
    const c = await propose(b, [page('both', [one, two]), page('more', [one])])
    await undo(c.undo)
    for (const id of [one, two]) {
      const e = await evidenceOf(b, id)
      assert.deepEqual(e.counts, { for: '1.00', against: '2.00', againstError: '2.00' })
      assert.deepEqual(
        e.facts.map((f) => [f.fact, f.error, f.session]),
        [['person_error', true, `change:${c.undo}`]],
        'one undo, one fact, however many pages cited it',
      )
      assert.ok(Math.abs((await usefulnessOf(id)) - 0.67) < 0.005)
    }
    assert.deepEqual(await recount(w.db, b.id), [])
    // An agent that writes the page again does not speak for the person.
    const again = await propose(b, [page('both', [one])])
    assert.equal((await evidenceOf(b, one)).facts.length, 1)
    await undo(again.undo, {}, writer)
    await byHand(b, page('both', [one, two]))
    for (const id of [one, two]) {
      assert.equal(await usefulnessOf(id), 1)
      assert.deepEqual((await evidenceOf(b, id)).counts, {
        for: '1.00',
        against: '1.00',
        againstError: '1.00',
      })
    }
    assert.deepEqual(await recount(w.db, b.id), [])
    // Edited after, there is nothing more to take back.
    await byHand(b, { op: 'edit', address: 'both', baseRevision: 1, body: 'New text.', reason: 'Clearer.' })
    assert.equal((await evidenceOf(b, one)).facts.length, 2)
  })

  it('CA-A15: of an updated page, only the sources the change added; back to that revision takes the fact back', async () => {
    const b = await brain()
    const old = await save(b, 'Old')
    const added = await save(b, 'Added')
    await byHand(b, page('p', [old]))
    const c = await propose(b, [
      {
        op: 'edit',
        address: 'p',
        baseRevision: 1,
        body: 'With what is new.',
        sources: [{ entryId: old }, { entryId: added }],
        reason: 'New.',
      },
    ])
    await undo(c.undo)
    assert.deepEqual((await evidenceOf(b, old)).facts, [])
    assert.equal((await evidenceOf(b, added)).facts.length, 1)
    // Nor does citing it in another page, nor leaving it where an agent put it again.
    await byHand(b, page('elsewhere', [added]))
    assert.equal((await evidenceOf(b, added)).counts.against, '2.00')
    const both = { sources: [{ entryId: old }, { entryId: added }] }
    await propose(b, [
      { op: 'edit', address: 'p', baseRevision: 3, body: 'Once more.', ...both, reason: 'New.' },
    ])
    await byHand(b, { op: 'edit', address: 'p', baseRevision: 4, body: 'Better.', reason: 'Clearer.' })
    assert.equal((await evidenceOf(b, added)).counts.against, '2.00')
    await byHand(b, {
      op: 'edit',
      address: 'p',
      baseRevision: 5,
      body: 'Other words.',
      sources: [{ entryId: old }],
      reason: 'Without it.',
    })
    assert.equal((await evidenceOf(b, added)).counts.against, '2.00')
    await byHand(b, { op: 'revert', address: 'p', toRevision: 2, reason: 'It was right.' })
    assert.equal((await evidenceOf(b, added)).counts.against, '1.00')
    assert.deepEqual(await recount(w.db, b.id), [])
  })

  it('CA-A15: undone by parts, only the sources of those parts; the rest later adds no second fact', async () => {
    const b = await brain()
    const x = await save(b, 'X')
    const y = await save(b, 'Y')
    const both = await save(b, 'Both')
    const c = await propose(b, [page('px', [x, both]), page('py', [y, both])])
    await undo(c.undo, { parts: [0] })
    const against = async () =>
      Promise.all([x, y, both].map(async (id) => (await evidenceOf(b, id)).counts.against))
    assert.deepEqual(await against(), ['2.00', '1.00', '2.00'])
    await undo(c.undo, { parts: [1] })
    assert.deepEqual(await against(), ['2.00', '2.00', '2.00'])
    // Undoing it once more changes nothing.
    await undo(c.undo)
    assert.deepEqual(await against(), ['2.00', '2.00', '2.00'])
    // Brought back in between, the other part says it anew.
    const z = await save(b, 'Z')
    const d = await propose(b, [page('pz', [z]), page('pw', [z])])
    await undo(d.undo, { parts: [0] })
    await byHand(b, page('pz', [z]))
    assert.equal((await evidenceOf(b, z)).counts.against, '1.00')
    await undo(d.undo, { parts: [1] })
    assert.equal((await evidenceOf(b, z)).counts.against, '2.00')
    assert.deepEqual(await recount(w.db, b.id), [])
  })

  it('CA-A15: a merge or a split a person undoes says nothing of what the pages cited before it', async () => {
    const b = await brain()
    const id = await save(b, 'Kept')
    const other = await save(b, 'Other')
    await byHand(b, page('into', [other]))
    await byHand(b, page('from', [id]))
    const c = await propose(b, [
      { op: 'merge', address: 'into', from: 'from', baseRevision: 1, body: 'Both.', reason: 'The same.' },
    ])
    assert.equal(c.status, 'applied')
    await undo(c.undo)
    assert.deepEqual((await evidenceOf(b, id)).facts, [])
    const s = await propose(b, [page('part', [id])])
    await undo(s.undo)
    assert.equal((await evidenceOf(b, id)).facts.length, 1, 'a new page of its own is no split')
    const split = await propose(b, [
      page('half', [other]),
      { op: 'edit', address: 'into', baseRevision: 3, body: 'Shorter: [[half]].', reason: 'Split.' },
    ])
    await undo(split.undo)
    assert.deepEqual((await evidenceOf(b, other)).facts, [])
  })

  it('CA-A16: undone by a key, its sources have no fact of error', async () => {
    const b = await brain()
    const id = await save(b, 'By key')
    const c = await propose(b, [page('k', [id])])
    await undo(c.undo, {}, writer)
    assert.deepEqual(await evidenceOf(b, id), {
      counts: { for: '1.00', against: '1.00', againstError: '1.00' },
      facts: [],
    })
  })

  it('CA-A15: undoing what a key undid puts the change back, and says nothing of the sources that go with it', async () => {
    const b = await brain()
    const id = await save(b, 'Dropped')
    await byHand(b, page('d', [id]))
    const drop = await propose(b, [
      { op: 'edit', address: 'd', baseRevision: 1, body: 'Without it.', sources: [], reason: 'Not needed.' },
    ])
    await undo(drop.undo, {}, writer)
    const back = await w.db.one<{ id: string }>(
      'SELECT id FROM wiki_changes WHERE brain_id = $1 AND id <> $2',
      [b.id, drop.undo],
    )
    await undo(String(back?.id))
    assert.deepEqual(await w.db.query('SELECT 1 FROM page_sources WHERE entry_id = $1', [id]), [])
    assert.deepEqual((await evidenceOf(b, id)).facts, [])
  })

  it('CA-A28: the sources of an undone change are not in the pack, candidates or not, until used again in three sessions', async () => {
    const b = await brain()
    const plain = await save(b, 'Plain source')
    const strong = await save(b, 'Strong source')
    await uses(b, strong, 14)
    assert.deepEqual(await candidates(b), [strong])
    const c = await propose(b, [page('u', [plain, strong])])
    await undo(c.undo)
    assert.ok((await usefulnessOf(strong)) >= 1.5, 'still as useful as a candidate')
    assert.deepEqual((await pack(b)).entries, [])
    assert.deepEqual(await candidates(b), [])
    assert.notEqual(await lapses(strong), null)
    await uses(b, strong, 2)
    assert.deepEqual(await candidates(b), [])
    await uses(b, strong, 1)
    assert.deepEqual((await pack(b)).candidates, [strong])
    // The same when a key undid it: it would go round without a person.
    const k = await propose(b, [page('u2', [strong])])
    await undo(k.undo, {}, writer)
    assert.deepEqual((await pack(b)).entries, [])
  })

  it('CA-E7: the candidates and the most useful of Memory use are the hand count', async () => {
    const b = await brain()
    const top = await save(b, 'Top')
    const next = await save(b, 'Next')
    const some = await save(b, 'Some')
    const bad = await save(b, 'Bad')
    await save(b, 'New')
    await uses(b, top, 6) // for 4, against 1: 1.6
    await uses(b, next, 4) // for 3: 1.5
    await uses(b, some, 2) // for 2: 1.333
    const c = await propose(b, [page('wrong', [bad])])
    await undo(c.undo)
    await byHand(b, page('good', []))
    await w.db.query("UPDATE pages SET ev_for = 2.5 WHERE brain_id = $1 AND address = 'good'", [b.id]) // 1.429
    const h = await health(b)
    const line = (id: string, title: string, f: string, usefulness: number, sessions: number) => ({
      id,
      title,
      type: 'learning',
      for: f,
      against: '1.00',
      usefulness,
      sessions,
    })
    assert.deepEqual(h.candidates, {
      count: 2,
      items: [line(top, 'Top', '4.00', 1.6, 6), line(next, 'Next', '3.00', 1.5, 4)],
    })
    assert.deepEqual(
      h.mostUseful.map((x) => [x.kind, x.title, x.usefulness, x.address]),
      [
        ['entry', 'Top', 1.6, undefined],
        ['entry', 'Next', 1.5, undefined],
        ['page', 'About good', 1.429, 'good'],
        ['entry', 'Some', 1.333, undefined],
      ],
    )
    assert.deepEqual(h.availableFrom, { sleep: 'tranche 4' })
    assert.equal(h.sleep, null)
  })

  it('a purged entry leaves no fact, and an undo says nothing of it', async () => {
    const b = await brain()
    const id = await save(b, 'Purged')
    const other = await save(b, 'Stays')
    const c = await propose(b, [page('gone', [id])])
    const d = await propose(b, [page('gone-too', [id, other])])
    await undo(c.undo)
    await byHand(b, page('gone', [id]))
    assert.equal((await evidenceOf(b, id)).facts.length, 2)
    const admin = await w.person('Ada', { isAdmin: true })
    const r = await w.call(admin.key, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' })
    assert.ok(r.status < 300, r.text)
    const still = await w.callWeb(await w.web(cora.id), 'POST', `/v1/wiki/changes/${d.undo}/undo`, {})
    if (still.status === 200) assert.equal((await evidenceOf(b, other)).counts.against, '2.00')
    assert.deepEqual(await w.db.query('SELECT 1 FROM evidence WHERE item_id = $1', [id]), [])
    assert.deepEqual(await recount(w.db, b.id), [])
  })

  it('CA-B14: an entry looked up by itself and in a whole brain earn it the same, over all of the above', async () => {
    const rows = await w.db.query<{ one: boolean; all: boolean }>(
      `SELECT ${earned('e')} AS one, e.id IN (SELECT x.id FROM ${earnedIn('ARRAY(SELECT id FROM brains)')} x) AS all FROM entries e`,
    )
    assert.ok(rows.filter((r) => r.one).length >= 10 && rows.some((r) => !r.one))
    assert.deepEqual(
      rows.filter((r) => r.one !== r.all),
      [],
    )
  })
})
