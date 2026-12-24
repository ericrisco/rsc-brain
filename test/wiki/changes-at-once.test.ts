// What several do on the same wiki at once, and what a purge of a proposal reaches: its changes, their undos and what was
// written about them, what a key kept before v0.16 too (test/helpers/kept.ts).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { wikiTurn } from '../../src/domain/wiki/turn.ts'
import { keptBefore } from '../helpers/kept.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type AgentReview = {
  agent: string
  account: { id: string; name: string }
  keyName: string
  reason: string | null
  at: string
}
type Change = {
  id: string
  state: string
  decidedBy: string | null
  decidedAt: string | null
  agentReview: AgentReview | null
}

// Inside a transaction: waits until two others stand behind it, the second one maybe only behind the first.
async function bothWait(db: Db): Promise<void> {
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
    const r = await db.one(
      `WITH RECURSIVE waits AS MATERIALIZED (
           SELECT pid, pg_blocking_pids(pid) AS behind FROM (SELECT DISTINCT pid FROM pg_locks WHERE NOT granted) x),
         line AS (SELECT pid FROM waits WHERE pg_backend_pid() = ANY(behind)
                  UNION SELECT w.pid FROM waits w JOIN line l ON l.pid = ANY(w.behind))
       SELECT count(*)::int AS n FROM line`,
    )
    if (Number(r?.n) >= 2) return
  }
  throw new Error('the two do not wait for this transaction')
}

