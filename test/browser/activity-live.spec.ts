// Spec activity-live, on the fixture: the Activity page as a live picture. What happens is drawn in under 2 seconds
// (C3); a stretch, an agent, an area and a kind cut everything else, together, and go in the address (C4); what one
// person did in a row is one line that opens, and no page is called «51 pages» (C5); a member learns nothing of what
// others searched or read (C2, as the web shows it); and every state is said, without a false zero.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, noSideScroll, scenario, test } from './fixture.ts'

const A = '/b/growth/activity'
const feed = (page: Page) => page.getByRole('list', { name: 'Live feed' })
const who = (page: Page, name: RegExp) =>
  page.locator('.act-flow').getByRole('list', { name: 'Who' }).getByRole('button', { name })
const where = (page: Page, name: RegExp) =>
  page.locator('.act-flow').getByRole('list', { name: 'Where', exact: true }).getByRole('button', { name })
const kind = (page: Page, name: RegExp) => page.locator('.act-kinds').getByRole('button', { name })
const live = (page: Page) => expect(page.locator('.live-state')).toHaveText('Live')
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const ANA = { id: 'acc_ana', name: 'Ana' }

test('C3: what happens shows in the line, the columns and the drawing in under 2 s, without reloading', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.emit('growth', 'read', { at: ago(120), target: { id: 'pg_1', label: 'pricing/plans' } })
  await page.goto(A)
  await live(page)
  await expect(page.locator('.act-now-line')).toHaveText('Quiet for 2 hours')
  await expect(kind(page, /^Reads/)).toHaveText(/1$/)
  for (const [n, label] of [
    [2, 'pricing/plans'],
    [3, 'audience/retention'],
  ] as const) {
    const t0 = Date.now()
    await s.emit('growth', 'read', { target: { id: 'pg_1', label } })
    await expect(kind(page, /^Reads/)).toHaveText(new RegExp(`${n}$`), { timeout: 2_000 })
    await expect(who(page, new RegExp(`^Eric Claude Code ${n} ?, working now: ${n} reads`))).toBeVisible()
    expect(Date.now() - t0).toBeLessThan(2_000)
  }
  await expect(where(page, /^Audience and retention 1 ?: 1 read$/)).toBeVisible()
  await expect(page.locator('.act-now-line')).toHaveText('1 agent working · 2 lookups in the last 5 minutes')
  // The running quarter grew: its column says it.
  await page.locator('.act-timeline').focus()
  await page.keyboard.press('End')
  await expect(page.locator('.act-day').getByRole('status')).toContainText(/[12] reads/)
})

test.describe('far from UTC', () => {
  test.use({ timezoneId: 'Asia/Kathmandu' })
  test('C1: the hours are those of the person, and the stretch chosen holds what happened in them', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in')
    const at = ago(180)
    await s.emit('growth', 'read', { at, target: { id: 'pg_1', label: 'pricing/plans' } })
    await s.emit('growth', 'read', { at: ago(600), target: { id: 'pg_1', label: 'pricing/plans' } })
    await page.goto(A)
    await live(page)
    // 5 hours and 45 minutes ahead: the quarter it fell in, by the clock on that wall.
    const there = new Date(Math.floor(Date.parse(at) / 900_000) * 900_000 + 345 * 60_000)
    const hhmm = there.toISOString().slice(11, 16)
    await page.locator('.act-timeline').focus()
    await page.keyboard.press('End')
    const said = page.locator('.act-day').getByRole('status')
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft')
    await expect(said).toContainText(`${hhmm}–`)
    await expect(said).toContainText('1 read')
    await page.keyboard.press('Enter')
    await expect(page.locator('.act-chosen')).toContainText(`${hhmm}–`)
    await expect(kind(page, /^Reads/)).toHaveText(/1$/)
    await expect(feed(page).getByRole('listitem')).toHaveCount(1)
  })
})

const lights = (page: Page) =>
  page.locator('.act-sky').evaluate((c) => {
    const canvas = c as HTMLCanvasElement
    const d = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? []
    let n = 0
    for (let i = 3; i < d.length; i += 4) if (d[i]) n += 1
    return n
  })

test('a light runs along the ribbon of what has just happened, and goes out', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'much')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(A)
  await live(page)
  await expect(page.locator('.act-ribbon').first()).toBeVisible()
  // Not for the day it opened with: that has happened already.
  await page.waitForTimeout(600)
  expect(await lights(page)).toBe(0)
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await expect.poll(() => lights(page), { timeout: 2_000, intervals: [50] }).toBeGreaterThan(20)
  await expect.poll(() => lights(page), { timeout: 4_000 }).toBe(0)
})

