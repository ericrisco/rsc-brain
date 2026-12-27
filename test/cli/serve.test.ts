// `rsc-brain serve` stops on SIGTERM even while a program follows a brain's events: an open stream must
// not keep the server alive (spec B5 «Flujo de eventos»). And while it runs it looks at whether a Sleep is due in each brain.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { createAccount } from '../../src/domain/accounts.ts'
import { mintPersonToken } from '../../src/domain/keys.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'

const CLI = new URL('../../src/cli/main.ts', import.meta.url).pathname

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })

describe('rsc-brain serve', { skip: skipPg }, () => {
  let t: TestDb
  let key = ''
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
    await t.db.query(
      "UPDATE installation SET name = 'T', public_url = 'http://localhost', setup_done_at = now()",
    )
    const clock = () => new Date()
    const accountId = await createAccount(t.db, clock, {
      kind: 'person',
      name: 'Eric',
      email: 'e@example.com',
      canCreateBrains: true,
    })
    const token = { accountId, name: 't', perm: 'write' as const, allBrains: true, days: 1 }
    key = (await mintPersonToken(t.db, clock, token)).secret
  })
  after(async () => t.drop())

  // The server, once it listens. `node`: what node itself is told.
  const serve = async (node: string[] = []) => {
    const port = await freePort()
    const p = spawn(process.execPath, [...node, CLI, 'serve'], {
      // No request to the list of releases from a test.
      env: {
        ...process.env,
        RSC_BRAIN_DATABASE_URL: t.url,
        RSC_BRAIN_PORT: String(port),
        RSC_BRAIN_RELEASES_URL: '',
      },
    })
    const exited = new Promise<number | null>((r) => p.on('exit', (code) => r(code)))
    let out = ''
    await new Promise<void>((resolve, reject) => {
      p.stdout.on('data', (d) => {
        out += d
        if (out.includes('listening')) resolve()
      })
      p.on('exit', () => reject(new Error(`serve exited early: ${out}`)))
    })
    return { p, port, exited }
  }

  it('stops on SIGTERM while an event stream is open', async () => {
    const { p, port, exited } = await serve()
    const base = `http://127.0.0.1:${port}`
    const auth = { authorization: `Bearer ${key}` }
    const made = await fetch(`${base}/v1/brains`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'live' }),
    })
    assert.equal(made.status, 201)
    const ac = new AbortController()
    const stream = await fetch(`${base}/v1/brains/live/events`, { headers: auth, signal: ac.signal })
    assert.equal(stream.status, 200)
    const t0 = Date.now()
    p.kill('SIGTERM')
    const code = await Promise.race([exited, new Promise<'hung'>((r) => setTimeout(() => r('hung'), 8000))])
    ac.abort()
    if (code === 'hung') p.kill('SIGKILL')
    assert.equal(code, 0, 'serve did not stop with a stream open')
    assert.ok(Date.now() - t0 < 8000)
  })

  it('while it runs it looks, every ten minutes, at whether a Sleep is due in each brain', async () => {
    await t.db.query(
      `INSERT INTO brains (id, slug, name, created_by, created_at, updated_at)
       SELECT 'brn_000000000001', 'asleep', 'Asleep', id, now() - interval '3 days', now() FROM accounts LIMIT 1`,
    )
    // Its ten minutes last a moment; the rest of its timers are as they are.
    const soon =
      'const real = globalThis.setInterval; globalThis.setInterval = (f, ms, ...a) => real(f, ms === 600000 ? 100 : ms, ...a)'
    const { p, exited } = await serve(['--import', `data:text/javascript,${encodeURIComponent(soon)}`])
    try {
      const looked = () =>
        t.db.one("SELECT 1 FROM sleep_state WHERE brain_id = 'brn_000000000001' AND checked_at IS NOT NULL")
      let at = await looked()
      for (const end = Date.now() + 15_000; !at && Date.now() < end; at = await looked())
        await new Promise((r) => setTimeout(r, 50))
      assert.ok(at, 'nobody looked at it')
    } finally {
      p.kill('SIGTERM')
      await exited
    }
  })
})
