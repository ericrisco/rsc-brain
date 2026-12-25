// The people manager (spec rsc-brain-people-manager), against the fixture API: find a person, see what they and their
// agents reach, change it, bring someone in, cut someone off, all beside the list. What each role is sent and may do is
// the server's (test/accounts/people-manager.test.ts); here, that the screen offers it, says it, and keeps the keyboard.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, INVITE, noSideScroll, scenario, test } from './fixture.ts'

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

test.describe('the list', () => {
  test('everyone with their brains, their role in each, their rights, when they were seen and their status', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.setViewportSize({ width: 1920, height: 1000 })
    await page.goto('/people')
    await expect(row(page, 'ana@example.test')).toContainText('Growthcontributor')
    await expect(row(page, 'ana@example.test')).toContainText('Active')
    await expect(row(page, 'eric@example.test')).toContainText('Administrator')
    await expect(row(page, 'bo@example.test')).toContainText('Invited')
    await expect(row(page, 'cy@example.test')).toContainText('Link expired')
    await expect(row(page, 'Factory runner')).toContainText('service account')
    await expect(page.getByText('3 people')).toHaveCount(0)
    await expect(page.getByText('2 people · 2 service accounts · 2 invitations waiting')).toBeVisible()
  })

  test('found by name, brain, role and status; the address keeps it; nothing found offers to clear', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 55 })
    await page.goto('/people')
    const rows = page.locator('.people-table tbody tr')
    await expect(rows).toHaveCount(50)
    await page.getByRole('button', { name: /^Show 11 more/ }).click()
    await expect(rows).toHaveCount(61)
    await expect(rows.nth(50).getByRole('button')).toBeFocused()
    await page.getByLabel('Find by name or email').fill('ines gil')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Inés Gil')
    await expect(page).toHaveURL(/q=ines\+gil/)
    await page.reload()
    await expect(rows).toHaveCount(1)
    await page.getByLabel('Find by name or email').fill('')
    await page.getByLabel('In the brain').selectOption('research')
    await page.getByLabel('Role', { exact: true }).selectOption('curator')
    await expect(rows.first()).toContainText('Research')
    const state = page.getByRole('group', { name: 'Status' })
    await state.getByRole('button', { name: /^Invited 0/ }).click()
    await expect(page.locator('[data-state="filtered-empty"]')).toContainText('No results')
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(rows).toHaveCount(50)
    await expect(page.getByLabel('Find by name or email')).toBeFocused()
  })

  test('five hundred people: finding one answers at once', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 500 })
    await page.goto('/people')
    const rows = page.locator('.people-table tbody tr')
    await expect(rows).toHaveCount(50)
    const took = await page.evaluate(async () => {
      const box = document.querySelector<HTMLInputElement>('#people-find') as HTMLInputElement
      const from = performance.now()
      box.value = 'crew-nobody'
      box.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      return {
        ms: performance.now() - from,
        left: document.querySelectorAll('.people-table tbody tr').length,
      }
    })
    expect(took.left).toBe(0)
    expect(took.ms).toBeLessThan(500)
  })

  test('up and down go from person to person, and the panel beside the list follows; Esc closes it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    await expect(page.getByRole('heading', { name: 'Ana', level: 2 })).toBeFocused()
    await row(page, 'ana@example.test').getByRole('button').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('dialog', { name: 'Eric' })).toBeVisible()
    await expect(row(page, 'eric@example.test').getByRole('button')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.side')).toHaveCount(0)
    await expect(row(page, 'eric@example.test').getByRole('button')).toBeFocused()
  })

  for (const width of [1440, 375])
    test(`whoever is quick inside the panel keeps the keyboard where they put it, ${width} px`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await scenario(context, baseURL as string, 'signed-in')
      // As fast as anyone can be: as soon as the panel of somebody is there, before it is painted.
      await page.addInitScript(() => {
        let of = ''
        new MutationObserver(() => {
          const who = document.querySelector('dialog.side #side-title')?.textContent ?? ''
          const to = document.querySelector<HTMLElement>('dialog.side .role-picker button')
          if (!to || !who || who === of) return
          of = who
          to.focus()
        }).observe(document, { childList: true, subtree: true, characterData: true })
      })
      await page.goto('/people')
      // The panel opened, and then, beside the list, changed to somebody else.
      for (const name of width > 1000 ? ['Ana', 'Eric'] : ['Ana']) {
        const side = await open(page, name)
        await page.evaluate(
          () =>
            new Promise<void>((go) =>
              requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(go, 0))),
            ),
        )
        await expect(side.locator('.role-picker button').first()).toBeFocused()
      }
    })

  test('what a quick person starts as the panel opens is not undone by its opening', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    // Pressed as soon as it is there, before it is painted.
    await page.addInitScript(() => {
      const pressed = new Set<string>()
      new MutationObserver(() => {
        const side = document.querySelector('dialog.side')
        const who = side?.querySelector('#side-title')?.textContent ?? ''
        const of = (text: string) =>
          [...(side?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === text)
        const to =
          who === 'Ana' ? of('Reader') : who === 'bo@example.test' ? of('Withdraw invitation') : undefined
        if (!to || pressed.has(who)) return
        pressed.add(who)
        to.click()
      }).observe(document, { childList: true, subtree: true, characterData: true })
    })
    await page.goto('/people')
    await open(page, 'Ana')
    await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await open(page, 'bo@example.test')
    await expect(page.getByRole('dialog', { name: 'Withdraw the invitation?' })).toBeVisible()
  })

  test('the members of a brain lead to it with that brain chosen', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    await page.goto('/b/growth/members')
    await page.getByRole('link', { name: 'See and manage them in People' }).click()
    await expect(page).toHaveURL(/\/people\?brain=growth$/)
    await expect(page.getByLabel('In the brain')).toHaveValue('growth')
    const rows = page.locator('.people-table tbody tr')
    await expect(row(page, 'ana@example.test')).toBeVisible()
    await expect(rows.filter({ hasNotText: 'Growth' })).toHaveCount(0)
    // It was one of several: with every brain there are more.
    const n = await rows.count()
    await page.getByLabel('In the brain').selectOption('')
    await expect.poll(() => rows.count()).toBeGreaterThan(n)
  })

  test('the arrows go from a person to the invitations and back without leaving the list', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    await row(page, 'ana@example.test').getByRole('button').focus()
    for (const [key, name] of [
      ['ArrowUp', 'cy@example.test'],
      ['ArrowUp', 'bo@example.test'],
      ['ArrowDown', 'cy@example.test'],
      ['ArrowDown', 'Ana'],
    ] as const) {
      await page.keyboard.press(key)
      await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
      await expect(page.locator('.people-table .who-name:focus')).toHaveText(name)
    }
    // Opened on purpose after that, the keyboard goes to the panel as ever.
    await open(page, 'Eric')
    await expect(page.getByRole('heading', { name: 'Eric', level: 2 })).toBeFocused()
  })

  test('Back closes what was opened', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    await page.goBack()
    await expect(page.locator('dialog.side')).toHaveCount(0)
    await expect(page).toHaveURL(/\/people$/)
  })

  test('alone: the page asks for the first person', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'alone', { people: 'empty' })
    await page.goto('/people')
    const alone = page.getByRole('region', { name: 'You are the only one here' })
    await alone.getByRole('button', { name: 'Invite people' }).click()
    await expect(page.getByLabel('Emails')).toBeFocused()
  })
})

