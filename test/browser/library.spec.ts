// The wiki as a library (spec rsc-brain-wiki-library, C1 to C8): its four parts in the side bar, its front page at any
// size, and its list: search, look with the arrows, open, come back. Against the fixture API.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keepMode, noSideScroll, scenario, test } from './fixture.ts'

const WIKI = '/b/growth/wiki'
const PARTS = [
  ['Pages', WIKI],
  ['Graph', `${WIKI}/graph`],
  ['Decisions', `${WIKI}/decisions`],
  ['Log', `${WIKI}/log`],
] as const

const sections = (page: Page) => page.getByRole('navigation', { name: 'Sections of this brain' })
const box = (page: Page) => page.getByRole('searchbox', { name: 'Find a page' })
const list = (page: Page) => page.getByRole('region', { name: 'Pages found' })
const rows = (page: Page) => list(page).locator('.lib-row')
const row = (page: Page, address: string) => list(page).locator(`[data-address="${address}"]`)
const peek = (page: Page) => page.getByRole('complementary', { name: 'Preview of the page' })
const chip = (page: Page, name: RegExp) => page.locator('#lib-chips').getByRole('button', { name })

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  expect(
    r.violations.map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([])
}

type Box = { x: number; y: number; width: number; height: number }
type Item = { address: string; title: string; summary: string } & Record<string, unknown>
const item = (address: string, title: string, o: Record<string, unknown> = {}): Item => ({
  address,
  title,
  summary: '',
  type: 'topic',
  status: 'current',
  updatedAt: '2026-10-01T10:00:00.000Z',
  linksIn: 0,
  linksOut: 0,
  in: 0,
  out: 0,
  tags: [],
  ...o,
})

// A wiki of exactly these pages: its areas and its list as the server would answer them.
async function wikiOf(page: Page, items: Item[], total = items.length) {
  const by = new Map<string, Item[]>()
  for (const p of items) {
    const a = p.address.split('/')[0] as string
    by.set(a, [...(by.get(a) ?? []), p])
  }
  const single = ([area, some]: [string, Item[]]) => some.length === 1 && some[0]?.address === area
  const areas = [...by]
    .filter((x) => !single(x))
    .map(([area, some]) => ({
      area,
      title: some.find((p) => p.address === area)?.title ?? null,
      count: some.length,
      types: ['topic'],
      byType: { topic: some.length },
      unreviewed: 0,
      updatedAt: some
        .map((p) => String(p.updatedAt))
        .sort()
        .at(-1),
    }))
  const loose = [...by].filter(single).length
  await page.route('**/v1/brains/growth/wiki/map*', (r) =>
    r.fulfill({
      json: {
        intro: '',
        count: total,
        changedToday: 0,
        byType: { topic: total },
        areas,
        areasLeft: { areas: 0, pages: 0 },
        loose: { count: loose, byType: { topic: loose }, updatedAt: null },
      },
    }),
  )
  await page.route('**/v1/brains/growth/wiki/pages?*', (r) =>
    r.fulfill({
      json: {
        items,
        total,
        facets: {
          areas: areas.map(({ area, title, count }) => ({ area, title, count })),
          areasLeft: 0,
          types: { topic: total },
          statuses: { current: total },
          tags: [],
        },
      },
    }),
  )
}

test.describe('the side bar (C1, C2)', () => {
  test('C1: the four parts of the wiki are one click away on every screen of a brain, and the one shown is marked', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    for (const from of ['/b/growth', '/b/growth/journal', '/b/growth/health', '/b/growth/settings/general']) {
      await page.goto(from)
      const wiki = sections(page).getByRole('group', { name: 'Wiki' })
      await expect(wiki.getByRole('link')).toHaveText(PARTS.map(([name]) => new RegExp(`^${name}`)))
      for (const [name] of PARTS) await expect(wiki.getByRole('link', { name })).toBeInViewport({ ratio: 1 })
    }
    for (const [name, path] of PARTS) {
      const link = sections(page).getByRole('link', { name })
      await link.click()
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect(sections(page).locator('[aria-current]')).toHaveCount(1)
      await expect(page.getByRole('heading', { level: 1, name })).toBeAttached()
      // No row of tabs says the same again.
      await expect(page.locator('main nav.tabs')).toHaveCount(0)
    }
    // Reading a page is being in the pages; a change is in the log.
    await page.goto('/b/growth/pages/audience/retention')
    await expect(sections(page).getByRole('link', { name: 'Pages' })).toHaveAttribute('aria-current', 'true')
    await page.goto(`${WIKI}/new`)
    await expect(page.getByRole('heading', { level: 1, name: 'New page' })).toBeVisible()
    await expect(sections(page).getByRole('link', { name: 'Pages' })).toHaveAttribute('aria-current', 'true')
    await expect(sections(page).locator('[aria-current]')).toHaveCount(1)
    await page.goto(`${WIKI}/log/chg_fx_intros`)
    await expect(sections(page).getByRole('link', { name: 'Log' })).toHaveAttribute('aria-current', 'true')
  })

  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1280, 560],
  ] as const)
    for (const rail of ['open', 'folded'] as const)
      test(`C2: at ${width}×${height}, ${rail}, no entry is out of reach and the foot stays in view`, async ({
        page,
        context,
        baseURL,
      }) => {
        await context.addInitScript((x) => localStorage.setItem('rscb.rail', x), rail)
        await scenario(context, baseURL as string, 'signed-in')
        await page.setViewportSize({ width, height })
        await page.goto('/b/growth')
        const links = sections(page).getByRole('link')
        await expect(links).toHaveCount(12)
        const foot = page.getByRole('link', { name: 'Version v0.1.0' })
        for (const a of await links.all()) {
          await a.focus()
          await expect(a).toBeInViewport({ ratio: 1 })
          // It is the one drawn there: nothing covers it.
          expect(
            await a.evaluate((el) => {
              const b = el.getBoundingClientRect()
              const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
              return Boolean(at && el.contains(at))
            }),
            (await a.textContent()) ?? '',
          ).toBe(true)
          await expect(foot).toBeInViewport({ ratio: 1 })
        }
      })

  for (const rail of ['open', 'folded'] as const)
    test(`C2: a laptop of 720 px of height, ${rail}: every entry of a curator is in sight at once, all of 24 px at least`, async ({
      page,
      context,
      baseURL,
    }) => {
      await context.addInitScript((x) => localStorage.setItem('rscb.rail', x), rail)
      // Of several brains with something to review, so the foot has all it can have.
      await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.goto('/b/growth')
      await expect(page.locator('.rail .to-review')).toBeVisible()
      await expect(page.locator('.rail-nav')).not.toHaveAttribute('data-more')
      const items = page.locator('.rail .rail-item')
      expect(await items.count()).toBeGreaterThanOrEqual(17)
      const boxes: { x: number; y: number; width: number; height: number }[] = []
      for (const x of await items.all()) {
        await expect(x).toBeInViewport({ ratio: 1 })
        const b = (await x.boundingBox()) as Box
        expect(b.height).toBeGreaterThanOrEqual(24)
        expect(b.width).toBeGreaterThanOrEqual(24)
        for (const o of boxes)
          expect(
            b.x + b.width <= o.x + 0.5 ||
              o.x + o.width <= b.x + 0.5 ||
              b.y + b.height <= o.y + 0.5 ||
              o.y + o.height <= b.y + 0.5,
            'one over another',
          ).toBe(true)
        boxes.push(b)
      }
      if (rail === 'open')
        expect(
          await sections(page)
            .getByText('Settings')
            .evaluate((e) => getComputedStyle(e).fontSize),
        ).toBe('16px')
    })

  test('C2: when they do not all fit, an arrow says that the list goes on, until its end', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width: 1280, height: 560 })
    await page.goto('/b/growth')
    const arrow = () =>
      page.locator('.rail-foot').evaluate((e) => getComputedStyle(e, '::after').borderBottomWidth === '2px')
    await expect.poll(arrow).toBe(true)
    await sections(page).getByRole('link', { name: 'Settings' }).focus()
    await expect.poll(arrow).toBe(false)
  })

  test('C2: on a low screen the wheel alone reaches the last entry, and the one shown is in sight on arrival', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width: 1280, height: 420 })
    await page.goto('/b/growth')
    const last = sections(page).getByRole('link', { name: 'Settings' })
    await expect(sections(page).getByRole('link').first()).toBeInViewport()
    await expect(last).not.toBeInViewport({ ratio: 1 })
    const nav = (await sections(page).boundingBox()) as Box
    await page.mouse.move(nav.x + 60, nav.y + nav.height / 2)
    await page.mouse.wheel(0, 2000)
    await expect(last).toBeInViewport({ ratio: 1 })
    // Come to by its address, with nothing pressed nor scrolled.
    await page.goto('/b/growth/settings/agents')
    await expect(last).toHaveAttribute('aria-current', /page|true/)
    await expect(last).toBeInViewport({ ratio: 1 })
  })

  test('C2: folded, each part says its name beside it on hover', async ({ page, context, baseURL }) => {
    await context.addInitScript(() => localStorage.setItem('rscb.rail', 'folded'))
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    for (const [name] of PARTS) {
      const link = sections(page).getByRole('link', { name })
      const tip = link.locator('.rail-label')
      expect((await tip.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1)
      await link.hover()
      await expect.poll(async () => (await tip.boundingBox())?.width ?? 0).toBeGreaterThan(20)
      await expect(tip).toBeInViewport({ ratio: 1 })
    }
  })

  test('C2: on a phone the menu holds the same group, and each entry leads to its screen', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width: 390, height: 667 })
    await page.goto('/b/growth')
    for (const [name, path] of PARTS) {
      await page.getByRole('button', { name: /menu/i }).first().click()
      const link = sections(page).getByRole('link', { name })
      await link.scrollIntoViewIfNeeded()
      await expect(link).toBeInViewport({ ratio: 1 })
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
      await link.click()
      await expect(page).toHaveURL(new RegExp(`${path}$`))
    }
  })
})

