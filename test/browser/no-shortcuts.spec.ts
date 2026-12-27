// Spec own-email-and-address, D17 and D18: the web has no keyboard shortcuts, and names none. Everything is done with the
// controls on the screen, which Tab, Enter, Escape and the arrows reach.
import type { Page } from '@playwright/test'
import { expect, openSearch, scenario, tabTo, test } from './fixture.ts'
import { ROWS } from './screens.ts'

// What the shortcuts were made of: their letters, "g" then a letter, "?", "/", and the zoom of the graph.
const KEYS = 'ghgogwgggdglgjgmgpgrgqneardjkv?/+-0'.split('')
const SCREENS = [
  '/',
  '/people',
  '/profile',
  '/review',
  '/b/growth',
  '/b/growth/members',
  '/b/growth/journal',
  '/b/growth/wiki',
  '/b/growth/wiki/graph',
  '/b/growth/wiki/log',
  '/b/growth/wiki/log/chg_many_000',
  '/b/growth/pages/audience/retention',
  '/b/growth/proposals/prp_growth1',
  '/b/growth/proposals/prp_growth1?queue=1',
]
const now = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement
    return {
      at: location.href,
      dialogs: document.querySelectorAll('dialog[open]').length,
      focus: `${a?.tagName}#${a?.id}.${a?.className}`,
      ticked: document.querySelectorAll('main input:checked').length,
      graph: document.querySelector('canvas.graph-canvas')?.getAttribute('data-view') ?? null,
    }
  })

async function nothingHappens(page: Page) {
  // Out of any field: the title of the screen has the keyboard.
  await page
    .locator('main h1')
    .first()
    .evaluate((el) => {
      el.setAttribute('tabindex', '-1')
      ;(el as HTMLElement).focus()
    })
  const before = await now(page)
  for (const k of KEYS) await page.keyboard.press(k)
  await page.keyboard.press('Control+k')
  // The real ⌘K stays with the browser on a Mac: the page gets the event it would get.
  await page.evaluate(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }),
    ),
  )
  await page.waitForTimeout(150)
  expect(await now(page)).toEqual(before)
}

for (const path of SCREENS)
  test(`D17: no key does anything out of a field: ${path}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { changes: 'much-data' }, { queue: true })
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
    await expect(page.locator('main [data-state="loading"]')).toHaveCount(0)
    await nothingHappens(page)
  })

test('D17: nor before signing in', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.goto('/sign-in')
  await expect(page.getByLabel('Email')).toBeFocused()
  await nothingHappens(page)
})

const NAMING = [
  ...ROWS,
  // A change with an index, and its words about getting around.
  { name: 'a change of many parts', path: '/b/growth/wiki/log/chg_many_000', preset: undefined },
]
for (const row of NAMING)
  test(`D17: no shortcut is named: ${row.name}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, row.preset ?? 'signed-in', { changes: 'much-data' })
    for (const locale of ['en', 'es']) {
      await page.goto(row.path)
      await page.evaluate((l) => localStorage.setItem('rscb.locale', l), locale)
      await page.reload()
      await expect(page.locator('main h1').first()).toBeVisible()
      const account = page.locator('.rail-foot .account button').first()
      if (await account.isVisible()) await account.click()
      expect(
        await page
          .locator('kbd, [aria-keyshortcuts], [data-shortcut], [accesskey]')
          .evaluateAll((els) => els.map((e) => e.outerHTML.slice(0, 120))),
      ).toEqual([])
      const words = await page.evaluate(() =>
        [
          document.body.innerText ?? '',
          ...[...document.querySelectorAll('[title],[aria-label]')].map(
            (e) => `${e.getAttribute('title')} ${e.getAttribute('aria-label')}`,
          ),
        ].join('\n'),
      )
      expect(words).not.toMatch(/shortcut|atajo|⌘|Ctrl ?\+|\bj (and|y) k\b/i)
    }
  })

for (const width of [1440, 390])
  test(`D18: with the keyboard alone, from any screen to a search and to what it finds: ${width} px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/journal')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const button = page.locator('.rail').getByRole('button', { name: 'Search', exact: true })
    await tabTo(page, button)
    await page.keyboard.press('Enter')
    const d = page.getByRole('dialog', { name: 'Search' })
    await expect(d.getByLabel('Search for')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(d).toBeHidden()
    await expect(button).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.type('retention')
    await page.keyboard.press('Enter')
    await expect(d.getByRole('list', { name: 'Results' })).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(d).toBeHidden()
    await expect(page).not.toHaveURL(/\/journal$/)
  })

test('D18: Tab reaches what each shortcut did', async ({ page, context, baseURL }) => {
  test.setTimeout(60_000)
  await scenario(context, baseURL as string, 'signed-in', { changes: 'much-data' }, { queue: true })
  const at = async (path: string) => {
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
    await expect(page.locator('main [data-state="loading"]')).toHaveCount(0)
  }
  const rail = page.locator('.rail')
  const main = page.locator('main')
  await at('/b/growth')
  await tabTo(page, rail.getByRole('link', { name: /home/i }))
  for (const name of [
    /^Overview/,
    /^To review(?! in all)/,
    /^Pages/,
    /^Graph/,
    /^Decisions/,
    /^Log/,
    /^Journal/,
    /^Members/,
  ])
    await tabTo(page, rail.getByRole('link', { name }).first())
  await tabTo(page, rail.getByRole('link', { name: /^To review in all/ }))
  await tabTo(page, rail.getByRole('link', { name: 'People' }))
  await at('/b/growth/wiki')
  await tabTo(page, main.locator('#lib-q'))
  await at('/b/growth/pages/audience/retention')
  await tabTo(page, main.locator('a[data-view="edit"]'))
  await at('/b/growth/proposals/prp_growth2?queue=1')
  await tabTo(page, main.locator('.queue-bar a').nth(1))
  await tabTo(page, main.getByRole('button', { name: 'Approve all' }))
  await tabTo(page, main.getByRole('button', { name: 'Return', exact: true }))
  await at('/b/growth/wiki/log/chg_many_000')
  await tabTo(page, main.locator('.part-index a').nth(1))
  await page.keyboard.press('Enter')
  await expect(main.locator('[data-part-toggle="1"]')).toBeFocused()
  await tabTo(page, main.locator('[data-part="1"] .part-seen input'))
  await tabTo(page, main.getByRole('button', { name: 'Undo…' }), 400)
  await at('/b/growth/wiki/graph')
  for (const name of ['Fit', 'Zoom in', 'Zoom out']) {
    const b = page.locator('.graph-tools').getByRole('button', { name, exact: true })
    await expect(b).toBeVisible()
    await tabTo(page, b)
  }
})

test('the search opens from its button, inside a brain or out of one', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  for (const path of ['/', '/b/growth']) {
    await page.goto(path)
    await openSearch(page)
    await expect(page.getByLabel('Search for')).toBeFocused()
  }
})