test('with reduced motion there is no light and nothing beats; the numbers change all the same', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await expect(kind(page, /^Reads/)).toHaveText(/3$/, { timeout: 2_000 })
  for (let i = 0; i < 5; i++) {
    expect(await lights(page)).toBe(0)
    await page.waitForTimeout(80)
  }
  const moving = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running' && Number(a.effect?.getTiming().duration) > 50).length,
  )
  expect(moving).toBe(0)
})

test('C4: an agent, an area and a kind cut the rest, together; each lets go, and the address keeps them', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.emit('growth', 'read', { at: ago(50), target: { id: 'pg_1', label: 'pricing/plans' } })
  await s.emit('growth', 'read', { at: ago(49), target: { id: 'pg_2', label: 'audience/x' } })
  await s.emit('growth', 'read', {
    at: ago(48),
    who: ANA,
    client: 'codex',
    target: { id: 'pg_1', label: 'pricing/plans' },
  })
  await s.emit('growth', 'entry.saved', {
    at: ago(47),
    who: ANA,
    client: 'codex',
    target: { id: 'ent_1', label: 'Ana writes' },
  })
  await page.goto(A)
  await live(page)
  const items = feed(page).getByRole('listitem')
  await expect(items).toHaveCount(3)
  await where(page, /^Pricing 2 ?: 2 reads$/).click()
  await expect(page).toHaveURL(/area=pricing/)
  await expect(items).toHaveCount(2)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  await expect(kind(page, /^Written/)).toHaveText(/0$/)
  // The ends say what is theirs of what was chosen, and stay to be chosen instead.
  await expect(who(page, /^Eric Claude Code 1 ?: 1 read$/)).toBeVisible()
  await who(page, /^Ana Codex 1 ?: 1 read$/).click()
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('Ana with Codex read the page pricing/plans')
  await expect(page).toHaveURL(/who=acc_ana\.codex/)
  // Another one, looked at, shows its ribbons before it is chosen; the one chosen stays chosen.
  await who(page, /^Eric/).hover()
  await expect(page.locator('.act-ribbon.peek')).toHaveCount(2)
  await expect(who(page, /^Eric/)).not.toHaveClass(/off/)
  await expect(who(page, /^Ana/)).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await live(page)
  await expect(items).toHaveCount(1)
  await expect(who(page, /^Ana/)).toHaveAttribute('aria-pressed', 'true')
  // One at a time, or all of them.
  await page.getByRole('button', { name: 'Stop showing only Pricing' }).click()
  await expect(items).toHaveCount(2)
  await kind(page, /^Written/).click()
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('Ana writes')
  await page.getByRole('button', { name: 'Show everything' }).click()
  await expect(items).toHaveCount(3)
  await expect(page).toHaveURL(/\/activity$/)
})

test('C4: dragging over the day chooses a stretch; it moves, and Escape or its button lets it go', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.emit('growth', 'entry.saved', { at: ago(20 * 60), target: { id: 'ent_1', label: 'Long ago' } })
  await s.emit('growth', 'entry.saved', { at: ago(30), target: { id: 'ent_2', label: 'Of late' } })
  await page.goto(A)
  await live(page)
  const items = feed(page).getByRole('listitem')
  await expect(items).toHaveCount(2)
  const box = await page.locator('.act-timeline').boundingBox()
  if (!box) throw new Error('no timeline')
  const y = box.y + 60
  const at = (part: number) => box.x + 24 + (box.width - 24) * part
  await page.mouse.move(at(0.75), y)
  await page.mouse.down()
  await page.mouse.move(at(0.9), y, { steps: 5 })
  await page.mouse.move(at(0.999), y, { steps: 5 })
  // Before it is let go, the rest follows already.
  await expect(items).toHaveCount(1)
  await page.mouse.up()
  await expect(items.first()).toContainText('Of late')
  await expect(page).toHaveURL(/from=.*to=/)
  await expect(who(page, /^Eric Claude Code 1 ?: 1 write in the journal$/)).toBeVisible()
  // The whole day stays in the columns; the stretch says its hours.
  await expect(page.locator('.act-off')).not.toHaveCount(0)
  await expect(page.locator('.act-chosen')).toContainText(/\d\d:\d\d–\d\d:\d\d/)
  // Held from inside, it moves to the start of the day.
  await page.mouse.move(at(0.87), y)
  await page.mouse.down()
  await page.mouse.move(at(0.25), y, { steps: 8 })
  await page.mouse.up()
  await expect(items.first()).toContainText('Long ago')
  await page.keyboard.press('Escape')
  await expect(items).toHaveCount(2)
  await expect(page).toHaveURL(/\/activity$/)
  // With the keyboard: the last quarters.
  await page.locator('.act-timeline').focus()
  await page.keyboard.press('End')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
  await expect(items).toHaveCount(1)
  await page.locator('.act-chosen').getByRole('button').first().click()
  await expect(items).toHaveCount(2)
})

