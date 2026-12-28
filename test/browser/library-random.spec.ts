// The list of the pages against a simple model (spec rsc-brain-wiki-library, C4 and C5): words, filters, areas, the pages with
// no area, orders, pages looked at, arrows, Escape, «Back», «Forward», reloads, a page opened and come back from, and changes
// from outside, in random orders, one at a time or several before the screen has answered, with answers that take their time
// or fail. What is done is drawn from what the screen offers at that moment, and every kind of thing is done in every run.
// Once things are quiet the address, the history, the box, the filters, the rows, the page looked at and the keyboard are the
// ones the model says.
//
// RSC_BRAIN_RANDOM_RUNS makes it longer. A failure says its seed and all that was done; RSC_BRAIN_RANDOM_SEED runs only that
// one, with the same draws. The delays and the failures are drawn apart, by the order in which the requests come, so they do
// not move what is done; yet what a screen offers in the middle of several things at once depends on how fast it is, and
// there a replay may differ. It does not cover pages that are purged, a narrow screen, nor a list of more than two parts.
import type { Page } from '@playwright/test'
import { expect, scenario, test } from './fixture.ts'

const WIKI = '/b/growth/wiki'
const RUNS = Number(process.env.RSC_BRAIN_RANDOM_RUNS ?? 4)
const ONLY = process.env.RSC_BRAIN_RANDOM_SEED
// Turns of a run, and at most, until each kind of thing was done as often as this.
const TURNS = 24
const MOST = 70
const DEEP = 36
const OUTER = { back: 2, forward: 2, reload: 1, opened: 2, outside: 2 } as const
const INNER = {
  type: 2,
  chip: 2,
  tag: 1,
  sort: 2,
  area: 1,
  loose: 1,
  look: 2,
  arrow: 2,
  escape: 3,
  clear: 1,
  front: 1,
} as const
type Outer = keyof typeof OUTER
type Inner = keyof typeof INNER
const KEYS = ['q', 'area', 'loose', 'type', 'status', 'tag', 'sort', 'peek'] as const
const WORDS = ['', 're', 'retention', 'week', 'viewers', 'plan', 'zzz', 'e', 'channel growth', 'órga']

type View = Partial<Record<(typeof KEYS)[number], string>>
type Step = { v: View; over: boolean }

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const addressOf = (v: View): string => {
  const q = new URLSearchParams()
  for (const k of KEYS) if (v[k]) q.set(k, v[k])
  return q.toString()
}

// What the person has asked for, and the steps «Back» goes through.
class Model {
  steps: Step[] = [{ v: {}, over: false }]
  at = 0
  typed: string | null = null
  get step(): Step {
    return this.steps[this.at] as Step
  }
  get v(): View {
    return this.step.v
  }
  put(v: View, push: boolean, over = false) {
    const step = { v, over: Boolean(v.peek) && over }
    if (push) this.steps = [...this.steps.slice(0, ++this.at), step]
    else this.steps[this.at] = step
  }
  // With nothing asked the address is the front page's: a list that loses its last filter says its order.
  list(v: View): View {
    return addressOf({ ...v, peek: '' }) ? v : { ...v, sort: 'title' }
  }
  pause() {
    const q = this.typed
    this.typed = null
    if (q === null || q === (this.v.q ?? '')) return
    this.put({ ...this.v, q, peek: '' }, !addressOf(this.v))
  }
  filter(k: 'type' | 'status' | 'tag', x: string) {
    this.put(this.list({ ...this.v, [k]: this.v[k] === x ? '' : x }), true, false)
  }
  area(area: string, loose: boolean) {
    const sort = this.v.sort || (this.v.q ? 'best' : 'title')
    this.put({ ...this.v, area, loose: loose ? '1' : '', peek: '', ...(area || loose ? {} : { sort }) }, true)
  }
  look(peek: string) {
    const words = this.typed !== null && this.typed !== (this.v.q ?? '')
    this.pause()
    if (this.v.peek === peek) return
    if (this.v.peek && !words) this.put({ ...this.v, peek }, false, this.step.over)
    else this.put({ ...this.v, peek }, true, true)
  }
  close() {
    if (!this.v.peek) return
    if (this.step.over) this.at -= 1
    else this.put(this.list({ ...this.v, peek: '' }), false)
  }
}

