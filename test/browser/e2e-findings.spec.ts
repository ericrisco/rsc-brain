// Findings of an end-to-end walk with a 156-page wiki, each held by a test: wikilinks that show a page's title up
// to its colon; the links of a page listing each page once; the review of a proposal rendering and folding what it
// proposes; search as you type, with a hint when meaning search is off; known debates in Health; the first-time
// setup (its count, the key kept on screen until saved, no refused question before the setup is known).
import type { Page } from '@playwright/test'
import { expect, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

const LONG_TITLE = 'AWQ: Activation-aware Weight Quantization for LLM Compression and Acceleration'

// A page of the fixture answered with a body that mentions another page, and that page also linked as related.
async function patchPage(page: Page) {
  await page.route('**/v1/brains/growth/pages/audience/retention*', async (route) => {
    const res = await route.fetch()
    const j = await res.json()
    j.page.body = 'Read [[audience/intros]] first, or [[audience/intros|the intros page]].'
    const to = { address: 'audience/intros', pageId: 'pg_x', title: LONG_TITLE, state: 'ok' }
    j.links.out = [
      { kind: 'mentions', ...to },
      { kind: 'related', ...to },
    ]
    await route.fulfill({ response: res, json: j })
  })
}

test('a wikilink shows the title up to its colon; the full title is on hover; an alias wins', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await patchPage(page)
  await page.goto('/b/growth/pages/audience/retention')
  const prose = page.locator('.prose')
  const short = prose.getByRole('link', { name: 'AWQ', exact: true })
  await expect(short).toHaveAttribute('title', LONG_TITLE)
  await expect(prose.getByRole('link', { name: 'the intros page' })).toBeVisible()
  await expect(prose).not.toContainText('Activation-aware')
})

test('the links of a page list a page once, under its typed kind, not again under Mentions', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await patchPage(page)
  await page.goto('/b/growth/pages/audience/retention')
  const links = page.getByRole('region', { name: 'Links' })
  await expect(links.getByRole('heading', { name: 'Related' })).toBeVisible()
  await expect(links.getByRole('heading', { name: 'Mentions' })).toHaveCount(0)
  await expect(links.getByRole('link', { name: /Activation-aware/ })).toHaveCount(1)
})

test('a proposal shows a new page as it will read, and an edit by its changed lines with the rest folded', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const lines = Array.from({ length: 14 }, (_, i) => `Line ${i + 1} of the page.`)
  await page.route('**/v1/proposals/prp_growth1/review*', async (route) => {
    const res = await route.fetch()
    const j = await res.json()
    const edit = j.ops[0]
    edit.before.body = lines.join('\n')
    edit.after.body = lines.map((l, i) => (i === 6 ? 'A new seventh line.' : l)).join('\n')
    j.ops[1].op.body = 'First paragraph.\n\n- one\n- **two**'
    j.ops[1].after.body = j.ops[1].op.body
    await route.fulfill({ response: res, json: j })
  })
  await page.goto('/b/growth/proposals/prp_growth1')
  const card = page.locator('.op-diff').first()
  const diff = card.locator('.body-diff')
  await expect(diff.getByText('A new seventh line.')).toBeVisible()
  await expect(diff.getByText('Line 1 of the page.')).toHaveCount(0)
  const fold = diff.getByRole('button', { name: /Show \d+ unchanged lines?/ })
  await expect(fold).toHaveCount(2)
  await fold.first().click()
  await expect(diff.getByText('Line 1 of the page.')).toBeVisible()
  await expect(diff.getByRole('button', { name: 'Hide the unchanged lines' })).toBeVisible()
  // What is proposed can be read as the page will look.
  await card.getByText('Read the page as it will look').click()
  await expect(card.locator('.prose')).toContainText('A new seventh line.')
  // A new page is rendered, not shown as raw markdown.
  await expect(page.locator('.op-new .prose li strong')).toHaveText('two')
  await noSideScroll(page)
})

