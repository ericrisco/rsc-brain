// The living brain of the doors while it moves (spec rsc-login-3d): it moves and the pause stops it (C3), a
// password leaves no trace on it, its graphics are given back (one scene for all the doors), and no accessibility
// fault with its button there (C7). These need a graphics card: without one the scene is a still picture on
// purpose (door-scene.spec.ts), so on such a machine they are skipped and say so.
import { appendFileSync, mkdirSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, PASSWORD, scenario, test } from './fixture.ts'

test.use({
  channel: 'chromium',
  launchOptions: {
    args: [
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
    ],
  },
})

const canvas = (page: Page) => page.locator('canvas.door-canvas')
const stage = (page: Page) => page.locator('.door-stage')
const box = async (page: Page) => (await stage(page).boundingBox()) ?? { width: 0, height: 0 }
const pause = (page: Page) => page.getByRole('button', { name: 'Stop the animation' })

async function signIn(page: Page) {
  await page.getByLabel('Email').fill('eric@example.test')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your brains' })).toBeVisible()
}

// The scene has come and its appearing has ended.
async function settled(page: Page) {
  await expect(canvas(page)).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(() => canvas(page).evaluate((c) => c.getAnimations().every((a) => a.playState === 'finished')))
    .toBe(true)
}

// Counts what the scene draws, from before the page's own scripts: how many bodies since it was asked.
async function countDraws(page: Page): Promise<(ms?: number) => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { drawn: number }
    w.drawn = 0
    const draw = WebGL2RenderingContext.prototype.drawElements
    WebGL2RenderingContext.prototype.drawElements = function (this: WebGL2RenderingContext, ...a) {
      w.drawn++
      return draw.apply(this, a)
    }
  })
  const count = () => page.evaluate(() => (window as unknown as { drawn: number }).drawn)
  return async (ms = 700) => {
    const before = await count()
    await page.waitForTimeout(ms)
    return (await count()) - before
  }
}

// How light the picture is (0 to 255), as shown: at its corner, which is ground, and how much it varies.
async function light(page: Page): Promise<{ ground: number; spread: number }> {
  const shot = (await canvas(page).screenshot()).toString('base64')
  return page.evaluate(async (data) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const g = c.getContext('2d') as CanvasRenderingContext2D
    g.drawImage(img, 0, 0)
    const at = (x: number, y: number) => {
      const [r = 0, gr = 0, b = 0] = g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data
      return (r + gr + b) / 3
    }
    // Across the middle, where the brain is.
    const row = Array.from({ length: 60 }, (_, i) => at((img.width * (i + 0.5)) / 60, img.height * 0.45))
    return { ground: at(4, img.height / 2), spread: Math.max(...row) - Math.min(...row) }
  }, shot)
}

// Said once by each worker, loudly: a run where nothing that moves was looked at must not pass for one where it was.
let told = false
test.beforeEach(async ({ page }) => {
  const card = await page.evaluate(
    () =>
      document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true }) !== null,
  )
  if (!card && !told) {
    told = true
    // For the last lines of scripts/verify.sh, which nobody can miss.
    mkdirSync(new URL('../../test-results/', import.meta.url), { recursive: true })
    appendFileSync(
      new URL('../../test-results/not-run.txt', import.meta.url),
      'the moving brain of the doors (test/browser/door-motion.spec.ts): no graphics card here\n',
    )
    process.stderr.write(
      `\n${'!'.repeat(100)}\n!! NOT RUN: door-motion.spec.ts needs a graphics card and this browser has none.\n!! The moving brain of the doors (motion, pause, lost graphics, hidden tab) has NOT been checked here.\n${'!'.repeat(100)}\n\n`,
    )
  }
  test.skip(!card, 'NOT RUN: no graphics card here, the moving brain has not been checked')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
})

