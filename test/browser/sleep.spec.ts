// Sleep in the web (spec rsc-brain-sleep, S9, S10, S13, S15; plan §12), in a real browser against the fixture API: Memory use
// says whether one is due and why, who does one, and what the last one did, changed, left and had undone; the log has it as one
// card with one way to undo it; when something changed after it, nothing is undone until the person says of which pages; the
// health of the wiki has what it left for a person; and in the settings it is turned off, and whoever is in charge is removed.
// With the keyboard, without serious findings of axe, in three modes, at 390 px and in both languages.
import AxeBuilder from '@axe-core/playwright'
import type { BrowserContext, Page } from '@playwright/test'
import type { SleepState } from '../web/fixture/sleep.ts'
import { expect, keepMode, MODES, noSideScroll, type States, scenario, test } from './fixture.ts'

const M = '/b/growth/memory'
const LOG = '/b/growth/wiki/log'
const SETTINGS = '/b/growth/settings/health'

const go = async (
  page: Page,
  context: BrowserContext,
  baseURL: string | undefined,
  sleep: SleepState,
  path = M,
  states: States = {},
) => {
  const s = await scenario(context, baseURL as string, 'signed-in', states, { sleep })
  await page.goto(path)
  return s
}
const panel = (page: Page) => page.getByRole('region', { name: 'Sleep', exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Undo this Sleep' })
const inSpanish = (page: Page) => page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))

async function audit(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  expect(r.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

test.describe('how it is, in Memory use', () => {
  test('never done: it says what a Sleep is, and copies what to ask an agent', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await go(page, context, baseURL, 'never')
    await expect(panel(page).getByText(/^In a Sleep, an agent goes over everything/)).toBeVisible()
    await expect(panel(page).getByText('Not needed now')).toBeVisible()
    await expect(panel(page).getByText('There has been none in this brain yet.')).toBeVisible()
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    await panel(page).getByRole('button', { name: 'Ask an agent to do Sleep' }).click()
    await expect(panel(page).getByText('Copied')).toBeVisible()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toMatch(/^Do Sleep in the brain "growth".*brain_sleep.*brain_sleep_done/)
    // It reads at the size of the rest.
    const size = await panel(page)
      .getByText(/^In a Sleep/)
      .evaluate((e) => getComputedStyle(e).fontSize)
    expect(size).toBe('16px')
  })

  test('S15: due, with why and how many; and the last one: who, when, what it did, changed and left', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'due')
    const p = panel(page)
    await expect(p.getByText('Due now')).toBeVisible()
    for (const why of [
      '2 entries that agents keep using and no page has',
      '20 or more new entries that are not in the wiki yet',
      '1 note of something that misled an agent',
      '7 problems of the wiki that an agent can fix',
    ])
      await expect(p.getByRole('listitem').filter({ hasText: why })).toBeVisible()
    await expect(p.getByRole('button', { name: 'Ask an agent to do Sleep' })).toHaveClass(/primary/)
    await expect(p.getByText(/^Cole with the key “Claude Code laptop”, \d+ \w+ \d{4}/)).toBeVisible()
    await expect(p.getByText(/^Took two entries/)).toBeVisible()
    await expect(p.getByText('2 pairs of entries joined, as they said the same')).toBeVisible()
    await p.getByText('5 pages changed').click()
    await expect(p.getByRole('link', { name: 'Writing intros' })).toHaveAttribute(
      'href',
      '/b/growth/pages/audience/intros',
    )
    await expect(
      p.getByRole('list', { name: 'What it leaves for a person' }).getByRole('listitem'),
    ).toHaveCount(2)
    await expect(p.getByRole('link', { name: 'See it in To review' })).toHaveAttribute(
      'href',
      '/b/growth/proposals',
    )
    await expect(p.getByRole('link', { name: 'See each change in the log' })).toHaveAttribute('href', LOG)
  })

  test('not due: from when it may be; and who is in charge of doing it', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'resting')
    await expect(
      panel(page).getByText(/^The next one may be due from .*You can ask for one before\.$/),
    ).toBeVisible()
    await expect(panel(page).getByText(/^Factory runner is in charge of doing it, since/)).toBeVisible()
    await expect(panel(page).getByText('Due now')).toHaveCount(0)
  })

  test('somebody doing one: who and until when, and nothing to ask meanwhile', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'running')
    await expect(panel(page).getByText('Under way')).toBeVisible()
    await expect(
      panel(page).getByText(/^Cole is doing one with the key “Claude Code laptop” since/),
    ).toBeVisible()
    await expect(panel(page).getByRole('button', { name: /^Ask an agent/ })).toHaveCount(0)
  })

  test('left half done: it says that it does not count, and it can be undone', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'half')
    await expect(panel(page).getByText('Left half done')).toBeVisible()
    await expect(panel(page).getByText(/^It was not finished, so it does not count/)).toBeVisible()
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toBeVisible()
  })

  test('S13: the one in charge is late: it says who and since when, and where to change it', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'late')
    const note = panel(page).getByRole('note')
    await expect(note).toContainText(
      /Factory runner is in charge of doing it, and has not: one has been due since/,
    )
    await note.getByRole('link', { name: 'Change who is in charge' }).click()
    await expect(page).toHaveURL(`${SETTINGS}#sleep-title`)
    await expect(page.getByRole('heading', { name: 'Sleep', exact: true })).toBeFocused()
  })

  test('S10: off, it never says that one is due; it leads to where it is turned on, and one may still be asked for', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await go(page, context, baseURL, 'due')
    await expect(panel(page).getByText('Due now')).toBeVisible()
    await s.settingsEdit('growth', { sleepEnabled: false })
    await page.reload()
    await expect(panel(page).getByText('Off', { exact: true })).toBeVisible()
    await expect(panel(page).getByText('Due now')).toHaveCount(0)
    await expect(panel(page).getByRole('button', { name: 'Ask an agent to do Sleep' })).toBeVisible()
    await expect(panel(page).getByRole('link', { name: 'Turn it on in Settings' })).toHaveAttribute(
      'href',
      `${SETTINGS}#sleep-title`,
    )
  })

  test('its answer fails, or is on its way: the rest of the screen is there, and it can be asked again', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await go(page, context, baseURL, 'resting', M, { sleep: 'error' })
    await expect(panel(page).getByText('This did not load')).toBeVisible()
    await expect(page.getByRole('region', { name: 'Key figures' })).toBeVisible()
    await s.state('sleep', 'normal')
    await panel(page).getByRole('button', { name: 'Try again' }).click()
    await expect(panel(page).getByRole('heading', { name: 'The last Sleep' })).toBeVisible()
    await s.state('sleep', 'loading')
    await page.reload()
    await expect(panel(page).getByRole('status', { name: '' }).filter({ hasText: 'Loading…' })).toBeAttached()
    await expect(page.getByRole('region', { name: 'Key figures' })).toBeVisible()
  })

  test('a contributor sees nothing of it: neither the panel nor the card of the log', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member', {}, { sleep: 'due' })
    await page.goto(M)
    await expect(page.getByText('Only curators see Memory use.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    await page.goto(LOG)
    await expect(page.locator('ul.log > li').first()).toBeVisible()
    await expect(page.locator('.log-sleep')).toHaveCount(0)
  })
})

