// An email somebody put on themselves (spec own-email-and-address, D19), as people see it: their profile says what it means
// and what to do, without alarm; People marks it, and an administrator confirms it or takes it off; and the page of an
// invitation to it leads to the account there is. Phone and desk, light and dark, English and Spanish, with axe. With
// SHOTS_DIR set, each state is also written there as a picture. In the fixture, Ana signs in with the email of Marta, who
// is invited.
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { CODE, expect, INVITE, keepMode, noSideScroll, PASSWORD, RESET, scenario, test } from './fixture.ts'

const THEIRS = 'marta@example.test'
const SHOTS = process.env.SHOTS_DIR
const email = (page: Page) => page.getByRole('region', { name: 'Email', exact: true })
const card = (page: Page) => page.locator('dialog.side')
const openAna = async (page: Page) => {
  await page.goto('/people')
  await page.getByRole('main').getByRole('button', { name: 'Ana', exact: true }).click()
  await expect(card(page).getByRole('heading', { level: 2 })).toContainText('Ana')
}

test('the profile says it is not confirmed, what that means and whom to ask; an administrator has nothing to read', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  await page.goto('/profile')
  const box = email(page)
  await expect(box).toContainText('You sign in with ana@example.test')
  await expect(box).not.toContainText('not confirmed')
  await box.getByRole('button', { name: 'Change email' }).click()
  await expect(box.getByRole('listitem').filter({ hasText: 'starts as not confirmed' })).toHaveCount(1)
  await box.getByLabel('New email').fill('ana.new@example.test')
  await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
  await box.getByLabel('Code from your authenticator app').fill(CODE)
  await box.getByRole('button', { name: 'Change email' }).click()
  await expect(box).toContainText('Email not confirmed')
  await expect(box).toContainText('You sign in with it as usual')
  await expect(box).toContainText('ask an administrator (Eric)')
  // Accepting an invitation does not confirm it, whoever sent it.
  await expect(box).not.toContainText('confirms it too')
  // Back to the one that was hers: nothing to say.
  await box.getByRole('button', { name: 'Change email' }).click()
  await box.getByLabel('New email').fill('ana@example.test')
  await box.getByLabel('Current password', { exact: true }).fill(PASSWORD)
  await box.getByLabel('Code from your authenticator app').fill(CODE)
  await box.getByRole('button', { name: 'Change email' }).click()
  await expect(box).toContainText('You sign in with ana@example.test')
  await expect(box).not.toContainText('not confirmed')

  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/profile')
  await box.getByRole('button', { name: 'Change email' }).click()
  await expect(box.getByRole('listitem').filter({ hasText: 'not confirmed' })).toHaveCount(0)
})

test('People marks it, does not hide the invitation behind it, and confirms it after asking', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await page.goto('/people')
  const row = page.locator('[data-row="acc_ana"]')
  await expect(row).toContainText('Email not confirmed')
  // Whole, with the panel open at its side too.
  const mark = row.getByText('Email not confirmed')
  const cut = () =>
    mark.evaluate((el) => {
      const [box, cell] = [el.getBoundingClientRect(), el.closest('th')?.getBoundingClientRect()]
      return el.scrollWidth > el.clientWidth + 1 || box.right > (cell?.right ?? 0) + 1 || box.width < 80
    })
  expect(await cut()).toBe(false)
  await expect(page.getByRole('button', { name: THEIRS })).toBeVisible()
  await openAna(page)
  expect(await cut()).toBe(false)
  await expect(card(page)).toContainText(
    'Ana chose this email, and nobody has confirmed yet that it is theirs.',
  )
  await card(page).getByRole('button', { name: 'Confirm the email' }).press('Enter')
  const ask = page.getByRole('dialog', { name: `Is ${THEIRS} theirs?` })
  await expect(ask).toContainText('only if you know that Ana reads that email')
  await ask.getByRole('button', { name: 'Yes, confirm it' }).click()
  const said = card(page).getByRole('status').filter({ hasText: 'is confirmed as the email of Ana' })
  await expect(said).toBeFocused()
  await expect(card(page)).not.toContainText('not confirmed')
})