test.describe('the front page', () => {
  test('says what the wiki holds, what changed last and what most pages lead to; an area opens its pages', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(WIKI)
    await expect(page.locator('.lib-says')).toContainText(/^\d+ pages in \d+ areas\./)
    await expect(page.getByText('The audience, the product and how we decide.')).toBeVisible()
    const latest = page.getByRole('region', { name: 'The latest' })
    await expect(latest.getByRole('listitem').first()).toBeVisible()
    await expect(latest.getByRole('link', { name: 'See the log' })).toHaveAttribute('href', `${WIKI}/log`)
    const linked = page.getByRole('region', { name: 'Most linked' })
    await expect(linked.getByRole('listitem').first().getByRole('link')).toHaveText('Retention')
    // A small wiki shows its pages themselves, each under its area: all of them are on the front page.
    const areas = page.getByRole('list', { name: 'By area' })
    const all = Number(((await page.locator('.lib-says').textContent()) ?? '').match(/^\d+/)?.[0])
    await expect(areas.locator('.dot')).toHaveCount(all)
    await areas.getByRole('link', { name: 'Writing intros' }).click()
    await expect(page).toHaveURL(/\?area=audience&peek=audience%2Fintros$/)
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Writing intros' })).toBeVisible()
    await page.goBack()
    await areas
      .getByRole('heading', { name: /^Audience/ })
      .getByRole('link')
      .click()
    await expect(page).toHaveURL(/\?area=audience$/)
    await expect(page.getByRole('heading', { level: 2, name: /pages? in Audience$/ })).toBeVisible()
    for (const a of await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-address'))))
      expect(a).toMatch(/^audience(\/|$)/)
    await page.goBack()
    await expect(areas).toBeVisible()
  })

  test('every area is a click away, the largest first, and one is found by its name; the address keeps it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await wikiOf(
      page,
      Array.from({ length: 40 }, (_, i) =>
        Array.from({ length: 1 + Math.floor(240 / (i + 1)) }, (_, k) => item(`zona-${i}/p-${k}`, `P ${k}`)),
      ).flat(),
    )
    await page.goto(WIKI)
    const some = page.getByRole('list', { name: 'By area' }).getByRole('listitem')
    await expect(page.getByRole('heading', { level: 2, name: 'The largest areas' })).toBeVisible()
    await expect(some).toHaveCount(14)
    // One box to search on the front page: the one of areas is with all of them.
    await expect(page.getByRole('main').getByRole('searchbox')).toHaveCount(1)
    // As long as it is big: the first fills its place, the second about half of it.
    const long = (i: number) =>
      some
        .nth(i)
        .locator('.parts-bar')
        .evaluate((e) => e.getBoundingClientRect().width)
    expect((await long(1)) / (await long(0))).toBeCloseTo(121 / 241, 1)
    await page.getByRole('link', { name: 'See all 40 areas' }).click()
    await expect(page).toHaveURL(/\?view=list$/)
    const rowsOf = page.getByRole('table').locator('tbody tr')
    await expect(rowsOf).toHaveCount(40)
    const counts = await rowsOf
      .locator('td.num')
      .evaluateAll((els) => els.map((e) => Number((e.textContent ?? '').replace(/\D/g, ''))))
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
    const find = page.getByRole('searchbox', { name: 'Find an area by its name' })
    await find.pressSequentially('ZÓNA 39', { delay: 40 })
    await expect(rowsOf).toHaveCount(1)
    await expect(rowsOf).toContainText('Zona 39')
    await expect(find).toBeFocused()
    await page.reload()
    await expect(rowsOf).toHaveCount(1)
    await expect(find).toHaveValue('ZÓNA 39')
    await find.fill('nowhere')
    await expect(page.getByText('No area has «nowhere» in its name.')).toBeVisible()
    await page.getByRole('link', { name: 'Back to the front page' }).click()
    await expect(some).toHaveCount(14)
    await expect(find).toHaveCount(0)
  })

  test('areas all about as big: the ones that changed last, and not a drawing of their sizes', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await wikiOf(
      page,
      Array.from({ length: 60 }, (_, i) =>
        Array.from({ length: 5 }, (_, k) =>
          item(`llei-${i}/art-${k}`, `Art ${k}`, {
            updatedAt: `2026-10-01T10:${String((i * 7) % 60).padStart(2, '0')}:00.000Z`,
          }),
        ),
      ).flat(),
    )
    await page.goto(WIKI)
    await expect(page.getByRole('heading', { level: 2, name: 'Areas with recent changes' })).toBeVisible()
    const names = page.getByRole('list', { name: 'By area' }).getByRole('link')
    await expect(names).toHaveCount(14)
    const minute = (t: string | null) => (Number(/\d+/.exec(t ?? '')?.[0]) * 7) % 60
    expect((await names.allTextContents()).map(minute)).toEqual(Array.from({ length: 14 }, (_, i) => 59 - i))
  })

  test('how many changed today leads to them, and each line says who did it, with what and to which pages', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const at = new Date().toISOString()
    const line = (id: string, kind: string, o: Record<string, unknown>) => ({
      ...{ id, at, kind, actorId: 'acc_x', actorName: 'Eva', proposalId: null, summary: id, reason: null },
      ...{ keyName: null, maintenance: false, change: null, undoable: false },
      ...{
        pages: ['guides/weekly-review'],
        named: [{ address: 'guides/weekly-review', title: 'Weekly review' }],
      },
      ...o,
    })
    await page.route('**/v1/brains/growth/wiki/map*', async (r) => {
      const a = await r.fetch()
      await r.fulfill({ json: { ...(await a.json()), changedToday: 3 } })
    })
    await page.route('**/v1/brains/growth/wiki/log?*', (r) =>
      r.fulfill({
        json: {
          items: [
            line('a', 'write', {
              ...{ keyName: 'Compiler', change: 'chg_1', pages: ['audience/intros', 'x', 'y'] },
              named: [{ address: 'audience/intros', title: 'Writing intros' }],
            }),
            line('b', 'undo', { actorName: 'Ana' }),
            line('c', 'purge', { actorName: '', pages: ['gone'], named: [] }),
          ],
          next: null,
          total: 3,
        },
      }),
    )
    await page.goto(WIKI)
    const latest = page.getByRole('region', { name: 'The latest' }).getByRole('listitem')
    await expect(latest).toHaveCount(3)
    await expect(latest.nth(0)).toContainText(/^Eva with Compiler changed/)
    await expect(latest.nth(0).getByRole('link', { name: 'Writing intros' })).toHaveAttribute(
      'href',
      '/b/growth/pages/audience/intros',
    )
    await expect(latest.nth(0).getByRole('link', { name: 'and 2 more' })).toHaveAttribute(
      'href',
      `${WIKI}/log/chg_1`,
    )
    await expect(latest.nth(1)).toContainText(/^Ana undid a change to/)
    await expect(latest.nth(1)).toContainText('Weekly review')
    await expect(latest.nth(2)).toContainText('purged text of')
    await expect(latest.nth(2)).toContainText('pages that are no longer here')
    await page.getByRole('link', { name: '3 changed today.' }).click()
    await expect(page).toHaveURL(/\?sort=-updatedAt$/)
  })

  test('of more areas than come at once, the recent ones are those the server says, and not the largest', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const area = (name: string, at: string) => ({
      ...{ area: name, title: null, count: 5, types: ['topic'], byType: { topic: 5 }, unreviewed: 0 },
      updatedAt: at,
    })
    await page.route('**/v1/brains/growth/wiki/map*', (r) =>
      r.fulfill({
        json: {
          ...{ intro: '', count: 1300, changedToday: 0, byType: { topic: 1300 } },
          areas: Array.from({ length: 200 }, (_, i) => area(`big-${i}`, '2026-10-01T10:00:00.000Z')),
          areasLeft: { areas: 60, pages: 300 },
          recent: Array.from({ length: 14 }, (_, i) => area(`far-${i}`, '2026-10-20T10:00:00.000Z')),
          loose: { count: 0, byType: {}, updatedAt: null },
        },
      }),
    )
    await page.goto(WIKI)
    await expect(page.getByRole('heading', { level: 2, name: 'Areas with recent changes' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'By area' }).getByRole('link')).toHaveText(
      Array.from({ length: 14 }, (_, i) => `Far ${i}`),
    )
  })

  for (const [part, asked] of [
    ['The latest', /\/wiki\/log\?/],
    ['Most linked', /\/wiki\/pages\?sort=-in/],
    ['By area', /\/wiki\/pages\?sort=title&limit=200/],
  ] as const)
    test(`a part that does not come says so by itself, and «Try again» brings it: ${part}`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in')
      await page.route(asked, (r) =>
        r.fulfill({
          status: 500,
          json: { error: { code: 'internal', message: 'No.', howToProceed: 'Try again.' } },
        }),
      )
      await page.goto(WIKI)
      const region = page.getByRole('region', { name: part })
      await expect(region.getByRole('alert')).toBeVisible()
      await expect(page.getByRole('main').getByRole('alert')).toHaveCount(1)
      for (const other of ['The latest', 'Most linked', 'By area'])
        if (other !== part)
          await expect(page.getByRole('region', { name: other }).getByRole('listitem').first()).toBeVisible()
      await page.unroute(asked)
      await region.getByRole('button', { name: 'Try again' }).click()
      await expect(region.getByRole('listitem').first()).toBeVisible()
      await expect(region.getByRole('alert')).toHaveCount(0)
    })

  test('what changed last never contradicts how many changed today, with a log that tells nothing', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', { log: 'empty' })
    await page.goto(WIKI)
    const latest = page.getByRole('region', { name: 'The latest' })
    await expect(latest.getByRole('listitem').first().getByRole('link')).toBeVisible()
    await expect(latest.locator('time').first()).toBeVisible()
  })

  test('what changed last is beside the areas, in sight at 1440 by 900, and before them on a phone', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(WIKI)
    const latest = page.getByRole('region', { name: 'The latest' })
    const areas = page.getByRole('region', { name: 'By area' })
    await expect(latest.getByRole('listitem').nth(2)).toBeInViewport({ ratio: 1 })
    const at = async () => [(await latest.boundingBox()) as Box, (await areas.boundingBox()) as Box] as const
    const [l, a] = await at()
    expect(l.x).toBeGreaterThan(a.x + a.width - 1)
    expect(Math.abs(l.y - a.y)).toBeLessThan(4)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect
      .poll(async () => {
        const [x, y] = await at()
        return x.y + x.height <= y.y
      })
      .toBe(true)
  })

  test('C3: a wiki of thousands opens with small answers: never its whole map, nor a page of every one', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', { map: 'much-data' }, { seeded: 5000 })
    const asked: string[] = []
    let bytes = 0
    page.on('response', async (r) => {
      if (!/\/v1\/brains\/growth\/(wiki|pages)/.test(r.url())) return
      asked.push(new URL(r.url()).search)
      bytes += (await r.body().catch(() => Buffer.alloc(0))).length
    })
    await page.goto(WIKI)
    await expect(page.locator('.lib-says')).toContainText('5,')
    await expect(
      page.getByRole('region', { name: 'Most linked' }).getByRole('listitem').first(),
    ).toBeVisible()
    await expect(page.getByRole('region', { name: 'The latest' }).getByRole('listitem').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(asked.length).toBeLessThanOrEqual(3)
    expect(asked.some((q) => q.includes('areas=top'))).toBe(true)
    expect(bytes).toBeLessThan(120_000)
    // The words typed one after the other are one question, and its rows are fifty.
    asked.length = 0
    await box(page).pressSequentially('retention', { delay: 30 })
    await expect(rows(page).first()).toContainText(/retention/i)
    expect(asked.filter((q) => q.includes('q=')).length).toBe(1)
    expect(await rows(page).count()).toBeLessThanOrEqual(50)
  })
})

