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

test.describe('on a dense screen', () => {
  test.use({ deviceScaleFactor: 2 })

  test('after the browser loses what was painted, the lights run at their scale again', async ({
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
    const scale = () =>
      page.locator('.act-sky').evaluate((c) => {
        const m = (c as HTMLCanvasElement).getContext('2d')?.getTransform()
        return [m?.a, m?.d]
      })
    const run = async () => {
      await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
      await expect.poll(() => lights(page), { timeout: 2_000, intervals: [50] }).toBeGreaterThan(20)
      expect(await scale()).toEqual([2, 2])
      await expect.poll(() => lights(page), { timeout: 4_000 }).toBe(0)
    }
    await run()
    // As the browser gives the canvas back: blank, with nothing of what was set on it.
    await page.locator('.act-sky').evaluate((c) => {
      ;(c as HTMLCanvasElement).getContext('2d')?.reset()
      c.dispatchEvent(new Event('contextrestored'))
    })
    expect(await scale()).toEqual([1, 1])
    await run()
  })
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

// The answers of the server as if `minutes` had passed: the day it covers moves on.
const later = async (page: Page, minutes: number) =>
  page.route('**/v1/brains/growth/pulse', async (route) => {
    const r = await route.fetch()
    const p = await r.json()
    const on = (at: string) => new Date(Date.parse(at) + minutes * 60_000).toISOString()
    const gone = minutes / 15
    await route.fulfill({
      response: r,
      json: {
        ...p,
        since: on(p.since),
        until: on(p.until),
        cells: p.cells
          .filter((c: number[]) => (c[0] ?? 0) >= gone)
          .map((c: number[]) => [(c[0] ?? 0) - gone, ...c.slice(1)]),
      },
    })
  })
const grid = async (page: Page) => {
  const box = await page.locator('.act-timeline').boundingBox()
  if (!box) throw new Error('no timeline')
  return { y: box.y + 60, at: (part: number) => box.x + 24 + (box.width - 24) * part, box }
}
const stretchOf = (page: Page) => {
  const q = new URL(page.url()).searchParams
  return [Date.parse(q.get('from') ?? ''), Date.parse(q.get('to') ?? '')] as const
}
const HOUR = 3_600_000

test('losing access takes the drawing away with the list; opened again, it is asked anew', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(who(page, /^Eric/)).toBeVisible()
  await s.close('growth', 'role_changed', 'Your role in this brain changed, or you left it.')
  await expect(page.getByText('Your role in this brain changed')).toBeVisible()
  for (const part of [
    '.act-day',
    '.act-flow',
    '.act-kinds',
    '.act-sessions',
    '.act-feed',
    '.act-now-line strong',
  ])
    await expect(page.locator(part)).toHaveCount(0)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await expect(who(page, /^Eric/)).toBeVisible()
  await expect(feed(page).getByRole('listitem')).toHaveCount(4)
})

test('the list and the drawing cover the same day, and what leaves it leaves both, in an open tab', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  const quarter = 15 * 60_000
  const since = Math.floor(Date.now() / quarter) * quarter + quarter - 24 * HOUR
  const at = (ms: number) => new Date(since + ms).toISOString()
  await s.emit('growth', 'entry.saved', { at: at(-1_000), target: { id: 'ent_0', label: 'The day before' } })
  await s.emit('growth', 'entry.saved', { at: at(1_000), target: { id: 'ent_1', label: 'At its start' } })
  await s.emit('growth', 'entry.saved', { at: ago(60), target: { id: 'ent_2', label: 'Of late' } })
  await page.goto(A)
  await live(page)
  const items = feed(page).getByRole('listitem')
  await expect(items).toHaveText([/Of late/, /At its start/])
  await expect(kind(page, /^Written/)).toHaveText(/2$/)
  await later(page, 15)
  await s.emit('growth', 'entry.saved', { target: { id: 'ent_3', label: 'Now' } })
  await expect(items).toHaveText([/Now/, /Of late/])
  await expect(kind(page, /^Written/)).toHaveText(/2$/)
})

test('«only sessions and proposals moved» is said when it is so, and not otherwise', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.emit('growth', 'proposal.submitted', { at: ago(30), target: { id: 'prp_1', label: 'Prices' } })
  await page.goto(A)
  await live(page)
  await expect(page.getByText('only sessions and proposals moved')).toBeVisible()
  await s.emit('growth', 'brain.exported', { target: { id: '', label: 'docs' } })
  await expect(feed(page).getByRole('listitem')).toHaveCount(2)
  await expect(page.getByText('only sessions and proposals moved')).toHaveCount(0)
  await expect(page.getByText('has nothing to draw')).toBeVisible()
})