test('confirming says what an open invitation gives, and leaves it in the list to send again or withdraw', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await openAna(page)
  await card(page).getByRole('button', { name: 'Confirm the email' }).click()
  const ask = page.getByRole('dialog', { name: `Is ${THEIRS} theirs?` })
  await expect(ask).toContainText(`${THEIRS} has an open invitation.`)
  await expect(ask.locator('.chips-line')).toContainText('Growth')
  await expect(ask).toContainText('If Ana must not get that, withdraw the invitation')
  await ask.getByRole('button', { name: 'Yes, confirm it' }).click()
  await expect(card(page)).not.toContainText('not confirmed')
  const row = page.locator('[data-row="inv_pending_marta"]')
  await expect(row).toContainText('Invited')
  await row.getByRole('button', { name: THEIRS }).click()
  await expect(
    card(page)
      .getByRole('button', { name: /Send it again|again/ })
      .first(),
  ).toBeEnabled()
  await card(page).getByRole('button', { name: 'Withdraw' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw' }).last().click()
  await expect(row).toHaveCount(0)
  await expect(page.locator('[data-row="acc_ana"]')).toContainText(THEIRS)
  // With nothing open, there is nothing to say of it.
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await page.goto('/people?who=inv_pending_marta')
  await card(page).getByRole('button', { name: 'Withdraw' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw' }).last().click()
  await expect(row).toHaveCount(0)
  await openAna(page)
  await card(page).getByRole('button', { name: 'Confirm the email' }).click()
  await expect(ask).toContainText('only if you know')
  await expect(ask).not.toContainText('open invitation')
})

test('in the members of a brain it is marked, and whoever types it means nobody who is there', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await page.goto('/b/growth/members')
  const ana = page.locator('[data-member="acc_ana"]')
  await expect(ana).toContainText(THEIRS)
  await expect(ana.getByText('Email not confirmed')).toBeVisible()
  const form = page.getByRole('region', { name: 'Add a member' })
  const type = async (who: string) => {
    await form.getByRole('textbox').fill(who)
    await form.getByRole('textbox').press('Enter')
  }
  const said = form.getByRole('alert')
  await type('nobody.at.all@example.test')
  await expect(said).toBeVisible()
  const nobodys = String(await said.textContent())
  await type(THEIRS)
  await expect(said).toHaveText(nobodys)
  await expect(form).not.toContainText('Ana')
  await expect(ana.getByRole('combobox')).not.toBeFocused()
})

test('taken off them, they go back to the one they had, or to one of nobody', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await openAna(page)
  await card(page).getByRole('button', { name: 'Take this email off them' }).click()
  const ask = page.getByRole('dialog', { name: `Take ${THEIRS} off them?` })
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(card(page)).toContainText('Email not confirmed')
  await card(page).getByRole('button', { name: 'Take this email off them' }).click()
  await ask.getByRole('button', { name: 'Take this email off them' }).click()
  await expect(card(page).getByRole('status').filter({ hasText: 'Done.' })).toHaveText(
    'Done. Ana signs in with ana@example.test again.',
  )
  await expect(card(page)).not.toContainText('not confirmed')
  // It is said that they do not take it again, and an administrator may let them.
  await expect(card(page)).toContainText(`${THEIRS} was taken off Ana`)
  await card(page)
    .getByRole('button', { name: `Let them use it: ${THEIRS}` })
    .press('Enter')
  await expect(card(page).getByRole('status').filter({ hasText: 'on their account again' })).toBeFocused()
  await expect(card(page)).not.toContainText('was taken off')

  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'gone' })
  await openAna(page)
  await card(page).getByRole('button', { name: 'Take this email off them' }).click()
  await ask.getByRole('button', { name: 'Take this email off them' }).click()
  await expect(card(page).getByRole('status').filter({ hasText: 'Done.' })).toContainText(
    'they sign in with acc_ana@no-email.invalid for now',
  )
  // That one is nobody's: there is nothing to confirm nor to take, only to tell them.
  await expect(card(page)).toContainText('No email of their own')
  await expect(card(page).getByRole('button', { name: 'Confirm the email' })).toHaveCount(0)
})

