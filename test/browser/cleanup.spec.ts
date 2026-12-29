// A cleanup of what is blocked, with the permission of a person (spec rsc-brain-cleanup-with-permission, L8 to L10), in a real
// browser against the fixture API: its card in the log says who gave the permission, how it is known, with which words and what
// came of it, and undoes it whole; it is stopped from Memory use; its switch in the settings; the text of the standing
// permission in Profile; and in To review the sentence to say to an agent.
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { BrowserContext, Page } from '@playwright/test'
import type { CleanupState } from '../web/fixture/cleanup.ts'
import { expect, keepMode, noSideScroll, type Preset, type States, scenario, test } from './fixture.ts'

const LOG = '/b/growth/wiki/log'
const REVIEW = '/b/growth/proposals'
const SETTINGS = '/b/growth/settings/health'

const go = async (
  page: Page,
  context: BrowserContext,
  baseURL: string | undefined,
  cleanup: CleanupState | undefined,
  path = LOG,
  o: { states?: States; preset?: Preset } = {},
) => {
  const s = await scenario(context, baseURL as string, o.preset ?? 'signed-in', o.states ?? {}, {
    ...(cleanup ? { cleanup } : {}),
  })
  await page.goto(path)
  return s
}
const card = (page: Page) => page.locator('.log-sleep')
const dialog = (page: Page) => page.locator('dialog[open]')
const inSpanish = (page: Page) => page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))
async function audit(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  expect(r.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

test.describe('its card in the log', () => {
  test('told by the agent: who, the words, that rsc-brain could not ask, the sign, and what came of it', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'told')
    const c = card(page)
    await expect(c.getByText('Cleanup with permission')).toBeVisible()
    await expect(
      c.getByText(/^The agent of Cole said that Cole gave permission, .* could not ask Cole\.$/),
    ).toBeVisible()
    await expect(c.locator('blockquote')).toHaveText('clean what is blocked too, you have my permission')
    const sign = c.getByRole('note')
    await expect(sign).toContainText('Those words are also in the entry “The first line keeps people”')
    await expect(sign.getByRole('link', { name: 'Open the entry' })).toHaveAttribute(
      'href',
      '/b/growth/journal/entries/ent_fx_intros',
    )
    await expect(c.getByText('It covered all that was on the list: 3 proposals, 3 pages.')).toBeVisible()
    await c.getByText('2 proposals approved').click()
    await expect(c.getByRole('link', { name: 'Join the two pages of hooks' })).toHaveAttribute(
      'href',
      '/b/growth/proposals/prp_growth5',
    )
    await expect(c.getByText('1 proposal returned')).toBeVisible()
    await expect(c.getByText('2 pages changed with this permission')).toBeVisible()
    await expect(c.getByText('1 thing it did nothing with')).toBeVisible()
    await expect(c.getByRole('button', { name: /^Undo/ })).toHaveCount(1)
    await expect(c).not.toContainText(/Sleep|pressed/)
    const size = await c.locator('blockquote').evaluate((e) => getComputedStyle(e).fontSize)
    expect(size).toBe('16px')
  })

  test('asked, twice: both permissions, and why a page is protected', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'asked')
    const permits = card(page).getByRole('list', { name: 'The permission' })
    await expect(permits.locator(':scope > li')).toHaveCount(2)
    await expect(permits.getByText('Permission 2 of 2')).toBeVisible()
    await expect(
      permits.getByText(/^rsc-brain asked in the program that Cole uses, and the answer was yes/),
    ).toHaveCount(2)
    await expect(
      card(page).getByText('“Hooks” is protected now: Eric had protected a page whose place it took.'),
    ).toBeVisible()
  })

  test('L9: undone whole, it says what waits again and what was discarded, and the card too', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'told')
    await card(page).getByRole('button', { name: 'Undo this cleanup…' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Undo this cleanup' })).toContainText(
      'The proposals it returned wait again.',
    )
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    const said = page.getByRole('status').filter({ hasText: 'Undone:' })
    await expect(said).toHaveText(
      'Undone: 3 pages are as they were before. 1 proposal that it had returned waits again. 1 part of a proposal that waited was discarded, as it needed what was undone.',
    )
    await expect(said).toBeFocused()
    await expect(card(page).getByText(/^Eric undid the cleanup, /)).toBeVisible()
    await expect(card(page).getByText('1 returned proposal waits again')).toBeVisible()
    await expect(card(page).getByText(/^What it approved is not in the wiki any more/)).toBeVisible()
    await expect(card(page).getByRole('button')).toHaveCount(0)
  })

  test('one that only returned proposals is in the log too, also when the log is empty, and is undone', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.route('**/wiki/log?*', async (r) => {
      const response = await r.fetch()
      await r.fulfill({ response, json: { ...(await response.json()), items: [], total: 0, next: null } })
    })
    await go(page, context, baseURL, 'returned')
    await expect(page.locator('.log-day')).toHaveCount(1)
    await expect(card(page).locator('.sleep-changes')).toHaveCount(0)
    await card(page).getByRole('button', { name: 'Undo this cleanup…' }).click()
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'The cleanup is undone.' })).toHaveText(
      'The cleanup is undone. 1 proposal that it had returned waits again.',
    )
  })

  test('one that did nothing says so, and offers nothing to undo', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'nothing')
    await expect(card(page).getByText('It did nothing with this permission.')).toBeVisible()
    await expect(card(page).getByText('6 things it did nothing with')).toBeVisible()
    await expect(card(page).getByRole('button')).toHaveCount(0)
  })

  test('what was purged is said to be gone, with no empty quotes nor broken links', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'gone')
    const c = card(page)
    await expect(c.getByText('The words of the permission were purged.')).toBeVisible()
    await expect(c.locator('blockquote')).toHaveCount(0)
    await expect(c.getByRole('note')).toContainText('in an entry that you cannot see')
    await expect(c.getByRole('note').getByRole('link')).toHaveCount(0)
    await c.getByText('2 proposals approved').click()
    await expect(c.getByText('A proposal that was purged').first()).toBeVisible()
    // Of a page that is there, its address; and what it left protected too.
    await c.getByText('2 pages changed with this permission').click()
    await expect(c.locator('.permits').getByRole('link', { name: 'audience/retention' })).toHaveAttribute(
      'href',
      '/b/growth/pages/audience/retention',
    )
    const kept = c.locator('.protected-pages > li')
    await expect(kept).toHaveCount(2)
    await expect(kept.first()).toContainText('“audience/intros” is protected now: Eric had protected')
    await expect(kept.last()).toContainText('“guides/hooks” is protected now: a person had protected')
    await expect(c).not.toContainText(/null|undefined/)
  })

  test('a Sleep that was given a permission is there too, though it wrote no page, and is undone', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'sleep')
    const c = card(page)
    await expect(c).toHaveCount(1)
    await expect(c.getByText('1 proposal returned')).toBeVisible()
    await expect(c.locator('blockquote')).toBeVisible()
    await page.goto('/b/growth/memory')
    const last = page.locator('.sleep-last')
    await expect(last.locator('blockquote')).toHaveText('clean what is blocked too, you have my permission')
    await expect(last.getByText('1 proposal returned')).toBeVisible()
    await page.goto(LOG)
    await card(page).getByRole('button', { name: /^Undo/ }).click()
    await dialog(page).locator('button[type="submit"]').click()
    await expect(card(page).getByText('1 returned proposal waits again')).toBeVisible()
  })

  test('one card that cannot be drawn says so, and the rest of the log is there', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.route('**/wiki/log?*', async (r) => {
      const response = await r.fetch()
      const body = await response.json()
      for (const s of Object.values(body.sleeps) as Record<string, unknown>[]) s.permits = [{ id: 'x' }]
      await r.fulfill({ response, json: body })
    })
    await go(page, context, baseURL, 'returned')
    await expect(
      page.getByText('This could not be shown. The rest of the log is as it should be.'),
    ).toBeVisible()
    expect(await page.locator('.log-day .log > li').count()).toBeGreaterThan(3)
  })

  test('something changed after it: asked in words of a cleanup, and the rest goes', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, 'conflict')
    await card(page).getByRole('button', { name: 'Undo this cleanup…' }).click()
    await dialog(page).getByRole('button', { name: 'Undo all of it' }).click()
    await expect(dialog(page).getByRole('alert')).toContainText('These pages changed after the cleanup.')
    await dialog(page).getByRole('button', { name: 'Undo the others' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Undone:' })).toHaveText(
      'Undone: 2 pages are as they were before. 1 proposal that it had returned waits again. 1 page stays as the cleanup left it.',
    )
  })

  for (const spanish of [false, true])
    test(`whoever is no curator any more is told whom to ask, ${spanish ? 'in Spanish' : 'in English'}`, async ({
      page,
      context,
      baseURL,
    }) => {
      if (spanish) await inSpanish(page)
      await go(page, context, baseURL, 'refused')
      await card(page).getByRole('button').click()
      await dialog(page).locator('button[type="submit"]').click()
      const alert = dialog(page).getByRole('alert')
      await expect(alert).toBeFocused()
      await expect(alert).toContainText(
        spanish
          ? 'Esta limpieza devolvió 1 propuesta, y solo un curador puede hacer que espere otra vez.'
          : 'This cleanup returned 1 proposal, and only a curator makes them wait again.',
      )
      await expect(alert).toContainText(
        spanish ? 'Pide a un curador de este cerebro' : 'Ask a curator of this brain to undo it',
      )
    })

  test('who is no curator reads neither the words nor the card', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, 'told', LOG, { preset: 'member' })
    await expect(page.locator('.log-day').first()).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await expect(page.getByText('you have my permission')).toHaveCount(0)
  })
})

