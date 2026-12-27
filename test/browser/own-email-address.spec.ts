// Changing the email one signs in with (the profile) and the address of the installation (Branding), as a person does it
// (spec own-email-and-address): what it brings is read before, each refusal is said on its field, D9 (the page opened at
// another address offers it), D10 (somebody else changed it meanwhile), and D12 (phone and desk, light and dark, English
// and Spanish, by keyboard, with axe). With SHOTS_DIR set, each state is also written there as a picture.
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { CODE, expect, keepMode, MODES, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

const ELSEWHERE = 'https://brain.example.test'
const SHOTS = process.env.SHOTS_DIR
const status = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text })
const email = (page: Page) => page.getByRole('region', { name: 'Email', exact: true })
const address = (page: Page) => page.getByRole('region', { name: 'Address', exact: true })

test.describe('the email you sign in with', () => {
  test('says what it brings, changes it by keyboard, and shows the new one everywhere', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/profile')
    const box = email(page)
    await expect(box).toContainText('You sign in with eric@example.test')
    // Closed until it is asked for.
    await expect(page.getByLabel('Current password', { exact: true })).toHaveCount(0)
    await box.getByRole('button', { name: 'Change email' }).press('Enter')
    await expect(box.getByLabel('New email')).toBeFocused()
    await expect(box.getByRole('listitem')).toHaveCount(4)
    await expect(box).toContainText('We write to eric@example.test')
    await page.keyboard.type('Eric.New@example.test')
    await page.keyboard.press('Tab')
    await expect(box.getByLabel('Current password', { exact: true })).toBeFocused()
    await page.keyboard.type(PASSWORD)
    await page.keyboard.press('Enter')
    const said = status(page, 'From now on you sign in with eric.new@example.test')
    await expect(said).toBeFocused()
    await expect(said).toContainText('We wrote to eric@example.test')
    await expect(box).toContainText('You sign in with eric.new@example.test')
    await expect(page.locator('.title-row')).toContainText('eric.new@example.test')
    await expect(box.getByLabel('New email')).toHaveCount(0)
  })

  test('each problem is said on its field, with the keyboard there; Cancel changes nothing', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/profile')
    const box = email(page)
    const open = box.getByRole('button', { name: 'Change email' })
    await open.click()
    const [next, current] = [box.getByLabel('New email'), box.getByLabel('Current password', { exact: true })]
    let asked = 0
    page.on('request', (r) => {
      if (r.url().endsWith('/v1/me/email')) asked += 1
    })
    await open.click()
    await expect(next).toBeFocused()
    await expect(next).toHaveAccessibleDescription(/Type an email/)
    await expect(current).toHaveAccessibleDescription(/Type your current password/)
    await next.fill('ERIC@example.test ')
    await current.fill('not the one')
    await open.click()
    await expect(next).toHaveAccessibleDescription(/already your email/)
    expect(asked, 'nothing was sent yet').toBe(0)
    await next.fill('eric.new@example.test')
    await open.click()
    await expect(current).toBeFocused()
    await expect(current).toHaveAccessibleDescription(/current password is not right/)
    await current.fill(PASSWORD)
    await next.fill('Ana@Example.test')
    await open.click()
    await expect(next).toBeFocused()
    await expect(next).toHaveAccessibleDescription(/Another account here already uses that email/)
    await box.getByRole('button', { name: 'Cancel' }).click()
    await expect(box.getByRole('button', { name: 'Change email' })).toBeFocused()
    await expect(box).toContainText('You sign in with eric@example.test')
    // Opened again, nothing typed is there, the password least of all.
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(next).toHaveValue('')
    await expect(current).toHaveValue('')
  })

  test('with a second factor it asks for the code; without mail nothing is promised; with Factory it says so', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(
      context,
      baseURL as string,
      'signed-in',
      {},
      {
        mail: false,
        factoryUrl: 'https://factory.example.test',
      },
    )
    await page.goto('/profile/security')
    const factor = page.getByRole('region', { name: 'Second factor' })
    await factor.getByRole('button', { name: 'Turn on' }).click()
    await factor.getByLabel('Code from the app').fill(CODE)
    await factor.getByRole('button', { name: 'Turn on' }).click()
    await expect(factor.getByRole('status')).toContainText('The second factor is on.')
    await page.goto('/profile')
    const box = email(page)
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(box).toContainText('ask an administrator of RSC Factory to confirm it')
    await expect(box).toContainText('Your authenticator app may go on showing the old email')
    await expect(box).not.toContainText('We write to')
    await box.getByLabel('New email').fill('eric.new@example.test')
    await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
    const code = box.getByLabel('Code from your authenticator app')
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(code).toBeFocused()
    await code.fill('000000')
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(code).toHaveAccessibleDescription(/The code is not right/)
    await code.fill(CODE)
    await box.getByRole('button', { name: 'Change email' }).click()
    const said = status(page, 'From now on you sign in with eric.new@example.test')
    await expect(said).toBeFocused()
    await expect(said).not.toContainText('We wrote')
  })
})

