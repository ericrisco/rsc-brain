// Spec learning-memory B1 (plan §11.2.5, T022; CA-B1, B4, B5, B13, B15; H6, H7): saving an entry almost the same as an
// active one of the same type, from any author and any day, keeps the old one and reinforces it (+1 for, once per account,
// item and day; nothing when the same session wrote it). Without meaning search: equal once normalised. With it: close in
// meaning and the same decisive fingerprint (numbers, versions, negations). Corrections, summaries and entries with a
// topic never merge; a step merges only within its own job. Compared on the redacted text; nothing unredacted is sent.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { decisive, NEAR_SIMILARITY, nearNormalize } from '../../src/domain/near.ts'
import { type FakeProvider, fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
const LEAK1 = `ghp_${'a1B2'.repeat(9)}`
const LEAK2 = `ghp_${'z9Y8'.repeat(9)}`
type Receipt = {
  entryId: string
  deduplicated: boolean
  repeatCount: number
  reason?: string
  evidence?: string
  meaning?: string
}

describe('the decisive fingerprint and the threshold (pure)', () => {
  it('numbers, versions and signs stay; every negation, in English or Spanish, is one mark', () => {
    assert.deepEqual(decisive('Pin pg to 8.11.3; v18 and node:22.4-alpine, 3,5 kg'), [
      '3,5',
      '8.11.3',
      'node:22.4',
      'v18',
    ])
    assert.deepEqual(decisive("Do not run it; don't; never"), ['¬', '¬', '¬'])
    assert.deepEqual(decisive('Los tests no se ejecutan nunca'), ['¬', '¬'])
    assert.deepEqual(decisive('Run it'), [])
    assert.notDeepEqual(decisive('kept for 14 days'), decisive('kept for 30 days'))
    assert.equal(NEAR_SIMILARITY, 0.87)
    assert.equal(nearNormalize('A, b.'), 'a b')
  })
})

describe('almost the same reinforces (spec learning-memory B1)', { skip: skipPg }, () => {
  let w: World
  let test: FakeProvider
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let svc: { id: string; key: string }
  let web: string

  const save = async (key: string, body: Record<string, unknown>, slug = 'nd') => {
    const r = await w.call(key, 'POST', `/v1/brains/${slug}/entries`, body)
    assert.equal(r.status, 201, r.text)
    return r.body.receipt as Receipt
  }
  const counts = async (id: string) =>
    (await w.db.one<{ f: string; r: number }>(
      'SELECT ev_for::text AS f, repeat_count AS r FROM entries WHERE id = $1',
      [id],
    )) as {
      f: string
      r: number
    }
  const entries = async (slug = 'nd') =>
    (
      await w.db.one<{ n: number }>(
        'SELECT count(*)::int AS n FROM entries e JOIN brains b ON b.id = e.brain_id WHERE b.slug = $1',
        [slug],
      )
    )?.n

  before(async () => {
    test = fakeProvider('test', 'fake-1')
    w = await world({ meaning: { test } })
    cur = await w.person('Cora')
    con = await w.person('Cole')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'nd', purpose: 'Near.' })
    await w.member('nd', con.id, 'contributor')
    await w.member('nd', svc.id, 'contributor')
    web = await w.web(cur.id)
  })
  after(async () => w.close())

  it('CA-B1: another author, another day, the same once normalised: no new entry, +1 for, the receipt says why', async () => {
    const a = await save(cur.key, {
      type: 'learning',
      title: 'Retry the upload',
      content: 'Run the upload test twice; the first warms the cache.',
    })
    w.advance(3 * DAY)
    const b = await save(con.key, {
      type: 'learning',
      title: 'retry the upload.',
      content: '- run the upload test twice  the first warms the cache',
    })
    assert.equal(b.entryId, a.entryId)
    assert.equal(b.deduplicated, true)
    assert.equal(b.reason, 'near-duplicate')
    assert.equal(b.evidence, 'counted')
    assert.deepEqual({ ...(await counts(a.entryId)) }, { f: '2.00', r: 2 })
  })

  it('CA-B15: the same wording with another number: two entries', async () => {
    const before = await entries()
    await save(cur.key, { type: 'fact', title: 'Backups', content: 'Backups are kept for 14 days.' })
    const b = await save(con.key, {
      type: 'fact',
      title: 'Backups',
      content: 'Backups are kept for 30 days.',
    })
    assert.equal(b.deduplicated, false)
    assert.equal(await entries(), (before ?? 0) + 2)
  })

  it('the same letters with another sign: two entries, with their two texts', async () => {
    const a = await save(cur.key, { type: 'fact', title: 'Worker', content: 'Use C# for the worker.' })
    const b = await save(con.key, { type: 'fact', title: 'Worker', content: 'Use C++ for the worker.' })
    assert.equal(b.deduplicated, false)
    assert.notEqual(b.entryId, a.entryId)
  })

  it('a different type is not the same entry', async () => {
    const a = await save(cur.key, { type: 'note', title: 'Same words', content: 'Exactly these words here.' })
    const b = await save(con.key, { type: 'fact', title: 'Same words', content: 'Exactly these words here.' })
    assert.notEqual(b.entryId, a.entryId)
  })

  it('CA-B5: corrections never merge', async () => {
    const one = await w.callWeb(web, 'POST', '/v1/brains/nd/corrections', {
      title: 'Use PG 17',
      content: 'Not 16.',
    })
    const two = await w.callWeb(web, 'POST', '/v1/brains/nd/corrections', {
      title: 'Use PG 17',
      content: 'Not 16.',
    })
    assert.equal(one.status, 201, one.text)
    assert.notEqual((two.body.receipt as Receipt).entryId, (one.body.receipt as Receipt).entryId)
  })

  it('summaries and entries with a topic never merge (a topic makes a revision)', async () => {
    const t1 = await save(cur.key, {
      type: 'decision',
      title: 'Topic one',
      content: 'The same.',
      topic: 'style/one',
    })
    const t2 = await save(con.key, { type: 'decision', title: 'Topic one', content: 'The same.' })
    assert.notEqual(t2.entryId, t1.entryId)
  })

  it('CA-B4: a session saving three times what another session wrote adds +1 once; what it wrote itself adds nothing', async () => {
    const orig = await save(cur.key, {
      type: 'note',
      title: 'Weekly sync',
      content: 'Data team meets on Tuesdays.',
    })
    w.advance(DAY)
    const s = await w.call(con.key, 'POST', '/v1/brains/nd/sessions', { purpose: 'x' })
    const sid = (s.body.session as { id: string }).id
    const outs = []
    for (let i = 0; i < 3; i++)
      outs.push(
        await save(con.key, {
          type: 'note',
          title: 'weekly sync',
          content: 'Data team meets on Tuesdays',
          sessionId: sid,
        }),
      )
    assert.ok(outs.every((o) => o.entryId === orig.entryId && o.deduplicated))
    assert.deepEqual(
      outs.map((o) => o.evidence),
      ['counted', 'not counted: already counted today', 'not counted: already counted today'],
    )
    assert.deepEqual({ ...(await counts(orig.entryId)) }, { f: '2.00', r: 4 })
    // Its own: one entry, nothing added.
    const own = await save(con.key, {
      type: 'note',
      title: 'Mine twice',
      content: 'Said twice here.',
      sessionId: sid,
    })
    const again = await save(con.key, {
      type: 'note',
      title: 'mine twice',
      content: 'said twice here',
      sessionId: sid,
    })
    assert.equal(again.entryId, own.entryId)
    assert.equal(again.evidence, 'not counted: written in this session')
    assert.equal((await counts(own.entryId)).f, '1.00')
  })

  it('round 1 (E6): the same account repeating it in a new session on a new day reinforces again, as the receipt says', async () => {
    // A person with no open session of her own: each day she writes in that day's implicit session.
    const dee = await w.person('Dee')
    await w.member('nd', dee.id, 'contributor')
    const orig = await save(cur.key, { type: 'note', title: 'Daily standup', content: 'Standup is at nine.' })
    w.advance(DAY)
    const one = await save(dee.key, { type: 'note', title: 'daily standup', content: 'standup is at nine' })
    w.advance(DAY)
    const two = await save(dee.key, { type: 'note', title: 'Daily standup.', content: 'Standup is at nine' })
    assert.deepEqual([one.evidence, two.evidence], ['counted', 'counted'])
    assert.equal((await counts(orig.entryId)).f, '3.00')
  })

  it('CA-B13: the comparison is on the redacted text: two secrets, the same entry, and neither stored', async () => {
    const a = await save(cur.key, {
      type: 'learning',
      title: 'Token for deploys',
      content: `Use the token ${LEAK1} to deploy.`,
    })
    const b = await save(con.key, {
      type: 'learning',
      title: 'Token for deploys',
      content: `Use the token ${LEAK2} to deploy.`,
    })
    assert.equal(b.entryId, a.entryId)
    const row = await w.db.one<{ content: string }>('SELECT content FROM entries WHERE id = $1', [a.entryId])
    assert.ok(!row?.content.includes(LEAK1) && !row?.content.includes(LEAK2))
  })

  it('H6: a step merges only within its own job; other types merge across jobs', async () => {
    const mint = async (ref: string) =>
      (
        (await w.call(svc.key, 'POST', '/v1/keys/short', { writeBrain: 'nd', ref, ttlMinutes: 60 })).body
          .key as { secret: string }
      ).secret
    const k1 = await mint('run r1 step 1')
    const k2 = await mint('run r2 step 1')
    const s1 = await save(k1, { type: 'step', title: 'Rendered', content: 'Rendered the audio.' })
    const s2 = await save(k2, { type: 'step', title: 'Rendered', content: 'Rendered the audio.' })
    assert.notEqual(s2.entryId, s1.entryId)
    const s3 = await save(k1, { type: 'step', title: 'rendered', content: 'rendered the audio' })
    assert.equal(s3.entryId, s1.entryId)
    const l1 = await save(k1, {
      type: 'learning',
      title: 'Bella voice',
      content: 'Bella reads numbers well.',
    })
    const l2 = await save(k2, {
      type: 'learning',
      title: 'Bella voice',
      content: 'Bella reads numbers well.',
    })
    assert.equal(l2.entryId, l1.entryId)
  })

  describe('with meaning search on', () => {
    before(async () => {
      const admin = await w.person('Admin', { isAdmin: true })
      const on = await w.callWeb(await w.web(admin.id), 'PUT', '/v1/admin/meaning', {
        provider: 'test',
        accept: true,
      })
      assert.equal(on.status, 200, on.text)
      await w.call(cur.key, 'POST', '/v1/brains', { slug: 'nm', purpose: 'Meaning.' })
      await w.member('nm', con.id, 'contributor')
    })

    it('a paraphrase close in meaning merges; the new entry’s vector is kept at once', async () => {
      const a = await save(
        cur.key,
        { type: 'learning', title: 'Audience retention', content: 'Viewers stay after the drop.' },
        'nm',
      )
      const v = await w.db.one('SELECT 1 AS ok FROM meaning_vectors WHERE target_id = $1', [a.entryId])
      assert.equal(v?.ok, 1, 'the vector is there before any worker runs')
      const b = await save(
        con.key,
        { type: 'learning', title: 'Retention of the audience', content: 'The viewers stay after a drop.' },
        'nm',
      )
      assert.equal(b.entryId, a.entryId, JSON.stringify(b))
      assert.equal(b.reason, 'near-duplicate')
    })

    it('close in meaning but with another decisive datum: two entries', async () => {
      const a = await save(
        cur.key,
        { type: 'learning', title: 'Voice choice', content: 'The narrator voice is used.' },
        'nm',
      )
      const b = await save(
        con.key,
        { type: 'learning', title: 'Voice choice', content: 'The narrator voice is not used.' },
        'nm',
      )
      assert.notEqual(b.entryId, a.entryId)
    })

    it('close in meaning but with another sign: two entries', async () => {
      const a = await save(
        cur.key,
        { type: 'learning', title: 'Voice choice', content: 'The narrator voice is ✅ here.' },
        'nm',
      )
      const b = await save(
        con.key,
        { type: 'learning', title: 'Voice choice', content: 'The narrator voice is ❌ here.' },
        'nm',
      )
      assert.notEqual(b.entryId, a.entryId)
    })

    it('H7: only redacted text reaches the provider; a reader is refused before anything is sent', async () => {
      test.sent.length = 0
      await save(con.key, { type: 'note', title: 'Brand logo', content: `Logo key ${LEAK1}.` }, 'nm')
      assert.ok(test.sent.length > 0)
      assert.ok(test.sent.every((t) => !t.includes(LEAK1)))
      const reader = await w.person('Rita')
      await w.member('nm', reader.id, 'reader')
      test.sent.length = 0
      const r = await w.call(reader.key, 'POST', '/v1/brains/nm/entries', {
        type: 'note',
        title: 'Brand',
        content: 'Logo.',
      })
      assert.equal(r.status, 403)
      assert.equal(test.sent.length, 0)
    })

    it('the provider down: equal once normalised still merges, and the receipt says meaning was unavailable', async () => {
      const a = await save(
        cur.key,
        { type: 'fact', title: 'Logo colour', content: 'The brand logo is blue.' },
        'nm',
      )
      test.failing = true
      try {
        const b = await save(
          con.key,
          { type: 'fact', title: 'logo colour', content: 'the brand logo is blue' },
          'nm',
        )
        assert.equal(b.entryId, a.entryId)
        assert.equal(b.meaning, 'unavailable')
      } finally {
        test.failing = false
      }
    })
  })
})
