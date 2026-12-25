// Spec canvas-ui CA1 and CA9, as the web redesign leaves them (CA31, CA34): at 1920×1080 every signed-in
// screen has the rail open (228px) the first time and its content spans at least 90% of the width the sheet
// gives; folded, the rail is 56px and that is remembered; its names show as tooltips on keyboard focus and
// Esc hides them; the brain switcher works by keyboard; nothing scrolls sideways at 1366×768, folded or open.
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'
import { ROWS } from './screens.ts'

const WIDE = { width: 1920, height: 1080 }
const SMALL = { width: 1366, height: 768 }
const SIGNED_IN = ROWS.filter((r) => !r.preset)

// How wide the content of the screen is drawn: from the leftmost to the rightmost thing that is painted in
// main (words, controls, pictures, and boxes with a ground or a frame of their own). A block that is only as
// wide as the page but paints nothing, or only a separating line, does not count.
async function contentSpan(page: Page): Promise<{ span: number; left: number; right: number }> {
  return page.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement
    let left = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    const take = (r: DOMRect) => {
      if (r.width < 1 || r.height < 1) return
      left = Math.min(left, r.left)
      right = Math.max(right, r.right)
    }
    // A box with a ground, or a line on two sides or more. A line on one side only (a separator, the line
    // under tabs) or anything under 4px tall (a rule) separates content; it is not content.
    const painted = (el: Element) => {
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.display === 'none') return false
      if (el.getBoundingClientRect().height < 4) return false
      const ground = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent'
      const sides = ['top', 'right', 'bottom', 'left'].filter(
        (s) =>
          Number.parseFloat(cs.getPropertyValue(`border-${s}-width`)) > 0 &&
          cs.getPropertyValue(`border-${s}-style`) !== 'none',
      ).length
      return ground || sides > 1 || /^(IMG|SVG|CANVAS|INPUT|SELECT|TEXTAREA|BUTTON|svg)$/.test(el.tagName)
    }
    for (const el of main.querySelectorAll('*')) {
      if (el.closest('dialog:not([open])')) continue
      if (painted(el)) take(el.getBoundingClientRect())
    }
    const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim()) continue
      const parent = n.parentElement
      if (!parent || parent.closest('.sr-only, dialog:not([open])')) continue
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) take(r)
    }
    return { span: right - left, left, right }
  })
}

// The width inside the sheet: its own width less its 24px padding on each side.
async function sheetInner(page: Page): Promise<number> {
  return page.locator('main#main').evaluate((el) => {
    const cs = getComputedStyle(el)
    return el.clientWidth - Number.parseFloat(cs.paddingLeft) - Number.parseFloat(cs.paddingRight)
  })
}

async function railWidth(page: Page): Promise<number> {
  return page.locator('header.rail').evaluate((el) => el.getBoundingClientRect().width)
}

for (const row of SIGNED_IN) {
  test(`CA1 at 1920×1080, ${row.name}: rail 228px and content over 90% of the sheet`, async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize(WIDE)
    await page.goto(row.path)
    if (row.seed) await row.seed(s)
    await expect(row.ready(page)).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await railWidth(page)).toBeCloseTo(228, 0)
    const { span } = await contentSpan(page)
    const room = await sheetInner(page)
    expect(span, `${row.name} spans ${Math.round(span)}px of ${room}`).toBeGreaterThanOrEqual(0.9 * room)
  })
}