test.describe('an answer that is lost on its way', () => {
  test('the change was done: the page reads the account again, says so and shows the new one', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/profile')
    const box = email(page)
    const fill = async (to: string) => {
      await box.getByRole('button', { name: 'Change email' }).click()
      await box.getByLabel('New email').fill(to)
      await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
      await box.getByRole('button', { name: 'Change email' }).click()
    }
    // The server does it, and the connection goes before it can say.
    await page.route('**/v1/me/email', async (r) => {
      await r.fetch()
      await r.abort('connectionreset')
    })
    await fill('eric.new@example.test')
    await expect(status(page, 'From now on you sign in with eric.new@example.test')).toBeFocused()
    await expect(box).toContainText('You sign in with eric.new@example.test')
    // Nothing at all answers for a while: tried again, it was done the first time.
    await page.route('**/v1/me', (r) => r.abort('connectionreset'))
    await fill('eric.two@example.test')
    await expect(box.getByRole('alert')).toBeVisible()
    await page.unroute('**/v1/me')
    await page.unroute('**/v1/me/email')
    await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(status(page, 'From now on you sign in with eric.two@example.test')).toBeFocused()
    await expect(box).toContainText('You sign in with eric.two@example.test')
  })

  test('the change was not done: what is said is that it could not be reached, and nothing else', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/profile')
    const box = email(page)
    await page.route('**/v1/me/email', (r) => r.abort('connectionreset'))
    await box.getByRole('button', { name: 'Change email' }).click()
    await box.getByLabel('New email').fill('eric.new@example.test')
    await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
    await box.getByRole('button', { name: 'Change email' }).click()
    await expect(box.getByRole('alert')).toContainText('could not be reached')
    await expect(box.getByLabel('New email')).toHaveValue('eric.new@example.test')
    await expect(box).toContainText('You sign in with eric@example.test')
  })
})