test('with little room the word of a role is still there: read aloud, short on the chip, whole on focus', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/people?who=acc_ana')
  await expect(page.locator('dialog.side')).toBeVisible()
  const width = await page.locator('.people-list').evaluate((e) => e.clientWidth)
  expect(width).toBeLessThan(820)
  const chip = row(page, 'ana@example.test').locator('.brain-chip').first()
  await expect(chip).toMatchAriaSnapshot('- text: /Growth contributor$/')
  await expect(chip.locator('.brain-chip-short')).toBeVisible()
  const seen = () => chip.locator('.brain-chip-role').evaluate((e) => getComputedStyle(e).clipPath === 'none')
  expect(await seen()).toBe(false)
  await chip.hover()
  await expect.poll(seen).toBe(true)
  await page.mouse.move(0, 0)
  await expect.poll(seen).toBe(false)
  await row(page, 'eric@example.test').getByRole('button').focus()
  await page.keyboard.press('ArrowUp')
  await expect(row(page, 'ana@example.test').getByRole('button')).toBeFocused()
  await expect.poll(seen).toBe(true)
})

test.describe('one person', () => {
  test('what they and their agents reach, and a role changed at once', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await expect(role(page, 'Ana', 'Growth', 'Contributor')).toHaveAttribute('aria-pressed', 'true')
    await expect(side.getByRole('region', { name: 'Their agents' })).toContainText('Claude Code')
    await expect(side.getByRole('region', { name: 'Their agents' })).toContainText(
      'Reads and writes in Growth',
    )
    await role(page, 'Ana', 'Growth', 'Curator').click()
    await expect(status(page, 'Ana is now curator in Growth.')).toBeVisible()
    await expect(role(page, 'Ana', 'Growth', 'Curator')).toHaveAttribute('aria-pressed', 'true')
  })

  test('taken out of a brain after asking, and put in another with a role', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await side.getByRole('button', { name: 'Remove Ana from Growth' }).click()
    const ask = page.getByRole('dialog', { name: 'Remove Ana from Growth' })
    await expect(ask).toContainText('their keys stop reaching it')
    await ask.getByRole('button', { name: 'Remove Ana from Growth' }).click()
    await expect(status(page, 'Ana is no longer in Growth.')).toBeFocused()
    await side.getByRole('button', { name: 'Add to a brain' }).click()
    await side.getByRole('checkbox', { name: 'Growth' }).check()
    await side.getByRole('group', { name: 'Role in Growth' }).getByRole('button', { name: 'Reader' }).click()
    await side.getByRole('button', { name: 'Add to the brain' }).click()
    await expect(status(page, 'Ana is now in Growth.')).toBeFocused()
    await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
  })

  test('the only curator and the only administrator: off, with the reason', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Eric')
    const reader = role(page, 'Eric', 'Growth', 'Reader')
    await expect(reader).toHaveAttribute('aria-disabled', 'true')
    await expect(reader).toHaveAccessibleDescription(/The only curator/)
    await expect(side.getByRole('button', { name: 'Leave Growth' })).toHaveCount(0)
    const admin = side.getByRole('switch', { name: 'Administrator' })
    await expect(admin).toHaveAttribute('aria-disabled', 'true')
    await expect(admin).toHaveAccessibleDescription(/always keeps an administrator/)
    await expect(side.getByRole('button', { name: /^Deactivate/ })).toHaveCount(0)
  })

  test('rights: administration asked first; with a second administrator, one steps down and is told so', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    let side = await open(page, 'Ana')
    await side.getByRole('switch', { name: 'Creates brains' }).click()
    await expect(status(page, 'Ana can create brains.')).toBeVisible()
    await side.getByRole('switch', { name: 'Administrator' }).click()
    const ask = page.getByRole('dialog', { name: 'Make Ana an administrator?' })
    await expect(ask).toContainText('can delete brains')
    await ask.getByRole('button', { name: 'Make administrator' }).click()
    await expect(status(page, 'Ana is now an administrator.')).toBeVisible()
    side = await open(page, 'Eric')
    // A refusal does not throw me out.
    await page.route('**/v1/admin/accounts/acc_eric', (r) =>
      r.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'Boom.', howToProceed: 'Try again.' } }),
      }),
    )
    const down = async () => {
      await side.getByRole('switch', { name: 'Administrator' }).click()
      await page.getByRole('button', { name: 'Remove my administrator rights' }).click()
    }
    await down()
    await expect(side.getByRole('alert')).toContainText('Boom.')
    await page.unroute('**/v1/admin/accounts/acc_eric')
    await down()
    // Still a curator, so the page stays, now only with the brains of a curator and without rights.
    await expect(page.getByText('Everyone in the brains you curate.')).toBeVisible()
    await expect(page.getByRole('switch')).toHaveCount(0)
  })

  test('a link for a new password, shown once; deactivated after asking, and brought back', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await side.getByRole('button', { name: 'Link for a new password' }).click()
    const link = side.getByRole('region', { name: 'New password for Ana' })
    await expect(link).toContainText('/reset#token=')
    await expect(link.getByRole('button', { name: 'Copy link for ana@example.test' })).toBeFocused()
    await link.getByRole('button', { name: 'Done, I copied it' }).click()
    await expect(page.getByText('/reset#token=')).toHaveCount(0)
    await side.getByRole('button', { name: 'Deactivate Ana' }).click()
    const ask = page.getByRole('dialog', { name: 'Deactivate Ana?' })
    await expect(ask).toContainText('signed out everywhere')
    await expect(ask).toContainText('What Ana wrote stays')
    await ask.getByRole('button', { name: 'Deactivate Ana' }).click()
    await expect(status(page, 'Ana is deactivated.')).toBeFocused()
    await expect(row(page, 'ana@example.test')).toContainText('Deactivated')
    await side.getByRole('button', { name: 'Reactivate Ana' }).click()
    await expect(status(page, 'Ana is active again.')).toBeVisible()
  })
})