test.describe('undoing one', () => {
  test('S9: from its card in the log, whole: it says what it did, the keyboard is there, and nothing is left to undo', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'resting', LOG)
    const card = page.locator('.log-sleep')
    await expect(card).toHaveCount(1)
    await expect(card.getByText('Sleep: an agent tidied the memory')).toBeVisible()
    await expect(card.getByText(/^Took two entries/)).toBeVisible()
    // Its lines are in it, and nowhere else.
    await expect(card.getByText('Applied at once: Writing intros')).toBeHidden()
    await card.getByText('See its 6 changes').click()
    await expect(card.locator('ul.log > li')).toHaveCount(6)
    await expect(page.getByText('Applied at once: Writing intros')).toHaveCount(1)
    await card.getByRole('button', { name: 'Undo this Sleep…' }).click()
    await expect(dialog(page).getByText(/^Its pages go back to how they were/)).toBeVisible()
    await dialog(page).getByLabel('Comment (optional)').fill('The price was right.')
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith('/undo')),
      dialog(page).getByRole('button', { name: 'Undo all of it' }).click(),
    ])
    expect(sent.postDataJSON()).toEqual({ comment: 'The price was right.' })
    await expect(dialog(page)).toHaveCount(0)
    const said = page
      .getByRole('status')
      .filter({ hasText: /^Undone: 5 pages are as they were before\. 2 pairs/ })
    await expect(said).toBeFocused()
    await expect(card.getByText('Undone', { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    // Memory use says it too.
    await page.goto(M)
    await expect(panel(page).getByText(/^Eric undid it, .*Everything is as it was before\.$/)).toBeVisible()
  })

  test('S9: some changed after: nothing is undone, it says which and why, and «Undo the others» leaves those', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'conflict')
    await panel(page).getByRole('button', { name: 'Undo this Sleep…' }).click()
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    const alert = dialog(page).getByRole('alert')
    await expect(alert).toContainText('Nothing is undone yet')
    await expect(alert).toBeFocused()
    await expect(alert.getByLabel('Undo audience/intros too')).not.toBeChecked()
    await expect(alert).toContainText(/Ana changed it,/)
    await expect(alert).toContainText('product/pricing: another page, product/plans, has its address now.')
    await expect(alert).toContainText('agents/narrator: it goes with audience/intros, which stays.')
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith('/undo')),
      dialog(page).getByRole('button', { name: 'Undo the others' }).click(),
    ])
    expect(sent.postDataJSON()).toEqual({ partial: true })
    const said = panel(page).getByRole('status').filter({ hasText: '3 pages stay as the Sleep left them.' })
    await expect(said).toBeFocused()
    await expect(panel(page).getByText('Partly undone')).toBeVisible()
    await expect(panel(page).getByText(/2 of the 5 pages are again as they were before it/)).toBeVisible()
    await panel(page).getByText('5 pages changed').click()
    await expect(panel(page).locator('.sleep-pages li', { hasText: 'Undone' })).toHaveCount(2)
    // What stayed may still be undone.
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toBeVisible()
  })

  test('S9: a page ticked goes too, over what came after, with those that only stayed because of it', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'conflict')
    await panel(page).getByRole('button', { name: 'Undo this Sleep…' }).click()
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    await dialog(page).getByLabel('Undo audience/intros too').check()
    await expect(dialog(page).getByText(/^agents\/narrator:/)).toHaveCount(0)
    // The button says what goes: with none ticked, the others alone.
    await dialog(page).getByLabel('Undo audience/intros too').uncheck()
    await expect(dialog(page).getByRole('button', { name: 'Undo the others', exact: true })).toBeVisible()
    await dialog(page).getByLabel('Undo audience/intros too').check()
    await expect(dialog(page).getByRole('button', { name: 'Undo the others', exact: true })).toHaveCount(0)
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith('/undo')),
      dialog(page).getByRole('button', { name: 'Undo the others and the ticked ones' }).click(),
    ])
    expect(sent.postDataJSON()).toEqual({ overwrite: ['audience/intros'], partial: true })
    await expect(
      panel(page).getByRole('status').filter({ hasText: '1 page stays as the Sleep left it.' }),
    ).toBeFocused()
  })

  test('in Spanish, the button says the ticked ones too, and what a Sleep corrects is said plainly', async ({
    page,
    context,
    baseURL,
  }) => {
    await inSpanish(page)
    await go(page, context, baseURL, 'conflict')
    await page.getByRole('button', { name: 'Deshacer este Sleep…' }).click()
    const asked = page.getByRole('dialog', { name: 'Deshacer este Sleep' })
    await asked.getByRole('button', { name: 'Deshacerlo todo' }).click()
    await expect(asked.getByRole('button', { name: 'Deshacer las demás', exact: true })).toBeVisible()
    await asked.getByRole('checkbox').check()
    await expect(asked.getByRole('button', { name: 'Deshacer las demás y las marcadas' })).toBeVisible()
    await go(page, context, baseURL, 'never')
    await expect(page.locator('#sleep')).toContainText('corrige lo que confundió a un agente')
  })

  test('with the keyboard alone: closing the dialog leaves it where it was', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'resting')
    const button = panel(page).getByRole('button', { name: 'Undo this Sleep…' })
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await expect(button).toBeFocused()
  })

  test('the lines that a filter leaves are in its card, which says how many of all they are', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'resting', `${LOG}?page=audience/retention`)
    const card = page.locator('.log-sleep')
    await card.getByText('See its 6 changes').click()
    await expect(card.getByText('2 of its 6 changes are in this list.')).toBeVisible()
    await expect(card.locator('ul.log > li')).toHaveCount(2)
  })
})

