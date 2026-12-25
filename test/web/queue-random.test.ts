// What the list of all the brains shows, against a simple model (spec rsc-brain-one-queue, C5): arrivals, decisions, failed
// and late answers, changes of filter, «Show more», a feed that is cut, ends or is refused, a tab hidden and shown, and a
// role lost and given back, in thousands of random orders. At every moment the rows on screen are one stretch of the list,
// with no row missing between them, and those that still wait do not leave it; and once things are quiet, the list, its
// number and the counter are those of the server, and nothing more is asked for. It runs the real hooks of the screen (live/queue.ts, api/pages.ts and
// api/resource.ts) with a made-up server. RSC_BRAIN_RANDOM_RUNS makes it longer; a failure says its seed.
import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import { h, options, render } from 'preact'
import { useMemo } from 'preact/hooks'
import { ApiError } from '../../web/src/api/client.ts'
import { useFresh } from '../../web/src/api/fresh.ts'
import { usePages } from '../../web/src/api/pages.ts'
import { type Resource, resetResources, resource } from '../../web/src/api/resource.ts'
import { useQueueFeed } from '../../web/src/live/queue.ts'

const RUNS = Number(process.env.RSC_BRAIN_RANDOM_RUNS ?? 250)
const BURSTS = 5
const STEPS = 12
const PAGE = 4
const POLL_MS = 2_000
const FILTERS = ['', 'a', 'b'] as const

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

type Row = { id: number; brain: string }
// `newest`: the last row there had ever been when it was taken.
type Page = { items: Row[]; next: string | null; total: number; mark: string; newest: number }
const refused = () => new ApiError(403, 'forbidden', 'No.', 'Ask.')
const down = () => new ApiError(500, 'internal', 'No.', 'Again.')

// What waits, as the server knows it. A page is the state of one moment, taken when it is asked for or when it is sent.
class Server {
  rows: Row[] = []
  n = 0
  mine = true
  failing = false
  asked = 0
  pending: Array<() => void> = []
  add(brain: string) {
    this.n += 1
    this.rows.push({ id: this.n, brain })
  }
  mark() {
    return `${this.rows.length}.${this.rows.reduce((s, r) => s + r.id * r.id, 0)}`
  }
  page(filter: string, after: number): Page {
    if (!this.mine) throw refused()
    const all = this.rows.filter((r) => !filter || r.brain === filter)
    const left = all.filter((r) => r.id > after)
    const items = left.slice(0, PAGE)
    return {
      items,
      total: all.length,
      next: left.length > PAGE ? String(items.at(-1)?.id) : null,
      mark: this.mark(),
      newest: this.n,
    }
  }
  // Answers only when the test lets it, in any order; what it says is of when it was asked, or of when it answers.
  answer<T>(make: () => T, rnd: () => number): Promise<T> {
    this.asked += 1
    const fails = this.failing
    const early = rnd() < 0.5
    const get = () => {
      try {
        return { ok: make() }
      } catch (e) {
        return { e }
      }
    }
    const before = early ? get() : null
    return new Promise((resolve, reject) => {
      this.pending.push(() => {
        if (fails) return reject(down())
        const r = before ?? get()
        if ('ok' in r) resolve(r.ok as T)
        else reject(r.e)
      })
    })
  }
}