test.describe('what an administrator who goes had set up', () => {
  const MAIL = { at: '2026-12-20T10:00:00.000Z', host: 'smtp.somewhere-with-a-long-name.example.test' }
  const SERVICES = [
    { id: 'acc_f', name: 'Factory' },
    { id: 'acc_n', name: 'Nightly' },
  ]
  const told = (page: Page, body: object | null) =>
    page.route('**/v1/admin/accounts/*/to-check', (r) =>
      body ? r.fulfill({ json: body }) : r.fulfill({ status: 500, json: { error: { code: 'internal' } } }),
    )
  test('deactivating them says so, with where to look, in both languages', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await told(page, { mail: MAIL, services: SERVICES })
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await side.getByRole('button', { name: 'Deactivate Ana' }).click()
    const ask = page.getByRole('dialog', { name: 'Deactivate Ana?' })
    await expect(ask).toContainText('They were the last to change the outgoing mail, on')
    await expect(ask).toContainText(`It goes through ${MAIL.host}, and whoever runs that server can read`)
    await expect(ask.getByRole('link', { name: 'Look at the mail settings' })).toHaveAttribute(
      'href',
      '/admin/email',
    )
    await expect(ask).toContainText('They made a key these services work with')
    await expect(ask.getByRole('listitem')).toHaveText(['Factory', 'Nightly'])
    await expect(ask.getByRole('link', { name: 'Look at the service accounts' })).toHaveAttribute(
      'href',
      '/admin/services',
    )
    expect(await ask.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0)
    expect((await new AxeBuilder({ page }).include('dialog[open]').analyze()).violations).toEqual([])
    await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
    await page.goto('/people?who=acc_ana')
    await page.getByRole('button', { name: 'Desactivar Ana' }).click()
    const es = page.getByRole('dialog', { name: /Desactivar Ana/ })
    await expect(es).toContainText('Fue la última persona que cambió el correo de salida')
    await expect(es).toContainText('Creó una clave con la que funcionan estos servicios')
    await expect(es).not.toContainText(/They |Look at/)
  })
  test('taking their rights away says it too; the mail removed, nothing at all, or not known', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await told(page, { mail: { ...MAIL, host: null }, services: [] })
    await page.goto('/people')
    const side = await open(page, 'Ana')
    const admin = side.getByRole('switch', { name: 'Administrator' })
    await admin.click()
    const make = page.getByRole('dialog', { name: 'Make Ana an administrator?' })
    await expect(make).not.toContainText('outgoing mail')
    await make.getByRole('button', { name: 'Make administrator' }).click()
    await expect(status(page, 'Ana is now an administrator.')).toBeVisible()
    await admin.click()
    const take = page.getByRole('dialog', { name: "Remove Ana's administrator rights?" })
    await expect(take).toContainText(/on .+: they removed it\./)
    await expect(take).not.toContainText('They made a key')
    await take.getByRole('button', { name: 'Cancel' }).click()
    await page.unroute('**/v1/admin/accounts/*/to-check')
    await admin.click()
    await expect(take).toContainText('keeps their brains')
    await expect(take).not.toContainText(/Looking at|outgoing mail/)
    await take.getByRole('button', { name: 'Cancel' }).click()
    await told(page, null)
    await admin.click()
    await expect(take).toContainText('What they set up could not be looked at.')
  })
})

