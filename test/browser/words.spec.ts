// What the words mean (e2e Alex F41): one screen, reachable from the menu of the account and the keyboard help, that
// says what a brain, the journal, an entry, a proposal, «Review later», a curator, a correction and a known
// debate are — in English and in Spanish.
import { expect, noSideScroll, scenario, test } from './fixture.ts'

test('the menu of the account opens what the words mean; proposals and Review later are told apart', async ({
  context,
  baseURL,
  page,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth')
  await page.getByRole('button', { name: /Account/ }).click()
  await page.getByRole('link', { name: 'What the words mean' }).click()
  await expect(page).toHaveURL(/\/words$/)
  await expect(page.getByRole('heading', { level: 1, name: 'What the words mean' })).toBeVisible()
  const words = page.locator('dl.glossary')
  for (const term of [
    'A brain',
    'Journal',
    'Entry',
    'Wiki page',
    'Proposal',
    'Review later',
    'Roles',
    'Correction',
    'Known debate',
  ])
    await expect(words.getByRole('term').filter({ hasText: new RegExp(`^${term}$`) })).toBeVisible()
  await expect(words).toContainText('They are not in the wiki until a curator approves them')
  await expect(words).toContainText('They are in the wiki now; a curator keeps or undoes them.')
})

test('the keyboard help leads to it too', async ({ context, baseURL, page }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.keyboard.press('?')
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await help.getByRole('link', { name: /What the words mean/ }).click()
  await expect(help).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'What the words mean' })).toBeVisible()
})

test('in Spanish, on a phone, every word reads in Spanish', async ({ context, baseURL, page }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: /Account/ }).click()
  await page.getByRole('button', { name: 'Spanish' }).click()
  await page.goto('/words')
  await expect(page.getByRole('heading', { level: 1, name: 'Qué significa cada palabra' })).toBeVisible()
  const words = page.locator('dl.glossary')
  for (const term of [
    'Un cerebro',
    'Diario',
    'Propuesta',
    'Revisar después',
    'Corrección',
    'Debate conocido',
  ])
    await expect(words.getByRole('term').filter({ hasText: new RegExp(`^${term}$`) })).toBeVisible()
  await expect(words).toContainText('No entran en la wiki hasta que un curador los aprueba')
  await noSideScroll(page)
})