test('an opened burst stays open, and the keyboard on it, while it grows past its hour', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  for (let m = 59; m > 0; m -= 8)
    await s.emit('growth', 'read', { at: ago(m), target: { id: `pg_${m}`, label: `pricing/p${m}` } })
  await page.goto(A)
  await live(page)
  await page.getByRole('button', { name: 'See all 8' }).click()
  const hide = page.getByRole('button', { name: 'Hide them' })
  await expect(hide).toBeFocused()
  // Two minutes on, by the clock of what arrives.
  await s.emit('growth', 'read', {
    at: new Date(Date.now() + 2 * 60_000).toISOString(),
    target: { id: 'pg_n', label: 'pricing/new' },
  })
  await expect(feed(page)).toContainText('pricing/new')
  await expect(hide).toBeVisible()
  await expect(hide).toBeFocused()
})

test('C4: held, the pointer may leave the day and the window: the stretch goes on, and ends where it is let go', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toBeVisible()
  const g = await grid(page)
  await page.mouse.move(g.at(0.5), g.y)
  await page.mouse.down()
  await page.mouse.move(g.at(0.6), g.y, { steps: 3 })
  // Over the list of the drawing below, and out at the right.
  await page.mouse.move(g.at(0.9), g.y + 400, { steps: 3 })
  await page.mouse.move(1_600, g.y + 400, { steps: 3 })
  await page.mouse.up()
  await expect(page).toHaveURL(/from=.*to=/)
  const [from, to] = stretchOf(page)
  expect(to - from).toBeGreaterThan(11 * HOUR)
  // Let go: the pointer chooses nothing more.
  await page.mouse.move(g.at(0.2), g.y)
  expect(stretchOf(page)).toEqual([from, to])
})

test('C4: a click takes the hour around it; an edge is dragged and the other one stays; Back undoes each', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'much')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toBeVisible()
  const g = await grid(page)
  await page.mouse.click(g.at(0.5), g.y)
  await expect(page).toHaveURL(/from=.*to=/)
  const [from, to] = stretchOf(page)
  expect([to - from, from % HOUR]).toEqual([HOUR, 0])
  const frame = await page.locator('.act-frame').boundingBox()
  if (!frame) throw new Error('no frame')
  // The left edge, to the left.
  await page.mouse.move(frame.x + 1, g.y)
  await page.mouse.down()
  await page.mouse.move(frame.x - 200, g.y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => stretchOf(page)[0]).toBeLessThan(from - 3 * HOUR)
  expect(stretchOf(page)[1]).toBe(to)
  await who(page, /^Eric/).click()
  await expect(page).toHaveURL(/who=/)
  const scrolled = await page.evaluate(() => document.querySelector('main')?.scrollTop)
  // Each choice, one step.
  await page.goBack()
  await expect(page).not.toHaveURL(/who=/)
  await expect(who(page, /^Eric/)).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(() => document.querySelector('main')?.scrollTop)).toBe(scrolled)
  await page.goBack()
  await expect.poll(() => stretchOf(page)).toEqual([from, to])
  await page.goBack()
  await expect(page).toHaveURL(/\/activity$/)
  await expect(page.locator('.act-chosen')).toHaveCount(0)
  await page.goForward()
  await expect(page.locator('.act-chosen')).toBeVisible()
})

test('a stretch being dragged keeps its hours when the day moves on under it', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Written/)).toHaveText(/1$/)
  const g = await grid(page)
  await page.mouse.move(g.at(0.5), g.y)
  await page.mouse.down()
  await page.mouse.move(g.at(0.7), g.y, { steps: 4 })
  const hours = (await page.locator('.act-chip').textContent()) ?? ''
  await later(page, 60)
  await s.emit('growth', 'entry.saved', { target: { id: 'ent_9', label: 'Meanwhile' } })
  await expect(kind(page, /^Written/)).toHaveText(/0$/)
  await expect.poll(async () => (await page.locator('.tick').allInnerTexts()).length).toBeGreaterThan(5)
  await page.waitForTimeout(1_500)
  await expect(page.locator('.act-chip')).toHaveText(hours)
  await page.mouse.up()
  await expect(page.locator('.act-chip')).toHaveText(hours)
})

test('with nothing new it asks again every 30 seconds, and as soon as the connection is back', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  let asked = 0
  page.on('request', (r) => {
    if (/\/pulse(\?|$)/.test(r.url())) asked += 1
  })
  await page.clock.install()
  await page.goto(A)
  await live(page)
  await page.clock.runFor(5_000)
  await expect(kind(page, /^Reads/)).toBeVisible()
  let was = asked
  await page.clock.runFor(20_000)
  expect(asked).toBe(was)
  await page.clock.runFor(12_000)
  await expect.poll(() => asked).toBe(was + 1)
  was = asked
  await s.streams(true)
  await expect(page.locator('.live-state')).toHaveText('Reconnecting…')
  await s.streams(false)
  await page.clock.runFor(3_000)
  await live(page)
  await expect.poll(() => asked).toBe(was + 1)
})

