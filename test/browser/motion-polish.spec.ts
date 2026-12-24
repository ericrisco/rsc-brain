import { expect, noSideScroll, scenario, test } from './fixture.ts'

for (const height of [900, 600]) {
  test(`the sidebar stays reachable in a ${height}px window`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width: 1440, height })
    await page.goto('/b/growth')
    const rail = page.locator('.rail')
    const nav = rail.locator('.rail-nav')
    await expect(nav).toBeVisible()
    const settings = nav.getByRole('link', { name: 'Settings' })
    await settings.focus()
    await expect(settings).toBeFocused()
    const within = await settings.evaluate((el) => {
      const nav = el.closest('.rail-nav')?.getBoundingClientRect(),
        r = el.getBoundingClientRect()
      return !!nav && r.top >= nav.top - 1 && r.bottom <= nav.bottom + 1
    })
    expect(within).toBe(true)
    const foot = rail.locator('.rail-foot')
    const separation = await foot.evaluate((el) => {
      const style = getComputedStyle(el)
      const navBox = el.previousElementSibling?.getBoundingClientRect()
      const footBox = el.getBoundingClientRect()
      return { border: style.borderTopWidth, gap: footBox.top - (navBox?.bottom ?? footBox.top) }
    })
    expect(parseFloat(separation.border)).toBeGreaterThan(0)
    expect(separation.gap).toBeGreaterThanOrEqual(8)
    const account = rail.getByRole('button', { name: /Account/ })
    const box = await account.boundingBox()
    expect(box).not.toBeNull()
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height)
    await account.click()
    await expect(rail.getByRole('group', { name: 'Mode' })).toBeVisible()
    await noSideScroll(page)
  })
}

test('a brain hover has a rounded inset surface and favorite remains clickable', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await page.goto('/')
  const row = page.locator('.directory .cards > li').first()
  await expect(row).toBeVisible()
  await row.hover({ position: { x: 10, y: 10 } })
  await expect.poll(() => row.evaluate((e) => getComputedStyle(e, '::before').opacity)).toBe('1')
  const surface = await row.evaluate((e) => {
    const s = getComputedStyle(e, '::before')
    return { radius: s.borderRadius, inset: s.inset, background: getComputedStyle(e).backgroundColor }
  })
  expect(surface.radius).toBe('12px')
  expect(surface.inset).toContain('3px')
  expect(surface.background).toBe('rgba(0, 0, 0, 0)')
  const favorite = row.getByRole('button', { name: /Favorite/ })
  await favorite.click()
  await expect(favorite).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/\/$/)
})

for (const width of [390, 1000]) {
  test(`brain details do not overlap when stacked at ${width}px`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const row = page.locator('.directory .cards > li').first()
    await expect(row).toBeVisible()
    const boxes = await row
      .locator(':scope > .card-head, :scope > .directory-role, :scope > p')
      .evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect()
          return { top: r.top, bottom: r.bottom, text: e.textContent }
        }),
      )
    for (let i = 1; i < boxes.length; i++)
      expect(boxes[i]?.top, `overlap: ${boxes[i - 1]?.text} / ${boxes[i]?.text}`).toBeGreaterThanOrEqual(
        (boxes[i - 1]?.bottom ?? 0) - 1,
      )
    await noSideScroll(page)
  })
}

for (const reduced of [false, true]) {
  test(`route transition respects motion preference: reduced=${reduced}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await page.addInitScript(() => {
      const original = Element.prototype.animate
      Element.prototype.animate = function (...args) {
        if (this.matches('#main .page')) document.documentElement.dataset.pageMotion = 'played'
        return original.apply(this, args)
      }
    })
    await page.goto('/')
    await page.locator('.directory .card-head a').first().click()
    await expect(page).toHaveURL(/\/b\//)
    if (reduced) await expect(page.locator('html')).not.toHaveAttribute('data-page-motion', 'played')
    else await expect(page.locator('html')).toHaveAttribute('data-page-motion', 'played')
    await expect(page.locator('#main')).toBeVisible()
  })
}

test('reduced motion keeps feedback without spatial animation', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const row = page.locator('.directory .cards > li').first()
  await row.hover({ position: { x: 10, y: 10 } })
  const style = await row.evaluate((e) => {
    const s = getComputedStyle(e, '::before')
    return { opacity: s.opacity, transform: s.transform, duration: s.transitionDuration }
  })
  expect(style.opacity).toBe('1')
  expect(style.transform).toBe('none')
  expect(parseFloat(style.duration)).toBeLessThan(0.01)
})