test('C3: it moves; the pause stops it, and is remembered', async ({ page, context, baseURL }) => {
  test.setTimeout(90_000)
  await scenario(context, baseURL as string, 'signed-out')
  await page.goto('/sign-in')
  await settled(page)
  const first = await stage(page).screenshot()
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(first)).toBe(false)

  await pause(page).click()
  const play = page.getByRole('button', { name: 'Play the animation' })
  await expect(play).toBeVisible()
  await page.mouse.move(700, 300)
  const still = await stage(page).screenshot()
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(still)).toBe(true)

  await page.reload()
  await settled(page)
  await expect(play).toBeVisible()
  const again = await stage(page).screenshot()
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(again)).toBe(true)
  await play.click()
  await expect(pause(page)).toBeVisible()
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(again)).toBe(false)
})

test('C3: with less motion the same scene stands still, whatever the person does', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/sign-in')
  await settled(page)
  // Drawn with the graphics card, once.
  await expect(canvas(page)).toHaveAttribute('data-tier', '0')
  await expect(pause(page)).toHaveCount(0)
  const first = await stage(page).screenshot()
  await page.mouse.move(400, 400)
  await page.getByLabel('Email').fill('eric@example.test')
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(first)).toBe(true)
})

test('the email may start a wave; a password never does, not even shown as text', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.goto('/sign-in')
  await settled(page)
  await expect(pause(page)).toBeVisible()
  const sparks = () => canvas(page).evaluate((c) => Number(c.dataset.sparks ?? 0))
  await page.getByLabel('Password').pressSequentially('secret words')
  await page.getByRole('button', { name: 'Show' }).click()
  await page.getByLabel('Password').pressSequentially('more of them')
  expect(await sparks()).toBe(0)
  await page.getByLabel('Email').pressSequentially('eric')
  expect(await sparks()).toBeGreaterThan(0)
})

test('one scene serves every door, and its graphics are given back on leaving', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.addInitScript(() => {
    const w = window as unknown as { made: WebGL2RenderingContext[] }
    w.made = []
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: unknown[]) {
      const c = (get as (...x: unknown[]) => unknown).apply(this, a)
      if (a[0] === 'webgl2' && c) w.made.push(c as WebGL2RenderingContext)
      return c
    } as typeof get
  })
  await page.goto('/sign-in')
  await settled(page)
  const lost = () =>
    page.evaluate(() =>
      (window as unknown as { made: WebGL2RenderingContext[] }).made.map((c) => c.isContextLost()),
    )
  await page.getByRole('link', { name: 'Forgot your password?' }).click()
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
  await page.waitForTimeout(700)
  await expect(canvas(page)).toBeVisible()
  expect(await lost()).toEqual([false])
  await page.getByRole('link', { name: 'Back to sign in' }).click()
  await signIn(page)
  await expect(canvas(page)).toHaveCount(0)
  await expect.poll(lost).toEqual([true])
})

test('when its graphics go away, the still picture takes its place, with no button and no complaint', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const said: string[] = []
  page.on('pageerror', (e) => said.push(e.message))
  page.on('console', (m) => {
    if (!/status of 401|context lost/i.test(m.text())) said.push(m.text())
  })
  await page.goto('/sign-in')
  await settled(page)
  await expect(pause(page)).toBeVisible()
  await page.evaluate(() => {
    const c = document.querySelector('canvas.door-canvas') as HTMLCanvasElement
    const lose = c.getContext('webgl2')?.getExtension('WEBGL_lose_context')
    // What is on the page the moment after: never the dead canvas, which the browser shows white.
    c.addEventListener('webglcontextlost', () =>
      queueMicrotask(() => {
        document.documentElement.dataset.dead = String(c.isConnected)
      }),
    )
    lose?.loseContext()
    // The browser gives them back later: the scene does not ask for them.
    setTimeout(() => lose?.restoreContext(), 300)
  })
  await expect(pause(page)).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-dead', 'false')
  await expect(page.locator('canvas.door-canvas[data-paints="1"]')).toBeVisible()
  await expect(canvas(page)).toHaveCount(1)
  await page.waitForTimeout(1000)
  const still = await stage(page).screenshot()
  await page.mouse.move(400, 400)
  await page.waitForTimeout(700)
  expect((await stage(page).screenshot()).equals(still)).toBe(true)
  // «restoreContext» on a context nobody asked back is refused by the browser itself: that is this test's doing.
  expect(said.filter((m) => !/restoreContext/.test(m))).toEqual([])
  await signIn(page)
  await expect(canvas(page)).toHaveCount(0)
})