class Feed {
  static all: Feed[] = []
  static server: Server
  static refusing = false
  readyState = 0
  told = ''
  onmessage: ((m: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  ended: ((m: { data: string }) => void) | null = null
  constructor() {
    Feed.all.push(this)
  }
  addEventListener(_: string, f: (m: { data: string }) => void) {
    this.ended = f
  }
  close() {
    this.readyState = 2
  }
  end(reason: string) {
    if (this.readyState === 2) return
    this.ended?.({ data: JSON.stringify({ reason, message: '' }) })
  }
  // The server looks every two seconds.
  look() {
    if (this.readyState === 2) return
    if (this.readyState === 0) {
      if (Feed.refusing || !Feed.server.mine) {
        this.readyState = 2
        this.onerror?.()
        return
      }
      this.readyState = 1
      this.told = ''
    }
    if (!Feed.server.mine) return this.end('forbidden')
    const now = JSON.stringify({ total: Feed.server.rows.length, mark: Feed.server.mark() })
    if (now !== this.told) this.onmessage?.({ data: now })
    this.told = now
  }
  cut() {
    if (this.readyState !== 1) return
    this.readyState = 0
    this.onerror?.()
  }
}

type Ui = {
  items: Row[]
  newest: number
  failed: boolean
  more: () => void
  total: number | undefined
  counted: number
  list: Resource<Page>
}

// Everything that was ready to happen has happened (only setTimeout is made up here).
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

async function run(seed: number): Promise<{ asked: number }> {
  const rnd = random(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T
  const server = new Server()
  Feed.server = server
  Feed.all = []
  Feed.refusing = false
  resetResources()
  for (let i = 0; i < 10 + rnd() * 15; i++) server.add(pick(['a', 'b']))
  let filter = ''
  let hidden = false
  let seen = () => {}
  let ui: Ui | null = null
  const screen = (): Ui | null => ui
  // Whether a page did not come, or the whole list went, since it was last looked at, though it is there again now.
  let failed = false
  const log: string[] = []
  Object.assign(globalThis, {
    location: { pathname: '/review', search: '' },
    EventSource: Feed,
    document: {
      get hidden() {
        return hidden
      },
      addEventListener: (_: string, f: () => void) => {
        seen = f
      },
      removeEventListener: () => {
        seen = () => {}
      },
    },
  })
  const brains = () =>
    resource('brains', () =>
      server.answer(() => ({ mine: server.mine, total: server.mine ? server.rows.length : 0 }), rnd),
    )
  const List = ({ f }: { f: string }) => {
    const b = brains()
    const r = resource<Page>(`queue:list:${f}`, () => server.answer(() => server.page(f, 0), rnd))
    useFresh(r)
    const d = r.data.value
    const { also } = useQueueFeed(r, b, b.data.value?.total ?? 0)
    const first = useMemo(() => d, [d])
    const p = usePages<Row>(
      first,
      (cursor) => server.answer(() => server.page(f, Number(cursor)), rnd).then(also),
      (x) => String(x.id),
    )
    if (p.error) failed = true
    ui = {
      items: p.items,
      newest: d?.newest ?? 0,
      failed: p.error !== null || r.error.value !== undefined,
      more: () => void p.load(),
      total: d?.total,
      counted: b.data.value?.total ?? 0,
      list: r,
    }
    return null
  }
  // As the screen does: without a brain of mine there is no list.
  const Screen = ({ f }: { f: string }) => {
    const b = brains().data.value
    if (b?.mine) return h(List, { f })
    ui = null
    failed = true
    return null
  }
  const root = { childNodes: [], firstChild: null, nodeType: 1, namespaceURI: '' } as unknown as Element
  const draw = () => {
    globalThis.location.search = filter ? `?brain=${filter}` : ''
    render(h(Screen, { f: filter }), root)
  }
  const whole = (when: string) => {
    kept(when)
    const now = screen()
    if (!now) return
    const ids = now.items.map((x) => x.id)
    const why = (what: string) => `${what}: seed ${seed}, ${when}: rows ${ids.join(' ')}\n${log.join(', ')}`
    for (let i = 1; i < ids.length; i++)
      if ((ids[i - 1] as number) >= (ids[i] as number)) assert.fail(why('not in order, or twice'))
    const shown = new Set(ids)
    const from = ids[0] as number
    const to = ids.at(-1) as number
    // A row before the first that waits means the first page is old, which the quiet after each burst looks at.
    for (const r of server.rows)
      if (r.id > from && r.id < to && (!filter || r.brain === filter) && !shown.has(r.id))
        assert.fail(why(`${r.id} is missing`))
  }
  // Whoever reads far down keeps the place: a row on screen that still waits is on screen after anything but another
  // filter, or a list that did not come.
  let before = { filter: '', ids: [] as number[] }
  const kept = (when: string) => {
    const now = screen()
    if (!now || now.failed || failed || before.filter !== filter) before = { filter, ids: [] }
    failed = false
    if (!now || now.failed) return
    const ids = now.items.map((x) => x.id)
    // An answer of a moment ago, come late, may bring back one that went, or not have the newest yet, until the next one:
    // the end of the run looks at it.
    const back = ids.some((id) => id < (before.ids.at(-1) ?? 0) && !before.ids.includes(id))
    for (const id of back ? [] : before.ids)
      if (!ids.includes(id) && id <= now.newest && server.rows.some((r) => r.id === id))
        assert.fail(
          `${id} left the screen: seed ${seed}, ${when}: ${before.ids.join(' ')} → ${ids.join(' ')}\n${log.join(', ')}`,
        )
    before = { filter, ids }
  }
  const tick = async (ms: number) => {
    mock.timers.tick(ms)
    await settle()
  }
  const look = async () => {
    for (const f of [...Feed.all]) f.look()
    await settle()
  }
  const acts: Array<[number, string, () => void]> = [
    [5, 'arrives', () => server.add(pick(['a', 'b']))],
    [
      5,
      'decided',
      () => {
        if (server.rows.length) server.rows.splice(Math.floor(rnd() * server.rows.length), 1)
      },
    ],
    // What came last goes: the list is again what it was a moment ago.
    [4, 'undone', () => server.rows.pop()],
    [2, 'fails', () => (server.failing = true)],
    [3, 'works', () => (server.failing = false)],
    [14, 'answers', () => server.pending.splice(Math.floor(rnd() * server.pending.length), 1)[0]?.()],
    [4, 'more', () => screen()?.more()],
    [
      3,
      'filter',
      () => {
        filter = pick(FILTERS)
        draw()
      },
    ],
    [8, 'look', () => Feed.all.at(-1)?.look()],
    [
      1,
      'hidden',
      () => {
        hidden = !hidden
        seen()
      },
    ],
    [1, 'cut', () => Feed.all.at(-1)?.cut()],
    [1, 'busy', () => Feed.all.at(-1)?.end('busy')],
    [1, 'refusing', () => (Feed.refusing = !Feed.refusing)],
    [1, 'role', () => (server.mine = !server.mine)],
  ]
  const weight = acts.reduce((s, [w]) => s + w, 0)
  draw()
  await settle()
  let polled = 0
  let polls = 0
  const calm = async (ms: number) => {
    for (let t = 0; t < ms; t += POLL_MS) {
      while (server.pending.length) {
        server.pending.shift()?.()
        await settle()
      }
      // The frame of the web asks for the brains every thirty seconds (shell/Shell.tsx).
      polled += POLL_MS
      if (polled % 30_000 === 0) {
        polls += 1
        void brains().reload()
      }
      // The one thing a person has to press: a first page that never came says so, with «Try again».
      const list = screen()?.list
      if (list?.error.peek()?.status === 500 && !list.data.peek() && !list.loading.peek()) void list.reload()
      await look()
      await tick(POLL_MS)
      whole('quiet')
    }
  }
  // Several short bursts, each followed by quiet: a mistake that the next change would mend is seen too.
  for (let burst = 0; burst < BURSTS; burst++) {
    const steps = 2 + rnd() * 2 * (STEPS - 2)
    for (let i = 0; i < steps; i++) {
      let at = rnd() * weight
      const [, name, act] = acts.find(([w]) => {
        at -= w
        return at < 0
      }) as (typeof acts)[number]
      log.push(name)
      act()
      // Not always time to draw between two things.
      if (rnd() < 0.8) await settle()
      if (rnd() < 0.3) await tick(rnd() * 6_000)
      whole(`step ${i} (${name})`)
    }
    // Quiet: the server answers, I curate, the tab is seen, and the feed looks as it does.
    server.failing = false
    server.mine = true
    Feed.refusing = false
    if (hidden) {
      hidden = false
      seen()
    }
    await calm(120_000)
    const why = `seed ${seed}\n${log.join(', ')}`
    const right = server.page(filter, 0)
    const all = server.rows.filter((r) => !filter || r.brain === filter).map((r) => r.id)
    const last = screen()
    assert.ok(last, why)
    const got = last.items.map((x) => x.id)
    assert.deepEqual(got, all.slice(0, got.length), `the rows are the first ones: ${why}`)
    assert.ok(got.length >= Math.min(PAGE, all.length), why)
    assert.equal(last.total, right.total, `the number of the list: ${why}`)
    assert.equal(last.counted, server.rows.length, `the counter: ${why}`)
    assert.equal(last.list.error.peek(), undefined, why)
    const asked = server.asked
    polls = 0
    await calm(60_000)
    assert.equal(server.asked, asked + polls, `it is quiet and still asks: ${why}`)
    // And it still listens.
    server.add('a')
    await calm(6_000)
    assert.equal(screen()?.counted, server.rows.length, `it no longer listens: ${why}`)
    log.push('/')
  }
  render(null, root)
  await settle()
  return { asked: server.asked }
}

describe('the list of what waits, against a model', () => {
  const was = {
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    EventSource: Object.getOwnPropertyDescriptor(globalThis, 'EventSource'),
    raf: options.requestAnimationFrame,
  }
  before(() => {
    mock.timers.enable({ apis: ['setTimeout'] })
    // What a screen does after it is drawn comes a moment later, and answers come in between.
    const rnd = random(7)
    options.requestAnimationFrame = async (f) => {
      for (let n = rnd() * 12; n > 0; n--) await Promise.resolve()
      f()
    }
  })
  after(() => {
    mock.timers.reset()
    if (was.raf) options.requestAnimationFrame = was.raf
    else Reflect.deleteProperty(options, 'requestAnimationFrame')
    for (const k of ['location', 'document', 'EventSource'] as const) {
      const d = was[k]
      if (d) Object.defineProperty(globalThis, k, d)
      else Reflect.deleteProperty(globalThis, k)
    }
  })
  const only = process.env.RSC_BRAIN_RANDOM_SEED
  it(`${only ? `seed ${only}` : `${RUNS} random sequences`}: never a row missing, and right once quiet`, async (t) => {
    let asked = 0
    const seeds = only ? [Number(only)] : Array.from({ length: RUNS }, (_, i) => i + 1)
    for (const s of seeds) asked += (await run(s)).asked
    t.diagnostic(`${seeds.length} sequences of ${BURSTS} bursts, ${asked} questions to the server`)
  })
})
