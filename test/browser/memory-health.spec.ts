// Spec learning-memory E (plan §11.4.3, T029; CA-E1, E2, E5, E6) and the usability audit T2 (U-1…U-7): Memory use in
// the web. Curators see it in the rail and on the overview; others neither see the entry nor read the panel. List
// first: key figures with the trend and what is not counted, the lists (what misled, who marked it, links that open
// the correction, the editor or the forget dialog with the agent's note; most used; expiring soon with Extend), the
// weekly series from its first week with data as a labelled chart with its table, the cuts least used first. An entry
// says how agents rated it. Keyboard throughout; no motion. The candidates to a page and the most useful (A5, CA-E7): with
// their links, waiting for nobody.
import AxeBuilder from '@axe-core/playwright'
import { expect, keepMode, MODES, noSideScroll, scenario, test } from './fixture.ts'

const M = '/b/growth/memory'

test('a curator finds Memory use beside the health of the wiki and reads the key figures, the trend and what is not counted', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await page.getByRole('link', { name: 'Health', exact: true }).first().click()
  await page.getByRole('link', { name: 'Memory use', exact: true }).first().click()
  await expect(page).toHaveURL(/\/b\/growth\/memory$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Memory use' })).toBeVisible()
  const figures = page.getByRole('region', { name: 'Key figures' })
  await expect(figures.getByText('36%')).toBeVisible()
  await expect(figures.getByText('9 of 25 items')).toBeVisible()
  await expect(figures.getByText('Up from 26% to 67% over 3 weeks')).toBeVisible()
  await expect(figures.getByText('Not counted in the rate: we can’t tell what they used.')).toBeVisible()
  await expect(figures.getByRole('link', { name: 'See the sessions' })).toHaveAttribute(
    'href',
    '/b/growth/journal',
  )
  await expect(figures.getByText('Have evidence')).toBeVisible()
  // An applied change waits for nobody.
  await expect(figures.getByText(/waiting for review/)).toHaveCount(0)
})

test('the overview says to a curator how much of the memory got used, beside its use', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  const main = page.getByRole('main')
  await expect(main.getByText('36% of what agents were shown got used')).toBeVisible()
  await expect(main.getByText('1 item misled agents')).toBeVisible()
  await expect(main.getByRole('link', { name: 'Memory use' })).toHaveAttribute('href', '/b/growth/memory')
})

test('what misled: who marked it, and links that open the correction, the editor and the forget dialog with the note', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const mis = page.getByRole('region', { name: 'What misled agents' })
  await expect(mis.getByText('This is out of date since October.')).toBeVisible()
  await expect(mis.getByText(/marked by Cole’s agent/)).toBeVisible()
  const correct = mis.getByRole('link', { name: /^Correct:/ })
  await expect(correct).toHaveAttribute(
    'href',
    /journal\/correct\?entry=ent_.*&note=This%20is%20out.*&from=memory/,
  )
  await expect(mis.getByRole('link', { name: /^Edit:/ })).toHaveAttribute(
    'href',
    /journal\/entries\/ent_\w+\?edit=1/,
  )
  const box = await correct.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(32)
  await correct.click()
  await expect(page.getByLabel('The correction', { exact: true })).toHaveValue(
    'This is out of date since October.',
  )
  await expect(page.getByRole('link', { name: 'Back to Memory use' })).toBeVisible()
  await page.goto(M)
  await page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: /^Forget:/ })
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox')).toHaveValue('This is out of date since October.')
})

test('an item acted on says so instead of offering the links again', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', { memory: 'much-data' })
  await page.goto(M)
  const done = page.locator('[data-state="corrected"]')
  await expect(done.getByText('Corrected')).toBeVisible()
  await expect(done.getByRole('link', { name: /^Correct:/ })).toHaveCount(0)
})

// Closing review T2-R4: a page that misled opens the page itself, not a journal entry.
test('a page that misled opens the page, at how agents rated it', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', { memory: 'much-data' })
  await page.goto(M)
  const link = page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: 'Retention', exact: true })
  await expect(link).toHaveAttribute('href', '/b/growth/pages/audience/retention#evidence')
  await link.click()
  await expect(page).toHaveURL(/\/b\/growth\/pages\/audience\/retention#evidence$/)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByText('Page not found')).toHaveCount(0)
})

