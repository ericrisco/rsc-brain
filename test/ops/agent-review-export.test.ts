// Spec rsc-brain-agent-review, CA5 in what leaves the installation and comes back: both exports say which pages an
// agent reviewed, with who, why and when, and which nobody did; an import never turns an agent's review into a
// person's (what nobody reviewed comes in reviewed by whoever imports, as before).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { importTree } from '../../src/ops/import/import.ts'
import { type FileTree, treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { filesOf } from '../helpers/unzip.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

const treeOf = (files: Iterable<[string, string | Buffer]>): FileTree => ({
  files: [...files].map(([path, data]) => {
    const buf = Buffer.from(data)
    return { path, size: buf.length, tooLarge: false, read: async () => buf }
  }),
  skipped: [],
})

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
      ['Hermes (imported)', 'It says what its source says.', at, null],
    )
    assert.equal((agent.agentReview as { owner?: Json }).owner?.name, 'Hermes (imported)')
    for (const address of ['person', 'nobody']) {
      const p = await page(address)
      assert.deepEqual([p.page.unreviewed, p.page.reviewedByAgent, p.agentReview], [false, false, null])
    }

    // Purging another proposal there leaves why it was kept; purging its own takes it, as in the brain it came from.
    const admin = await b.web((await b.person('Ada', { isAdmin: true })).id)
    const purge = async (address: string) => {
      const of = await b.db.one(
        `SELECT r.proposal_id AS id FROM page_revisions r JOIN pages p ON p.id = r.page_id JOIN brains x ON x.id = p.brain_id
          WHERE x.slug = 'in' AND p.address = $1`,
        [address],
      )
      const r = await b.callWeb(admin, 'POST', `/v1/proposals/${of?.id}/purge`, { reason: 'Personal data.' })
      assert.equal(r.status, 200, r.text)
      return (await page('agent')).agentReview?.reason
    }
    assert.equal(await purge('nobody'), 'It says what its source says.')
    assert.equal(await purge('agent'), null)
  })

  // What an import of `format` made of each page, in a new brain of the other installation.
  const importInto = async (slug: string, format: string, before = async () => {}) => {
    const eric = await b.person(`Eric-${slug}`)
    await b.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'Arrives.' })
    await before()
    await importTree(
      { db: b.db, clock: b.clock, who: await principalOfSession(b, await b.web(eric.id)) },
      slug,
      treeFromZip(await get(format)),
      { from: 'out.zip' },
    )
    return async (address: string) =>
      (await b.call(eric.key, 'GET', `/v1/brains/${slug}/pages/${address}`)).body as unknown as {
        page: { unreviewed: boolean; reviewedByAgent: boolean }
        agentReview: {
          agent: string
          keyName: string
          owner: { id: string; name: string }
          reason: string
          at: string
        } | null
      }
  }

  it('the faithful export says which revision one puts back, and the import keeps it', async () => {
    const hand = await a.callWeb(web, 'POST', '/v1/brains/out/wiki/changes', {
      op: 'edit',
      address: 'nobody',
      baseRevision: 1,
      body: 'By hand.',
      reason: 'R.',
    })
    assert.equal(hand.status, 201, hand.text)
    const back = await a.callWeb(web, 'POST', '/v1/brains/out/wiki/changes', {
      op: 'revert',
      address: 'nobody',
      toRevision: 1,
      reason: 'R.',
    })
    assert.equal(back.status, 201, back.text)
    await importInto('restores', 'faithful')
    const r = await b.db.query(
      `SELECT r.revision, r.restores FROM page_revisions r JOIN pages p ON p.id = r.page_id JOIN brains x ON x.id = p.brain_id
        WHERE x.slug = 'restores' AND p.address = 'nobody' ORDER BY 1`,
    )
    assert.deepEqual(
      r.map((x) => [x.revision, x.restores]),
      [
        [1, null],
        [2, null],
        [3, 1],
      ],
    )
    // Said by its own column, not only by the note of the revert.
    const rows = String(filesOf(await get('faithful')).get('page_revisions.ndjson'))
    assert.match(rows, /"restores":1[,}]/)
  })

  it('a service is the agent itself, also when the file names its key: whose review it is does not depend on it', async () => {
    const files = new Map<string, string | Buffer>(filesOf(await get('faithful')))
    const rows = String(files.get('pages.ndjson'))
    assert.match(rows, /"agent_reviewed_key":"Hermes"/)
    files.set('pages.ndjson', rows.replaceAll('"agent_reviewed_key":"Hermes"', '"agent_reviewed_key":"main"'))
    const erin = await b.person('Erin')
    await b.call(erin.key, 'POST', '/v1/brains', { slug: 'key', purpose: 'Arrives.' })
    await importTree(
      { db: b.db, clock: b.clock, who: await principalOfSession(b, await b.web(erin.id)) },
      'key',
      treeOf(files),
      { from: 'out.zip' },
    )
    const { agentReview } = (await b.call(erin.key, 'GET', '/v1/brains/key/pages/agent')).body as {
      agentReview?: { agent: string }
    }
    assert.equal(agentReview?.agent, 'Hermes (imported)')
  })

  it('the readable export, imported again: an agent’s review stays an agent’s', async () => {
    const page = await importInto('again', 'readable')
    const { page: p, agentReview: r } = await page('agent')
    assert.deepEqual([p.unreviewed, p.reviewedByAgent], [true, true])
    assert.deepEqual(
      [r?.agent, r?.owner.name, r?.reason, r?.at],
      ['Hermes (imported)', 'Hermes (imported)', 'It says what its source says.', at],
    )
    for (const address of ['person', 'nobody']) {
      const x = await page(address)
      assert.deepEqual([x.page.unreviewed, x.page.reviewedByAgent, x.agentReview], [false, false, null])
    }
  })

  it('a date no database keeps is refused, and says which page; nothing comes in', async () => {
    const eric = await b.person('Erica')
    const who = await principalOfSession(b, await b.web(eric.id))
    for (const [i, date] of [
      '+275760-09-13T00:00:00.000Z',
      '-000044-03-15T00:00:00.000Z',
      '0000-01-01',
    ].entries()) {
      const slug = `date-${i}`
      await b.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'Arrives.' })
      const page = `---\naddress: "old"\ntitle: "Old"\nreview: "agent"\nreviewed-by-agent: "H"\nagent-review-date: "${date}"\n---\nB.\n`
      await assert.rejects(
        importTree({ db: b.db, clock: b.clock, who }, slug, treeOf([['old.md', page]]), { from: 'x.zip' }),
        (e: { status?: number; message: string }) => {
          assert.equal(e.status, 400, `${date}: ${e.message}`)
          assert.match(e.message, /"old\.md" says an agent reviewed it on .* years 1 to 9999/)
          return true
        },
      )
      assert.equal(
        (
          await b.db.one(
            'SELECT count(*)::int AS n FROM pages p JOIN brains x ON x.id = p.brain_id WHERE x.slug = $1',
            [slug],
          )
        )?.n,
        0,
      )
    }
  })

  it('a person’s agent comes in as imported too, also when that person is a member here', async () => {
    const cole = await a.db.one("SELECT id, email FROM accounts WHERE name = 'Cole'")
    const t = await a.callWeb(await a.web(String(cole?.id)), 'POST', '/v1/me/tokens', {
      name: 'Claude at home',
      perm: 'write',
      brains: ['out'],
      days: 30,
    })
    const key = t.body.token as { id: string; secret: string }
    assert.equal((await a.callWeb(web, 'PUT', `/v1/brains/out/wiki/writers/${key.id}`)).status, 200)
    const hermes = await a.db.one("SELECT id FROM accounts WHERE name = 'Hermes'")
    const p = await a.call(await a.token(String(hermes?.id)), 'POST', '/v1/brains/out/proposals', {
      title: 'home',
      ops: [
        {
          op: 'create',
          address: 'home',
          type: 'topic',
          title: 'Home',
          summary: 'S.',
          body: 'B.',
          sources: [{ url: 'https://example.test/home' }],
          reason: 'R.',
        },
      ],
    })
    assert.equal(p.status, 201, p.text)
    const { fingerprint } = (await a.call(key.secret, 'GET', `/v1/wiki/changes/${p.body.undo}`)).body
    const body = { fingerprint, reason: 'Fine.' }
    const k = await a.call(key.secret, 'POST', `/v1/wiki/changes/${p.body.undo}/keep`, body)
    assert.equal(k.status, 200, k.text)

    const same = await b.person('Cole')
    const page = await importInto('home', 'faithful', async () => {
      await b.db.query('UPDATE accounts SET email = $2 WHERE id = $1', [same.id, cole?.email])
      await b.member('home', same.id, 'contributor')
    })
    const { agentReview: r } = await page('home')
    assert.deepEqual(
      [r?.agent, r?.keyName, r?.owner.name],
      ['Claude at home (imported)', 'Claude at home (imported)', 'Cole (imported)'],
    )
    assert.notEqual(r?.owner.id, same.id, 'never as if that member had reviewed it here')
  })
})