test.describe('finding and looking (C4)', () => {
  test('C4: with the keyboard alone: a word, three results looked at, one opened, and the list is there on return', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const read: string[] = []
    page.on('request', (r) => {
      const m = /\/v1\/brains\/growth\/pages\/([^?]+)$/.exec(r.url())
      if (m) read.push(decodeURIComponent(m[1] as string))
    })
    await page.goto('/b/growth')
    await page.locator('html[data-keys="on"]').waitFor({ state: 'attached' })
    await expect(sections(page)).toBeVisible()
    await page.keyboard.press('g')
    await page.keyboard.press('w')
    await expect(page).toHaveURL(/\/wiki$/)
    await expect(box(page)).toBeVisible()
    await page.keyboard.press('/')
    await expect(box(page)).toBeFocused()
    await page.keyboard.type('audience')
    await expect.poll(() => rows(page).count()).toBeGreaterThan(3)
    // Typing went on in the same box while the front page gave way to the list.
    await expect(box(page)).toBeFocused()
    const at = (i: number) => rows(page).nth(i)
    for (const i of [0, 1, 2]) {
      await page.keyboard.press('ArrowDown')
      await expect(at(i)).toBeFocused()
      await expect(at(i)).toHaveAttribute('aria-current', 'true')
    }
    const third = (await at(2).getAttribute('data-address')) as string
    const title = (await at(2).locator('.lib-title > span').first().textContent()) as string
    await expect(peek(page).getByRole('heading', { level: 2, name: title })).toBeVisible()
    // Passed by, not read: only where the arrows rested.
    await expect.poll(() => read.at(-1)).toBe(third)
    await page.keyboard.press('ArrowUp')
    await expect(at(1)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/pages/${third}$`))
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    await page.goBack()
    await expect(row(page, third)).toHaveAttribute('aria-current', 'true')
    await expect(row(page, third)).toBeFocused()
    await expect(box(page)).toHaveValue('audience')
    // Escape puts the preview away and leaves the keyboard on its row; the arrows go on from there.
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(row(page, third)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(at(3)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(at(3)).toBeFocused()
    // From the first row, up is the box again.
    await at(0).focus()
    await page.keyboard.press('ArrowUp')
    await expect(box(page)).toBeFocused()
  })

  test('an arrow pressed before the results come takes to the first one when they do', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(WIKI)
    await page.route('**/v1/brains/growth/wiki/pages?*', async (r) => {
      await new Promise((done) => setTimeout(done, 400))
      await r.continue()
    })
    await box(page).fill('intros')
    await box(page).press('ArrowDown')
    await expect(rows(page).first()).toBeFocused()
    await expect(peek(page)).toBeVisible()
    // The same from the list, with other words.
    await box(page).fill('consent')
    await box(page).press('ArrowDown')
    await expect(row(page, 'legal/consent-2024')).toBeFocused()
  })

  test('an answer that comes late is of a page no longer looked at: it is dropped', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    let go = () => {}
    const held = new Promise<void>((done) => {
      go = done
    })
    await page.route('**/v1/brains/growth/pages/audience/retention', async (r) => {
      await held
      await r.continue()
    })
    await page.goto(`${WIKI}?area=audience`)
    await row(page, 'audience/retention').click()
    await expect(peek(page).locator('[data-state="loading"]')).toBeVisible()
    await row(page, 'audience/intros').click()
    await expect(peek(page).locator('.prose')).toBeVisible()
    const text = await peek(page).textContent()
    const late = page.waitForResponse(/pages\/audience\/retention$/)
    go()
    await late
    await page.waitForTimeout(200)
    expect(await peek(page).textContent()).toBe(text)
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Writing intros' })).toBeVisible()
  })

  test('the pointer: a click looks at a page, another opens it, the X puts it away', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?area=audience`)
    await row(page, 'audience/retention').click()
    await expect(page).toHaveURL(/peek=audience/)
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Retention' })).toBeVisible()
    await peek(page).getByRole('button', { name: 'Close' }).click()
    await expect(peek(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\?area=audience$/)
    await row(page, 'audience/retention').click()
    await expect(peek(page).locator('.prose')).toBeVisible()
    await row(page, 'audience/retention').click()
    await expect(page).toHaveURL(/\/pages\/audience\/retention$/)
  })

  test('filters say how many pages each would leave, go into the address, and come off with a click', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page).first()).toBeVisible()
    const all = await rows(page).count()
    const decisions = chip(page, /^Decision/)
    const n = Number(await decisions.locator('.n').textContent())
    await decisions.click()
    await expect(page).toHaveURL(/type=decision/)
    await expect(decisions).toHaveAttribute('aria-pressed', 'true')
    await expect(rows(page)).toHaveCount(n)
    await decisions.click()
    await expect(rows(page)).toHaveCount(all)
    await page.getByLabel('Tag', { exact: true }).selectOption('metric')
    await expect(page).toHaveURL(/tag=metric/)
    await expect.poll(() => rows(page).count()).toBeLessThan(all)
    await chip(page, /^Tag: metric/).click()
    await expect(rows(page)).toHaveCount(all)
    // The order, too.
    await page.getByLabel('Order').selectOption('-in')
    await expect(page).toHaveURL(/sort=-in/)
    await expect(rows(page).first()).toHaveAttribute('data-address', 'audience/retention')
  })
})

