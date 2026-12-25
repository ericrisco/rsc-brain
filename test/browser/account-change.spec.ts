// Another person signs in from another tab, while this one is open (review of v0.22.0): it becomes theirs at the next move, and
// nothing that was loaded for the person before is shown to them. The same person again keeps what is loaded.
import { expect, PASSWORD, scenario, test } from './fixture.ts'

const ANA = 'fx.acc_ana'

test('another account in the same browser: nothing of the one before stays', async ({
  page,
  context,
  baseURL,
}) => {
  // Ana is in one brain; Eric, in several.
  await scenario(context, baseURL as string, 'member', {}, { curator: true })
  const his = await context.request.post('/v1/auth/login', {
    headers: { 'x-requested-with': 'rsc-brain-web' },
    data: { email: 'eric@example.test', password: PASSWORD },
  })
  expect(his.ok(), await his.text()).toBe(true)
  const main = page.getByRole('main')
  await page.goto('/')
  await expect(main).toContainText('Support')
  await page.getByRole('link', { name: 'Growth' }).first().click()
  await expect(page).toHaveURL(/\/b\/growth$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Growth' })).toBeVisible()
  await context.addCookies([
    { name: 'rscb_session', value: ANA, url: baseURL as string, httpOnly: true, sameSite: 'Lax' },
  ])
  // Her own answers are slow: what is on screen meanwhile is not his.
  await page.route(/\/v1\/(home|brains)(\?|$)/, async (r) => {
    await new Promise((done) => setTimeout(done, 1200))
    await r.continue()
  })
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: /Ana.*Account/ })).toBeVisible()
  await expect(main).not.toContainText('Support', { timeout: 400 })
  await expect(main).toContainText('Growth')
  await expect(main).not.toContainText('Support')
})

test('the same account keeps what is loaded', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/')
  const main = page.getByRole('main')
  await expect(main).toContainText('Support')
  await page.getByRole('link', { name: 'Growth' }).first().click()
  await expect(page).toHaveURL(/\/b\/growth$/)
  await page.route(/\/v1\/(home|brains)(\?|$)/, async (r) => {
    await new Promise((done) => setTimeout(done, 3000))
    await r.continue()
  })
  await page.goBack()
  await expect(main).toContainText('Support', { timeout: 1000 })
})
