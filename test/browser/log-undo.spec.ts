// What an agent writes is accepted (spec rsc-brain-trust-valid-keys), in a real browser against the fixture API: the
// log offers «Undo» on each line that can be undone, only to whoever may, and it leads to the change, where undoing
// works whole or by parts (C5); the addresses of the old «Review later» lead to the log or to the change (C6); «To
// review» and the pages say nothing of what is already in the wiki (C1); and Settings has no mode to choose (C9).
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const LOG = '/b/growth/wiki/log'
const line = (page: Page, change: string) =>
  page.locator('ul.log > li').filter({ has: page.locator(`a[href="${LOG}/${change}"]`) })

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

test.describe('undoing from the log', () => {
  test.use({ reducedMotion: 'reduce' })

  test('C5: «Undo» on a line opens its change; undone there, the page is as it was', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(LOG)
    const undo = line(page, 'chg_fx_intros').first().getByRole('link', { name: 'Undo', exact: false })
    await expect(undo).toBeVisible()
    // A link read alone says which change it undoes.
    await expect(undo).toHaveAccessibleName(/^Undo: .+/)
    // A line with nothing to undo offers nothing.
    const plain = page.locator('ul.log > li', { hasText: 'Link the orphan pages' })
    await expect(plain).toHaveCount(1)
    await expect(plain.getByRole('link', { name: /^Undo/ })).toHaveCount(0)
    await audit(page, 'log')
    await undo.click()
    await expect(page).toHaveURL(`${LOG}/chg_fx_intros`)
    await expect(page.locator('nav.where')).toContainText('Log')
    await expect(page.locator('[data-part]')).toHaveCount(2)
    await audit(page, 'change')
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    const said = page.getByRole('status').filter({ hasText: 'Undone: 2 pages back as they were.' })
    await expect(said).toBeFocused()
    // Nothing left to undo: no button, and the log no longer offers it.
    await expect(page.getByRole('button', { name: 'Undo…' })).toHaveCount(0)
    await page.getByRole('link', { name: '← Log' }).click()
    await expect(page).toHaveURL(LOG)
    await expect(line(page, 'chg_fx_numbers').first()).toBeVisible()
    await expect(line(page, 'chg_fx_intros').getByRole('link', { name: /^Undo/ })).toHaveCount(0)
    await page.goto('/b/growth/pages/people/ana')
    await expect(page.getByText('Retired', { exact: false }).first()).toBeVisible()
  })

  test('C5: undone in part, the rest can still be undone', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LOG}/chg_fx_intros`)
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await dialog.getByLabel('Only some parts').check()
    await dialog.getByLabel('audience/retention').check()
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Undone: 1 page' })).toBeVisible()
    await expect(page.locator('.title-row')).toContainText('Partly undone')
    await expect(page.getByRole('button', { name: 'Undo…' })).toBeVisible()
    // The log offers it once: on the line of the change, not on that of its undo.
    await page.getByRole('link', { name: '← Log' }).click()
    await expect(page.locator('ul.log > li', { hasText: 'Partly undone: ' })).toHaveCount(1)
    await expect(page.locator(`ul.log a[href="${LOG}/chg_fx_intros"]`)).toHaveCount(1)
  })

  test('C5: a member who may not undo reads the log without «Undo»', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto(LOG)
    await expect(page.locator('ul.log > li').first()).toBeVisible()
    await expect(page.getByRole('link', { name: /^Undo/ })).toHaveCount(0)
    // Given the address of a change, they are told why they cannot open it, and who can.
    await page.goto(`${LOG}/chg_fx_intros`)
    const why = page.getByRole('alert')
    await expect(why).toContainText('for the curators of the brain')
    await expect(why).toContainText('Ask a curator of the brain')
    await expect(page.getByRole('button', { name: 'Undo…' })).toHaveCount(0)
  })

  test('C5: in Spanish, at 375 px', async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(LOG)
    await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
    await page.reload()
    const undo = page.locator(`a[href="${LOG}/chg_fx_intros"]`).first()
    await expect(undo).toHaveText('Deshacer')
    await noSideScroll(page)
    await undo.click()
    await expect(page.getByRole('button', { name: 'Deshacer…' })).toBeVisible()
    await noSideScroll(page)
  })
})

test.describe('what is gone', () => {
  test('C6: the old addresses lead to the log and to the change', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/review-later?state=kept')
    await expect(page).toHaveURL(LOG)
    await expect(page.locator('ul.log > li').first()).toBeVisible()
    await page.goto('/b/growth/review-later/chg_fx_numbers')
    await expect(page).toHaveURL(`${LOG}/chg_fx_numbers`)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Retention: the October numbers')
    // The old address does not stay behind «Back».
    await page.goto('/b/growth')
    await page.goto('/b/growth/review-later')
    await expect(page).toHaveURL(LOG)
    await page.goBack()
    await expect(page).toHaveURL('/b/growth')
  })

  test('C1: home, the overview, activity, members, «To review», the map, the graph and the page say nothing of an applied change', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    // Each one with something of its data that is there only once it has come.
    for (const [path, data] of [
      ['/', 'What we learn about audience, retention and intros.'],
      ['/b/growth', '484 queries'],
      ['/b/growth/activity', 'Fix the onboarding emails'],
      ['/b/growth/members', 'ana@example.test'],
      ['/b/growth/proposals', 'New page: hooks that work'],
      ['/b/growth/wiki', 'Most linked'],
      ['/b/growth/wiki?sort=title', 'What keeps viewers watching.'],
      ['/b/growth/wiki/graph', '11 pages · 9 links'],
      ['/b/growth/memory', '9 of 25 items'],
    ] as const) {
      await page.goto(path)
      await expect(page.locator('main h1').first()).toBeVisible()
      await expect(page.locator('main')).toContainText(data)
      await expect(page.locator('main .skeleton')).toHaveCount(0)
      await expect(page.locator('body')).not.toContainText(
        /review later|unreviewed|changes? waiting for review|look (it|them) over|ask first/i,
      )
    }
    await page.goto('/b/growth/pages/people/ana')
    await expect(page.locator('main')).toContainText('Runs the channel’s scripts.')
    await expect(page.locator('body')).not.toContainText(/unreviewed|no person has looked/i)
  })

  test('C9: Settings has no mode for what agents change; the days an entry lasts are still there', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/settings/memory')
    const life = page.getByRole('region', { name: 'How long entries last without use' })
    await expect(life.getByLabel('Days for notes')).toHaveValue('30')
    await expect(page.getByText('When agents change the wiki')).toHaveCount(0)
    await expect(page.getByLabel('Ask first')).toHaveCount(0)
  })
})
