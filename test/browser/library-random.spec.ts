// The list of the pages against a simple model (spec rsc-brain-wiki-library, C4 and C5): words, filters, areas, orders, pages
// looked at, arrows, Escape, «Back», «Forward», reloads and changes from outside, in random orders, one at a time or several
// before the screen has answered, with answers that take their time. Once things are quiet the address, the history, the box,
// the filters, the rows, the page looked at and the keyboard are the ones the model says. RSC_BRAIN_RANDOM_RUNS makes it
// longer; a failure says its seed, and RSC_BRAIN_RANDOM_SEED runs only that one.
import type { Page } from '@playwright/test'
import { expect, scenario, test } from './fixture.ts'

const WIKI = '/b/growth/wiki'
const RUNS = Number(process.env.RSC_BRAIN_RANDOM_RUNS ?? 4)
const ONLY = process.env.RSC_BRAIN_RANDOM_SEED
const TURNS = 22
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
  | null

// One thing done on the screen as it is now, as a person does it: only on what is there. It says what it was done on.
const act = (page: Page, asks: { what: string; r: number; q: string; wait: number }[]) =>
  page.evaluate(async (asks) => {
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
        const el = pick(some, a.r)
        if (!el) return null
        const name = el.querySelector('.name')?.textContent ?? ''
        click(el)
        // Its address is what the list says of it afterwards: the names are titles.
        return { did: 'area', area: some.indexOf(el) ? name : '', loose: name === 'Pages with no area' }
      }
      if (a.what === 'look') {
        const el = pick(all('.lib-row:not([aria-current])'), a.r)
        if (!el) return null
        click(el)
        return { did: 'look', address: el.dataset.address }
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
        const next = from && rows[rows.indexOf(from) + (a.r < 0.7 ? 1 : -1)]
        if (!next || document.querySelector('.lib-list')?.hasAttribute('data-stale')) return null
        key(a.r < 0.7 ? 'ArrowDown' : 'ArrowUp')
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
      said.push(doing(a))
      await new Promise((done) => setTimeout(done, a.wait))
    }
    return said
  }, asks) as Promise<Did[]>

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
    const s = await scenario(context, baseURL as string, 'signed-in', {}, seed % 2 ? {} : { seeded: 300 })
    // Slow, and now and then with no answer at all, until things are quiet.
    let shaky = false
    await page.route(/\/v1\/brains\/growth\/(wiki\/pages\?|pages\/)/, async (r) => {
      const fails = shaky && rnd() < 0.15
      await new Promise((done) => setTimeout(done, rnd() * 160))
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
      areas = new Map(
        a.facets.areas.map((x: { area: string; title: string | null }) => [
          x.title ?? x.area.charAt(0).toUpperCase() + x.area.slice(1).replace(/-/g, ' '),
          x.area,
        ]),
      )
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
      else if (d.did === 'front') {
        // The front page asks for nothing: the words on their way neither.
        m.typed = null
        m.put({}, true)
      }
    }

    const live = page.waitForRequest(/\/v1\/brains\/growth\/events/)
    await page.goto(WIKI)
    await live
    await learn()
    for (let turn = 0; turn < TURNS; turn++) {
      const x = rnd()
      let mine = false
      shaky = true
      if (x < 0.12 && m.at > 0) {
        story.push('back')
        await page.goBack()
        m.at -= 1
      } else if (x < 0.17 && m.at < m.steps.length - 1) {
        story.push('forward')
        await page.goForward()
        m.at += 1
      } else if (x < 0.21) {
        story.push('reload')
        await page.reload()
      } else if (x < 0.27 && m.v.peek && !(await seen(page)).peek?.startsWith('gone')) {
        story.push('open and back')
        await page.getByRole('link', { name: 'Open the page' }).click()
        await expect(page).toHaveURL(/\/b\/growth\/(wiki\/)?p/)
        await page.goBack()
        m.steps.length = m.at + 1
      } else if (x < 0.36) {
        const rows = (await seen(page)).rows
        const address =
          m.v.peek && rnd() < 0.5 ? m.v.peek : rows[Math.floor(rnd() * rows.length)]?.split(' ')[0]
        if (!address) continue
        edits += 1
        story.push(`outside: ${address}`)
        // Some are moved to another address too (a wiki made by hand).
        const to = seed % 2 && rnd() < 0.3 ? `moved/page-${edits}` : undefined
        const change = { address, title: `Changed ${edits}`, body: `Words ${edits}.`, to }
        const done = await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ brain: 'growth', ...change }),
        })
        expect(done.ok).toBe(true)
        await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'A page' } })
        await learn()
      } else {
        const n = rnd() < 0.5 ? 1 : 2 + Math.floor(rnd() * 4)
        const asks = Array.from({ length: n }, () => {
          const y = rnd()
          const what =
            y < 0.2
              ? 'type'
              : y < 0.38
                ? 'chip'
                : y < 0.45
                  ? 'tag'
                  : y < 0.52
                    ? 'sort'
                    : y < 0.6
                      ? 'area'
                      : y < 0.74
                        ? 'look'
                        : y < 0.87
                          ? 'arrow'
                          : y < 0.98
                            ? 'escape'
                            : 'front'
          return {
            what,
            r: rnd(),
            q: WORDS[Math.floor(rnd() * WORDS.length)] as string,
            wait: rnd() < 0.7 ? Math.floor(rnd() * 25) : 0,
          }
        })
        story.push(`together, ${n}:`)
        for (const d of await act(page, asks)) {
          apply(d)
          mine ||= Boolean(d)
        }
        m.pause()
      }
      await check(mine)
    }
    // All the way back, every step is the one there was.
    while (m.at > 0) {
      story.push('back')
      await page.goBack()
      m.at -= 1
      await check(false)
    }
  })
