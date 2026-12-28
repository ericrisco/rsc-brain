// Profile (spec B6 «Profile», CA13, plan T042) against the fixture API: tokens made with a name, brains,
// permission and expiry, shown once and never again; the list with the last 4 characters, last use,
// client and expiry; revoking; connected apps; email notices by brain; a new password; the second
// factor; signing out everywhere. Each state of the screen is designed: loading, empty, error, offline,
// much data; and nothing scrolls sideways at 320 px.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { CODE, expect, keepMode, MODES, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

// CA13: the secret is nowhere the page keeps or shows: not in the DOM (text or the value of a field),
// not in storage, not in the address, not in the history entry.
async function secretGone(page: Page, secret: string) {
  const kept = await page.evaluate(() => {
    const values = [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    ].map((x) => x.value)
    return [
      document.documentElement.outerHTML,
      values.join('\n'),
      JSON.stringify({ ...sessionStorage }),
      JSON.stringify({ ...localStorage }),
      location.href,
      JSON.stringify(history.state),
    ].join('\n')
  })
  expect(kept.includes(secret), 'the token is nowhere on the page or in what it keeps').toBe(false)
}

// Another tab of the profile, as a person goes there.
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Parts of your profile' }).getByRole('link', { name }).click()

test('v0.6 CA17: a curator sees and changes whether a token writes to the wiki directly, also when making it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  const laptop = tokens.getByRole('listitem').filter({ hasText: 'Claude Code laptop' })
  const growth = laptop.getByRole('checkbox', { name: 'Can write to the wiki of Growth' })
  await expect(growth).not.toBeChecked()
  await growth.check()
  await expect(tokens.getByRole('status')).toContainText(
    'Claude Code laptop can now write to the wiki of Growth directly.',
  )
  await expect(growth).toBeChecked()
  await growth.uncheck()
  await expect(tokens.getByRole('status')).toContainText('Claude Code laptop proposes again in Growth.')
  // A read-only token is never offered it.
  const ci = tokens.getByRole('listitem').filter({ hasText: 'CI reader' })
  await expect(ci.getByRole('checkbox')).toHaveCount(0)
  // When making one: only with read + write, only brains where I am a curator.
  await tokens.getByRole('button', { name: 'Create a token' }).click()
  const form = tokens.getByRole('form', { name: 'New token' })
  await form.getByLabel('Name').fill('Agent that writes')
  await form.getByRole('checkbox', { name: 'Can write to the wiki of Growth' }).check()
  await form.getByRole('button', { name: 'Create token' }).click()
  await expect(tokens.getByText('Agent that writes')).toBeVisible()
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
})