test.describe('undoing', () => {
  const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true })

  test('a role changed is put back by the same request, and it is said', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'PUT') sent.push(`${new URL(r.url()).pathname} ${r.postData()}`)
    })
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
    // Done already, not waiting for the time to undo it.
    expect(sent).toHaveLength(1)
    await undo(page).click()
    await expect(status(page, 'Ana is contributor in Growth again.')).toBeFocused()
    await expect(status(page, 'needs that permission again')).toBeVisible()
    await expect(role(page, 'Ana', 'Growth', 'Contributor')).toHaveAttribute('aria-pressed', 'true')
    await expect(undo(page)).toHaveCount(0)
    expect(sent.map((x) => x.split(' ')[1])).toEqual([
      '{"role":"reader","was":"contributor"}',
      '{"role":"contributor","was":"reader"}',
    ])
  })

  test('someone taken out goes back with the role they had', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await side.getByRole('button', { name: 'Remove Ana from Growth' }).click()
    await page
      .getByRole('dialog', { name: 'Remove Ana from Growth' })
      .getByRole('button', { name: 'Remove Ana from Growth' })
      .click()
    await expect(status(page, 'Ana is no longer in Growth.')).toBeFocused()
    await undo(page).click()
    await expect(role(page, 'Ana', 'Growth', 'Contributor')).toHaveAttribute('aria-pressed', 'true')
  })

  test('it goes after some seconds, but not from under the keyboard', async ({ page, context, baseURL }) => {
    await page.clock.install()
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    await role(page, 'Ana', 'Growth', 'Reader').focus()
    await page.keyboard.press('Enter')
    await undo(page).focus()
    await page.clock.runFor(20_000)
    await expect(undo(page)).toBeVisible()
    await role(page, 'Ana', 'Growth', 'Reader').focus()
    await page.clock.runFor(12_000)
    await expect(undo(page)).toHaveCount(0)
    await expect(status(page, 'Ana is now reader in Growth.')).toBeVisible()
  })

  test('refused by the server, its reason is read and the role stays as it is', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect(undo(page)).toBeVisible()
    await page.route('**/v1/brains/growth/members/*', (r) =>
      r.fulfill({
        status: 403,
        json: { error: { code: 'forbidden', message: 'Not yours to change.', howToProceed: 'Ask.' } },
      }),
    )
    await undo(page).click()
    await expect(side.getByRole('alert')).toContainText('Not yours to change.')
    await expect(role(page, 'Ana', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
  })

  test('what one changes of oneself is said, with nothing to undo it', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    // Another curator first: the only one cannot step down.
    await open(page, 'Ana')
    await role(page, 'Ana', 'Growth', 'Curator').click()
    await expect(undo(page)).toBeVisible()
    const side = await open(page, 'Eric')
    await role(page, 'Eric', 'Growth', 'Reader').click()
    await page.getByRole('button', { name: 'Give it up' }).click()
    await expect(side.getByRole('status').filter({ hasText: 'Eric is now reader in Growth.' })).toBeVisible()
    await expect(role(page, 'Eric', 'Growth', 'Reader')).toHaveAttribute('aria-pressed', 'true')
    await expect(undo(page)).toHaveCount(0)
  })

  test('a curator who takes someone out of their only shared brain can still undo it, from the list', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true })
    await page.goto('/people')
    const side = await open(page, 'Factory runner')
    const out = side.getByRole('button', { name: 'Remove Factory runner from Growth' })
    await out.click()
    await page
      .getByRole('dialog', { name: 'Remove Factory runner from Growth' })
      .getByRole('button', { name: 'Remove Factory runner from Growth' })
      .click()
    await expect(row(page, 'Factory runner')).toHaveCount(0)
    await expect(status(page, 'Factory runner is no longer in Growth.')).toBeFocused()
    await undo(page).click()
    await expect(row(page, 'Factory runner')).toHaveCount(1)
    await expect(status(page, 'in Growth again.')).toBeFocused()
  })
})

test.describe('an administrator and the curators of a brain', () => {
  test('adding themselves, or rising, says first that its curators are told and that it is recorded', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 30 })
    await page.goto('/people')
    const side = await open(page, 'Eric')
    await side.getByRole('button', { name: 'Leave Research' }).click()
    await page
      .getByRole('dialog', { name: 'Leave Research' })
      .getByRole('button', { name: /^Leave/ })
      .click()
    await side.getByRole('button', { name: 'Add to a brain' }).click()
    await expect(side).toContainText('Its curators will be told, and it is recorded.')
    await side.getByRole('checkbox', { name: 'Research' }).check()
    await side
      .getByRole('group', { name: 'Role in Research' })
      .getByRole('button', { name: 'Reader' })
      .click()
    await side.getByRole('button', { name: 'Add to the brain' }).click()
    await role(page, 'Eric', 'Research', 'Curator').click()
    const ask = page.getByRole('dialog', { name: 'Make yourself curator of Research?' })
    await expect(ask).toContainText('Its curators will be told, and it is recorded.')
    await ask.getByRole('button', { name: 'Make me curator' }).click()
    await expect(role(page, 'Eric', 'Research', 'Curator')).toHaveAttribute('aria-pressed', 'true')
    // Adding someone else says nothing of the kind.
    const ana = await open(page, 'Ana')
    await ana.getByRole('button', { name: 'Add to a brain' }).click()
    await expect(ana).not.toContainText('will be told')
  })

  test('who stops being a curator: their open invitations are withdrawn, said before and after', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await role(page, 'Ana', 'Growth', 'Curator').click()
    await expect(status(page, 'Ana is now curator in Growth.')).toBeVisible()
    await page.route('**/v1/brains/growth/members/*', async (r) => {
      const res = await r.fetch()
      await r.fulfill({ response: res, json: { ...(await res.json()), invitationsWithdrawn: 2 } })
    })
    await side.getByRole('button', { name: 'Remove Ana from Growth' }).click()
    const ask = page.getByRole('dialog', { name: 'Remove Ana from Growth' })
    await expect(ask).toContainText('The open invitations they sent for this brain are withdrawn.')
    await ask.getByRole('button', { name: 'Remove Ana from Growth' }).click()
    await expect(status(page, '2 open invitations they had sent were withdrawn.')).toBeFocused()
    await side.getByRole('button', { name: 'Deactivate Ana' }).click()
    await expect(page.getByRole('dialog', { name: 'Deactivate Ana?' })).toContainText(
      'The open invitations they sent are withdrawn.',
    )
  })
})