test('a curator sees the mark on somebody else, and no button: an administrator decides', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member', {}, { curator: true })
  // Of another person: nobody confirms their own, whoever they are.
  await page.route('**/v1/people', async (r) => {
    const response = await r.fetch()
    const json = (await response.json()) as { people: Array<Record<string, unknown>> }
    for (const p of json.people) if (p.id === 'acc_eric') p.emailConfirmed = false
    await r.fulfill({ response, json })
  })
  await page.goto('/people')
  await page.getByRole('main').getByRole('button', { name: 'Eric', exact: true }).click()
  await expect(card(page).getByRole('heading', { level: 2 })).toContainText('Eric')
  await expect(card(page)).toContainText('An administrator can confirm it.')
  await expect(card(page).getByRole('button', { name: 'Confirm the email' })).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'Take this email off them' })).toHaveCount(0)
})

test('confirming says that an open invitation makes them an administrator, or lets them create brains', async ({
  page,
  context,
  baseURL,
}) => {
  for (const [rights, says] of [
    [{ isAdmin: true, canCreateBrains: true }, 'They will be an administrator of the installation.'],
    [{ isAdmin: false, canCreateBrains: true }, 'They will be able to create brains.'],
  ] as const) {
    await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
    await page.route(/\/v1\/invitations(\?|$)/, async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as { invitations: Array<Record<string, unknown>> }
      for (const i of json.invitations) if (i.email === THEIRS) Object.assign(i, rights)
      await r.fulfill({ response, json })
    })
    await openAna(page)
    await card(page).getByRole('button', { name: 'Confirm the email' }).click()
    await expect(page.getByRole('dialog', { name: `Is ${THEIRS} theirs?` })).toContainText(says)
    await page.unrouteAll({ behavior: 'wait' })
  }
})

test('whoever invites that email invites: it is not taken for the person who put it on themselves', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  const asked: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST') asked.push(new URL(r.url()).pathname)
  })
  await page.goto('/people?invite=1')
  await page.getByLabel('Emails').fill(THEIRS)
  await page.getByLabel('Emails').press('Enter')
  await card(page).getByRole('checkbox', { name: 'Growth' }).check()
  await card(page).locator('button[type="submit"], .actions button').first().click()
  await expect.poll(() => asked.filter((x) => x === '/v1/invitations').length).toBe(1)
  expect(asked.filter((x) => x.endsWith('/members'))).toEqual([])
})

test('the page of the invitation: signed in with that email, it is accepted with that account', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member', {}, { unconfirmed: true })
  await page.goto(`/invite#token=${INVITE}`)
  await expect(page.getByText('You are signed in as Ana, with this email.')).toBeVisible()
  await expect(page.getByLabel('Choose a password')).toHaveCount(0)
  await page.getByRole('button', { name: 'Accept with this account' }).press('Enter')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('main')).toContainText('Growth')
  await page.goto('/profile')
  await expect(email(page)).toContainText(THEIRS)
  await expect(email(page)).not.toContainText('not confirmed')
})

test('signed out, or in as another: it leads to signing in with it and back, and says what to do if it is not theirs', async ({
  page,
  context,
  baseURL,
}) => {
  for (const preset of ['signed-out', 'signed-in'] as const) {
    await context.clearCookies()
    await scenario(context, baseURL as string, preset, {}, { unconfirmed: true })
    await page.goto('/sign-in')
    await page.goto(`/invite#token=${INVITE}`)
    await expect(page.getByText('An account here already signs in with this email.')).toBeVisible()
    await expect(page.getByText('tell an administrator that somebody else has your email')).toBeVisible()
    if (preset === 'signed-in') await expect(page.getByText('That signs Eric out')).toBeVisible()
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByLabel('Email').fill(THEIRS)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByLabel('Code from your authenticator app').fill(CODE)
    await page.getByRole('button', { name: 'Verify and sign in' }).click()
    await expect(page).toHaveURL(/\/invite$/)
    await expect(page.getByRole('button', { name: 'Accept with this account' })).toBeVisible()
  }
})

test('the account of that email is deactivated: the page says who brings it back, and sends nobody to sign in', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out', {}, { unconfirmed: 'off' })
  await page.goto(`/invite#token=${INVITE}`)
  await expect(page.getByText('The account of this email is deactivated.')).toBeVisible()
  await expect(page.getByText('Ask an administrator to reactivate it in People.')).toBeVisible()
  await expect(page.locator('.door-card').getByRole('button', { name: 'Sign in' })).toHaveCount(0)
  await expect(page.getByLabel('Choose a password')).toHaveCount(0)
})

