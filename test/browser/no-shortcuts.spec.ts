// Spec own-email-and-address, D17 and D18: the web has no keyboard shortcuts, and names none. Everything is done with the
// controls on the screen, which Tab, Enter, Escape and the arrows reach.
import type { Page } from '@playwright/test'
import { expect, openSearch, scenario, tabTo, test } from './fixture.ts'
import { ROWS } from './screens.ts'

// Every letter, alone and after "g"; what the others were made of ("?", "/"), and the zoom of the graph.
const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('')
const KEYS = [...LETTERS, ...LETTERS.flatMap((c) => ['g', c]), ...'?/+-=0'.split('')]
// With another key held too: Shift and Alt are what is left of them, and Ctrl and Command are tried with K.
const HELD = LETTERS.flatMap((c) => [`Shift+${c.toUpperCase()}`, `Alt+${c}`])
// Every screen of the map (screens.ts), so one that is made later comes in by itself, and those the map has not.
const SCREENS = [
  ...new Map(
    [
      ...ROWS,
      ...[
        '/b/growth/wiki/graph',
        '/b/growth/wiki/log/chg_many_000',
        '/b/growth/proposals/prp_growth1?queue=1',
      ].map((path) => ({ path, preset: undefined })),
    ].map((r) => [r.path, r.preset] as const),
  ),
]
const now = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement
    return {
      at: location.href,
      dialogs: document.querySelectorAll('dialog[open]').length,
      focus: `${a?.tagName}#${a?.id}.${a?.className}`,
      ticked: document.querySelectorAll('main input:checked').length,
      graph: document.querySelector('canvas.graph-canvas')?.getAttribute('data-scale') ?? null,
    }
  })

// The graph, drawn and still: what moves on its own is not what a key does.
async function still(page: Page) {
  const canvas = page.locator('canvas.graph-canvas')
  await expect(canvas).toHaveAttribute('data-scale', /\d/)
  let last = ''
  await expect
    .poll(
      async () => {
        const was = last
        last = String(await canvas.getAttribute('data-scale'))
        return was === last
      },
      { intervals: [400] },
    )
    .toBe(true)
}

async function nothingHappens(page: Page, at = 'main h1') {
  // Out of any field: the title of the screen has the keyboard, or what is asked.
  await page
    .locator(at)
    .first()
    .evaluate((el) => {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
      ;(el as HTMLElement).focus()
    })
  const before = await now(page)
  for (const k of [...KEYS, ...HELD]) await page.keyboard.press(k)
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

test('the map has the screens that had none of this looked at', () => {
  const paths = SCREENS.map(([path]) => path)
  for (const p of ['/connect', '/admin/limits', '/admin/branding', '/people', '/b/growth/wiki/graph'])
    expect(paths).toContain(p)
  expect(paths.length).toBeGreaterThan(45)
})

for (const [path, preset] of SCREENS)
  test(`D17: no key does anything out of a field: ${path}`, async ({ page, context, baseURL }) => {
    await scenario(
      context,
      baseURL as string,
      preset ?? 'signed-in',
      { changes: 'much-data' },
      { queue: true },
    )
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
    await expect(page.locator('main [data-state="loading"]')).toHaveCount(0)
    if (path.endsWith('/graph')) await still(page)
    // Beside the list, a panel that is open has the keyboard, and holds it.
    await nothingHappens(page, path.includes('/people?') ? 'dialog[open] h2' : undefined)
  })

test('D17: nor with the keyboard on the graph: its size stays', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth/wiki/graph')
  const canvas = page.locator('canvas.graph-canvas')
  await still(page)
  const last = String(await canvas.getAttribute('data-scale'))
  await nothingHappens(page, 'canvas.graph-canvas')
  expect(await canvas.getAttribute('data-scale')).toBe(last)
  // The buttons do: this can tell.
  await page.locator('.graph-tools').getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(canvas).not.toHaveAttribute('data-scale', last)
})

test('D17: letters typed while looking for something are text, and nothing else', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await openSearch(page)
  const field = page.getByLabel('Search for')
  await expect(field).toBeFocused()
  await page.keyboard.type('g h ? / a r')
  await expect(field).toHaveValue('g h ? / a r')
  await expect(page).toHaveURL(/\/b\/growth$/)
  await page.goto('/b/growth/wiki')
  await page.locator('#lib-q').fill('')
  await page.keyboard.type('g j n +')
  await expect(page.locator('#lib-q')).toHaveValue('g j n +')
  await expect(page).toHaveURL(/\/b\/growth\/wiki/)
})

test('D17: Enter in the comment of a proposal is a new line, never a decision', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  let sent = 0
  page.on('request', (r) => {
    if (/\/(approve|return)$/.test(r.url())) sent += 1
  })
  await page.goto('/b/growth/proposals/prp_growth2')
  const comment = page.getByLabel('Comment for the agent')
  await comment.fill('Not sure yet.')
  await comment.press('Enter')
  await page.keyboard.type('a r')
  await expect(comment).toHaveValue('Not sure yet.\na r')
  await page.waitForTimeout(200)
  expect(sent).toBe(0)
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
