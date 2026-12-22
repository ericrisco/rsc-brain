// The order of locks (src/domain/wiki/turn.ts), one by one and not by luck: somebody has the brain and is about to touch
// something under it; meanwhile another starts. The other waits for the brain with nothing in its hands, so the first
// ends. If it had taken what is under the brain first, each would wait for the other, and PostgreSQL would end one.
// And the two waits that have an end: for the turn, and for a free connection.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import pg from 'pg'
import { denied } from '../../src/core/errors.ts'
import { makeLog } from '../../src/core/log.ts'
import { CONNECTION_WAIT_MS, openPool } from '../../src/db/db.ts'
import { forgetEntry } from '../../src/domain/curation.ts'
import { closeIdle } from '../../src/domain/sessions.ts'
import { foldTrail } from '../../src/domain/trail.ts'
import { purgeTurn, TURN, wikiTurn } from '../../src/domain/wiki/turn.ts'
import { outside, skipPg, withoutAudit } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const DAY = 86_400_000
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('the brain first, then what is under it', { skip: skipPg, timeout: 60_000 }, () => {
  let w: World
  let cole: { id: string; key: string }
  let coleWeb: string
  let bossWeb: string
  let brain: string
  before(async () => {
    w = await world()
    const boss = await w.person('Bruna', { isAdmin: true })
    cole = await w.person('Cole')
    await w.call(boss.key, 'POST', '/v1/brains', { slug: 'ar', purpose: 'Order.' })
    await w.member('ar', cole.id, 'contributor')
    bossWeb = await w.web(boss.id)
    coleWeb = await w.web(cole.id)
    brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'ar'"))?.id)
  })
  after(async () => w.close())

  const entry = async () => {
    const r = await w.call(cole.key, 'POST', '/v1/brains/ar/entries', {
      type: 'learning',
      title: `E ${Math.random()}`,
      content: 'C.',
    })
    assert.equal(r.status, 201, r.text)
    return String((r.body.receipt as { entryId: string }).entryId)
  }
  // Somebody has the brain as whoever deletes it (`turn`: with the turn of the wiki, as everyone who writes it), the
  // other starts, and then the first locks the row.
  const against = async <T>(table: string, id: string, other: () => Promise<T>, turn = false): Promise<T> => {
    let going: Promise<T> | undefined
    await w.db.tx(async (db) => {
      if (turn) await wikiTurn(db, brain)
      await db.query('SELECT 1 FROM brains WHERE id = $1 FOR UPDATE', [brain])
      going = outside(other)
      going.catch(() => {})
      await pause(300)
      await db.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id])
    })
    return going as Promise<T>
  }
  const good = (r: Call) => assert.ok(r.status < 300, `${r.status} ${r.text}`)

  it('an entry: edited, forgotten and purged', async () => {
    const [a, b, c] = [await entry(), await entry(), await entry()]
    good(
      await against('entries', a, () =>
        w.call(cole.key, 'PATCH', `/v1/entries/${a}`, { baseRevision: 1, content: 'Better.' }),
      ),
    )
    good(
      await against('entries', b, () =>
        w.call(cole.key, 'POST', `/v1/entries/${b}/forget`, { reason: 'Old.' }),
      ),
    )
    good(
      await against(
        'entries',
        c,
        () => w.callWeb(bossWeb, 'POST', `/v1/entries/${c}/purge`, { reason: 'Personal data.' }),
        true,
      ),
    )
  })

  it('an entry a waiting proposal cites, purged while somebody decides on that proposal', async () => {
    const cited = await entry()
    good(await w.callWeb(bossWeb, 'PUT', '/v1/brains/ar/wiki/settings', { writeMode: 'ask_first' }))
    const p = await w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
      title: 'P',
      ops: [
        {
          op: 'create',
          address: 'cites',
          type: 'topic',
          title: 'T',
          summary: 'S.',
          body: 'B.',
          sources: [{ entryId: cited }],
          reason: 'R.',
        },
      ],
    })
    good(p)
    let purging: Promise<Call> | undefined
    await w.db.tx(async (db) => {
      await wikiTurn(db, brain)
      await db.query('SELECT 1 FROM proposals WHERE id = $1 FOR UPDATE', [
        (p.body.proposal as { id: string }).id,
      ])
      await db.query('SELECT 1 FROM proposal_ops FOR UPDATE')
      purging = outside(() =>
        w.callWeb(bossWeb, 'POST', `/v1/entries/${cited}/purge`, { reason: 'Personal data.' }),
      )
      await pause(300)
      // Approving it cites the entry on the page.
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR KEY SHARE', [cited])
    })
    good((await purging) as Call)
    good(await w.call(cole.key, 'POST', `/v1/proposals/${(p.body.proposal as { id: string }).id}/withdraw`))
  })

  it('two entries at once: always in the order of their ids, whoever takes them', async () => {
    // `high` is stored before `low`: read as they are stored, it would be the first one taken.
    const pair = async (): Promise<[high: string, low: string]> => {
      const ids = [await entry(), await entry(), await entry(), await entry(), await entry()]
      const rows = await w.db.query('SELECT id FROM entries WHERE id = ANY($1) ORDER BY ctid', [ids])
      const stored = rows.map((r) => String(r.id))
      const low = stored.findIndex((id, i) => i > 0 && id < String(stored[i - 1]))
      return low < 0 ? pair() : [String(stored[low - 1]), String(stored[low])]
    }
    // Somebody has the lower one. The other waits for it with nothing in its hands: the higher one is still free.
    const waitsEmptyHanded = async (high: string, low: string, other: () => Promise<Call>) => {
      let going: Promise<Call> | undefined
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE', [low])
        going = outside(other)
        going.catch(() => {})
        await pause(300)
        await db.query('SELECT 1 FROM entries WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [high])
      })
      good((await going) as Call)
    }
    const [h, l] = await pair()
    await waitsEmptyHanded(h, l, () =>
      w.call(cole.key, 'POST', '/v1/brains/ar/relations', { from: h, to: l, kind: 'contradicts' }),
    )
    good(await w.callWeb(bossWeb, 'PUT', '/v1/brains/ar/wiki/settings', { writeMode: 'auto' }))
    const [high, low] = await pair()
    await waitsEmptyHanded(high, low, () =>
      w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
        title: 'Two entries',
        ops: [
          {
            op: 'create',
            address: 'cites-two',
            type: 'topic',
            title: 'Two',
            summary: 'S.',
            body: 'B.',
            sources: [{ entryId: high }, { entryId: low }],
            reason: 'R.',
          },
        ],
      }),
    )
  })

  it('a page being written cites an entry while somebody relates it: neither waits for the other', async () => {
    const [a, b] = [await entry(), await entry()]
    await w.db.tx(async (db) => {
      // What a page takes of each entry it cites.
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR KEY SHARE', [a])
      const relating = outside(() =>
        w.call(cole.key, 'POST', '/v1/brains/ar/relations', { from: a, to: b, kind: 'contradicts' }),
      )
      const r = await Promise.race([relating, pause(3000).then(() => null)])
      assert.equal(r?.status, 201, r?.text)
    })
  })

  it('a session: ended, summed up, and closed for being idle', async () => {
    const open = async () => {
      const r = await w.call(cole.key, 'POST', '/v1/brains/ar/sessions', { purpose: 'S' })
      good(r)
      return String((r.body.session as { id: string }).id)
    }
    const [a, b, c] = [await open(), await open(), await open()]
    good(await against('sessions', a, () => w.call(cole.key, 'POST', `/v1/sessions/${a}/end`)))
    good(
      await against('sessions', b, () =>
        w.call(cole.key, 'POST', `/v1/sessions/${b}/summary`, { content: 'Done.' }),
      ),
    )
    const later = new Date(w.now.getTime() + 2 * DAY)
    assert.ok((await against('sessions', c, () => closeIdle(w.db, later))) > 0)
  })

  it('the trail, folded', async () => {
    good(await w.call(cole.key, 'GET', '/v1/search?q=better'))
    await w.db.query("UPDATE trail SET at = now() - interval '1 year'")
    const id = String((await w.db.one('SELECT id FROM trail WHERE brain_id = $1 LIMIT 1', [brain]))?.id)
    assert.ok((await against('trail', id, () => foldTrail(w.db, new Date()))) > 0)
  })

  it('a purge does not stop who only adds rows of the brain: a read keeps its trail meanwhile', async () => {
    await w.db.tx(async (db) => {
      await purgeTurn(db, brain)
      const read = outside(() => w.call(cole.key, 'GET', '/v1/search?q=better'))
      const r = await Promise.race([read, pause(3000).then(() => null)])
      assert.equal(r?.status, 200)
    })
  })

  it('a lock not had in time is «busy», never «there is no such entry»', async () => {
    const id = await entry()
    await w.db.query(
      `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET lock_timeout = 200', current_database()); END $$`,
    )
    const other = openPool(w.url, { max: 2 })
    try {
      await w.db.tx(async (db) => {
        await db.query('SELECT 1 FROM brains WHERE id = $1 FOR UPDATE', [brain])
        const who = {
          ...(await outside(() => principalOfSession(w, coleWeb))),
        }
        await assert.rejects(
          () => outside(() => forgetEntry({ db: other, clock: w.clock, who }, id, 'Old.')),
          (e: { status?: number; code?: string }) => e.status === 503 && e.code === 'busy',
        )
      })
    } finally {
      await other.close()
      await w.db.query(
        `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I RESET lock_timeout', current_database()); END $$`,
      )
    }
  })

  it('nobody waits for the turn for ever: 503 with a reason, nothing done, and the audit and the pool are fine', async () => {
    const was = TURN.waitMs
    TURN.waitMs = 200
    try {
      await w.db.tx(async (db) => {
        await wikiTurn(db, brain)
        const from = Date.now()
        const r = await outside(() =>
          w.call(cole.key, 'POST', '/v1/brains/ar/proposals', {
            title: 'Late',
            ops: [
              {
                op: 'create',
                address: 'late',
                type: 'topic',
                title: 'T',
                summary: 'S.',
                body: 'B.',
                sources: [{ url: 'https://example.com/a' }],
                reason: 'R.',
              },
            ],
          }),
        )
        assert.deepEqual([r.status, r.body.error?.code], [503, 'busy'], r.text)
        assert.ok(Date.now() - from < 3000, 'at its limit, not later')
        assert.match(String(r.body.error?.howToProceed), /Try again/)
      })
    } finally {
      TURN.waitMs = was
    }
    assert.equal((await w.db.one("SELECT count(*)::int AS n FROM proposals WHERE title = 'Late'"))?.n, 0)
    assert.equal((await w.callWeb(coleWeb, 'GET', '/v1/brains/ar')).status, 200)
  })
})

