// A page's title holds up to 700 characters (spec rsc-brain-search-at-scale, CA10): its page shows it whole; wherever it
// is one of many it shows two lines, with the whole of it on hover; and nothing scrolls sideways, on a phone or not.
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const ADDRESS = '/b/growth/pages/audience/retention'
const LONG = `${'Rule on the use, the upkeep and the inspection of the common stores and of whoever works in them, '.repeat(6)}and the societat`
const SHOTS = process.env.SHOTS_DIR

test.describe('a title of six hundred characters', () => {
  for (const size of [
    { width: 375, height: 812 },
    { width: 1440, height: 900 },
  ])
    test(`at ${size.width} px`, async ({ page, context, baseURL }) => {
      expect(LONG.length).toBeGreaterThan(600)
      await page.setViewportSize(size)
      await scenario(context, baseURL as string, 'signed-in')
      const shot = async (name: string) => {
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/long-title-${name}-${size.width}.png` })
      }
      const twoLines = async (link: import('@playwright/test').Locator) => {
        await expect(link).toHaveAttribute('title', LONG)
        const box = await link.evaluate((el) => ({
          lines: el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight),
          hidden: el.scrollHeight > el.clientHeight,
        }))
        expect(box.lines).toBeLessThan(2.3)
        expect(box.hidden).toBe(true)
        await noSideScroll(page)
      }
      // Written in the form, which takes it.
      await page.goto(`${ADDRESS}?view=edit`)
      await page.getByLabel('Title', { exact: true }).fill(LONG)
      await noSideScroll(page)
      await page.getByRole('button', { name: 'Save changes' }).click()
      // The page: whole.
      const head = page.getByRole('heading', { level: 1, name: LONG })
      await expect(head).toBeVisible()
      expect(await head.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      await noSideScroll(page)
      await shot('page')
      // The map, the list, the graph's panel, the pages it is linked with, and a search.
      const link = page.getByRole('link', { name: LONG, exact: true }).first()
      await page.goto('/b/growth/wiki')
      await twoLines(link)
      await shot('map')
      await page.goto('/b/growth/wiki?sort=title')
      await twoLines(page.locator('.lib-row', { hasText: LONG }).locator('.clip'))
      await shot('pages')
      await page.goto('/b/growth/wiki/graph?view=list')
      await twoLines(link)
      await shot('list')
      await page.goto('/b/growth/pages/audience/intros')
      // Named in the text of another page: its start.
      const named = page.locator('.prose a.wikilink').first()
      await expect(named).toHaveAttribute('title', LONG)
      expect(((await named.textContent()) ?? '').length).toBeLessThanOrEqual(80)
      await twoLines(page.locator('a.clip').first())
      await page.goto('/b/growth/wiki')
      await page.keyboard.press('ControlOrMeta+k')
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Search for').fill('societat')
      await dialog.getByLabel('Search for').press('Enter')
      await twoLines(dialog.getByRole('link', { name: LONG, exact: true }))
      await shot('search')
    })
})

test('the form of a new page and the edit of a proposed change take it too', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const paste = async (field: import('@playwright/test').Locator) => {
    await field.fill('')
    await field.focus()
    await page.keyboard.insertText(LONG) // As pasted: a limit of the field would cut it.
    await expect(field).toHaveValue(LONG)
  }
  await page.goto('/b/growth/wiki/new')
  await paste(page.getByLabel('Title', { exact: true }))
  await page.goto('/b/growth/proposals/prp_growth1')
  await page
    .getByRole('button', { name: /^Edit change \d+$/ })
    .nth(1)
    .click()
  await paste(page.getByLabel('Title').first())
})
