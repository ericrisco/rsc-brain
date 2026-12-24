// Spec B6 CA16 (for the screens of PR17): an automatic accessibility audit finds nothing serious or
// critical, in the dark theme and in the light one. And the web answers with the headers of plan §0.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, INVITE, RESET, scenario, test } from './fixture.ts'

// WCAG A and AA, and the best-practice rules (a dialog without a name, a page without one main landmark
// or level-one heading, content outside a landmark): serious and critical ones fail the test.
async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

for (const theme of ['light', 'dark', 'contrast'] as const) {
  test(`signed-out screens, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    for (const path of [
      '/sign-in',
      '/reset',
      `/reset#token=${RESET}`,
      `/invite#token=${INVITE}`,
      '/invite',
    ]) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('alert')).first()).toBeVisible()
      await audit(page, `${theme} ${path}`)
    }
    await page.goto('/sign-in')
    await page.getByLabel('Email').fill('eric@example.test')
    await page.getByLabel('Password').fill('wrong one here')
    await page.getByLabel('Password').press('Enter')
    await expect(page.getByRole('alert')).toBeVisible()
    await audit(page, `${theme} sign-in with an error`)
  })

  // The graph (PR22): the canvas with its inspector and communities open, and the list, in both themes.
  test(`the graph and its list, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/b/growth/wiki/graph')
    await expect(page.locator('canvas.graph-canvas[data-settled]')).toHaveCount(1, { timeout: 20_000 })
    await page.locator('canvas.graph-canvas').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('link', { name: 'Open page' })).toBeVisible()
    // The Communities panel folds when the inspector opens; opened again, with its boxes, it is audited too.
    await page.getByText('Communities', { exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Select all' })).toBeVisible()
    await audit(page, `${theme} graph`)
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await expect(page.getByRole('table', { name: /Pages of the wiki/ }).locator('tbody tr')).toHaveCount(50)
    await audit(page, `${theme} graph list`)
  })

  test(`first run, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'fresh')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/setup')
    await expect(page.getByRole('heading', { name: 'Set up rsc-brain' })).toBeVisible()
    await audit(page, `${theme} setup`)
  })

  test(`first run installed with rsc-factory, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'fresh', {}, { companion: true })
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/setup')
    await expect(page.getByRole('heading', { name: 'Finish the setup in rsc-factory' })).toBeVisible()
    await audit(page, `${theme} setup waiting for rsc-factory`)
  })

  test(`signed-in screens and dialogs, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Growth' })).toBeVisible()
    await audit(page, `${theme} home`)
    await page.goto('/b/growth')
    await expect(page.getByRole('heading', { name: 'Growth', exact: true })).toBeVisible()
    await audit(page, `${theme} brain`)
    await page.keyboard.press('?')
    // Each dialog has its name, and is open before it is audited.
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
    await audit(page, `${theme} help`)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.locator('html[data-keys="on"]').waitFor({ state: 'attached' })
    await page.keyboard.press('Control+k')
    const search = page.getByRole('dialog', { name: 'Search' })
    await expect(search).toBeVisible()
    await audit(page, `${theme} search`)
    await search.getByLabel('Search for').fill('retention')
    await search.getByLabel('Search for').press('Enter')
    await expect(search.getByText(/\d+ results/)).toBeVisible()
    await audit(page, `${theme} search with results`)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'Menu' }).click()
    await expect(page.getByRole('dialog', { name: 'Growth' })).toBeVisible()
    await audit(page, `${theme} brain menu`)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: /Account/ }).click()
    await audit(page, `${theme} account menu`)
  })
}