test.describe('when something is refused or half done', () => {
  test('no longer allowed: the list is emptied and it is said', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await open(page, 'Ana')
    await page.route('**/v1/people', (r) =>
      r.fulfill({
        status: 403,
        json: { error: { code: 'forbidden', message: 'Only the administration.', howToProceed: 'Ask.' } },
      }),
    )
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect(page.locator('[data-state="forbidden"]')).toContainText('managed by the administration')
    await expect(page.locator('main')).not.toContainText('ana@example.test')
  })

  test('added to one brain and not to the other: pressing again does the one that is left', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    let fail = true
    await page.route('**/v1/brains/research/members', (r) =>
      fail
        ? r.fulfill({
            status: 500,
            json: { error: { code: 'internal', message: 'It broke.', howToProceed: 'Try again.' } },
          })
        : r.continue(),
    )
    await page.goto('/people')
    const side = await open(page, 'Ana')
    await side.getByRole('button', { name: 'Add to a brain' }).click()
    await side.getByRole('checkbox', { name: 'Product' }).check()
    await side.getByRole('checkbox', { name: 'Research' }).check()
    await side.getByRole('button', { name: 'Add to 2 brains' }).click()
    await expect(side.getByRole('alert')).toContainText('It broke.')
    await expect(role(page, 'Ana', 'Product', 'Contributor')).toHaveAttribute('aria-pressed', 'true')
    fail = false
    await side.getByRole('button', { name: 'Add to the brain' }).click()
    await expect(status(page, 'Ana is now in Research.')).toBeFocused()
  })

  test('someone already in the brain with another role, and rights: said that nothing was changed', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET') sent.push(new URL(r.url()).pathname)
    })
    await page.goto('/people?invite=1')
    await page.getByLabel('Emails').fill('ana@example.test,')
    await page.getByRole('checkbox', { name: 'Growth' }).check()
    await page.getByRole('group', { name: 'Role in Growth' }).getByRole('button', { name: 'Curator' }).click()
    await page.getByText('More options').click()
    await page.getByRole('checkbox', { name: /Can create brains/ }).check()
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    const done = page.getByRole('dialog', { name: 'Ready' })
    await expect(done).toContainText(
      'ana@example.test is already contributor in Growth: their role was not changed.',
    )
    await expect(done).toContainText('ana@example.test already had an account: no rights were given.')
    await expect(done).not.toContainText('Added to the brains')
    expect(sent).toEqual([])
  })

  test('an email searched is found and never written in the address', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await page.getByLabel('Find by name or email').pressSequentially('ana@example.test')
    await expect(page.locator('.people-table tbody tr')).toHaveCount(1)
    await expect(page.getByLabel('Find by name or email')).toHaveValue('ana@example.test')
    expect(page.url()).not.toContain('ana')
    await open(page, 'Ana')
    expect(page.url()).not.toMatch(/example|%40|@/)
    await expect(page.locator('.people-table tbody tr')).toHaveCount(1)
  })

  test('a brain called constructor is not ticked by itself', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.route('**/v1/people', async (r) => {
      const res = await r.fetch()
      const body = await res.json()
      body.brains.push({ slug: 'constructor', name: 'Constructor', status: 'active', yourRole: null })
      await r.fulfill({ response: res, json: body })
    })
    await page.goto('/people?invite=1')
    await expect(page.getByRole('checkbox', { name: 'Constructor' })).not.toBeChecked()
  })
})

test('what someone was told waits on the home until they read it, of every kind, in both languages', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member', {}, { curator: true, told: true })
  await page.goto('/')
  const told = page.getByRole('region', { name: 'Notices for you' })
  await expect(told).toContainText('The administration (Eric) made Bo curator of "growth".')
  await expect(told).toContainText('added the service account "Bot" to "growth" as reader.')
  await expect(told).toContainText('The wiki of "growth" no longer asks before it applies what agents change')
  await expect(told).toContainText('and 3 more')
  await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
  await page.reload()
  const es = page.getByRole('region', { name: 'Avisos para ti' })
  await expect(es).toContainText('La administración (Eric) ha nombrado a Bo para curar «growth».')
  await expect(es).toContainText('ha añadido la cuenta de servicio «Bot» a «growth» como lector.')
  await expect(es).toContainText(
    'La wiki de «growth» ya no pregunta antes de aplicar lo que cambian los agentes',
  )
  await expect(es).not.toContainText(/The |joined|brought|kept closing|curator/)
  await page.evaluate(() => localStorage.setItem('rscb.locale', 'en'))
  await page.reload()
  // Only what was on screen is marked: the rest comes up next.
  const sent = page.waitForRequest((r) => r.url().endsWith('/v1/me/notices/read'))
  await told.getByRole('button', { name: 'Got it' }).click()
  expect((await sent).postDataJSON().ids).toHaveLength(5)
  await expect(told.getByRole('listitem')).toHaveCount(3)
  await told.getByRole('button', { name: 'Got it' }).click()
  await expect(told).toHaveCount(0)
})

test('how many notices are left counts those the list does not carry', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'member', {}, { curator: true, told: true })
  await page.route('**/v1/me/notices', async (r) => {
    const res = await r.fetch()
    await r.fulfill({ response: res, json: { ...(await res.json()), unread: 60 } })
  })
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Notices for you' })).toContainText('and 55 more')
})

