// Text goes only where the warning was accepted for (spec B3 CA7; review of v0.10.0, closing security pass). Changing the
// address of the provider in use turns meaning search off: no text goes to the new one before that is saved, nor after
// it could not be, nor whatever the providers in memory say. Two real addresses, each counting what it gets.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, it } from 'node:test'
import type { Db, Pool } from '../../src/db/db.ts'
import type { Ctx } from '../../src/domain/context.ts'
import { embedPending, enableMeaning, meaningMatches, setProvider } from '../../src/domain/meaning.ts'
import { ollama, type Providers } from '../../src/meaning/providers.ts'
import { outside, skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { TEST_SECRET, type World, world } from '../helpers/world.ts'

type Place = { url: string; got: string[]; server: Server }
const place = async (): Promise<Place> => {
  const got: string[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => {
      body += c
    })
    req.on('end', () => {
      const { input } = JSON.parse(body) as { input: string[] }
      got.push(...input)
      res.end(JSON.stringify({ embeddings: input.map(() => [1, 0]) }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got, server }
}

describe('text goes only where the warning was accepted for', { skip: skipPg }, () => {
  let w: World
  let a: Place
  let b: Place
  let live: Providers
  let ctx: Ctx
  let n = 0

  before(async () => {
    w = await world()
    ;[a, b] = [await place(), await place()]
    const boss = await w.person('Bruna', { isAdmin: true })
    await w.call(boss.key, 'POST', '/v1/brains', { slug: 'mn', purpose: 'Meaning.' })
    live = {}
    const who = await principalOfSession(w, await w.web(boss.id))
    ctx = { db: w.db, clock: w.clock, who, meaning: live, mail: { secret: TEST_SECRET } }
  })
  after(async () => {
    a?.server.close()
    b?.server.close()
    await w?.close()
  })
  // On, with the warning accepted for A, and something that has no vector yet.
  beforeEach(async () => {
    await setProvider(ctx, 'ollama', { url: a.url })
    await enableMeaning(ctx, { provider: 'ollama', accept: true })
    n += 1
    const key = await w.token(ctx.who.accountId)
    await w.call(key, 'POST', '/v1/brains/mn/entries', { type: 'fact', title: `Fact ${n}`, content: 'C.' })
    a.got.length = 0
    b.got.length = 0
  })
  const works = () => embedPending(w.db, live, w.clock(), TEST_SECRET)
  const brains = async () => (await w.db.query('SELECT id FROM brains')).map((r) => String(r.id))
  const search = async () => meaningMatches(ctx, await brains(), 'something', ['entry'])
  const settings = async () =>
    (await w.db.one('SELECT enabled, ollama_url FROM meaning_settings WHERE id = 1')) as {
      enabled: boolean
      ollama_url: string
    }

  it('while the change is not saved yet, it goes to the old address; once saved, nowhere', async () => {
    // The transaction of the change stops right before its commit.
    let reached = () => {}
    let commit = () => {}
    const atCommit = new Promise<void>((r) => {
      reached = r
    })
    const may = new Promise<void>((r) => {
      commit = r
    })
    const slow: Pool = {
      ...w.db,
      tx: (fn) =>
        w.db.tx(async (d) => {
          const out = await fn(d)
          reached()
          await may
          return out
        }),
    }
    const changing = setProvider({ ...ctx, db: slow }, 'ollama', { url: b.url })
    await atCommit
    try {
      assert.ok((await outside(works)) > 0)
      await outside(search)
    } finally {
      commit()
      await changing
    }
    assert.ok(a.got.length > 0)
    assert.deepEqual(b.got, [])
    assert.deepEqual(await settings(), { enabled: false, ollama_url: b.url })
    a.got.length = 0
    await works()
    assert.equal((await search()).status, 'off')
    assert.deepEqual([a.got, b.got], [[], []])
    assert.equal(live.ollama?.url, b.url, 'the new one is in place, for whoever accepts the warning')
  })

  it('turned to another address after the texts were read and before they are sent: nowhere', async () => {
    let changed = 0
    const db: Pool = {
      ...w.db,
      query: (async (sql: string, params?: unknown[]) => {
        const rows = await w.db.query(sql, params)
        // Whether the texts may still be sent: after it, only where to is asked.
        if (/AS s\(kind, id, hash\)/.test(sql) && changed++ === 0)
          await setProvider({ ...ctx, meaning: {} }, 'ollama', { url: b.url })
        return rows
      }) as Pool['query'],
    }
    assert.equal(await embedPending(db, live, w.clock(), TEST_SECRET), 0)
    assert.equal(changed, 1)
    assert.deepEqual([a.got, b.got], [[], []])
  })

  it('turned to another address, and that one accepted, after the texts were read: nothing goes to the old one', async () => {
    let changed = 0
    const db: Pool = {
      ...w.db,
      query: (async (sql: string, params?: unknown[]) => {
        const rows = await w.db.query(sql, params)
        if (/AS s\(kind, id, hash\)/.test(sql) && changed++ === 0) {
          await setProvider(ctx, 'ollama', { url: b.url })
          await enableMeaning(ctx, { provider: 'ollama', accept: true })
        }
        return rows
      }) as Pool['query'],
    }
    assert.equal(await embedPending(db, live, w.clock(), TEST_SECRET), 0)
    assert.equal(changed, 1)
    assert.deepEqual([a.got, b.got], [[], []])
    // The next batch goes where it was accepted for.
    assert.ok((await works()) > 0)
    assert.deepEqual(a.got, [])
    assert.ok(b.got.length > 0)
  })

  it('when the change fails, and all that follows too, it goes on to the old address', async () => {
    let down = false
    const lost = async (): Promise<never> => {
      throw new Error('the database is gone')
    }
    const broken = {
      ...w.db,
      query: (sql: string, p?: unknown[]) => (down ? lost() : w.db.query(sql, p)),
      one: (sql: string, p?: unknown[]) => (down ? lost() : w.db.one(sql, p)),
      tx: (fn: (d: Db) => Promise<unknown>) =>
        down
          ? lost()
          : w.db.tx(async (d) => {
              await fn(d)
              down = true
              return lost()
            }),
    } as unknown as Pool
    await assert.rejects(() => setProvider({ ...ctx, db: broken }, 'ollama', { url: b.url }), /is gone/)
    assert.deepEqual(await settings(), { enabled: true, ollama_url: a.url })
    assert.ok((await works()) > 0)
    await search()
    assert.ok(a.got.length > 1)
    assert.deepEqual(b.got, [])
  })

  it('whatever the providers in memory say: nothing goes to one that was not accepted, and they are put right', async () => {
    live.ollama = ollama(b.url)
    assert.equal((await search()).status, 'unavailable')
    assert.equal(await works(), 0)
    assert.deepEqual([a.got, b.got], [[], []])
    // The worker read what is stored: it goes on from there.
    assert.equal(live.ollama?.url, a.url)
    assert.ok((await works()) > 0)
    assert.deepEqual(b.got, [])
  })

  it('a provider missing from memory, or another one there, is put right with nothing waiting to be sent', async () => {
    while ((await works()) > 0);
    for (const lose of [() => delete live.ollama, () => Object.assign(live, { ollama: ollama(b.url) })]) {
      lose()
      assert.equal((await search()).status, 'unavailable')
      assert.equal(await works(), 0)
      assert.equal(live.ollama?.url, a.url)
      assert.equal((await search()).status, 'on')
    }
    assert.deepEqual(b.got, [])
  })

  it('the warning is accepted for the address the settings say, not for one left in memory', async () => {
    live.ollama = ollama(b.url)
    await enableMeaning(ctx, { provider: 'ollama', accept: true })
    assert.ok((await works()) > 0)
    assert.ok(a.got.length > 0)
    assert.deepEqual(b.got, [])
  })
})