const T = {
  en: {
    email: 'Email',
    confirm: 'Confirm the email',
    free: 'Take this email off them',
    keep: 'Cancel',
    link: 'Link for a new password',
    off: 'Deactivate',
    password: 'New password',
    save: 'Save the new password',
  },
  es: {
    email: 'Correo electrónico',
    confirm: 'Confirmar el correo',
    free: 'Quitarle este correo',
    keep: 'Cancelar',
    link: 'Enlace para nueva contraseña',
    off: 'Desactivar',
    password: 'Nueva contraseña',
    save: 'Guardar la contraseña nueva',
  },
}
for (const mode of ['light', 'dark'] as const)
  for (const width of [390, 1440])
    for (const locale of ['en', 'es'] as const)
      test(`each state reads whole and passes axe: ${mode}, ${width} px, ${locale}`, async ({
        page,
        context,
        baseURL,
      }) => {
        test.setTimeout(120_000)
        const t = T[locale]
        await page.addInitScript(keepMode, mode)
        await page.addInitScript((l) => localStorage.setItem('rscb.locale', l), locale)
        await page.setViewportSize({ width, height: 900 })
        const check = async (state: string, box: Locator) => {
          await noSideScroll(page)
          const cut = await box.evaluate((el) =>
            [el, ...el.querySelectorAll<HTMLElement>('p, .actions, button, strong, .tag')]
              .filter((x) => x.scrollWidth > x.clientWidth + 1 && x.clientWidth > 0)
              .map((x) => `${x.tagName}: ${x.textContent?.slice(0, 60)}`),
          )
          expect(cut, state).toEqual([])
          expect((await new AxeBuilder({ page }).analyze()).violations, state).toEqual([])
          if (!SHOTS) return
          await box.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(SHOTS, `unconfirmed-${state}-${mode}-${width}-${locale}.png`) })
        }
        await scenario(context, baseURL as string, 'member', {}, { unconfirmed: true })
        await page.goto('/profile')
        const mine = page.getByRole('region', { name: t.email, exact: true })
        await expect(mine.locator('.unconfirmed')).toBeVisible()
        await check('profile', mine)
        await page.goto(`/invite#token=${INVITE}`)
        const door = page.locator('.door-card')
        await expect(door.locator('button[type="submit"]')).toBeVisible()
        await check('invite-own', door)

        await context.clearCookies()
        await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'gone' })
        await page.goto('/sign-in')
        await page.goto(`/invite#token=${INVITE}`)
        await expect(door.getByRole('button')).toBeVisible()
        await check('invite-other', door)
        await page.goto('/people')
        await expect(page.locator('[data-row="acc_ana"]').locator('.tag')).toBeVisible()
        await check('people-list', page.locator('.people-table'))
        await page.getByRole('main').getByRole('button', { name: 'Ana', exact: true }).click()
        await expect(card(page).locator('.unconfirmed')).toBeVisible()
        await check('people-card', card(page).locator('.unconfirmed'))
        await card(page).getByRole('button', { name: t.confirm }).click()
        const ask = page.locator('dialog[open]').last()
        await check('people-confirm', ask)
        await ask.getByRole('button', { name: t.keep }).click()
        await card(page).getByRole('button', { name: t.free }).click()
        await check('people-free', ask)
        await ask.getByRole('button', { name: t.free }).click()
        await expect(card(page).locator('#people-said')).toContainText('no-email.invalid')
        await check('people-freed', card(page).locator('.who-facts'))

        await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
        await page.goto('/b/growth/members')
        await expect(page.locator('[data-member="acc_ana"] .tag')).toBeVisible()
        await check('members', page.locator('[data-member="acc_ana"]'))
        await context.clearCookies()
        await scenario(context, baseURL as string, 'signed-out', {}, { unconfirmed: 'off' })
        await page.goto('/sign-in')
        await page.goto(`/invite#token=${INVITE}`)
        await expect(door.locator('div.form')).toBeVisible()
        await check('invite-off', door)

        // Of somebody who administers.
        await context.clearCookies()
        await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'admin' })
        await page.goto('/people?who=acc_ana')
        await expect(card(page).locator('.unconfirmed')).toBeVisible()
        await check('admin-card', card(page).locator('.unconfirmed'))
        await card(page).getByRole('button', { name: t.confirm }).click()
        await check('admin-confirm', ask)
        await ask.getByRole('button', { name: t.keep }).click()
        await card(page).getByRole('button', { name: t.link, exact: true }).click()
        await expect(card(page).locator('.link-box')).toBeVisible()
        await check('admin-link', card(page).locator('.link-box'))

        // A link that recovers the account: whoever makes it, and whoever opens it, with each of the emails it may leave.
        for (const what of [true, 'gone'] as const) {
          const of = what === 'gone' ? 'nobodys' : 'back'
          await context.clearCookies()
          await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: what })
          await page.goto('/people?who=acc_ana')
          await card(page).getByRole('button', { name: t.link, exact: true }).click()
          await expect(card(page).locator('.link-box')).toBeVisible()
          await check(`link-${of}`, card(page).locator('.link-box'))
          if (what === true) {
            await card(page).getByRole('button', { name: t.off }).click()
            await expect(ask.locator('.to-check a')).toBeVisible()
            await check('deactivate-stays', ask)
          }
          await context.clearCookies()
          await page.goto(`/reset#token=${RESET}`)
          await expect(page.locator('[data-state="recovers"]')).toBeVisible()
          await check(`reset-${of}`, door)
          await page.getByLabel(t.password, { exact: true }).fill('a new long passphrase')
          await page.getByRole('button', { name: t.save }).click()
          await expect(door.getByRole('heading')).toBeFocused()
          await check(`reset-${of}-done`, door)
        }
      })

