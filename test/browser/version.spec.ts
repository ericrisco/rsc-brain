// The version, on every screen: its foot in the side bar says which one runs; a newer one is announced
// there to everyone, and leads the administration to the button; a member learns who updates it; a page left open while
// the server was updated offers to reload. In the side bar open, folded, and in the menu of a phone.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

const edit = (baseURL: string, id: string, change: Record<string, unknown>) =>
  fetch(`${baseURL}/__fixture/scenarios/${id}/admin-edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(change),
  })
const NEWER = { latest: 'v0.2.0', notes: '- Faster search.', checkedAt: '2026-10-29T08:00:00.000Z' }
const rail = (page: Page) => page.locator('#rail')

async function audit(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([])
}

test.describe('the version', () => {
  test('the side bar says which one runs, on every screen, and opens its page', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    await edit(baseURL as string, s.id, {
      release: { latest: 'v0.1.0', notes: '', checkedAt: '2026-10-29T08:00:00.000Z' },
    })
    for (const path of ['/', '/b/growth', '/b/growth/wiki', '/people']) {
      await page.goto(path)
      await expect(rail(page).getByRole('link', { name: 'Version v0.1.0' })).toBeInViewport()
    }
    await rail(page).getByRole('link', { name: 'Version v0.1.0' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Version' })).toBeVisible()
    await expect(page.locator('main')).toContainText('Version v0.1.0 is running. This is the newest.')
  })

  test('a newer one: the administration goes from the side bar to the button, and updates', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    await edit(baseURL as string, s.id, { release: NEWER, update: { mode: 'on' } })
    await page.goto('/b/growth')
    const news = rail(page).getByRole('link', { name: 'Update to v0.2.0 Now on v0.1.0' })
    await expect(news).toBeInViewport()
    await news.click()
    await expect(page.locator('main')).toContainText(
      'Version v0.1.0 is running. Version v0.2.0 is available.',
    )
    // What changes is open, without a click.
    await expect(page.locator('main')).toContainText('Faster search.')
    await audit(page)
    // The button is on: nothing explains how to turn it on.
    await expect(page.getByRole('heading', { name: 'Update with a button' })).toHaveCount(0)
    await page.locator('main').getByRole('button', { name: 'Update to v0.2.0' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Your password').fill(PASSWORD)
    await page.keyboard.press('Enter')
    await expect(page.locator('main')).toContainText('waits for the updater')
  })

  test('with the button off: the one command that turns it on, to copy, and what it means', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    await edit(baseURL as string, s.id, { release: NEWER })
    await page.goto('/version')
    await expect(page.getByRole('heading', { name: 'Update with a button' })).toBeVisible()
    await expect(page.locator('main')).toContainText('sh rsc-brain.sh web-updates enable')
    await expect(page.locator('main')).toContainText('controls Docker on that server')
    await expect(page.locator('main').getByRole('button', { name: /^Update to/ })).toHaveCount(0)
    await audit(page)
  })

  test('a member learns that it is out and who updates it, and is offered no button and no command', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'member')
    await edit(baseURL as string, s.id, { release: NEWER, update: { mode: 'on' } })
    const asked: string[] = []
    page.on('request', (r) => asked.push(new URL(r.url()).pathname))
    await page.goto('/')
    await rail(page).getByRole('link', { name: 'v0.2.0 is out Now on v0.1.0' }).click()
    await expect(page.locator('main')).toContainText('Version v0.2.0 is available.')
    await expect(page.locator('main')).toContainText('An administrator updates it:')
    await expect(page.locator('main').getByRole('button')).toHaveCount(0)
    await expect(page.locator('main')).not.toContainText('rsc-brain.sh')
    expect(asked.filter((p) => p.startsWith('/v1/admin'))).toEqual([])
  })

  test('the server was updated while the page was open: the side bar offers to reload it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    let installed = 'v0.1.0'
    await page.route('**/v1/me', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      body.installation.version = { installed, latest: installed, newer: false, checkedAt: null }
      await route.fulfill({ response: res, json: body })
    })
    await page.goto('/')
    await expect(rail(page).getByRole('link', { name: 'Version v0.1.0' })).toBeVisible()
    installed = 'v0.2.0'
    await rail(page).getByRole('link', { name: 'People', exact: true }).click()
    await rail(page).getByRole('button', { name: 'Reload the page Updated to v0.2.0' }).click()
    await expect(rail(page).getByRole('link', { name: 'Version v0.2.0' })).toBeVisible()
  })

  test('folded, its name is a tooltip; on a phone it is in the menu; at 320 px nothing slides', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    await edit(baseURL as string, s.id, { release: NEWER })
    await page.goto('/b/growth')
    await rail(page).getByRole('button', { name: 'Collapse the side bar' }).click()
    const news = rail(page).getByRole('link', { name: 'Update to v0.2.0 Now on v0.1.0' })
    await news.hover()
    await expect(news.getByText('Update to v0.2.0')).toBeInViewport()
    // The two lines have room: the tooltip is as wide as what it says.
    for (const at of [news, rail(page).locator('.switcher-button')]) {
      await at.hover()
      const width = async () => (await at.locator('.rail-label').boundingBox())?.width ?? 0
      await expect.poll(width).toBeGreaterThan(80)
    }
    await page.setViewportSize({ width: 320, height: 640 })
    for (const path of ['/', '/b/growth']) {
      await page.goto(path)
      await page.getByRole('button', { name: 'Menu' }).click()
      await expect(
        page.getByRole('dialog').getByRole('link', { name: 'Update to v0.2.0 Now on v0.1.0' }),
      ).toBeVisible()
    }
    await page
      .getByRole('dialog')
      .getByRole('link', { name: /^Update to/ })
      .click()
    await expect(page.getByRole('heading', { level: 1, name: 'Version' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await noSideScroll(page)
  })
})
