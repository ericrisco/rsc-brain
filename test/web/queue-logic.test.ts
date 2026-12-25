// The list of what waits in all the brains (spec rsc-brain-one-queue): where the counter leads, the addresses that carry
// the filter from the list to a proposal and back, and when its live feed asks for it again.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { toReview } from '../../web/src/lib/brains.ts'
import { newsOf } from '../../web/src/lib/home.ts'
import { filterOf, queryOf, queuedHref, queueHref, queueOf } from '../../web/src/lib/queue.ts'
import { createKeymap } from '../../web/src/lib/shortcuts.ts'
import { missed } from '../../web/src/live/queue.ts'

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

describe('the live feed of the list', () => {
  it('asks again only when what it hears is not what is shown, once for each thing heard', () => {
    assert.equal(missed({ heard: null, shown: 'a', asked: null }), false)
    assert.equal(missed({ heard: 'a', shown: 'a', asked: null }), false)
    assert.equal(missed({ heard: 'b', shown: 'a', asked: null }), true)
    // Asked for already, and the list has come newer still: not again and again.
    assert.equal(missed({ heard: 'b', shown: 'c', asked: 'b' }), false)
    // Heard while the list is on its way: nothing to compare with yet.
    assert.equal(missed({ heard: 'b', shown: undefined, asked: null }), false)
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