test('under way: Memory use says that it is a cleanup, until when, and stops it', async ({
  page,
  context,
  baseURL,
}) => {
  await go(page, context, baseURL, 'doing', '/b/growth/memory')
  const p = page.locator('#sleep')
  await expect(p.getByText('Cleanup under way')).toBeVisible()
  await expect(p.getByText(/^Cole is doing a cleanup with permission.*No Sleep can start/)).toBeVisible()
  await expect(p.getByText('2 things still to do')).toBeVisible()
  await expect(p.getByRole('note').getByRole('link', { name: 'Open the page' })).toHaveAttribute(
    'href',
    '/b/growth/pages/guides/weekly-review',
  )
  await p.getByRole('button', { name: 'Stop and undo this cleanup…' }).click()
  await dialog(page).getByRole('button', { name: 'Stop the cleanup and undo all of it' }).click()
  await expect(p.getByRole('status').first()).toContainText('Undone: 3 pages')
  await page.goto(LOG)
  await expect(card(page).getByText('Left half done')).toBeVisible()
})

test.describe('its switch, in the settings', () => {
  test('L10: it is turned off, and To review offers nothing then', async ({ page, context, baseURL }) => {
    await go(page, context, baseURL, undefined, REVIEW)
    await expect(page.locator('.ask-agent')).toBeVisible()
    await page.goto(SETTINGS)
    const part = page.getByRole('region', { name: 'Cleaning what is blocked' })
    const box = part.getByRole('checkbox', {
      name: 'Let a curator’s agent clean what is blocked, when they say so',
    })
    await expect(box).toBeChecked()
    await expect(box).toHaveAccessibleDescription(
      'For one cleanup, 2 hours at most. All of it can be undone.',
    )
    await box.focus()
    await page.keyboard.press('Space')
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'PUT'),
      part.getByRole('button', { name: 'Save' }).click(),
    ])
    expect(sent.postDataJSON()).toEqual({ base: { cleanupEnabled: true }, cleanupEnabled: false })
    await expect(part.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await page.goto(REVIEW)
    await expect(page.getByRole('list', { name: /Pending/ })).toBeVisible()
    await expect(page.locator('.ask-agent')).toHaveCount(0)
  })

  test('somebody else turned it off meanwhile: it says so', async ({ page, context, baseURL }) => {
    const s = await go(page, context, baseURL, undefined, SETTINGS)
    const part = page.getByRole('region', { name: 'Cleaning what is blocked' })
    await expect(part.getByRole('checkbox')).toBeVisible()
    await s.settingsEdit('growth', { cleanupEnabled: false })
    await part.getByRole('button', { name: 'Save' }).click()
    await expect(
      part.getByText('Let a curator’s agent clean what is blocked, when they say so: off'),
    ).toBeVisible()
    // What the person had not touched is as the other left it.
    await expect(part.getByRole('checkbox')).not.toBeChecked()
  })
})

