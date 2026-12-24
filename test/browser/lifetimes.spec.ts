// How long entries last without use (spec rsc-brain-members-and-days), in Settings › Memory: one row per type
// of entry, from what lasts least to what lasts forever, with its days as a sentence, a switch for never and a
// bar to compare. What was changed says so until it is saved or discarded; the default shows only where it is
// not the value. Two curators at once, an error and being offline work as in the other parts.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const block = (page: Page) => page.getByRole('region', { name: 'How long entries last without use' })
const row = (page: Page, name: string) => block(page).locator('.life').filter({ hasText: name })
const days = (page: Page, type: string) => block(page).getByLabel(`Days for ${type}`)
const never = (page: Page, type: string) =>
  block(page).getByRole('switch', { name: `Never expires: ${type}` })
const save = (page: Page) => block(page).getByRole('button', { name: 'Save' })
const names = (page: Page) => block(page).locator('.life-name > span:first-child').allInnerTexts()

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  expect(
    r.violations.map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([])
}

async function open(page: Page) {
  await page.goto('/b/growth/settings/memory')
  await expect(days(page, 'steps')).toHaveValue('7')
}

test('nine rows, least to most; same boxes in line; a bar that grows with the days', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  expect(await names(page)).toEqual([
    'Steps',
    'Attempts',
    'Summaries',
    'Notes',
    'Learnings',
    'Decisions',
    'Facts',
    'Preferences',
    'Corrections',
  ])
  await expect(row(page, 'Steps')).toContainText('What an agent does as it goes')
  await expect(never(page, 'steps')).not.toBeChecked()
  await expect(never(page, 'decisions')).toBeChecked()
  const boxes = await block(page)
    .locator('.life-value input')
    .evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => `${r.x} ${r.width}`))
  expect(new Set(boxes).size).toBe(1)
  const bars = await block(page)
    .locator('.life-bar > span')
    .evaluateAll((all) =>
      all.map((e) => e.getBoundingClientRect().width / (e.parentElement?.getBoundingClientRect().width ?? 1)),
    )
  expect(bars[0]).toBeLessThan(bars[1] as number)
  expect(bars[3]).toBeLessThan(bars[4] as number)
  expect(bars[4]).toBeLessThan(0.95)
  expect(bars.at(-1)).toBeCloseTo(1, 2)
  // At its defaults nothing says so, and there is nothing to save.
  await expect(block(page)).not.toContainText('Default:')
  await expect(save(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(save(page)).toHaveAccessibleDescription('No changes to save.')
  await expect(block(page).getByRole('button', { name: 'Discard' })).toHaveCount(0)
})

test('a change is marked, says the default with a way back, and can be discarded', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  await days(page, 'steps').fill('400')
  await expect(row(page, 'Steps')).toContainText('Not saved')
  await expect(row(page, 'Steps')).toContainText('Default: 7')
  await expect(row(page, 'Attempts')).not.toContainText('Not saved')
  // It stays where it was while it is written.
  expect((await names(page))[0]).toBe('Steps')
  await expect(save(page)).not.toHaveAttribute('aria-disabled', 'true')
  await audit(page, 'a change')
  await row(page, 'Steps').getByRole('button', { name: 'Back to 7' }).click()
  await expect(days(page, 'steps')).toHaveValue('7')
  await expect(days(page, 'steps')).toBeFocused()
  await expect(row(page, 'Steps')).not.toContainText('Not saved')
  await expect(row(page, 'Steps')).not.toContainText('Default:')
  await days(page, 'steps').fill('9')
  await never(page, 'notes').check()
  await expect(days(page, 'notes')).toHaveValue('')
  await block(page).getByRole('button', { name: 'Discard' }).click()
  await expect(days(page, 'steps')).toHaveValue('7')
  await expect(days(page, 'notes')).toHaveValue('30')
  await expect(block(page).getByRole('status')).toHaveText('Changes discarded.')
  await expect(block(page).getByRole('status')).toBeFocused()
  await expect(save(page)).toHaveAttribute('aria-disabled', 'true')
})

