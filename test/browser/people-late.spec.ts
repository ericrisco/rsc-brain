// The people manager while something is still being saved: other things can be done meanwhile, an answer that comes late
// belongs to whom it is about, and what could not be read again is said. Each request is held as long as the test wants.
import type { Page } from '@playwright/test'
import { expect, scenario, test } from './fixture.ts'

const row = (page: Page, text: string) =>
  page.getByRole('table', { name: 'People' }).getByRole('row').filter({ hasText: text })
const open = async (page: Page, name: string) => {
  await page.getByRole('table', { name: 'People' }).getByRole('button', { name, exact: true }).click()
  const side = page.getByRole('dialog', { name, exact: true })
  await expect(side).toBeVisible()
  return side
}
const status = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text })
const role = (page: Page, who: string, brain: string, r: string) =>
  page.getByRole('group', { name: `Role of ${who} in ${brain}` }).getByRole('button', { name: r })
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true })

// Holds what `method` sends to `url` until `go`; with `fail`, it is refused then.
async function hold(page: Page, url: string, method: string, fail = false) {
  let go = () => {}
  const free = new Promise<void>((r) => {
    go = r
  })
  let sent = 0
  await page.route(url, async (r) => {
    if (r.request().method() !== method) return r.fallback()
    sent += 1
    await free
    if (fail)
      return r.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'Boom.', howToProceed: 'Look again.' } },
      })
    return r.continue()
  })
  return { go: () => go(), sent: () => sent }
}
// What would take the keyboard does so as it is drawn, or in the next picture.
const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((go) => requestAnimationFrame(() => requestAnimationFrame(() => go()))),
  )

