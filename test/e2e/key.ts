// The last steps of the first-time setup: the installation key shown once (B7 PR30), ticked as saved, and search by meaning
// (learning-memory D4); then in.
import type { Page } from '@playwright/test'

export async function keepTheKey(page: Page): Promise<void> {
  await page.getByRole('heading', { level: 1, name: 'Keep the installation key' }).waitFor()
  await page.getByLabel('I saved the installation key somewhere safe, outside this machine').check()
  await page.getByRole('button', { name: 'Continue to rsc-brain' }).click()
  // The last step: about search by meaning, left for later here.
  await page.getByRole('heading', { level: 1, name: 'Find things by what they mean' }).waitFor()
  await page.getByRole('button', { name: 'Not now' }).click()
}
