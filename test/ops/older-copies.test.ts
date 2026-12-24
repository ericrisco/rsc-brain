// Spec rsc-brain-trust-valid-keys, C7: a copy of before v0.16, restored or imported, brings nothing that waits for a
// review, no page marked and no brain that asks first. What an export said of who had reviewed a page is not brought:
// it is no longer said of a page. And what the exports say now.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { restore } from '../../src/ops/backup/restore.ts'
import { importTree } from '../../src/ops/import/import.ts'
import { type FileTree, treeFromZip } from '../../src/ops/import/tree.ts'
import { download } from '../helpers/download.ts'
import { olderCopy } from '../helpers/older-copy.ts'
import { freshDatabase, skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { filesOf } from '../helpers/unzip.ts'
import { fill014, historyOf, migrateTo014, OLD_STATES } from '../helpers/v014.ts'
import { TEST_SECRET, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

const treeOf = (files: Iterable<[string, string | Buffer]>): FileTree => ({
  files: [...files].map(([path, data]) => {
    const buf = Buffer.from(data)
    return { path, size: buf.length, tooLarge: false, read: async () => buf }
  }),
  skipped: [],
})

for (const [release, before] of [
  ['0.14.1', '0048'],
  ['0.15.1', '0049'],
] as const)
  describe(`a copy of v${release}, restored`, { skip: skipPg }, () => {
    it('nothing waits for a review and no page is marked; the history and what waited for a person stay', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'brain-older-'))
      const old = await freshDatabase()
      const now = await freshDatabase()
      try {
        await migrateTo014(old.db, before)
        await fill014(old.db)
        await old.db.query("UPDATE installation SET name = 'Older' WHERE id = 1")
        const clock = () => new Date('2026-12-24T10:00:00Z')
        const file = join(dir, 'older.rscb')
        const migrations = (await old.db.query('SELECT id FROM schema_migrations ORDER BY id')).map((r) =>
          String(r.id),
        )
        const held = await olderCopy(old.db, file, {
          release,
          migrations,
          installation: { id: 1, name: 'Older' },
        })
        // Its pages say what a person had seen of them, in a column there is no more (A8).
        assert.ok(held.get('pages')?.includes('reviewed_revision'))
        await restore(now.db, {
          file,
          key: TEST_SECRET,
          targetSecret: TEST_SECRET,
          keepKeys: false,
          clock,
        })
        assert.deepEqual(
          (await now.db.query('SELECT state FROM wiki_changes ORDER BY id')).map((r) => r.state),
          ['accepted', ...OLD_STATES.slice(1)],
        )
        assert.deepEqual(await historyOf(now.db), await historyOf(old.db))
        const pages = (db: typeof now.db) =>
          db.query('SELECT id, address, revision, body FROM pages ORDER BY id')
        assert.equal((await pages(now.db)).length, 3)
        assert.deepEqual(await pages(now.db), await pages(old.db))
        assert.equal(await seenColumn(now.db), 0)
        assert.equal((await now.db.one('SELECT write_mode AS m FROM wiki_settings'))?.m, 'auto')
        const p = await now.db.one(
          'SELECT p.status, o.status AS op, o.hold_reason FROM proposals p JOIN proposal_ops o ON o.proposal_id = p.id',
        )
        assert.deepEqual({ ...p }, { status: 'pending', op: 'pending', hold_reason: 'ask_first' })
      } finally {
        await old.drop()
        await now.drop()
        await rm(dir, { recursive: true, force: true })
      }
    })
  })

const seenColumn = async (db: Db) =>
  Number(
    (
      await db.one(
        "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'pages' AND column_name = 'reviewed_revision'",
      )
    )?.n,
  )

