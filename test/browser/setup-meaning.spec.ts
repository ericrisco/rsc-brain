// Search by meaning in the last step of the setup, and in Home until somebody decides about it (spec learning-memory D4):
// nothing is on without the warning accepted in the same step, by name; what is left for later is not asked again.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

const KEY = 'sk-fixture-0123456789abcdef'

async function audit(page: Page, where: string) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
  expect(bad).toEqual([])
}

async function upToMeaning(page: Page, read = true): Promise<void> {
  await page.goto('/setup')
  await page.getByLabel('Name of this installation').fill('Acme')
  await page.getByLabel('Your name').fill('Ada')
  await page.getByLabel('Your email').fill('ada@example.test')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Set up and sign in' }).click()
  await page.getByLabel('I saved the installation key somewhere safe, outside this machine').check()
  await page.getByRole('button', { name: 'Continue to rsc-brain' }).click()
  const title = page.getByRole('heading', { level: 1, name: 'Find things by what they mean' })
  if (read) await expect(title).toBeFocused()
  else await expect(title).toBeVisible()
}
const meaning = async (page: Page) =>
  (await (await page.request.get('/v1/admin/meaning')).json()) as {
    enabled: boolean
    decided: boolean
    provider: string | null
  }

const refuse = (page: Page, method: string, status: number, code: string) =>
  page.route('**/v1/admin/meaning', (route) =>
    route.request().method() === method
      ? route.fulfill({ status, json: { error: { code, message: 'No.', howToProceed: 'Try later.' } } })
      : route.fallback(),
  )

test('the setup asks for a provider and its key, and turns it on once the warning is accepted', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await audit(page, 'meaning step')
  await noSideScroll(page)
  const on = page.getByRole('button', { name: 'Turn on meaning search' })
  await expect(on).toHaveAttribute('aria-disabled', 'true')
  await page.getByLabel('OpenAI', { exact: true }).check()
  await expect(page.getByRole('note')).toContainText('What is sent cannot be taken back.')
  await expect(on).toHaveAttribute('aria-disabled', 'true')
  await page.getByLabel(/I understand that the text .* will be sent to OpenAI/).check()
  // Without the key: said next to its field, and nothing is sent.
  await on.click()
  await expect(page.getByLabel('OpenAI API key')).toBeFocused()
  await expect(page.getByText('Paste the whole key, without spaces.')).toBeVisible()
  expect(await meaning(page)).toMatchObject({ enabled: false, decided: false })
  await page.getByLabel('OpenAI API key').fill(KEY)
  await audit(page, 'meaning step, filled')
  await on.click()
  await expect(page).toHaveURL(/\/$/)
  expect(await meaning(page)).toMatchObject({ enabled: true, provider: 'openai' })
  await expect(page.locator('body')).not.toContainText(KEY)
})

test('another provider needs its own acceptance; left for later, Home does not ask', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await page.getByLabel('OpenAI', { exact: true }).check()
  await page.getByLabel(/will be sent to OpenAI/).check()
  // The key of one never shows in the address of the other, which is not hidden as it is typed.
  await page.getByLabel('OpenAI API key').fill(KEY)
  await page.getByLabel('Ollama', { exact: true }).check()
  await expect(page.getByLabel(/will be sent to Ollama/)).not.toBeChecked()
  await expect(page.getByLabel('Ollama address')).toHaveValue('')
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(await meaning(page)).toMatchObject({ enabled: false, decided: true })
})