for (const [width, height] of [
  [1440, 900],
  [375, 812],
] as const)
  test(`one notice on the home leaves the greeting first and the portrait on the first screen, ${width} px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true, told: true })
    await page.route('**/v1/me/notices', async (r) => {
      const res = await r.fetch()
      const body = await res.json()
      await r.fulfill({ response: res, json: { ...body, unread: 1, notices: body.notices.slice(0, 1) } })
    })
    await page.setViewportSize({ width, height })
    await page.goto('/')
    const box = async (sel: string) => {
      const b = await page.locator(sel).first().boundingBox()
      if (!b) throw new Error(`${sel} is not there`)
      return { top: b.y, bottom: b.y + b.height }
    }
    await expect(page.locator('.brain .portrait')).toBeVisible()
    const told = page.getByRole('region', { name: 'Notices for you' })
    await expect(told.getByRole('listitem')).toHaveCount(1)
    const [greeting, notice, portrait] = [
      await box('.greeting'),
      await box('.home-told'),
      await box('.brain .portrait'),
    ]
    expect(greeting.bottom).toBeLessThanOrEqual(notice.top)
    expect(notice.bottom).toBeLessThanOrEqual(portrait.top)
    expect(portrait.bottom).toBeLessThanOrEqual(height)
    await noSideScroll(page)
  })

for (const theme of ['light', 'dark', 'contrast'] as const)
  for (const width of [1440, 375])
    test(`axe: the notices of the home, ${theme}, ${width} px`, async ({ page, context, baseURL }) => {
      await scenario(context, baseURL as string, 'member', {}, { curator: true, told: true })
      await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      await expect(page.getByRole('region', { name: 'Notices for you' }).getByRole('listitem')).toHaveCount(5)
      await expect(page.locator('[data-state="loading"]')).toHaveCount(0)
      const r = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze()
      expect(r.violations.map((v) => `${v.id} (${v.impact})`)).toEqual([])
    })

test('what an invitation could no longer give is said on arriving, with whom to ask', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out', {}, { less: true })
  await page.goto(`/invite#token=${INVITE}`)
  await page.getByLabel('Your name').fill('Marta')
  await page.getByLabel('Choose a password').fill('a long enough password')
  await page.getByRole('button', { name: 'Create my account' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Your invitation could not give you everything it offered: administrator rights, Research. Whoever sent it may no longer give it. Ask Eric.',
  )
})

test('a panel left behind by someone else’s change does not overwrite it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people')
  const side = await open(page, 'Ana')
  await expect(role(page, 'Ana', 'Growth', 'Contributor')).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() =>
    fetch('/v1/brains/growth/members/acc_ana', {
      method: 'DELETE',
      headers: { 'x-requested-with': 'rsc-brain-web' },
    }),
  )
  await role(page, 'Ana', 'Growth', 'Curator').click()
  await expect(side.getByRole('alert')).toContainText('Ana is no longer in "growth".')
  await expect(page.getByRole('group', { name: 'Role of Ana in Growth' })).toHaveCount(0)
})