test('left half way, the lights stop: nothing goes on being drawn', async ({ page, context, baseURL }) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'much')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    const w = window as unknown as { drawn: number }
    w.drawn = 0
    const clear = CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect = function (...a) {
      if ((this.canvas as HTMLCanvasElement).classList.contains('act-sky')) w.drawn += 1
      return clear.apply(this, a)
    }
  })
  const drawn = () => page.evaluate(() => (window as unknown as { drawn: number }).drawn)
  await page.goto(A)
  await live(page)
  await expect(page.locator('.act-ribbon').first()).toBeVisible()
  await page.waitForTimeout(600)
  await Promise.all(
    ['pricing', 'audience', 'intros', 'legal', 'competitors', 'onboarding'].flatMap((a) =>
      ['Eric', 'Ana'].map((n) =>
        s.emit('growth', 'read', {
          target: { id: 'pg_1', label: `${a}/x` },
          ...(n === 'Ana' ? { who: ANA, client: 'codex' } : {}),
        }),
      ),
    ),
  )
  await expect.poll(drawn, { intervals: [20] }).toBeGreaterThan(2)
  await page.evaluate(() => document.querySelector<HTMLElement>('nav a[href$="/journal"]')?.click())
  await expect(page.locator('.act-sky')).toHaveCount(0)
  const n = await drawn()
  await page.waitForTimeout(300)
  expect(await drawn()).toBe(n)
})

test('paused is paused: an import and the sessions wait too; and nothing is read out by itself', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(A)
  await live(page)
  await expect(kind(page, /^Reads/)).toHaveText(/2$/)
  // What the keyboard asked for is said once, and not again when its numbers change.
  await page.locator('.act-timeline').focus()
  await page.keyboard.press('End')
  const said = page.locator('.act-day').getByRole('status')
  await expect(said).toContainText('0 events')
  const words = await said.textContent()
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await expect(kind(page, /^Reads/)).toHaveText(/3$/)
  expect(await said.textContent()).toBe(words)
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.locator('.act-sessions')).toBeVisible()
  await s.state('sessions', 'empty')
  const again = page.waitForResponse(/\/pulse$/)
  await s.emit('growth', 'read', { target: { id: 'pg_1', label: 'pricing/plans' } })
  await s.emit('growth', 'brain.imported', { target: { id: '', label: 'docs' } })
  await again
  await page.waitForTimeout(500)
  await expect(kind(page, /^Reads/)).toHaveText(/3$/)
  await expect(page.locator('.act-sessions')).toBeVisible()
  await page.getByRole('button', { name: /^Resume/ }).click()
  await expect(kind(page, /^Reads/)).toHaveText(/4$/)
  await expect(page.locator('.act-sessions')).toHaveCount(0)
})

test('someone who is not in this day is said in words, never by an id', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  await s.day('growth', 'little')
  await page.goto(`${A}?who=acc_zzz.codex&area=~gone&kind=xyz`)
  await live(page)
  await expect(page.locator('.act-chip')).toHaveText([
    'Someone with nothing in this day',
    'Pages no longer there',
    'Another kind',
  ])
})

test('what has no room in the drawing is found in its list, and drawn once chosen', async ({
  page,
  context,
  baseURL,
}) => {
  const s = await scenario(context, baseURL as string, 'signed-in')
  for (let i = 1; i <= 60; i++)
    await s.emit('growth', 'read', { at: ago(60), target: { id: `pg_${i}`, label: `llei-${i}/art-1` } })
  await s.emit('growth', 'read', { at: ago(60), target: { id: 'pg_p', label: 'pricing/plans' } })
  for (let i = 1; i <= 9; i++)
    await s.emit('growth', 'read', {
      at: ago(50),
      who: { id: `acc_${i}`, name: `Person ${i}` },
      client: 'web',
      target: { id: 'pg_1', label: 'llei-1/art-1' },
    })
  await page.goto(A)
  await live(page)
  const more = where(page, /more areas/)
  await expect(more).toBeVisible()
  await more.click()
  const dialog = page.getByRole('dialog', { name: 'Every area something was done in' })
  await expect(dialog.getByRole('searchbox')).toBeFocused()
  await expect(dialog.getByRole('listitem')).toHaveCount(61)
  await dialog.getByRole('searchbox').fill('llei-59')
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  await dialog.getByRole('searchbox').fill('nothing like it')
  await expect(dialog.getByText('None like that.')).toBeVisible()
  await dialog.getByRole('searchbox').fill('llei-59')
  await dialog.getByRole('button', { name: /^llei-59/ }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/area=llei-59/)
  await expect(where(page, /^llei-59 1/)).toHaveAttribute('aria-pressed', 'true')
  await expect(feed(page).getByRole('listitem')).toHaveCount(1)
  // The same after a reload; and one of the people, from theirs.
  await page.reload()
  await expect(where(page, /^llei-59 1/)).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await expect(page.locator('.act-chosen')).toHaveCount(0)
  await who(page, /more/).click()
  const people = page.getByRole('dialog', { name: 'Everyone in this day' })
  await people.getByRole('searchbox').fill('person 9')
  await people.getByRole('button', { name: /^Person 9/ }).click()
  await expect(who(page, /^Person 9/)).toHaveAttribute('aria-pressed', 'true')
  const r = await new AxeBuilder({ page }).analyze()
  expect(r.violations.map((v) => v.id)).toEqual([])
  await who(page, /more/).click()
  const open = await new AxeBuilder({ page }).analyze()
  expect(open.violations.map((v) => v.id)).toEqual([])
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