describe('changes of a wiki, at once and purged', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let hermes: { id: string; key: string }
  let factory: { id: string; key: string }
  let coraWeb: string
  let coleWeb: string
  let source: string
  let n = 0

  const create = (address: string, body = `Text of ${address}.`) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: `About ${address}.`,
    body,
    sources: [{ entryId: source }],
    reason: 'From the journal.',
  })
  const edit = (address: string, baseRevision: number, body: string) => ({
    op: 'edit',
    address,
    baseRevision,
    body,
    reason: 'Better.',
  })
  const fresh = () => {
    n += 1
    return `p/${n}`
  }
  const letWrite = async (keyId: string) =>
    assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/wiki/writers/${keyId}`)).status, 200)
  const keyIdOf = async (accountId: string) =>
    String(
      (await w.db.one("SELECT id FROM credentials WHERE account_id = $1 AND kind = 'main'", [accountId]))?.id,
    )
  const token = async (web: string, name: string) => {
    const t = await w.callWeb(web, 'POST', '/v1/me/tokens', { name, perm: 'write', brains: ['ar'], days: 30 })
    return t.body.token as { id: string; secret: string }
  }
  const propose = async (key: string, ops: Json[], title = 'A change') => {
    const r = await w.call(key, 'POST', '/v1/brains/ar/proposals', { title, ops })
    assert.equal(r.status, 201, r.text)
    assert.match(String(r.body.undo), /^chg_/)
    return String(r.body.undo)
  }
  const kept = (id: string, reason: string) =>
    keptBefore(w, id, { id: hermes.id, name: 'Hermes', key: 'main' }, reason)
  const changeOf = async (id: string) => {
    const r = await w.callWeb(coraWeb, 'GET', `/v1/wiki/changes/${id}`)
    assert.equal(r.status, 200, r.text)
    return r.body.change as unknown as Change
  }
  const tray = async (state: string) =>
    (
      (await w.callWeb(coraWeb, 'GET', `/v1/brains/ar/wiki/changes?state=${state}&limit=200`)).body
        .items as Change[]
    ).map((c) => c.id)
  const refused = async (r: Call, status: number, code: string, id: string, state = 'accepted') => {
    assert.equal(r.status, status, r.text)
    assert.equal(r.body.error?.code, code)
    assert.ok(r.body.error?.howToProceed)
    assert.equal((await changeOf(id)).state, state, 'nothing changed')
  }

  // Undoes a change with a key; the undo is a change of its own.
  const undo = async (key: string, id: string, body: Json = {}) => {
    const before = await tray('accepted')
    const r = await w.call(key, 'POST', `/v1/wiki/changes/${id}/undo`, body)
    assert.equal(r.status, 200, r.text)
    return (await tray('accepted')).find((x) => !before.includes(x)) as string
  }
  // A page a curator wrote in the web.
  const byCora = async (address: string) => {
    const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
      op: 'create',
      address,
      type: 'topic',
      title: 'T',
      summary: 'S.',
      body: 'As it was.',
    })
    assert.equal(r.status, 201, r.text)
  }
  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    hermes = await w.service('Hermes')
    factory = await w.service('Factory')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'ar', purpose: 'Agent review.' })
    for (const a of [cole, hermes, factory]) await w.member('ar', a.id, 'contributor')
    coraWeb = await w.web(cora.id)
    coleWeb = await w.web(cole.id)
    await letWrite(await keyIdOf(hermes.id))
    const e = await w.call(cole.key, 'POST', '/v1/brains/ar/entries', {
      type: 'learning',
      title: 'Hooks',
      content: 'Hooks matter.',
    })
    source = (e.body.receipt as { entryId: string }).entryId
  })
  after(async () => w.close())

  describe('at the same time, on the same wiki', () => {
    const ROUNDS = 12
    let boss: string
    before(async () => {
      boss = await w.web((await w.person('Berta', { isAdmin: true })).id)
      await letWrite(await keyIdOf(factory.id))
    })
    // A page of the brain, purged of a word while the others work: every round has its own.
    const purgePage = async (word: string) => {
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: `It says ${word}.`,
      })
      return () =>
        w.callWeb(boss, 'POST', '/v1/brains/ar/wiki/purge', {
          address: a,
          revision: 1,
          text: [word],
          reason: 'Personal data.',
        })
    }
    const against = async (
      name: string,
      prepare: (word: string) => Promise<() => Promise<Call>>,
      also: string[] = [],
    ) => {
      for (let i = 0; i < ROUNDS; i++) {
        const word = `${name}word${i}`
        const purge = await purgePage(word)
        // Given the word, the job holds it in what it locks, so the purge has to write there too.
        const job = await prepare(word)
        const [p, j] = await Promise.all([purge(), job()])
        assert.equal(p.status, 200, `${name}, round ${i}, the purge: ${p.text}`)
        assert.ok(
          j.status < 300 || also.includes(String(j.body.error?.code)),
          `${name}, round ${i}: ${j.status} ${j.text}`,
        )
      }
    }

    it('a page purge and a person who undoes, protects, sets or writes: both end', async () => {
      const web =
        (path: string, body: Json = {}) =>
        () =>
          w.callWeb(coraWeb, 'POST', path, body)
      await against(
        'undo',
        async () => web(`/v1/wiki/changes/${await propose(cole.key, [create(fresh())])}/undo`),
        ['change_changed'],
      )
      await against('write', async () =>
        web('/v1/brains/ar/wiki/changes', { ...create(fresh()), sources: [] }),
      )
      await against('protect', async () => {
        const a = fresh()
        await byCora(a)
        return () => w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
      })
      const set = (usageNote: string) =>
        w.callWeb(coraWeb, 'PUT', '/v1/brains/ar/wiki/settings', { usageNote })
      await against('set', async (word) => {
        assert.equal((await set(`A note about ${word}.`)).status, 200)
        return () => set('Short.')
      })
    })

    it('a page purge takes nothing before the brain: who has it, without the turn, ends first', async () => {
      const word = 'Zembla'
      const purge = await purgePage(word)
      const note = (usageNote: string) =>
        w.callWeb(coraWeb, 'PUT', '/v1/brains/ar/wiki/settings', { usageNote })
      assert.equal((await note(`A note about ${word}.`)).status, 200)
      let purging: Promise<Call> | undefined
      // What saving the settings does, with the purge arriving halfway.
      await w.db.tx(async (db) => {
        const brain = await db.one("SELECT id FROM brains WHERE slug = 'ar' FOR SHARE")
        purging = outside(purge)
        assert.equal(await waitsFor(db, purging), true)
        await db.query("UPDATE wiki_settings SET usage_note = 'Short.' WHERE brain_id = $1", [brain?.id])
      })
      assert.equal((await purging)?.status, 200)
      const now = await w.db.one(
        "SELECT usage_note FROM wiki_settings s JOIN brains b ON b.id = s.brain_id WHERE b.slug = 'ar'",
      )
      assert.equal(now?.usage_note, 'Short.')
    })

    it('a page purge and a key that undoes, proposes, writes, decides or withdraws: both end', async () => {
      const post = (key: string, path: string, body: Json) => () => w.call(key, 'POST', path, body)
      const brain = '/v1/brains/ar'
      await against(
        'agentundo',
        async () =>
          post(hermes.key, `/v1/wiki/changes/${await propose(cole.key, [create(fresh())])}/undo`, {}),
        ['change_changed'],
      )
      await against('propose', async () =>
        post(cole.key, `${brain}/proposals`, { title: 'P', ops: [create(fresh())] }),
      )
      await against('agentwrite', async () =>
        post(hermes.key, `${brain}/wiki/write`, { title: 'W', ops: [create(fresh())] }),
      )
      const held = async (word = 'nothing') => {
        const a = fresh()
        await byCora(a)
        await w.callWeb(coraWeb, 'PUT', `${brain}/protection/${a}`, { protected: true })
        const p = await w.call(cole.key, 'POST', `${brain}/proposals`, {
          title: `Held, about ${word}`,
          ops: [edit(a, 1, 'By Cole.')],
        })
        return String((p.body.proposal as Json).id)
      }
      await against('decide', async () => {
        const id = await held()
        const { fingerprint } = (await w.call(hermes.key, 'GET', `/v1/proposals/${id}/review`)).body
        return post(hermes.key, `/v1/proposals/${id}/approve`, { fingerprint })
      }, ['proposal_changed'])
      await against('withdraw', async (word) =>
        post(cole.key, `/v1/proposals/${await held(word)}/withdraw`, {}),
      )
    })

    // The turn of the wiki, held while `during` runs.
    const holding = async (during: (db: Db) => Promise<void>) => {
      await w.db.tx(async (db) => {
        await wikiTurn(db, String((await db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id))
        await outside(() => during(db))
      })
    }
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

    it('protecting a page waits for whoever is writing the wiki', async () => {
      const a = fresh()
      await byCora(a)
      let protecting: Promise<Call> | undefined
      await holding(async (db) => {
        protecting = w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${a}`, { protected: true })
        assert.equal(await waitsFor(db, protecting), true)
      })
      assert.equal((await protecting)?.status, 200)
    })

    it('whoever may not do it is told at once, without waiting: an outsider learns nothing from the wait', async () => {
      const outsider = await w.person('Otto')
      const reader = await w.person('Rita')
      await w.member('ar', reader.id, 'reader')
      const ottoWeb = await w.web(outsider.id)
      const a = fresh()
      const id = await propose(factory.key, [create(a)])
      const pid = (await w.db.one('SELECT proposal_id AS id FROM wiki_changes WHERE id = $1', [id]))?.id
      const brain = '/v1/brains/ar'
      const body = { title: 'P', ops: [create(fresh())] }
      await holding(async () => {
        const all = Promise.all([
          w.call(outsider.key, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
          w.callWeb(ottoWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
          w.call(outsider.key, 'POST', `${brain}/proposals`, body),
          w.call(outsider.key, 'POST', `${brain}/wiki/write`, body),
          w.call(outsider.key, 'POST', `/v1/proposals/${pid}/withdraw`),
          w.callWeb(ottoWeb, 'POST', `/v1/proposals/${pid}/approve`, { fingerprint: 'x' }),
          w.callWeb(ottoWeb, 'PUT', `${brain}/protection/${a}`, { protected: true }),
          w.callWeb(ottoWeb, 'POST', `${brain}/wiki/changes`, edit(a, 1, 'x')),
          w.callWeb(ottoWeb, 'PUT', `${brain}/wiki/debates`, { a, b: 'x', known: true }),
          w.call(reader.key, 'POST', `${brain}/proposals`, body),
          w.call(reader.key, 'POST', `${brain}/wiki/write`, body),
          w.call(cole.key, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
        ])
        const said = await Promise.race([all, pause(5000).then(() => null)])
        assert.deepEqual(
          said?.map((r) => r.status),
          [...Array(9).fill(404), 403, 403, 403],
        )
      })
    })

    it('taking the permission back waits for an undo that already asked for it', async () => {
      const k = await token(coleWeb, 'Cole in a hurry')
      await letWrite(k.id)
      const id = await propose(factory.key, [create(fresh())])
      const sha = createHash('sha256').update('held').digest('hex')
      const order: string[] = []
      let both: Promise<[Call, Call]> | undefined
      // The turn of its request key, held here, stops the undo once it has its permission.
      await w.db.tx(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${k.id}:${sha}`])
        const undone = outside(() =>
          w.call(k.secret, 'POST', `/v1/wiki/changes/${id}/undo`, { requestKey: 'held' }),
        )
        void undone.then(() => order.push('undone'))
        assert.equal(await waitsFor(db, undone), true)
        const revoked = outside(() => w.callWeb(coraWeb, 'DELETE', `/v1/brains/ar/wiki/writers/${k.id}`))
        void revoked.then(() => order.push('revoked'))
        both = Promise.all([undone, revoked])
        await bothWait(db)
        assert.deepEqual(order, [], 'neither ends before the other’s turn')
      })
      const [undone, revoked] = (await both) as [Call, Call]
      assert.equal(undone.status, 200, undone.text)
      assert.ok(revoked.status < 300, revoked.text)
    })

    it('an undo and taking the permission back: undone before it, or refused after it; never after', async () => {
      const k = await token(coleWeb, 'Cole on and off')
      for (let i = 0; i < ROUNDS; i++) {
        await letWrite(k.id)
        const id = await propose(factory.key, [create(fresh())])
        const jobs = [
          () => w.call(k.secret, 'POST', `/v1/wiki/changes/${id}/undo`, {}),
          () => w.callWeb(coraWeb, 'DELETE', `/v1/brains/ar/wiki/writers/${k.id}`),
        ]
        const done = await Promise.all((i % 2 ? jobs : jobs.toReversed()).map((f) => f()))
        const [undone, revoked] = (i % 2 ? done : done.toReversed()) as [Call, Call]
        assert.ok(revoked.status < 300, revoked.text)
        assert.ok(undone.status === 200 || undone.body.error?.code === 'web_only', undone.text)
        assert.equal((await changeOf(id)).state, undone.status === 200 ? 'undone' : 'accepted')
      }
    })
  })

  describe('a purged proposal leaves nothing behind', () => {
    let bossWeb: string
    before(async () => {
      bossWeb = await w.web((await w.person('Bruna', { isAdmin: true })).id)
    })
    const purge = async (id: string) => {
      const pid = (
        await w.db.one(
          `SELECT coalesce(c.proposal_id, l.proposal_id) AS id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
            WHERE c.id = $1`,
          [id],
        )
      )?.id
      const r = await w.callWeb(bossWeb, 'POST', `/v1/proposals/${pid}/purge`, { reason: 'Personal data.' })
      assert.equal(r.status, 200, r.text)
    }
    // Every place of the wiki and its activity that could still say it.
    const left = async (word: string) =>
      (
        await w.db.query<{ at: string }>(
          `SELECT 'wiki_log' AS at FROM wiki_log WHERE concat_ws(' ', summary, reason) ILIKE $1
           UNION ALL SELECT 'page_revisions' FROM page_revisions WHERE concat_ws(' ', reason, note) ILIKE $1
           UNION ALL SELECT 'pages' FROM pages WHERE agent_reviewed_reason ILIKE $1
           UNION ALL SELECT 'wiki_changes' FROM wiki_changes WHERE concat_ws(' ', comment, agent_reviewed_reason) ILIKE $1
           UNION ALL SELECT 'proposals' FROM proposals WHERE concat_ws(' ', title, reason) ILIKE $1
           UNION ALL SELECT 'events' FROM events WHERE label ILIKE $1
           UNION ALL SELECT 'request_keys' FROM request_keys WHERE receipt::text ILIKE $1
           UNION ALL SELECT 'entries' FROM entries WHERE concat_ws(' ', title, content) ILIKE $1
           UNION ALL SELECT 'audit' FROM audit WHERE detail ILIKE $1`,
          [`%${word}%`],
        )
      ).map((x) => x.at)

    it('nor in the undo of it an agent kept, however many undos later', async () => {
      const id = await propose(factory.key, [create(fresh())], 'About Quillonia')
      const t = await token(coleWeb, 'Cole undoes')
      await letWrite(t.id)
      let last = id
      for (const round of [1, 2, 3]) {
        last = await undo(t.secret, last, { comment: `Quillonia, round ${round}.` })
        await kept(last, `Quillonia, seen ${round}.`)
      }
      assert.ok((await left('Quillonia')).length > 5)
      await purge(id)
      assert.deepEqual(await left('Quillonia'), [])
      const c = await changeOf(last)
      assert.deepEqual(
        [c.state, c.agentReview?.agent, c.agentReview?.reason],
        ['kept_by_agent', 'Hermes', null],
      )
    })

    it('nor in undos whose line does not name the proposal, however many: what is written after names it', async () => {
      const t = await token(coleWeb, 'Cole undoes too')
      await letWrite(t.id)
      const id = await propose(factory.key, [create(fresh())], 'About Ruritanix')
      let last = id
      for (const n of [1, 2, 3, 4]) last = await undo(t.secret, last, { comment: `Ruritanix, round ${n}.` })
      // As v0.9 stored them: from the second on, nothing says which proposal they come from.
      await w.db.query(
        `UPDATE wiki_log SET proposal_id = NULL WHERE kind = 'undo' AND summary LIKE 'Undone: Undone: %About Ruritanix'`,
      )
      await w.db.query(
        "UPDATE events SET target_id = NULL WHERE kind = 'wiki.changed' AND label LIKE 'Undone: Undone: %About Ruritanix'",
      )
      await w.db.query(
        `UPDATE page_revisions r SET proposal_id = NULL FROM wiki_change_parts x
          WHERE x.change_id = $1 AND r.page_id = x.page_id AND r.kind = 'undo'`,
        [id],
      )
      await kept(last, 'Ruritanix, seen.')
      const of = await w.db.one('SELECT proposal_id AS id FROM wiki_changes WHERE id = $1', [id])
      const web = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${last}/undo`, {
        comment: 'Ruritanix, by hand.',
      })
      assert.equal(web.status, 200, web.text)
      const line = await w.db.one(
        "SELECT proposal_id AS id FROM wiki_log WHERE reason = 'Ruritanix, by hand.'",
      )
      assert.deepEqual(line, of)
      await purge(id)
      assert.deepEqual(await left('Ruritanix'), [])
    })

    it('an undo that waited behind a purge is refused, with nothing written; sent again, it is done', async () => {
      const a = fresh()
      await byCora(a)
      const id = await propose(factory.key, [edit(a, 1, 'It names Freedonix.')], 'About Freedonix')
      const other = await propose(factory.key, [create(fresh())], 'About something else')
      const page = () =>
        w.callWeb(bossWeb, 'POST', '/v1/brains/ar/wiki/purge', {
          address: a,
          revision: 2,
          text: ['Freedonix'],
          reason: 'Personal data.',
        })
      const web = (x: string, body: Json) => w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${x}/undo`, body)
      const key = (x: string, body: Json) => w.call(hermes.key, 'POST', `/v1/wiki/changes/${x}/undo`, body)
      for (const [purging, undoing, change] of [
        [() => purge(id), web, id],
        [page, key, other],
      ] as const) {
        const body = { comment: 'Freedonix is wrong.', requestKey: `behind-${change}` }
        let both: Promise<[unknown, Call]> | undefined
        await w.db.tx(async (db) => {
          await wikiTurn(db, String((await db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id))
          const p = outside<Promise<unknown>>(purging)
          assert.equal(await waitsFor(db, p), true)
          both = Promise.all([p, outside(() => undoing(change, body))])
          await bothWait(db)
        })
        const [, r] = (await both) as [unknown, Call]
        await refused(r, 409, 'change_changed', change)
        assert.equal(((r.body.error as unknown as Json).current as { change: Change }).change.id, change)
        assert.deepEqual(await left('Freedonix'), [])
        const again = await undoing(change, { ...body, comment: 'It is wrong.' })
        assert.equal(again.status, 200, again.text)
      }
      assert.deepEqual(await left('Freedonix'), [])
    })

    it('the corrections its return and its undos left go, edited since or not; one that only names it stays', async () => {
      const guard = fresh()
      await byCora(guard)
      await w.callWeb(coraWeb, 'PUT', `/v1/brains/ar/protection/${guard}`, { protected: true })
      const r = await w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
        title: 'About Krakovix',
        ops: [create(fresh()), create(fresh()), edit(guard, 1, 'Protected.')],
      })
      const pid = String((r.body.proposal as Json).id)
      const id = String(r.body.undo)
      const { fingerprint } = (await w.callWeb(coraWeb, 'GET', `/v1/proposals/${pid}/review`)).body
      const back = await w.callWeb(coraWeb, 'POST', `/v1/proposals/${pid}/return`, {
        fingerprint,
        comment: 'Krakovix, not here.',
      })
      assert.equal(back.status, 200, back.text)
      for (const part of [0, 1])
        assert.equal(
          (
            await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, {
              parts: [part],
              comment: `Krakovix, part ${part}.`,
            })
          ).status,
          200,
        )
      const taught = await w.db.query(
        "SELECT id FROM entries WHERE type = 'correction' AND content LIKE 'Krakovix%' ORDER BY created_at, id",
      )
      assert.equal(taught.length, 3)
      const change = (entry: unknown, body: Json) =>
        w.callWeb(coraWeb, 'PATCH', `/v1/entries/${entry}`, { baseRevision: 1, ...body })
      const edited = await change(taught[0]?.id, { title: 'Krakovix, said better', refs: [] })
      assert.equal(edited.status, 200, edited.text)
      const mine: string[] = []
      for (const ref of [pid, id]) {
        const c = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/corrections', {
          title: `Undone: by hand, about ${ref}`,
          content: 'Written by Cora.',
        })
        assert.equal(c.status, 201, c.text)
        mine.push(String((c.body.receipt as Json).entryId))
        assert.equal((await change(mine.at(-1), { refs: [ref] })).status, 200)
      }
      // One a person wrote in the same words, and one a service relays, which may name it from the start.
      const words = await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/corrections', {
        title: 'Undone: by hand',
        content: `Written by Cora.\n\nUndone parts of change ${id}: x.`,
      })
      const relayed = await w.call(factory.key, 'POST', '/v1/brains/ar/corrections/relay', {
        title: 'Undone: relayed',
        content: 'Written by Cora.',
        refs: [pid],
        onBehalf: cora.id,
      })
      for (const c of [words, relayed]) {
        assert.equal(c.status, 201, c.text)
        mine.push(String((c.body.receipt as Json).entryId))
      }
      await purge(id)
      assert.deepEqual(await left('Krakovix'), [])
      const stay = await w.db.query(
        'SELECT state, left(content, 16) AS content FROM entries WHERE id = ANY($1)',
        [mine],
      )
      assert.deepEqual(
        stay.map((x) => ({ ...x })),
        Array(4).fill({ state: 'active', content: 'Written by Cora.' }),
      )
    })

    it('a purge of a page empties the operation that wrote it, never the one an undo of it happens to number', async () => {
      const [a, b] = [fresh(), fresh()]
      await byCora(a)
      await byCora(b)
      // Two operations on one page and one on the other: the part of `b` is the second, its operation the third.
      const id = await propose(factory.key, [
        edit(a, 1, 'One.'),
        { op: 'link', address: a, kind: 'related', to: b, reason: 'They go together.' },
        edit(b, 1, 'It names Nambix.'),
      ])
      await undo(hermes.key, id)
      const last = await w.db.one('SELECT revision FROM pages WHERE address = $1', [b])
      const r = await w.callWeb(bossWeb, 'POST', '/v1/brains/ar/wiki/purge', {
        address: b,
        revisions: [2, Number(last?.revision)],
        text: ['Nambix'],
        reason: 'Personal data.',
      })
      assert.equal(r.status, 200, r.text)
      const ops = await w.db.query(
        `SELECT o.op -> 'purged' AS purged FROM proposal_ops o JOIN wiki_changes c ON c.proposal_id = o.proposal_id
          WHERE c.id = $1 ORDER BY o.idx`,
        [id],
      )
      assert.deepEqual(
        ops.map((x) => x.purged),
        [null, null, true],
      )
    })

    it('it takes the «Kept by» lines of its own changes, and nothing of a later one', async () => {
      const lines = async () =>
        (await w.db.query("SELECT label FROM events WHERE label LIKE 'Kept by %: About %via'")).map((x) =>
          String(x.label).replace(/^.*: About /, ''),
        )
      const a = fresh()
      const first = await propose(factory.key, [create(a)], 'About Vexilvia')
      await kept(first, 'Fine.')
      const later = await propose(factory.key, [edit(a, 1, 'Better.')], 'About Wolvia')
      await kept(later, 'Better, as its source says.')
      assert.deepEqual((await lines()).sort(), ['Vexilvia', 'Wolvia'])
      await purge(first)
      assert.deepEqual(await lines(), ['Wolvia'])
      assert.equal((await changeOf(first)).agentReview?.reason, null)
      assert.equal((await changeOf(later)).agentReview?.reason, 'Better, as its source says.')
      const p = await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [a])
      assert.equal(p?.r, 'Better, as its source says.')
    })
  })

  describe('what a key kept before v0.16', () => {
    it('a curator undoes what an agent kept, whole, as any other change', async () => {
      const a = fresh()
      await w.callWeb(coraWeb, 'POST', '/v1/brains/ar/wiki/changes', {
        op: 'create',
        address: a,
        type: 'topic',
        title: 'T',
        summary: 'S.',
        body: 'As it was.',
      })
      const id = await propose(cole.key, [edit(a, 1, 'By an agent.')])
      await kept(id, 'It matches.')
      const r = await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${id}/undo`, { comment: 'No.' })
      assert.equal(r.status, 200, r.text)
      assert.equal((await changeOf(id)).state, 'undone')
      const body = await w.db.one('SELECT body, revision FROM pages WHERE address = $1', [a])
      assert.deepEqual([body?.body, body?.revision], ['As it was.', 3])
    })

    it('a purge takes the reason away with the text', async () => {
      const admin = await w.person('Boss', { isAdmin: true })
      const a = fresh()
      const id = await propose(cole.key, [create(a, 'Marta Ruiz says hello.')])
      await kept(id, 'Marta Ruiz wrote it.')
      const r = await w.callWeb(await w.web(admin.id), 'POST', '/v1/brains/ar/wiki/purge', {
        address: a,
        revision: 1,
        text: ['Marta Ruiz'],
        reason: 'Personal data.',
      })
      assert.equal(r.status, 200, r.text)
      assert.ok(!String((await changeOf(id)).agentReview?.reason).includes('Marta'))
      const p = await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [a])
      assert.ok(!String(p?.r).includes('Marta'))
      const b = fresh()
      const other = await propose(cole.key, [create(b)])
      await kept(other, 'Quoting the proposal.')
      const pid = (await w.db.one('SELECT proposal_id FROM wiki_changes WHERE id = $1', [other]))?.proposal_id
      const q = await w.callWeb(await w.web(admin.id), 'POST', `/v1/proposals/${pid}/purge`, { reason: 'P.' })
      assert.equal(q.status, 200, q.text)
      assert.equal((await changeOf(other)).agentReview?.reason, null)
      assert.equal(
        (await w.db.one('SELECT agent_reviewed_reason AS r FROM pages WHERE address = $1', [b]))?.r,
        null,
      )
    })
  })
})