// Whoever takes several things takes them in one order, so two of them never wait for each other: a connected app before
// its keys, and brains by their id. Somebody has the first one; the other waits for it with nothing in its hands.
describe('one order for the keys and apps of a person, and for brains', {
  skip: skipPg,
  timeout: 60_000,
}, () => {
  let w: World
  let boss: { id: string; key: string }
  let web: string
  before(async () => {
    w = await world()
    boss = await w.person('Bruna', { isAdmin: true })
    web = await w.web(boss.id)
  })
  after(async () => w.close())
  const waits = async (first: string, second: string, other: () => Promise<Call>) => {
    let going: Promise<Call> | undefined
    await w.db.tx(async (db) => {
      await db.query(first)
      going = outside(other)
      going.catch(() => {})
      await pause(300)
      await db.query(second)
    })
    const r = (await going) as Call
    assert.ok(r.status < 300, `${r.status} ${r.text}`)
  }
  const free = (what: string, of: string) => `SELECT 1 FROM ${what} WHERE ${of} FOR NO KEY UPDATE NOWAIT`

  it('an account removed, all its keys and apps revoked, one app ended', async () => {
    const setUp = async (name: string) => {
      const p = await w.person(name)
      await w.app(p.id, [])
      const grant = String((await w.db.one('SELECT id FROM oauth_grants WHERE account_id = $1', [p.id]))?.id)
      return { ...p, grant, web: await w.web(p.id) }
    }
    const has = (grant: string) => `SELECT 1 FROM oauth_grants WHERE id = '${grant}' FOR UPDATE`
    const keys = (id: string) => free('credentials', `account_id = '${id}' AND kind <> 'web'`)
    const a = await setUp('Ana')
    await waits(has(a.grant), keys(a.id), () => w.callWeb(web, 'POST', `/v1/admin/accounts/${a.id}/remove`))
    // Refreshing a connection has it, and then makes a key of the person: a row that names the account.
    const d = await setUp('Dora')
    const names = `SELECT 1 FROM accounts WHERE id = '${d.id}' FOR KEY SHARE NOWAIT`
    await waits(has(d.grant), names, () => w.callWeb(web, 'POST', `/v1/admin/accounts/${d.id}/remove`))
    const b = await setUp('Bea')
    await waits(has(b.grant), keys(b.id), () => w.callWeb(b.web, 'POST', '/v1/me/revoke-all'))
    const c = await setUp('Cata')
    await waits(has(c.grant), keys(c.id), () => w.callWeb(c.web, 'DELETE', `/v1/me/apps/${c.grant}`))
  })

  it('a service added to two brains, and somebody who accepts an invitation to them', async () => {
    for (const slug of ['aa', 'bb']) await w.call(boss.key, 'POST', '/v1/brains', { slug, purpose: 'P.' })
    const [low, high] = await w.db.query("SELECT id, slug FROM brains WHERE slug IN ('aa', 'bb') ORDER BY id")
    const brains = [high, low].map((x) => ({ slug: String(x?.slug), role: 'reader' }))
    const has = `SELECT 1 FROM brains WHERE id = '${low?.id}' FOR UPDATE`
    // Whoever adds a member keeps the brain from going away: a lock only this one refuses.
    const other = `SELECT 1 FROM brains WHERE id = '${high?.id}' FOR UPDATE NOWAIT`
    await waits(has, other, () => w.callWeb(web, 'POST', '/v1/admin/services', { name: 'Bot', brains }))
    const i = await w.callWeb(web, 'POST', '/v1/invitations', { emails: ['new@example.com'], brains })
    const [{ link }] = i.body.invitations as [{ link: string }]
    await waits(has, other, () =>
      w.raw('POST', '/v1/invitations/accept', {
        body: { token: link.split('token=')[1], name: 'New', password: 'a long enough password' },
        headers: { 'x-requested-with': 'rsc-brain-web' },
      }),
    )
  })
})