test('CA13: a token is made with a name, brains, permission and expiry; shown once; then never again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
  const tokens = page.getByRole('region', { name: 'Tokens' })
  // The list: last 4 characters, last use and client, expiry; one that ends soon says so.
  const laptop = tokens.getByRole('listitem').filter({ hasText: 'Claude Code laptop' })
  await expect(laptop).toContainText('…k3Qa')
  await expect(laptop).toContainText('by Claude Code')
  await expect(laptop).toContainText('Read and write')
  await expect(laptop).toContainText('All your brains')
  const ci = tokens.getByRole('listitem').filter({ hasText: 'CI reader' })
  await expect(ci).toContainText('Never used')
  await expect(ci).toContainText('growth, support')
  await expect(ci).toContainText('Ends soon')

  await tokens.getByRole('button', { name: 'Create a token' }).click()
  const form = tokens.getByRole('form', { name: 'New token' })
  // What is wrong is said before anything is sent.
  await form.getByRole('button', { name: 'Create token' }).click()
  await expect(form.getByText('Enter a name.')).toBeVisible()
  await expect(form.getByLabel('Name')).toBeFocused()
  await form.getByLabel('Name').fill('Codex desktop')
  await form.getByLabel('Only these brains').check()
  await form.getByRole('button', { name: 'Create token' }).click()
  await expect(form.getByText('Choose at least one brain, or all of them.')).toBeVisible()
  await form.getByRole('checkbox', { name: 'Growth' }).check()
  await form.getByLabel('Read only').check()
  await form.getByLabel('Expires in').selectOption('30')
  await form.getByRole('button', { name: 'Create token' }).click()

  const once = tokens.getByRole('region', { name: 'Your new token' })
  await expect(once).toContainText('only this once')
  const copy = once.getByRole('button', { name: 'Copy the token' })
  await expect(copy).toBeFocused()
  const secret = String(await once.locator('pre code').textContent()).trim()
  expect(secret).toMatch(/^rscb_/)
  // The list already has it, by its last 4 characters only.
  const row = tokens.getByRole('listitem').filter({ hasText: 'Codex desktop' })
  await expect(row).toContainText(`…${secret.slice(-4)}`)
  await expect(row).toContainText('Read')
  await expect(row).toContainText('growth')
  await expect(row).not.toContainText(secret)

  await once.getByRole('button', { name: 'Done, hide the token' }).click()
  await expect(once).toHaveCount(0)
  await expect(tokens.getByRole('status')).toContainText('hidden')
  // The keyboard stays in the section, on what it says (never dropped to the page).
  await expect(tokens.getByRole('status')).toBeFocused()
  await secretGone(page, secret)
  // Not after coming back, nor after a reload.
  await page.goto('/')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
  await secretGone(page, secret)
  await page.reload()
  await expect(tokens.getByRole('listitem').filter({ hasText: 'Codex desktop' })).toBeVisible()
  await secretGone(page, secret)
})

test('a token shown once survives no copy fallback: the field to copy by hand goes with it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  // No clipboard here (plain http on a local network): the token shows in a field to copy by hand.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })
  await page.goto('/profile/tokens')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  await tokens.getByRole('button', { name: 'Create a token' }).click()
  await tokens.getByLabel('Name').fill('By hand')
  await tokens.getByRole('button', { name: 'Create token' }).click()
  const once = tokens.getByRole('region', { name: 'Your new token' })
  const secret = String(await once.locator('pre code').textContent()).trim()
  await once.getByRole('button', { name: 'Copy the token' }).click()
  await expect(once.getByLabel('Copy this text')).toHaveValue(secret)
  await expect(once.getByLabel('Copy this text')).toBeFocused()
  await once.getByRole('button', { name: 'Done, hide the token' }).click()
  await secretGone(page, secret)
})

test('revoking a token and a connected app asks first, then says it is done', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  const ci = tokens.getByRole('listitem').filter({ hasText: 'CI reader' })
  await ci.getByRole('button', { name: 'Revoke' }).click()
  await expect(ci).toContainText('Agents using it stop at their next request.')
  await ci.getByRole('button', { name: 'Keep it' }).click()
  await expect(ci.getByRole('button', { name: 'Revoke' })).toBeFocused()
  await ci.getByRole('button', { name: 'Revoke' }).click()
  await ci.getByRole('button', { name: 'Revoke CI reader' }).click()
  await expect(tokens.getByRole('listitem').filter({ hasText: 'CI reader' })).toHaveCount(0)
  await expect(tokens.getByRole('status')).toContainText('CI reader is revoked.')

  const apps = page.getByRole('region', { name: 'Connected apps' })
  const cursor = apps.getByRole('listitem').filter({ hasText: 'Cursor' })
  await expect(cursor).toContainText('Growth')
  await expect(cursor).toContainText('Read and write')
  await expect(cursor).toContainText(/Last used/)
  await cursor.getByRole('button', { name: 'Revoke' }).click()
  await cursor.getByRole('button', { name: 'Revoke Cursor' }).click()
  await expect(apps.getByRole('status')).toContainText('Cursor is revoked.')
  await expect(apps).toContainText('No connected apps')
  await expect(apps.getByRole('link', { name: 'Connect your agent' })).toBeVisible()
})