test.describe('cutting off one agent', () => {
  test('a connected app and a key of a person are revoked after asking', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    const agents = page.getByRole('region', { name: 'Their agents' })
    await open(page, 'Ana')
    await agents.getByRole('button', { name: 'Revoke Claude Code' }).click()
    await expect(agents).toContainText('Agents using it stop at their next request.')
    await agents.getByRole('button', { name: 'Keep it' }).click()
    await expect(agents.getByRole('button', { name: 'Revoke Claude Code' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(agents.getByRole('button', { name: 'Revoke Claude Code' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(status(page, 'Claude Code is revoked.')).toBeFocused()
    await expect(agents).toContainText('No agent connected.')
    await open(page, 'Eric')
    await agents.getByRole('button', { name: 'Revoke CI reader' }).click()
    await agents.getByRole('button', { name: 'Revoke CI reader' }).click()
    await expect(status(page, 'CI reader is revoked.')).toBeFocused()
    await expect(agents).not.toContainText('CI reader')
    await expect(agents).toContainText('Claude Code laptop')
  })
})

test.describe('inviting', () => {
  const invite = async (page: Page, emails: string) => {
    const form = page.getByRole('form', { name: 'Invite people' })
    await form.getByLabel('Emails').fill(emails)
    await form.getByLabel('Emails').press('Enter')
    return form
  }

  test('by email, to a brain with a role; they wait in the same list', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people')
    await page.getByRole('button', { name: 'Invite people' }).click()
    const form = await invite(page, 'zoe@example.test, yan@example.test')
    // The role is asked only of a brain that is ticked.
    await expect(form.getByRole('group', { name: 'Role in Growth' })).toHaveCount(0)
    await form.getByRole('checkbox', { name: 'Growth' }).check()
    await form.getByRole('group', { name: 'Role in Growth' }).getByRole('button', { name: 'Reader' }).click()
    await page.getByRole('button', { name: 'Send 2 invitations' }).click()
    const done = page.getByRole('dialog', { name: 'Ready' })
    await expect(done).toContainText('Invited by email')
    await expect(page.getByText('/invite#token=')).toHaveCount(0)
    await expect(row(page, 'zoe@example.test')).toContainText('Growth')
    await done.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('dialog.side')).toHaveCount(0)
  })

  test('without mail: said quietly, a link for each to copy one by one or all, gone once done', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await scenario(context, baseURL as string, 'signed-in', {}, { mail: false })
    await page.goto('/people?invite=1')
    await expect(page.locator('dialog.side')).toContainText('We will give you a link for each person')
    await expect(page.locator('dialog.side .alert')).toHaveCount(0)
    await invite(page, 'zoe@example.test yan@example.test')
    await page.getByRole('button', { name: 'Create 2 links' }).click()
    const done = page.getByRole('dialog', { name: 'Ready' })
    await expect(done.getByRole('button', { name: /^Copy link for/ })).toHaveCount(2)
    await done.getByRole('button', { name: 'Copy all the links' }).click()
    const all = await page.evaluate(() => navigator.clipboard.readText())
    expect(all).toMatch(/zoe@example\.test\n.*\/invite#token=/)
    expect(all).toMatch(/yan@example\.test\n.*\/invite#token=/)
    await done.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByText('/invite#token=')).toHaveCount(0)
    const kept = await page.evaluate(
      () => JSON.stringify({ ...localStorage, ...sessionStorage }) + location.href,
    )
    expect(kept).not.toContain('inv_fixture')
  })

  for (const mail of [true, false])
    test(`sent with the keyboard, it goes on to the title of what was done, ${mail ? 'with' : 'without'} mail`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in', {}, { mail })
      await page.goto('/people?invite=1')
      await invite(page, 'zoe@example.test')
      await page.getByRole('button', { name: mail ? 'Send the invitation' : 'Create the link' }).focus()
      await page.keyboard.press('Enter')
      const done = page.getByRole('dialog', { name: 'Ready' })
      await expect(done.getByRole('heading', { name: 'Ready' })).toBeFocused()
      await expect(done.getByRole('button', { name: /^Copy link for/ })).toHaveCount(mail ? 0 : 1)
    })

  test('the links go when the page is put away', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { mail: false })
    await page.goto('/people?invite=1')
    await invite(page, 'zoe@example.test')
    await page.getByRole('button', { name: 'Create the link' }).click()
    await expect(page.getByText('/invite#token=')).toHaveCount(1)
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await expect(page.getByText('/invite#token=')).toHaveCount(0)
  })

  test('what is not an email is marked and said; nothing is sent and the rest stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?invite=1')
    const form = await invite(page, 'zoe@example.test, not-an-email')
    await page.getByRole('button', { name: 'Send 2 invitations' }).click()
    await expect(form.getByText('"not-an-email" is not an email')).toBeVisible()
    await expect(form.getByLabel('Emails')).toBeFocused()
    await form.getByRole('button', { name: 'Remove not-an-email' }).click()
    await expect(form.getByRole('button', { name: 'Remove zoe@example.test' })).toBeVisible()
  })

  test('whoever has an account is added to the brains at once, with no invitation', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { crew: 5 })
    await page.goto('/people?invite=1')
    const form = await invite(page, 'marta.vidal@example.test')
    await expect(form).toContainText('already here')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(form.getByRole('alert')).toContainText('Tick the brains')
    await form.getByRole('checkbox', { name: 'Brand' }).check()
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Ready' })).toContainText(
      'Added to the brains: marta.vidal',
    )
    await expect(row(page, 'marta.vidal@example.test')).toContainText('Brand')
  })

  test('what was typed waits while one looks at someone in the list', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?invite=1')
    await invite(page, 'zoe@example.test')
    await open(page, 'Ana')
    await page.getByRole('button', { name: 'Invite people' }).click()
    await expect(page.getByRole('button', { name: 'Remove zoe@example.test' })).toBeVisible()
  })

  test('an installation at localhost says the links reach nobody else, in both languages', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { publicUrl: 'http://localhost:8090' })
    await page.goto('/people?invite=1')
    const warn = page.locator('.local-only')
    await expect(warn).toContainText('This installation runs on this machine only')
    await expect(warn.getByRole('link', { name: 'How to move to a server' })).toHaveAttribute(
      'href',
      /DOCS\.md#from-this-machine-to-a-server$/,
    )
    await page.getByRole('button', { name: /Account/ }).click()
    await page.getByRole('button', { name: 'Spanish' }).click()
    await expect(warn).toContainText('Esta instalación solo funciona en esta máquina')
    await expect(warn.getByRole('link')).toHaveAttribute(
      'href',
      /docs\/es\/usar-la-web\.md#de-esta-máquina-a-un-servidor$/,
    )
  })
})

test('an invitation whose link ended says it has to be sent again, and sending it does it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { mail: false })
  let ended = true
  await page.route('**/v1/invitations?*', async (r) => {
    const res = await r.fetch()
    const body = await res.json()
    for (const i of body.invitations) if (i.email === 'bo@example.test') i.linkEnded = ended
    await r.fulfill({ response: res, json: body })
  })
  await page.goto('/people')
  await expect(row(page, 'bo@example.test')).toContainText('To send again')
  const side = await open(page, 'bo@example.test')
  await expect(side).toContainText('Its link no longer works: whoever had it may no longer have it.')
  await expect(side).not.toContainText('Its link works until')
  ended = false
  await side.getByRole('button', { name: 'Make a new link for bo@example.test' }).click()
  await expect(side).toContainText('Its link works until')
  await expect(row(page, 'bo@example.test')).not.toContainText('To send again')
})

test('a brain with no active curator is said, and one is named from there', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  // Support has lost its curator: its people stay as they are but for that role.
  await page.route('**/v1/people', async (r) => {
    const res = await r.fetch()
    const body = await res.json()
    for (const p of body.people)
      p.brains = p.brains.filter(
        (b: { slug: string; role: string }) => b.slug !== 'support' || b.role !== 'curator',
      )
    await r.fulfill({ response: res, json: body })
  })
  await page.goto('/people')
  await expect(page.locator('.orphan')).toHaveCount(1)
  await expect(page.locator('.orphan')).toContainText('Support has no active curator')
  await page.getByRole('button', { name: 'Name one' }).click()
  await expect(page.getByLabel('Emails')).toBeFocused()
  await expect(
    page.getByRole('group', { name: 'Role in Support' }).getByRole('button', { name: 'Curator' }),
  ).toHaveAttribute('aria-pressed', 'true')
})