test.describe('in To review', () => {
  test('the sentence for the agent is copied', async ({ page, context, baseURL }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await go(page, context, baseURL, undefined, REVIEW)
    const text = 'Clean what is blocked too in the brain "growth". Show it to me first.'
    await expect(page.locator('.ask-agent')).toContainText(text)
    await page.getByRole('button', { name: 'Copy the sentence for your agent' }).click()
    await expect(page.locator('.ask-agent').getByRole('status')).toHaveText('Copied.')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text)
  })

  test('nothing is offered with nothing waiting, nor to who is no curator', async ({
    page,
    context,
    baseURL,
  }) => {
    await go(page, context, baseURL, undefined, REVIEW, { states: { proposals: 'empty' } })
    await expect(page.getByText('No proposal waits for approval')).toBeVisible()
    await expect(page.locator('.ask-agent')).toHaveCount(0)
    await go(page, context, baseURL, undefined, REVIEW, { preset: 'member' })
    await expect(page.locator('[data-state="read-only"]')).toBeVisible()
    await expect(page.locator('.ask-agent')).toHaveCount(0)
  })
})

for (const mode of ['light', 'dark'] as const)
  for (const width of [390, 1440])
    for (const spanish of [false, true]) {
      const lang = spanish ? 'es' : 'en'
      test.describe(`it reads well: ${mode}, ${width} px, ${lang}`, () => {
        test.beforeEach(async ({ page }) => {
          test.slow()
          await page.addInitScript(keepMode, mode)
          if (spanish) await inSpanish(page)
          await page.setViewportSize({ width, height: 900 })
        })
        // The card alone, or what is on screen.
        const look = async (page: Page, state: string, of: 'card' | 'screen' = 'card') => {
          await noSideScroll(page)
          await audit(page)
          if (!process.env.SHOTS_DIR) return
          const path = join(process.env.SHOTS_DIR, `${state}-${mode}-${width}-${lang}.png`)
          await (of === 'card' ? card(page) : page).screenshot({ path })
        }
        const openAll = async (page: Page) => {
          for (const s of await card(page).locator('.permits summary').all()) await s.click()
        }
        // Nothing of the card goes out at its side.
        const fits = async (page: Page) => {
          const out = await card(page).evaluate((el) => {
            const edge = el.getBoundingClientRect().right
            return [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > edge + 1)
              .length
          })
          expect(out).toBe(0)
        }

        for (const state of ['told', 'asked', 'nothing', 'gone', 'doing', 'much'] as const)
          test(`its card: ${state}`, async ({ page, context, baseURL }) => {
            await go(page, context, baseURL, state)
            await expect(card(page)).toBeVisible()
            await fits(page)
            if (state === 'asked') await openAll(page)
            await look(page, `card-${state}`)
            if (state !== 'much') return
            await openAll(page)
            await expect(card(page).locator('.permits li li')).toHaveCount(100)
            await fits(page)
            await noSideScroll(page)
          })

        test('undoing it, and being refused', async ({ page, context, baseURL }) => {
          await go(page, context, baseURL, 'told')
          await card(page).getByRole('button').click()
          await look(page, 'dialog', 'screen')
          await dialog(page).locator('button[type="submit"]').click()
          await expect(dialog(page)).toHaveCount(0)
          await expect(card(page).getByRole('button')).toHaveCount(0)
          await look(page, 'card-undone')
          await go(page, context, baseURL, 'refused')
          await card(page).getByRole('button').click()
          await dialog(page).locator('button[type="submit"]').click()
          await expect(dialog(page).getByRole('alert')).toBeVisible()
          await look(page, 'dialog-refused', 'screen')
        })

        test('Memory use, the settings, To review and Profile', async ({ page, context, baseURL }) => {
          await go(page, context, baseURL, 'doing', '/b/growth/memory')
          await expect(page.locator('#sleep .permits')).toBeVisible()
          await page.locator('#sleep').scrollIntoViewIfNeeded()
          await look(page, 'memory-doing', 'screen')
          await go(page, context, baseURL, undefined, `${SETTINGS}#cleanup-title`)
          await page.locator('#cleanup-enabled').scrollIntoViewIfNeeded()
          await look(page, 'settings', 'screen')
          await go(page, context, baseURL, undefined, REVIEW)
          await expect(page.locator('.ask-agent')).toBeVisible()
          await look(page, 'to-review', 'screen')
          await go(page, context, baseURL, undefined, '/profile/tokens')
          await page
            .getByRole('button', { name: spanish ? 'Crear un token' : 'Create a token' })
            .first()
            .click()
          await page.getByRole('radio', { name: spanish ? 'Lectura y escritura' : 'Read and write' }).check()
          await page.locator('#token-wiki-hint').scrollIntoViewIfNeeded()
          await look(page, 'profile', 'screen')
        })
      })
    }
