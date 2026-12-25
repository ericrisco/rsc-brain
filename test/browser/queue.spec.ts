// What waits in all the brains, in a real browser against the fixture API (spec rsc-brain-one-queue, C3, C4 and C5): the
// counter leads to the list of all of it, the oldest first, with its brain and why it waits; one decided leads to the next
// without going back, with the mouse and with the keyboard, until nothing is left; one that somebody else decided says who
// and goes on; the counter and the list say the same while things come and go; and every state of the screen.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { ended, expect, keepMode, noSideScroll, scenario, test } from './fixture.ts'

const LIST = 'Waiting for you, the oldest first'
const TITLES = [
  'New page: hooks that work',
  'Discounts end in March',
  'Intros: keep them under 10 seconds',
  'Merge the two retention pages',
  'Refunds: answer within a day',
] as const
const items = (page: Page) => page.getByRole('list', { name: LIST }).getByRole('listitem')
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
const counter = (page: Page) => page.getByRole('banner').getByRole('link', { name: /^To review in all/ })
const next = (page: Page) => page.locator('main .onward').getByRole('link')

async function behind(
  baseURL: string,
  id: string,
  what: 'decided' | 'sent' | 'role' | 'close',
  body: Record<string, unknown>,
) {
  const path = what === 'role' || what === 'close' ? what : `proposal-${what}`
  const r = await fetch(`${baseURL}/__fixture/scenarios/${id}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  expect(r.status).toBe(200)
}
async function sendBack(page: Page) {
  await page.getByLabel('Comment for the agent').fill('Not like this.')
  await page.getByRole('button', { name: 'Return', exact: true }).click()
}

test('the counter leads to the list: the oldest first, with its brain, why it waits, who sent it and when', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/')
  await expect(counter(page)).toHaveAccessibleName(/5 pending/)
  await counter(page).click()
  await expect(page).toHaveURL(/\/review$/)
  await expect(heading(page, 'To review in all your brains')).toBeFocused()
  await expect(page).toHaveTitle(/^To review in all your brains · /)
  await expect(counter(page)).toHaveAttribute('aria-current', 'page')
  await expect(items(page).getByRole('link')).toHaveText([...TITLES])
  const first = items(page).first()
  await expect(first).toContainText('Growth')
  await expect(first).toContainText('Protected page')
  await expect(first).toContainText('RSC Factory')
  await expect(first).toContainText('2 changes wait')
  await expect(first.locator('time')).toHaveAttribute('datetime', '2026-09-20T10:00:00.000Z')
  // The brain only read here has two waiting, and none of it is said.
  await expect(page.locator('main')).not.toContainText('Payroll')
  await expect(page.locator('#queue-brain option')).toHaveText([
    'All your brains',
    'Growth (3)',
    'Support (1)',
    'Sales (1)',
  ])
})

test('with something waiting in one brain only, the counter leads to its inbox, as always', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/')
  const link = page.getByRole('banner').getByRole('link', { name: /^To review 3 pending/ })
  await expect(link).toHaveAttribute('href', '/b/growth/proposals')
})

test('C3: with the mouse, from one to the next until nothing is left', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  // From the third: what comes next is the fourth, not the first of the list.
  await items(page).getByRole('link', { name: TITLES[2] }).click()
  for (const [i, k] of [2, 3, 4, 0, 1].entries()) {
    await expect(heading(page, TITLES[k] as string)).toBeFocused()
    await sendBack(page)
    await expect(page.getByRole('status').filter({ hasText: 'Returned with your comment' })).toBeVisible()
    await expect(page.locator('main .onward')).toContainText(
      i < 4 ? (TITLES[[3, 4, 0, 1][i] as number] as string) : 'That was the last one',
    )
    await next(page).click()
  }
  await expect(page).toHaveURL(/\/review$/)
  const empty = page.locator('main [data-state="empty"]')
  await expect(empty).toContainText('Nothing waits for you')
  await expect(empty).toContainText(/The last one was decided on \d+ \w+ \d{4}, \d\d:\d\d\./)
  await expect(counter(page)).toHaveCount(0)
})

test('C3: with the keyboard alone, from the list to the empty screen', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/')
  await expect(counter(page)).toBeVisible()
  await page.keyboard.press('g')
  await page.keyboard.press('q')
  await expect(heading(page, 'To review in all your brains')).toBeFocused()
  await expect(items(page)).toHaveCount(5)
  // Brain, reason, and the first of the list.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await expect(items(page).getByRole('link', { name: TITLES[0] })).toBeFocused()
  await page.keyboard.press('Enter')
  for (const [i, title] of TITLES.entries()) {
    await expect(heading(page, title)).toBeFocused()
    // It asks for a comment: `r` goes to it, and from there to its button.
    await page.keyboard.press('r')
    await expect(page.getByLabel('Comment for the agent')).toBeFocused()
    await page.keyboard.type('Not like this.')
    const back = page.getByRole('button', { name: 'Return', exact: true })
    for (let n = 0; n < 4 && !(await back.evaluate((el) => el === document.activeElement)); n++)
      await page.keyboard.press('Tab')
    await expect(back).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(next(page)).toHaveText(i < 4 ? 'Next proposal →' : 'Back to the list')
    await expect(page.locator('main .result')).toBeFocused()
    await page.keyboard.press('n')
  }
  await expect(page.locator('main [data-state="empty"]')).toContainText('Nothing waits for you')
})

test('one can be left for later, and the filter goes along and is there on coming back', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  await expect(items(page)).toHaveCount(5)
  // The keyboard stays on the filter: it does not go with the list of before.
  await page.getByLabel('Why it waits').focus()
  await page.getByLabel('Why it waits').selectOption({ label: 'A person’s correction (2)' })
  await expect(items(page).getByRole('link')).toHaveText([TITLES[3] as string, TITLES[4] as string])
  await expect(page.getByLabel('Why it waits')).toBeFocused()
  await expect(page.locator('#queue-brain option')).toHaveText([
    'All your brains',
    'Growth (1)',
    'Support (1)',
  ])
  await items(page).first().getByRole('link').click()
  await expect(heading(page, TITLES[3] as string)).toBeVisible()
  const bar = page.getByRole('navigation', { name: 'To review in all your brains' })
  await expect(bar).toContainText('2 wait')
  await bar.getByRole('link', { name: 'Leave it for later, next →' }).click()
  await expect(heading(page, TITLES[4] as string)).toBeFocused()
  // What comes after the last is what is before it.
  await page.keyboard.press('n')
  await expect(heading(page, TITLES[3] as string)).toBeFocused()
  // A reload goes on with the same list.
  await page.reload()
  await bar.getByRole('link', { name: '← To review in all' }).click()
  await expect(page).toHaveURL(/\/review\?reason=correction$/)
  await expect(items(page)).toHaveCount(2)
  // Deciding goes on with it too.
  await items(page).first().getByRole('link').click()
  await sendBack(page)
  await next(page).click()
  await expect(heading(page, TITLES[4] as string)).toBeFocused()
  await expect(page).toHaveURL(/[?&]reason=correction(&|$)/)
  await bar.getByRole('link', { name: '← To review in all' }).click()
  await expect(items(page)).toHaveCount(1)
  // The last one with a filter is not the last of all.
  await page.getByLabel('Which brain', { exact: true }).selectOption('support')
  await expect(items(page)).toHaveCount(1)
  await items(page).getByRole('link').click()
  await sendBack(page)
  await expect(page.locator('main .onward')).toContainText('That was the last one with this filter.')
  await next(page).click()
  await expect(page.locator('main [data-state="filtered-empty"]')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(items(page)).toHaveCount(3)
})

test('C4: somebody else decides the one on screen: it says who, and goes on to the next', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  await items(page).getByRole('link', { name: TITLES[2] }).click()
  await expect(page.getByRole('button', { name: 'Approve all' })).toBeVisible()
  await page.getByLabel('Comment for the agent').fill('Half a thought')
  await behind(baseURL as string, s.id, 'decided', { brain: 'growth', id: 'prp_growth1', by: 'Eva' })
  const said = page.getByRole('status').filter({ hasText: 'Approved by Eva just now' })
  await expect(said).toContainText('Half a thought')
  await expect(page.getByRole('button', { name: 'Approve all' })).toHaveCount(0)
  await said.getByRole('link', { name: 'Next proposal →' }).click()
  await expect(heading(page, TITLES[3] as string)).toBeFocused()
})

test('C4: decided by somebody else while I was deciding, or before I opened it: the same', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  // No live events: only the answer to my decision tells.
  await s.streams(true)
  await page.goto('/review')
  await items(page).getByRole('link', { name: TITLES[0] }).click()
  await expect(page.getByRole('button', { name: 'Return', exact: true })).toBeVisible()
  await behind(baseURL as string, s.id, 'decided', { brain: 'growth', id: 'prp_growth3', by: 'Eva' })
  await sendBack(page)
  const late = page.getByRole('alert').filter({ hasText: 'Approved by Eva' })
  await expect(late).toContainText('Your comment was not sent')
  await late.getByRole('link', { name: 'Next proposal →' }).click()
  await expect(heading(page, TITLES[1] as string)).toBeFocused()
  // Back in a list of a moment ago, one that is decided already.
  await page.getByRole('link', { name: '← To review in all' }).click()
  await expect(items(page)).toHaveCount(4)
  await behind(baseURL as string, s.id, 'decided', { brain: 'support', id: 'prp_support1', by: 'Eva' })
  await items(page).getByRole('link', { name: TITLES[4] }).click()
  const before = page.getByRole('status').filter({ hasText: 'It no longer waits.' })
  await expect(before).toContainText('Approved by Eva')
  await before.getByRole('link', { name: 'Next proposal →' }).click()
  await expect(heading(page, TITLES[1] as string)).toBeFocused()
})

test('C4: what comes next is asked after the decision: one that somebody else took meanwhile is not it', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  // No live events: nothing but my own decision asks again.
  await s.streams(true)
  await page.goto('/review')
  await items(page).getByRole('link', { name: TITLES[0] }).click()
  await expect(page.getByRole('link', { name: 'Leave it for later, next →' })).toHaveAttribute(
    'href',
    /prp_sales1/,
  )
  await behind(baseURL as string, s.id, 'decided', { brain: 'sales', id: 'prp_sales1' })
  await sendBack(page)
  await expect(page.locator('main .onward')).toContainText(TITLES[2])
  await next(page).click()
  await expect(heading(page, TITLES[2])).toBeFocused()
})

test('one that is no longer mine to see says so, and the list goes on without it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  for (const path of ['/b/growth/proposals/prp_none', '/b/no-such/proposals/prp_none']) {
    await page.goto(`${path}?queue=1`)
    await expect(page.locator('main [role="alert"]')).toBeVisible()
    await next(page).click()
    await expect(heading(page, TITLES[0] as string)).toBeVisible()
  }
})

test('C5: the list and the counter say the same, live, as things come and go', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  const both = async (n: number) => {
    await expect(items(page)).toHaveCount(n)
    await expect(counter(page)).toHaveAccessibleName(new RegExp(`${n} pending`))
    await expect(page.locator('main .sec-meta')).toHaveText(`${n} proposals`)
  }
  await both(5)
  await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: 'prp_new1', title: 'A new budget' })
  await both(6)
  await expect(items(page).last()).toContainText('A new budget')
  await behind(baseURL as string, s.id, 'decided', { brain: 'sales', id: 'prp_sales1' })
  await both(5)
  await expect(page.locator('main')).not.toContainText(TITLES[1] as string)
  // In a brain I only read, nothing moves: what comes next does, and it is the only thing that came.
  await behind(baseURL as string, s.id, 'sent', { brain: 'payroll', id: 'prp_new2', title: 'A secret raise' })
  await behind(baseURL as string, s.id, 'sent', { brain: 'support', id: 'prp_new3', title: 'Another answer' })
  await both(6)
  await expect(page.locator('main')).not.toContainText('secret')
})

test('a list that cannot be read again says so, stays, and catches up by itself when it can', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  await expect(items(page)).toHaveCount(5)
  await s.state('queue', 'error')
  await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: 'prp_new1', title: 'A new budget' })
  const old = page.getByRole('status').filter({ hasText: 'This list may be old' })
  await expect(old).toBeVisible({ timeout: 15_000 })
  await expect(items(page)).toHaveCount(5)
  await expect(old.getByRole('button', { name: 'Try again' })).toBeVisible()
  // Nothing else is heard, and nobody presses anything.
  await s.state('queue', 'normal')
  await expect(items(page)).toHaveCount(6, { timeout: 20_000 })
  await expect(old).toHaveCount(0)
})

test('the feed ended for a passing reason comes back; ended because I curate nothing, it is not asked for again', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  // One brain of mine: when it goes, it is only the end of the feed that can say so.
  for (const brain of ['growth', 'support', 'finance'])
    await behind(baseURL as string, s.id, 'role', { brain, role: 'reader' })
  // Answered: from then on the server knows that somebody listens.
  let feeds = 0
  page.on('response', (r) => {
    if (r.url().endsWith('/v1/proposals/events')) feeds += 1
  })
  await page.clock.install()
  await page.goto('/review')
  await expect(items(page)).toHaveCount(1)
  await expect.poll(() => feeds).toBe(1)
  const over = ended(page, (r) => r.url().endsWith('/v1/proposals/events'))
  await behind(baseURL as string, s.id, 'close', { reason: 'internal', message: 'Reconnect.' })
  await over
  await page.clock.runFor(31_000)
  await expect.poll(() => feeds).toBe(2)
  await behind(baseURL as string, s.id, 'sent', { brain: 'sales', id: 'prp_new1', title: 'A new budget' })
  await expect(items(page)).toHaveCount(2)
  await expect(page.locator('main .sec-meta')).toHaveText('2 proposals')
  await behind(baseURL as string, s.id, 'role', { brain: 'sales', role: 'reader' })
  await expect(page.locator('main [data-state="empty"]')).toContainText('You do not curate any brain')
  await page.clock.runFor(120_000)
  expect(feeds).toBe(2)
})

test('what waits goes back to what it was a moment ago: the list and the counter do too', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  const both = async (n: number) => {
    await expect(items(page)).toHaveCount(n)
    await expect(counter(page)).toHaveAccessibleName(new RegExp(`${n} pending`))
  }
  await page.goto('/review')
  await both(5)
  // The first arrival could not be read; what comes after the second one has both.
  await s.state('queue', 'error')
  const failed = page.waitForResponse((r) => r.url().includes('/v1/proposals?') && r.status() >= 500)
  await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: 'prp_new1', title: 'A new budget' })
  await failed
  await s.state('queue', 'normal')
  await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: 'prp_new2', title: 'Another budget' })
  await both(7)
  await behind(baseURL as string, s.id, 'decided', { brain: 'finance', id: 'prp_new2' })
  await both(6)
})

test('a long list read again while it is on screen goes on as long as it was, with no row missing', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  const all = Array.from({ length: 100 }, (_, i) => `Z${String(i + 1).padStart(3, '0')}`)
  for (const z of all)
    await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: `prp_${z}`, title: z })
  await page.goto('/review?brain=finance')
  for (const n of [20, 40, 60]) {
    await expect(items(page)).toHaveCount(n)
    if (n < 60) await page.getByRole('button', { name: 'Show more' }).click()
  }
  const titles = () => items(page).getByRole('link').allTextContents()
  expect(await titles()).toEqual(all.slice(0, 60))
  // Reading far down, with the focus on a row: neither moves, and the list is never shorter meanwhile.
  await items(page).getByRole('link', { name: 'Z050' }).focus()
  const top = () =>
    items(page)
      .getByRole('link', { name: 'Z046' })
      .evaluate((a) => Math.round(a.getBoundingClientRect().top))
  const was = await top()
  await page.evaluate(() => {
    const list = document.querySelector('main .queue-list') as Element
    const w = window as unknown as { least: number }
    w.least = list.children.length
    new MutationObserver(() => {
      w.least = Math.min(w.least, document.querySelectorAll('main .queue-list > li').length)
    }).observe(document.querySelector('main') as Element, { childList: true, subtree: true })
  })
  await behind(baseURL as string, s.id, 'decided', { brain: 'finance', id: 'prp_Z003' })
  await expect(page.locator('main .sec-meta')).toHaveText('99 proposals')
  await expect.poll(titles).toEqual(all.filter((z) => z !== 'Z003').slice(0, 60))
  await expect(items(page).getByRole('link', { name: 'Z050' })).toBeFocused()
  await expect.poll(async () => Math.abs((await top()) - was)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => (window as unknown as { least: number }).least)).toBe(60)
  // The row with the focus goes: it is on the one that took its place.
  await behind(baseURL as string, s.id, 'decided', { brain: 'finance', id: 'prp_Z050' })
  await expect(items(page).getByRole('link', { name: 'Z051' })).toBeFocused()
  await expect(items(page)).toHaveCount(60)
})

test('the feed ended as if nothing was mine, and the list came: it is listened to again', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review')
  await expect(items(page)).toHaveCount(5)
  const again = page.waitForRequest((r) => r.url().endsWith('/v1/proposals/events'))
  await behind(baseURL as string, s.id, 'close', { reason: 'forbidden', message: 'You curate no brain.' })
  await again
  await behind(baseURL as string, s.id, 'sent', { brain: 'finance', id: 'prp_new1', title: 'A new budget' })
  await expect(items(page)).toHaveCount(6)
})

test('more of a list asked for just before changing the filter does not mix with the new one', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { queue: 'much-data' }, { queue: true })
  await page.goto('/review')
  await expect(items(page)).toHaveCount(20)
  let go = () => {}
  const held = new Promise<void>((resolve) => {
    go = resolve
  })
  await page.route(/\/v1\/proposals\?.*cursor=/, async (route) => {
    await held
    await route.continue()
  })
  const late = page.waitForResponse((r) => r.url().includes('cursor='))
  await page.getByRole('button', { name: 'Show more' }).click()
  await page.getByLabel('Which brain', { exact: true }).selectOption('support')
  await expect(items(page)).toHaveCount(1)
  // What the page itself read of it is the last thing before it is taken in, or dropped (test/web/pages.test.ts says which,
  // step by step).
  go()
  await (await late).finished()
  await expect(items(page)).toHaveCount(1)
  await expect(items(page)).toContainText(TITLES[4])
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0)
})

test('one that waits and is no longer mine to decide leads to the next too', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await behind(baseURL as string, s.id, 'role', { brain: 'growth', role: 'reader' })
  await page.goto('/b/growth/proposals/prp_growth3?queue=1')
  await expect(page.locator('main [data-state="read-only"]')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Next proposal →' })).toBeVisible()
  await page.keyboard.press('n')
  await expect(heading(page, TITLES[1])).toBeFocused()
  // With nothing next, the same key goes back to the list.
  await page.goto('/b/growth/proposals/prp_growth3?queue=1&reason=protected')
  await expect(page.locator('main .queue-bar a')).toHaveAttribute('aria-keyshortcuts', 'n')
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/\/review\?reason=protected$/)
})

test('characters nobody sees in a title are written out, and it turns no text around it', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  const title = 'Pay \u202Eeve\u202C now'
  await behind(baseURL as string, s.id, 'sent', { brain: 'sales', id: 'prp_trick', title })
  const shown = 'Pay [U+202E]eve[U+202C] now'
  await page.goto('/review')
  await expect(items(page).last().locator('a bdi')).toHaveText(shown)
  await expect(items(page).last().locator('strong bdi')).toHaveText('Sales')
  await page.goto('/b/sales/proposals')
  await expect(page.locator('main .list a bdi').filter({ hasText: 'eve' })).toHaveText(shown)
  // Whoever sent it, the brain and what was answered, too.
  const turned = (x: string) => `${x}\u202E`
  const written = (x: string) => `${x}[U+202E]`
  await s.settingsEdit('support', { name: turned('Help') })
  await behind(baseURL as string, s.id, 'sent', {
    brain: 'support',
    id: 'prp_who',
    title: 'Who sent this',
    agent: turned('Agent'),
    author: turned('Mallory'),
  })
  await page.goto('/review')
  const line = items(page).filter({ hasText: 'Who sent this' })
  await expect(line).toContainText(`from ${written('Agent')} of ${written('Mallory')}`)
  await expect(line.locator('strong bdi')).toHaveText(written('Help'))
  await expect(page.locator('#queue-brain')).toContainText(`${written('Help')} (2)`)
  await behind(baseURL as string, s.id, 'decided', {
    brain: 'support',
    id: 'prp_who',
    status: 'returned',
    comment: turned('No'),
  })
  await page.goto('/b/support/proposals?status=returned')
  await expect(page.locator('main .list .summary')).toHaveText(`“${written('No')}”`)
  // As what comes next, too.
  await page.goto('/b/support/proposals/prp_support1?queue=1')
  await sendBack(page)
  await expect(page.locator('main .onward-what bdi')).toHaveText([shown, 'Sales'])
})

test('a brain picked in the filter and then lost leaves neither its name nor its number', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
  await page.goto('/review?brain=sales')
  await expect(items(page)).toHaveCount(1)
  await behind(baseURL as string, s.id, 'role', { brain: 'sales', role: null })
  await expect(page.locator('main [data-state="filtered-empty"]')).toContainText(
    'You do not curate that brain',
  )
  await expect(page.locator('main')).not.toContainText(/Sales|1 proposal/)
  await page.getByRole('button', { name: /clear/i }).click()
  await expect(items(page)).toHaveCount(4)
  await expect(page.locator('main')).not.toContainText('Sales')
})

test('who curates no brain has no entry; by hand, the address explains it and asks for nothing', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  const asked: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/v1/proposals')) asked.push(r.url())
  })
  await page.goto('/review')
  await expect(page.locator('main [data-state="empty"]')).toContainText('You do not curate any brain')
  await expect(page.locator('main')).toContainText('ask one of them for the curator role')
  await expect(page.getByRole('banner').getByRole('link', { name: /^To review/ })).toHaveCount(0)
  expect(asked).toEqual([])
})

test('its states: loading, an error with a way to try again, empty, and more than one page', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', { queue: 'loading' }, { queue: true })
  await page.goto('/review')
  await expect(page.locator('main [data-state="loading"]')).toBeVisible()
  await s.state('queue', 'error')
  await page.reload()
  await expect(page.locator('main [data-state="error"]')).toBeVisible()
  await s.state('queue', 'much-data')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(items(page)).toHaveCount(20)
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(items(page)).toHaveCount(40)
  // Back from one of them: as many as there were.
  await items(page).nth(30).getByRole('link').click()
  await expect(page.locator('main .queue-bar')).toBeVisible()
  await page.goBack()
  await expect(items(page)).toHaveCount(40)
  await s.state('queue', 'empty')
  await page.reload()
  await expect(page.locator('main [data-state="empty"]')).toContainText('Nothing has had to wait')
})

for (const [device, size, mode] of [
  ['a desktop', { width: 1440, height: 900 }, 'light'],
  ['a desktop', { width: 1440, height: 900 }, 'dark'],
  ['a phone', { width: 390, height: 844 }, 'dark'],
  ['a phone', { width: 390, height: 844 }, 'contrast'],
  ['a phone', { width: 390, height: 844 }, 'contrast-dark'],
] as const)
  test(`on ${device}, ${mode}, in Spanish: axe finds nothing and nothing goes over the side`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize(size)
    await page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))
    await page.addInitScript(keepMode, mode)
    await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
    const audit = async () => {
      await noSideScroll(page)
      const r = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze()
      expect(r.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual(
        [],
      )
    }
    await page.goto('/')
    await page
      .getByRole('banner')
      .getByRole('link', { name: /^Todo por revisar/ })
      .click()
    await expect(heading(page, 'Por revisar en todos tus cerebros')).toBeVisible()
    const list = page.getByRole('list', { name: 'Te esperan, de más antigua a más nueva' })
    await expect(list.getByRole('listitem')).toHaveCount(5)
    await audit()
    await list.getByRole('link').first().click()
    await expect(page.getByRole('link', { name: 'Dejarla para luego, siguiente →' })).toBeVisible()
    await audit()
    await page.getByLabel('Comentario para el agente').fill('Así no.')
    await page.getByRole('button', { name: 'Devolver', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Siguiente propuesta →' })).toBeVisible()
    await audit()
  })
