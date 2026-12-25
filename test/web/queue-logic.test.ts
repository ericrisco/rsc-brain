// The list of what waits in all the brains (spec rsc-brain-one-queue): where the counter leads, the addresses that carry
// the filter from the list to a proposal and back, and when its live feed asks for it again.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { toReview } from '../../web/src/lib/brains.ts'
import { newsOf } from '../../web/src/lib/home.ts'
import { filterOf, queryOf, queuedHref, queueHref, queueOf } from '../../web/src/lib/queue.ts'
import { createKeymap } from '../../web/src/lib/shortcuts.ts'
import {
  AGAIN_MS,
  CHECK_MS,
  followWaiting,
  forGood,
  keepUp,
  type Now,
  RETRY_MS,
} from '../../web/src/live/queue.ts'

const brain = (slug: string, role: string, n: number, status = 'active') => ({
  slug,
  name: slug,
  role,
  status,
  stats: { pendingProposals: n, lastActivityAt: null },
})
const at = (href: string) => Object.fromEntries(new URL(href, 'http://x').searchParams)

describe('the counter of what waits', () => {
  it('C5: leads to the list when it waits in more than one brain, and to the inbox of the one when not', () => {
    assert.deepEqual(toReview([brain('a', 'curator', 2), brain('b', 'curator', 1)]), {
      count: 3,
      href: '/review',
    })
    assert.deepEqual(toReview([brain('a', 'curator', 0), brain('b', 'curator', 1)]), {
      count: 1,
      href: '/b/b/proposals',
    })
    // What waits where I do not decide, or in an archived brain, is no second brain.
    assert.deepEqual(
      toReview([brain('a', 'reader', 4), brain('b', 'curator', 1), brain('c', 'curator', 2, 'archived')]),
      { count: 1, href: '/b/b/proposals' },
    )
  })
  it('the greeting of Home leads to the same place', () => {
    const wait = (bs: ReturnType<typeof brain>[]) => newsOf(bs as never, undefined).waits?.href
    assert.equal(wait([brain('a', 'curator', 2), brain('b', 'curator', 1)]), '/review')
    assert.equal(wait([brain('a', 'curator', 2), brain('b', 'curator', 0)]), '/b/a/proposals')
  })
})

describe('the addresses of the list', () => {
  it('the filter goes with the proposal, and comes back', () => {
    const f = { brain: 'my brain', reason: 'protected' }
    const href = queuedHref({ id: 'prp_1', brain: { slug: 'other' } }, f)
    assert.equal(new URL(href, 'http://x').pathname, '/b/other/proposals/prp_1')
    assert.deepEqual(queueOf(at(href)), f)
    assert.deepEqual(filterOf(at(queueHref(f))), f)
    assert.deepEqual(queryOf(f), f)
    assert.equal(queueHref(), '/review')
    assert.deepEqual(queryOf({ brain: '', reason: '' }), {})
  })
  it('a proposal opened from its own inbox is of no list; a reason nobody knows is none', () => {
    assert.equal(queueOf({}), null)
    assert.equal(queueOf({ brain: 'a' }), null)
    assert.deepEqual(filterOf({ reason: 'whatever' }), { brain: '', reason: '' })
  })
})