test('open at first, the rail is 228px with the names; folded it is 56px, and stays folded after a reload', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  await page.goto('/b/growth')
  const nav = page.getByRole('navigation', { name: 'Sections of this brain' })
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  const fold = page.getByRole('button', { name: 'Collapse the side bar' })
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  expect(await railWidth(page)).toBeCloseTo(228, 0)
  expect((await nav.getByText('Wiki', { exact: true }).boundingBox())?.width ?? 0).toBeGreaterThan(20)
  await fold.click()
  const toggle = page.getByRole('button', { name: 'Expand the side bar' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  // Folded, a name is in the page for screen readers but not drawn.
  expect((await nav.getByText('Wiki', { exact: true }).boundingBox())?.width ?? 0).toBeLessThanOrEqual(1)
  await page.reload()
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  expect(await railWidth(page)).toBeCloseTo(56, 0)
  // Opened again, and remembered open.
  await page.getByRole('button', { name: 'Expand the side bar' }).click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  await page.reload()
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  expect(await railWidth(page)).toBeCloseTo(228, 0)
})

test('folded, a name shows as a tooltip on keyboard focus and on hover; Esc hides it', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() => localStorage.setItem('rscb.rail', 'folded'))
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  await page.goto('/b/growth')
  const nav = page.getByRole('navigation', { name: 'Sections of this brain' })
  const wiki = nav.getByRole('link', { name: 'Wiki' })
  const tip = wiki.locator('.rail-label')
  await expect(wiki).toBeVisible()
  const shown = async () => ((await tip.boundingBox())?.width ?? 0) > 20
  // Keyboard: Tab from the link before it.
  await nav.getByRole('link', { name: /^To review/ }).focus()
  await page.keyboard.press('Tab')
  await expect(wiki).toBeFocused()
  await expect.poll(shown).toBe(true)
  const box = await tip.boundingBox()
  const rail = await page.locator('header.rail').boundingBox()
  expect(box?.x ?? 0, 'the tooltip is beside the rail, not over it').toBeGreaterThanOrEqual(
    (rail?.x ?? 0) + (rail?.width ?? 0),
  )
  await page.keyboard.press('Escape')
  await expect.poll(shown).toBe(false)
  await expect(wiki).toBeFocused()
  // The next item shows its own.
  await page.keyboard.press('Tab')
  const journal = nav.getByRole('link', { name: 'Journal' })
  await expect(journal).toBeFocused()
  await expect
    .poll(async () => ((await journal.locator('.rail-label').boundingBox())?.width ?? 0) > 20)
    .toBe(true)
  // Hover.
  await page.locator('main').click({ position: { x: 600, y: 600 } })
  await nav.getByRole('link', { name: 'Health' }).hover()
  await expect
    .poll(
      async () =>
        ((await nav.getByRole('link', { name: 'Health' }).locator('.rail-label').boundingBox())?.width ?? 0) >
        20,
    )
    .toBe(true)
  await page.keyboard.press('Escape')
  await expect
    .poll(
      async () =>
        ((await nav.getByRole('link', { name: 'Health' }).locator('.rail-label').boundingBox())?.width ?? 0) >
        20,
    )
    .toBe(false)
})