test('an entry says how agents rated it; Memory use links to it', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const link = page
    .getByRole('region', { name: 'Most used' })
    .getByRole('link', { name: 'How agents rated it' })
    .first()
  await expect(link).toHaveAttribute('href', /journal\/entries\/ent_\w+#evidence$/)
  await link.click()
  const ev = page.getByRole('region', { name: 'How agents rated this' })
  await expect(ev.getByText('Used in 2 sessions, not used in 1, flagged misleading once.')).toBeVisible()
  await expect(ev.getByText(/Every item starts at 1 for and 1 against/)).toBeVisible()
  const lines = ev.getByRole('table', { name: 'What each session said' })
  await expect(lines.getByRole('row')).toHaveCount(5)
  await expect(lines).toContainText('Shown, not used')
  await expect(lines).toContainText('run r_1234')
})

test('an entry whose page a person undid says so, and its line has no session to open', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { evidence: 'much-data' })
  await page.goto('/b/growth/journal/entries/ent_fx_corr')
  const ev = page.getByRole('region', { name: 'How agents rated this' })
  await expect(ev.getByText('A person undid the change that cited it.', { exact: true })).toBeVisible()
  await expect(ev.getByText(/Used in 0 sessions/)).toHaveCount(0)
  const row = ev.getByRole('table', { name: 'What each session said' }).getByRole('row').nth(1)
  await expect(row).toContainText('A change of the wiki')
  await expect(row).toContainText('A person undid the change that cited it')
  await expect(row.getByRole('link')).toHaveCount(0)
})

test('a contributor sees only what their own sessions said about an entry', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  await page.goto('/b/growth/journal/entries/ent_fx_corr')
  const ev = page.getByRole('region', { name: 'How agents rated this' })
  await expect(ev.getByText('No agent has said anything about it yet.')).toBeVisible()
  await expect(ev.getByText('You see only what your own sessions said.')).toBeVisible()
})

test('the weekly series starts at its first week with data, labelled; the cuts are least used first', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const series = page.getByRole('region', { name: 'Week by week' })
  await expect(series.getByRole('img', { name: /Usage rate per week/ })).toContainText('67%')
  const table = series.getByRole('table', { name: 'Week by week' })
  await expect(table.getByRole('row')).toHaveCount(4)
  const via = page.getByRole('table', { name: 'By how it was found' })
  await expect(via.getByRole('columnheader').first()).toHaveText('How it was found')
  await expect(via.getByRole('rowheader')).toHaveText([
    'Pinned or summary',
    'Recent',
    'Opened directly',
    'Search by words',
  ])
  await expect(page.getByRole('table', { name: 'By type' }).getByRole('columnheader').first()).toHaveText(
    'Type',
  )
  await expect(page.getByRole('table', { name: 'By origin' }).getByRole('columnheader').first()).toHaveText(
    'Origin',
  )
})

test('the last Sleep says what it will be; expiring items offer Extend', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const later = page.getByRole('region', { name: 'Coming later' })
  await expect(later.getByText('Last Sleep')).toBeVisible()
  await expect(later.getByText('Arrives in a later version')).toHaveCount(1)
  await expect(
    page.getByRole('region', { name: 'Expiring soon' }).getByRole('link', { name: /^Extend:/ }),
  ).toHaveAttribute('href', /\?dates=1$/)
})

test('the candidates to a page: type, usefulness, sessions and a link to each, and nobody has to approve them', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const list = page.getByRole('region', { name: 'Candidates to a page' })
  await expect(list.locator('.sec-meta')).toHaveText('2')
  await expect(list.getByText('Nobody has to approve them: an agent takes them to the wiki.')).toBeVisible()
  await expect(list.getByText(/are shown/)).toHaveCount(0)
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await expect(list.locator('.meta').nth(0)).toHaveText(/^\w+ · usefulness 1\.64 of 2 · used in 7 sessions$/)
  await expect(list.locator('.meta').nth(1)).toHaveText(/^\w+ · usefulness 1\.5 of 2 · used in 4 sessions$/)
  await expect(list.getByRole('button')).toHaveCount(0)
  // As large as what is around it.
  const size = (x: string) =>
    list
      .locator(x)
      .first()
      .evaluate((e) => getComputedStyle(e).fontSize)
  expect(await size('.list-title')).toBe(
    await page
      .getByRole('region', { name: 'Most used' })
      .locator('.list-title')
      .first()
      .evaluate((e) => getComputedStyle(e).fontSize),
  )
  const link = list.locator('.list-title a').first()
  const title = (await link.textContent()) as string
  await expect(link).toHaveAttribute('href', /\/b\/growth\/journal\/entries\/ent_\w+$/)
  await link.click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
})