test('email notices: a curator turns them on and off by brain; others learn why they cannot', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/notices')
  const notices = page.getByRole('region', { name: 'Email notices' })
  const growth = notices.getByRole('checkbox', { name: /Growth/ })
  await expect(growth).not.toBeChecked()
  await growth.check()
  await expect(notices.getByRole('status')).toContainText('Growth: on')
  await page.reload()
  await expect(notices.getByRole('checkbox', { name: /Growth/ })).toBeChecked()
  await expect(notices.getByRole('listitem').filter({ hasText: 'Support' })).toContainText(
    'Only curators get these',
  )
  await expect(notices.getByRole('checkbox', { name: /Support/ })).toHaveCount(0)
})

test('a new password: the wrong current one is said and kept; the right one changes it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  const pw = page.getByRole('form', { name: 'Change your password' })
  await pw.getByLabel('Current password').fill('not my password at all')
  await pw.getByLabel('New password').fill('a much longer passphrase')
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('alert')).toContainText('The current password is not right.')
  await expect(pw.getByLabel('New password')).toHaveValue('a much longer passphrase')
  await pw.getByLabel('Current password').fill(PASSWORD)
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('status')).toContainText('Password changed. Your other sessions are signed out.')
  await expect(pw.getByLabel('Current password')).toHaveValue('')
  await expect(pw.getByLabel('New password')).toHaveValue('')
})

test('a wrong current password marks its field; the right one says what still works', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  const pw = page.getByRole('form', { name: 'Change your password' })
  await pw.getByLabel('Current password').fill('not my password at all')
  await pw.getByLabel('New password').fill('a much longer passphrase')
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByLabel('Current password')).toHaveAttribute('aria-invalid', 'true')
  await expect(pw.getByLabel('Current password')).toBeFocused()
  await expect(pw.getByLabel('New password')).not.toHaveAttribute('aria-invalid', 'true')
  await pw.getByLabel('Current password').fill(PASSWORD)
  await pw.getByRole('button', { name: 'Change password' }).click()
  // Two working tokens (the expired one does not count) and one app.
  await expect(pw.getByRole('status')).toContainText(
    'Your other sessions are signed out. Your 2 tokens and 1 connected app still work.',
  )
  await expect(pw.getByLabel('Current password')).not.toHaveAttribute('aria-invalid', 'true')
})

test('a new password is said even when the lists cannot be read again; an ended app is not counted', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  await expect(page.getByRole('region', { name: 'Password', exact: true })).toBeVisible()
  // The apps list now holds an ended app beside the working one.
  let fail = false
  await page.route('**/v1/me/apps', async (route) => {
    if (fail)
      return route.fulfill({
        status: 503,
        json: { error: { code: 'unavailable', message: 'Down.', howToProceed: 'Wait.' } },
      })
    const res = await route.fetch()
    const body = (await res.json()) as { apps: Array<Record<string, unknown>> }
    const first = body.apps[0] as Record<string, unknown>
    body.apps.push({ ...first, id: 'gr_ended', ended: true })
    return route.fulfill({ response: res, json: body })
  })
  const pw = page.getByRole('form', { name: 'Change your password' })
  await pw.getByLabel('Current password').fill(PASSWORD)
  await pw.getByLabel('New password').fill('a much longer passphrase')
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('status')).toContainText('Your 2 tokens and 1 connected app still work.')
  fail = true
  await pw.getByLabel('Current password').fill('a much longer passphrase')
  await pw.getByLabel('New password').fill('another long passphrase here')
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('status')).toHaveText('Password changed. Your other sessions are signed out.')
})