test('C5: a reload, Back and the address pasted in another window give the same view', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(WIKI)
  await box(page).fill('in')
  await expect(rows(page).first()).toBeVisible()
  await chip(page, /^Topics?/).click()
  await expect(chip(page, /^Topics?/)).toHaveAttribute('aria-pressed', 'true')
  await row(page, 'audience/retention').click()
  await expect(peek(page).locator('.prose')).toBeVisible()
  const view = (p: Page) =>
    p.evaluate(() => ({
      // Nothing yet just after a reload.
      q: (document.querySelector('#lib-q') as HTMLInputElement | null)?.value,
      on: [...document.querySelectorAll('#lib-chips [aria-pressed="true"]')].map((e) => e.textContent),
      rows: [...document.querySelectorAll('.lib-row')].map((e) => e.getAttribute('data-address')),
      peek: document.querySelector('.lib-peek-title')?.textContent,
      text: document.querySelector('.lib-peek .prose')?.textContent,
    }))
  await expect.poll(async () => (await view(page)).rows.length).toBeGreaterThan(0)
  const seen = await view(page)
  expect(seen).toMatchObject({ q: 'in', peek: 'Retention' })
  await page.reload()
  await expect.poll(() => view(page)).toEqual(seen)
  const other = await context.newPage()
  await other.goto(page.url())
  await expect.poll(() => view(other)).toEqual(seen)
  // Its row is in sight, however far down the list it is.
  await other.setViewportSize({ width: 1280, height: 420 })
  await other.goto('/b/growth/wiki?sort=title&peek=guides/weekly-review')
  await expect(row(other, 'guides/weekly-review')).toBeInViewport({ ratio: 0.9 })
  await other.close()
  // Back: the preview, the filter, the words, in the order they were put; then the front page.
  await page.goBack()
  await expect(peek(page)).toHaveCount(0)
  await expect(chip(page, /^Topics?/)).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await expect(chip(page, /^Topics?/)).toHaveAttribute('aria-pressed', 'false')
  await expect(box(page)).toHaveValue('in')
  await page.goBack()
  await expect(page.getByRole('list', { name: 'By area' })).toBeVisible()
  await expect(box(page)).toHaveValue('')
})

test.describe('one thing after another (review of v0.22.0)', () => {
  test('Escape closes the page looked at, whatever was filtered since it was opened', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await row(page, 'audience/retention').click()
    await expect(peek(page)).toBeVisible()
    await chip(page, /^Topics?/).click()
    await expect(page).toHaveURL(/type=topic/)
    await chip(page, /^Topics?/).click()
    await expect(page).not.toHaveURL(/type=/)
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\?sort=title$/)
    await expect(chip(page, /^Topics?/)).toHaveAttribute('aria-pressed', 'false')
  })

  test('two Escapes at once close one page, and leave the list', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(WIKI)
    await page.goto(`${WIKI}?area=audience`)
    await row(page, 'audience/retention').click()
    await expect(peek(page)).toBeVisible()
    await page.evaluate(() => {
      for (let i = 0; i < 2; i++)
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
    })
    await expect(peek(page)).toHaveCount(0)
    await page.waitForTimeout(150)
    await expect(page).toHaveURL(/\?area=audience$/)
  })

  test('several arrows at once are one step of the history', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page).first()).toBeVisible()
    await rows(page).first().focus()
    const before = await page.evaluate(() => history.length)
    await page.evaluate(() => {
      for (let i = 0; i < 4; i++)
        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
        )
    })
    await expect(rows(page).nth(4)).toBeFocused()
    await expect(rows(page).nth(4)).toHaveAttribute('aria-current', 'true')
    expect(await page.evaluate(() => history.length)).toBe(before + 1)
    await page.goBack()
    await expect(peek(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\?sort=title$/)
  })

  test('a click on a row just after typing looks at it, over the list of those words', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page).first()).toBeVisible()
    await page.evaluate(() => {
      const box = document.querySelector('#lib-q') as HTMLInputElement
      box.value = 'viewers'
      box.dispatchEvent(new Event('input', { bubbles: true }))
      ;(document.querySelector('[data-address="audience/retention"]') as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
      )
    })
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Retention' })).toBeVisible()
    await page.waitForTimeout(400)
    await expect(peek(page)).toBeVisible()
    await expect(page).toHaveURL(/q=viewers/)
    await expect(box(page)).toHaveValue('viewers')
    await page.keyboard.press('Escape')
    await expect(peek(page)).toHaveCount(0)
    await expect(page).toHaveURL(/q=viewers/)
  })

  test('choosing a tag and taking it off keep the keyboard on the filters', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    const tag = page.getByLabel('Tag', { exact: true })
    await tag.focus()
    await tag.selectOption('metric')
    await expect(chip(page, /^Tag: metric/)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(tag).toBeFocused()
  })

  test('an address that is of no page is never asked for', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const asked: string[] = []
    page.on('request', (r) => asked.push(new URL(r.url()).pathname))
    for (const x of [
      '../export',
      '..%2Fexport',
      'a%2F..%2F..%2Fmembers',
      '%252e%252e%2Fexport',
      '%E2%80%AEevil',
    ]) {
      await page.goto(`${WIKI}?sort=title&peek=${x}`)
      await expect(rows(page).first()).toBeVisible()
      await expect(peek(page)).toHaveCount(0)
    }
    expect(asked.filter((a) => /export|members|evil/.test(a))).toEqual([])
  })

  test('typing fast gives up the searches of the words on the way', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page).first()).toBeVisible()
    let under = 0
    let most = 0
    const gone: string[] = []
    page.on('requestfailed', (r) => {
      if (/wiki\/pages\?/.test(r.url())) gone.push(new URL(r.url()).searchParams.get('q') ?? '')
      under -= 1
    })
    page.on('requestfinished', (r) => {
      if (/wiki\/pages\?/.test(r.url())) under -= 1
    })
    await page.route('**/v1/brains/growth/wiki/pages?*', async (r) => {
      under += 1
      most = Math.max(most, under)
      await new Promise((done) => setTimeout(done, 1500))
      await r.continue().catch(() => {})
    })
    for (const w of ['r', 're', 'ret', 'rete', 'reten', 'retent']) {
      await box(page).fill(w)
      await page.waitForTimeout(260)
    }
    await expect(rows(page).first()).toHaveAttribute('data-address', /retent/, { timeout: 8000 })
    await expect(rows(page)).toHaveCount(2)
    expect(gone.length).toBeGreaterThanOrEqual(4)
    expect(most).toBeLessThanOrEqual(2)
  })
})

