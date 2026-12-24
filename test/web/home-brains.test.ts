// The first screen, free of the DOM (spec home-brains): the portrait each brain draws of itself, the order of the
// brains, what the greeting says first, and what a person pins or closes in their browser.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { LATEST_RUN } from '../../src/domain/home.ts'
import {
  brightnessOf,
  type HomeBrain,
  keep,
  named,
  newsOf,
  orderOf,
  RUN_SHOWN,
  readKept,
  usedIn,
} from '../../web/src/lib/home.ts'
import {
  type Area,
  layout,
  namesOf,
  nearest,
  newborn,
  PORTRAIT_H,
  PORTRAIT_W,
} from '../../web/src/lib/portrait.ts'
import { setLocale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

const area = (name: string, count: number, current = count, stale = 0): Area => ({
  area: name,
  title: null,
  count,
  current,
  stale,
})
const many = (n: number, of = (i: number) => 900 - i * 20) =>
  Array.from({ length: n }, (_, i) => area(`area-${i}`, Math.max(1, of(i))))

describe('the portrait of a brain', () => {
  it('is the same every time, and another for another brain with the same areas', () => {
    const a = layout('law', many(40), [{ a: 0, b: 3, links: 9 }])
    assert.deepEqual(layout('law', many(40), [{ a: 0, b: 3, links: 9 }]), a)
    assert.notDeepEqual(layout('crm', many(40), [{ a: 0, b: 3, links: 9 }]).stars, a.stars)
  })

  it('has a star per area, inside its frame, bigger for more pages, and none over another', () => {
    for (const areas of [
      many(1),
      many(2),
      many(5),
      many(40),
      many(40, () => 3),
      [area('y', 5000), area('x', 1)],
    ]) {
      const { stars } = layout('b', areas, [])
      assert.equal(stars.length, areas.length)
      for (const s of stars) {
        assert.ok(s.x - s.r >= -0.5 && s.x + s.r <= PORTRAIT_W + 0.5, `${s.x} ${s.r}`)
        assert.ok(s.y - s.r >= -0.5 && s.y + s.r <= PORTRAIT_H + 0.5, `${s.y} ${s.r}`)
      }
      for (let i = 0; i < stars.length; i++)
        for (let j = i + 1; j < stars.length; j++) {
          const [p, q] = [stars[i], stars[j]] as [(typeof stars)[0], (typeof stars)[0]]
          assert.ok(p.r >= q.r, 'the largest first')
          assert.ok(
            Math.hypot(p.x - q.x, p.y - q.y) >= (p.r + q.r) * 0.9,
            `${i} over ${j} of ${areas.length}`,
          )
        }
    }
  })

  it('a small brain draws each of its pages; a huge one, a share, never less than it seems', () => {
    const small = layout('petit', [area('a', 20), area('b', 12, 6, 6), area('c', 5, 0)], [])
    assert.deepEqual(
      small.stars.map((s) => s.pages.length),
      [20, 12, 5],
    )
    assert.deepEqual(
      ['current', 'stale', 'old'].map((k) => small.stars[1]?.pages.filter((p) => p.state === k).length),
      [6, 6, 0],
    )
    assert.ok(small.stars[2]?.pages.every((p) => p.state === 'old'))
    const huge = layout('law', many(40), [])
    const drawn = huge.stars.reduce((n, s) => n + s.pages.length, 0)
    assert.ok(drawn > 300 && drawn < 1200, String(drawn))
  })

  it('knows which area is under the pointer, and none where there is none', () => {
    const l = layout('law', many(12), [])
    const s = l.stars[3] as (typeof l.stars)[0]
    assert.equal(nearest(l.stars, s.x + 1, s.y - 1), 3)
    assert.equal(nearest([], 10, 10), null)
    assert.equal(nearest([{ ...s, x: 700, y: 300 }], 5, 5), null)
  })

  it('names the largest areas without one word over another', () => {
    const { stars } = layout('law', many(40), [])
    for (const width of [300, 560, 1100]) {
      const names = namesOf(stars, many(40), width)
      assert.ok(names.length >= 2 && names.length <= 5, `${names.length} at ${width}`)
      assert.equal(names[0]?.star, 0)
      assert.ok(names.every((n) => n.x >= 0 && n.x <= PORTRAIT_W && n.y >= 0 && n.y <= PORTRAIT_H))
    }
    assert.equal(namesOf(stars, many(40), 560, 21)[0]?.star, 21, 'the one pointed at always has its name')
  })

  it('an empty brain has the portrait of a newborn, its own', () => {
    assert.deepEqual(newborn('a'), newborn('a'))
    assert.notDeepEqual(newborn('a'), newborn('b'))
  })
})

const brain = (slug: string, o: Partial<Parameters<typeof orderOf>[0][0]> = {}) => ({
  slug,
  name: slug.toUpperCase(),
  purpose: '',
  status: 'active',
  role: 'curator',
  notifyProposals: false,
  stats: { pages: 1, entries: 1, uncompiled: 0, conflicts: 0, pendingProposals: 0, lastActivityAt: null },
  ...o,
})
const at = (iso: string | null) => ({ ...brain('x').stats, lastActivityAt: iso })

describe('the order of the brains', () => {
  it('the pinned first, then the newest activity; those with none last, by name; the archived aside', () => {
    const list = [
      brain('b'),
      brain('a'),
      brain('old', { stats: at('2026-01-01T00:00:00Z') }),
      brain('new', { stats: at('2026-10-01T00:00:00Z') }),
      brain('pin', { stats: at('2025-01-01T00:00:00Z') }),
      brain('gone', { status: 'archived', stats: at('2026-10-02T00:00:00Z') }),
    ]
    const { active, archived } = orderOf(list, ['pin', 'gone', 'left-long-ago'])
    assert.deepEqual(
      active.map((b) => b.slug),
      ['pin', 'new', 'old', 'a', 'b'],
    )
    assert.deepEqual(
      archived.map((b) => b.slug),
      ['gone'],
    )
  })
  it('is found by its name whatever the case and the accents', () => {
    assert.equal(named('Lleis d’Andorra', "d'and"), true)
    assert.equal(named('Economía', 'ECONOMIA'), true)
    assert.equal(named('Growth', 'x'), false)
    assert.equal(named('Growth', '  '), true)
  })
})

const home = (slug: string, today: number, own = false): HomeBrain => ({
  slug,
  own,
  week: [
    ...Array.from({ length: 6 }, (_, i) => ({ at: `2026-10-2${3 + i}`, uses: 1 })),
    { at: '2026-10-29', uses: today },
  ],
  areas: [],
  areasLeft: { areas: 0, pages: 0 },
  between: [],
})

describe('what the greeting says', () => {
  const waiting = (n: number, later = 0) => ({
    ...brain('x').stats,
    pendingProposals: n,
    pendingReview: later,
  })
  it('what waits goes first, and leads to it; then the brain used most today', () => {
    const list = [brain('law'), brain('crm', { stats: waiting(3) }), brain('ops', { stats: waiting(0, 2) })]
    const n = newsOf(list, [home('law', 366), home('crm', 4)])
    assert.deepEqual(n.waits, {
      text: '3 proposals wait for your decision',
      where: 'in CRM.',
      href: '/b/crm/proposals',
    })
    assert.equal(n.used, 'LAW has had 366 queries today.')
    setLocale('es')
    const es = newsOf(list, [home('law', 1366), home('crm', 4)])
    assert.equal(es.waits?.text, '3 propuestas esperan tu decisión')
    assert.equal(es.used, 'LAW ha tenido 1.366 consultas hoy.')
  })
  it('one of each is said in the singular, in both languages', () => {
    const list = [brain('crm', { stats: waiting(1) })]
    assert.equal(newsOf(list, []).waits?.text, '1 proposal waits for your decision')
    assert.equal(newsOf(list, [home('crm', 1)]).used, 'CRM has had 1 query today.')
    assert.equal(newsOf(list, [home('crm', 1, true)]).used, 'You have made 1 query today in CRM.')
    setLocale('es')
    assert.equal(newsOf(list, []).waits?.text, '1 propuesta espera tu decisión')
    assert.equal(newsOf(list, [home('crm', 1)]).used, 'CRM ha tenido 1 consulta hoy.')
    assert.equal(newsOf(list, [home('crm', 1, true)]).used, 'Hoy has hecho 1 consulta en CRM.')
  })
  it('in several brains it counts them; changes to look over are said when no proposal waits', () => {
    const two = [brain('a', { stats: waiting(2) }), brain('b', { stats: waiting(1) })]
    assert.deepEqual(newsOf(two, []).waits, {
      text: '3 proposals wait for your decision',
      where: 'in 2 brains.',
      href: '/b/a/proposals',
    })
    assert.deepEqual(newsOf([brain('b', { stats: waiting(0, 12) })], []).waits, {
      text: '12 changes by agents wait for you to look them over',
      where: 'in B.',
      href: '/b/b/review-later',
    })
  })
  it('nothing waits: said to who decides, and to nobody else; an archived brain counts in none of it', () => {
    assert.equal(newsOf([brain('a')], []).calm, T.home.nothingWaits)
    assert.equal(newsOf([brain('a', { role: 'reader', stats: waiting(4) })], []).calm, null)
    const n = newsOf(
      [brain('a', { status: 'archived', stats: waiting(4) }), brain('b')],
      [home('a', 9), home('b', 0)],
    )
    assert.equal(n.waits, null)
    assert.equal(n.used, T.home.noneToday)
  })
  it('the use of today is not told before it is known, nor what others did', () => {
    assert.equal(newsOf([brain('a')], undefined).used, null)
    assert.equal(newsOf([brain('a', { role: 'reader' })], [home('a', 0, true)]).used, T.home.noneTodayByYou)
    // Of a brain of mine and one I only read, the one where more is known to happen.
    assert.equal(
      newsOf([brain('a'), brain('b', { role: 'reader' })], [home('a', 3), home('b', 5, true)]).used,
      'A has had 3 queries today.',
    )
  })
})

it('the web knows how far the server counts a run of the same change', () => {
  assert.equal(RUN_SHOWN, LATEST_RUN)
})

describe('how bright a brain is', () => {
  it('goes by its use of 7 days; one whose use by others is not told never looks asleep', () => {
    assert.equal(usedIn(home('a', 4)), 10)
    const b = (n: number, own = false) => ({ ...home('a', 0, own), week: [{ at: 'x', uses: n }] })
    assert.deepEqual([b(0), b(5), b(60), b(900)].map(brightnessOf), [0, 1, 2, 3])
    assert.equal(brightnessOf(b(0, true)), 1)
  })
})

describe('what a person keeps in their browser', () => {
  const store = () => {
    const m = new Map<string, string>()
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      m,
    }
  }
  it('is of each account, and survives a browser that keeps nothing or holds rubbish', () => {
    const s = store()
    keep(s, 'acc_1', { pins: ['law'], inviteClosed: true })
    assert.deepEqual(readKept(s, 'acc_1'), { pins: ['law'], inviteClosed: true })
    assert.deepEqual(readKept(s, 'acc_2'), { pins: [], inviteClosed: false })
    assert.deepEqual(readKept(null, 'acc_1'), { pins: [], inviteClosed: false })
    for (const bad of ['{', '3', 'null', '{"pins":[1,"a"],"inviteClosed":"x"}']) {
      s.m.set('rscb.home.acc_1', bad)
      const k = readKept(s, 'acc_1')
      assert.ok(k.pins.every((p) => typeof p === 'string') && k.inviteClosed === false)
    }
    keep({ getItem: () => null, setItem: () => assert.fail as never }, 'a', { pins: [], inviteClosed: false })
  })
})