test('with a second factor on, a new password asks for the code too', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'member')
  await page.goto('/profile/security')
  const pw = page.getByRole('form', { name: 'Change your password' })
  await pw.getByLabel('Current password').fill(PASSWORD)
  await pw.getByLabel('New password').fill('a much longer passphrase')
  await pw.getByLabel('Code from your authenticator app').fill('000000')
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('alert')).toContainText('The code is not right.')
  await expect(pw.getByLabel('Code from your authenticator app')).toHaveAttribute('aria-invalid', 'true')
  await pw.getByLabel('Code from your authenticator app').fill(CODE)
  await pw.getByRole('button', { name: 'Change password' }).click()
  await expect(pw.getByRole('status')).toContainText('Password changed.')
})

test('«Revoke all tokens and apps» asks first, then says how many', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  const all = page.getByRole('region', { name: 'Revoke everything' })
  await all.getByRole('button', { name: 'Revoke all tokens and apps' }).click()
  await expect(all).toContainText('Every agent and program using them stops at its next request.')
  await all.getByRole('button', { name: 'Yes, revoke them all' }).click()
  await expect(all.getByRole('status')).toContainText('3 tokens and 1 connected app are revoked.')
  await expect(page.getByRole('region', { name: 'Tokens' })).toContainText('No tokens yet')
  await expect(page.getByRole('region', { name: 'Connected apps' })).toContainText('No connected apps')
})

test('expired tokens are in a group of their own; connected apps name their brains', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  const expired = tokens.getByRole('list', { name: 'Expired' })
  await expect(expired.getByRole('listitem')).toHaveCount(1)
  await expect(expired).toContainText('Old laptop')
  await expect(expired).toContainText('Ended 30 Aug 2026')
  await expect(tokens.getByRole('list', { name: 'Your tokens' })).not.toContainText('Old laptop')
  const cursor = page
    .getByRole('region', { name: 'Connected apps' })
    .getByRole('listitem')
    .filter({ hasText: 'Cursor' })
  await expect(cursor).toContainText('Growth')
  await expect(cursor).not.toContainText('growth')
})

test('email notices: a refusal puts the box back and says why', async ({ page, context, baseURL }) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/notices')
  const notices = page.getByRole('region', { name: 'Email notices' })
  const growth = notices.getByRole('checkbox', { name: /Growth/ })
  await expect(growth).not.toBeChecked()
  await s.state('notify', 'error')
  await growth.click()
  await expect(notices.getByRole('alert')).toContainText('Something went wrong on the server')
  await expect(growth).not.toBeChecked()
})

test('the second factor: a code that is not 6 digits is said at once, without asking the server', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  const tf = page.getByRole('region', { name: 'Second factor' })
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf.getByRole('img', { name: 'QR code of the key' })).toBeVisible()
  // The keyboard is on the code, put there by the screen.
  await expect(tf.getByLabel('Code from the app')).toBeFocused()
  let asked = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/v1/me/totp/confirm')) asked += 1
  })
  await tf.getByLabel('Code from the app').fill('12')
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf.getByRole('alert')).toContainText('Type the 6 digits your app shows.')
  expect(asked).toBe(0)
  // Cancel gives the keyboard back to the button that opened it.
  await tf.getByRole('button', { name: 'Cancel' }).click()
  await expect(tf.getByRole('button', { name: 'Turn on' })).toBeFocused()
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await tf.getByLabel('Code from the app').fill(CODE)
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf.getByRole('status')).toContainText('The second factor is on.')
  await expect(tf.getByRole('status')).toBeFocused()
})

test('a token or a key shown is forgotten when the page goes to the back/forward cache', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  await tokens.getByRole('button', { name: 'Create a token' }).click()
  await tokens.getByLabel('Name').fill('Cached')
  await tokens.getByRole('button', { name: 'Create token' }).click()
  const secret = String(
    await tokens.getByRole('region', { name: 'Your new token' }).locator('pre code').textContent(),
  ).trim()
  const away = () =>
    page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await away()
  await expect(tokens.getByRole('region', { name: 'Your new token' })).toHaveCount(0)
  await secretGone(page, secret)
  await tab(page, 'Security')
  await page.getByRole('region', { name: 'Second factor' }).getByRole('button', { name: 'Turn on' }).click()
  await expect(page.getByText('JBSW Y3DP')).toBeVisible()
  await away()
  await expect(page.getByText('JBSW Y3DP')).toHaveCount(0)
  await secretGone(page, secret)
})

