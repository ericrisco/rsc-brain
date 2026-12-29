// Sleep in the web (spec rsc-brain-sleep, S9, S10, S13, S15; plan §12), in a real browser against the fixture API: Memory use
// says whether one is due and why, who does one, and what the last one did, changed, left and had undone; the log has it as one
// card with one way to undo it; when something changed after it, nothing is undone until the person says of which pages; the
// health of the wiki has what it left for a person; and in the settings it is turned off, and whoever is in charge is removed.
// With the keyboard, without serious findings of axe, in three modes, at 390 px and in both languages.
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { BrowserContext, Locator, Page } from '@playwright/test'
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

// The answer of the fixture about how Sleep is, with something else in it.
type Told = { last: Record<string, unknown> & { changedPages: { undone: boolean }[] }; [k: string]: unknown }
const but = (page: Page, change: (b: Told) => void) =>
  page.route('**/v1/brains/growth/sleep', async (r) => {
    const response = await r.fetch()
    const json = (await response.json()) as Told
    change(json)
    await r.fulfill({ response, json })
  })
const BUSY = {
  status: 503,
  json: { error: { code: 'busy', message: 'The brain is busy.', howToProceed: 'Try again.' } },
}
// The person corrected by hand the only page that it changed, or something else stands in the way of undoing it.
const changedAfter = (page: Page, byHand: boolean, pages = ['audience/retention']) =>
  page.route('**/v1/sleeps/*/undo', (r) =>
    r.fulfill({
      status: 409,
      json: {
        error: {
          code: 'undo_conflict',
          message: 'Changed after.',
          howToProceed: 'Say which.',
          notUndone: byHand
            ? pages.map((address) => ({
                address,
                why: 'changed',
                editedBy: 'Eric',
                editedAt: '2026-10-29T09:30:00.000Z',
              }))
            : [{ address: 'product/pricing', why: 'address_taken', other: 'product/price' }],
        },
      },
    }),
  )