test('nobody decided: Home asks an administrator, once', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  // The tab is closed in the middle: the installation is made, and this was not answered.
  await page.goto('/')
  await page.getByRole('button', { name: 'Create brain' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create a brain' })
  await dialog.getByLabel('Name').fill('Retention lab')
  await dialog.getByLabel('What it is for').fill('What works to grow.')
  await dialog.getByRole('button', { name: 'Create brain' }).click()
  await expect(page).toHaveURL(/\/b\/retention-lab$/)
  await page.goto('/')
  const panel = page.getByRole('region', { name: 'Search can find things by what they mean' })
  await expect(panel).toBeVisible()
  await audit(page, 'home with the meaning notice')
  await expect(panel.getByRole('link', { name: 'See how to turn it on' })).toHaveAttribute(
    'href',
    '/admin/meaning',
  )
  // Not answered while the server does not take the answer.
  await refuse(page, 'DELETE', 500, 'internal')
  await panel.getByRole('button', { name: 'Not now' }).click()
  await expect(panel.getByRole('button', { name: 'Not now' })).toBeEnabled()
  await expect(panel).toBeVisible()
  await page.unroute('**/v1/admin/meaning')
  await panel.getByRole('button', { name: 'Not now' }).click()
  await expect(panel).toBeHidden()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(panel).toBeHidden()
})

test('«Not now» at home does not turn off what another administrator turned on meanwhile', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Create brain' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create a brain' })
  await dialog.getByLabel('Name').fill('Retention lab')
  await dialog.getByLabel('What it is for').fill('What works to grow.')
  await dialog.getByRole('button', { name: 'Create brain' }).click()
  await expect(page).toHaveURL(/\/b\/retention-lab$/)
  await page.goto('/')
  const panel = page.getByRole('region', { name: 'Search can find things by what they mean' })
  await expect(panel).toBeVisible()
  let off = 0
  await page.route('**/v1/admin/meaning', async (route) => {
    if (route.request().method() === 'DELETE') off++
    const answer = await route.fetch()
    await route.fulfill({
      response: answer,
      json: { ...(await answer.json()), enabled: true, decided: true },
    })
  })
  await panel.getByRole('button', { name: 'Not now' }).click()
  await expect(panel).toBeHidden()
  expect(off).toBe(0)
})

// Home, with a brain, for an administrator alone who has not decided about it.
async function homeUndecided(page: Page): Promise<void> {
  await upToMeaning(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Create brain' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create a brain' })
  await dialog.getByLabel('Name').fill('Retention lab')
  await dialog.getByRole('button', { name: 'Create brain' }).click()
  await expect(page).toHaveURL(/\/b\/retention-lab$/)
  await page.goto('/')
}
const WORDS = {
  en: {
    panel: 'Search can find things by what they mean',
    invite: 'Invite people',
    close: 'Do not show this again',
    later: 'Not now',
    again: 'Try again',
    busy: 'The server is busy with other changes and could not take this one; nothing was done.',
    offline: 'rsc-brain could not be reached.',
  },
  es: {
    panel: 'La búsqueda puede encontrar las cosas por lo que significan',
    invite: 'Invitar personas',
    close: 'No volver a mostrar',
    later: 'Ahora no',
    again: 'Volver a intentarlo',
    busy: 'El servidor está ocupado con otros cambios y no pudo atender este. No se hizo nada.',
    offline: 'No se pudo conectar con rsc-brain.',
  },
} as const