describe('an export of before v0.16, imported', { skip: skipPg }, () => {
  let a: World
  let b: World
  let web: string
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
    await a.call(cora.key, 'POST', '/v1/brains', { slug: 'out', purpose: 'Leaves.' })
    await a.member('out', cole.id, 'contributor')
    web = await a.web(cora.id)
    assert.equal((await a.callWeb(web, 'PUT', '/v1/brains/out/wiki/settings', { staleDays: 77 })).status, 200)
    for (const address of ['agent', 'nobody']) {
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
            sources: [{ url: 'https://example.com/a' }],
            reason: 'R.',
          },
        ],
      })
      assert.equal(p.body.status, 'applied', p.text)
    }
  })
  after(async () => {
    await a.close()
    await b.close()
  })

  // What an import of these files made of the brain, in a new one of the other installation.
  const importInto = async (slug: string, tree: FileTree) => {
    const eric = await b.person(`Eric-${slug}`)
    await b.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'Arrives.' })
    await importTree(
      { db: b.db, clock: b.clock, who: await principalOfSession(b, await b.web(eric.id)) },
      slug,
      tree,
      {
        from: 'out.zip',
      },
    )
    const read = async (path: string) => (await b.call(eric.key, 'GET', `/v1/brains/${slug}${path}`)).body
    return read
  }
  const clean = async (read: (path: string) => Promise<Json>, addresses: string[]) => {
    for (const address of addresses) {
      const { page } = (await read(`/pages/${address}`)) as { page: Json }
      assert.deepEqual([page.unreviewed, page.reviewedByAgent], [false, false], address)
    }
    const { stats } = (await read('')).brain as { stats: { pendingReview: number; pendingProposals: number } }
    assert.deepEqual([stats.pendingReview, stats.pendingProposals], [0, 0])
    assert.deepEqual((await read('/wiki/changes')).items, [])
    assert.equal((await read('/wiki/settings')).writeMode, 'auto')
  }

  it('a faithful one that says an agent reviewed a page, of a brain that asked first', async () => {
    const files = new Map<string, string | Buffer>(filesOf(await get('faithful')))
    const rows = (name: string) =>
      String(files.get(name))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Json)
    const manifest = JSON.parse(String(files.get('manifest.json'))) as { people: Array<{ ref: string }> }
    files.set(
      'pages.ndjson',
      rows('pages.ndjson')
        .map((r) =>
          JSON.stringify({
            ...r,
            reviewed_revision: 0,
            ...(r.address === 'agent'
              ? {
                  agent_reviewed_by: manifest.people[0]?.ref,
                  agent_reviewed_key: 'Hermes',
                  agent_reviewed_reason: 'It says what its source says.',
                  agent_reviewed_at: '2026-12-01T10:00:00.000Z',
                }
              : {
                  agent_reviewed_by: null,
                  agent_reviewed_key: null,
                  agent_reviewed_reason: null,
                  agent_reviewed_at: null,
                }),
          }),
        )
        .join('\n'),
    )
    files.set(
      'wiki_settings.ndjson',
      rows('wiki_settings.ndjson')
        .map((r) => JSON.stringify({ ...r, write_mode: 'ask_first' }))
        .join('\n'),
    )
    const read = await importInto('faithful', treeOf(files))
    await clean(read, ['agent', 'nobody'])
    assert.equal((await read('/wiki/settings')).staleDays, 77, 'its other settings come')
  })

  describe('of what waits in part', () => {
    let cole: { key: string }
    let writer: string
    const coraWeb = async () =>
      a.web(String((await a.db.one("SELECT id FROM accounts WHERE name = 'Cora'"))?.id))
    // A brain with a page a person protected and another they corrected, and a key that writes there directly.
    const brain = async (slug: string) => {
      const curator = await coraWeb()
      const at = `/v1/brains/${slug}`
      const make = await a.callWeb(curator, 'POST', '/v1/brains', { slug, purpose: 'Leaves.' })
      assert.ok(make.status < 300, make.text)
      const who = await a.person(`Cole-${slug}`)
      cole = who
      await a.member(slug, who.id, 'contributor')
      const t = await a.callWeb(await a.web(who.id), 'POST', '/v1/me/tokens', {
        name: 'Writer',
        perm: 'write',
        brains: [slug],
        days: 30,
      })
      const token = t.body.token as { id: string; secret: string }
      writer = token.secret
      assert.equal((await a.callWeb(curator, 'PUT', `${at}/wiki/writers/${token.id}`)).status, 200)
      const made = await a.call(cole.key, 'POST', `${at}/proposals`, {
        title: 'Pages',
        ops: [create('kept'), create('priced')],
      })
      assert.equal(made.body.status, 'applied', made.text)
      const p = await a.callWeb(curator, 'PUT', `${at}/protection/kept`, { protected: true })
      assert.equal(p.status, 200, p.text)
      const c = await a.callWeb(curator, 'POST', `${at}/corrections`, {
        title: 'No',
        content: 'The price is 20.',
        page: 'priced',
      })
      assert.equal(c.status, 201, c.text)
      return at
    }
    const create = (address: string) => ({
      op: 'create',
      address,
      type: 'topic',
      title: address,
      summary: 'S.',
      body: 'B.',
      sources: [{ url: 'https://example.com/a' }],
      reason: 'Freedonix asked.',
    })
    const edit = (address: string) => ({ op: 'edit', address, baseRevision: 1, body: 'C.', reason: 'R.' })
    const faithful = async (slug: string) => {
      const d = await download(a, { session: await coraWeb() }, `/v1/brains/${slug}/export?format=faithful`)
      assert.equal(d.status, 200)
      return treeFromZip(d.bytes)
    }
    const partsIn = async (slug: string) =>
      (
        await b.db.query(
          `SELECT p.title, p.status, string_agg(o.status, ' ' ORDER BY o.idx) AS parts
             FROM proposals p JOIN proposal_ops o ON o.proposal_id = p.id JOIN brains x ON x.id = p.brain_id
            WHERE x.slug = $1 GROUP BY p.id ORDER BY p.title COLLATE "C", p.status`,
          [slug],
        )
      ).map((r) => [r.title, r.status, r.parts])

    it('a proposal purged before v0.16 waits no more; one nobody purged still waits (A7)', async () => {
      const at = await brain('halves')
      const send = async (title: string, ops: Json[]) => {
        const r = await a.call(cole.key, 'POST', `${at}/proposals`, { title, ops })
        assert.equal(r.status, 201, r.text)
        return String((r.body.proposal as Json).id)
      }
      const half = await send('Purged half', [create('one'), edit('kept')])
      const whole = await send('Purged whole', [edit('kept')])
      await send('Waits', [create('two'), edit('kept')])
      // As a version before v0.16 left them when it purged them.
      await a.db.query("UPDATE proposals SET title = '[purged]', purged_at = $2 WHERE id = ANY($1)", [
        [half, whole],
        a.clock(),
      ])
      const read = await importInto('halves', await faithful('halves'))
      assert.deepEqual(await partsIn('halves'), [
        ['Pages', 'applied', 'applied applied'],
        ['Waits', 'partially_applied', 'applied pending'],
        ['[purged]', 'applied', 'applied undone'],
        ['[purged]', 'withdrawn', 'undone'],
      ])
      const { stats } = (await read('')).brain as { stats: { pendingProposals: number } }
      assert.equal(stats.pendingProposals, 1)
    })

    it('purging the proposal of a direct write that waited in part takes away why it wrote each page', async () => {
      const at = await brain('direct')
      const r = await a.call(writer, 'POST', `${at}/wiki/write`, {
        title: 'Prices',
        ops: [create('free'), edit('priced')],
      })
      assert.deepEqual([r.body.applied, (r.body.held as Json[]).length], [true, 1], r.text)
      await importInto('direct', await faithful('direct'))
      const why = () =>
        b.db.one(
          `SELECT r.kind, r.reason, r.proposal_id AS id FROM page_revisions r JOIN pages p ON p.id = r.page_id
             JOIN brains x ON x.id = p.brain_id WHERE x.slug = 'direct' AND p.address = 'free'`,
        )
      const was = await why()
      assert.deepEqual([was?.kind, was?.reason], ['write', 'Freedonix asked.'])
      const boss = await b.web((await b.person('Berta', { isAdmin: true })).id)
      const purged = await b.callWeb(boss, 'POST', `/v1/proposals/${was?.id}/purge`, { reason: 'A name.' })
      assert.equal(purged.status, 200, purged.text)
      assert.equal((await why())?.reason, null)
    })
  })

  it('a readable one whose pages say who reviewed them, also on a date no database keeps', async () => {
    const files = new Map<string, string | Buffer>(filesOf(await get('readable')))
    const said = {
      agent:
        'review: "agent"\nreviewed-by-agent: "Hermes"\nagent-review-date: "+275760-09-13T00:00:00.000Z"\nagent-review-reason: "Fine."\n',
      nobody: 'review: "none"\n',
    }
    for (const [address, lines] of Object.entries(said)) {
      const path = `wiki/${address}.md`
      const text = String(files.get(path))
      assert.doesNotMatch(text, /^(agent-)?review/m, 'it is no longer said')
      files.set(path, text.replace(/^---\n/, `---\n${lines}`))
    }
    await clean(await importInto('readable', treeOf(files)), ['agent', 'nobody'])
  })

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
    await importInto('restores', treeFromZip(await get('faithful')))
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
})