test('C4: Escape while dragging lets go: nothing is chosen, however the pointer goes on', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  const box = await page.locator('.act-timeline').boundingBox()
  if (!box) throw new Error('no timeline')
  await page.locator('.act-timeline').focus()
  await page.mouse.move(box.x + 100, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + 200, box.y + 60, { steps: 5 })
  await expect(page.locator('.act-chosen')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.act-chosen')).toHaveCount(0)
  await page.mouse.move(box.x + 300, box.y + 60, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('.act-chosen')).toHaveCount(0)
  await expect(page).toHaveURL(/\/activity$/)
})

test('the ends keep their places while the day goes on, and sort themselves at the next choice', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  const read = (o: Parameters<typeof s.emit>[2] = {}) =>
    s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' }, ...o })
  await read({ at: ago(50) })
  await read({ at: ago(49) })
  await read({ at: ago(48), who: ANA, client: 'codex' })
  await page.goto(A)
  await live(page)
  const names = page.locator('.at-who .act-end .name')
  await expect(names).toHaveText(['Eric', 'Ana'])
  for (let i = 0; i < 3; i++) await read({ who: ANA, client: 'codex' })
  await expect(who(page, /^Ana Codex 4/)).toBeVisible()
  await expect(names).toHaveText(['Eric', 'Ana'])
  await kind(page, /^Reads/).click()
  await expect(names).toHaveText(['Ana', 'Eric'])
})

test('the list says it when the drawing counts more in an area than its lines can say', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.emit('growth', 'search', { at: ago(50), query: 'plans' })
  // A change by a proposal says what it was about, not where.
  await s.emit('growth', 'wiki.changed', { at: ago(49), target: { id: 'prp_1', label: 'New prices' } })
  await page.goto(A)
  await live(page)
  await expect(feed(page).getByRole('listitem')).toHaveCount(2)
  const note = page.getByText('The drawing counts 1 more here: its line does not say the area.')
  await expect(note).toHaveCount(0)
  await where(page, /^Several areas at once 2/).click()
  await expect(feed(page).getByRole('listitem')).toHaveCount(1)
  await expect(note).toBeVisible()
  // With no line at all, too.
  await kind(page, /^Changes to the wiki/).click()
  await expect(note).toBeVisible()
})

test('C5: a program that copies the wiki is one line that says how many pages, and opens', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  for (let i = 0; i < 18; i++)
    await s.emit('growth', 'read', {
      at: ago(15 * 60 - i * 0.2),
      client: 'curl/8.7.1',
      target: { id: 'pg_1', label: `${i ? 80 : 70} pages` },
    })
  await page.goto(A)
  await live(page)
  const items = feed(page).getByRole('listitem')
  await expect(items).toHaveCount(1)
  await expect(items.first()).toContainText('Eric with an API client copied 1,430 pages in 18 goes')
  await expect(page.locator('main')).not.toContainText('read the page')
  await expect(where(page, /^Several areas at once 18 ?: 18 reads$/)).toBeVisible()
  await page.getByRole('button', { name: 'See all 18' }).click()
  await expect(items).toHaveCount(19)
  await expect(items.nth(1)).toContainText('copied 80 pages')
  // It stays open when it grows, or anything else happens.
  await s.emit('growth', 'entry.saved', { target: { id: 'ent_9', label: 'Something else' } })
  await expect(items).toHaveCount(20)
  await page.getByRole('button', { name: 'Hide them' }).click()
  await expect(items).toHaveCount(2)
  await page.evaluate(() => localStorage.setItem('rscb.locale', 'es'))
  await page.reload()
  await expect(page.getByText('copió 1.430 páginas en 18 veces')).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/\d pages/)
})

