// Spec learning-memory E (plan §11.2.9, T027; CA-E4; H8 on the World clock): when sessions keep closing in a brain for
// 7 days and none brings a single fact of evidence, each curator gets a «memory_silence» notice, once a week at most.
// Nothing when there was a fact, when nothing closed, or in the first 7 days after the memory of use was switched on.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { warnSilence } from '../../src/domain/silence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000

describe('the silence notice (spec learning-memory E, CA-E4)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let cur2: { id: string; key: string }
  let con: { id: string; key: string }
  const silences = async (accountId: string) =>
    (
      await w.db.query<{ text: string; slug: string }>(
        "SELECT n.text, b.slug FROM notices n JOIN brains b ON b.id = n.brain_id WHERE n.account_id = $1 AND n.kind = 'memory_silence' ORDER BY n.id",
        [accountId],
      )
    ).map((r) => r.slug)
  const closeEmpty = async (slug: string) => {
    const s = (
      (await w.call(con.key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'w' })).body.session as {
        id: string
      }
    ).id
    const r = await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Done, said nothing.' })
    assert.equal(r.status, 201, r.text)
  }
  const sweep = () => warnSilence(w.db, w.clock, undefined)

  before(async () => {
    w = await world()
    // The memory of use switched on now, on the World's clock (the migration stamps the real time).
    await w.db.query('UPDATE installation SET memory_since = $1', [w.clock()])
    cur = await w.person('Cora')
    cur2 = await w.person('Cuno')
    con = await w.person('Cole')
    for (const slug of ['quiet', 'busy', 'idle']) {
      await w.call(cur.key, 'POST', '/v1/brains', { slug, purpose: `${slug}.` })
      await w.member(slug, con.id, 'contributor')
    }
    await w.member('quiet', cur2.id, 'curator')
  })
  after(async () => w.close())

  it('in the first 7 days after switching on, nothing, even with silent sessions', async () => {
    w.advance(DAY)
    await closeEmpty('quiet')
    w.advance(2 * DAY)
    assert.equal(await sweep(), 0)
    assert.deepEqual(await silences(cur.id), [])
  })

  it('after 7 days of silent closes: each curator of that brain, once; a brain with a fact or with nothing closed, nothing', async () => {
    w.advance(5 * DAY)
    await closeEmpty('quiet')
    // busy: a session that closes having used something (one fact).
    const e = (
      (
        await w.call(cur.key, 'POST', '/v1/brains/busy/entries', {
          type: 'fact',
          title: 'F',
          content: 'A fact.',
        })
      ).body.receipt as { entryId: string }
    ).entryId
    w.advance(DAY)
    const s = (
      (await w.call(con.key, 'POST', '/v1/brains/busy/sessions', { purpose: 'w' })).body.session as {
        id: string
      }
    ).id
    await w.call(con.key, 'GET', `/v1/entries/${e}?session=${s}`)
    assert.equal(
      (await w.call(con.key, 'POST', `/v1/sessions/${s}/summary`, { content: 'Used F.', used: [e] })).status,
      201,
    )
    assert.equal(await sweep(), 1)
    assert.deepEqual(await silences(cur.id), ['quiet'])
    assert.deepEqual(await silences(cur2.id), ['quiet'])
    assert.deepEqual(await silences(con.id), [])
    const text =
      (await w.db.one<{ text: string }>("SELECT text FROM notices WHERE kind = 'memory_silence' LIMIT 1"))
        ?.text ?? ''
    assert.match(text, /\/b\/quiet\/memory/)
    // The next rounds of the same week say nothing new.
    w.advance(10 * 60_000)
    assert.equal(await sweep(), 0)
    w.advance(3 * DAY)
    await closeEmpty('quiet')
    assert.equal(await sweep(), 0)
    assert.deepEqual(await silences(cur.id), ['quiet'])
  })

  it('the panel says the notice is active; a week later, still silent, it is sent again', async () => {
    const h = await w.callWeb(await w.web(cur.id), 'GET', '/v1/brains/quiet/memory/health')
    assert.equal((h.body.silence as { alert: boolean }).alert, true)
    w.advance(4 * DAY)
    await closeEmpty('quiet')
    assert.equal(await sweep(), 1)
    assert.deepEqual(await silences(cur.id), ['quiet', 'quiet'])
  })
  it('round 3 (H-1): a brain made long after the switch-on waits its own 7 days', async () => {
    await w.db.query("UPDATE installation SET memory_since = $1::timestamptz - interval '30 days'", [
      w.clock(),
    ])
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'newborn', purpose: 'New.' })
    await w.member('newborn', con.id, 'contributor')
    await closeEmpty('newborn')
    w.advance(3_600_000)
    await sweep()
    assert.ok(!(await silences(cur.id)).includes('newborn'))
    w.advance(5 * DAY)
    await closeEmpty('newborn')
    await sweep()
    assert.ok(!(await silences(cur.id)).includes('newborn'), 'six days old: still nothing')
  })

  it('a brain where only Sleep and the compiler closed sessions is not silent: they never say what they use', async () => {
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'tidied', purpose: 'Tidied.' })
    w.advance(8 * DAY)
    for (const work of ['sleep', 'compile']) {
      const r = await w.call(cur.key, 'POST', '/v1/brains/tidied/sessions', { purpose: 'tidy', work })
      const { id } = r.body.session as { id: string }
      const closed = await w.call(cur.key, 'POST', `/v1/sessions/${id}/summary`, { content: 'Tidied.' })
      assert.equal(closed.status, 201, closed.text)
    }
    await sweep()
    assert.ok(!(await silences(cur.id)).includes('tidied'))
  })

  it('a notice that could not be stored is not lost: the next round gives it', async () => {
    w.advance(8 * DAY)
    await closeEmpty('quiet')
    const was = (await silences(cur.id)).length
    await w.db.query(`
      CREATE FUNCTION test_no_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'no room for this notice';
      END $$;
      CREATE TRIGGER test_no_notice BEFORE INSERT ON notices FOR EACH ROW EXECUTE FUNCTION test_no_notice();`)
    try {
      await assert.rejects(sweep(), /no room for this notice/)
    } finally {
      await w.db.query('DROP TRIGGER test_no_notice ON notices; DROP FUNCTION test_no_notice();')
    }
    assert.equal(await sweep(), 1)
    assert.equal((await silences(cur.id)).length, was + 1)
  })
})