test.describe('what changes meanwhile', () => {
  const edit = (baseURL: string, id: string, change: Record<string, unknown>) =>
    fetch(`${baseURL}/__fixture/scenarios/${id}/wiki-edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brain: 'growth', address: 'audience/retention', ...change }),
    })
  const live = (page: Page) => page.waitForRequest(/\/v1\/brains\/growth\/events/)

  test('the front page: a change is there by itself, in what changed last and under its area', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    const on = live(page)
    await page.goto(WIKI)
    await on
    const latest = page.getByRole('region', { name: 'The latest' }).getByRole('listitem')
    await expect(latest.first()).toBeVisible()
    await edit(baseURL as string, s.id, { title: 'Retention, by hand' })
    await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'Retention' } })
    await expect(latest.first()).toContainText('Retention, by hand')
    await expect(
      page.getByRole('list', { name: 'By area' }).getByRole('link', { name: 'Retention, by hand' }),
    ).toBeVisible()
  })

  test('the list and the page looked at: new words are there, with the place and the keyboard kept', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    const on = live(page)
    await page.goto(`${WIKI}?sort=title`)
    await on
    await row(page, 'audience/retention').click()
    await expect(peek(page).locator('.prose')).toBeVisible()
    await row(page, 'audience/retention').focus()
    await edit(baseURL as string, s.id, { title: 'Retention, by hand', body: 'New words of it.' })
    await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'Retention' } })
    await expect(row(page, 'audience/retention')).toContainText('Retention, by hand')
    await expect(peek(page).locator('.prose')).toContainText('New words of it.')
    await expect(row(page, 'audience/retention')).toBeFocused()
  })

  test('a page looked at that is not among the rows is read again only when it is the one that changed', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    const on = live(page)
    let reads = 0
    page.on('request', (r) => {
      if (/\/growth\/pages\/audience\/retention$/.test(r.url())) reads += 1
    })
    await page.goto(`${WIKI}?area=people&peek=audience/retention`)
    await on
    await expect(peek(page).locator('.prose')).toBeVisible()
    await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'Another' } })
    await page.waitForTimeout(900)
    expect(reads, 'another page changed').toBe(1)
    await edit(baseURL as string, s.id, { body: 'Nothing of what it said is left.' })
    await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'purge' } })
    await expect(peek(page).locator('.prose')).toHaveText('Nothing of what it said is left.')
    expect(reads).toBe(2)
  })
})

test.describe('somebody is taken out of the brain while it is open', () => {
  const none = {
    status: 404,
    json: { error: { code: 'brain_not_found', message: 'No.', howToProceed: 'Ask.' } },
  }
  const PLACES = [
    '/b/growth',
    WIKI,
    `${WIKI}?sort=title&peek=audience/retention`,
    `${WIKI}?view=list`,
    `${WIKI}/graph`,
    `${WIKI}/decisions`,
    `${WIKI}/log`,
    '/b/growth/pages/audience/retention',
    '/b/growth/health',
    '/b/growth/journal',
    '/b/growth/activity',
    '/b/growth/proposals',
    '/b/growth/members',
    '/b/growth/settings/agents',
  ]
  for (const place of PLACES)
    test(`${place}: it says so, and nothing of it stays`, async ({ page, context, baseURL }) => {
      const s = await scenario(context, baseURL as string, 'signed-in')
      const refused = page.locator('main [data-state="forbidden"]')
      const on = page.waitForRequest(/\/growth\/events/, { timeout: 2500 }).catch(() => null)
      await page.goto(place)
      const listens = await on
      await page.waitForLoadState('networkidle').catch(() => {})
      await expect(refused).toHaveCount(0)
      await page.route(/\/v1\/brains\/growth(\/(?!events)|\?|$)/, (r) => r.fulfill(none))
      if (listens) await s.close('growth', 'forbidden', 'You are no longer in this brain.')
      else {
        // A screen that listens to nothing knows it with the next thing that is asked: another entry, and back.
        await sections(page)
          .getByRole('link', { name: place.endsWith('/log') ? 'Decisions' : 'Log', exact: true })
          .click()
        await expect(refused.first()).toBeVisible()
        await page.goBack()
        await expect(page).toHaveURL(new RegExp(`${place}$`))
      }
      await expect(refused.first()).toBeVisible()
      await expect(page.locator('main')).not.toContainText(/Retention|Intros|Viewers/i)
      await expect(page.locator('.lib-row, .lib-peek, .lib-latest li')).toHaveCount(0)
      // Let in again, opening it from elsewhere shows it.
      await page.getByRole('link', { name: 'Go to your brains' }).first().click()
      await expect(page).toHaveURL(/\/$/)
      await page.unroute(/\/v1\/brains\/growth(\/(?!events)|\?|$)/)
      await page.goBack()
      await expect(refused).toHaveCount(0)
    })

  for (const how of ['a server that fails', 'no network'] as const)
    test(`${how} keeps what is on screen`, async ({ page, context, baseURL }) => {
      const s = await scenario(context, baseURL as string, 'signed-in')
      const on = page.waitForRequest(/\/growth\/events/)
      await page.goto(`${WIKI}?sort=title&peek=audience/retention`)
      await on
      await expect(peek(page).locator('.prose')).toBeVisible()
      const n = await rows(page).count()
      let asked = 0
      await page.route(/\/v1\/brains\/growth(\/(?!events)|\?|$)/, (r) => {
        asked += 1
        return how === 'no network'
          ? r.abort()
          : r.fulfill({
              status: 503,
              json: { error: { code: 'busy', message: 'No.', howToProceed: 'Wait.' } },
            })
      })
      await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'A page' } })
      await expect.poll(() => asked).toBeGreaterThan(1)
      await page.waitForTimeout(300)
      await expect(rows(page)).toHaveCount(n)
      await expect(peek(page).locator('.prose')).toBeVisible()
      // When it answers again it catches up by itself.
      await page.unroute(/\/v1\/brains\/growth(\/(?!events)|\?|$)/)
      await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brain: 'growth', address: 'audience/retention', title: 'Back again' }),
      })
      await expect(row(page, 'audience/retention')).toContainText('Back again', { timeout: 8000 })
    })
})

test.describe('the page looked at', () => {
  test('never the one before while the next one comes; «Open the page» goes to the one it shows', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?area=audience`)
    await row(page, 'audience/retention').click()
    await expect(peek(page).locator('.prose')).toBeVisible()
    const before = (await peek(page).locator('.prose').textContent()) as string
    expect(before.length).toBeGreaterThan(20)
    let go = () => {}
    const held = new Promise<void>((done) => {
      go = done
    })
    await page.route('**/v1/brains/growth/pages/audience/intros', async (r) => {
      await held
      await r.continue()
    })
    await row(page, 'audience/intros').click()
    await expect(peek(page).getByRole('heading', { level: 2 })).toHaveText('Writing intros')
    await expect(peek(page).locator('.prose')).toHaveCount(0)
    await expect(peek(page)).not.toContainText(before.slice(0, 20))
    await expect(peek(page).locator('.lib-links')).toHaveCount(0)
    const open = peek(page).getByRole('link', { name: 'Open the page' })
    await expect(open).toHaveAttribute('href', '/b/growth/pages/audience/intros')
    go()
    await expect(peek(page).locator('.prose')).toContainText('Open with the question.')
    await expect(open).toHaveAttribute('href', '/b/growth/pages/audience/intros')
    await open.click()
    await expect(page.getByRole('heading', { level: 1, name: 'Writing intros' })).toBeVisible()
  })

  test('the pages it leads to and those that lead to it are each under their name', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?area=product&peek=product/pricing`)
    await expect(peek(page).locator('.prose')).toBeVisible()
    const links = await page.evaluate(
      async () => (await (await fetch('/v1/brains/growth/pages/product/pricing')).json()).links,
    )
    const names = (x: { title: string | null; address: string }[]) =>
      [...new Set(x.map((l) => l.title ?? l.address))].sort()
    expect(names(links.out)).not.toEqual(names(links.in))
    for (const [title, want] of [
      [/^From this page/, links.out],
      [/^To this page/, links.in],
    ] as const) {
      const part = peek(page)
        .locator('.lib-links')
        .filter({ has: page.getByRole('heading', { name: title }) })
      await expect(part).toBeVisible()
      expect([...new Set(await part.getByRole('link').allTextContents())].sort()).toEqual(names(want))
    }
  })

  test('one that was replaced says by which, and a retired one that it is', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title&peek=audience/old-intros`)
    const note = peek(page).getByRole('note')
    await expect(note).toContainText('Superseded: read the page that replaces it, audience/intros.')
    await expect(note.getByRole('link')).toHaveAttribute('href', '/b/growth/pages/audience/intros')
    await row(page, 'legal/consent-2024').click()
    await expect(note).toContainText('Retired: kept for its history only.')
    await row(page, 'audience/intros').click()
    await expect(peek(page).locator('.prose')).toBeVisible()
    await expect(note).toHaveCount(0)
  })

  test('closing it takes back the step that opened it; an area closes it, an order keeps it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await row(page, 'audience/retention').click()
    await expect(page).toHaveURL(/peek=audience/)
    const n = await page.evaluate(() => history.length)
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/\?sort=title$/)
    expect(await page.evaluate(() => history.length)).toBe(n)
    // The step is behind: forward leads to it again.
    await page.goForward()
    await expect(page).toHaveURL(/peek=audience/)
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Retention' })).toBeVisible()
    await page.getByLabel('Order').selectOption('-in')
    await expect(page).toHaveURL(/sort=-in&peek=audience/)
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Retention' })).toBeVisible()
    await page
      .getByRole('navigation', { name: 'Areas' })
      .getByRole('button', { name: /^Product/ })
      .click()
    await expect(page).toHaveURL(/area=product/)
    await expect(peek(page)).toHaveCount(0)
    expect(page.url()).not.toContain('peek')
  })
})