describe('the waits have an end', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await world()
  })
  after(async () => w.close())

  // DOCS.md says both: 15 seconds for the turn, 20 for a connection.
  it('as they are documented, and a pool opened without saying one has it', async () => {
    assert.deepEqual([TURN.waitMs, CONNECTION_WAIT_MS], [15_000, 20_000])
    const Real = pg.Pool
    const waits: unknown[] = []
    pg.Pool = class extends Real {
      constructor(o?: pg.PoolConfig) {
        super(o)
        waits.push(o?.connectionTimeoutMillis)
      }
    } as typeof pg.Pool
    try {
      await openPool(w.url).close()
      await openPool(w.url, { waitMs: 300 }).close()
    } finally {
      pg.Pool = Real
    }
    assert.deepEqual(waits, [CONNECTION_WAIT_MS, 300])
  })

  it('the one for the turn ends with its transaction: whoever takes the connection next has none', async () => {
    const db = openPool(w.url, { max: 1, strict: true })
    const limit = async (d: { one: typeof db.one }) => (await d.one('SHOW lock_timeout'))?.lock_timeout
    try {
      const was = await limit(db)
      const inside = await db.tx(async (tx) => {
        await wikiTurn(tx, 'brn_none')
        return limit(tx)
      })
      assert.deepEqual([inside, await limit(db)], ['15s', was])
      await assert.rejects(() =>
        db.tx(async (tx) => {
          await wikiTurn(tx, 'brn_none')
          throw new Error('no')
        }),
      )
      assert.equal(await limit(db), was)
    } finally {
      await db.close()
    }
  })
})