// A link for a new password that an administrator made, on an account whose email is not its last confirmed one: it puts
// that one back, and whoever has it is told before they use it (D20).
test.describe('a link for a new password that recovers the account', () => {
  const main = (page: Page) => page.getByRole('main')
  test('whoever makes it is told what it does, and so is whoever opens it, before and after', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
    await openAna(page)
    await card(page).getByRole('button', { name: 'Link for a new password' }).click()
    const box = card(page).getByRole('region', { name: 'New password for Ana' })
    await expect(box).toContainText('puts back the last confirmed email of Ana')
    await expect(box).toContainText('they sign in with ana@example.test')
    await expect(box).toContainText('ends their tokens and connected apps')
    await expect(box).toContainText('turns their second factor off')

    await page.goto(`/reset#token=${RESET}`)
    await expect(main(page)).toContainText('You will sign in with ana@example.test and the new password.')
    await expect(main(page)).toContainText('its tokens and connected apps stop too')
    await expect(main(page)).toContainText('The second factor is turned off')
    await page.getByLabel('New password').fill('a new long passphrase')
    await page.getByRole('button', { name: 'Save the new password' }).click()
    await expect(page.getByRole('heading', { name: 'Your password is changed' })).toBeFocused()
    await expect(main(page)).toContainText('Sign in with ana@example.test and the new password.')
    await expect(main(page)).toContainText('the connected apps of your account stopped')
    await expect(main(page)).not.toContainText('did not stop')
    await expect(main(page)).toContainText('The second factor is off')
  })

  test('with that email of somebody else by now, it says the one to sign in with, and it can be copied', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'gone' })
    await page.goto(`/reset#token=${RESET}`)
    await expect(main(page)).toContainText(
      'Somebody else has the last confirmed email of your account by now',
    )
    await expect(main(page)).toContainText('acc_ana@no-email.invalid')
    await page.getByLabel('New password').fill('a new long passphrase')
    await page.getByRole('button', { name: 'Save the new password' }).click()
    await expect(main(page)).toContainText('Sign in with acc_ana@no-email.invalid')
    await expect(main(page)).toContainText('put your own email in your profile')
    await expect(main(page).getByRole('button', { name: 'Copy email' })).toBeVisible()
  })
  test('on any other account it says none of it', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await openAna(page)
    await card(page).getByRole('button', { name: 'Link for a new password' }).click()
    const box = card(page).getByRole('region', { name: 'New password for Ana' })
    await expect(box).toContainText('Shown only now')
    await expect(box).not.toContainText('sign in with')
    await page.goto(`/reset#token=${RESET}`)
    await expect(page.getByLabel('New password')).toBeVisible()
    await expect(main(page)).not.toContainText(/sign in with \S+@|second factor|tokens/)
  })
})