test('«Pages with no area» lists those, and «Remove the filters» takes the tag off too', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brain: 'growth', address: 'people/ana', to: 'alone' }),
  })
  await page.goto(`${WIKI}?sort=title`)
  await expect(rows(page).first()).toBeVisible()
  const all = await rows(page).count()
  await page
    .getByRole('navigation', { name: 'Areas' })
    .getByRole('button', { name: /with no area/ })
    .click()
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toHaveAttribute('data-address', 'alone')
  await page.goto(`${WIKI}?tag=metric&type=agent&status=stale&area=product&sort=title`)
  await page.getByRole('button', { name: 'Remove the filters' }).click()
  await expect(page).toHaveURL(/\?sort=title$/)
  await expect(rows(page)).toHaveCount(all)
})

test('a link pressed just after Escape is followed, and a list come back to is read again', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await page.goto(`${WIKI}?sort=title`)
  await row(page, 'audience/retention').click()
  await expect(peek(page)).toBeVisible()
  await page.evaluate(() => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    ;(document.querySelector('.lib-back') as HTMLElement).click()
  })
  await expect(page.getByRole('list', { name: 'By area' })).toBeVisible()
  await page.waitForTimeout(150)
  await expect(page).toHaveURL(/\/wiki$/)
  // Two types one after the other, before the first is drawn for long; then the first one again, once a page of it changed.
  await page.goto(`${WIKI}?sort=title`)
  await expect(rows(page).first()).toBeVisible()
  await page.evaluate(async () => {
    const press = (n: number) => (document.querySelectorAll('#lib-chips button')[n] as HTMLElement).click()
    press(0)
    await new Promise((done) => setTimeout(done, 0))
    press(1)
  })
  await expect(page.locator('#lib-chips [aria-pressed="true"]')).toHaveCount(1)
  await expect(page.locator('.lib-list')).not.toHaveAttribute('data-stale')
  await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brain: 'growth', address: 'audience/retention', title: 'Changed meanwhile' }),
  })
  await page.goBack()
  await expect(row(page, 'audience/retention')).toContainText('Changed meanwhile')
})

test('a list come back to that cannot be read again is asked for once more by itself', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  const on = page.waitForRequest(/\/growth\/events/)
  await page.goto(`${WIKI}?sort=title`)
  await on
  await expect(rows(page).first()).toBeVisible()
  await chip(page, /^Topics?/).click()
  await expect(page).toHaveURL(/type=topic/)
  await expect(page.locator('.lib-list')).not.toHaveAttribute('data-stale')
  await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brain: 'growth', address: 'people/ana', title: 'Changed meanwhile' }),
  })
  let failed = 0
  await page.route('**/v1/brains/growth/wiki/pages?*', (r) => {
    failed += 1
    return failed === 1
      ? r.fulfill({ status: 503, json: { error: { code: 'busy', message: 'No.', howToProceed: 'Wait.' } } })
      : r.continue()
  })
  await page.goBack()
  await expect.poll(() => failed).toBeGreaterThan(0)
  await expect(row(page, 'people/ana')).toContainText('Changed meanwhile', { timeout: 6000 })
})

test('what is done just after Escape is done over the list, and not lost', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(`${WIKI}?sort=title`)
  await row(page, 'audience/retention').click()
  await expect(peek(page)).toBeVisible()
  await page.evaluate(() => {
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    ;(document.querySelector('#lib-chips button') as HTMLElement).click()
  })
  await expect(page).toHaveURL(/\?type=\w+&sort=title$/)
  await page.waitForTimeout(150)
  await expect(page).toHaveURL(/\?type=\w+&sort=title$/)
  await expect(peek(page)).toHaveCount(0)
})

test('the keyboard stays on what it is on: a row that changes place, a filter that goes with no page left', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(`${WIKI}?sort=title`)
  // The last by title is not the last by links: the row moves under the keyboard, as when somebody writes in the wiki.
  const last = rows(page).last()
  await expect(last).toBeVisible()
  const address = (await last.getAttribute('data-address')) as string
  await page.evaluate((a) => {
    const order = document.querySelector('.lib-sort select') as HTMLSelectElement
    order.value = '-updatedAt'
    order.dispatchEvent(new Event('change', { bubbles: true }))
    ;(document.querySelector(`[data-address="${a}"]`) as HTMLElement).focus()
  }, address)
  await expect(page).toHaveURL(/updatedAt/)
  await expect(rows(page).last()).not.toHaveAttribute('data-address', address)
  await expect(row(page, address)).toBeFocused()
  // A type no page of these words has.
  await page.goto(`${WIKI}?q=zzz&type=guide`)
  const on = page.locator('#lib-chips [aria-pressed="true"]')
  await on.focus()
  await page.keyboard.press('Enter')
  await expect(on).toHaveCount(0)
  await expect(page.locator('.lib-filters :focus')).toHaveCount(1)
  // An area with none keeps its place in the column, marked.
  await page.goto(`${WIKI}?q=zzz&area=audience`)
  await expect(page.locator('.lib-areas-nav [aria-current]')).toHaveText(/^Audience/)
})

