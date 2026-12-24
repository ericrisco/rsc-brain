// A request refused before its body is read (too large, no key, not allowed…) gets its answer whole, also while the client
// is still sending: the server stops writing, goes on throwing away what comes, and lets the connection go when the client
// does, or after a while. Closed at once with bytes of the client unread, the connection is reset, and the reset takes
// away the answer the client had not read yet.
import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { LINGER } from '../../src/http/app.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const MB = 1_048_576

// Sends all the body, and reads only `readsAfter` ms later, as a busy program does. `stays`: it does not close when the
// server ends; `more`: something after the body.
function slowReader(
  base: string,
  o: { bytes: number; readsAfter: number; stays?: boolean; tickFor?: number; more?: string },
): Promise<{ got: string; error: string | null; ms: number }> {
  const u = new URL(base)
  return new Promise((resolve) => {
    const from = Date.now()
    let got = ''
    let error: string | null = null
    const s = connect({ port: Number(u.port), host: u.hostname, allowHalfOpen: o.stays ?? false })
    s.pause()
    s.on('connect', () => {
      s.write(
        // Who stays says a longer body than it ends up sending.
        `POST /v1/brains HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nContent-Length: ${o.stays ? 40 * MB : o.bytes}\r\n\r\n`,
      )
      s.write(Buffer.alloc(o.bytes, 0x20))
      if (o.more) s.write(o.more)
      if (o.stays) {
        // With `tickFor`, it stops for a while then, and a last word finds the connection closed.
        const tick = setInterval(() => {
          const t = Date.now() - from
          if (o.tickFor === undefined || t < o.tickFor || t > o.tickFor + 1000) s.write(' ')
        }, 20)
        s.on('close', () => clearInterval(tick))
      }
      setTimeout(() => s.resume(), o.readsAfter)
    })
    s.on('data', (d) => {
      got += d.toString('latin1')
    })
    s.on('error', (e) => {
      error = (e as NodeJS.ErrnoException).code ?? e.message
    })
    s.on('close', () => resolve({ got, error, ms: Date.now() - from }))
  })
}

describe('a body refused before it is read', { skip: skipPg }, () => {
  let w: World
  const was = { ...LINGER }
  before(async () => {
    w = await world()
  })
  after(async () => {
    Object.assign(LINGER, was)
    await w.close()
  })

  it('the client that reads late gets the whole answer, and the connection ends', async () => {
    for (const [bytes, status] of [
      [600_000, 401],
      [5 * MB, 401],
    ] as const) {
      const r = await slowReader(w.base, { bytes, readsAfter: 400 })
      assert.equal(r.error, null, `${bytes}: ${r.error}`)
      assert.match(r.got, new RegExp(`^HTTP/1\\.1 ${status} `))
      assert.match(r.got, /connection: close/i)
      assert.match(r.got, /howToProceed/)
    }
  })

  it('who goes on after the answer is let go of after a while', async () => {
    Object.assign(LINGER, { idleMs: 300, totalMs: 1000 })
    const r = await slowReader(w.base, { bytes: 1000, readsAfter: 0, stays: true })
    assert.match(r.got, /^HTTP\/1\.1 401 /)
    assert.ok(r.ms >= 1000 && r.ms < 4000, `${r.ms} ms`)
    // And who says nothing more, sooner.
    Object.assign(LINGER, { idleMs: 100, totalMs: 60_000 })
    const quiet = await slowReader(w.base, { bytes: 1000, readsAfter: 0, stays: true, tickFor: 300 })
    assert.match(quiet.got, /^HTTP\/1\.1 401 /)
    assert.ok(quiet.ms < 4000, `${quiet.ms} ms`)
    Object.assign(LINGER, was)
  })

  it('what comes after the refused body on the same connection is not answered', async () => {
    const more = 'GET /v1/health HTTP/1.1\r\nHost: x\r\n\r\n'
    const r = await slowReader(w.base, { bytes: 200_000, readsAfter: 100, more })
    assert.equal(r.got.match(/HTTP\/1\.1 /g)?.length, 1, r.got)
  })
})
