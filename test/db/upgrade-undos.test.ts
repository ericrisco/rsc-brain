// The update from v0.9.0 to v0.10.0 (spec rsc-brain-agent-review), with a database the real v0.9.0 made
// (test/fixtures/v0.9.0-undos.make.ts): undos of undos that did not say which proposal they came from, a proposal v0.9.0
// purged and left in part, and a page a purge left with words of before. After the update every one of them follows the
// rules of v0.10.0: a purge leaves nothing.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { keptBefore } from '../helpers/kept.ts'
import { skipPg } from '../helpers/pg.ts'
import { updatedFromV09 } from '../helpers/v09.ts'
import type { World } from '../helpers/world.ts'

describe('the update from v0.9.0: undos and purges', { skip: skipPg }, () => {
  let w: World
  let web: string
  before(async () => {
    w = await updatedFromV09()
    w.now = new Date('2026-12-22T10:00:00Z')
    web = await w.web(String((await w.db.one("SELECT id FROM accounts WHERE name = 'Cora'"))?.id))
  })
  after(async () => w.close())

  const proposalOf = async (word: string) =>
    String(
      (
        await w.db.one(
          `SELECT coalesce(c.proposal_id, l.proposal_id) AS id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
             JOIN pages p ON p.address = $1 JOIN wiki_change_parts x ON x.change_id = c.id AND x.page_id = p.id
            WHERE x.created ORDER BY c.created_at LIMIT 1`,
          [word],
        )
      )?.id,
    )
  const purge = async (id: string) => {
    const r = await w.callWeb(web, 'POST', `/v1/proposals/${id}/purge`, { reason: 'Personal data.' })
    assert.equal(r.status, 200, r.text)
  }
  const left = async (word: string) =>
    (
      await w.db.query<{ at: string }>(
        `SELECT 'wiki_log' AS at FROM wiki_log WHERE concat_ws(' ', summary, reason) ILIKE $1
         UNION ALL SELECT 'page_revisions' FROM page_revisions WHERE concat_ws(' ', reason, note) ILIKE $1
         UNION ALL SELECT 'pages' FROM pages WHERE agent_reviewed_reason ILIKE $1
         UNION ALL SELECT 'wiki_changes' FROM wiki_changes WHERE concat_ws(' ', comment, agent_reviewed_reason) ILIKE $1
         UNION ALL SELECT 'proposals' FROM proposals WHERE concat_ws(' ', title, reason) ILIKE $1
         UNION ALL SELECT 'events' FROM events WHERE label ILIKE $1
         UNION ALL SELECT 'entries' FROM entries WHERE concat_ws(' ', title, content) ILIKE $1
         UNION ALL SELECT 'entry_revisions' FROM entry_revisions WHERE concat_ws(' ', title, content) ILIKE $1`,
        [`%${word}%`],
      )
    ).map((x) => x.at)
  it('every undo says which proposal it comes from, however many undos ago: its log, its revision, its activity', async () => {
    for (const [address, undos] of [
      ['alpha', 4],
      ['beta', 2],
      ['gamma', 2],
      ['theta/one', 2],
      ['theta/two', 2],
      ['iota/one', 2],
      ['iota/two', 2],
    ] as const) {
      const id = await proposalOf(address)
      const log = await w.db.query(
        "SELECT proposal_id FROM wiki_log WHERE kind = 'undo' AND $1 = ANY(pages)",
        [address],
      )
      assert.deepEqual(
        log.map((x) => x.proposal_id),
        Array(undos).fill(id),
        address,
      )
      const revisions = await w.db.query(
        "SELECT r.proposal_id FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE r.kind = 'undo' AND p.address = $1",
        [address],
      )
      assert.deepEqual(
        revisions.map((x) => x.proposal_id),
        Array(undos).fill(id),
        address,
      )
    }
    const lost = await w.db.query(
      "SELECT label FROM events WHERE kind = 'wiki.changed' AND target_id IS NULL AND label LIKE '%ndone: %'",
    )
    assert.deepEqual(lost, [])
    const about = await w.db.query(
      "SELECT target_id FROM events WHERE kind = 'wiki.changed' AND label LIKE '%ndone: About Alphavia'",
    )
    assert.deepEqual(
      about.map((x) => x.target_id),
      Array(4).fill(await proposalOf('alpha')),
    )
  })

  it('a purge of the proposal leaves nothing, also of what an agent kept before v0.16', async () => {
    const hermes = String((await w.db.one("SELECT id FROM accounts WHERE name = 'Hermes'"))?.id)
    const later = await w.db.one(
      `SELECT c.id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
        WHERE l.summary LIKE 'Undone: Undone: Undone: About Alphavia%'`,
    )
    await keptBefore(
      w,
      String(later?.id),
      { id: hermes, name: 'Hermes', key: 'test' },
      'Alphavia, as I read it.',
    )
    for (const [address, word] of [
      ['alpha', 'Alphavia'],
      ['beta', 'Betavia'],
      ['theta/one', 'Thetavia'],
      ['iota/one', 'Iotavia'],
    ] as const) {
      assert.ok((await left(word)).length > 5)
      await purge(await proposalOf(address))
      assert.deepEqual(await left(word), [], word)
    }
  })

  it('a correction somebody wrote, that only names one of its changes, stays', async () => {
    const e = await w.db.one("SELECT state, content FROM entries WHERE title = 'Cora on Alphonsia'")
    assert.deepEqual({ ...e }, { state: 'active', content: 'Written by hand about Alphonsia.' })
  })

  it('purging again what v0.9.0 purged in part takes the rest away; the first purge is still the one it says', async () => {
    const id = await proposalOf('gamma')
    const was = await w.db.one('SELECT purged_at, purged_reason FROM proposals WHERE id = $1', [id])
    assert.ok(was?.purged_at)
    assert.ok((await left('Gammavia')).length > 0, 'v0.9.0 left some')
    await purge(id)
    assert.deepEqual(await left('Gammavia'), [])
    assert.deepEqual(
      await w.db.one('SELECT purged_at, purged_reason FROM proposals WHERE id = $1', [id]),
      was,
    )
  })

  it('the corrections of each part undone go, not only the last', async () => {
    assert.equal((await left('the first part')).includes('entries'), true)
    await purge(await proposalOf('delta/one'))
    assert.deepEqual([...(await left('the first part')), ...(await left('the second part'))], [])
  })

  it('a page a purge left with the words of an earlier revision says which', async () => {
    const r = await w.db.query(
      "SELECT r.revision, r.restores FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.address = 'epsilon' ORDER BY 1",
    )
    assert.deepEqual(
      r.map((x) => x.restores),
      [null, null, 2],
    )
  })
})