test.describe('while something is being saved', () => {
  test('a role in another brain and a right are saved too, and all of it is said', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const growth = await hold(page, '**/v1/brains/growth/members/*', 'PUT')
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect.poll(growth.sent).toBe(1)
    await role(page, 'Ana', 'Support', 'Curator').click()
    await expect(role(page, 'Ana', 'Support', 'Curator')).toHaveAttribute('aria-pressed', 'true')
    await side.getByRole('switch', { name: 'Creates brains' }).click()
    await expect(side.getByRole('switch', { name: 'Creates brains' })).toBeChecked()
    await expect(status(page, 'Ana is now curator in Support. Ana can create brains.')).toBeVisible()
    // Only what is being saved looks so.
    await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-disabled', 'true')
    await expect(role(page, 'Ana', 'Support', 'Reader')).not.toHaveAttribute('aria-disabled')
    await expect(side.getByRole('button', { name: 'Remove Ana from Growth' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await expect(side.getByRole('button', { name: 'Remove Ana from Support' })).not.toHaveAttribute(
      'aria-disabled',
    )
    growth.go()
    await expect(
      status(page, 'Ana is now curator in Support. Ana can create brains. Ana is now reader in Growth.'),
    ).toBeVisible()
    await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
    // Of several things, «Undo» would not say which.
    await expect(undo(page)).toHaveCount(0)
  })

  test('so are taking them out, adding them, and cutting off an agent', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const right = await hold(page, '**/v1/admin/accounts/acc_ana', 'PATCH')
    await side.getByRole('switch', { name: 'Creates brains' }).click()
    await expect.poll(right.sent).toBe(1)
    await side.getByRole('button', { name: 'Remove Ana from Support' }).click()
    await page
      .getByRole('dialog', { name: 'Remove Ana from Support' })
      .getByRole('button', { name: 'Remove Ana from Support' })
      .click()
    await expect(status(page, 'Ana is no longer in Support.')).toBeVisible()
    await side.getByRole('button', { name: 'Add to a brain' }).click()
    await side.getByRole('checkbox', { name: 'Support' }).check()
    await side.getByRole('button', { name: 'Add to the brain' }).click()
    await expect(status(page, 'Ana is now in Support.')).toBeVisible()
    const agents = side.getByRole('region', { name: 'Their agents' })
    const n = await agents.getByRole('listitem').count()
    await agents
      .getByRole('button', { name: /^Revoke/ })
      .first()
      .click()
    await agents
      .getByRole('button', { name: /^Revoke/ })
      .first()
      .click()
    await expect(agents.getByRole('listitem')).toHaveCount(n - 1)
    right.go()
    await expect(status(page, 'Ana can create brains.')).toBeVisible()
  })

  test('two presses in one instant are one request', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    const held = await hold(page, '**/v1/brains/growth/members/*', 'PUT')
    await role(page, 'Ana', 'Growth', 'Reader').evaluate((b) => {
      ;(b as HTMLElement).click()
      ;(b as HTMLElement).click()
    })
    await expect.poll(held.sent).toBe(1)
    held.go()
    await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
    await expect(role(page, 'Ana', 'Growth', 'Reader')).not.toHaveAttribute('aria-disabled')
    expect(held.sent()).toBe(1)
  })

  test('what ends while the person is at something else does not take the keyboard from it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const growth = await hold(page, '**/v1/brains/growth/members/*', 'PUT')
    const support = await hold(page, '**/v1/brains/support/members/*', 'DELETE')
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect.poll(growth.sent).toBe(1)
    await side.getByRole('button', { name: 'Remove Ana from Support' }).click()
    await page
      .getByRole('dialog', { name: 'Remove Ana from Support' })
      .getByRole('button', { name: 'Remove Ana from Support' })
      .click()
    await expect.poll(support.sent).toBe(1)
    const right = side.getByRole('switch', { name: 'Creates brains' })
    await right.focus()
    support.go()
    await expect(status(page, 'Ana is no longer in Support.')).toBeVisible()
    await drawn(page)
    await expect(right).toBeFocused()
    growth.go()
  })

  test('one refused and another saved: both are said', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const growth = await hold(page, '**/v1/brains/growth/members/*', 'PUT', true)
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect.poll(growth.sent).toBe(1)
    await role(page, 'Ana', 'Support', 'Curator').click()
    growth.go()
    await expect(side.getByRole('alert')).toContainText('Boom.')
    await expect(status(page, 'Ana is now curator in Support.')).toBeVisible()
  })
})

test.describe('an answer that comes when someone else is on screen', () => {
  for (const width of [1440, 375])
    test(`names whom it is about, offers nothing to undo and closes nothing, ${width} px`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await scenario(context, baseURL as string, 'signed-in')
      await page.goto('/people?who=acc_ana')
      const held = await hold(page, '**/v1/brains/growth/members/*', 'PUT')
      await role(page, 'Ana', 'Growth', 'Reader').click()
      await expect.poll(held.sent).toBe(1)
      await page.keyboard.press('Escape')
      const eric = await open(page, 'Eric')
      const heading = eric.getByRole('heading', { name: 'Eric', level: 2 })
      await expect(heading).toBeFocused()
      held.go()
      await expect(eric.getByRole('status').filter({ hasText: 'Ana is now reader in Growth.' })).toBeVisible()
      await expect(undo(page)).toHaveCount(0)
      await expect(heading).toBeFocused()
      await expect(page).toHaveURL(/who=acc_eric/)
      // Of Ana, not of whoever is opened next.
      await page.keyboard.press('Escape')
      await open(page, 'Ana')
      await expect(page.getByText('Ana is now reader in Growth.')).toHaveCount(0)
      await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
    })

  test('a refusal too', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?who=acc_ana')
    const held = await hold(page, '**/v1/brains/growth/members/*', 'PUT', true)
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect.poll(held.sent).toBe(1)
    const eric = await open(page, 'Eric')
    held.go()
    await expect(eric.getByRole('alert')).toContainText('Ana: Boom.')
    await expect(eric.getByRole('heading', { name: 'Eric', level: 2 })).toBeFocused()
  })

  test('with no panel open it is said over the list, with its undo', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?who=acc_ana')
    const held = await hold(page, '**/v1/brains/growth/members/*', 'PUT')
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect.poll(held.sent).toBe(1)
    await page.keyboard.press('Escape')
    held.go()
    await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
    await undo(page).click()
    await expect(row(page, 'ana@example.test')).toContainText('Growthcontributor')
  })

  test('whoever goes from the list with it closes only their own panel, and what is searched stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true })
    await page.goto('/people')
    const find = page.getByLabel('Find by name or email')
    const takeOut = async () => {
      const side = await open(page, 'Factory runner')
      await side.getByRole('button', { name: 'Remove Factory runner from Growth' }).click()
      await page
        .getByRole('dialog', { name: 'Remove Factory runner from Growth' })
        .getByRole('button', { name: 'Remove Factory runner from Growth' })
        .click()
    }
    const first = await hold(page, '**/v1/brains/growth/members/*', 'DELETE')
    await takeOut()
    await expect.poll(first.sent).toBe(1)
    await find.fill('a')
    first.go()
    await expect(status(page, 'Factory runner is no longer in Growth.')).toBeVisible()
    await expect(page.locator('dialog.side')).toHaveCount(0)
    await expect(find).toHaveValue('a')
    // Whoever is at the list goes on there.
    await drawn(page)
    await expect(find).toBeFocused()
    await expect(page).toHaveURL(/q=a/)
    await undo(page).click()
    await expect(row(page, 'Factory runner')).toHaveCount(1)
    await page.unroute('**/v1/brains/growth/members/*')
    const second = await hold(page, '**/v1/brains/growth/members/*', 'DELETE')
    await takeOut()
    await expect.poll(second.sent).toBe(1)
    const ana = await open(page, 'Ana')
    second.go()
    await expect(row(page, 'Factory runner')).toHaveCount(0)
    await expect(ana.getByText('Factory runner is no longer in Growth.')).toBeVisible()
    await expect(ana.getByRole('heading', { name: 'Ana', level: 2 })).toBeFocused()
    await expect(find).toHaveValue('a')
  })

  test('a link for a new password, a deactivation and an invitation withdrawn: the same', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const link = await hold(page, '**/v1/admin/accounts/acc_ana/reset-link', 'POST')
    await side.getByRole('button', { name: 'Link for a new password' }).click()
    await expect.poll(link.sent).toBe(1)
    let eric = await open(page, 'Eric')
    link.go()
    await expect(eric.getByText('The link for Ana is ready to copy.')).toBeVisible()
    await open(page, 'Ana')
    await expect(side.getByRole('region', { name: 'New password for Ana' })).toContainText('/reset#token=')

    const gone = await hold(page, '**/v1/admin/accounts/acc_ana/remove', 'POST', true)
    await side.getByRole('button', { name: 'Deactivate Ana' }).click()
    await page
      .getByRole('dialog', { name: 'Deactivate Ana?' })
      .getByRole('button', { name: 'Deactivate Ana' })
      .click()
    await expect.poll(gone.sent).toBe(1)
    await page.keyboard.press('Escape')
    eric = await open(page, 'Eric')
    gone.go()
    await expect(eric.getByRole('alert')).toContainText('Ana: Boom.')

    const bo = await open(page, 'bo@example.test')
    const back = await hold(page, '**/v1/invitations/*', 'DELETE')
    await bo.getByRole('button', { name: 'Withdraw invitation' }).click()
    await page
      .getByRole('dialog', { name: 'Withdraw the invitation?' })
      .getByRole('button', { name: 'Withdraw invitation' })
      .click()
    await expect.poll(back.sent).toBe(1)
    const cy = await open(page, 'cy@example.test')
    await expect(cy.getByRole('button', { name: 'Withdraw invitation' })).not.toHaveAttribute('aria-disabled')
    back.go()
    await expect(cy.getByText('The invitation of bo@example.test is withdrawn.')).toBeVisible()
    await expect(row(page, 'bo@example.test')).toHaveCount(0)
    await expect(cy).toBeVisible()
  })

  test('an invitation sent, and one sent again: said, and the keyboard stays where it is', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?invite=1')
    const held = await hold(page, '**/v1/invitations', 'POST')
    await page.getByLabel('Emails').fill('new@example.test ')
    await page.getByRole('button', { name: /^Send the invitation/ }).click()
    await expect.poll(held.sent).toBe(1)
    const ana = await open(page, 'Ana')
    const at = role(page, 'Ana', 'Growth', 'Reader')
    await at.focus()
    held.go()
    await expect(ana.getByText('Invited by email: new@example.test.')).toBeVisible()
    await expect(row(page, 'new@example.test')).toHaveCount(1)
    await drawn(page)
    await expect(at).toBeFocused()

    const bo = await open(page, 'bo@example.test')
    const again = await hold(page, '**/v1/invitations/*/resend', 'POST')
    await bo.getByRole('button', { name: 'Send again to bo@example.test' }).click()
    await expect.poll(again.sent).toBe(1)
    await open(page, 'Ana')
    await at.focus()
    again.go()
    await expect(ana.getByText('Sent again to bo@example.test.')).toBeVisible()
    await drawn(page)
    await expect(at).toBeFocused()
  })

  test('a deactivation: said, and the keyboard stays with whoever is on screen', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const held = await hold(page, '**/v1/admin/accounts/acc_ana/remove', 'POST')
    await side.getByRole('button', { name: 'Deactivate Ana' }).click()
    await page
      .getByRole('dialog', { name: 'Deactivate Ana?' })
      .getByRole('button', { name: 'Deactivate Ana' })
      .click()
    await expect.poll(held.sent).toBe(1)
    await page.keyboard.press('Escape')
    const eric = await open(page, 'Eric')
    const heading = eric.getByRole('heading', { name: 'Eric', level: 2 })
    await expect(heading).toBeFocused()
    held.go()
    await expect(eric.getByText('Ana is deactivated.')).toBeVisible()
    await drawn(page)
    await expect(heading).toBeFocused()
  })

  test('someone added to a brain: what is being chosen for another stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    await page.goto('/people')
    const add = async (who: string) => {
      const side = await open(page, who)
      await side.getByRole('button', { name: 'Add to a brain' }).click()
      await side.getByRole('checkbox', { name: 'Research' }).check()
      return side
    }
    const held = await hold(page, '**/v1/brains/research/members', 'POST')
    const ana = await add('Ana')
    await ana.getByRole('button', { name: 'Add to the brain' }).click()
    await expect.poll(held.sent).toBe(1)
    const other = await add('Factory runner')
    held.go()
    await expect(other.getByText('Ana is now in Research.')).toBeVisible()
    await drawn(page)
    await expect(other.getByRole('checkbox', { name: 'Research' })).toBeChecked()
  })

  test('what is undone from the list, with someone open by then', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true })
    await page.goto('/people')
    const side = await open(page, 'Factory runner')
    await side.getByRole('button', { name: 'Remove Factory runner from Growth' }).click()
    await page
      .getByRole('dialog', { name: 'Remove Factory runner from Growth' })
      .getByRole('button', { name: 'Remove Factory runner from Growth' })
      .click()
    const held = await hold(page, '**/v1/brains/growth/members', 'POST')
    await undo(page).click()
    await expect.poll(held.sent).toBe(1)
    const ana = await open(page, 'Ana')
    const heading = ana.getByRole('heading', { name: 'Ana', level: 2 })
    held.go()
    await expect(ana.getByText(/^Factory runner is \w+ in Growth again\./)).toBeVisible()
    await expect(row(page, 'Factory runner')).toHaveCount(1)
    await drawn(page)
    await expect(heading).toBeFocused()
  })

  test('an invitation sent while its sender is at the list: they go on there', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?invite=1')
    const held = await hold(page, '**/v1/invitations', 'POST')
    await page.getByLabel('Emails').fill('one@example.test ')
    await page.getByRole('button', { name: /^Send the invitation/ }).click()
    await expect.poll(held.sent).toBe(1)
    const find = page.getByLabel('Find by name or email')
    await find.focus()
    held.go()
    await expect(page.getByText('Invited by email: one@example.test.')).toBeVisible()
    await expect(row(page, 'one@example.test')).toHaveCount(1)
    await drawn(page)
    await expect(find).toBeFocused()
  })

  test('an invitation that fails while its sender looks at someone', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?invite=1')
    const held = await hold(page, '**/v1/invitations', 'POST', true)
    await page.getByLabel('Emails').fill('new@example.test ')
    await page.getByRole('button', { name: /^(Send|Create)/ }).click()
    await expect.poll(held.sent).toBe(1)
    const ana = await open(page, 'Ana')
    held.go()
    await expect(ana.getByRole('alert')).toContainText('Invite people: Boom.')
    await expect(ana.getByRole('heading', { name: 'Ana', level: 2 })).toBeFocused()
  })
})