test('a page looked at that is moved meanwhile is read again, and the arrows still read only where they rest', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  const on = page.waitForRequest(/\/v1\/brains\/growth\/events/)
  await page.goto(`${WIKI}?sort=title`)
  await on
  await row(page, 'audience/retention').click()
  await expect(peek(page).locator('.prose')).toBeVisible()
  await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      brain: 'growth',
      address: 'audience/retention',
      to: 'audience/a-moved',
      title: 'AA moved',
      body: 'After the move.',
    }),
  })
  await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'Retention' } })
  await expect(peek(page).locator('.prose')).toHaveText('After the move.')
  await expect(peek(page).getByRole('heading', { level: 2 }).first()).toHaveText('AA moved')
  let reads = 0
  page.on('request', (r) => {
    if (/\/v1\/brains\/growth\/pages\//.test(r.url())) reads += 1
  })
  await rows(page).first().focus()
  // In the page itself, so that a slow machine does not make them rest.
  await page.evaluate(async () => {
    for (let i = 0; i < 5; i++) {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      )
      await new Promise((done) => setTimeout(done, 45))
    }
  })
  await expect(rows(page).nth(5)).toHaveAttribute('aria-current', 'true')
  await expect(peek(page).locator('.prose')).toBeVisible()
  await page.waitForTimeout(250)
  expect(reads).toBeLessThanOrEqual(2)
})

test('a wiki of thousands follows its rows soon, and counts over the whole of it far less often', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 5000 })
  const asked: string[] = []
  page.on('request', (r) => {
    if (/\/growth\/wiki(\/pages\?|\?)/.test(r.url()))
      asked.push(/facets=1|areas=/.test(r.url()) ? 'counts' : 'rows')
  })
  const on = page.waitForRequest(/\/v1\/brains\/growth\/events/)
  await page.goto(`${WIKI}?sort=title`)
  await on
  await expect(rows(page).first()).toBeVisible()
  const address = (await rows(page).first().getAttribute('data-address')) as string
  const chips = await page.locator('#lib-chips button').count()
  const change = async (title: string) => {
    await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brain: 'growth', address, title }),
    })
    await s.emit('growth', 'wiki.changed', { target: { id: 'x', label: 'A page' } })
  }
  await change('0 first by hand')
  await expect(row(page, address)).toContainText('0 first by hand')
  asked.length = 0
  await change('0 second by hand')
  await expect(row(page, address)).toContainText('0 second by hand', { timeout: 9000 })
  expect(asked).toEqual(['rows'])
  // What was counted stays on screen meanwhile.
  await expect(page.locator('#lib-chips button')).toHaveCount(chips)
})

test.describe('any size (C6)', () => {
  const LONG = `Reglament de règim intern ${'de la comissió nacional de salut i seguretat '.repeat(5)}`.trim()
  const WIDTHS = [320, 390, 768, 1024, 1280, 1920]
  // Words drawn outside a box that hides what does not fit, with no way to the whole: no title on hover, no link to it.
  const cut = (page: Page) =>
    page.evaluate(() => {
      const bad: string[] = []
      const words = document.createTreeWalker(document.querySelector('main') as Element, NodeFilter.SHOW_TEXT)
      for (let n = words.nextNode(); n; n = words.nextNode()) {
        const el = n.parentElement as HTMLElement
        if (!n.textContent?.trim() || el.closest('.sr-only, option')) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        for (let box: HTMLElement | null = el; box && box.id !== 'main'; box = box.parentElement) {
          const cs = getComputedStyle(box)
          if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
          const b = box.getBoundingClientRect()
          // Said to a screen reader only.
          if (b.width <= 1) break
          const x = !/auto|scroll/.test(cs.overflowX)
          const y = !/auto|scroll/.test(cs.overflowY)
          const over = [...range.getClientRects()].some(
            (r) =>
              r.width > 0 &&
              ((x && (r.right > b.right + 2 || r.left < b.left - 2)) ||
                (y && (r.bottom > b.bottom + 2 || r.top < b.top - 2))),
          )
          if (!over) continue
          const said = cs.webkitLineClamp !== 'none' || cs.textOverflow === 'ellipsis'
          if (
            !said ||
            !(el.closest('[title]') || el.closest('a[href]') || el.closest('li')?.querySelector('a[href]'))
          )
            bad.push(`${box.tagName}.${box.className}: ${n.textContent.slice(0, 40)}`)
          break
        }
      }
      return [...new Set(bad)]
    })

  test('a wiki with no page says how they come, and offers the first', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { map: 'empty' })
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(WIKI)
      await expect(page.getByRole('heading', { name: 'This wiki has no pages yet' })).toBeVisible()
      await expect(page.getByRole('main').getByRole('link', { name: 'New page' })).toHaveCount(1)
      await noSideScroll(page)
    }
  })

  test('a wiki of one page shows the page, and no areas of nothing', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await wikiOf(page, [item('cuaderno', 'Cuaderno', { summary: 'Lo que voy apuntando.' })])
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(WIKI)
      await expect(page.locator('.lib-says')).toContainText('1 page.')
      await expect(
        page.getByRole('region', { name: 'Pages' }).getByRole('link', { name: 'Cuaderno' }),
      ).toBeVisible()
      await expect(page.getByRole('list', { name: 'By area' })).toHaveCount(0)
      await noSideScroll(page)
    }
  })

  test('a wiki of one area goes by its pages, under the name of the area', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await wikiOf(
      page,
      Array.from({ length: 8 }, (_, i) => item(`lleis/llei-${i}`, `Llei ${i}`)),
      37,
    )
    await page.goto(WIKI)
    const some = page.getByRole('region', { name: 'Lleis' })
    await expect(some.getByRole('listitem')).toHaveCount(8)
    await some.getByRole('link', { name: 'See all 37 pages' }).click()
    await expect(page).toHaveURL(/\?sort=title$/)
    await expect(rows(page)).toHaveCount(8)
  })

  for (const [name, view] of [
    ['the front page', ''],
    ['the list', '?sort=title'],
    ['a page looked at', '?sort=title&peek=audience/retention'],
  ] as const)
    test(`very long titles, ${name}: whole or a way to the whole, and no side scroll from 320 to 1920`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.slow()
      await scenario(context, baseURL as string, 'signed-in')
      await wikiOf(page, [
        item('normativa', LONG),
        ...Array.from({ length: 30 }, (_, i) =>
          item(`normativa/${'article-llarg-'.repeat(8)}${i}`, `${i} ${LONG}`, { summary: LONG, in: i }),
        ),
        item('audience/retention', `Retention ${'Donaudampfschifffahrtsgesellschaft'.repeat(4)}`),
        item('audience/intros', 'Intros'),
      ])
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 })
        await page.goto(WIKI + view)
        await expect(page.locator(view ? '.lib-panes' : '.lib-contents li').first()).toBeVisible()
        if (view.includes('peek')) await expect(peek(page).locator('.prose')).toBeVisible()
        await expect(page.locator('main [data-state="loading"]')).toHaveCount(0)
        await noSideScroll(page)
        expect(await cut(page), `at ${width}`).toEqual([])
      }
    })

  test('thousands of pages: some of the areas, a list that goes on, and no side scroll', async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow()
    await scenario(context, baseURL as string, 'signed-in', { map: 'much-data' }, { seeded: 5000 })
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(WIKI)
      await expect(page.getByRole('list', { name: 'By area' }).getByRole('listitem').first()).toBeVisible()
      await noSideScroll(page)
      expect(await cut(page), `at ${width}`).toEqual([])
    }
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page)).toHaveCount(50)
    await page.getByRole('button', { name: 'Show more' }).click()
    await expect(rows(page)).toHaveCount(100)
    // The arrows go on past the last one of a part.
    await rows(page).nth(99).focus()
    await page.keyboard.press('ArrowDown')
    await expect(rows(page).nth(100)).toBeFocused()
  })

  test('what a title hides is never written: a letter with no drawing is said, and HTML is text', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const bad = '<img src=x onerror=window.__pwned=1> a\u202Egnp.exe\u200B'
    await wikiOf(page, [
      item('audience/retention', bad, { summary: bad }),
      item('audience/intros', 'Intros'),
      item('audience', bad),
      item('people/ana', 'Ana'),
      item('people/bob', 'Bob'),
    ])
    for (const view of ['', '?view=list', '?sort=title', '?sort=title&peek=audience/retention']) {
      await page.goto(WIKI + view)
      await expect(page.locator('.lib-contents li, .lib-areas tbody tr, .lib-row').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      const main = page.getByRole('main')
      expect(await main.innerHTML()).not.toMatch(/[\u200B\u202E]/)
      await expect(main.locator('img')).toHaveCount(0)
    }
    expect(await page.evaluate(() => '__pwned' in window)).toBe(false)
  })
})