describe('keeping the list up to what its feed says', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
  afterEach(() => mock.timers.reset())
  const at = (o: Partial<Now>): Now => ({ said: null, shown: 'a', loading: false, failed: false, ...o })

  it('asks again only when what it hears is not what is shown, once for each thing heard', () => {
    let asked = 0
    const k = keepUp(() => {
      asked += 1
    })
    k.see(at({}))
    k.see(at({ said: 'a' }))
    // Heard while the list is on its way: nothing to compare with yet.
    k.see(at({ said: 'b', shown: undefined }))
    k.see(at({ said: 'b', loading: true }))
    assert.equal(asked, 0)
    k.see(at({ said: 'b' }))
    assert.equal(asked, 1)
    k.see(at({ said: 'b', loading: true }))
    // The list has come newer still: the feed is given time to say the same, and it does.
    k.see(at({ said: 'b', shown: 'c' }))
    k.see(at({ said: 'b', shown: 'c' }))
    mock.timers.tick(CHECK_MS[0] - 1)
    k.see(at({ said: 'c', shown: 'c' }))
    mock.timers.tick(120_000)
    assert.equal(asked, 1)
    // Back to what was heard, and asked for, before: it is another change.
    k.see(at({ said: 'b', shown: 'c' }))
    assert.equal(asked, 2)
  })

  it('an answer newer than the feed, undone before the feed looked: asked for again after a while, never in a row', () => {
    let asked = 0
    const k = keepUp(() => {
      asked += 1
    })
    k.see(at({ said: 'b' }))
    // The answer had one more, which was decided before the feed looked: it says «b» all the time.
    for (const [i, wait] of [...CHECK_MS, CHECK_MS.at(-1) as number].entries()) {
      k.see(at({ said: 'b', loading: true }))
      k.see(at({ said: 'b', shown: 'c' }))
      k.see(at({ said: 'b', shown: 'c' }))
      mock.timers.tick(wait - 1)
      assert.equal(asked, i + 1)
      mock.timers.tick(1)
      assert.equal(asked, i + 2)
    }
    k.see(at({ said: 'b', loading: true }))
    k.see(at({ said: 'b', shown: 'b' }))
    mock.timers.tick(120_000)
    assert.equal(asked, 5)
  })

  it('refused, it is asked for only when something else is heard', () => {
    let asked = 0
    const k = keepUp(() => {
      asked += 1
    })
    k.see(at({ said: 'b', refused: true }))
    k.see(at({ said: 'b', refused: true }))
    mock.timers.tick(120_000)
    assert.equal(asked, 1)
    k.see(at({ said: 'c', refused: true }))
    assert.equal(asked, 2)
  })

  it('what fails is asked for again, waiting longer each time, until it comes', () => {
    let asked = 0
    const k = keepUp(() => {
      asked += 1
    })
    k.see(at({ said: 'b' }))
    assert.equal(asked, 1)
    for (const [i, wait] of [...RETRY_MS, RETRY_MS.at(-1) as number].entries()) {
      k.see(at({ said: 'b', loading: true }))
      k.see(at({ said: 'b', failed: true }))
      // Looked at again before its time: neither another failure nor another wait.
      k.see(at({ said: 'b', failed: true }))
      assert.equal(k.failures.value, i + 1)
      mock.timers.tick(wait - 1)
      assert.equal(asked, i + 1)
      mock.timers.tick(1)
      assert.equal(asked, i + 2)
    }
    const before = asked
    k.see(at({ said: 'b', shown: 'b' }))
    assert.equal(k.failures.value, 0)
    k.see(at({ said: 'b', shown: 'b', failed: true }))
    k.stop()
    mock.timers.tick(120_000)
    assert.equal(asked, before, 'the screen went: nothing more is asked')
  })
})