test('the brain switcher opens, leads to another brain and closes by keyboard', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  await page.goto('/b/growth')
  const switcher = page.getByRole('button', { name: /Growth.*switch brain/ })
  await expect(switcher).toHaveAttribute('aria-expanded', 'false')
  await switcher.focus()
  await page.keyboard.press('Enter')
  await expect(switcher).toHaveAttribute('aria-expanded', 'true')
  const menu = page.locator('#brain-switcher')
  await expect(menu.getByRole('link', { name: 'Growth' })).toHaveAttribute('aria-current', 'page')
  await expect(menu.getByRole('link', { name: 'All brains' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(switcher).toBeFocused()
  await page.keyboard.press('Enter')
  const other = menu.getByRole('link', { name: 'Support' })
  await other.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/b\/support$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Support' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Support.*switch brain/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
})

for (const state of ['folded', 'open'] as const) {
  test(`at 1366×768, ${state}, no screen scrolls sideways and the rail's foot is in view`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    await context.addInitScript((r) => localStorage.setItem('rscb.rail', r), state)
    const s = await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize(SMALL)
    for (const row of SIGNED_IN) {
      await page.goto(row.path)
      if (row.seed) await row.seed(s)
      await expect(row.ready(page)).toBeVisible()
      await noSideScroll(page)
      expect(await railWidth(page)).toBeCloseTo(state === 'open' ? 228 : 56, 0)
      const toggle = page.locator('.rail-toggle')
      const box = await toggle.boundingBox()
      expect((box?.y ?? 9999) + (box?.height ?? 0), `${row.name}: the rail's foot fits`).toBeLessThanOrEqual(
        SMALL.height,
      )
    }
  })
}

// B9, as the charts have it (spec overview-charts): on a wide screen what waits for a person has its row, the figures
// have theirs, and under them come the use with the state of the pages beside it, then the map with who uses it and the health.
test('at 1920×1080 the overview shows what waits and its figures in a row each, and its charts side by side', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  await page.goto('/b/growth')
  const at = async (name: string) => {
    const part = page.getByRole('region', { name, exact: true })
    await expect(part).toBeVisible()
    return (await part.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
  }
  for (const [left, right] of [
    ['Use', 'State of the pages'],
    ['Map of the wiki', 'Who uses it'],
    ['Most read', 'Growth of the wiki'],
    ["Today's sessions", 'Proposals waiting for approval'],
  ] as const) {
    const [l, r] = [await at(left), await at(right)]
    expect(Math.abs(l.y - r.y), `${right} beside ${left}`).toBeLessThanOrEqual(2)
    expect(l.x + l.width).toBeLessThan(r.x)
  }
  const tiles = page.getByRole('region', { name: 'In numbers' }).getByRole('listitem')
  await expect(tiles).toHaveCount(7)
  await expect(tiles.first()).toContainText('proposals waiting for approval')
  const tops = await tiles.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(new Set(tops.slice(0, 2)).size, 'one row of what waits').toBe(1)
  expect(new Set(tops.slice(2)).size, 'one row of figures').toBe(1)
  expect(tops[2]).toBeGreaterThan(tops[0] as number)
  const widths = await tiles.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width))
  expect(Math.min(...widths), 'the tiles share the width').toBeGreaterThan(175)
})

// Review R2: on a tablet the open rail covers the screen, so it is open for the moment only: never brought
// back by a reload, and closed by a move to another screen, Esc and a click outside it.
test('on a tablet the open rail is for the moment: not remembered, closed by a move, Esc or a click outside', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('rscb.rail', 'open')
      sessionStorage.setItem('seeded', '1')
    }
  })
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 900, height: 800 })
  await page.goto('/b/growth')
  const nav = page.getByRole('navigation', { name: 'Sections of this brain' })
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  expect(await railWidth(page), 'a remembered open rail is not brought back on a tablet').toBeCloseTo(56, 0)
  const expand = page.getByRole('button', { name: 'Expand the side bar' })
  await expand.click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  await page.keyboard.press('Escape')
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  await expand.click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  await page.mouse.click(800, 400)
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  await expand.click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  await nav.getByRole('link', { name: 'Wiki' }).click()
  await expect(page).toHaveURL(/\/b\/growth\/wiki$/)
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  // Review A6: Esc in a menu of the open rail closes the menu only; the rail stays open.
  await expand.click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  const switcher = page.getByRole('button', { name: /Growth.*switch brain/ })
  await switcher.click()
  await expect(switcher).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(switcher).toHaveAttribute('aria-expanded', 'false')
  expect(await railWidth(page), 'the rail stays open').toBeCloseTo(228, 0)
  await page.keyboard.press('Escape')
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  // Review A2: Tab out of the open rail (its last stop is the button that folds it) folds it.
  await expand.click()
  await expect.poll(() => railWidth(page)).toBeCloseTo(228, 0)
  // The last stop of the rail is the version.
  await page.getByRole('link', { name: 'Version v0.1.0' }).focus()
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('#rail')))).toBe(false)
  await expect.poll(() => railWidth(page)).toBeCloseTo(56, 0)
  await expand.click()
  await page.reload()
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  expect(await railWidth(page)).toBeCloseTo(56, 0)
  // The wide screen's choice is left as it was.
  expect(await page.evaluate(() => localStorage.getItem('rscb.rail'))).toBe('open')
})