test.describe('the address of the installation', () => {
  test('D9: opened at another address, it says so and offers it; saved, the notice goes', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/branding')
    // The name, the address and the logo, in one place.
    for (const name of ['Name', 'Address', 'Logo'])
      await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
    const box = address(page)
    const note = box.getByRole('note')
    await expect(note).toContainText(
      `You opened this page at ${baseURL}, but links and invitations lead to ${ELSEWHERE}.`,
    )
    const use = note.getByRole('button', { name: `Use ${baseURL}` })
    await use.click()
    const ask = page.getByRole('dialog', { name: 'Change the address?' })
    await expect(ask).toContainText(baseURL as string)
    await expect(ask.getByRole('listitem')).toHaveCount(4)
    await expect(ask.getByRole('note')).toContainText('only on this computer')
    await ask.getByRole('button', { name: 'Change the address' }).click()
    await expect(status(page, 'Saved.')).toBeFocused()
    await expect(note).toHaveCount(0)
    await expect(box.getByLabel('Address people open')).toHaveValue(baseURL as string)
  })

  test('typed by hand: what is wrong is said on the field; keeping the current one changes nothing', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { publicUrl: baseURL as string })
    await page.goto('/admin/branding')
    const box = address(page)
    await expect(box.getByRole('note')).toHaveCount(0)
    const field = box.getByLabel('Address people open')
    let asked = 0
    page.on('request', (r) => {
      if (r.method() === 'PUT') asked += 1
    })
    for (const [typed, said] of [
      ['', /Enter the address people open/],
      ['brain.example.com', /starts with https/],
      ['javascript:alert(1)', /starts with https/],
      ['https://ana:secret@brain.example.com', /Take the user and the password out/],
      [
        'https://brain.example.com/admin/branding',
        /Give only the start of the address: https:\/\/brain\.example\.com\./,
      ],
    ] as const) {
      await field.fill(typed)
      await field.press('Enter')
      await expect(field).toBeFocused()
      await expect(field).toHaveAccessibleDescription(said)
    }
    await field.fill('http://brain.example.com/')
    await field.press('Enter')
    const ask = page.getByRole('dialog', { name: 'Change the address?' })
    await expect(ask.getByRole('note')).toContainText('not encrypted')
    const link = ask.getByRole('link', { name: 'Open http://brain.example.com in another tab' })
    await expect(link).toHaveAttribute('href', 'http://brain.example.com')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await ask.getByRole('button', { name: 'Keep the current one' }).click()
    await expect(ask).toHaveCount(0)
    expect(asked).toBe(0)
    // What it says when it is the one there is, however it is typed.
    await field.fill(`${baseURL}/`)
    await field.press('Enter')
    await expect(status(page, 'Nothing changed.')).toBeFocused()
  })

  test('D10: somebody changed it meanwhile: theirs is shown, mine is kept to save again', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/admin/branding')
    const box = address(page)
    const field = box.getByLabel('Address people open')
    await field.fill('https://mine.example.com')
    const theirs = await page.request.put(`${baseURL}/v1/admin/settings`, {
      headers: { 'x-requested-with': 'rsc-brain-web' },
      data: { publicUrl: 'https://theirs.example.com' },
    })
    expect(theirs.status()).toBe(200)
    const save = async () => {
      await box.getByRole('button', { name: 'Change the address', exact: true }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Change the address' }).click()
    }
    await save()
    await expect(box.getByRole('alert')).toContainText('Someone changed this while you edited it.')
    await expect(box).toContainText('Address people open: https://theirs.example.com')
    await expect(field).toHaveValue('https://mine.example.com')
    await save()
    await expect(status(page, 'Saved.')).toBeFocused()
    await expect(box.getByRole('alert')).toHaveCount(0)
  })

  test('D7: whoever does not administer does not get there', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/admin/branding')
    await expect(page.getByText('Only the administration of this installation opens this.')).toBeVisible()
    await expect(page.getByLabel('Address people open')).toHaveCount(0)
  })
})

