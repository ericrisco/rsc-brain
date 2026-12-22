// What an agent reviewed, in a real browser against the fixture API (spec rsc-brain-agent-review, CA1 and CA5): the page
// says which agent, why and when, and never «Unreviewed» nor that a person did; the wiki map, its filter, the list
// beside the graph and search say it too; «Review later» lists what agents kept apart from what people kept; a curator
// opens one and undoes it, or keeps it and then it is a person's. In English and Spanish; axe, 375 px and 16 px words.
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const LIST = '/b/growth/review-later'
const PAGE = '/b/growth/pages/agents/narrator'
const WHY = 'It matches the entry it cites and repeats no page.'

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}
const sizeOf = (l: Locator) => l.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
const spanish = (page: Page) => page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))

test.describe('What an agent reviewed', () => {
  test.use({ reducedMotion: 'reduce' })

  test('CA5: the page says which agent, whose key, why and when; not that a person did', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(PAGE)
    const mark = page.locator('.page-meta [data-mark="reviewed-by-agent"]')
    await expect(mark).toHaveText('Reviewed by the agent Hermes')
    await expect(page.locator('[data-mark="unreviewed"]')).toHaveCount(0)
    const note = page.locator('[data-agent-review]')
    await expect(note).toContainText('20 Oct 2026, 13:00')
    await expect(note).toContainText('key Hermes daily review of Hermes')
    await expect(note).toContainText(WHY)
    await expect(note).toContainText('No person has looked at it yet.')
    await expect(note.getByRole('link', { name: 'See the change' })).toHaveAttribute(
      'href',
      `${LIST}/chg_fx_agent`,
    )
    expect(await sizeOf(note.getByText(WHY))).toBeGreaterThanOrEqual(16)
    await audit(page, 'page')
    await page.setViewportSize({ width: 375, height: 800 })
    await noSideScroll(page)
    await spanish(page)
    await page.reload()
    await expect(mark).toHaveText('Revisada por el agente Hermes')
    await expect(note).toContainText('Ninguna persona la ha mirado todavía.')
    await expect(note.getByRole('link', { name: 'Ver el cambio' })).toBeVisible()
  })

  test('CA5: a member who is no curator reads the same on the page, without the link to the tray', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto(PAGE)
    await expect(page.locator('[data-agent-review]')).toContainText(WHY)
    await expect(page.locator('[data-agent-review] a')).toHaveCount(0)
  })

  test('CA5: the map, its «Unreviewed only», the list and search tell the two apart', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/wiki')
    const row = page.locator('.map-pages li', { hasText: 'agents/narrator' })
    await expect(row.locator('[data-mark="reviewed-by-agent"]')).toHaveText('Reviewed by an agent')
    await expect(row.locator('[data-mark="unreviewed"]')).toHaveCount(0)
    await page.getByLabel('Unreviewed only').check()
    await expect(row).toHaveCount(0)
    await expect(page.locator('.map-pages li')).toHaveCount(2)
    await page.goto('/b/growth/wiki/graph?view=list&q=narrator')
    const listed = page.locator('.graph-list tbody tr', { hasText: 'agents/narrator' })
    await expect(listed.locator('[data-mark="reviewed-by-agent"]')).toHaveText('Reviewed by an agent')
    await expect(listed.locator('[data-mark="unreviewed"]')).toHaveCount(0)
    await page.goto('/b/growth/wiki/graph?view=list&q=retention')
    const waiting = page.locator('.graph-list tbody tr', { hasText: 'audience/retention' })
    await expect(waiting.locator('[data-mark="unreviewed"]')).toHaveCount(1)
    await expect(waiting.locator('[data-mark="reviewed-by-agent"]')).toHaveCount(0)
    await page.keyboard.press('Control+k')
    const d = page.getByRole('dialog', { name: 'Search' })
    await d.getByLabel('Search for').fill('narrator')
    await d.getByLabel('Search for').press('Enter')
    const hit = d.getByRole('list', { name: 'Results' }).getByRole('listitem').first()
    await expect(hit.locator('[data-mark="reviewed-by-agent"]')).toBeVisible()
    await expect(hit.locator('[data-mark="unreviewed"]')).toHaveCount(0)
  })

  test('CA1: «Review later» lists what agents kept apart, with which agent and why', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(LIST)
    await page.getByRole('link', { name: 'Kept by an agent' }).click()
    await expect(page).toHaveURL(/state=kept_by_agent$/)
    const rows = page.locator('[data-review-list] > li')
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('The narrator agent')
    await expect(rows.first()).toContainText('Reviewed by the agent Hermes')
    await expect(rows.first()).toContainText(WHY)
    await audit(page, 'list')
    await page.setViewportSize({ width: 375, height: 800 })
    await noSideScroll(page)
    // What people kept does not count it.
    await page.goto(`${LIST}?state=kept`)
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('Annual plans')
    await spanish(page)
    await page.goto(`${LIST}?state=kept_by_agent`)
    await expect(page.getByRole('link', { name: 'Conservado por un agente' })).toBeVisible()
    await expect(rows.first()).toContainText('Revisado por el agente Hermes')
  })

  test('a curator keeps it too, and then it is a person’s; the agent’s review stays as history', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LIST}/chg_fx_agent`)
    const note = page.locator('[data-agent-review]')
    await expect(note).toContainText('Reviewed by the agent Hermes')
    await expect(note).toContainText(WHY)
    await expect(page.getByText('An agent reviewed it and no person has yet.')).toBeVisible()
    expect(await sizeOf(note)).toBeGreaterThanOrEqual(16)
    await audit(page, 'change')
    await page.getByRole('button', { name: 'Keep', exact: true }).click()
    await expect(page.getByText('Kept. Its pages count as reviewed.')).toBeVisible()
    await expect(note).toContainText('Reviewed by the agent Hermes')
    await page.goto(PAGE)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('[data-mark="reviewed-by-agent"]')).toHaveCount(0)
    await expect(page.locator('[data-mark="unreviewed"]')).toHaveCount(0)
  })

  test('a curator undoes what an agent kept', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LIST}/chg_fx_agent`)
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByText('Undone: 1 page back as they were.')).toBeVisible()
    await page.goto(`${LIST}?state=kept_by_agent`)
    await expect(page.locator('[data-review-list] > li')).toHaveCount(0)
  })
})
