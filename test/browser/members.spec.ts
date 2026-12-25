// Members, a section of the brain (spec rsc-brain-members-and-days), against the fixture API: who is in the
// brain and with which role. A curator adds, changes a role with its own button, removes and leaves; the last
// curator stays, and the screen says why. Anyone else in the brain sees the names and the roles the server gives
// them, never an email, and nothing to change. The addresses that led to the members lead here.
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

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const member = (page: Page, name: string) =>
  region(page, 'Who is here').getByRole('listitem').filter({ hasText: name })
const sections = (page: Page) => page.getByRole('navigation', { name: 'Sections of this brain' })

test.describe('members of a brain', () => {
  test('a section of the menu, between Health and Settings; g m opens it too', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    await expect(sections(page).getByRole('link', { name: 'Members' })).toBeVisible()
    const names = await sections(page).locator('.rail-group .rail-label').allInnerTexts()
    expect(names.slice(-3).map((n) => n.trim())).toEqual(['Health', 'Members', 'Settings'])
    await sections(page).getByRole('link', { name: 'Members' }).click()
    await expect(page).toHaveURL(/\/b\/growth\/members$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeFocused()
    await expect(sections(page).getByRole('link', { name: 'Members' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(member(page, 'Eric')).toBeVisible()
    await expect(region(page, 'Add a member')).toBeVisible()
    await expect(page).toHaveTitle(/^Members/)
    await expect(page.getByRole('navigation', { name: 'Where you are' })).toContainText('Members')
    await audit(page, 'members')
    await page.goto('/b/growth')
    await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
    await page.locator('html[data-keys="on"]').waitFor({ state: 'attached' })
    await page.keyboard.press('g')
    await page.keyboard.press('m')
    await expect(page).toHaveURL(/\/b\/growth\/members$/)
  })

  test('the address inside the settings leads here, and going back does not bounce', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth')
    await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
    await page.goto('/b/growth/settings/members')
    await expect(page).toHaveURL(/\/b\/growth\/members$/)
    await expect(member(page, 'Eric')).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/b\/growth$/)
  })

  test('someone who is not a curator sees names and roles, no email, and nothing to change', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/b/growth')
    await sections(page).getByRole('link', { name: 'Members' }).click()
    await expect(member(page, 'Eric')).toContainText('curator')
    await expect(member(page, 'Ana')).toContainText('contributor')
    await expect(member(page, 'Ana')).toContainText('you')
    const main = page.getByRole('main')
    await expect(main).not.toContainText('@')
    await expect(main).toContainText('Only curators of Growth (Eric) can change who is here')
    await expect(region(page, 'Add a member')).toHaveCount(0)
    await expect(main.getByRole('button')).toHaveCount(0)
    await expect(main.getByRole('combobox')).toHaveCount(0)
    await audit(page, 'members, as a contributor')
  })

  test('the only curator cannot be demoted or removed, and the select says why', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    const eric = member(page, 'Eric')
    await expect(eric).toContainText('Only curator')
    const select = eric.getByRole('combobox')
    // Off but still reachable, so its reason is heard: moving through it changes nothing.
    await expect(select).toHaveAttribute('aria-disabled', 'true')
    await expect(select).toHaveAccessibleDescription(/A brain always keeps a curator/)
    await select.focus()
    await expect(select).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(select).toHaveValue('curator')
    await expect(eric.getByRole('button', { name: /Save role/ })).toHaveCount(0)
    await expect(eric.getByRole('button', { name: /Remove/ })).toHaveCount(0)
  })

  test('a role is saved with its own button (moving through the list saves nothing), then the list is read again', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    const ana = member(page, 'Ana')
    const select = ana.getByLabel('Role of Ana')
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/members')) writes.push(r.method())
    })
    await select.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('status').filter({ hasText: 'Ana is now' })).toHaveCount(0)
    expect(writes).toEqual([])
    await select.selectOption('reader')
    await ana.getByRole('button', { name: 'Save role of Ana' }).click()
    const said = page.getByRole('status').filter({ hasText: 'Ana is now a reader.' })
    await expect(said).toBeFocused()
    await expect(ana.getByRole('button', { name: 'Save role of Ana' })).toHaveCount(0)
    await expect(select).toHaveValue('reader')
    // One write: the button's; choosing in the list sent nothing.
    expect(writes).toHaveLength(1)
  })

  test('giving up one’s own curator role asks first, then the page only shows who is here', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    await member(page, 'Ana').getByLabel('Role of Ana').selectOption('curator')
    await member(page, 'Ana').getByRole('button', { name: 'Save role of Ana' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Ana is now a curator.' })).toBeVisible()
    await member(page, 'Eric').getByLabel('Role of Eric').selectOption('contributor')
    await member(page, 'Eric').getByRole('button', { name: 'Save role of Eric' }).click()
    const dialog = page.getByRole('dialog', { name: 'Give up the curator role?' })
    await expect(dialog).toContainText('can no longer change its settings or its members')
    await dialog.getByRole('button', { name: 'Give it up' }).click()
    await expect(page.getByRole('main')).toContainText('Only curators of Growth (Ana) can change who is here')
    await expect(page.getByRole('main').getByRole('combobox')).toHaveCount(0)
  })

  // The root cause of the B7 flake (F1-PR13): the row copied its saved role into the choice in an effect that
  // runs after paint. A role picked before that first effect (Playwright's selectOption does not wait for
  // stability, and a loaded machine delays effects) was put back, so «Save role of Ana» never appeared and
  // the next click waited until its timeout. Here the role is picked the moment the row is in the page.
  test('a role picked the moment the row appears is kept', async ({ page, context, baseURL }) => {
    await page.addInitScript(() => {
      const watch = new MutationObserver(() => {
        const s = document.querySelector<HTMLSelectElement>('select[aria-label="Role of Ana"]')
        if (!s) return
        watch.disconnect()
        s.value = 'curator'
        s.dispatchEvent(new Event('change', { bubbles: true }))
      })
      document.addEventListener('DOMContentLoaded', () =>
        watch.observe(document.body, { childList: true, subtree: true }),
      )
    })
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    const ana = member(page, 'Ana')
    await expect(ana.getByRole('button', { name: 'Save role of Ana' })).toBeVisible()
    await expect(ana.getByLabel('Role of Ana', { exact: true })).toHaveValue('curator')
    await ana.getByRole('button', { name: 'Save role of Ana' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Ana is now a curator.' })).toBeVisible()
  })

  test('leaving a brain speaks to you, by your row', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    await member(page, 'Ana').getByLabel('Role of Ana').selectOption('curator')
    await member(page, 'Ana').getByRole('button', { name: 'Save role of Ana' }).click()
    // Leaving needs another curator: the role is saved (and said) before Eric asks to leave. Without this wait, a
    // slow save left the leave button refusing, and the test hung until its timeout (B7 debt, fixed in PR35).
    await expect(page.getByRole('status').filter({ hasText: 'Ana is now a curator.' })).toBeVisible()
    const eric = member(page, 'Eric')
    await eric.getByRole('button', { name: 'Leave Growth' }).click()
    await expect(eric).toContainText('You will no longer be able to open Growth.')
    await expect(eric.getByRole('button', { name: 'Leave Growth now' })).toBeFocused()
  })

  test('remove: the confirmation is by the row with the keyboard on it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    const ana = member(page, 'Ana')
    await ana.getByRole('button', { name: 'Remove Ana' }).click()
    const yes = ana.getByRole('button', { name: 'Remove Ana from Growth' })
    await expect(yes).toBeFocused()
    await yes.click()
    await expect(page.getByRole('status').filter({ hasText: 'Ana is no longer in Growth.' })).toBeFocused()
    await expect(member(page, 'Ana')).toHaveCount(0)
  })

  test('add: an unknown email is said; someone already in the brain is not changed, and the keyboard goes to their role', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/members')
    const members = region(page, 'Add a member')
    await members.getByLabel('Email or account id').fill('nobody@example.test')
    await members.getByRole('button', { name: 'Add member' }).click()
    await expect(members.getByRole('alert')).toContainText('There is no account with that id or email')
    await expect(members.getByLabel('Email or account id')).toHaveValue('nobody@example.test')
    await members.getByLabel('Email or account id').fill('ana@example.test')
    await members.getByLabel('Role for the new member').selectOption('curator')
    await expect(members).toContainText('Service accounts join as contributor or reader')
    await members.getByRole('button', { name: 'Add member' }).click()
    await expect(members).toContainText('Ana is already a contributor — change their role in the list.')
    await expect(member(page, 'Ana').getByLabel('Role of Ana')).toBeFocused()
    await expect(member(page, 'Ana').getByLabel('Role of Ana')).toHaveValue('contributor')
    // Removed, then added again by the form.
    await member(page, 'Ana').getByRole('button', { name: 'Remove Ana' }).click()
    await member(page, 'Ana').getByRole('button', { name: 'Remove Ana from Growth' }).click()
    await members.getByLabel('Email or account id').fill('ana@example.test')
    await members.getByLabel('Role for the new member').selectOption('contributor')
    await members.getByRole('button', { name: 'Add member' }).click()
    await expect(member(page, 'Ana').getByLabel('Role of Ana')).toHaveValue('contributor')
    await expect(members.getByLabel('Email or account id')).toHaveValue('')
  })

  test('the list is read again when one comes back to it, from wherever it was first read', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const change = (role: string) =>
      page.evaluate(async (r) => {
        const list = await (await fetch('/v1/brains/growth/members')).json()
        const ana = list.members.find((m: { name: string }) => m.name === 'Ana')
        const res = await fetch(`/v1/brains/growth/members/${ana.accountId}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'rsc-brain-web' },
          body: JSON.stringify({ role: r }),
        })
        if (!res.ok) throw new Error(await res.text())
      }, role)
    // The proposals read the members too, for the names of the curators.
    await page.goto('/b/growth/proposals')
    await expect(page.getByRole('heading', { level: 1, name: 'Proposals' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await change('reader')
    await sections(page).getByRole('link', { name: 'Members' }).click()
    await expect(member(page, 'Ana').getByLabel('Role of Ana', { exact: true })).toHaveValue('reader')
    await sections(page).getByRole('link', { name: 'Overview' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
    await change('curator')
    await sections(page).getByRole('link', { name: 'Members' }).click()
    await expect(member(page, 'Ana').getByLabel('Role of Ana', { exact: true })).toHaveValue('curator')
  })

  for (const width of [320, 375] as const) {
    test(`at ${width} px nothing scrolls sideways`, async ({ page, context, baseURL }) => {
      await scenario(context, baseURL as string, 'signed-in')
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/b/growth/members')
      await expect(member(page, 'Eric')).toBeVisible()
      await noSideScroll(page)
    })
  }
})