test.describe('its states', () => {
  test('nothing found: it says what was looked for, and the ways on', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(WIKI)
    await box(page).fill('no such page')
    await expect(list(page)).toContainText(
      'No page has «no such page» in its title, its address or its summary.',
    )
    await expect(box(page)).toBeFocused()
    await list(page).getByRole('button', { name: 'Look inside the text of the pages' }).click()
    const search = page.getByRole('dialog', { name: 'Search' })
    await expect(search.getByLabel('Search for')).toHaveValue('no such page')
    await page.keyboard.press('Escape')
    await list(page).getByRole('button', { name: 'Clear filters' }).click()
    await expect(page.getByRole('list', { name: 'By area' })).toBeVisible()
    await expect(box(page)).toHaveValue('')
    // With filters on, they are what to take off: the words stay.
    await page.goto(`${WIKI}?q=intros&type=decision&area=people`)
    await list(page).getByRole('button', { name: 'Remove the filters' }).click()
    await expect(page).toHaveURL(/\?q=intros$/)
    await expect(rows(page).first()).toContainText(/intros/i)
  })

  test('a list that fails says so and is asked again; the filters stay', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in', { pages: 'error' })
    await page.goto(`${WIKI}?q=intros`)
    const alert = list(page).getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(box(page)).toHaveValue('intros')
    await s.state('pages', 'normal')
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(rows(page).first()).toContainText(/intros/i)
  })

  test('a page removed while its list was read says so in the preview; the list stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?area=audience`)
    await page.route('**/v1/brains/growth/pages/audience/intros', (r) =>
      r.fulfill({
        status: 404,
        json: { error: { code: 'not_found', message: 'No page there.', next: 'Look for it.' } },
      }),
    )
    await row(page, 'audience/intros').click()
    await expect(peek(page).getByRole('heading', { name: 'This page is no longer here' })).toBeVisible()
    await page.keyboard.press('ArrowUp')
    await expect(peek(page).locator('.prose')).toBeVisible()
  })

  test('with no connection what was read stays, a page not read says why, and it recovers', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?area=audience`)
    await expect(rows(page).first()).toBeVisible()
    const n = await rows(page).count()
    await context.setOffline(true)
    await row(page, 'audience/intros').click()
    await expect(peek(page).locator('[data-state="error"], [role="alert"]').first()).toBeVisible()
    await expect(rows(page)).toHaveCount(n)
    await context.setOffline(false)
    await peek(page).getByRole('button', { name: 'Try again' }).click()
    await expect(peek(page).locator('.prose')).toBeVisible()
  })
})

test.describe('a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('on a phone one thing shows at a time: the list, its areas, its filters, the page looked at, and back', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${WIKI}?sort=title`)
    await expect(rows(page).first()).toBeVisible()
    const areas = page.getByRole('navigation', { name: 'Areas' })
    await expect(areas).toBeHidden()
    await page.getByRole('button', { name: 'Choose an area' }).click()
    await expect(areas).toBeVisible()
    await expect(rows(page).first()).toBeHidden()
    await areas.getByRole('button', { name: /^Audience/ }).click()
    await expect(areas).toBeHidden()
    await expect(page).toHaveURL(/area=audience/)
    const filters = page.getByRole('button', { name: /^Filters/ })
    await expect(page.locator('#lib-chips')).toBeHidden()
    await filters.click()
    await chip(page, /^Topics?/).click()
    await expect(filters).toContainText('1')
    await row(page, 'audience/retention').click()
    await expect(peek(page).getByRole('heading', { level: 2, name: 'Retention' })).toBeFocused()
    await expect(rows(page).first()).toBeHidden()
    await noSideScroll(page)
    await peek(page).getByRole('button', { name: 'Back to the list' }).click()
    await expect(row(page, 'audience/retention')).toBeFocused()
    for (const b of await page.locator('main button:visible, main select:visible').all())
      expect((await b.boundingBox())?.height ?? 0, (await b.textContent()) ?? '').toBeGreaterThanOrEqual(44)
  })
})

for (const mode of ['light', 'dark', 'contrast', 'contrast-dark'])
  test(`C7: axe finds nothing in the front page, the list, a page looked at, nothing found and one gone, ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.slow()
    await scenario(context, baseURL as string, 'signed-in', { map: 'much-data' })
    await page.addInitScript(keepMode, mode)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 860 })
      await page.goto(WIKI)
      await expect(page.locator('.lib-linked li, .lib-latest li').first()).toBeVisible()
      await audit(page, `front ${width}`)
      await page.goto(`${WIKI}?view=list`)
      await expect(page.getByRole('table')).toBeVisible()
      await audit(page, `areas as a list ${width}`)
      await page.goto(`${WIKI}?q=in&type=topic`)
      await expect(rows(page).first()).toBeVisible()
      await audit(page, `list ${width}`)
      await page.goto(`${WIKI}?q=in&peek=audience/retention`)
      await expect(peek(page).locator('.prose')).toBeVisible()
      await audit(page, `preview ${width}`)
      await page.goto(`${WIKI}?q=no+such+page`)
      await expect(page.locator('[data-state="filtered-empty"]')).toBeVisible()
      await audit(page, `nothing ${width}`)
      await page.goto(`${WIKI}?sort=title&peek=never/was`)
      await expect(page.locator('[data-state="gone"]')).toBeVisible()
      await audit(page, `gone ${width}`)
    }
  })

test('C7: whatever has the keyboard shows it, in the front page and in the list', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  for (const path of [WIKI, `${WIKI}?sort=title&peek=audience/retention`]) {
    await page.goto(path)
    await expect(page.locator('.lib-linked li, .lib-peek .prose').first()).toBeVisible()
    await page.locator('main h1').focus()
    const seen: string[] = []
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab')
      const on = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement
        if (!el?.closest('main')) return null
        // The ring is on it, or on the frame it fills (the box that finds).
        const ring = [el, el.closest('.lib-find'), el.closest('li')].some((x) => {
          if (!x) return false
          const cs = getComputedStyle(x)
          return (
            (cs.outlineStyle !== 'none' && Number.parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow !== 'none'
          )
        })
        const b = el.getBoundingClientRect()
        return {
          ring,
          seen: b.width > 1 && b.height > 1,
          what: `${el.tagName}.${el.className} ${el.textContent}`,
        }
      })
      if (!on) break
      seen.push(on.what)
      expect(on.ring && on.seen, on.what).toBe(true)
    }
    // The whole screen was gone through, down to what it is for.
    expect(seen.some((x) => (path === WIKI ? /See the log/ : /lib-row/).test(x))).toBe(true)
  }
})

test('C8: the addresses of before open what they opened', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  const all = async (q: string) => {
    await page.goto(WIKI + q)
    await expect(rows(page).first()).toBeVisible()
    return rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-address')))
  }
  expect(await all('?type=decision')).toEqual([
    'product/pricing',
    'legal/consent-2024',
    'product/monthly-only',
  ])
  expect(await all('?status=stale')).toEqual(['guides/weekly-review'])
  expect(await all('?q=viewers')).toContain('audience/retention')
  expect(await all('?tag=metric')).toContain('audience/retention')
  for (const a of await all('?area=audience')) expect(a).toMatch(/^audience/)
  expect(await all('?area=audience/intros')).toEqual(['audience/intros'])
  expect(await all('?type=decision&status=superseded')).toEqual(['product/monthly-only'])
  // What means nothing filters nothing.
  await page.goto(`${WIKI}?type=nonsense`)
  await expect(page.getByRole('list', { name: 'By area' })).toBeVisible()
  for (const [path, h1] of [
    [`${WIKI}/graph`, 'Graph'],
    [`${WIKI}/graph?view=list`, 'Graph'],
    [`${WIKI}/decisions`, 'Decisions'],
    [`${WIKI}/log`, 'Log'],
    [`${WIKI}/new`, 'New page'],
    ['/b/growth/pages/audience/retention', 'Retention'],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeAttached()
  }
})
