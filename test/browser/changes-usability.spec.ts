// The usability audit of a change of the wiki, task by task (usability-t1.md; T010 «Uso real»): M2 the agent's reason and
// each operation in words, a new page shown as added; M4 who wrote after the agent, and what an overwrite replaced; M5 an
// undone change's comment and the correction it made, and a correction note that is not an error.
import { expect, scenario, test } from './fixture.ts'

const LOG = '/b/growth/wiki/log'

test.describe('a change of the wiki, as people use it', () => {
  test('M2: a part gives the agent’s reason and says what its operation did; a new page shows as added', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LOG}/chg_fx_intros`)
    const created = page.locator('[data-part="0"]')
    const linked = page.locator('[data-part="1"]')
    await expect(created).toContainText('Why: She writes the intros.')
    await expect(created.locator('del')).toHaveCount(0)
    // It reads as the page it will be, on the ground of what is added; as it was written, on request.
    await expect(created.locator('.added-text')).toBeVisible()
    await created.getByRole('button', { name: 'As it was written' }).click()
    await expect(created.locator('ins').first()).toBeVisible()
    await expect(linked).toContainText('Why: Who to ask.')
    await expect(linked).toContainText('Linked to people/ana (related)')
  })

  test('M4 and M5: who wrote after the agent; what an overwrite replaced; the comment and its correction', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto(`${LOG}/chg_fx_numbers`)
    await page.getByRole('button', { name: 'Undo…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this change' })
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    const alert = dialog.locator('[data-state="undo-conflict"]')
    await expect(alert).toContainText('Eric edited audience/retention after this change, on')
    await expect(alert).toContainText('Undoing replaces that edit; it stays in the page history.')
    await dialog.getByLabel('Undo over the later changes of audience/retention').check()
    await dialog.getByLabel('Comment (optional)').fill('The October numbers were wrong.')
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
    const said = page.getByRole('status').filter({ hasText: 'Undone' })
    await expect(said).toContainText('Replaced revision 3 of audience/retention (by Eric).')
    await expect(said.getByRole('link', { name: 'Page history' })).toHaveAttribute(
      'href',
      /audience\/retention.*history/,
    )
    await page.reload()
    await expect(page.getByText('Why it was undone: The October numbers were wrong.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'View the correction' })).toHaveAttribute(
      'href',
      /entries\/ent_fx_hooks/,
    )
  })

  test('M5: the note on a correction is a note, not an error', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/b/growth/journal/entries/ent_fx_corr')
    const note = page.getByRole('note').filter({ hasText: 'A person’s correction' })
    await expect(note).toBeVisible()
    await expect(note).not.toHaveClass(/(^| )alert( |$)/)
  })
})