test('the second factor: turned on with a code from the app, and off again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  const tf = page.getByRole('region', { name: 'Second factor' })
  await expect(tf).toContainText('Off')
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf).toContainText('JBSW Y3DP EHPK 3PXP JBSW Y3DP')
  await expect(tf.getByRole('link', { name: 'Open in your authenticator app' })).toHaveAttribute(
    'href',
    /^otpauth:\/\/totp\//,
  )
  await tf.getByLabel('Code from the app').fill('000000')
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf.getByRole('alert')).toContainText('The code is not right.')
  await tf.getByLabel('Code from the app').fill(CODE)
  await tf.getByRole('button', { name: 'Turn on' }).click()
  await expect(tf.getByRole('status')).toContainText('The second factor is on.')
  await expect(tf).not.toContainText('JBSW')
  await tf.getByRole('button', { name: 'Turn off' }).click()
  await tf.getByLabel('Code from the app').fill(CODE)
  await tf.getByRole('button', { name: 'Turn off the second factor' }).click()
  await expect(tf.getByRole('status')).toContainText('The second factor is off.')
})

test('sign out everywhere asks first, then leads to sign-in', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/security')
  const out = page.getByRole('region', { name: 'Sign out everywhere' })
  await out.getByRole('button', { name: 'Sign out everywhere' }).click()
  await expect(out).toContainText('Tokens and connected apps keep working')
  await out.getByRole('button', { name: 'Yes, sign out everywhere' }).click()
  await expect(page).toHaveURL(/\/sign-in$/)
  await expect(page.getByRole('status').filter({ hasText: 'Signed out.' })).toBeVisible()
})

test('the account menu leads to the profile and to connecting an agent', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  await page.goto('/')
  await page.getByRole('button', { name: /Account/ }).click()
  await page.locator('#account-menu').getByRole('link', { name: 'Profile' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
  await page.getByRole('button', { name: /Account/ }).click()
  await page.locator('#account-menu').getByRole('link', { name: 'Connect your agent' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Connect your agent' })).toBeVisible()
})

test('states: loading has the shape, empty says what a token is, an error offers to try again', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', { tokens: 'loading', apps: 'empty' })
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  await expect(tokens.locator('[data-state="loading"]')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Connected apps' })).toContainText('No connected apps')
  await s.state('tokens', 'empty')
  await page.reload()
  await expect(tokens.locator('[data-state="empty"]')).toContainText('No tokens yet')
  await s.state('tokens', 'error')
  await page.reload()
  await expect(tokens.getByRole('alert')).toContainText('This did not load')
  await s.state('tokens', 'normal')
  await tokens.getByRole('button', { name: 'Try again' }).click()
  await expect(tokens.getByRole('listitem').filter({ hasText: 'CI reader' })).toBeVisible()
})

test('much data: tokens come 20 at a time', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', { tokens: 'much-data' })
  await page.goto('/profile/agents')
  const tokens = page.getByRole('region', { name: 'Tokens' })
  await expect(tokens.getByRole('list', { name: 'Your tokens' }).getByRole('listitem')).toHaveCount(20)
  await tokens.getByRole('button', { name: 'Show all 42' }).click()
  await expect(tokens.getByRole('list', { name: 'Your tokens' }).getByRole('listitem')).toHaveCount(42)
})

test('offline: writes are off and say why', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile/agents')
  await expect(page.getByRole('region', { name: 'Tokens' }).getByRole('listitem').first()).toBeVisible()
  await context.setOffline(true)
  const tokens = page.getByRole('region', { name: 'Tokens' })
  await expect(tokens.getByRole('button', { name: 'Create a token' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await expect(
    tokens.getByText('You are offline: this cannot be sent until the connection is back.').first(),
  ).toBeVisible()
  await context.setOffline(false)
})

for (const width of [320, 375] as const) {
  test(`at ${width} px nothing scrolls sideways, with a token shown`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 740 })
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/profile/agents')
    const tokens = page.getByRole('region', { name: 'Tokens' })
    await tokens.getByRole('button', { name: 'Create a token' }).click()
    await tokens.getByLabel('Name').fill('Phone')
    await tokens.getByRole('button', { name: 'Create token' }).click()
    await expect(tokens.getByRole('region', { name: 'Your new token' })).toBeVisible()
    await noSideScroll(page)
    await tab(page, 'Security')
    await page.getByRole('region', { name: 'Second factor' }).getByRole('button', { name: 'Turn on' }).click()
    await noSideScroll(page)
  })
}

// The two states are audited apart, each in view: with both open, the second factor's code field takes the
// focus and scrolls the token under the sticky top bar, which is a layout of the test, not of a person.
for (const theme of MODES) {
  test(`axe: profile with a token shown, then the second factor being set up, ${theme}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript(keepMode, theme)
    await page.goto('/profile/agents')
    const audit = async (where: string) => {
      const r = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze()
      const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      expect(bad.map((v) => `${where}: ${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([])
    }
    const tokens = page.getByRole('region', { name: 'Tokens' })
    await tokens.getByRole('button', { name: 'Create a token' }).click()
    await audit('new token form')
    await tokens.getByLabel('Name').fill('Axe')
    await tokens.getByRole('button', { name: 'Create token' }).click()
    await expect(tokens.getByRole('region', { name: 'Your new token' })).toBeVisible()
    await audit('token shown')
    await tokens.getByRole('button', { name: 'Done, hide the token' }).click()
    await tab(page, 'Security')
    await page.getByRole('region', { name: 'Second factor' }).getByRole('button', { name: 'Turn on' }).click()
    await expect(page.getByLabel('Code from the app')).toBeVisible()
    await audit('second factor')
  })
}