for (const locale of ['en', 'es'] as const) {
  const words = WORDS[locale]
  const inLocale = async (page: Page) => {
    await homeUndecided(page)
    await page.evaluate((l) => localStorage.setItem('rscb.locale', l), locale)
    await page.reload()
    return page.getByRole('region', { name: words.panel })
  }

  test(`what is offered at the foot of Home has the same space around each (${locale})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'fresh')
    const panel = await inLocale(page)
    // The space above each, all read in one picture: the page grows as its data comes.
    const spaces = () =>
      page.evaluate(() => {
        const all = [...document.querySelectorAll('.home-totals, .callout')].map((e) =>
          e.getBoundingClientRect(),
        )
        return all.slice(1).map((b, i) => Math.round(b.top - (all[i]?.bottom ?? 0)))
      })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(panel).toBeVisible()
      await expect(page.getByRole('region', { name: words.invite })).toBeVisible()
      expect(await spaces(), `${width} px`).toEqual([24, 24])
      await noSideScroll(page)
    }
    // With the other one closed too.
    await page.getByRole('button', { name: words.close }).click()
    await expect(page.getByRole('region', { name: words.invite })).toHaveCount(0)
    expect(await spaces()).toEqual([24])
  })

  test(`«Not now» refused at home says why and can be tried again; then the keyboard is not lost (${locale})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'fresh')
    const panel = await inLocale(page)
    const title = page.getByRole('heading', { level: 1 })
    await page.route('**/v1/admin/meaning', (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'busy',
                message: WORDS.en.busy,
                howToProceed:
                  'Try again in a few seconds. If it keeps happening, tell an administrator of this installation.',
              },
            },
          })
        : route.fallback(),
    )
    await panel.getByRole('button', { name: words.later }).focus()
    await page.keyboard.press('Enter')
    const said = panel.getByRole('alert')
    await expect(said).toContainText(words.busy)
    // Nothing else moves: the keyboard stays where it was pressed.
    await expect(panel.getByRole('button', { name: words.later })).toBeFocused()
    await audit(page, 'home, not taken')
    // Without a network it is said too, by the same button.
    await page.unroute('**/v1/admin/meaning')
    await page.route('**/v1/admin/meaning', (route) => route.abort())
    await said.getByRole('button', { name: words.again }).click()
    await expect(said).toContainText(words.offline)
    await page.unroute('**/v1/admin/meaning')
    await said.getByRole('button', { name: words.again }).focus()
    await page.keyboard.press('Enter')
    await expect(panel).toHaveCount(0)
    await expect(title).toBeFocused()
    expect(await meaning(page)).toMatchObject({ enabled: false, decided: true })
  })

  test(`what is closed at the foot of Home leaves the keyboard on the title, unless it is elsewhere (${locale})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'fresh')
    const panel = await inLocale(page)
    const title = page.getByRole('heading', { level: 1 })
    await page.getByRole('button', { name: words.close }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('region', { name: words.invite })).toHaveCount(0)
    await expect(title).toBeFocused()
    // Whoever has gone on to something else while it is saved stays there.
    let go = () => {}
    const free = new Promise<void>((r) => {
      go = r
    })
    await page.route('**/v1/admin/meaning', async (route) => {
      await free
      await route.continue()
    })
    await panel.getByRole('button', { name: words.later }).click()
    const other = page.getByRole('link', { name: 'Retention lab' })
    await other.focus()
    go()
    await expect(panel).toHaveCount(0)
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
    await expect(other).toBeFocused()
  })
}

test('when the server refuses to turn it on, the step says so and stays; the next try needs no key', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await refuse(page, 'PUT', 400, 'provider_refused')
  await page.getByLabel('OpenAI', { exact: true }).check()
  await page.getByLabel('OpenAI API key').fill(KEY)
  await page.getByLabel(/will be sent to OpenAI/).check()
  await page.getByRole('button', { name: 'Turn on meaning search' }).click()
  await expect(page.getByRole('alert')).toContainText('No.')
  await expect(page.getByRole('heading', { level: 1, name: 'Find things by what they mean' })).toBeVisible()
  // The key was saved: it is not asked for again, nor kept in the page.
  await expect(page.getByLabel('OpenAI API key')).toHaveCount(0)
  await expect(page.getByText('OpenAI is already set on this server.')).toBeVisible()
  // The next try needs no key.
  await page.unroute('**/v1/admin/meaning')
  await page.getByRole('button', { name: 'Turn on meaning search' }).click()
  await expect(page).toHaveURL(/\/$/)
  expect(await meaning(page)).toMatchObject({ enabled: true, provider: 'openai' })
})

test('«Not now» goes on also when the server does not take it', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await refuse(page, 'DELETE', 500, 'internal')
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('when the step cannot be read, it can be left for later all the same', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'fresh')
  await refuse(page, 'GET', 500, 'internal')
  await upToMeaning(page, false)
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('the step in Spanish: the warning too', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await page.getByRole('button', { name: 'Spanish' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Encuentra las cosas por lo que significan' }),
  ).toBeVisible()
  await page.getByLabel('Ollama', { exact: true }).check()
  await expect(page.getByRole('note')).toContainText('Lo enviado no se puede recuperar.')
  await page.getByRole('button', { name: 'Ahora no' }).click()
  await expect(page).toHaveURL(/\/$/)
  // And where it is turned on afterwards.
  await page.route('**/v1/admin/meaning', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), available: ['ollama'] } })
  })
  await page.goto('/admin/meaning')
  await page.getByRole('radio', { name: 'Ollama' }).check()
  await expect(page.getByRole('note').filter({ hasText: 'Lo enviado no se puede recuperar.' })).toBeVisible()
})