for (const locale of ['en', 'es'] as const) {
  const t = T[locale]
  const w =
    locale === 'en'
      ? {
          title: 'New password for Ana',
          opens: 'It opens',
          check: 'Check that this is the address of your rsc-brain before you give it',
          rest: 'the part of the link from /reset on',
          noAddress: 'rsc-brain has no address saved, so this link is only its last part',
          anAdmin: 'An administrator can confirm it.',
          places: [
            'Administration › Branding',
            'Administration › Email',
            'services and their keys',
            'open invitations',
          ],
          counts: 'It counts while they are an administrator',
          other: 'Another administrator can confirm it.',
          leaves: 'a link for a new password leaves them with it',
          yes: 'Yes, confirm it',
          mark: 'Email not confirmed',
        }
      : {
          title: 'Contraseña nueva para Ana',
          opens: 'Abre',
          check: 'Antes de darlo, comprueba que esa es la dirección de tu rsc-brain',
          rest: 'la parte del enlace que empieza en /reset',
          noAddress: 'rsc-brain no tiene dirección guardada, así que este enlace es solo la parte final',
          anAdmin: 'Quien administra puede confirmarlo.',
          places: [
            'Administración › Marca',
            'Administración › Correo electrónico',
            'los servicios y sus claves',
            'invitaciones abiertas',
          ],
          counts: 'Vale mientras administre',
          other: 'Otra persona que administre puede confirmarlo.',
          leaves: 'un enlace para nueva contraseña le deja con él',
          yes: 'Sí, confirmarlo',
          mark: 'Correo sin confirmar',
        }
  const speak = (page: Page) => page.addInitScript((l) => localStorage.setItem('rscb.locale', l), locale)

  test(`the link for somebody says which address it opens, and what to check of it: ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await speak(page)
    // Somebody who was in as an administrator changed it.
    await page.route('**/v1/admin/accounts/*/reset-link', async (r) => {
      const response = await r.fetch()
      const json = await response.json()
      json.link = `https://brain-login.example.org/reset#token=${RESET}`
      await r.fulfill({ response, json })
    })
    for (const unconfirmed of [undefined, true, 'admin'] as const) {
      await scenario(context, baseURL as string, 'signed-in', {}, unconfirmed ? { unconfirmed } : {})
      await page.goto('/people?who=acc_ana')
      await card(page).getByRole('button', { name: t.link, exact: true }).click()
      const box = card(page).locator('.link-box')
      await expect(box).toContainText(`${w.opens} https://brain-login.example.org.`)
      await expect(box).toContainText(w.check)
      await expect(box).toContainText(w.rest)
      // What whoever was in may have left as an administrator is said of one who administers.
      for (const place of w.places)
        if (unconfirmed === 'admin') await expect(box).toContainText(place)
        else await expect(box).not.toContainText(place)
    }
  })

  test(`with no address saved, the link says how to open it, and names none: ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await speak(page)
    await page.route('**/v1/admin/accounts/*/reset-link', async (r) => {
      const response = await r.fetch()
      const json = await response.json()
      json.link = `/reset#token=${RESET}`
      await r.fulfill({ response, json })
    })
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/people?who=acc_ana')
    await card(page).getByRole('button', { name: t.link, exact: true }).click()
    const box = card(page).locator('.link-box')
    await expect(box).toContainText(w.noAddress)
    await expect(box).not.toContainText(w.check)
  })

  test(`the new email of somebody who administers is confirmed in People by another one: ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await speak(page)
    await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'admin' })
    await page.goto('/people')
    await expect(page.locator('[data-row="acc_ana"]')).toContainText(w.mark)
    await openAna(page)
    await expect(card(page)).toContainText(w.counts)
    // It counts as theirs, so nobody takes it off.
    await expect(card(page).getByRole('button', { name: t.free })).toHaveCount(0)
    await card(page).getByRole('button', { name: t.confirm }).click()
    const ask = page.locator('dialog[open]').last()
    await expect(ask).toContainText(w.leaves)
    await ask.getByRole('button', { name: w.yes }).click()
    await expect(card(page).locator('.unconfirmed')).toHaveCount(0)
    await expect(page.locator('[data-row="acc_ana"]')).not.toContainText(w.mark)
  })

  test(`nobody confirms their own, also an administrator: it says who can: ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await speak(page)
    await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: 'gone' })
    await page.goto('/people?who=acc_eric')
    await expect(card(page).locator('.unconfirmed')).toContainText(w.other)
    await expect(card(page).getByRole('button', { name: t.confirm })).toHaveCount(0)

    // A curator who does not administer: no other administrator, just one.
    await scenario(context, baseURL as string, 'member', {}, { curator: true })
    await page.route('**/v1/people', async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as { people: Array<Record<string, unknown>> }
      for (const p of json.people) if (p.id === 'acc_ana') p.emailConfirmed = false
      await r.fulfill({ response, json })
    })
    await page.goto('/people?who=acc_ana')
    await expect(card(page).locator('.unconfirmed')).toContainText(w.anAdmin)
    await expect(card(page).locator('.unconfirmed')).not.toContainText(w.other)
  })

  test(`after using the link, the page says what it did, also when it is not what it said before: ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await speak(page)
    const door = page.locator('.door-card')
    const nobodys = 'acc_ana@no-email.invalid'
    for (const [before, after] of [
      [{ email: 'ana@example.test', emailBack: true, secondFactorOff: true }, null],
      [null, { email: nobodys, emailBack: true, secondFactorOff: true }],
      [
        { email: 'ana@example.test', emailBack: true, secondFactorOff: true },
        { email: nobodys, emailBack: true, secondFactorOff: false },
      ],
    ]) {
      await context.clearCookies()
      await scenario(context, baseURL as string, 'signed-out')
      await page.route('**/v1/auth/reset/look', (r) => r.fulfill({ json: { valid: true, recovery: before } }))
      await page.route('**/v1/auth/reset/confirm', (r) =>
        r.fulfill({ json: { reset: true, recovery: after } }),
      )
      await page.goto('/sign-in')
      await page.goto(`/reset#token=${RESET}`)
      await page.getByLabel(t.password, { exact: true }).fill('a new long passphrase')
      if (before) await expect(door).toContainText(before.email)
      await page.getByRole('button', { name: t.save }).click()
      await expect(door.getByRole('heading')).toBeFocused()
      await expect(door).not.toContainText('ana@example.test')
      if (after) await expect(door).toContainText(nobodys)
      else await expect(door).not.toContainText('@')
      await expect(door.getByText(/second factor|segundo factor/)).toHaveCount(after?.secondFactorOff ? 1 : 0)
      await page.unrouteAll({ behavior: 'wait' })
    }
  })
}