async function reviewWith(page: Page, before: string[], after: string[]) {
  await page.route('**/v1/proposals/prp_growth1/review*', async (route) => {
    const res = await route.fetch()
    const j = await res.json()
    j.ops[0].before.body = before.join('\n')
    j.ops[0].after.body = after.join('\n')
    await route.fulfill({ response: res, json: j })
  })
  await page.goto('/b/growth/proposals/prp_growth1')
  return page.locator('.op-diff').first().locator('.body-diff')
}
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the page.`)

test('folding keeps two lines of context round a change, at the start, the end and in the middle', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const lines = numbered(14)
  // Line 7 of 14: lines 5, 6, 8 and 9 stay; lines 1 to 4 and 10 to 14 are folded.
  let diff = await reviewWith(
    page,
    lines,
    lines.map((l, i) => (i === 6 ? 'Changed.' : l)),
  )
  for (const n of [5, 6, 8, 9]) await expect(diff.getByText(`Line ${n} of the page.`)).toBeVisible()
  for (const n of [1, 4, 10, 14]) await expect(diff.getByText(`Line ${n} of the page.`)).toHaveCount(0)
  await expect(diff.getByRole('button', { name: 'Show 4 unchanged lines' })).toBeVisible()
  await expect(diff.getByRole('button', { name: 'Show 5 unchanged lines' })).toBeVisible()
  // The first line changes: only the end is folded.
  await page.unrouteAll()
  diff = await reviewWith(
    page,
    lines,
    lines.map((l, i) => (i === 0 ? 'Changed.' : l)),
  )
  await expect(diff.getByText('Line 3 of the page.')).toBeVisible()
  await expect(diff.getByText('Line 4 of the page.')).toHaveCount(0)
  await expect(diff.getByRole('button', { name: /Show \d+ unchanged lines/ })).toHaveCount(1)
  // The last line changes: only the start is folded.
  await page.unrouteAll()
  diff = await reviewWith(
    page,
    lines,
    lines.map((l, i) => (i === 13 ? 'Changed.' : l)),
  )
  await expect(diff.getByText('Line 12 of the page.')).toBeVisible()
  await expect(diff.getByText('Line 11 of the page.')).toHaveCount(0)
  await expect(diff.getByRole('button', { name: /Show \d+ unchanged lines/ })).toHaveCount(1)
  // A run that folds would hide a single line (5 lines between two changes) is shown whole: no button for 1 line.
  await page.unrouteAll()
  const seven = numbered(7)
  diff = await reviewWith(
    page,
    seven,
    seven.map((l, i) => (i === 0 || i === 6 ? 'Changed.' : l)),
  )
  await expect(diff.getByText('Line 4 of the page.')).toBeVisible()
  await expect(diff.getByRole('button', { name: /Show \d+ unchanged lines?/ })).toHaveCount(0)
  // One line more, and the two in the middle fold.
  await page.unrouteAll()
  const eight = numbered(8)
  diff = await reviewWith(
    page,
    eight,
    eight.map((l, i) => (i === 0 || i === 7 ? 'Changed.' : l)),
  )
  await expect(diff.getByRole('button', { name: 'Show 2 unchanged lines' })).toBeVisible()
})

test('Enter then the typing pause sends once; the same words typed again after clearing are searched again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
  await page.keyboard.press('Control+k')
  const d = page.getByRole('dialog', { name: 'Search' })
  const asked: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/v1/search')) asked.push(new URL(r.url()).searchParams.get('q') ?? '')
  })
  const field = d.getByLabel('Search for')
  await field.fill('retention')
  await field.press('Enter')
  await expect(d.getByRole('list', { name: 'Results' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(asked).toEqual(['retention'])
  await field.fill('')
  await page.waitForTimeout(300)
  await field.fill('retention')
  await expect.poll(() => asked.length).toBe(2)
})

test('Enter after the typing pause has sent the words does not send them again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
  await page.keyboard.press('Control+k')
  const d = page.getByRole('dialog', { name: 'Search' })
  let asked = 0
  page.on('request', (r) => {
    if (r.url().includes('/v1/search')) asked += 1
  })
  const field = d.getByLabel('Search for')
  await field.fill('retention')
  await expect.poll(() => asked).toBe(1)
  await field.press('Enter')
  await expect(d.getByRole('list', { name: 'Results' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(asked).toBe(1)
  // Pressed once more, it is the person who asks again.
  await field.press('Enter')
  await expect.poll(() => asked).toBe(2)
})

test('the meaning-search hint is hidden when the answer says meaning search is on', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.route('**/v1/search?*', async (route) => {
    const res = await route.fetch()
    const j = await res.json()
    await route.fulfill({ response: res, json: { ...j, meaning: 'on' } })
  })
  await page.goto('/b/growth')
  await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
  await page.keyboard.press('Control+k')
  const d = page.getByRole('dialog', { name: 'Search' })
  await d.getByLabel('Search for').fill('retention')
  await expect(d.getByRole('list', { name: 'Results' }).getByRole('listitem').first()).toBeVisible()
  await expect(d.getByText(/This search used words only/)).toHaveCount(0)
})

test('search runs as you type, with the arrows still moving through the results', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
  await page.keyboard.press('Control+k')
  const d = page.getByRole('dialog', { name: 'Search' })
  const asked: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/v1/search')) asked.push(new URL(r.url()).searchParams.get('q') ?? '')
  })
  await page.clock.install({ time: new Date('2026-11-24T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-11-24T12:01:00Z'))
  const field = d.getByLabel('Search for')
  for (const letter of 'retention') {
    await field.press(letter)
    await page.clock.runFor(20)
  }
  await page.clock.runFor(200)
  await expect(d.getByRole('list', { name: 'Results' }).getByRole('listitem').first()).toBeVisible()
  // One search for the whole word, not one per key.
  expect(asked).toEqual(['retention'])
  await d.getByLabel('Search for').press('ArrowDown')
  await expect(d.locator('a.rt').first()).toBeFocused()
  // The fixture used only words for this query.
  await expect(d.getByText(/This search used words only/)).toBeVisible()
})

test('a curator marks a contradiction as a known debate; it leaves the problems and can be brought back', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth/health#health-conflicts')
  const conflicts = page.getByRole('region', { name: 'Conflicts' })
  await expect(conflicts.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByText('13 things to look at')).toBeVisible()
  await conflicts.getByRole('button', { name: 'Fine as it is: Writing intros' }).click()
  await page
    .getByRole('dialog', { name: 'Fine as it is' })
    .getByRole('button', { name: 'Mark as fine' })
    .click()
  await expect(conflicts.getByRole('listitem')).toHaveCount(1)
  await expect(page.getByText('12 things to look at')).toBeVisible()
  const fine = page.getByRole('region', { name: 'Fine as they are' })
  await fine.getByRole('button', { name: 'Fine as they are' }).click()
  await expect(fine.getByRole('listitem')).toContainText('They disagree on purpose.')
  await fine.getByRole('button', { name: /^Take the mark off: Writing intros/ }).click()
  await expect(page.getByText('13 things to look at')).toBeVisible()
  await expect(fine).toHaveCount(0)
})

async function fillSetup(page: Page) {
  await page.getByLabel('Name of this installation').fill('Acme')
  await page.getByLabel('Your name').fill('Ada')
  await page.getByLabel('Your email').fill('ada@example.test')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
}

test('setup: the lead counts the two steps of the form, and no refused question is sent first', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  const me: number[] = []
  page.on('response', (r) => {
    if (/\/v1\/me$/.test(new URL(r.url()).pathname)) me.push(r.status())
  })
  await page.goto('/')
  await expect(page).toHaveURL(/\/setup$/)
  await expect(page.getByText(/^Two steps, then the installation key/)).toBeVisible()
  await expect(page.getByText('1', { exact: true }).first()).toBeVisible()
  await expect(page.locator('legend .step')).toHaveText(['1', '2'])
  expect(me).toEqual([])
})

test('setup: the installation key stays on screen until it is confirmed as saved', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await page.goto('/setup')
  await fillSetup(page)
  await page.getByRole('button', { name: 'Set up and sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Keep the installation key' })).toBeVisible()
  await expect(page.locator('pre')).toContainText('fixture-installation-key')
  // Moving inside the app (Back, a link followed from elsewhere) brings the person back to the key.
  await page.evaluate(() => {
    history.pushState({}, '', '/profile')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByRole('heading', { level: 1, name: 'Keep the installation key' })).toBeVisible()
  await expect(page).toHaveURL(/\/setup$/)
  await expect(page.locator('pre')).toContainText('fixture-installation-key')
  // Closing the tab asks first.
  const asked = await page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(e)
    return e.defaultPrevented
  })
  expect(asked).toBe(true)
  // Once saved, the person goes on.
  await page.getByLabel('I saved the installation key somewhere safe, outside this machine').check()
  await page.getByRole('button', { name: 'Continue to rsc-brain' }).click()
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page).toHaveURL(/\/$/)
})
