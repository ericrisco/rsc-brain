// The first screen, free of the DOM (spec home-brains): the portrait each brain draws of itself, the order of the
// brains, what the greeting says first, and what a person pins or closes in their browser.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { LATEST_RUN } from '../../src/domain/home.ts'
import {
  brightnessOf,
  type HomeBrain,
  keep,
  latestIn,
  named,
  newsOf,
  orderOf,
  RUN_SHOWN,
  readKept,
  usedIn,
} from '../../web/src/lib/home.ts'
import {
  type Area,
  fitOf,
  layout,
  lightsOf,
  namesOf,
  nearest,
  newborn,
  POSES,
  placeOf,
  project,
  type Spot,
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

  // As it is seen from the middle and from each end of its turn, in the frames the screen has.
  const FRAMES = [
    [343, 171],
    [565, 282],
    [870, 520],
    [1450, 560],
  ] as const
  const seen = (areas: Area[], [w, h]: readonly [number, number]) => {
    const { stars } = layout('law', areas, [])
    const fit = fitOf(stars, w, h)
    return POSES.map((p) => project(stars, p, fit, w, h))
  }

  it('has a star per area, bigger for more pages, and never leaves its frame as it turns', () => {
    for (const areas of [
      many(1),
      many(2),
      many(5),
      many(40),
      many(40, () => 3),
      [area('y', 5000), area('x', 1)],
    ]) {
      const { stars } = layout('law', areas, [])
      assert.equal(stars.length, areas.length)
      for (let i = 1; i < stars.length; i++)
        assert.ok((stars[i - 1]?.r ?? 0) >= (stars[i]?.r ?? 0), 'the largest first')
      for (const frame of FRAMES)
        for (const spots of seen(areas, frame))
          for (const s of spots) {
            assert.ok(s.x - s.r >= 0 && s.x + s.r <= frame[0], `${s.x} ${s.r} in ${frame}`)
            assert.ok(s.y - s.r >= 0 && s.y + s.r <= frame[1], `${s.y} ${s.r} in ${frame}`)
            assert.ok(s.near >= 0 && s.near <= 1)
          }
    }
  })

  it('a small brain fills its frame, with bigger stars than a large one', () => {
    const span = (areas: Area[]) => {
      const spots = seen(areas, [565, 282])[1] ?? []
      const wide = Math.max(...spots.map((s) => s.x + s.r)) - Math.min(...spots.map((s) => s.x - s.r))
      const tall = Math.max(...spots.map((s) => s.y + s.r)) - Math.min(...spots.map((s) => s.y - s.r))
      return { wide: wide / 565, tall: tall / 282, core: Math.max(...spots.map((s) => s.core)) }
    }
    const small = span([area('a', 10), area('b', 9), area('c', 9), area('d', 9)])
    const large = span(many(40))
    assert.ok(Math.max(small.wide, small.tall) > 0.8, JSON.stringify(small))
    assert.ok(Math.min(small.wide, small.tall) > 0.5, JSON.stringify(small))
    assert.ok(small.core > large.core, `${small.core} ${large.core}`)
  })

  it('a small brain draws each of its pages in its state; a huge one, a share of them', () => {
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
    const drawn = layout('law', many(40), []).stars.reduce((n, s) => n + s.pages.length, 0)
    assert.ok(drawn > 300 && drawn < 1200, String(drawn))
  })

  it('knows which area is under the pointer: of two, the one in front; and none where there is none', () => {
    const s = seen(many(12), [565, 282])[1]?.[3] as Spot
    assert.equal(
      nearest(
        [0.2, 0.9, 0.5].map((near) => ({ ...s, near })),
        s.x + 1,
        s.y,
      ),
      1,
    )
    assert.equal(nearest([], 10, 10), null)
    assert.equal(nearest([{ ...s, x: 500, y: 200 }], 5, 5), null)
  })

  it('names the largest areas without one word over another, wherever it turns', () => {
    for (const [w, h] of FRAMES) {
      const poses = seen(many(40), [w, h])
      const names = namesOf(poses, many(40), w, h)
      assert.ok(names.length >= 2 && names.length <= 5, `${names.length} at ${w}`)
      assert.equal(names[0]?.star, 0)
      for (const spots of poses) {
        const at = names.map((n) => placeOf(spots[n.star] as Spot, n.over, 70, w))
        for (const [i, a] of at.entries()) {
          assert.ok(a.y > 0 && a.y < h, String(a.y))
          for (const b of at.slice(i + 1))
            assert.ok(Math.abs(a.x - b.x) >= 70 || Math.abs(a.y - b.y) >= 22, `${i} at ${w}`)
        }
      }
    }
    const poses = seen(many(40), [565, 282])
    assert.equal(
      namesOf(poses, many(40), 565, 282, 21)[0]?.star,
      21,
      'the one pointed at always has its name',
    )
  })

  it('the more it is used, the more lights travel it; none when it is not', () => {
    assert.deepEqual([0, 1, 120, 520, 3510, 1e6].map(lightsOf), [0, 1, 4, 7, 17, 18])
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

it('to who decides in a quiet brain and only reads in another, today is said of their own queries', () => {
  const list = [brain('quiet'), brain('busy', { role: 'reader' })]
  assert.equal(newsOf(list, [home('quiet', 0), home('busy', 0, true)]).used, T.home.noneTodayByYou)
})

it('the latest is only of the brains the person still has', () => {
  const line = (slug: string) => ({
    brain: slug,
    at: '2026-10-29T09:00:00Z',
    kind: 'entry.saved',
    who: 'Ana',
    client: null,
    onBehalf: null,
    label: 'A title',
    to: null,
    times: 1,
  })
  assert.deepEqual(
    latestIn([line('law'), line('left'), line('crm')], [brain('crm'), brain('law')]).map((l) => l.brain),
    ['law', 'crm'],
  )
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