test('what it leaves for a person is in the health of the wiki, and not once all of it was undone', async ({
  page,
  context,
  baseURL,
}) => {
  await go(page, context, baseURL, 'resting', '/b/growth/health')
  const left = page.getByRole('region', { name: 'The last Sleep left this for you' })
  await expect(left.getByRole('listitem')).toHaveCount(2)
  await left.getByRole('link', { name: 'See that Sleep' }).click()
  await expect(page).toHaveURL(`${M}#sleep`)
  await expect(panel(page)).toBeFocused()
  await panel(page).getByRole('button', { name: 'Undo this Sleep…' }).click()
  await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
  await expect(panel(page).getByText(/^Eric undid it/)).toBeVisible()
  await page.goto('/b/growth/health')
  await expect(page.getByText('things to look at')).toBeVisible()
  await expect(left).toHaveCount(0)
})

test.describe('in the settings', () => {
  test('S10: it is turned off, with its hours and its entries, and a number out of range is said', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'due', SETTINGS)
    const part = page.getByRole('region', { name: 'Sleep', exact: true })
    await part.getByLabel('Say when a Sleep is due').uncheck()
    const hours = part.getByLabel('Hours between one and the next')
    await hours.fill('0')
    await part.getByRole('button', { name: 'Save' }).click()
    await expect(hours).toBeFocused()
    await expect(part.getByText('A whole number from 1 to 720.')).toBeVisible()
    await hours.fill('48')
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'PUT'),
      part.getByRole('button', { name: 'Save' }).click(),
    ])
    expect(sent.postDataJSON()).toEqual({
      base: { sleepEnabled: true, sleepHours: 24, sleepEntries: 20 },
      sleepEnabled: false,
      sleepHours: 48,
    })
    await expect(part.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await page.getByRole('link', { name: 'Health', exact: true }).first().click()
    await page.getByRole('link', { name: 'Memory use', exact: true }).first().click()
    await expect(panel(page).getByText('Off', { exact: true })).toBeVisible()
  })

  test('S13: whoever is in charge is removed, asked first', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'late', SETTINGS)
    const part = page.getByRole('region', { name: 'Sleep', exact: true })
    await part.getByRole('button', { name: 'Remove…' }).click()
    const ask = page.getByRole('dialog', { name: 'Remove Factory runner from the Sleep?' })
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(part.getByRole('button', { name: 'Remove…' })).toBeFocused()
    await part.getByRole('button', { name: 'Remove…' }).click()
    await ask.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(
      part.getByRole('status').filter({ hasText: 'Factory runner is not in charge any more.' }),
    ).toBeFocused()
    await expect(part.getByText(/^Nobody: the agent you ask does it/)).toBeVisible()
  })
})