const undoAll = async (page: Page) => {
  await panel(page).getByRole('button', { name: 'Undo this Sleep…' }).click()
  await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
}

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
    await expect(
      panel(page).getByText(/If it is not finished by .*, another agent can start one/),
    ).toBeVisible()
    await expect(panel(page).getByRole('button', { name: /^Ask an agent/ })).toHaveCount(0)
  })

  test('archived: it says that none is due, and offers nothing to ask', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.route(/\/v1\/brains(\/growth)?$/, async (r) => {
      const response = await r.fetch()
      const json = await response.json()
      for (const x of json.brains ?? [json.brain ?? json]) if (x.slug === 'growth') x.status = 'archived'
      await r.fulfill({ response, json })
    })
    await go(page, context, baseURL, 'due')
    await expect(panel(page).getByText('This brain is archived, so no Sleep is due.')).toBeVisible()
    await expect(panel(page).getByText('Due now')).toHaveCount(0)
    await expect(panel(page).getByRole('button', { name: 'Ask an agent to do Sleep' })).toHaveCount(0)
  })

  test('it changed nothing: it says so, and there is nothing to undo', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'nothing')
    await expect(panel(page).getByText('It changed nothing.')).toBeVisible()
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
  })

  test('part undone: who did it, and how much is as before', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'undone')
    await expect(panel(page).getByText('Partly undone')).toBeVisible()
    await expect(
      panel(page).getByText(/^Undone in part by Eric, .* 3 of the 5 pages are again as they were/),
    ).toBeVisible()
  })

  test('off, whoever is in charge of doing it is not told to be late', async ({ page, context, baseURL }) => {
    await but(page, (b) => {
      b.enabled = false
      b.due = false
    })
    await go(page, context, baseURL, 'late')
    await expect(panel(page).getByText('Off', { exact: true })).toBeVisible()
    await expect(panel(page).getByText(/in charge of doing it/)).toHaveCount(0)
  })

  test('left half done: it says that it does not count, and it can be undone', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'half')
    await expect(panel(page).getByText('Left half done')).toBeVisible()
    await expect(panel(page).getByText(/^It was not finished, so it does not count/)).toBeVisible()
    await expect(panel(page).getByText(/What it changed stays, and you can undo it/)).toBeVisible()
    await undoAll(page)
    // Nothing of it stays: it does not say that it does.
    await expect(panel(page).getByText(/^Eric undid it/)).toBeVisible()
    await expect(panel(page).getByText('It was not finished, so it does not count as done.')).toBeVisible()
    await expect(panel(page).getByText(/What it changed stays/)).toHaveCount(0)
  })

  test('left half done, and whoever looks may not undo it: it does not say that they can', async ({
    page,
    context,
    baseURL,
  }) => {
    await but(page, (b) => {
      b.last.undoable = false
    })
    await go(page, context, baseURL, 'half')
    await expect(panel(page).getByText('It was not finished, so it does not count as done.')).toBeVisible()
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    await expect(panel(page).getByText(/What it changed stays/)).toHaveCount(0)
  })

  test('left half done with nothing changed: nor does it say that something stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await but(page, (b) => {
      b.last.state = 'left'
    })
    await go(page, context, baseURL, 'nothing')
    await expect(panel(page).getByText('It was not finished, so it does not count as done.')).toBeVisible()
    await expect(panel(page).getByText(/What it changed stays/)).toHaveCount(0)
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

  test('while an agent does it: its card says so, not that it was left half done, and undoing it says that it ends there', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'doing', LOG)
    const card = page.locator('.log-sleep')
    await expect(card.getByText('Under way', { exact: true })).toBeVisible()
    await expect(
      card.getByText(/^Cole is doing it now, with the key “Claude Code laptop”, since .*\d\.$/),
    ).toBeVisible()
    await expect(card.getByText(/^If it is not finished by .*, another agent can start one\.$/)).toBeVisible()
    await expect(card.getByText(/half done|not finished, so/)).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    await card.getByRole('button', { name: 'Stop this Sleep and undo it…' }).click()
    const ask = page.getByRole('dialog', { name: 'Stop this Sleep and undo it' })
    await expect(ask.getByText(/^The agent is still doing it\. Its Sleep ends here/)).toBeVisible()
    await audit(page)
    await ask.getByRole('button', { name: 'Stop it and undo all of it' }).click()
    await expect(ask).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: /^Undone: 5 pages/ })).toBeFocused()
    // Now it was left half done, and is undone.
    await expect(card.getByText('Left half done')).toBeVisible()
    await expect(card.getByText('Undone', { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: /undo/i })).toHaveCount(0)
  })

  test('the card of the one under way says since when, and not when it would end', async ({
    page,
    context,
    baseURL,
  }) => {
    const [since, until] = ['2026-10-29T07:11:00.000Z', '2026-10-29T09:22:00.000Z']
    await page.route('**/wiki/log?**', async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as { sleeps: Record<string, object> }
      for (const s of Object.values(json.sleeps)) Object.assign(s, { openedAt: since, until, endedAt: null })
      await r.fulfill({ response, json })
    })
    await go(page, context, baseURL, 'doing', LOG)
    const minutes = await page
      .locator('.log-sleep')
      .getByText(/is doing it now/)
      .textContent()
    expect(minutes).toMatch(/since .*:11\.$/)
    await expect(page.locator('.log-sleep').getByText(/another agent can start one/)).toContainText(':22')
  })

  test('from Memory use: one under way is stopped there too, also with nothing changed yet', async ({
    page,
    context,
    baseURL,
  }) => {
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST') sent.push(new URL(r.url()).pathname.split('/').at(-1) as string)
    })
    await go(page, context, baseURL, 'running')
    await panel(page).getByRole('button', { name: 'Stop this Sleep…' }).click()
    const only = page.getByRole('dialog', { name: 'Stop this Sleep' })
    await expect(only.getByText(/there is nothing of it to undo now/)).toBeVisible()
    await expect(only.getByRole('textbox')).toHaveCount(0)
    await audit(page)
    await only.getByRole('button', { name: 'Stop it' }).press('Enter')
    await expect(panel(page).getByRole('status').filter({ hasText: 'The Sleep is stopped.' })).toBeFocused()
    await expect(panel(page).getByText('Under way')).toHaveCount(0)
    await expect(panel(page).getByText('Left half done')).toBeVisible()
    await expect(panel(page).getByRole('button', { name: /^Stop/ })).toHaveCount(0)
    expect(sent.filter((x) => x === 'end' || x === 'undo')).toEqual(['end'])

    sent.length = 0
    await go(page, context, baseURL, 'doing')
    await panel(page).getByRole('button', { name: 'Stop this Sleep and undo it…' }).click()
    await page.getByRole('button', { name: 'Stop it and undo all of it' }).click()
    await expect(
      panel(page)
        .getByRole('status')
        .filter({ hasText: /^Undone: 5 pages/ }),
    ).toBeFocused()
    await expect(panel(page).getByRole('button', { name: /^Stop/ })).toHaveCount(0)
    expect(sent.filter((x) => x === 'end' || x === 'undo')).toEqual(['undo'])
  })

  test('with something changed after, it can be stopped and left as it is, whatever stands in the way', async ({
    page,
    context,
    baseURL,
  }) => {
    for (const all of [false, true]) {
      const s = await scenario(context, baseURL as string, 'signed-in', {}, { sleep: 'doing' })
      const sent: string[] = []
      const heard = (r: { url(): string; method(): string }) => {
        if (r.method() === 'POST' && r.url().includes('/v1/sleeps/'))
          sent.push(r.url().split('/').at(-1) as string)
      }
      page.on('request', heard)
      // The person corrected by hand the only page, or one of several, that it changed.
      await changedAfter(page, all)
      await page.goto(M)
      await panel(page).getByRole('button', { name: 'Stop this Sleep and undo it…' }).click()
      const ask = page.getByRole('dialog', { name: 'Stop this Sleep and undo it' })
      await expect(ask.getByRole('button', { name: 'Stop it and leave it as it is' })).toHaveCount(0)
      await ask.getByRole('button', { name: 'Stop it and undo all of it' }).click()
      await expect(ask).toContainText('Nothing is undone yet')
      await expect(ask).toContainText('The agent is still doing it')
      const leave = ask.getByRole('button', { name: 'Stop it and leave it as it is' })
      if (all) await leave.press('Enter')
      else await leave.click()
      await expect(ask).toHaveCount(0)
      await expect(
        panel(page).getByRole('status').filter({ hasText: 'what it changed stays as it is' }),
      ).toBeFocused()
      expect(sent).toEqual(['undo', 'end'])
      await expect(panel(page).getByRole('button', { name: /^Stop/ })).toHaveCount(0)
      page.off('request', heard)
      await page.unroute('**/v1/sleeps/*/undo')
      expect(s.id).toBeTruthy()
    }
  })

  for (const spanish of [false, true]) {
    const t = spanish
      ? {
          leave: 'Pararlo y dejarlo como está',
          others: 'Deshacer las demás',
          ticked: 'Deshacer las marcadas',
          all: 'Pararlo y deshacerlo todo',
          apart: 'Volver a separar las entradas que unió',
          rest: 'Deshacer las marcadas y el resto',
          lost: 'Si lo dejas como está, tu comentario no se guarda',
          meanwhile: 'El Sleep ha terminado: alguien lo ha deshecho mientras tanto.',
          stays: 'se queda como está',
        }
      : {
          leave: 'Stop it and leave it as it is',
          others: 'Undo the others',
          ticked: 'Undo the ticked ones',
          all: 'Stop it and undo all of it',
          apart: 'Put the entries it joined apart again',
          rest: 'Undo the ticked ones and the rest',
          lost: 'If you leave it as it is, your comment is not kept',
          meanwhile: 'The Sleep is over: somebody undid it meanwhile.',
          stays: 'stays as it is',
        }
    const lang = spanish ? 'es' : 'en'
    // The dialog of one under way, once something stands in the way of undoing it.
    const stopping = async (
      page: Page,
      context: BrowserContext,
      baseURL: string | undefined,
      byHand?: string[],
    ) => {
      if (spanish) await inSpanish(page)
      await changedAfter(page, true, byHand)
      await go(page, context, baseURL, 'doing')
      await panel(page)
        .getByRole('button', { name: /^(Stop|Parar)/ })
        .click()
      const ask = page.locator('dialog[open]')
      await ask.locator('button[type="submit"]').click()
      await expect(ask.getByRole('alert')).toBeVisible()
      return ask
    }
    const buttons = (ask: Locator) => ask.locator('.actions button').allInnerTexts()

    test(`with no other page to undo, what works goes first and nothing is offered of the others: ${lang}`, async ({
      page,
      context,
      baseURL,
    }) => {
      // The only page it changed was corrected by hand, and it joined nothing.
      let [joined, separated, pages] = [0, 0, 1]
      await but(page, (b) => {
        const now = b.current as Told['last']
        now.joined = joined
        now.separated = separated
        now.changedPages = now.changedPages.slice(0, pages)
      })
      const ask = await stopping(page, context, baseURL)
      expect((await buttons(ask)).slice(0, 2)).toEqual([t.leave, t.ticked])
      await expect(ask.getByRole('button', { name: t.others })).toHaveCount(0)
      // Ticked, that is all of it; nothing moves under the pointer.
      await ask.getByRole('checkbox').check()
      expect((await buttons(ask)).slice(0, 2)).toEqual([t.leave, t.all])

      // Entries it joined that are apart again already are nothing to undo.
      joined = 2
      separated = 2
      const again = await stopping(page, context, baseURL)
      expect((await buttons(again)).slice(0, 2)).toEqual([t.leave, t.ticked])

      // Entries it joined are something to undo, and no page: it says which.
      separated = 0
      pages = 2
      const apart = await stopping(page, context, baseURL, ['audience/retention', 'audience/intros'])
      expect((await buttons(apart)).slice(0, 2)).toEqual([t.apart, t.leave])
      await apart.getByRole('checkbox').first().check()
      await expect(apart.locator('button[type="submit"]')).toHaveText(t.rest)
    })

    test(`leaving it as it is says that the comment is not kept, only when there is one: ${lang}`, async ({
      page,
      context,
      baseURL,
    }) => {
      const sent: unknown[] = []
      page.on('request', (r) => {
        if (/sleeps\/[^/]+\/end$/.test(r.url())) sent.push(r.postDataJSON())
      })
      const ask = await stopping(page, context, baseURL)
      const leave = ask.getByRole('button', { name: t.leave })
      await expect(ask).not.toContainText(t.lost)
      await ask.getByRole('textbox').fill('  ')
      await expect(ask).not.toContainText(t.lost)
      await ask.getByRole('textbox').fill('Do not touch the prices.')
      await expect(ask).toContainText(t.lost)
      await expect(leave).toHaveAccessibleDescription(new RegExp(t.lost))
      await leave.click()
      await expect(ask).toHaveCount(0)
      expect(sent, 'no correction for the agent: nothing was undone').toEqual([{}])

      // Nothing stands in the way yet, or there is no leaving it as it is, for one that is over: the comment goes.
      await page.unroute('**/v1/sleeps/*/undo')
      for (const state of ['doing', 'conflict'] as const) {
        await go(page, context, baseURL, state)
        await panel(page)
          .getByRole('button', { name: /^(Stop|Undo|Parar|Deshacer) / })
          .click()
        const now = page.locator('dialog[open]')
        await now.getByRole('textbox').fill('Do not touch the prices.')
        if (state === 'conflict') {
          await now.locator('button[type="submit"]').click()
          await expect(now.getByRole('alert')).toBeVisible()
        }
        await expect(now.getByRole('textbox')).toHaveValue('Do not touch the prices.')
        await expect(now).not.toContainText(t.lost)
      }
    })

    test(`stopped, and what was undone of it was undone before or meanwhile: ${lang}`, async ({
      page,
      context,
      baseURL,
    }) => {
      const before = '2026-10-29T09:00:00.000Z'
      const ends = (undoneAt: string) =>
        page.route('**/v1/sleeps/*/end', async (r) => {
          const response = await r.fetch()
          const json = await response.json()
          Object.assign(json.sleep, { undoneAt })
          await r.fulfill({ response, json })
        })
      // Somebody undid part of it before the person looked: what is left stays, and nobody did anything meanwhile.
      await but(page, (b) => {
        if (b.current) Object.assign(b.current, { undoneAt: before })
      })
      const ask = await stopping(page, context, baseURL)
      await ends(before)
      await ask.getByRole('button', { name: t.leave }).click()
      await expect(panel(page).getByRole('status').filter({ hasText: t.stays })).toBeFocused()
      await expect(panel(page).getByRole('status').filter({ hasText: t.meanwhile })).toHaveCount(0)
      await page.unrouteAll({ behavior: 'wait' })
      // One that had nothing to undo, only to stop: somebody undid what it did since.
      await ends(new Date().toISOString())
      await go(page, context, baseURL, 'running')
      await panel(page)
        .getByRole('button', { name: /^(Stop|Parar)/ })
        .click()
      await page.locator('dialog[open] button[type="submit"]').click()
      await expect(panel(page).getByRole('status').filter({ hasText: t.meanwhile })).toBeFocused()
    })

    test(`left as it is, and somebody had undone it meanwhile: it does not say that the changes stay: ${lang}`, async ({
      page,
      context,
      baseURL,
    }) => {
      for (const state of ['left', 'closed']) {
        const ask = await stopping(page, context, baseURL)
        await page.route('**/v1/sleeps/*/end', async (r) => {
          const response = await r.fetch()
          const json = await response.json()
          Object.assign(json.sleep, { state, undoneAt: new Date().toISOString() })
          await r.fulfill({ response, json })
        })
        await ask.getByRole('button', { name: t.leave }).click()
        await expect(ask).toHaveCount(0)
        const said = panel(page).getByRole('status').filter({ hasText: t.meanwhile })
        await expect(said).toBeFocused()
        await expect(panel(page).getByRole('status').filter({ hasText: t.stays })).toHaveCount(0)
        await page.unroute('**/v1/sleeps/*/end')
      }
    })
  }

  test('with nothing that can be undone at all, nothing to undo is offered', async ({
    page,
    context,
    baseURL,
  }) => {
    await but(page, (b) => {
      b.last.joined = 0
      b.last.changedPages = b.last.changedPages.slice(0, 1)
    })
    await changedAfter(page, false)
    await go(page, context, baseURL, 'resting')
    await undoAll(page)
    await expect(dialog(page)).toContainText('Nothing is undone yet')
    await expect(dialog(page).locator('.actions button')).toHaveText(['Cancel'])
  })

  test('one that is over offers no stopping when something changed after', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'conflict')
    await undoAll(page)
    await expect(dialog(page)).toContainText('Nothing is undone yet')
    await expect(dialog(page).getByRole('button', { name: /Stop it/ })).toHaveCount(0)
  })

  test('stopped with nothing of it left to undo: it does not say that it can be undone here', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { sleep: 'doing' })
    // What it changed was undone, each by itself: pages changed, and nothing to undo.
    await page.route('**/v1/brains/growth/sleep', async (r) => {
      const response = await r.fetch()
      const json = await response.json()
      for (const x of [json.current, json.last]) if (x) x.undoable = false
      await r.fulfill({ response, json })
    })
    await page.goto(M)
    await panel(page).getByRole('button', { name: 'Stop this Sleep…' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Stop it' }).click()
    const said = panel(page).getByRole('status').filter({ hasText: 'The Sleep is stopped' })
    await expect(said).toBeFocused()
    await expect(said).not.toContainText('undo')
  })

  test('stopping it when its agent has just undone the last of it stops it all the same', async ({
    page,
    context,
    baseURL,
  }) => {
    let ended = 0
    await page.route('**/v1/sleeps/*/undo', (r) => r.fulfill({ json: { alreadyUndone: true } }))
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/end')) ended += 1
    })
    await go(page, context, baseURL, 'doing')
    await panel(page).getByRole('button', { name: 'Stop this Sleep and undo it…' }).click()
    await page.getByRole('button', { name: 'Stop it and undo all of it' }).click()
    await expect(
      panel(page)
        .getByRole('status')
        .filter({ hasText: /^The Sleep is stopped\./ }),
    ).toBeFocused()
    expect(ended).toBe(1)
  })

  test('while an agent does it, in Spanish at 390 px: the same is said', async ({
    page,
    context,
    baseURL,
  }) => {
    await inSpanish(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await go(page, context, baseURL, 'doing', LOG)
    const card = page.locator('.log-sleep')
    await expect(card.getByText('En marcha', { exact: true })).toBeVisible()
    await expect(card.getByText(/^Cole lo está haciendo ahora/)).toBeVisible()
    await expect(card.getByText('A medias')).toHaveCount(0)
    await card.getByRole('button', { name: 'Parar este Sleep y deshacerlo…' }).click()
    await expect(page.getByRole('dialog').getByText(/^El agente todavía lo está haciendo\./)).toBeVisible()
    await noSideScroll(page)
  })

  test('S9: a page that nobody can be named for says only that it changed', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'conflict')
    await page.route('**/v1/sleeps/*/undo', async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as { error: { notUndone: Record<string, unknown>[] } }
      for (const x of json.error.notUndone) {
        delete x.editedBy
        delete x.editedAt
      }
      await r.fulfill({ response, json })
    })
    await undoAll(page)
    await expect(dialog(page).getByText('It changed after the Sleep.', { exact: true })).toBeVisible()
    await expect(dialog(page).getByText(/Somebody|, \./)).toHaveCount(0)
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

  test('it fails: it says so and the dialog stays; and once all is undone, nothing is offered', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'resting')
    await page.route('**/undo', (r) => r.fulfill(BUSY))
    await undoAll(page)
    await expect(dialog(page).getByRole('alert')).toContainText(/busy/i)
    await page.unroute('**/undo')
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    await expect(panel(page).getByText(/^Eric undid it/)).toBeVisible()
    await expect(panel(page).getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
  })

  test('somebody undid it meanwhile: it says so', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'resting')
    await page.route('**/undo', (r) => r.fulfill({ status: 200, json: { alreadyUndone: true } }))
    await undoAll(page)
    await expect(
      panel(page)
        .getByRole('status')
        .filter({ hasText: /already/i }),
    ).toBeFocused()
  })

  test('all of it changed after: with no page ticked there is nothing to undo, and the button says so', async ({
    page,
    context,
    baseURL,
  }) => {
    await but(page, (b) => {
      b.last.joined = 0
      b.last.changedPages = b.last.changedPages.slice(0, 2)
    })
    await go(page, context, baseURL, 'resting')
    const notUndone = ['audience/retention', 'audience/intros'].map((address) => ({
      address,
      why: 'changed',
      editedBy: 'Ana',
      editedAt: new Date().toISOString(),
    }))
    const error = { code: 'undo_conflict', message: 'm', howToProceed: 'h', notUndone }
    let sent = 0
    await page.route('**/undo', (r) => {
      sent += 1
      return r.fulfill({ status: 409, json: { error } })
    })
    await undoAll(page)
    // There are no others: what it offers is what can be done.
    await expect(dialog(page).getByRole('button', { name: 'Undo the others' })).toHaveCount(0)
    await expect(dialog(page).getByText('There is nothing else to undo: tick a page.')).toBeAttached()
    await dialog(page).getByRole('button', { name: 'Undo the ticked ones' }).click({ force: true })
    expect(sent).toBe(1)
    await dialog(page).getByRole('checkbox').first().check()
    await expect(dialog(page).getByRole('button', { name: 'Undo the ticked ones' })).toBeVisible()
    await dialog(page).getByRole('checkbox').last().check()
    await expect(dialog(page).getByRole('button', { name: 'Undo all of it' })).toBeVisible()
  })

  test('one that undid a change of its own: its card has all its changes, and that of a person is none of them', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'own', LOG)
    const card = page.locator('.log-sleep')
    await card.getByText('See its 6 changes').click()
    // Five, its undo of one, and the undo of another by a person.
    await expect(card.locator('ul.log > li')).toHaveCount(7)
    await expect(card.getByText(/are in this list/)).toHaveCount(0)
    await expect(card.getByText(/2 of the 5 pages are again as they were before it/)).toBeVisible()
    await card.getByRole('button', { name: 'Undo this Sleep…' }).click()
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    await expect(card.getByText('Undone', { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Undo this Sleep…' })).toHaveCount(0)
    // Of the page that a person undid, both lines: one is a change of it.
    await page.goto(`${LOG}?page=product/pricing`)
    await card.getByText('See its 6 changes').click()
    await expect(card.locator('ul.log > li')).toHaveCount(2)
    await expect(card.getByText('1 of its 6 changes are in this list.')).toBeVisible()
  })

  test('its lines that come with «Show more» are in its card, which comes with them', async ({
    page,
    context,
    baseURL,
  }) => {
    type Log = { items: { sleep: string | null }[]; sleeps: object; next: string | null }
    await page.route('**/wiki/log?**', async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as Log
      if (new URL(r.request().url()).searchParams.get('cursor'))
        json.items = json.items.filter((l) => l.sleep)
      else
        Object.assign(json, { items: json.items.filter((l) => !l.sleep).slice(0, 2), sleeps: {}, next: 'MA' })
      await r.fulfill({ response, json })
    })
    await go(page, context, baseURL, 'resting', LOG)
    await expect(page.locator('ul.log > li')).toHaveCount(2)
    await expect(page.locator('.log-sleep')).toHaveCount(0)
    await page.getByRole('button', { name: 'Show more' }).click()
    await expect(page.locator('.log-sleep')).toHaveCount(1)
    await page.locator('.log-sleep').getByText('See its 6 changes').click()
    await expect(page.locator('.log-sleep ul.log > li')).toHaveCount(6)
  })

  test('«Show more» brings another Sleep: the card of the first is there still', async ({
    page,
    context,
    baseURL,
  }) => {
    type Line = { id: string; sleep: string | null }
    type Log = { items: Line[]; sleeps: Record<string, { id: string }>; next: string | null }
    const other = 'slp_000000000002'
    await page.route('**/wiki/log?**', async (r) => {
      const response = await r.fetch()
      const json = (await response.json()) as Log
      const its = json.items.filter((l) => l.sleep)
      if (new URL(r.request().url()).searchParams.get('cursor'))
        Object.assign(json, {
          items: its.map((l) => ({ ...l, id: `${l.id}b`, sleep: other })),
          sleeps: Object.fromEntries(Object.values(json.sleeps).map((s) => [other, { ...s, id: other }])),
          next: null,
        })
      else Object.assign(json, { items: its, next: 'MA' })
      await r.fulfill({ response, json })
    })
    await go(page, context, baseURL, 'resting', LOG)
    await expect(page.locator('.log-sleep')).toHaveCount(1)
    await page.getByRole('button', { name: 'Show more' }).click()
    await expect(page.locator('.log-sleep')).toHaveCount(2)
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

test('what it leaves for a person: not of one half done, and still there of one undone in part', async ({
  page,
  context,
  baseURL,
}) => {
  const left = page.getByRole('region', { name: 'The last Sleep left this for you' })
  let half = true
  await but(page, (b) => {
    if (half) b.last.state = 'left'
    else (b.last.changedPages[0] as { undone: boolean }).undone = true
  })
  await go(page, context, baseURL, 'resting', '/b/growth/health')
  await expect(page.getByText('things to look at')).toBeVisible()
  await expect(left).toHaveCount(0)
  half = false
  await page.reload()
  await expect(left).toBeVisible()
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
    // It fails: it says so, and it can be tried again there.
    await page.route('**/sleep/keeper', (r) => r.fulfill(BUSY))
    await ask.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(ask.getByRole('alert')).toContainText(/busy/i)
    await page.unroute('**/sleep/keeper')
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

  for (const mode of ['light', 'dark'] as const)
    for (const width of [390, 1440])
      for (const spanish of [false, true])
        test(`stopping one with something changed after: ${mode}, ${width} px, ${spanish ? 'es' : 'en'}`, async ({
          page,
          context,
          baseURL,
        }) => {
          await page.addInitScript(keepMode, mode)
          if (spanish) await inSpanish(page)
          await page.setViewportSize({ width, height: 900 })
          const shot = async (state: string) => {
            await noSideScroll(page)
            await audit(page)
            if (process.env.SHOTS_DIR)
              await page.screenshot({
                path: join(
                  process.env.SHOTS_DIR,
                  `sleep-${state}-${mode}-${width}-${spanish ? 'es' : 'en'}.png`,
                ),
              })
          }
          await changedAfter(page, true)
          await go(page, context, baseURL, 'doing')
          await panel(page)
            .getByRole('button', { name: /^(Stop|Parar)/ })
            .click()
          const ask = page.locator('dialog[open]')
          await ask.locator('button[type="submit"]').click()
          await expect(ask.getByRole('alert')).toBeVisible()
          await shot('stop-conflict')
          await ask.getByRole('textbox').fill('Do not touch the prices.')
          await ask.locator('#sleep-undo-loses').scrollIntoViewIfNeeded()
          await shot('stop-comment')
          await ask
            .getByRole('button', {
              name: spanish ? 'Pararlo y dejarlo como está' : 'Stop it and leave it as it is',
            })
            .click()
          await expect(ask).toHaveCount(0)
          await expect(panel(page).getByRole('status').first()).toBeVisible()
          await shot('stopped-left')
          // The only page it changed was changed after.
          await but(page, (b) => {
            const now = b.current as Told['last'] | null
            if (now) Object.assign(now, { joined: 0, changedPages: now.changedPages.slice(0, 1) })
          })
          await go(page, context, baseURL, 'doing')
          await panel(page)
            .getByRole('button', { name: /^(Stop|Parar)/ })
            .click()
          await ask.locator('button[type="submit"]').click()
          await expect(ask.getByRole('alert')).toBeVisible()
          await ask.locator('.actions').scrollIntoViewIfNeeded()
          await shot('stop-no-others')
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