test('it draws nothing while its tab is hidden, and goes on when it is seen again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const during = await countDraws(page)
  await page.goto('/sign-in')
  await settled(page)
  const hide = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  expect(await during()).toBeGreaterThan(5)
  await hide(true)
  await page.waitForTimeout(100)
  expect(await during()).toBe(0)
  await hide(false)
  expect(await during()).toBeGreaterThan(5)
})

test('a scene too slow even at its simplest ends as a still picture, with no button', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const during = await countDraws(page)
  // Each frame says it comes 700 ms after the one before.
  await page.addInitScript(() => {
    const ask = window.requestAnimationFrame.bind(window)
    let late = 0
    window.requestAnimationFrame = (f) =>
      ask((t) => {
        late += 700
        f(t + late)
      })
  })
  await page.goto('/sign-in')
  await settled(page)
  // It went down to the simplest first.
  await expect(canvas(page)).toHaveAttribute('data-tier', '3')
  await expect(pause(page)).toHaveCount(0)
  expect(await during()).toBe(0)
  expect((await light(page)).spread).toBeGreaterThan(30)
  await signIn(page)
})

test('the moving scene follows a change of mode, and goes on moving', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-out')
  const during = await countDraws(page)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  await page.goto('/sign-in')
  await settled(page)
  expect((await light(page)).ground).toBeGreaterThan(190)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await expect.poll(async () => (await light(page)).ground).toBeLessThan(60)
  expect(await during()).toBeGreaterThan(5)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  await expect.poll(async () => (await light(page)).ground).toBeGreaterThan(190)
})

test('while paused it follows a change of size and of mode, and stays paused', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const during = await countDraws(page)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  await page.goto('/sign-in')
  await settled(page)
  await pause(page).click()
  await expect(page.getByRole('button', { name: 'Play the animation' })).toBeVisible()
  // The picture has as many points as its place, not the old ones stretched.
  const fits = () =>
    canvas(page).evaluate((c) => {
      const k = c as HTMLCanvasElement
      return Math.abs(k.width - k.clientWidth) <= 1 && Math.abs(k.height - k.clientHeight) <= 1
    })
  expect(await fits()).toBe(true)
  for (const size of [
    { width: 1100, height: 700 },
    { width: 1500, height: 820 },
  ]) {
    const before = (await box(page)).width
    await page.setViewportSize(size)
    await expect.poll(async () => (await box(page)).width).not.toBe(before)
    await expect.poll(fits).toBe(true)
    expect((await light(page)).spread).toBeGreaterThan(30)
  }
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  await expect.poll(async () => (await light(page)).ground).toBeLessThan(60)
  expect(await during()).toBe(0)
})

test('asking the system for less motion while the page is open stops it at once, and it can go on after', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const during = await countDraws(page)
  await page.goto('/sign-in')
  await settled(page)
  expect(await during()).toBeGreaterThan(5)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(pause(page)).toHaveCount(0)
  expect(await during()).toBe(0)
  await expect(canvas(page)).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(pause(page)).toBeVisible()
  expect(await during()).toBeGreaterThan(5)
})

for (const theme of ['light', 'dark', 'contrast'])
  test(`C7: no accessibility fault while it moves, with its button, ${theme}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    // With motion, so the button that stops it is looked at too.
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/sign-in')
    await settled(page)
    await expect(pause(page)).toBeVisible()
    const r = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual(
      [],
    )
    await expect(page.locator('.door-scene')).toHaveAttribute('aria-hidden', 'true')
  })