// The screens of PR18: home empty with its first steps, the overview of a new brain, people with a link
// shown, «Connect your agent», and their dialogs (create a brain, withdraw an invitation).
for (const theme of ['light', 'dark', 'contrast'] as const) {
  test(`home, overview and people (PR18), ${theme}`, async ({ page, context, baseURL }) => {
    // Six full axe audits in one walk: about 3 s alone, but past 30 s when eight workers share the
    // machine (seen in --repeat-each runs). The budget, not the page, is what ran out.
    test.slow()
    await scenario(context, baseURL as string, 'alone', {}, { mail: false })
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible()
    await audit(page, `${theme} home get started`)
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    await expect(page.getByRole('dialog', { name: 'Create a brain' })).toBeVisible()
    await audit(page, `${theme} create brain`)
    await page.getByLabel('Name').fill('Onboarding')
    await page.getByRole('dialog').getByRole('button', { name: 'Create brain' }).click()
    await expect(page.getByRole('region', { name: 'First steps' })).toBeVisible()
    await audit(page, `${theme} overview first steps`)
    await page
      .getByRole('region', { name: 'First steps' })
      .getByRole('link', { name: 'Connect your agent' })
      .click()
    await expect(page.getByRole('heading', { level: 1, name: 'Connect your agent' })).toBeVisible()
    await expect(page.getByRole('tabpanel', { name: 'Claude Code' })).toBeVisible()
    await audit(page, `${theme} connect`)
    await page.goto('/people?invite=1')
    await page.getByLabel('Emails').fill('zoe@example.test, wrong,')
    await audit(page, `${theme} inviting`)
    await page.getByRole('button', { name: 'Remove wrong' }).click()
    await page.getByRole('button', { name: 'Create the link' }).click()
    await expect(page.getByRole('dialog', { name: 'Ready' })).toBeVisible()
    await audit(page, `${theme} people with a link`)
    await page.getByRole('button', { name: 'zoe@example.test', exact: true }).click()
    await page.getByRole('button', { name: 'Withdraw invitation' }).click()
    await expect(page.getByRole('dialog', { name: 'Withdraw the invitation?' })).toBeVisible()
    await audit(page, `${theme} withdraw`)
  })

  test(`home with brains and the overview at work, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/')
    await expect(page.getByRole('main').getByText('3 proposals to review')).toBeVisible()
    await audit(page, `${theme} home cards`)
    await page.goto('/b/growth')
    await expect(page.getByRole('region', { name: "Today's sessions" })).toBeVisible()
    await audit(page, `${theme} overview`)
  })
}

test('the web carries the security headers of plan §0', async ({ request }) => {
  for (const path of ['/', '/sign-in', '/b/growth']) {
    const res = await request.get(path)
    expect(res.status()).toBe(200)
    const h = res.headers()
    expect(h['content-security-policy']).toContain("script-src 'self'")
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(h['x-frame-options']).toBe('DENY')
    expect(h['referrer-policy']).toBe('same-origin')
    expect(h['x-content-type-options']).toBe('nosniff')
    expect(h['cache-control']).toBe('no-cache')
  }
})

// The wiki (PR19): the map, a page with a source open, its history with a comparison, the editor with
// the `[[` list open and an edit conflict, the decisions and the log.
for (const theme of ['light', 'dark', 'contrast'] as const) {
  test(`the wiki (PR19), ${theme}`, async ({ page, context, baseURL }) => {
    test.slow()
    const s = await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/b/growth/wiki')
    await expect(page.getByRole('link', { name: 'Retention', exact: true })).toBeVisible()
    await audit(page, `${theme} map`)
    await page.goto('/b/growth/pages/audience/retention')
    await expect(page.getByRole('region', { name: 'Who read this' })).toContainText('Ana')
    await audit(page, `${theme} page`)
    await page.goto('/b/growth/pages/audience/retention?source=ent_fx_intros')
    await expect(page.getByRole('dialog', { name: 'Short intros keep viewers' })).toBeVisible()
    await audit(page, `${theme} source`)
    await page.goto('/b/growth/pages/audience/retention?view=history&compare=1,3')
    await expect(
      page.getByRole('region', { name: 'Changes from revision 1 to 3' }).locator('ins').first(),
    ).toBeVisible()
    await audit(page, `${theme} history`)
    await page.goto('/b/growth/pages/audience/retention?view=edit')
    const body = page.getByLabel('Body', { exact: true })
    await body.fill('See [[aud')
    await expect(page.getByRole('listbox', { name: 'Pages to link' })).toBeVisible()
    await audit(page, `${theme} editor with suggestions`)
    await fetch(`${baseURL}/__fixture/scenarios/${s.id}/wiki-edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brain: 'growth', address: 'audience/retention', body: 'Theirs.' }),
    })
    await body.press('Escape')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('region', { name: 'Eva saved revision 4 while you edited' })).toBeVisible()
    await audit(page, `${theme} edit conflict`)
    await page.goto('/b/growth/wiki/decisions')
    await expect(page.getByRole('link', { name: 'Annual plans' })).toBeVisible()
    await audit(page, `${theme} decisions`)
    await page.goto('/b/growth/wiki/log')
    await expect(page.getByRole('list', { name: /^Changes, / }).first()).toBeVisible()
    await audit(page, `${theme} log`)
    await page.goto('/b/growth/pages/drafts/nothing-yet')
    await expect(page.getByRole('heading', { level: 1, name: 'No page at drafts/nothing-yet' })).toBeVisible()
    await audit(page, `${theme} no page`)
  })
}