test.describe('an invitation nobody has used', () => {
  test('a new link, copied from the panel; a second one too soon keeps the first; withdrawn after asking', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { mail: false })
    await page.goto('/people')
    const side = await open(page, 'bo@example.test')
    await side.getByRole('button', { name: 'Make a new link for bo@example.test' }).click()
    await expect(side.getByRole('button', { name: 'Copy link for bo@example.test' })).toBeFocused()
    await expect(page.getByText('/invite#token=')).toHaveCount(1)
    await side.getByRole('button', { name: 'Make a new link for bo@example.test' }).click()
    await expect(side.getByRole('alert')).toContainText('less than a minute ago')
    await expect(page.getByText('/invite#token=')).toHaveCount(1)
    await side.getByRole('button', { name: 'Withdraw invitation' }).click()
    const ask = page.getByRole('dialog', { name: 'Withdraw the invitation?' })
    await ask.getByRole('button', { name: 'Withdraw invitation' }).click()
    await expect(status(page, 'The invitation of bo@example.test is withdrawn.')).toBeFocused()
    await expect(row(page, 'bo@example.test')).toHaveCount(0)
    await expect(page.getByText('/invite#token=')).toHaveCount(0)
  })

  test('with mail it is sent again, and the link is there to copy too', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/invitations')
    // The old address of the invitations leads to them here.
    await expect(page).toHaveURL(/\/people\?state=invited$/)
    await expect(row(page, 'ana@example.test')).toHaveCount(0)
    const side = await open(page, 'cy@example.test')
    await side.getByRole('button', { name: 'Send again to cy@example.test' }).click()
    await expect(status(page, 'Sent again to cy@example.test.')).toBeVisible()
    await expect(side).toContainText('/invite#token=')
  })
})

test.describe('a curator', () => {
  test('sees only the people of their brain and only that brain: no rights, no access, no agents', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true, crew: 30 })
    const answers: string[] = []
    page.on('response', async (r) => {
      if (/\/v1\/(people|invitations)/.test(r.url())) answers.push(await r.text())
    })
    await page.goto('/')
    await page.locator('.rail').getByRole('link', { name: 'People' }).click()
    await expect(page.getByText('Everyone in the brains you curate.')).toBeVisible()
    await expect(page.locator('main')).not.toContainText(/Support|Research|Administrator/)
    await expect(page.getByRole('columnheader', { name: 'Rights' })).toHaveCount(0)
    const side = await open(page, 'Eric')
    await expect(side.getByRole('region')).toHaveCount(1)
    await role(page, 'Eric', 'Growth', 'Reader').click()
    await expect(status(page, 'Eric is now reader in Growth.')).toBeVisible()
    expect(answers.join()).not.toMatch(/support|research|"isAdmin":true/i)
  })

  test('adds someone who has an account; invites only where the installation allows it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true, crew: 5 })
    await page.goto('/people')
    await page.getByRole('button', { name: 'Add someone' }).click()
    const form = page.getByRole('form', { name: 'Add someone' })
    await expect(form.getByRole('checkbox')).toHaveCount(1)
    await expect(form.getByRole('checkbox', { name: 'Growth' })).toBeChecked()
    await form.getByLabel('Emails').fill('nadie@example.test,')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(form.getByRole('alert')).toContainText('There is no account')
    await scenario(context, baseURL as string, 'member', {}, { curator: true, curatorsInvite: true })
    await page.goto('/people')
    await expect(page.getByRole('button', { name: 'Invite people' })).toBeVisible()
  })

  test('giving up the role oneself is asked first', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member', {}, { curator: true, crew: 5 })
    await page.goto('/people')
    // Another curator first: the only one cannot step down.
    await open(page, 'Eric')
    await open(page, 'Ana')
    await role(page, 'Ana', 'Growth', 'Reader').click()
    await expect(page.getByRole('dialog', { name: 'Give up the curator role?' })).toBeVisible()
    await page.getByRole('button', { name: 'Give it up' }).click()
    await expect(page.locator('[data-state="forbidden"]')).toContainText('managed by the administration')
  })

  test('a reader and a contributor have no way in, and are told whom to ask', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/')
    await page.getByRole('button', { name: /Account/ }).click()
    await expect(page.getByRole('link', { name: 'People' })).toHaveCount(0)
    for (const path of ['/people', '/admin/people', '/admin/invitations']) {
      await page.goto(path)
      await expect(page.getByRole('alert')).toContainText('ask one of its curators')
    }
  })
})

test.describe('on a small window', () => {
  for (const width of [320, 390, 900])
    test(`at ${width} px the panel covers the page, holds the keyboard, and nothing scrolls sideways`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in', {}, { mail: false, crew: 10 })
      await page.setViewportSize({ width, height: 760 })
      await page.goto('/people')
      await expect(row(page, 'ana@example.test')).toBeVisible()
      await noSideScroll(page)
      await open(page, 'Ana')
      expect(await page.locator('dialog.side').evaluate((d) => d.matches(':modal'))).toBe(true)
      await noSideScroll(page)
      await page.keyboard.press('Escape')
      await expect(page.locator('dialog.side')).toHaveCount(0)
      await page.getByRole('button', { name: 'Invite people' }).click()
      await page.getByLabel('Emails').fill('zoe@example.test,')
      await page.getByRole('checkbox', { name: 'Growth' }).check()
      await noSideScroll(page)
    })
})
