// Spec rsc-brain-agent-review, CA5 in what leaves the installation and comes back: both exports say which pages an
// agent reviewed, with who, why and when, and which nobody did; an import never turns an agent's review into a
// person's (what nobody reviewed comes in reviewed by whoever imports, as before).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { importTree } from '../../src/ops/import/import.ts'
import { treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { filesOf } from '../helpers/unzip.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('an agent’s review in the exports and the import (CA5)', { skip: skipPg }, () => {
  let a: World
  let b: World
  let web: string
  let at: string
  const get = async (format: string) => {
    const d = await download(a, { session: web }, `/v1/brains/out/export?format=${format}`)
    assert.equal(d.status, 200)
    return d.bytes
  }

  before(async () => {
    a = await world()
    b = await world({ secret: 'another-installation-secret-of-32-characters-at-least' })
    const cora = await a.person('Cora')
    const cole = await a.person('Cole')
    const hermes = await a.service('Hermes')
    await a.call(cora.key, 'POST', '/v1/brains', { slug: 'out', purpose: 'Leaves.' })
    await a.member('out', cole.id, 'contributor')
    await a.member('out', hermes.id, 'contributor')
    web = await a.web(cora.id)
    const k = await a.db.one('SELECT id FROM credentials WHERE account_id = $1', [hermes.id])
    assert.equal((await a.callWeb(web, 'PUT', `/v1/brains/out/wiki/writers/${k?.id}`)).status, 200)
    const e = await a.call(cole.key, 'POST', '/v1/brains/out/entries', {
      type: 'fact',
      title: 'F',
      content: 'F.',
    })
    const undo: Record<string, string> = {}
    for (const address of ['agent', 'person', 'nobody']) {
      const p = await a.call(cole.key, 'POST', '/v1/brains/out/proposals', {
        title: address,
        ops: [
          {
            op: 'create',
            address,
            type: 'topic',
            title: address,
            summary: 'S.',
            body: 'B.',
            sources: [{ entryId: (e.body.receipt as Json).entryId }],
            reason: 'R.',
          },
        ],
      })
      undo[address] = String(p.body.undo)
    }
    a.advance(60_000)
    at = a.now.toISOString()
    for (const address of ['agent', 'person']) {
      const { fingerprint } = (await a.call(hermes.key, 'GET', `/v1/wiki/changes/${undo[address]}`)).body
      const r = await a.call(hermes.key, 'POST', `/v1/wiki/changes/${undo[address]}/keep`, {
        fingerprint,
        reason: 'It says what its source says.',
      })
      assert.equal(r.status, 200, r.text)
    }
    assert.equal((await a.callWeb(web, 'POST', `/v1/wiki/changes/${undo.person}/keep`)).status, 200)
  })
  after(async () => {
    await a.close()
    await b.close()
  })

  it('the readable export: in the header of the page', async () => {
    const files = filesOf(await get('readable'))
    const head = (address: string) => String(files.get(`wiki/${address}.md`)).split(/^---$/m)[1] as string
    assert.match(head('agent'), /^review: "agent"$/m)
    assert.match(head('agent'), /^reviewed-by-agent: "Hermes"$/m)
    assert.match(head('agent'), new RegExp(`^agent-review-date: "${at}"$`, 'm'))
    assert.match(head('agent'), /^agent-review-reason: "It says what its source says\."$/m)
    assert.match(head('nobody'), /^review: "none"$/m)
    assert.doesNotMatch(head('nobody'), /agent-review|by-agent/)
    assert.match(head('person'), /^review: "person"$/m)
    assert.doesNotMatch(head('person'), /agent-review|by-agent/)
  })

  it('the faithful export says it, and the import keeps it an agent’s, never a person’s', async () => {
    const zip = await get('faithful')
    const files = filesOf(zip)
    const rows = String(files.get('pages.ndjson'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Json)
    const row = (address: string) => rows.find((r) => r.address === address) as Json
    const people = (JSON.parse(String(files.get('manifest.json'))) as { people: Json[] }).people
    assert.equal(people.find((p) => p.ref === row('agent').agent_reviewed_by)?.name, 'Hermes')
    assert.equal(row('agent').agent_reviewed_reason, 'It says what its source says.')
    for (const address of ['person', 'nobody']) assert.equal(row(address).agent_reviewed_by, null)

    const eric = await b.person('Eric')
    await b.call(eric.key, 'POST', '/v1/brains', { slug: 'in', purpose: 'Arrives.' })
    const session = await b.web(eric.id)
    await importTree(
      { db: b.db, clock: b.clock, who: await principalOfSession(b, session) },
      'in',
      treeFromZip(zip),
      { from: 'out.zip' },
    )
    const page = async (address: string) =>
      (await b.call(eric.key, 'GET', `/v1/brains/in/pages/${address}`)).body as {
        page: { unreviewed: boolean; reviewedByAgent: boolean }
        agentReview: Json | null
      }
    const agent = await page('agent')
    assert.deepEqual([agent.page.unreviewed, agent.page.reviewedByAgent], [true, true])
    assert.deepEqual(
      [agent.agentReview?.agent, agent.agentReview?.reason, agent.agentReview?.at, agent.agentReview?.change],
      ['Hermes', 'It says what its source says.', at, null],
    )
    for (const address of ['person', 'nobody']) {
      const p = await page(address)
      assert.deepEqual([p.page.unreviewed, p.page.reviewedByAgent, p.agentReview], [false, false, null])
    }
  })
})
