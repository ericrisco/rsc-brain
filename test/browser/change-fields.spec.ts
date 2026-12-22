// All a change changed, where its difference is (spec rsc-brain-agent-review, CA4): a change of only the title, or only
// the sources, says so; one of many fields shows each before and after; a source nobody may read any more is said and not
// named, as what was purged. In English and Spanish; axe and 375 px. Against the fixture API.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const CHANGE = '/b/growth/review-later'
const part = (page: Page) => page.locator('[data-part="0"]')
const field = (page: Page, name: string) => part(page).locator(`[data-field="${name}"]`)
async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

test.describe('What a change changed', () => {
  test.use({ reducedMotion: 'reduce' })
  test.beforeEach(async ({ context, baseURL }) => scenario(context, baseURL as string, 'signed-in'))

  test('only the title: before and after, and nothing else', async ({ page }) => {
    await page.goto(`${CHANGE}/chg_fx_title`)
    await expect(field(page, 'title').getByRole('heading')).toHaveText('Title')
    await expect(field(page, 'title').locator('del')).toContainText(['Weekly'])
    await expect(field(page, 'title').locator('ins')).toContainText(['The', 'Monday'])
    await expect(part(page).locator('[data-field]')).toHaveCount(1)
    await expect(part(page).getByText('Nothing on the page itself changed.')).toHaveCount(0)
    await audit(page, 'title')
    await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
    await page.reload()
    await expect(field(page, 'title').getByRole('heading')).toHaveText('Título')
  })

  test('only the sources: named by their title; one forgotten says so without it', async ({ page }) => {
    await page.goto(`${CHANGE}/chg_fx_sources`)
    const sources = field(page, 'sources')
    await expect(sources.locator('del')).toHaveCount(2)
    await expect(sources.locator('del').nth(0)).toContainText('Short intros keep viewers')
    await expect(sources.locator('del').nth(1)).toContainText('Journal entry ent_fx_gone (forgotten)')
    await expect(sources.locator('ins').nth(0)).toContainText('The hook goes first')
    await expect(sources.locator('ins').nth(1)).toContainText('Monday (https://example.test/monday)')
    await expect(part(page).locator('[data-field]')).toHaveCount(1)
    await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
    await page.reload()
    await expect(sources.getByRole('heading')).toHaveText('Fuentes')
    await expect(sources.locator('del').nth(1)).toContainText('Entrada del diario ent_fx_gone (olvidada)')
  })

  test('many: each field in words, and the body under its own name', async ({ page }) => {
    await page.goto(`${CHANGE}/chg_fx_fields`)
    for (const [name, title, was, is] of [
      ['type', 'Type', 'Topic', 'Guide'],
      ['summary', 'Summary', 'week', 'month'],
      ['tags', 'Tags', 'weekly', 'monthly'],
      ['status', 'Status', 'Current', 'Stale'],
      ['links', 'Typed links', 'audience/intros', 'audience/retention'],
      ['body', 'Body', 'Friday', 'Monday'],
    ] as const) {
      await expect(field(page, name).getByRole('heading')).toHaveText(title)
      await expect(field(page, name).locator('del').first()).toContainText(was)
      await expect(field(page, name).locator('ins').first()).toContainText(is)
    }
    await expect(field(page, 'address')).toContainText('guides/weekly')
    await audit(page, 'many')
    await page.setViewportSize({ width: 375, height: 800 })
    await noSideScroll(page)
  })

  test('purged: it says what cannot be shown, and shows what is left', async ({ page }) => {
    await page.goto(`${CHANGE}/chg_fx_purged`)
    await expect(field(page, 'type').locator('ins')).toContainText('Guide')
    await expect(part(page).locator('.note')).toHaveText(
      'A revision of this part was purged: what it changed in the text, title, summary, tags, sources and links cannot be shown.',
    )
    for (const gone of ['title', 'summary', 'tags', 'sources', 'links'])
      await expect(field(page, gone)).toHaveCount(0)
  })
})