// D13: the four tabs, each at its own address; D14: everything the profile did is in one of them.
const TABS = [
  ['Account', '/profile', ['Name', 'Email']],
  ['Security', '/profile/security', ['Password', 'Second factor', 'Sign out everywhere']],
  ['Agents', '/profile/agents', ['Connected apps', 'Tokens', 'Revoke everything']],
  ['Notices', '/profile/notices', ['Email notices']],
] as const

test('D13 and D14: each tab has its address, survives a reload and going back, and holds its parts in order', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const nav = page.getByRole('navigation', { name: 'Parts of your profile' })
  const shows = async (name: string, parts: readonly string[]) => {
    await expect(nav.getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
    await expect(nav.locator('[aria-current]')).toHaveCount(1)
    await expect(page.locator('main h2')).toHaveText([...parts])
  }
  await page.goto('/profile')
  await expect(nav.getByRole('link')).toHaveText(TABS.map(([name]) => name))
  for (const [name, path, parts] of TABS) {
    // By keyboard, as a link.
    await nav.getByRole('link', { name }).press('Enter')
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await shows(name, parts)
    await page.reload()
    await shows(name, parts)
  }
  await page.goBack()
  await shows('Agents', TABS[2][2])
  await page.goBack()
  await shows('Security', TABS[1][2])
  await page.goForward()
  await shows('Agents', TABS[2][2])
  // The address the tokens had before there were tabs: mails and the answers of the server have it.
  await page.goto('/profile/tokens')
  await shows('Agents', TABS[2][2])
  await expect(page.getByRole('heading', { name: 'Tokens' })).toBeInViewport()
})

