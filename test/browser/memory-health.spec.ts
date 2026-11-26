// Spec learning-memory E (plan §11.4.3, T029; CA-E1, E2, E5, E6): Memory health in the web. Curators see it in the
// rail; others neither see the entry nor read the panel. List first: key figures, the lists (what misled with its note
// and the links to correct, edit and forget it; most used; expiring soon), the weekly series as a chart with its
// table, the cuts as tables. Figures of later versions say they arrive later. Keyboard throughout; no motion.
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const M = '/b/growth/memory'

test('a curator finds it in the rail and reads the key figures first', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await page.getByRole('link', { name: 'Memory health' }).click()
  await expect(page).toHaveURL(/\/b\/growth\/memory$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Memory health' })).toBeVisible()
  const figures = page.getByRole('region', { name: 'Key figures' })
  await expect(figures.getByText('36%')).toBeVisible()
  await expect(figures.getByText('9 of 25 items')).toBeVisible()
  await expect(figures.getByText('Sessions that did not say what they used')).toBeVisible()
  await expect(figures.getByText('10 entries, 2 pages')).toBeVisible()
  await expect(figures.getByRole('link', { name: /Changes waiting for review/ })).toHaveAttribute(
    'href',
    '/b/growth/review-later',
  )
})

test('what misled: the note, and links to correct, edit and forget the entry', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const mis = page.getByRole('region', { name: 'What misled agents' })
  await expect(mis.getByText('This is out of date since October.')).toBeVisible()
  const correct = mis.getByRole('link', { name: /^Correct:/ })
  await expect(correct).toHaveAttribute('href', /\/b\/growth\/journal\/correct\?entry=ent_/)
  await expect(mis.getByRole('link', { name: /^Edit:/ })).toHaveAttribute(
    'href',
    /\/b\/growth\/journal\/entries\/ent_/,
  )
  await expect(mis.getByRole('link', { name: /^Forget:/ })).toHaveAttribute(
    'href',
    /\/b\/growth\/journal\/entries\/ent_/,
  )
  await correct.click()
  await expect(page).toHaveURL(/\/b\/growth\/journal\/correct\?entry=ent_/)
})

test('the weekly series is a chart named as a whole, with every figure in its table; the cuts are tables', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const series = page.getByRole('region', { name: 'Week by week' })
  await expect(series.getByRole('img', { name: /Usage rate per week/ })).toBeVisible()
  const table = series.getByRole('table', { name: 'Week by week' })
  await expect(table.getByRole('row')).toHaveCount(13)
  await expect(table.getByRole('columnheader', { name: 'Rate' })).toBeVisible()
  await expect(table.getByRole('row').nth(12)).toContainText('67%')
  for (const name of ['By type', 'By how it was found', 'By origin'])
    await expect(page.getByRole('table', { name })).toBeVisible()
  await expect(page.getByRole('table', { name: 'By how it was found' })).toContainText('Opened directly')
  await expect(page.getByRole('table', { name: 'By origin' })).toContainText('Unreviewed page')
})

test('figures of later versions say so, with no number', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  const later = page.getByRole('region', { name: 'Coming later' })
  await expect(later.getByText('Candidates to keep')).toBeVisible()
  await expect(later.getByText('Last Sleep')).toBeVisible()
  await expect(later.getByText('Arrives in a later version')).toHaveCount(2)
})

test('the weeks: changing the window asks again; 4 weeks show 4 rows', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto(M)
  await page.getByLabel('Weeks').selectOption('4')
  await expect(page.getByRole('table', { name: 'Week by week' }).getByRole('row')).toHaveCount(5)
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
  for (let i = 0; i < 60 && !seen.includes('Forget'); i++) {
    await page.keyboard.press('Tab')
    const name = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el?.closest('main')) return ''
      const outline = getComputedStyle(el).outlineStyle
      return `${el.textContent?.trim() ?? ''}|${outline}`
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
          (s.transitionDuration !== '0s' &&
            s.transitionProperty !== 'none' &&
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
  await expect(page.getByRole('link', { name: 'Memory health' })).toHaveCount(0)
  await page.goto(M)
  await expect(page.getByText('Only curators see Memory health.')).toBeVisible()
})

test('nothing yet: says what fills it, and still says what comes later', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { memory: 'empty' })
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Nothing to measure yet' })).toBeVisible()
  await expect(page.getByText('Arrives in a later version')).toHaveCount(2)
})

test('a phone: one column, no side scroll', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 375, height: 740 })
  await page.goto(M)
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()
  await noSideScroll(page)
})