test('C2 as shown: a member sees nobody else’s searches or reads in the drawing, and is told so', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'member')
  await s.emit('growth', 'search', { query: 'eric-looks' })
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await s.emit('growth', 'search', { who: ANA, client: 'codex', query: 'ana-looks' })
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Searches/)).toHaveText(/1$/)
  await expect(kind(page, /^Reads/)).toHaveText(/0$/)
  await expect(page.locator('.act-flow')).not.toContainText('Eric')
  await expect(page.locator('.act-flow')).not.toContainText('Pricing')
  await expect(page.getByText('Searches and reads count only yours.')).toBeVisible()
  // Nothing moves for her when he looks again.
  await s.emit('growth', 'search', { query: 'eric-again' })
  await page.waitForTimeout(1_500)
  await expect(kind(page, /^Searches/)).toHaveText(/1$/)
  await expect(page.locator('.act-now-line')).toHaveText('1 agent working · 1 lookup in the last 5 minutes')
})

test('paused, the drawing holds too; resumed, it catches up', async ({ page, context, baseURL }) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  await page.getByRole('button', { name: 'Pause' }).click()
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await expect(page.getByRole('button', { name: 'Resume (1 new)' })).toBeVisible()
  await page.waitForTimeout(1_500)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  await page.getByRole('button', { name: 'Resume (1 new)' }).click()
  await expect(kind(page, /^Reads/)).toHaveText(/3$/, { timeout: 2_000 })
})

test('nothing in 24 hours: it says so and shows the last day there was something', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'gone')
  await page.goto(A)
  await expect(page.getByText('Nothing has happened in the last 24 hours.')).toBeVisible()
  await expect(page.locator('.act-now-line')).toHaveText(/Quiet for [56] days/)
  await expect(page.getByRole('heading', { name: /^The last day with activity: / })).toBeVisible()
  await expect(who(page, /^Eric Claude Code /)).toBeVisible()
  await expect(page.locator('.act-now-word')).toHaveCount(0)
  // Something happens: the page is of now again.
  await s.emit('growth', 'entry.saved', { target: { id: 'ent_1', label: 'Back at work' } })
  await expect(page.getByRole('heading', { name: 'The last 24 hours' })).toBeVisible({ timeout: 3_000 })
  await expect(feed(page)).toContainText('Back at work')
})

test('no false zero: while it loads and when it fails there is no number, and it can be asked again', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in', { pulse: 'error', sessions: 'empty' })
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(page.locator('.act-page').getByRole('alert')).toBeVisible()
  await expect(page.locator('.act-kinds')).toHaveCount(0)
  await expect(page.locator('.act-now-line')).toHaveText('')
  // The list stands on its own.
  await expect(feed(page).getByRole('listitem')).not.toHaveCount(0)
  await s.state('pulse', 'normal')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  // Failing later keeps what there was, and says from when.
  await s.state('pulse', 'error')
  await s.emit('growth', 'entry.saved')
  await expect(page.getByText(/It could not be refreshed: this is how it was at \d\d:\d\d/)).toBeVisible()
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
})

test('the drawing is walked with the keyboard, has a table, and never talks over a screen reader', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await who(page, /^Eric/).focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(page.locator('.act-tip')).toContainText('Eric · Claude Code')
  await page.keyboard.press('Enter')
  await expect(who(page, /^Eric/)).toBeFocused()
  await expect(who(page, /^Eric/)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Who touches what: as a table' }).click()
  const table = page.locator('.act-flow').getByRole('table')
  await expect(table.getByRole('row', { name: /Eric · Claude Code → Journal/ })).toBeVisible()
  // What arrives by itself is in no live region.
  const spoken = await page.evaluate(() =>
    ['.act-list', '.act-now-line', '.act-kinds', '.act-stage', '.act-flow'].filter((q) =>
      document.querySelector(q)?.closest('[aria-live], [role="status"], [role="alert"], [role="log"]'),
    ),
  )
  expect(spoken).toEqual([])
})

test('on a phone the drawing is bars that choose the same, and nothing scrolls sideways', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'much')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(A)
  await live(page)
  await expect(page.locator('.act-river')).toHaveCount(0)
  await noSideScroll(page)
  const areas = page.getByRole('region', { name: 'Where', exact: true })
  await areas.getByRole('button', { name: /^Pricing/ }).click()
  await expect(page).toHaveURL(/area=pricing/)
  await noSideScroll(page)
})

for (const theme of ['dark', 'light', 'contrast'])
  for (const size of ['much', 'little', 'gone'] as const)
    test(`C7: axe finds nothing: ${theme}, ${size}`, async ({ page, context, baseURL }) => {
      const s = await scenario(context, baseURL as string, 'signed-in')
      await s.day('growth', size)
      await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
      await page.goto(`${A}${size === 'much' ? '?who=acc_eric.claude-code' : ''}`)
      await expect(page.locator('.act-ribbon').first()).toBeVisible()
      await live(page)
      const r = await new AxeBuilder({ page }).analyze()
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([])
    })