test.describe('it reads well', () => {
  for (const mode of MODES)
    test(`axe finds nothing in the panel, the dialog, the log, the health nor the settings, ${mode}`, async ({
      page,
      context,
      baseURL,
    }) => {
      test.slow()
      await page.addInitScript(keepMode, mode)
      await go(page, context, baseURL, 'conflict')
      await panel(page).getByText('5 pages changed').click()
      await audit(page)
      await panel(page).getByRole('button', { name: 'Undo this Sleep…' }).click()
      await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
      await expect(dialog(page).getByRole('alert')).toBeVisible()
      await audit(page)
      await go(page, context, baseURL, 'late')
      await expect(panel(page).getByRole('note')).toBeVisible()
      await audit(page)
      await page.goto(LOG)
      await page.locator('.sleep-changes summary').click()
      await audit(page)
      await page.goto('/b/growth/health')
      await expect(page.getByRole('region', { name: 'The last Sleep left this for you' })).toBeVisible()
      await audit(page)
      await page.goto(SETTINGS)
      await expect(page.getByRole('button', { name: 'Remove…' })).toBeVisible()
      await audit(page)
    })

  for (const spanish of [false, true])
    test(`as much as there may be fits at 390 px, ${spanish ? 'in Spanish' : 'in English'}`, async ({
      page,
      context,
      baseURL,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      if (spanish) await inSpanish(page)
      await go(page, context, baseURL, 'much')
      const p = page.locator('#sleep')
      await p.locator('.sleep-pages summary').click()
      await expect(p.locator('.sleep-pages li')).toHaveCount(20)
      // A long summary is cut, and leads to all of it.
      await expect(
        p.getByRole('link', { name: spanish ? 'Leerlo entero' : 'Read all of it' }),
      ).toHaveAttribute('href', /\/journal\/sessions\/ses_/)
      await noSideScroll(page)
      // Nothing of it is cut at its side.
      const out = await p.evaluate((el) => {
        const edge = el.getBoundingClientRect().right
        return [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > edge + 1).length
      })
      expect(out).toBe(0)
      await page.goto(LOG)
      await page.locator('.sleep-changes summary').click()
      await expect(page.locator('.log-sleep ul.log > li')).toHaveCount(40)
      await noSideScroll(page)
      await page.goto(SETTINGS)
      await expect(page.locator('#sleep-enabled')).toBeVisible()
      await noSideScroll(page)
      if (!spanish) return
      await expect(page.getByLabel('Avisar cuando toca un Sleep')).toBeVisible()
    })
})