// D12. A long email and a long address: what is cut on a phone is cut with those.
const LONG = 'someone.with.a.very.long.name.indeed@a-very-long-department-name.example.com'
const SITE = 'https://the-memory-of-everybody.a-very-long-department-name.example.com:8443'
const WORDS = {
  en: {
    change: 'Change email',
    next: 'New email',
    now: 'Current password',
    site: 'Address people open',
    save: 'Change the address',
    email: 'Email',
    address: 'Address',
  },
  es: {
    change: 'Cambiar correo',
    next: 'Correo nuevo',
    now: 'Contraseña actual',
    site: 'Dirección que abre la gente',
    save: 'Cambiar la dirección',
    email: 'Correo electrónico',
    address: 'Dirección',
  },
}
for (const mode of MODES)
  for (const width of [390, 1440])
    for (const locale of ['en', 'es'] as const)
      for (const part of ['email', 'address'] as const)
        test(`D12: the ${part} reads whole and passes axe: ${mode}, ${width} px, ${locale}`, async ({
          page,
          context,
          baseURL,
        }) => {
          test.setTimeout(90_000)
          const t = WORDS[locale]
          await scenario(
            context,
            baseURL as string,
            'signed-in',
            {},
            { factoryUrl: 'https://factory.example.test' },
          )
          await page.addInitScript(keepMode, mode)
          await page.addInitScript((l) => localStorage.setItem('rscb.locale', l), locale)
          await page.setViewportSize({ width, height: 900 })
          const check = async (state: string, box: ReturnType<Page['getByRole']>) => {
            await noSideScroll(page)
            // Nothing of the part is wider than its box, and its sentences are 16 px.
            const cut = await box.evaluate((el) =>
              [el, ...el.querySelectorAll<HTMLElement>('p, li, form, .actions, .alert, button, strong, a')]
                .filter((x) => x.scrollWidth > x.clientWidth + 1 && x.clientWidth > 0)
                .map((x) => `${x.tagName}: ${x.textContent?.slice(0, 60)}`),
            )
            expect(cut, state).toEqual([])
            const small = await box.evaluate((el) =>
              [...el.querySelectorAll('.what-happens p, .what-happens li, p.breaks, .alert p')]
                .filter((x) => Number.parseFloat(getComputedStyle(x).fontSize) < 16)
                .map((x) => x.textContent),
            )
            expect(small, state).toEqual([])
            expect((await new AxeBuilder({ page }).analyze()).violations, state).toEqual([])
            if (SHOTS && !mode.startsWith('contrast')) {
              await box.scrollIntoViewIfNeeded()
              const el = await box.elementHandle()
              await el?.evaluate((x) => x.scrollIntoView({ block: 'start' }))
              await page.evaluate(() => window.scrollBy(0, -90))
              await page.screenshot({ path: join(SHOTS, `${state}-${mode}-${width}-${locale}.png`) })
            }
          }
          if (part === 'email') {
            await page.goto('/profile')
            const mine = page.getByRole('region', { name: t.email, exact: true })
            await expect(mine).toBeVisible()
            await check('email-1-closed', mine)
            const change = mine.getByRole('button', { name: t.change })
            await change.click()
            await check('email-2-open', mine)
            await change.click()
            await check('email-3-empty', mine)
            await mine.getByLabel(t.next).fill('ana@example.test')
            await mine.getByLabel(t.now, { exact: true }).fill(PASSWORD)
            await change.click()
            await expect(mine.getByLabel(t.next)).toHaveAttribute('aria-invalid', 'true')
            await check('email-4-taken', mine)
            await mine.getByLabel(t.next).fill(LONG)
            await change.click()
            await expect(mine.getByRole('status')).toContainText(LONG)
            await check('email-5-changed', mine)
            return
          }

          await page.goto('/admin/branding')
          const site = page.getByRole('region', { name: t.address, exact: true })
          const field = site.getByLabel(t.site)
          await expect(field).toBeVisible()
          await check('address-1-elsewhere', site)
          await field.fill(`${SITE}/admin/branding`)
          await field.press('Enter')
          await check('address-2-wrong', site)
          await field.fill(SITE)
          await field.press('Enter')
          const ask = page.getByRole('dialog')
          await check('address-3-ask', ask)
          await page.keyboard.press('Escape')
          await field.fill(SITE.replace('https', 'http'))
          await field.press('Enter')
          await check('address-4-not-encrypted', ask)
          await page.keyboard.press('Escape')
          await page.request.put(`${baseURL}/v1/admin/settings`, {
            headers: { 'x-requested-with': 'rsc-brain-web' },
            data: { publicUrl: 'https://theirs.example.com' },
          })
          await field.fill(SITE)
          await field.press('Enter')
          await ask.getByRole('button', { name: t.save }).click()
          await expect(site.getByRole('alert')).toBeVisible()
          await check('address-5-conflict', site)
          await field.press('Enter')
          await ask.getByRole('button', { name: t.save }).click()
          await expect(site.getByRole('alert')).toHaveCount(0)
          await expect(site.getByRole('status')).not.toBeEmpty()
          await check('address-6-saved', site)
        })
