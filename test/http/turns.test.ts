// The searches one caller runs at once (src/http/turns.ts): four, the rest in order, and a place is always given back.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Principal } from '../../src/auth/principal.ts'
import { AppError } from '../../src/core/errors.ts'
import { callerOf, searchTurns } from '../../src/http/turns.ts'

const here = () => new AbortController().signal
const soon = () => new Promise<void>((r) => setImmediate(r))

// Work that ends when it is told to, and the order it started in.
function jobs(turns: ReturnType<typeof searchTurns>) {
  const started: string[] = []
  const ends = new Map<string, { ok: () => void; fail: (e: Error) => void }>()
  return {
    started,
    ask: (who: string, name: string, signal = here()) =>
      turns.run(who, signal, () => {
        started.push(name)
        return new Promise<string>((ok, fail) => ends.set(name, { ok: () => ok(name), fail }))
      }),
    end: async (name: string) => {
      ends.get(name)?.ok()
      await soon()
    },
    fail: async (name: string, e: Error) => {
      ends.get(name)?.fail(e)
      await soon()
    },
  }
}
const isBusy = (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'busy'

describe('the searches one caller runs at once', () => {
  it('four run, the rest wait and go in the order they came', async () => {
    const j = jobs(searchTurns())
    const all = ['1', '2', '3', '4', '5', '6', '7'].map((n) => j.ask('a', n))
    await soon()
    assert.deepEqual(j.started, ['1', '2', '3', '4'])
    await j.end('3')
    assert.deepEqual(j.started, ['1', '2', '3', '4', '5'])
    await j.end('1')
    await j.end('5')
    assert.deepEqual(j.started, ['1', '2', '3', '4', '5', '6', '7'])
    for (const n of ['2', '4', '6', '7']) await j.end(n)
    assert.deepEqual(await Promise.all(all), ['1', '2', '3', '4', '5', '6', '7'])
  })

  it('another caller does not wait for them', async () => {
    const j = jobs(searchTurns())
    for (let i = 0; i < 9; i += 1) void j.ask('a', `a${i}`)
    void j.ask('b', 'b')
    await soon()
    assert.deepEqual(j.started, ['a0', 'a1', 'a2', 'a3', 'b'])
    for (let i = 0; i < 9; i += 1) await j.end(`a${i}`)
  })

  it('one that comes when a place is given does not pass those that wait', async () => {
    const j = jobs(searchTurns({ atOnce: 1 }))
    void j.ask('a', '1')
    void j.ask('a', '2')
    await soon()
    const ended = j.end('1')
    void j.ask('a', '3')
    await ended
    assert.deepEqual(j.started, ['1', '2'])
    await j.end('2')
    assert.deepEqual(j.started, ['1', '2', '3'])
  })

  it('one that fails gives its place back', async () => {
    const t = searchTurns({ atOnce: 1 })
    const j = jobs(t)
    const bad = j.ask('a', '1')
    const next = j.ask('a', '2')
    await soon()
    const said = assert.rejects(bad, /broken/)
    await j.fail('1', new Error('broken'))
    await said
    await j.end('2')
    assert.equal(await next, '2')
    // Also when it fails before it starts to wait for anything.
    await assert.rejects(
      t.run('a', here(), () => {
        throw new Error('at once')
      }),
      /at once/,
    )
    assert.equal(await t.run('a', here(), async () => 'free'), 'free')
  })

  it('one that waits too long is answered busy, with how to proceed, and leaves the line', async () => {
    const j = jobs(searchTurns({ atOnce: 1, waitMs: 30 }))
    void j.ask('a', '1')
    const err = await j.ask('a', '2').then(
      () => null,
      (e) => e as AppError,
    )
    assert.ok(isBusy(err), String(err))
    assert.match(err?.message ?? '', /nothing was done/)
    assert.match(err?.howToProceed ?? '', /Try again in a few seconds/)
    assert.equal(err?.headers?.['retry-after'], '5')
    // Its turn is for whoever comes after it, and it never ran.
    void j.ask('a', '3')
    await j.end('1')
    assert.deepEqual(j.started, ['1', '3'])
  })

  it('unless told otherwise, one waits as long as for a connection: 20 seconds', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const j = jobs(searchTurns({ atOnce: 1 }))
    void j.ask('a', '1')
    let said: unknown
    void j.ask('a', '2').catch((e) => {
      said = e
    })
    t.mock.timers.tick(19_999)
    await soon()
    assert.equal(said, undefined)
    t.mock.timers.tick(1)
    await soon()
    assert.ok(isBusy(said), String(said))
  })

  it('a client that goes away while it waits leaves the line; the next one takes the turn', async () => {
    const j = jobs(searchTurns({ atOnce: 1 }))
    void j.ask('a', '1')
    const left = new AbortController()
    const gone = j.ask('a', '2', left.signal)
    void j.ask('a', '3')
    left.abort()
    await assert.rejects(gone, (e) => e instanceof AppError && !isBusy(e))
    await j.end('1')
    assert.deepEqual(j.started, ['1', '3'])
  })

  it('a client that had already gone takes no place', async () => {
    const j = jobs(searchTurns({ atOnce: 1 }))
    await assert.rejects(j.ask('a', '1', AbortSignal.abort()))
    void j.ask('a', '2')
    await soon()
    assert.deepEqual(j.started, ['2'])
  })

  it('a client that goes away while its search runs keeps the place until the search ends, and no longer', async () => {
    const j = jobs(searchTurns({ atOnce: 1 }))
    const left = new AbortController()
    void j.ask('a', '1', left.signal)
    void j.ask('a', '2')
    await soon()
    left.abort()
    await soon()
    assert.deepEqual(j.started, ['1'])
    await j.end('1')
    assert.deepEqual(j.started, ['1', '2'])
  })

  it('a client that goes away just as its turn comes loses no place', async () => {
    const j = jobs(searchTurns({ atOnce: 1 }))
    void j.ask('a', '1')
    const left = new AbortController()
    void j.ask('a', '2', left.signal).catch(() => {})
    void j.ask('a', '3')
    await soon()
    const ended = j.end('1')
    await Promise.resolve()
    left.abort()
    await ended
    await j.end('2')
    assert.ok(j.started.includes('3'), j.started.join())
  })

  it('who has nothing running nor waiting is forgotten', async () => {
    const t = searchTurns({ atOnce: 1, waitMs: 20 })
    const j = jobs(t)
    const one = j.ask('a', '1')
    await assert.rejects(j.ask('a', '2'), isBusy)
    assert.equal(t.callers(), 1)
    await j.end('1')
    await one
    assert.equal(t.callers(), 0)
  })
})