// Review R1: in a window under 760px tall the sections scroll inside the rail; the scroll must not cut off
// the tooltips beside the rail, nor the bar that marks the current section at its left edge.
test('at 1366×650 the folded rail scrolls its sections without cutting off a tooltip or the current pill', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() => localStorage.setItem('rscb.rail', 'folded'))
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 1366, height: 650 })
  await page.goto('/b/growth/wiki')
  const nav = page.getByRole('navigation', { name: 'Sections of this brain' })
  const wiki = nav.getByRole('link', { name: 'Wiki' })
  await expect(wiki).toHaveAttribute('aria-current', 'page')
  await wiki.focus()
  const tip = wiki.locator('.rail-label')
  await expect.poll(async () => ((await tip.boundingBox())?.width ?? 0) > 20).toBe(true)
  // What is drawn at the middle of the tooltip and at the current bar is that item, not the screen behind.
  const seen = await wiki.evaluate((link) => {
    const label = link.querySelector('.rail-label') as HTMLElement
    const t = label.getBoundingClientRect()
    const l = link.getBoundingClientRect()
    const atTip = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2)
    const atPill = document.elementFromPoint(l.left + 3, l.top + l.height / 2)
    return { tip: Boolean(atTip && link.contains(atTip)), pill: Boolean(atPill && link.contains(atPill)) }
  })
  expect(seen.tip, 'the tooltip is drawn whole').toBe(true)
  expect(seen.pill, 'the current pill is drawn').toBe(true)
  // Review A6: the room the scroll box takes beside the rail lets the pointer through to the screen.
  await page.locator('main').click({ position: { x: 600, y: 10 } })
  const through = await wiki.evaluate((link) => {
    const rail = (document.querySelector('header.rail') as HTMLElement).getBoundingClientRect()
    const l = link.getBoundingClientRect()
    const at = document.elementFromPoint(rail.right + 150, l.top + l.height / 2)
    return Boolean(at?.closest('main'))
  })
  expect(through, '150 px right of the rail is the screen').toBe(true)
})

// Review R5, as the web redesign leaves it (CA12): inside a section (a page of the wiki under Wiki) the
// section is marked by the grey pill and aria-current, never by the colour of its icon alone; no accent bar.
test('folded, a section the screen is inside is marked by the grey pill, not by colour alone', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addInitScript(() => localStorage.setItem('rscb.rail', 'folded'))
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  await page.goto('/b/growth/pages/audience/retention')
  const wiki = page
    .getByRole('navigation', { name: 'Sections of this brain' })
    .getByRole('link', { name: 'Wiki' })
  await expect(wiki).toHaveAttribute('aria-current', 'true')
  const look = await wiki.evaluate((el) => ({
    bar: getComputedStyle(el, '::before').content,
    ground: getComputedStyle(el).backgroundColor,
    rail: getComputedStyle(el.closest('.rail') as Element).backgroundColor,
  }))
  expect(look.bar).toBe('none')
  expect(look.ground).not.toBe(look.rail)
  expect(look.ground).not.toBe('rgba(0, 0, 0, 0)')
})

// Review R3: the measure can fail. A screen whose content is held to 720px (a mutant) must read under 90%,
// even when a line that only separates (a rule, the line under tabs) still spans the width: such a line
// does not count as content.
test('the width measure fails a screen held to 720px', async ({ page, context, baseURL }) => {
  test.setTimeout(240_000)
  const s = await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize(WIDE)
  for (const row of SIGNED_IN) {
    await page.goto(row.path)
    if (row.seed) await row.seed(s)
    await expect(row.ready(page)).toBeVisible()
    // The page held to 720px, with a separating line (one side, 1px) still across the whole width.
    await page.locator('main').evaluate((main) => {
      const pg = main.querySelector(':scope > .page') as HTMLElement
      pg.style.setProperty('max-width', '720px', 'important')
      const line = document.createElement('div')
      line.style.setProperty('border-bottom', '1px solid currentColor')
      line.style.setProperty('height', '12px')
      main.append(line)
    })
    // A drawing takes its new width when it is told that its box changed, a frame or two later (ui/charts.tsx).
    const room = await sheetInner(page)
    await expect
      .poll(async () => (await contentSpan(page)).span, {
        message: `${row.name} held to 720px`,
        timeout: 5000,
      })
      .toBeLessThan(0.9 * room)
  }
})