test('D15: a new name, with no password, shows in the menu and in People; an empty one is said on its box', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile')
  const form = page.getByRole('form', { name: 'Change your name' })
  const box = form.getByLabel('Your name')
  await expect(box).toHaveValue('Eric')
  await box.fill('  ')
  await box.press('Enter')
  await expect(box).toBeFocused()
  await expect(box).toHaveAccessibleDescription('Type a name of 1 to 80 characters.')
  await box.fill('Eric the Second')
  await box.press('Enter')
  await expect(form.getByRole('status')).toHaveText('Saved. Others see you as Eric the Second now.')
  await expect(form.getByRole('status')).toBeFocused()
  await expect(page.getByRole('button', { name: /Account/ })).toContainText('Eric the Second')
  await page.goto('/people')
  await expect(page.getByRole('main')).toContainText('Eric the Second')
})

test('D16: in People, my own card changes my name in place; the card of another has no button for it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people')
  await page.getByRole('main').getByRole('button', { name: /^Eric/ }).first().click()
  const card = page.locator('dialog.side')
  await card.getByRole('button', { name: 'Edit name' }).click()
  const box = card.getByRole('textbox', { name: 'Your name' })
  await expect(box).toBeFocused()
  await card.getByRole('button', { name: 'Cancel' }).click()
  await expect(card.getByRole('button', { name: 'Edit name' })).toBeFocused()
  await card.getByRole('button', { name: 'Edit name' }).press('Enter')
  await box.fill('Eric the Third')
  await box.press('Enter')
  await expect(card.getByRole('heading', { level: 2 })).toHaveText('Eric the Third')
  await expect(page.getByRole('button', { name: /Account/ })).toContainText('Eric the Third')
  await page.keyboard.press('Escape')
  await page.getByRole('main').getByRole('button', { name: /^Ana/ }).first().click()
  await expect(card.getByRole('heading', { level: 2 })).toContainText('Ana')
  await expect(card.getByRole('button', { name: 'Edit name' })).toHaveCount(0)
  await page.goto('/profile')
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Eric the Third')
})

test('D16: with my name being changed, another person is another card: the form does not stay on it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/people')
  const list = page.getByRole('main')
  await list.getByRole('button', { name: /^Eric/ }).first().click()
  const panel = page.locator('dialog.side')
  await panel.getByRole('button', { name: 'Edit name' }).click()
  await panel.getByRole('textbox', { name: 'Your name' }).fill('Half typed')
  await list.getByRole('button', { name: 'Ana', exact: true }).click()
  await expect(panel.getByRole('heading', { level: 2 })).toContainText('Ana')
  await expect(panel.getByRole('textbox', { name: 'Your name' })).toHaveCount(0)
  await list.getByRole('button', { name: /^Eric/ }).first().click()
  await expect(panel.getByRole('button', { name: 'Edit name' })).toBeVisible()
  await expect(panel.getByRole('textbox', { name: 'Your name' })).toHaveCount(0)
})

test('D15: saved is saved, whatever takes its time after', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile')
  const form = page.getByRole('form', { name: 'Change your name' })
  await expect(form).toBeVisible()
  // Who I am is asked again and never answers.
  await page.route('**/v1/me', () => {})
  await form.getByLabel('Your name').fill('Eric the Patient')
  await form.getByLabel('Your name').press('Enter')
  await expect(form.getByRole('status')).toHaveText('Saved. Others see you as Eric the Patient now.')
  await expect(form.getByRole('button', { name: 'Save the name' })).toBeEnabled()
  // A name with what nobody sees is said here, not sent.
  await form.getByLabel('Your name').fill('Er\u200bic')
  await form.getByLabel('Your name').press('Enter')
  await expect(form.getByLabel('Your name')).toHaveAccessibleDescription(/characters nobody can see/)
})