type Did =
  | { did: 'type'; q: string }
  | { did: 'type-of' | 'status-of' | 'tag-of'; x: string }
  | { did: 'area'; area: string; loose: boolean }
  | { did: 'sort'; x: string }
  | { did: 'look'; address: string }
  | { did: 'escape' | 'front' }
  | { did: 'clear'; filters: boolean }
  | null

// One thing done on the screen as it is now, as a person does it: only on what is there. It says what it was done on.
const act = (
  page: Page,
  asks: { d: number; r: number; q: string; wait: number }[],
  weights: Record<string, number>,
) =>
  page.evaluate(
    async ([asks, weights]) => {
      const said: unknown[] = []
      const all = <E extends HTMLElement>(s: string) =>
        [...document.querySelectorAll<E>(s)].filter((e) => e.offsetParent !== null)
      const pick = <E>(x: E[], r: number) => x[Math.floor(r * x.length)]
      const click = (el: HTMLElement) => {
        el.focus()
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      }
      const key = (k: string) =>
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
        )
      const choose = (el: HTMLSelectElement, x: string) => {
        el.focus()
        el.value = x
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      // What there is to do on the screen as it is now.
      const offers = (): Record<string, boolean> => {
        const row = document.activeElement?.closest<HTMLElement>('.lib-row')
        const loose = all('.lib-areas-nav button').some(isLoose)
        return {
          type: true,
          chip: all('#lib-chips button').length > 0,
          tag: all('.lib-tag select').length > 0,
          sort: all('.lib-sort select').length > 0,
          area: all('.lib-areas-nav button').length > 0,
          loose,
          look: all('.lib-row:not([aria-current])').length > 0,
          arrow: Boolean(
            row &&
              (row.parentElement?.previousElementSibling || row.parentElement?.nextElementSibling) &&
              !document.querySelector('.lib-list')?.hasAttribute('data-stale'),
          ),
          escape: Boolean(document.querySelector('.lib-peek')),
          front: all('.lib-back').length > 0,
          clear: all('.lib-list:not([data-stale]) .lib-nothing button.secondary').length > 0,
        }
      }
      const isLoose = (e: HTMLElement) => e.querySelector('.name')?.textContent === 'Pages with no area'
      const draw = (d: number) => {
        const can = Object.entries(offers()).filter(([k, x]) => x && (weights[k] ?? 0) > 0)
        let left = d * can.reduce((n, [k]) => n + (weights[k] as number), 0)
        for (const [k] of can) {
          left -= weights[k] as number
          if (left < 0) return k
        }
        return 'type'
      }
      const doing = (a: { what: string; r: number; q: string }): unknown => {
        if (a.what === 'type') {
          const box = document.querySelector('#lib-q') as HTMLInputElement
          box.focus()
          box.value = a.q
          box.dispatchEvent(new Event('input', { bubbles: true }))
          return { did: 'type', q: a.q }
        }
        if (a.what === 'chip') {
          const el = pick(all('#lib-chips button'), a.r)
          if (!el) return null
          const dot = /t-(\w+)/.exec(el.querySelector('i')?.className ?? '')?.[1]
          const text = el.querySelector('span')?.textContent ?? ''
          click(el)
          if (el.classList.contains('lib-tag-on')) return { did: 'tag-of', x: text.replace(/^Tag: /, '') }
          return dot ? { did: 'type-of', x: dot } : { did: 'status-of', x: text.toLowerCase() }
        }
        if (a.what === 'tag' || a.what === 'sort') {
          const el = all<HTMLSelectElement>(`.lib-${a.what} select`)[0]
          const x =
            el &&
            pick(
              [...el.options].map((o) => o.value).filter((o) => o && o !== el.value),
              a.r,
            )
          if (!el || !x) return null
          choose(el, x)
          return { did: a.what === 'tag' ? 'tag-of' : 'sort', x }
        }
        if (a.what === 'area') {
          const some = all('.lib-areas-nav button')
          const el = pick(
            some.filter((e) => !isLoose(e)),
            a.r,
          )
          if (!el) return null
          const name = el.querySelector('.name')?.textContent ?? ''
          click(el)
          // Its address is what the list says of it afterwards: the names are titles.
          return { did: 'area', area: some.indexOf(el) ? name : '', loose: false }
        }
        if (a.what === 'loose') {
          const el = all('.lib-areas-nav button').find(isLoose)
          if (!el) return null
          click(el)
          return { did: 'area', area: '', loose: true }
        }
        if (a.what === 'look') {
          const el = pick(all('.lib-row:not([aria-current])'), a.r)
          if (!el) return null
          click(el)
          return { did: 'look', address: el.dataset.address }
        }
        if (a.what === 'clear') {
          const el = all('.lib-nothing button.secondary')[0]
          if (!el) return null
          const filters = el.textContent === 'Remove the filters'
          click(el)
          return { did: 'clear', filters }
        }
        if (a.what === 'front') {
          const el = all('.lib-back')[0]
          if (!el) return null
          click(el)
          return { did: 'front' }
        }
        if (a.what === 'arrow') {
          const from = document.activeElement?.closest<HTMLElement>('.lib-row')
          const rows = all('.lib-row')
          const at = from ? rows.indexOf(from) : -1
          const down = at === 0 || (a.r < 0.7 && at < rows.length - 1)
          const next = rows[at + (down ? 1 : -1)]
          if (!from || !next) return null
          key(down ? 'ArrowDown' : 'ArrowUp')
          return { did: 'look', address: next.dataset.address }
        }
        if (a.what === 'escape') {
          if (!document.querySelector('.lib-peek')) return null
          key('Escape')
          return { did: 'escape' }
        }
        return null
      }
      for (const a of asks) {
        const what = draw(a.d)
        const did = doing({ ...a, what })
        said.push(did && { what, ...did })
        await new Promise((done) => setTimeout(done, a.wait))
      }
      return said
    },
    [asks, weights] as const,
  ) as Promise<(NonNullable<Did> & { what: Inner })[]>