describe('the live feed of the list', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }))
  afterEach(() => mock.timers.reset())
  const feed = () => {
    type Fake = {
      readyState: number
      gone: boolean
      onmessage: ((m: { data: string }) => void) | null
      onerror: (() => void) | null
      closed: (m: { data: string }) => void
      addEventListener(t: 'closed', f: (m: { data: string }) => void): void
      close(): void
    }
    const sources: Fake[] = []
    let seen = () => {}
    const doc = {
      hidden: false,
      addEventListener: (_: 'visibilitychange', f: () => void) => {
        seen = f
      },
      removeEventListener: () => {
        seen = () => {}
      },
    }
    const said: string[] = []
    let heardNothing = 0
    const { stop, reopen } = followWaiting(
      {
        doc,
        open: () => {
          const s: Fake = {
            readyState: 1,
            gone: false,
            onmessage: null,
            onerror: null,
            closed: () => {},
            addEventListener(_, f) {
              s.closed = f
            },
            close() {
              s.gone = true
            },
          }
          sources.push(s)
          return s
        },
      },
      {
        hear: (h) => {
          if (h) said.push(`${h.total} ${h.mark}`)
          else heardNothing += 1
        },
        again: () => said.push('again'),
        ended: () => said.push('ended'),
      },
    )
    return {
      sources,
      said,
      stop,
      reopen,
      silences: () => heardNothing,
      last: () => sources.at(-1) as Fake,
      ends: (reason: string) => sources.at(-1)?.closed({ data: JSON.stringify({ reason, message: '' }) }),
      show: (hidden: boolean) => {
        doc.hidden = hidden
        seen()
      },
    }
  }

  it('says what it hears, and nothing of what is not of it', () => {
    const f = feed()
    f.last().onmessage?.({ data: '{"total":2,"mark":"2.7"}' })
    f.last().onmessage?.({ data: 'no' })
    f.last().onmessage?.({ data: '{"total":2}' })
    assert.deepEqual(f.said, ['2 2.7'])
  })

  for (const reason of ['internal', 'busy', 'something new'])
    it(`ended by the server for a reason that passes (${reason}): opened again after a while`, () => {
      const f = feed()
      f.ends(reason)
      assert.ok(f.last().gone)
      mock.timers.tick(AGAIN_MS - 1)
      assert.equal(f.sources.length, 1)
      mock.timers.tick(1)
      assert.equal(f.sources.length, 2)
      // What came while it was down is asked for.
      assert.deepEqual(f.said, ['again'])
    })

  for (const reason of ['key_revoked', 'key_expired', 'unauthorized', 'account_removed', 'forbidden'])
    it(`ended because the session did, or nothing is mine to decide (${reason}): not opened again`, () => {
      const f = feed()
      f.ends(reason)
      assert.deepEqual(f.said, ['ended'])
      mock.timers.tick(AGAIN_MS * 3)
      f.show(true)
      f.show(false)
      assert.equal(f.sources.length, 1)
      assert.deepEqual(f.said, ['ended'])
    })

  it('refused, it tries again; cut, the browser does; hidden or gone, nobody', () => {
    const f = feed()
    f.last().readyState = 0
    f.last().onerror?.()
    mock.timers.tick(AGAIN_MS)
    assert.equal(f.sources.length, 1)
    f.last().readyState = 2
    f.last().onerror?.()
    f.show(true)
    mock.timers.tick(AGAIN_MS)
    assert.equal(f.sources.length, 1)
    f.show(false)
    assert.equal(f.sources.length, 2)
    f.ends('internal')
    f.stop()
    mock.timers.tick(AGAIN_MS)
    assert.equal(f.sources.length, 2)
  })

  it('ended for good, it opens again when it is mine to listen again; ended at once again, only after a while', () => {
    const f = feed()
    f.reopen()
    assert.equal(f.sources.length, 1, 'it was open')
    f.ends('forbidden')
    f.reopen()
    f.reopen()
    assert.equal(f.sources.length, 2)
    f.ends('forbidden')
    f.reopen()
    assert.equal(f.sources.length, 2)
    mock.timers.tick(AGAIN_MS)
    assert.equal(f.sources.length, 3)
    // It said something: the next end is another one.
    f.last().onmessage?.({ data: '{"total":2,"mark":"2.7"}' })
    f.ends('forbidden')
    f.reopen()
    assert.equal(f.sources.length, 4)
  })

  it('while it is down, nothing is known of what waits', () => {
    const f = feed()
    f.last().readyState = 0
    f.last().onerror?.()
    assert.equal(f.silences(), 1)
    f.show(true)
    assert.equal(f.silences(), 2)
  })

  it('an end that says no reason is one that passes', () => {
    assert.equal(forGood('no'), false)
    assert.equal(forGood('{}'), false)
    assert.equal(forGood('{"reason":"role_changed"}'), true)
  })
})

describe('its keys', () => {
  it('g q goes to the list and n to the next one; not while typing', () => {
    const press = (map: ReturnType<typeof createKeymap>, key: string, typing = false) =>
      map.handle({ key, metaKey: false, ctrlKey: false, altKey: false, typing })
    const map = createKeymap(() => 0)
    assert.equal(press(map, 'n'), 'next')
    assert.equal(press(map, 'n', true), null)
    press(map, 'g')
    assert.equal(press(map, 'q'), 'go-queue')
  })
})