test('D13: the links from inside lead to their tab, and the one of the tokens down to them', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const tabNow = page
    .getByRole('navigation', { name: 'Parts of your profile' })
    .locator('[aria-current="page"]')
  await page.goto('/people')
  await page.getByRole('main').getByRole('button', { name: /^Eric/ }).first().click()
  await page.locator('dialog.side').getByRole('link', { name: 'Open your profile' }).click()
  await expect(tabNow).toHaveText('Security')
  await expect(page.getByRole('region', { name: 'Password' })).toBeVisible()
  await page.getByRole('link', { name: 'See your agents' }).click()
  await expect(tabNow).toHaveText('Agents')
  await expect(page.getByRole('region', { name: 'Tokens' })).toBeVisible()
  // On a phone the tokens are under the connected apps.
  await page.setViewportSize({ width: 390, height: 600 })
  await page.goto('/profile/tokens')
  await expect(page.getByRole('heading', { name: 'Tokens', exact: true })).toBeInViewport()
  await expect.poll(() => page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBeGreaterThan(100)
  await page.goto('/profile/agents')
  await expect(page.getByRole('heading', { name: 'Connected apps', exact: true })).toBeInViewport()
})

for (const width of [390, 1440])
  for (const mode of ['light', 'dark'] as const)
    test(`D16: my card reads whole while I change my name: ${width} px, ${mode}`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in')
      await page.addInitScript(keepMode, mode)
      await page.setViewportSize({ width, height: 900 })
      for (const locale of ['en', 'es']) {
        await page.goto('/people')
        await page.evaluate((l) => localStorage.setItem('rscb.locale', l), locale)
        await page.reload()
        await page.getByRole('main').getByRole('button', { name: /^Eric/ }).first().click()
        const card = page.locator('dialog.side')
        const shot = async (state: string) => {
          await noSideScroll(page)
          expect((await new AxeBuilder({ page }).analyze()).violations, state).toEqual([])
          if (process.env.SHOTS_DIR)
            await page.screenshot({
              path: `${process.env.SHOTS_DIR}/people-name-${state}-${mode}-${width}-${locale}.png`,
            })
        }
        await expect(card.locator('.edit-name')).toBeVisible()
        await shot('1-card')
        await card.locator('.edit-name').click()
        await card.locator('#own-name').fill('')
        await card.locator('#own-name').press('Enter')
        await expect(card.locator('#own-name')).toHaveAttribute('aria-invalid', 'true')
        await shot('2-editing')
      }
    })

test('with no agent yet, the tab says what one is and how to connect it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', { tokens: 'empty', apps: 'empty' })
  await page.goto('/profile/agents')
  const apps = page.getByRole('region', { name: 'Connected apps' })
  await expect(apps).toContainText('Connecting it takes a minute')
  await apps.getByRole('link', { name: 'Connect your agent' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Connect your agent' })).toBeVisible()
})

for (const width of [390, 1440, 2560])
  for (const mode of MODES)
    test(`the four tabs read whole and pass axe: ${width} px, ${mode}`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.setTimeout(60_000)
      await scenario(context, baseURL as string, 'signed-in')
      await page.addInitScript(keepMode, mode)
      const high = width === 2560 ? 1290 : 900
      await page.setViewportSize({ width, height: high })
      for (const locale of ['en', 'es'])
        for (const [name, path] of TABS) {
          await page.goto(path)
          await page.evaluate((l) => localStorage.setItem('rscb.locale', l), locale)
          await page.reload()
          await expect(page.locator('main h2').first()).toBeVisible()
          await expect(page.locator('main [data-state="loading"]')).toHaveCount(0)
          await noSideScroll(page)
          if (locale === 'en') expect((await new AxeBuilder({ page }).analyze()).violations, name).toEqual([])
          if (process.env.SHOTS_DIR && !mode.startsWith('contrast')) {
            // The screen scrolls inside its sheet: a window tall enough shows all of it.
            const more = await page.evaluate(() => {
              const m = document.getElementById('main') as HTMLElement
              return m.scrollHeight - m.clientHeight
            })
            await page.setViewportSize({ width, height: high + more })
            await page.screenshot({
              path: `${process.env.SHOTS_DIR}/profile-${name.toLowerCase()}-${mode}-${width}-${locale}.png`,
              fullPage: true,
            })
            await page.setViewportSize({ width, height: high })
          }
        }
    })
