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

async function upToMeaning(page: Page): Promise<void> {
  await page.goto('/setup')
  await page.getByLabel('Name of this installation').fill('Acme')
  await page.getByLabel('Your name').fill('Ada')
  await page.getByLabel('Your email').fill('ada@example.test')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Set up and sign in' }).click()
  await page.getByLabel('I saved the installation key somewhere safe, outside this machine').check()
  await page.getByRole('button', { name: 'Continue to rsc-brain' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Find things by what they mean' })).toBeFocused()
}
const meaning = async (page: Page) =>
  (await (await page.request.get('/v1/admin/meaning')).json()) as {
    enabled: boolean
    decided: boolean
    provider: string | null
  }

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

test('the step in Spanish: the warning too', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'fresh')
  await upToMeaning(page)
  await page.getByRole('button', { name: 'Spanish' }).click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Encuentra las cosas por lo que significan' }),
  ).toBeVisible()
  await page.getByLabel('Ollama', { exact: true }).check()
  await expect(page.getByRole('note')).toContainText('Lo enviado no se puede recuperar.')
})
