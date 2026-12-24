// A change of the wiki in a real browser, against the fixture API (spec learning-memory A2, A4, B2; plan T010): its parts
// and their differences; Undo whole or by parts, where a part another part needs takes it along; a page written again
// since, undone only when the person chooses to overwrite it; the comment that teaches the agent; what an agent kept
// before v0.16, as history; the Protected switch on a page; the lifetimes by type in the brain's settings. Axe on every
// screen, reduced motion and 375 px. How one gets there, from the log: log-undo.spec.ts.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const LOG = '/b/growth/wiki/log'

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

test.describe('a change of the wiki', () => {
  test.use({ reducedMotion: 'reduce' })

  test('its parts, who, which key and which run; what an agent kept before v0.16 is told as history', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LOG}/chg_fx_intros`)
    await expect(page.locator('[data-part]')).toHaveCount(2)
    await expect(page.locator('[data-part="1"]')).toContainText('goes with «Ana»')
    await expect(page.locator('.change-what')).toContainText('by Eric with the key Claude Code laptop')
    // Applied is what a change is: no mark, and nothing to keep.
    await expect(page.locator('.title-row .tag')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toHaveCount(0)
    await audit(page, 'change')
    await page.goto(`${LOG}/chg_fx_numbers`)
    await expect(page.locator('.change-what')).toContainText('run_118')
    await page.goto(`${LOG}/chg_fx_agent`)
    const note = page.locator('[data-agent-review]')
    await expect(note).toContainText('Reviewed by the agent Hermes on 20 Oct 2026, 13:00')
    await expect(note).toContainText('key Hermes daily review of Hermes')
    await expect(note).toContainText('It matches the entry it cites and repeats no page.')
    await expect(page.getByRole('button', { name: 'Undo…' })).toBeVisible()
    await audit(page, 'kept by an agent')
    await page.setViewportSize({ width: 375, height: 800 })
    await noSideScroll(page)
    await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
    await page.reload()
    await expect(note).toContainText('Revisado por el agente Hermes')
  })

  test('Undo by parts: a part another needs takes it along; the comment goes with it', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await scenario(context, baseURL as string, 'signed-in')
    const undos: unknown[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/undo')) undos.push(r.postDataJSON())
    })
    await page.goto(`${LOG}/chg_fx_intros`)
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Only some parts').check()
    await dialog.getByLabel('people/ana').check()
    const needer = dialog.getByLabel('audience/retention')
    await expect(needer).toBeChecked()
    await expect(needer).toBeDisabled()
    await expect(dialog).toContainText('Goes too, because it needs «Ana».')
    await dialog.getByLabel('Comment (optional)').fill('Ana does not write intros; she writes scripts.')
    await audit(page, 'undo dialog')
    await noSideScroll(page)
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByText('Undone: 2 pages back as they were.')).toBeVisible()
    expect(undos).toEqual([{ parts: [0, 1], comment: 'Ana does not write intros; she writes scripts.' }])
    await expect(page.locator('[data-part="0"]')).toContainText('undone')
  })

  test('Undo over a page written again since: a conflict until the person chooses to overwrite', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LOG}/chg_fx_numbers`)
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    const alert = dialog.locator('[data-state="undo-conflict"]')
    await expect(alert).toContainText('Some pages changed after this change')
    await expect(alert).toContainText('Eric edited audience/retention after this change')
    await audit(page, 'undo conflict')
    await dialog.getByLabel('Undo over the later changes of audience/retention').check()
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByText('Undone: 1 page back as they were.')).toBeVisible()
  })

  test('a page: the Protected switch', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/pages/audience/retention')
    await expect(page.locator('[data-mark="protected"]')).toHaveCount(0)
    const sw = page.getByRole('switch', { name: 'Protected' })
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await audit(page, 'page')
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('[data-mark="protected"]')).toBeVisible()
    await expect(page.getByText('Protected. Agents’ changes to it now wait for a curator.')).toBeVisible()
    await sw.press('Space')
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    // A reader sees the marks, never the switch.
  })

  test('a member who is no curator sees no switch', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/b/growth/pages/product/pricing')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('switch')).toHaveCount(0)
  })

  test('settings: the lifetimes by type, saved', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const saves: Array<Record<string, unknown>> = []
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().endsWith('/wiki/settings')) saves.push(r.postDataJSON())
    })
    await page.goto('/b/growth/settings/memory')
    const life = page.getByRole('region', { name: 'How long entries last without use' })
    await expect(life.getByLabel('Days for notes')).toHaveValue('30')
    await life.getByLabel('Days for notes').fill('0')
    await life.getByRole('button', { name: 'Save' }).click()
    await expect(life).toContainText('Write whole days from 1 to 3650')
    await expect(life.getByLabel('Days for notes')).toBeFocused()
    await life.getByLabel('Days for notes').fill('')
    await life.getByRole('button', { name: 'Save' }).click()
    await expect(life.locator('#lifetimes-said')).not.toBeEmpty()
    expect(saves.at(-1)).toMatchObject({ entryLifetimes: { note: null } })
    await audit(page, 'settings agents')
  })
})