test('never is a switch, by keyboard too: on empties the box, off brings the number back; saved, and in order next time', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const saves: Array<Record<string, unknown>> = []
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/wiki/settings')) saves.push(r.postDataJSON())
  })
  await open(page)
  await days(page, 'steps').focus()
  await page.keyboard.press('Tab')
  await expect(never(page, 'steps')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(never(page, 'steps')).toBeChecked()
  await expect(days(page, 'steps')).toHaveValue('')
  await page.keyboard.press('Space')
  await expect(days(page, 'steps')).toHaveValue('7')
  await never(page, 'steps').check()
  await never(page, 'decisions').uncheck()
  await expect(days(page, 'decisions')).toHaveValue('365')
  await expect(row(page, 'Decisions').getByRole('button', { name: 'Back to never' })).toBeVisible()
  await save(page).click()
  await expect(block(page).getByRole('status')).toHaveText('Saved.')
  expect(saves.at(-1)).toMatchObject({ entryLifetimes: { step: null, decision: 365 } })
  await expect(block(page)).not.toContainText('Not saved')
  expect((await names(page))[0]).toBe('Steps')
  await page.reload()
  await expect(never(page, 'steps')).toBeChecked()
  expect((await names(page))[0]).toBe('Attempts')
})

test('another curator saves meanwhile: theirs is shown, what was typed stays, what was not touched follows', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  await days(page, 'notes').fill('45')
  await s.settingsEdit('growth', { entryLifetimes: { note: 10, step: 3 } })
  await save(page).click()
  await expect(block(page).getByRole('alert')).toContainText('Someone changed this while you edited it.')
  await expect(block(page).locator('.theirs')).toContainText('Notes: 10')
  await expect(days(page, 'notes')).toHaveValue('45')
  await expect(days(page, 'steps')).toHaveValue('3')
  await expect(row(page, 'Steps')).not.toContainText('Not saved')
  await save(page).click()
  await expect(block(page).getByRole('status')).toHaveText('Saved.')
  await expect(block(page).getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(days(page, 'notes')).toHaveValue('45')
  await expect(days(page, 'steps')).toHaveValue('3')
})

const none = (page: Page) => expect(block(page).getByRole('alert')).toHaveCount(0)

test('leaving never never brings back half a number, nor one that was discarded', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  // Emptied by typing: the saved number comes back, not the 3 there was on the way.
  await days(page, 'notes').focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await expect(days(page, 'notes')).toHaveValue('3')
  await page.keyboard.press('Backspace')
  await expect(never(page, 'notes')).toBeChecked()
  await never(page, 'notes').uncheck()
  await expect(days(page, 'notes')).toHaveValue('30')
  // Switched on over a number just written: that number comes back.
  await days(page, 'notes').fill('45')
  await never(page, 'notes').check()
  await never(page, 'notes').uncheck()
  await expect(days(page, 'notes')).toHaveValue('45')
  // Discarded, it is gone.
  await block(page).getByRole('button', { name: 'Discard' }).click()
  await days(page, 'notes').fill('')
  await never(page, 'notes').uncheck()
  await expect(days(page, 'notes')).toHaveValue('30')
  await days(page, 'steps').fill('9')
  await days(page, 'steps').blur()
  await block(page).getByRole('button', { name: 'Discard' }).click()
  await never(page, 'steps').check()
  await never(page, 'steps').uncheck()
  await expect(days(page, 'steps')).toHaveValue('7')
})