describe('who counts as the same caller', () => {
  const who = (accountId: string, c: Partial<Principal['credential']>) =>
    callerOf({
      accountId,
      credential: { parentId: null, grantId: null, onBehalfId: null, ...c },
    } as Principal)

  it('a key is one, and a person in the web is one whatever the sessions', () => {
    assert.notEqual(who('ana', { id: 'k1', kind: 'token' }), who('ana', { id: 'k2', kind: 'token' }))
    assert.equal(who('ana', { id: 's1', kind: 'web' }), who('ana', { id: 's2', kind: 'web' }))
    assert.notEqual(who('ana', { id: 's1', kind: 'web' }), who('joan', { id: 's3', kind: 'web' }))
    assert.notEqual(who('ana', { id: 's1', kind: 'web' }), who('ana', { id: 'k1', kind: 'token' }))
  })

  it('a connected app is one through every key it renews', () => {
    const app = (id: string, grantId: string) => who('ana', { id, kind: 'app', grantId })
    assert.equal(app('k1', 'g1'), app('k2', 'g1'))
    assert.notEqual(app('k1', 'g1'), app('k3', 'g2'))
  })

  it('the short keys of a service are one for each person it works for, and its own work is another', () => {
    const short = (id: string, onBehalfId: string | null) =>
      who('svc', { id, kind: 'short', parentId: 'main', onBehalfId })
    assert.equal(short('k1', 'ana'), short('k2', 'ana'))
    assert.notEqual(short('k1', 'ana'), short('k3', 'joan'))
    assert.equal(short('k4', null), who('svc', { id: 'main', kind: 'main' }))
    assert.notEqual(short('k1', 'ana'), who('svc', { id: 'main', kind: 'main' }))
    // Two services that work for the same person are two.
    assert.notEqual(
      short('k1', 'ana'),
      who('svc2', { id: 'k9', kind: 'short', parentId: 'main2', onBehalfId: 'ana' }),
    )
  })
})