test('the most useful, entries and pages, each with its link and how agents rated it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const list = page.getByRole('region', { name: 'Most useful' })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(list.getByText(/^usefulness 1\.33 of 2/)).toBeVisible()
  await expect(list.getByRole('link', { name: 'Retention', exact: true })).toHaveAttribute(
    'href',
    '/b/growth/pages/audience/retention',
  )
  await expect(list.getByRole('link', { name: 'How agents rated it' }).last()).toHaveAttribute(
    'href',
    '/b/growth/pages/audience/retention#evidence',
  )
})

test('more candidates than are listed: it says which are shown, on a phone without side scroll', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { memory: 'much-data', entries: 'much-data' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(M)
  const list = page.getByRole('region', { name: 'Candidates to a page' })
  await expect(list.getByText(/^The most useful are shown: 20 of 2\d\.$/)).toBeVisible()
  await expect(list.getByRole('listitem')).toHaveCount(20)
  await noSideScroll(page)
})

for (const mode of MODES)
  test(`the lists read well: contrast and names, ${mode}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { memory: 'much-data', entries: 'much-data' })
    await page.addInitScript(keepMode, mode)
    await page.goto(M)
    await expect(page.getByRole('region', { name: 'Candidates to a page' })).toBeVisible()
    const r = await new AxeBuilder({ page }).analyze()
    expect(
      r.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([])
  })

test('keyboard: every link and the weeks are reached in order with Tab, and the focus shows', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()
  const seen: string[] = []
  for (let i = 0; i < 80 && !seen.includes('Forget'); i++) {
    await page.keyboard.press('Tab')
    const name = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el?.closest('main')) return ''
      return `${el.textContent?.trim() ?? ''}|${getComputedStyle(el).outlineStyle}`
    })
    if (name) {
      const [text, outline] = name.split('|')
      expect(outline, `${text}: a visible focus`).not.toBe('none')
      seen.push(text?.startsWith('Last ') ? 'Weeks' : (text ?? ''))
    }
  }
  expect(seen).toContain('Weeks')
  expect(seen).toContain('Correct')
  expect(seen).toContain('Forget')
})

test('no motion: nothing on the screen animates or transitions', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()
  const moving = await page.evaluate(
    () =>
      [...document.querySelectorAll('main *')].filter((el) => {
        const s = getComputedStyle(el)
        return (
          s.animationName !== 'none' ||
          (s.transitionProperty !== 'none' &&
            s.transitionDuration.split(',').some((d) => Number.parseFloat(d) > 0.01))
        )
      }).length,
  )
  expect(moving).toBe(0)
})

test('a contributor does not see it in the rail; opening it says only curators see it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  await page.goto('/b/growth')
  await expect(page.getByRole('link', { name: 'Health', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Memory use' })).toHaveCount(0)
  await page.goto(M)
  await expect(page.getByText('Only curators see Memory use.')).toBeVisible()
})

test('nothing yet: says what fills it, the next step, and what comes later', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { memory: 'empty' })
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Nothing to measure yet' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Connect an agent' })).toHaveAttribute('href', '/connect')
  await expect(page.getByText('Arrives in a later version')).toHaveCount(1)
})

test('a phone: one column, no side scroll, and the Rate column of each cut in view', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 375, height: 740 })
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()
  await noSideScroll(page)
  for (const name of ['By type', 'By how it was found', 'By origin']) {
    const rate = page.getByRole('table', { name }).getByRole('columnheader', { name: 'Rate' })
    await rate.scrollIntoViewIfNeeded()
    const b = await rate.boundingBox()
    expect((b?.x ?? 999) + (b?.width ?? 0), name).toBeLessThanOrEqual(375)
  }
})