test('a conflict that was discarded is not announced again', async ({ page, context, baseURL }) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  await days(page, 'notes').fill('45')
  await s.settingsEdit('growth', { entryLifetimes: { note: 10 } })
  await save(page).click()
  await expect(block(page).getByRole('alert')).toContainText('Someone changed this')
  await block(page).getByRole('button', { name: 'Discard' }).click()
  await expect(days(page, 'notes')).toHaveValue('10')
  await days(page, 'steps').fill('8')
  await expect(row(page, 'Steps')).toContainText('Not saved')
  await none(page)
})

test('two curators who write the same number are told there is nothing left to save', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  await days(page, 'notes').fill('45')
  await s.settingsEdit('growth', { entryLifetimes: { note: 45, step: 3 } })
  await save(page).click()
  const same = 'Someone else saved these same values: there is nothing left to save.'
  await expect(block(page).getByRole('status')).toHaveText(same)
  await expect(days(page, 'steps')).toHaveValue('3')
  await none(page)
  await days(page, 'facts').fill('8')
  await expect(row(page, 'Facts')).toContainText('Not saved')
  await none(page)
  await expect(block(page).locator('#lifetimes-said')).toBeEmpty()
})

test('a number written back while its save is on the way is kept', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  let answer = () => {}
  const held = new Promise<void>((ok) => {
    answer = ok
  })
  await page.route('**/wiki/settings', async (r) => {
    if (r.request().method() === 'PUT') await held
    await r.fallback()
  })
  await days(page, 'notes').fill('45')
  await save(page).click()
  await expect(block(page).getByRole('button', { name: 'Saving…' })).toBeVisible()
  await days(page, 'notes').fill('30')
  answer()
  await expect(save(page)).toBeVisible()
  await expect(row(page, 'Notes')).toContainText('Not saved')
  await expect(days(page, 'notes')).toHaveValue('30')
})

test('an error keeps what was typed; offline, saving is off and says why', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await open(page)
  await days(page, 'notes').fill('45')
  await page.route('**/wiki/settings', (r) =>
    r.request().method() === 'PUT'
      ? r.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'internal', message: 'It failed.', howToProceed: 'Try again.' },
          }),
        })
      : r.fallback(),
  )
  await save(page).click()
  await expect(block(page).getByRole('alert')).toContainText('It failed.')
  await expect(days(page, 'notes')).toHaveValue('45')
  await expect(row(page, 'Notes')).toContainText('Not saved')
  await block(page).getByRole('button', { name: 'Discard' }).click()
  await none(page)
  await days(page, 'notes').fill('45')
  await context.setOffline(true)
  await expect(save(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(save(page)).toHaveAccessibleDescription(/offline|connection/i)
})

for (const width of [320, 375, 768, 1100, 2560]) {
  test(`at ${width} px: whole, in line, and never too wide`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width, height: 900 })
    await open(page)
    await days(page, 'steps').fill('4000')
    await never(page, 'corrections').uncheck()
    await save(page).click()
    await expect(row(page, 'Steps')).toContainText('Write whole days from 1 to 3650')
    await expect(days(page, 'steps')).toBeFocused()
    await noSideScroll(page)
    const at = await block(page)
      .locator('.life')
      .evaluateAll((all) =>
        all.map((e) => {
          const box = (s: string) => (e.querySelector(s) as HTMLElement).getBoundingClientRect()
          return [box('.life-value input').x, box('.life-never').x, box('.life-value input').width].join(' ')
        }),
      )
    expect(new Set(at).size, 'the boxes and the switches are in line').toBe(1)
    const wide = await block(page)
      .locator('.life-list')
      .evaluate((e) => e.getBoundingClientRect().width)
    expect(wide).toBeLessThanOrEqual(1160)
    const small = await block(page)
      .locator('.life *')
      .evaluateAll((all) =>
        all
          .filter((e) => e.textContent?.trim() && !e.classList.contains('tag'))
          .map((e) => Number.parseFloat(getComputedStyle(e).fontSize))
          .filter((n) => n < 16),
      )
    expect(small, 'every word of a row at 16 px').toEqual([])
    await audit(page, `${width} px`)
  })
}
