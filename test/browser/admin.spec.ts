// The administration of service accounts (spec B6 «Admin», plan T047; PR25a), against the fixture API: each with its
// brains, main keys shown once, rotated and revoked, and the short keys live with their references. People and
// invitations are in the people manager (people.spec.ts).
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

test('reached from the account menu; its people are in the people manager, and it is closed to whoever is not one', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/')
  await page.getByRole('button', { name: /Account/ }).click()
  await page.locator('#account-menu').getByRole('link', { name: 'Administration' }).click()
  await expect(page).toHaveURL(/\/admin\/services$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Administration' })).toBeVisible()
  await page.goto('/admin/people')
  await expect(page).toHaveURL(/\/people$/)
  await scenario(context, baseURL as string, 'member')
  await page.goto('/')
  await page.getByRole('button', { name: /Account/ }).click()
  await expect(page.locator('#account-menu').getByRole('link', { name: 'Administration' })).toHaveCount(0)
  await page.goto('/admin/services')
  await expect(page.locator('[data-state="forbidden"]')).toContainText('Only the administration')
})

test.describe('administration: service accounts', () => {
  test('each with its brains, main keys and the short keys live, with their references', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/services')
    const svc = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Factory runner' })
      .first()
    await expect(svc).toContainText('Growth (contributor)')
    await expect(svc).toContainText('…F4ct')
    await expect(svc).toContainText('3 short keys live: run r_8kq2, step 3, run r_9zz1')
    const old = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Old importer' })
      .first()
    await expect(old).toContainText('deactivated')
    await audit(page, 'admin services')
  })

  test('create one: its main key is shown once, and gone once hidden', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/services')
    const form = page.getByRole('form', { name: 'New service account' })
    await form.getByLabel('Name').fill('Nightly import')
    await form.getByRole('checkbox', { name: 'Growth' }).check()
    await form.getByLabel('Role in Growth').selectOption('reader')
    await form.getByRole('button', { name: 'Create service account' }).click()
    const once = page.getByRole('region', { name: 'Main key of Nightly import' })
    await expect(once).toContainText('rscb_')
    await expect(once).toContainText('Shown only now')
    await expect(once.getByRole('button', { name: 'Copy the key' })).toBeFocused()
    const secret = (await once.locator('code').textContent()) ?? ''
    await once.getByRole('button', { name: 'Done, hide the key' }).click()
    await expect(page.getByText(secret)).toHaveCount(0)
    // The keyboard is not lost on the page: it lands on what the hiding says.
    await expect(
      page.getByRole('status').filter({ hasText: 'The key of Nightly import is hidden.' }),
    ).toBeFocused()
    const kept = await page.evaluate(
      () => JSON.stringify({ ...localStorage, ...sessionStorage }) + location.href + document.body.innerHTML,
    )
    expect(kept).not.toContain(secret)
    const row = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Nightly import' })
      .first()
    await expect(row).toContainText('Growth (reader)')
    await expect(row).toContainText(`…${secret.slice(-4)}`)
  })

  test('rotate: a new main key once, then the old one revoked after a second press', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/services')
    const svc = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Factory runner' })
      .first()
    await svc.getByRole('button', { name: 'New main key for Factory runner' }).click()
    const once = page.getByRole('region', { name: 'Main key of Factory runner' })
    await expect(once).toContainText('rscb_')
    await expect(once).toContainText('then revoke the old one')
    await once.getByRole('button', { name: 'Done, hide the key' }).click()
    // At most two main keys at once: the button says why it waits.
    await expect(svc.getByRole('button', { name: 'New main key for Factory runner' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    const oldKey = svc.getByRole('listitem').filter({ hasText: '…F4ct' })
    await oldKey.getByRole('button', { name: 'Revoke …F4ct' }).click()
    await expect(oldKey.getByRole('button', { name: 'Revoke …F4ct and its short keys' })).toBeFocused()
    await oldKey.getByRole('button', { name: 'Revoke …F4ct and its short keys' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Key …F4ct revoked.' })).toBeFocused()
    await expect(svc.getByRole('listitem').filter({ hasText: '…F4ct' })).toContainText('revoked')
  })

  test('a service account is deactivated in its own words, and the keyboard lands on what happened', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/services')
    const svc = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Factory runner' })
      .first()
    await svc.getByRole('button', { name: 'Deactivate Factory runner' }).click()
    const dialog = page.getByRole('dialog', { name: 'Deactivate Factory runner?' })
    await expect(dialog).toContainText('main keys stop working')
    await expect(dialog).not.toContainText('signed out')
    await expect(dialog).not.toContainText('connected apps')
    await dialog.getByRole('button', { name: 'Deactivate Factory runner' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Factory runner is deactivated.' })).toBeFocused()
    await expect(svc).toContainText('deactivated')
    // A new one that was never used says so in its words.
    const form = page.getByRole('form', { name: 'New service account' })
    await form.getByLabel('Name').fill('Fresh runner')
    await form.getByRole('button', { name: 'Create service account' }).click()
    await page
      .getByRole('region', { name: 'Main key of Fresh runner' })
      .getByRole('button', { name: 'Done, hide the key' })
      .click()
    const fresh = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Fresh runner' })
      .first()
    await expect(fresh).toContainText('never used')
    await expect(fresh).not.toContainText('signed in')
    // With its only key revoked, it says it has none working.
    await fresh.getByRole('button', { name: /^Revoke …/ }).click()
    await fresh.getByRole('button', { name: /and its short keys$/ }).click()
    await expect(fresh).toContainText('No main key: make one to use this account.')
  })

  test('a key shown is forgotten when the page goes to the back/forward cache', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/services')
    const svc = page
      .getByRole('region', { name: 'Service accounts' })
      .getByRole('listitem')
      .filter({ hasText: 'Factory runner' })
      .first()
    await svc.getByRole('button', { name: 'New main key for Factory runner' }).click()
    await expect(page.getByRole('region', { name: 'Main key of Factory runner' })).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await expect(page.getByRole('region', { name: 'Main key of Factory runner' })).toHaveCount(0)
  })
})

test.describe('administration: sizes', () => {
  for (const width of [320, 375] as const) {
    test(`at ${width} px nothing scrolls sideways`, async ({ page, context, baseURL }) => {
      await scenario(context, baseURL as string, 'signed-in')
      await page.setViewportSize({ width, height: 800 })
      for (const path of ['/admin/services']) {
        await page.goto(path)
        await expect(page.getByRole('heading', { level: 1, name: 'Administration' })).toBeVisible()
        await expect(page.getByRole('listitem').first()).toBeVisible()
        await noSideScroll(page)
      }
    })
  }
})