test('deactivating whoever put that email on says that its invitation stays, whose it is and where to withdraw it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { unconfirmed: true })
  await openAna(page)
  await card(page).getByRole('button', { name: 'Deactivate' }).click()
  const ask = page.getByRole('dialog', { name: 'Deactivate Ana?' })
  await expect(ask).toContainText('any for their confirmed email, are withdrawn')
  await expect(ask).toContainText(`The invitation for ${THEIRS} stays open.`)
  await ask.getByRole('link', { name: 'See the invitation' }).click()
  await expect(ask).toHaveCount(0)
  await expect(card(page)).toContainText(THEIRS)
  await expect(card(page).getByRole('button', { name: 'Withdraw' })).toBeVisible()
  // It does stay, as said; and of one confirmed there is nothing to say.
  await openAna(page)
  await card(page).getByRole('button', { name: 'Deactivate' }).click()
  await ask.getByRole('button', { name: 'Deactivate Ana' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.locator('[data-row="inv_pending_marta"]')).toHaveCount(1)
  await scenario(context, baseURL as string, 'signed-in')
  await openAna(page)
  await card(page).getByRole('button', { name: 'Deactivate' }).click()
  await expect(ask).toContainText('are withdrawn')
  await expect(ask).not.toContainText('stays open')
})

test('with an email of nobody, the form to change it does not promise to write to it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'member')
  await page.route('**/v1/me', async (r) => {
    const response = await r.fetch()
    const json = await response.json()
    json.account.email = 'acc_ana@no-email.invalid'
    json.account.emailConfirmed = false
    await r.fulfill({ response, json })
  })
  await page.goto('/profile')
  await email(page).getByRole('button', { name: 'Change email' }).click()
  await expect(email(page)).toContainText('What happens when you change it')
  await expect(email(page)).not.toContainText('We write to')
})