describe('the pool of connections', { skip: skipPg, timeout: 60_000 }, () => {
  let w: World
  before(async () => {
    w = await world()
  })
  after(async () => w.close())

  it('with none free in time, it says the server is busy; with one free again, it works', async () => {
    const db = openPool(w.url, { max: 1, waitMs: 200 })
    try {
      let free = () => {}
      const held = db.tx(async (tx) => {
        await tx.query('SELECT 1')
        await new Promise<void>((r) => {
          free = r
        })
      })
      await pause(50)
      const busy = (e: { status?: number; code?: string; headers?: Record<string, string> }) =>
        e.status === 503 && e.code === 'busy' && e.headers?.['retry-after'] === '5'
      await assert.rejects(() => db.query('SELECT 1'), busy)
      await assert.rejects(() => db.tx(async () => 1), busy)
      free()
      await held
      assert.equal((await db.one('SELECT 1 AS n'))?.n, 1)
    } finally {
      await db.close()
    }
  })

  it('what is left for after runs once the transaction has ended, committed or not, with the connection back', async () => {
    const db = openPool(w.url, { max: 1, waitMs: 1000, strict: true })
    try {
      const seen: string[] = []
      const note = async (what: string, d: { query(sql: string): Promise<unknown> }) => {
        await d.query('SELECT 1')
        seen.push(what)
      }
      await db.tx(async (tx) => {
        await tx.after((d) => note('committed', d))
        await tx.tx(async (inner) => inner.after((d) => note('nested', d)))
        seen.push('body')
      })
      await assert.rejects(
        () =>
          db.tx(async (tx) => {
            await tx.after((d) => note('rolled back', d))
            throw new Error('no')
          }),
        /^Error: no$/,
      )
      await db.after((d) => note('outside', d))
      await db.session((s) => s.tx(async (tx) => tx.after((d) => note('session', d))))
      assert.deepEqual(seen, ['body', 'committed', 'nested', 'rolled back', 'outside', 'session'])
    } finally {
      await db.close()
    }
  })

  it('one that fails after does not stop the others, nor take the place of what happened; the log says it', async () => {
    const lines: string[] = []
    const db = openPool(w.url, { max: 1, waitMs: 1000, strict: true, log: makeLog((l) => lines.push(l)) })
    try {
      const seen: string[] = []
      const fails = async () => {
        throw new Error('no room in the audit')
      }
      const works = (what: string) => async () => {
        seen.push(what)
      }
      const refused = db.tx(async (tx) => {
        await tx.after(fails)
        await tx.after(works('refused'))
        throw denied('Not you.', 'Ask.')
      })
      await assert.rejects(refused, (e: { status?: number }) => e.status === 403)
      const saved = await db.tx(async (tx) => {
        await tx.after(fails)
        await tx.after(works('saved'))
        return 'saved'
      })
      assert.equal(saved, 'saved')
      await db.after(fails)
      await db.session((s) =>
        s.tx(async (tx) => {
          await tx.after(fails)
          await tx.after(works('session'))
        }),
      )
      assert.deepEqual(seen, ['refused', 'saved', 'session'])
      const said = lines.map((l) => JSON.parse(l) as { level: string; event: string })
      assert.deepEqual(
        said.map((x) => [x.level, x.event]),
        Array(4).fill(['warn', 'afterwards_failed']),
      )
      assert.doesNotMatch(lines.join(), /no room/)
    } finally {
      await db.close()
    }
  })

  it('a refusal that cannot be written in the audit says in the log who, what and where', async () => {
    const lines: string[] = []
    const x = await world({ log: makeLog((l) => lines.push(l)) })
    try {
      const boss = await x.person('Bruna')
      const reader = await x.person('Rita')
      await x.call(boss.key, 'POST', '/v1/brains', { slug: 'no', purpose: 'Refusals.' })
      await x.member('no', reader.id, 'reader')
      const entry = { type: 'fact', title: 'T', content: 'C.' }
      const r = await withoutAudit(x.db, 'journal.write', () =>
        x.call(reader.key, 'POST', '/v1/brains/no/entries', entry),
      )
      assert.equal(r.status, 403, r.text)
      const said = () => lines.map((l) => JSON.parse(l) as Json).filter((l) => l.event === 'access_denied')
      const brain = (await x.db.one("SELECT id FROM brains WHERE slug = 'no'"))?.id
      assert.deepEqual(
        said().map((l) => [l.level, l.action, l.outcome, l.account, l.brain]),
        [['warn', 'journal.write', 'denied', reader.id, brain]],
      )
      // Written in the audit, it is not said twice.
      assert.equal((await x.call(reader.key, 'POST', '/v1/brains/no/entries', entry)).status, 403)
      assert.equal(said().length, 1)
    } finally {
      await x.close()
    }
  })

  it('the tests refuse a second connection inside a transaction, which is how one is found', async () => {
    await assert.rejects(() => w.db.tx(async () => w.db.query('SELECT 1')), /second connection/)
    await assert.rejects(() => w.db.tx(async () => w.db.tx(async () => 1)), /second connection/)
    assert.equal(await w.db.tx(async (db) => (await db.one('SELECT 1 AS n'))?.n), 1)
  })
})
