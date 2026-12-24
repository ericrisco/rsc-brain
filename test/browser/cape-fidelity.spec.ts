import AxeBuilder from '@axe-core/playwright'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

for (const width of [390, 1440])
  test(`review desk has no serious accessibility violations at ${width}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/review')
    await expect(page.locator('.queue-rows a').first()).toBeVisible()
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(
      result.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([])
  })

test('desktop review opens the oldest change and keeps the context while navigating', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/review')
  await expect(page.locator('.queue-rows a[aria-current="page"]')).toBeVisible()
  await expect(page.locator('.queue-return')).toContainText('Growth')
  const oldPath = page.url()
  await page.getByRole('link', { name: 'Next change' }).click()
  await expect.poll(() => page.url()).not.toBe(oldPath)
  await expect(page.locator('.queue-rows a[aria-current="page"]')).toBeVisible()
  await noSideScroll(page)
})

test('review filters and fixed decisions remain usable on a phone', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/review')
  await page.getByRole('button', { name: 'Filters' }).click()
  await page.getByRole('searchbox', { name: 'Filter by title or author' }).fill('hooks')
  await page.locator('.queue-rows a').first().click()
  await expect(page.locator('.proposal-view')).toBeVisible()
  const actions = page.locator('.decide-actions')
  await expect(actions).toBeVisible()
  const box = await actions.boundingBox()
  expect(box?.height).toBeLessThan(200)
  await noSideScroll(page)
})