test('saved, but the list cannot be read again: said, and trying again shows it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people')
  const side = await open(page, 'Ana')
  await page.route('**/v1/people', (r) =>
    r.fulfill({
      status: 500,
      json: { error: { code: 'internal', message: 'Boom.', howToProceed: 'Wait.' } },
    }),
  )
  await role(page, 'Ana', 'Growth', 'Reader').click()
  await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
  const old = side.getByRole('alert')
  await expect(old).toContainText('The list could not be read again, so what you see may be old.')
  await page.unroute('**/v1/people')
  await old.getByRole('button', { name: 'Try again' }).click()
  await expect(old).toHaveCount(0)
  await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
})

test('emails written while an invitation is being sent wait for the next one', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people?invite=1')
  const held = await hold(page, '**/v1/invitations', 'POST')
  const emails = page.getByLabel('Emails')
  await emails.fill('one@example.test ')
  await page.getByRole('button', { name: /^Send the invitation/ }).click()
  await expect.poll(held.sent).toBe(1)
  await emails.fill('two@example.test ')
  await emails.fill('thr')
  held.go()
  await expect(page.getByText('Invited by email: one@example.test.')).toBeVisible()
  await page.getByRole('button', { name: 'Invite more' }).click()
  await expect(page.locator('.email-chip')).toHaveText(['two@example.test'])
  // Going on to the next one does not send it.
  expect(held.sent()).toBe(1)
  await expect(emails).toHaveValue('thr')
  await expect(emails).toBeFocused()
  await expect(row(page, 'two@example.test')).toHaveCount(0)
})

test('after the last notice of the home is read, the keyboard goes to the title', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member', {}, { curator: true, told: true })
  await page.goto('/')
  const told = page.getByRole('region', { name: 'Notices for you' })
  for (const left of [1, 0]) {
    await told.getByRole('button', { name: 'Got it' }).click()
    await expect(told).toHaveCount(left)
    if (left) await expect(told.getByRole('listitem')).toHaveCount(3)
  }
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
})

test('an invitation that lets its person create brains says so', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people?invite=1')
  await page.getByLabel('Emails').fill('maker@example.test ')
  await page.getByText('More options').click()
  await page.getByRole('checkbox', { name: /^Can create brains/ }).check()
  await page.getByRole('button', { name: /^Send the invitation/ }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(row(page, 'maker@example.test')).toContainText('Creates brains')
  const maker = await open(page, 'maker@example.test')
  await expect(maker).toContainText('They will be able to create brains.')
  const bo = await open(page, 'bo@example.test')
  await expect(bo).not.toContainText('create brains')
})