const seen = (page: Page) =>
  page.evaluate(() => {
    const text = (s: string) => document.querySelector(s)?.textContent ?? null
    return {
      address: location.pathname + location.search,
      box: (document.querySelector('#lib-q') as HTMLInputElement | null)?.value,
      on: [...document.querySelectorAll('#lib-chips [aria-pressed="true"]')].map((e) =>
        (e.querySelector('i')?.className.match(/t-(\w+)/)?.[1] ?? e.querySelector('span')?.textContent ?? '')
          .toLowerCase()
          .replace(/^tag: /, ''),
      ),
      rows: [...document.querySelectorAll('.lib-row')].map(
        (e) =>
          `${e.getAttribute('data-address')} ${e.querySelector('.lib-title')?.firstElementChild?.textContent}`,
      ),
      current: [...document.querySelectorAll('.lib-row[aria-current]')].map((e) =>
        e.getAttribute('data-address'),
      ),
      peek: document.querySelector('.lib-peek') ? (text('.lib-peek-title') ?? 'gone') : null,
      busy: Boolean(
        document.querySelector('.lib-list[data-stale], .lib-list .skeleton, .lib-peek .skeleton'),
      ),
      // The place the list is of is marked in the column of the areas, even with no page in it.
      place: document.querySelectorAll('.lib-areas-nav [aria-current]').length === 1,
      front: Boolean(document.querySelector('.lib[data-view="front"]')),
      nothing: Boolean(document.querySelector('.lib-nothing')),
      loose: [...document.querySelectorAll('.lib-areas-nav .name')].some(
        (e) => e.textContent === 'Pages with no area',
      ),
      tags: Boolean(document.querySelector('.lib-tag select')),
      lost: !document.activeElement || document.activeElement === document.body,
    }
  })

