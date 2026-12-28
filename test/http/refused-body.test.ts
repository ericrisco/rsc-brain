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
// server ends; `more`: something after the body; `key`: signed in; `chunked`: without saying how long it is.
function slowReader(
  base: string,
  o: {
    bytes: number
    readsAfter: number
    stays?: boolean
    tickFor?: number
    more?: string
    key?: string
    chunked?: boolean
  },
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
        `POST /v1/brains HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\n${o.key ? `Authorization: Bearer ${o.key}\r\n` : ''}${
          o.chunked ? 'Transfer-Encoding: chunked' : `Content-Length: ${o.stays ? 40 * MB : o.bytes}`
        }\r\n\r\n${o.chunked ? `${o.bytes.toString(16)}\r\n` : ''}`,
      )
      s.write(Buffer.alloc(o.bytes, 0x20))
      if (o.chunked) s.write('\r\n0\r\n\r\n')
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
    const { key } = await w.person('Eric')
    for (const [bytes, status, how] of [
      [600_000, 401, {}],
      [5 * MB, 401, {}],
      [5 * MB, 413, { key }],
      [5 * MB, 401, { chunked: true }],
      [5 * MB, 413, { key, chunked: true }],
    ] as const) {
      const r = await slowReader(w.base, { bytes, readsAfter: 400, ...how })
      assert.equal(r.error, null, `${bytes}, ${status}, ${JSON.stringify(Object.keys(how))}: ${r.error}`)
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

  it('who sends without end is let go of after some megabytes, and only so many are waited for at once', async () => {
    // It never reads, never ends, and counts what the server took from it.
    const flood = () =>
      new Promise<number>((resolve) => {
        const u = new URL(w.base)
        const s = connect({ port: Number(u.port), host: u.hostname, allowHalfOpen: true })
        const chunk = Buffer.alloc(65_536, 0x20)
        let sent = 0
        const more = (e?: Error | null) => {
          if (e || s.destroyed) return
          sent += chunk.length
          s.write(chunk, more)
        }
        s.on('error', () => {})
        s.on('close', () => resolve(sent))
        s.on('data', () => {})
        s.on('connect', () => {
          s.write(`POST /v1/brains HTTP/1.1\r\nHost: ${u.host}\r\nContent-Length: ${10_000 * MB}\r\n\r\n`)
          more()
        })
      })
    Object.assign(LINGER, { idleMs: 60_000, totalMs: 60_000, bytes: 6 * MB, most: 3 })
    const sent = await flood()
    // What the machine keeps between the two is counted as sent too.
    assert.ok(sent >= 6 * MB && sent < 16 * MB, `${(sent / MB).toFixed(1)} MB`)

    // Three that stay quiet have the places; the next is answered and closed at once, and gets one when they go.
    const quiet = Array.from({ length: 3 }, () => {
      const u = new URL(w.base)
      const s = connect({ port: Number(u.port), host: u.hostname, allowHalfOpen: true })
      s.on('error', () => {})
      s.write(`POST /v1/brains HTTP/1.1\r\nHost: ${u.host}\r\nContent-Length: ${MB}\r\n\r\nx`)
      return { s, answered: new Promise((r) => s.once('data', r)) }
    })
    await Promise.all(quiet.map((q) => q.answered))
    const from = Date.now()
    const next = await flood()
    assert.ok(Date.now() - from < 5000)
    assert.ok(next < 6 * MB, `no room: ${(next / MB).toFixed(1)} MB`)
    for (const q of quiet) q.s.destroy()
    // The server hears that they went a moment later.
    let again = { got: '' }
    for (let i = 0; i < 20 && !again.got; i += 1)
      again = await slowReader(w.base, { bytes: 5 * MB, readsAfter: 300 })
    assert.match(again.got, /^HTTP\/1\.1 401 /)
    Object.assign(LINGER, was)
  })

  it('what comes after the refused body on the same connection is not answered', async () => {
    const { key } = await w.person('Second')
    // One that writes, with a good key: that nobody answers it says nothing, that nothing was written does.
    for (const bytes of [70_000, 200_000, 600_000]) {
      const body = JSON.stringify({ slug: `after-${bytes}`, purpose: 'x' })
      const more = `POST /v1/brains HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${key}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
      const r = await slowReader(w.base, { bytes, readsAfter: 100, more })
      assert.equal(r.got.match(/HTTP\/1\.1 /g)?.length, 1, r.got)
    }
    // The server has closed each of them; what it answers later is written later.
    assert.equal((await w.call(key, 'POST', '/v1/brains', { slug: 'after-all', purpose: 'x' })).status, 201)
    assert.deepEqual(
      (await w.db.query("SELECT slug FROM brains WHERE slug LIKE 'after-%'")).map((r) => r.slug),
      ['after-all'],
    )
  })
})
