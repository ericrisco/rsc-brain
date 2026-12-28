// Spec B6 «Overview de un cerebro» and CA19 (T015, PR18): a brain at a glance — purpose, numbers,
// today's sessions with their summary, what waits for review, health — and, for a new brain, the three
// first steps, each marked by itself when it happens (an agent's first entry arrives by the live feed,
// without reloading). Importing a folder is the third (B7 PR32, test/browser/import.spec.ts).
import { expect, noSideScroll, scenario, test } from './fixture.ts'

test.describe('a new brain', () => {
  test("CA19: three first steps; the agent's first entry marks the first two without reloading", async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Onboarding')
    await dialog.getByRole('button', { name: 'Create brain' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Onboarding' })).toBeVisible()
    const steps = page.getByRole('region', { name: 'First steps' })
    const items = steps.getByRole('listitem')
    await expect(items).toHaveCount(3)
    await expect(items.nth(0)).toContainText('Connect your agent')
    // A screen reader hears each step with its number.
    await expect(steps.getByRole('heading', { level: 3, name: '1. Connect your agent' })).toBeVisible()
    await expect(items.nth(0)).toContainText('To do')
    // Step 1 says what marks it.
    await expect(items.nth(0)).toContainText('when your agent opens a session, searches, reads or saves')
    await expect(items.nth(1)).toContainText('first entry')
    await expect(items.nth(1)).toContainText('To do')
    await expect(items.nth(2)).toContainText('Import a documentation folder')
    await expect(items.nth(2).getByRole('link', { name: 'Import a folder' })).toBeVisible()
    await expect(steps).not.toContainText('Not available yet')
    // The first step leads to «Connect your agent» for this brain, and back.
    await items.nth(0).getByRole('link', { name: 'Connect your agent' }).click()
    await expect(page).toHaveURL(/\/connect\?brain=onboarding$/)
    await expect(page.getByRole('main')).toContainText('Onboarding')
    await page.goBack()
    await expect(items.nth(0)).toContainText('To do')
    // The agent writes; the page hears it.
    const url = page.url()
    await s.emit('onboarding')
    await expect(items.nth(0)).toContainText('Done', { timeout: 5_000 })
    await expect(items.nth(1)).toContainText('Done')
    // The brain has an entry now: an import can no longer be taken, and the step says why.
    await expect(items.nth(2)).toContainText('only into an empty brain')
    expect(page.url()).toBe(url)
    await expect(page.getByText('1 entry', { exact: false }).first()).toBeVisible()
  })
})

test.describe('a brain at work', () => {
  test("numbers, today's sessions with their summary, what waits and its health", async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
    await expect(page.getByText('What we learn about audience, retention and intros.')).toBeVisible()
    const numbers = page.getByRole('region', { name: 'In numbers' })
    await expect(numbers).toContainText('300')
    await expect(numbers).toContainText('1,284')
    await expect(numbers).toContainText('37')
    // No first steps once the brain works.
    await expect(page.getByRole('region', { name: 'First steps' })).toHaveCount(0)
    // The charts: each says what it draws, reads point by point, and turns into a table.
    const use = page.getByRole('region', { name: 'Use', exact: true })
    await expect(use.getByRole('region', { name: /queries in the last 7 days/ })).toBeVisible()
    await use.getByRole('button', { name: 'Use: as a table' }).click()
    await expect(use.getByRole('row')).toHaveCount(8)
    await expect(page.getByRole('region', { name: 'Who uses it' }).getByRole('listitem')).toHaveCount(3)
    await expect(page.getByRole('region', { name: 'Who uses it' })).toContainText('an API client')
    await expect(page.getByRole('main')).not.toContainText('curl/')
    const map = page.getByRole('list', { name: 'Map of the wiki' })
    await expect(map.getByRole('link', { name: /^Audience ?: 120 pages, 100% up to date$/ })).toHaveAttribute(
      'href',
      '/b/growth/pages/audience',
    )
    await expect(map.getByRole('link', { name: /^product ?:/ })).toHaveAttribute(
      'href',
      '/b/growth/wiki?area=product',
    )
    const today = page.getByRole('region', { name: "Today's sessions" })
    await expect(today.getByRole('listitem')).toHaveCount(3)
    await expect(today).toContainText('Review the intros of October')
    await expect(today).toContainText('Claude Code')
    await expect(today).toContainText('Short intros keep viewers past 30 seconds')
    await expect(today).toContainText('open')
    // A program that gave no purpose goes by what it wrote, and is said in words, never as a raw user agent.
    const third = today.getByRole('listitem').nth(2)
    await expect(third).toContainText('Read the numbers of October')
    await expect(third).toContainText('an API client')
    await expect(today).not.toContainText('curl/')
    await expect(today).not.toContainText('Session without a purpose')
    const waiting = page.getByRole('region', { name: 'Proposals waiting for approval' })
    await expect(waiting.getByRole('listitem')).toHaveCount(3)
    await expect(waiting).toContainText('Intros: keep them under 10 seconds')
    await expect(waiting).toContainText('old')
    const health = page.getByRole('region', { name: 'Health' })
    await expect(health).toContainText('3 broken links')
    await expect(health).toContainText('4 orphan pages')
    await expect(health.getByRole('link', { name: /broken links/ })).toHaveAttribute(
      'href',
      '/b/growth/health#health-broken',
    )
  })

  test('it keeps up with an agent that writes faster than the server answers', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    // Each answer takes 700 ms and says which one it is, in the number of entries.
    let asked = 0
    await page.route('**/v1/brains/growth/overview*', async (r) => {
      const mine = ++asked
      const res = await r.fetch()
      const body = await res.json()
      await new Promise((go) => setTimeout(go, 700))
      await r.fulfill({ response: res, json: { ...body, stats: { ...body.stats, entries: 5000 + mine } } })
    })
    await page.goto('/b/growth')
    const numbers = page.getByRole('region', { name: 'In numbers' })
    await expect(numbers).toContainText('5,001')
    const writes = setInterval(() => void s.emit('growth').catch(() => {}), 400)
    try {
      const seen = new Set<string>()
      await expect
        .poll(async () => seen.add(/5,0\d\d/.exec((await numbers.textContent()) ?? '')?.[0] ?? '').size, {
          timeout: 10_000,
          intervals: [100],
        })
        .toBeGreaterThan(5)
      expect(seen).not.toContain('')
    } finally {
      clearInterval(writes)
    }
    // Quiet again, it ends in the last one asked for.
    await expect
      .poll(async () =>
        ((await numbers.textContent()) ?? '').includes(`5,0${String(asked).padStart(2, '0')}`),
      )
      .toBe(true)
  })

  test('a period that does not come says so and can be asked again; no figure is a nought meanwhile', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    let broken = true
    await page.route('**/v1/brains/growth/charts?*', (route) =>
      broken ? route.fulfill({ status: 500, json: {} }) : route.fallback(),
    )
    await page.goto('/b/growth')
    const numbers = page.getByRole('region', { name: 'In numbers' })
    await expect(numbers).toContainText('300')
    await expect(numbers).not.toContainText('queries')
    broken = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(numbers).toContainText('queries')
    broken = true
    await page.getByRole('button', { name: '90 days' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    broken = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('region', { name: /queries in the last 90 days/ })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('the arrow keys read the use point by point, and the period goes in the address', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    const chart = page.getByRole('region', { name: /queries in the last 7 days/ })
    await chart.focus()
    await page.keyboard.press('End')
    await expect(
      page.getByRole('status').filter({ hasText: /^Thu,? 29 Oct: \d+ reads, \d+ searches/ }),
    ).toHaveCount(1)
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByRole('status').filter({ hasText: /^Wed,? 28 Oct:/ })).toHaveCount(1)
    await page.getByRole('button', { name: '30 days' }).click()
    await expect(page).toHaveURL(/\?days=30$/)
    await expect(page.getByRole('region', { name: /queries in the last 30 days/ })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true')
    // Over a column, its numbers.
    const box = await page.getByRole('region', { name: /queries in the last 30 days/ }).boundingBox()
    if (!box) throw new Error('no chart')
    await page.mouse.move(box.x + box.width - 20, box.y + 80)
    await expect(page.locator('.chart-tip')).toContainText('Reads')
  })

  test('a quiet day and a healthy wiki say so', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/legal-archive')
    await expect(page.getByRole('heading', { level: 1, name: 'Legal archive' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Health' })).toContainText('Nothing to fix')
    // What is empty takes no room.
    await expect(page.getByRole('region', { name: 'Proposals waiting for approval' })).toHaveCount(0)
  })

  for (const width of [320, 768, 1024, 1440, 2560])
    test(`at ${width} px every figure keeps its words inside its card, and what waits has its own row`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await scenario(context, baseURL as string, 'signed-in')
      await page.goto('/b/growth')
      await expect(page.locator('.kpi-n').nth(4)).toBeVisible()
      const out = await page.locator('.kpi').evaluateAll((cards) =>
        cards.flatMap((card) => {
          const edge = card.getBoundingClientRect().right
          return [...card.querySelectorAll('span, strong, svg')]
            .filter((x) => x.getBoundingClientRect().right > edge)
            .map((x) => x.textContent)
        }),
      )
      expect(out).toEqual([])
      const waiting = page.locator('.kpis').first()
      await expect(waiting.locator('.kpi')).toHaveCount(2)
      await expect(waiting).toContainText('conflicts')
    })

  test('at 320 px nothing scrolls sideways', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { overview: 'much-data' })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/b/growth')
    await expect(page.getByRole('region', { name: "Today's sessions" }).getByRole('listitem')).toHaveCount(20)
    await noSideScroll(page)
  })
})

test.describe('states', () => {
  test('loading keeps the shape, then the overview', async ({ page, context, baseURL }) => {
    const s = await scenario(context, baseURL as string, 'signed-in', { overview: 'loading' })
    await page.goto('/b/growth')
    await expect(page.locator('[data-state="loading"]').first()).toBeVisible()
    await expect(page.getByRole('region', { name: 'In numbers' })).toBeVisible({ timeout: 10_000 })
    await s.state('overview', 'normal')
  })

  test('an error says what happened, and "try again" recovers', async ({ page, context, baseURL }) => {
    const s = await scenario(context, baseURL as string, 'signed-in', { overview: 'error' })
    await page.goto('/b/growth')
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Something went wrong on the server')
    await s.state('overview', 'normal')
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('region', { name: 'In numbers' })).toBeVisible()
  })

  test('offline keeps what is on screen', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    await expect(page.getByRole('region', { name: 'In numbers' })).toBeVisible()
    await context.setOffline(true)
    await expect(page.getByText('You are offline.')).toBeVisible()
    await expect(page.getByRole('region', { name: 'In numbers' })).toBeVisible()
    await context.setOffline(false)
  })
})