// What the server answers to the address on screen, and the page looked at.
const truth = (page: Page, v: View) =>
  page.evaluate(async (v) => {
    const ask = new URLSearchParams({ limit: '200' })
    if (v.q) ask.set('q', v.q)
    if (v.q) ask.set('words', '1')
    if (v.area) ask.set('prefix', v.area)
    if (v.loose) ask.set('loose', 'all')
    for (const k of ['type', 'status', 'tag'] as const) if (v[k]) ask.set(k, v[k])
    ask.set('sort', v.sort === 'best' && !v.q ? 'title' : v.sort || (v.q ? 'best' : 'title'))
    const a = await (await fetch(`/v1/brains/growth/wiki/pages?${ask}`)).json()
    const p = v.peek ? await (await fetch(`/v1/brains/growth/pages/${v.peek}`)).json() : null
    return {
      rows: a.items.map((x: { address: string; title: string }) => `${x.address} ${x.title}`) as string[],
      peek: (p ? (p.page?.title ?? 'gone') : null) as string | null,
    }
  }, v)

const seeds = ONLY ? [Number(ONLY)] : Array.from({ length: RUNS }, (_, i) => i + 1)
for (const seed of seeds)
  test(`the list is what was asked, whatever the order (seed ${seed})`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(180_000)
    const rnd = random(seed * 7919)
    const air = random(seed * 104_729)
    const s = await scenario(context, baseURL as string, 'signed-in', {}, seed % 2 ? {} : { seeded: 300 })
    // Slow, and now and then with no answer at all, until things are quiet.
    let shaky = false
    await page.route(/\/v1\/brains\/growth\/(wiki\/pages\?|pages\/)/, async (r) => {
      const fails = air() < 0.15 && shaky
      await new Promise((done) => setTimeout(done, air() * 160))
      if (fails)
        await r
          .fulfill({
            status: 500,
            json: { error: { code: 'internal', message: 'No.', howToProceed: 'Try again.' } },
          })
          .catch(() => {})
      else await r.continue().catch(() => {})
    })
    const wrong: string[] = []
    page.on('pageerror', (e) => wrong.push(String(e)))
    const m = new Model()
    const story: string[] = []
    let areas = new Map<string, string>()
    let edits = 0
    const says = () => `seed ${seed}:\n${story.join('\n')}`

    // Everything quiet, and as the model says. `mine`: the keyboard was somewhere, and has to be still.
    const check = async (mine: boolean) => {
      shaky = false
      const want = addressOf(m.v)
      await expect
        .poll(async () => (await seen(page)).address, { message: says(), timeout: 6000 })
        .toBe(want ? `${WIKI}?${want}` : WIKI)
      const t = want ? await truth(page, m.v) : { rows: [], peek: null }
      await expect
        .poll(
          async () => {
            // What did not come and says so is asked for again by the person; the rest, by itself.
            await page.evaluate(() => {
              for (const b of document.querySelectorAll<HTMLElement>('.lib [role="alert"] button')) b.click()
            })
            const x = await seen(page)
            const n = x.rows.length
            return {
              box: x.box,
              on: x.on.sort(),
              rows: x.rows,
              enough: x.front || n >= Math.min(50, t.rows.length),
              current: x.current,
              peek: x.peek,
              busy: x.busy,
              front: x.front,
              place: x.front || x.place,
              lost: mine && x.lost,
              want: t.rows.slice(0, n),
            }
          },
          { message: says(), timeout: 9000 },
        )
        .toEqual(
          await (async () => {
            const x = await seen(page)
            const there = t.rows.slice(0, Math.max(x.rows.length, Math.min(50, t.rows.length)))
            return {
              box: m.v.q ?? '',
              on: [m.v.type, m.v.status, m.v.tag].filter(Boolean).sort(),
              rows: there,
              enough: true,
              current: there.map((r) => r.split(' ')[0]).filter((a) => a === m.v.peek),
              peek: t.peek,
              busy: false,
              front: !want,
              place: true,
              lost: false,
              want: there,
            }
          })(),
        )
      expect(wrong, says()).toEqual([])
    }
    const learn = async () => {
      shaky = false
      const a = await page.evaluate(async () =>
        (await fetch('/v1/brains/growth/wiki/pages?facets=1&limit=1')).json(),
      )
      // An area that has no page left is still named while it is the one chosen.
      areas = new Map([
        ...areas,
        ...a.facets.areas.map((x: { area: string; title: string | null }) => [
          x.title ?? x.area.charAt(0).toUpperCase() + x.area.slice(1).replace(/-/g, ' '),
          x.area,
        ]),
      ])
    }
    const apply = (d: Did) => {
      if (!d) return
      story.push(`  ${JSON.stringify(d)}`)
      if (d.did === 'type') m.typed = d.q
      else if (d.did === 'type-of') m.filter('type', d.x)
      else if (d.did === 'status-of') m.filter('status', d.x)
      else if (d.did === 'tag-of') m.filter('tag', d.x)
      else if (d.did === 'sort') m.put({ ...m.v, sort: d.x }, true)
      else if (d.did === 'area')
        m.area(d.loose || !d.area ? '' : (areas.get(d.area) ?? `? ${d.area}`), d.loose)
      else if (d.did === 'look') m.look(d.address)
      else if (d.did === 'escape') m.close()
      // Of a list with nothing in it: its filters, or its words when it has no filter.
      else if (d.did === 'clear') {
        // Its words go with those on their way.
        if (!d.filters) m.typed = null
        m.put(
          d.filters
            ? {
                ...m.v,
                ...{ area: '', loose: '', type: '', status: '', tag: '' },
                ...(m.v.q ? {} : { sort: 'title' }),
              }
            : { ...m.v, q: '' },
          true,
        )
      } else if (d.did === 'front') {
        // The front page asks for nothing: the words on their way neither.
        m.typed = null
        m.put({}, true)
      }
    }

    const change = async (address: string, more: Record<string, unknown>) => {
      const done = await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brain: 'growth', address, ...more }),
      })
      expect(done.ok).toBe(true)
    }
    // A page with no area, so that there is that place to go to.
    await change(seed % 2 ? 'people/ana' : 'sales/churn', { to: 'alone', title: 'A page alone' })
    const live = page.waitForRequest(/\/v1\/brains\/growth\/events/)
    await page.goto(WIKI)
    await live
    await learn()
    const outer: Record<Outer, number> = { back: 0, forward: 0, reload: 0, opened: 0, outside: 0 }
    const inner = Object.fromEntries(Object.keys(INNER).map((k) => [k, 0])) as Record<Inner, number>
    const short = () => [
      ...Object.entries(OUTER).filter(([k, n]) => outer[k as Outer] < n),
      ...Object.entries(INNER).filter(([k, n]) => inner[k as Inner] < n),
    ]
    let climbing = false
    for (let turn = 0; turn < MOST && (turn < TURNS || short().length); turn++) {
      const now = await seen(page)
      const can: Record<Outer, boolean> = {
        back: m.at > 0,
        forward: m.at < m.steps.length - 1,
        reload: true,
        opened: now.peek !== null && now.peek !== 'gone',
        outside: now.rows.length > 0,
      }
      // One time in three something of the browser or from outside; sooner, what was done less than it has to be.
      const kinds = (Object.keys(OUTER) as Outer[]).filter((k) => can[k])
      const late = kinds.filter((k) => outer[k] < OUTER[k])
      const x = rnd()
      const from = late.length && x < 0.6 ? late : x < 0.35 ? kinds : []
      let which = from[Math.floor(rnd() * from.length)]
      // A browser keeps fifty steps, and drops the first ones past them.
      if (m.at >= DEEP) climbing = true
      if (m.at <= DEEP / 3) climbing = false
      if (climbing) which = 'back'
      // Past the turns of a run, only what is left to do, and the way to it: from the front page, a letter that many pages have
      // or words that none has.
      const left = turn >= TURNS ? (short()[0]?.[0] as Outer | Inner | undefined) : undefined
      const few = now.rows.length < 3 && left !== 'back' && left !== 'forward' && left !== 'clear'
      if (left) {
        const go = left === 'forward' && !can.forward ? 'back' : left
        which = go in OUTER && can[go as Outer] && !few ? (go as Outer) : undefined
      }
      let mine = false
      shaky = true
      if (which) outer[which] += 1
      if (which === 'back') {
        story.push('back')
        await page.goBack()
        m.at -= 1
      } else if (which === 'forward') {
        story.push('forward')
        await page.goForward()
        m.at += 1
      } else if (which === 'reload') {
        story.push('reload')
        await page.reload()
      } else if (which === 'opened') {
        story.push('open and back')
        await page.getByRole('link', { name: 'Open the page' }).click()
        await expect(page).toHaveURL(/\/b\/growth\/pages\//)
        await page.goBack()
        m.steps.length = m.at + 1
      } else if (which === 'outside') {
        const some = now.rows[Math.floor(rnd() * now.rows.length)]?.split(' ')[0] as string
        const looked = now.rows.some((x) => x.split(' ')[0] === m.v.peek)
        const address = looked && rnd() < 0.5 ? (m.v.peek as string) : some
        edits += 1
        // Some are moved to another address too.
        const to = address !== 'alone' && rnd() < 0.3 ? `moved/page-${edits}` : undefined
        story.push(`outside: ${address} ${to ?? ''}`)
        await change(address, { title: `Changed ${edits}`, body: `Words ${edits}.`, to })
        await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'A page' } })
        await learn()
      } else {
        const n = left || rnd() < 0.5 ? 1 : 2 + Math.floor(rnd() * 4)
        const asks = Array.from({ length: n }, () => ({
          d: rnd(),
          r: rnd(),
          q: left ? (left === 'clear' ? 'zzz' : 'e') : (WORDS[Math.floor(rnd() * WORDS.length)] as string),
          wait: rnd() < 0.7 ? Math.floor(rnd() * 25) : 0,
        }))
        // What was done less than it has to be, first; an arrow needs the keyboard on a row, which few things leave there.
        const least = (k: Inner) => (inner[k] < INNER[k] ? 4 : 1)
        const usual = {
          ...Object.fromEntries((Object.keys(INNER) as Inner[]).map((k) => [k, least(k)])),
          escape: inner.escape < INNER.escape ? 8 : 1,
          arrow: inner.arrow < INNER.arrow ? 20 : 3,
          loose: inner.loose < INNER.loose ? 12 : 0.5,
          // A page looked at is what there has to be before some of the rest.
          look:
            inner.arrow < INNER.arrow || inner.escape < INNER.escape || outer.opened < OUTER.opened
              ? 6
              : least('look'),
          clear: 6,
          front: 0.3 * least('front'),
        }
        // An empty list of words alone is what can be cleared; the rest needs rows, and a page looked at.
        const way =
          left === 'clear'
            ? !now.nothing
            : few || (left === 'loose' && !now.loose) || (left === 'tag' && !now.tags)
        const weights: Record<string, number> = !left
          ? usual
          : way
            ? now.front
              ? { type: 1 }
              : { front: 1 }
            : { [left]: 1000, look: 1 }
        story.push(`together, ${n}:`)
        for (const d of await act(page, asks, weights)) {
          if (!d) continue
          inner[d.what] += 1
          apply(d)
          mine = true
        }
        m.pause()
      }
      await check(mine)
    }
    expect(short(), `each kind of thing was done\n${says()}`).toEqual([])
    // All the way back, every step is the one there was.
    while (m.at > 0) {
      story.push('back')
      await page.goBack()
      m.at -= 1
      await check(false)
    }
  })
