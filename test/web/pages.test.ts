// A list by pages while things change under it (api/pages.ts), and the counter beside the live feed (live/queue.ts), step
// by step: what comes late, what fails once, and what is on screen meanwhile. The real hooks, drawn without a browser.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it, mock } from 'node:test'
import { h, options, render } from 'preact'
import { ApiError } from '../../web/src/api/client.ts'
import { usePages } from '../../web/src/api/pages.ts'
import { type Resource, resetResources, resource } from '../../web/src/api/resource.ts'
import { RETRY_MS, useQueueFeed } from '../../web/src/live/queue.ts'

type Page = { items: string[]; next: string | null; total: number }
// Everything that was ready to happen has happened (only setTimeout is made up here).
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const failure = () => new ApiError(500, 'internal', 'No.', 'Again.')
const names = ['location', 'document', 'EventSource'] as const

describe('hooks of the lists', () => {
  const was = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const)
  const raf = options.requestAnimationFrame
  const root = { childNodes: [], firstChild: null, nodeType: 1, namespaceURI: '' } as unknown as Element
  let feed: { onmessage: ((m: { data: string }) => void) | null } | null = null
  before(() => {
    mock.timers.enable({ apis: ['setTimeout'] })
    options.requestAnimationFrame = (f) => void Promise.resolve().then(f)
  })
  beforeEach(() => {
    resetResources()
    feed = null
    Object.assign(globalThis, {
      location: { pathname: '/list', search: '' },
      document: { hidden: false, activeElement: null, addEventListener() {}, removeEventListener() {} },
      EventSource: class {
        onmessage = null
        readyState = 1
        constructor() {
          feed = this
        }
        addEventListener() {}
        close() {}
      },
    })
  })
  after(() => {
    mock.timers.reset()
    if (raf) options.requestAnimationFrame = raf
    else Reflect.deleteProperty(options, 'requestAnimationFrame')
    for (const [k, d] of was)
      if (d) Object.defineProperty(globalThis, k, d)
      else Reflect.deleteProperty(globalThis, k)
  })

  // A list drawn with the first page it is given; each page asked for waits to be answered.
  const list = () => {
    let now: ReturnType<typeof usePages<string>> | null = null
    const asked: Array<{ cursor: string; ok: (p: Omit<Page, 'total'>) => void; fail: () => void }> = []
    const List = ({ first }: { first: Page | undefined }) => {
      now = usePages<string>(
        first,
        (cursor) =>
          new Promise((resolve, reject) => {
            asked.push({ cursor, ok: resolve, fail: () => reject(failure()) })
          }),
        (x) => x,
      )
      return null
    }
    return {
      asked,
      now: () => now as unknown as ReturnType<typeof usePages<string>>,
      draw: async (first: Page | undefined, search = '') => {
        globalThis.location.search = search
        render(h(List, { first }), root)
        await settle()
      },
      end: () => render(null, root),
    }
  }
  const page = (items: string, next: string | null = null): Page => ({
    items: items.split(' '),
    next,
    total: 9,
  })

  it('a page asked for before the filter changed is dropped, whether it comes or fails', async () => {
    for (const how of ['ok', 'fail'] as const) {
      const l = list()
      await l.draw(page('a b', '2'))
      void l.now().load()
      await settle()
      assert.equal(l.asked.length, 1)
      await l.draw(page('x y', '2'), '?only=x')
      void l.now().load()
      await settle()
      l.asked[1]?.ok(page('z'))
      await settle()
      l.asked[0]?.[how](page('c d'))
      await settle()
      assert.deepEqual(l.now().items, ['x', 'y', 'z'])
      assert.equal(l.asked.length, 2, 'what the new list had is not asked for again')
      assert.equal(l.now().nextPage, null)
      assert.equal(l.now().error, null)
      assert.equal(l.now().loading, false)
      l.end()
    }
  })

  it('read again, the rows stay until there are as many new ones, and change at once', async () => {
    const l = list()
    await l.draw(page('a b', '2'))
    void l.now().load()
    await settle()
    l.asked[0]?.ok(page('c d', '4'))
    await settle()
    assert.deepEqual(l.now().items, ['a', 'b', 'c', 'd'])
    // «a» was decided: the first page is another one, and the rest is asked for from where that one ends.
    await l.draw(page('b c', '3'))
    assert.deepEqual(l.now().items, ['a', 'b', 'c', 'd'])
    assert.equal(l.now().loading, false, 'nobody waits for it')
    assert.deepEqual(
      l.asked.map((x) => x.cursor),
      ['2', '3'],
    )
    l.asked[1]?.ok(page('d e', '5'))
    await settle()
    assert.deepEqual(l.now().items, ['b', 'c', 'd', 'e'])
    l.end()
  })

  it('when the rest of a list read again fails, what came is shown with why, and going on brings it', async () => {
    const l = list()
    await l.draw(page('a b', '2'))
    void l.now().load()
    await settle()
    l.asked[0]?.ok(page('c d'))
    await settle()
    await l.draw(page('b c', '3'))
    l.asked[1]?.fail()
    await settle()
    assert.deepEqual(l.now().items, ['b', 'c'])
    assert.equal(l.now().error?.status, 500)
    void l.now().load()
    await settle()
    l.asked[2]?.ok(page('d'))
    await settle()
    assert.deepEqual(l.now().items, ['b', 'c', 'd'])
    assert.equal(l.now().error, null)
    l.end()
  })

  it('the brains that fail once while the list comes are asked for again, and the counter is right', async () => {
    let waiting = 5
    let failing = false
    const shown = () => ({ mark: `m${waiting}` })
    const count = async () => {
      if (failing) {
        failing = false
        throw failure()
      }
      return waiting
    }
    let counted = 0
    const Screen = () => {
      const brains: Resource<number> = resource('brains', count)
      const l = resource('queue:list::', async () => shown())
      counted = brains.data.value ?? 0
      useQueueFeed(l, brains, counted)
      return null
    }
    render(h(Screen, {}), root)
    await settle()
    const says = () => feed?.onmessage?.({ data: JSON.stringify({ total: waiting, mark: `m${waiting}` }) })
    says()
    await settle()
    assert.equal(counted, 5)
    waiting = 6
    failing = true
    says()
    await settle()
    assert.equal(failing, false, 'it was asked for, and failed')
    assert.equal(counted, 5)
    mock.timers.tick(RETRY_MS[0])
    await settle()
    assert.equal(counted, 6)
    render(null, root)
  })
})
