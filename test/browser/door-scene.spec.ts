// The doors with the living brain (spec rsc-login-3d), still: the form at the right (below on a phone) and the
// scene filling its side (C1); with less motion nothing moves (C3); without it the form works
// just the same (C4); the form never moves (C5); its files are asked for on these screens only (C6); no
// accessibility fault with the scene there (C7). What moves is in door-motion.spec.ts, on a graphics card.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, PASSWORD, scenario, test } from './fixture.ts'

const canvas = (page: Page) => page.locator('canvas.door-canvas')
const stage = (page: Page) => page.locator('.door-stage')
const pause = (page: Page) => page.getByRole('button', { name: 'Stop the animation' })

async function signIn(page: Page) {
  await page.getByLabel('Email').fill('eric@example.test')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your brains' })).toBeVisible()
}

// What the browser says went wrong, but for the answer 401 of «who is signed in»: that is how the web asks.
function faults(page: Page): string[] {
  const out: string[] = []
  page.on('pageerror', (e) => out.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 401/.test(m.text())) out.push(m.text())
  })
  return out
}

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).boundingBox()
  if (!b) throw new Error(`${selector} is not there`)
  return b
}

// The scene has come and its appearing has ended.
async function settled(page: Page) {
  await expect(canvas(page)).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(() => canvas(page).evaluate((c) => c.getAnimations().every((a) => a.playState === 'finished')))
    .toBe(true)
}

for (const theme of ['light', 'dark'])
  for (const [width, height] of [
    [2560, 1300],
    [1440, 900],
    [390, 844],
  ] as const)
    test(`C1: ${theme} at ${width}x${height}, the scene fills its side and the form is whole on the first screen`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-out')
      await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
      await page.setViewportSize({ width, height })
      await page.goto('/sign-in')
      await settled(page)
      const s = await box(page, '.door-stage')
      const c = await box(page, 'canvas.door-canvas')
      const f = await box(page, '.door-card')
      expect([s.x, s.y]).toEqual([0, 0])
      for (const k of ['width', 'height'] as const) expect(Math.abs(c[k] - s[k])).toBeLessThan(1)
      expect(f.y + f.height).toBeLessThanOrEqual(height)
      expect(f.width).toBeLessThanOrEqual(400)
      const wide = width > 900
      // Beside it on a desktop, under it on a phone.
      expect(wide ? f.x - s.width : f.y - s.height).toBeGreaterThanOrEqual(0)
      expect(wide ? s.height : s.width).toBe(wide ? height : width)
      expect(s.width / width).toBeGreaterThan(0.58)
      // What a wide screen has to spare belongs to the scene.
      expect(width - s.width).toBeLessThanOrEqual(600)
    })

test('C3: with less motion, one still picture, no button to stop it, and nothing moves it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.goto('/sign-in')
  await settled(page)
  await expect(pause(page)).toHaveCount(0)
  const first = await stage(page).screenshot()
  await page.mouse.move(400, 400)
  await page.getByLabel('Email').fill('eric@example.test')
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(first)).toBe(true)
})

// This browser draws without a graphics card, as some offices' computers do: moving, the scene would take the
// machine for itself.
test('C4: without a graphics card it is one still picture, and the form answers at once', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const bad = faults(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/sign-in')
  await settled(page)
  await expect(pause(page)).toHaveCount(0)
  const first = await stage(page).screenshot()
  await page.waitForTimeout(1000)
  expect((await stage(page).screenshot()).equals(first)).toBe(true)
  await signIn(page)
  expect(bad).toEqual([])
})

test('C4: without WebGL there is a still brain, no error, and the person signs in', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const bad = faults(page)
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: unknown[]) {
      return a[0] === 'webgl2' ? null : (get as (...x: unknown[]) => unknown).apply(this, a)
    } as typeof get
  })
  await page.goto('/sign-in')
  await settled(page)
  await expect(pause(page)).toHaveCount(0)
  // Points well darker than the light ground: a brain, not a bare glow.
  const drawn = await canvas(page).evaluate((c) => {
    const k = c as HTMLCanvasElement
    const d = k.getContext('2d')?.getImageData(0, 0, k.width, k.height).data ?? []
    let n = 0
    for (let i = 0; i < d.length; i += 4) if ((d[i] as number) < 170) n++
    return n / (d.length / 4)
  })
  expect(drawn).toBeGreaterThan(0.03)
  await signIn(page)
  expect(bad).toEqual([])
})

for (const what of ['scene', 'brain', 'prepare'])
  test(`C4: with the file «${what}» of the scene blocked, the person signs in`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-out')
    const bad = faults(page)
    let asked = 0
    await page.route(`**/assets/${what}-*`, (r) => {
      asked++
      return r.abort()
    })
    await page.goto('/sign-in')
    await expect.poll(() => asked).toBe(1)
    await expect(canvas(page)).toHaveCount(0)
    // The place keeps its size and its tinted ground: never a hole.
    expect((await box(page, '.door-scene')).height).toBe(900)
    const ground = (s: string) => page.locator(s).evaluate((e) => getComputedStyle(e).backgroundColor)
    expect(await ground('.door-scene')).not.toBe(await ground('.door'))
    await signIn(page)
    // The browser itself writes down the file this test refused; the web adds nothing.
    expect(bad.filter((m) => !/net::ERR_FAILED/.test(m))).toEqual([])
  })

test('C5: the form is used before the scene comes, and does not move when it does', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route('**/assets/scene-*', async (r) => {
    await held
    await r.continue()
  })
  // The page's clock is in our hands: a form that waited for the scene, or for a time to pass, would not be there.
  const asking = new Set<string>()
  const scene = page.waitForRequest('**/assets/scene-*')
  page.on('request', (r) => {
    if (r.url().includes('/v1/')) asking.add(r.url())
  })
  for (const done of ['requestfinished', 'requestfailed'] as const)
    page.on(done as 'requestfinished', (r) => void asking.delete(r.url()))
  await page.clock.install({ time: '2026-12-24T10:00:00Z' })
  await page.clock.pauseAt('2026-12-24T10:00:01Z')
  await page.goto('/sign-in')
  const email = page.getByLabel('Email')
  // A frame at a time, each once the server has answered; less than half a second of the page's own time in all.
  for (let i = 0; i < 24 && !(await email.isVisible()); i++) {
    await page.clock.runFor(20)
    await expect.poll(() => asking.size, { timeout: 20_000 }).toBe(0)
  }
  expect(await email.isVisible()).toBe(true)
  // The scene is asked for once the size of its place is known, which comes with the browser's own frames and not with
  // this clock: moved on once, it could stop before that and nobody would ask.
  let asked = false
  void scene.then(() => {
    asked = true
  })
  await expect
    .poll(async () => {
      await page.clock.runFor(2000)
      return asked
    })
    .toBe(true)
  // Asked for and not answered: the form is whole and works.
  await expect(canvas(page)).toHaveCount(0)
  await expect(email).toBeFocused()
  await page.getByLabel('Password').fill('half a password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click({ trial: true })
  await email.fill('eric@example.test')
  await expect(canvas(page)).toHaveCount(0)
  await page.clock.resume()
  await page.evaluate(() => document.fonts.ready)
  const places = () =>
    page.locator('.door-card, .door-card input, .door-card button, .door-card a').evaluateAll((all) =>
      all.map((e) => {
        const r = e.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      }),
    )
  const before = await places()
  release()
  await settled(page)
  expect(await places()).toEqual(before)
  await expect(page.getByLabel('Email')).toBeFocused()
  await expect(page.getByLabel('Email')).toHaveValue('eric@example.test')
})

test('C6: a person with a session never asks for the files of the scene', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  const asked: string[] = []
  page.on('request', (r) => asked.push(new URL(r.url()).pathname))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your brains' })).toBeVisible()
  await page.waitForTimeout(2000)
  expect(asked.filter((p) => /\/assets\/(scene|brain|prepare)-/.test(p))).toEqual([])
})

for (const theme of ['light', 'dark', 'contrast'])
  test(`C7: no accessibility fault with the scene there, ${theme}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.addInitScript((t) => localStorage.setItem('rscb.theme', t), theme)
    await page.goto('/sign-in')
    await settled(page)
    const r = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual(
      [],
    )
    await expect(page.locator('.door-scene')).toHaveAttribute('aria-hidden', 'true')
  })

// Where the button ended before the doors had a scene (v0.14.4), at each of these sizes: the form comes first.
for (const [width, height, before, scene] of [
  [844, 390, 416, true],
  [667, 375, 429, true],
  [720, 450, 435, true],
  [1280, 400, 417, true],
  [568, 320, 425, false],
  [480, 420, 433, false],
] as const)
  test(`in a short window, ${width}x${height}, the button to sign in is no lower than before the scene`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.setViewportSize({ width, height })
    await page.goto('/sign-in')
    const b = await box(page, 'button[type="submit"]')
    expect(b.y + b.height).toBeLessThanOrEqual(before)
    await expect(stage(page)).toBeVisible({ visible: scene })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

test('a window with no place for the scene loads none of it; given the place, it comes', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  const asked: string[] = []
  page.on('request', (r) => {
    if (/\/assets\/(scene|brain|prepare)-/.test(r.url())) asked.push(r.url())
  })
  await page.setViewportSize({ width: 390, height: 440 })
  await page.goto('/sign-in')
  await expect(page.getByLabel('Email')).toBeFocused()
  await page.waitForTimeout(2000)
  expect(asked).toEqual([])
  await page.setViewportSize({ width: 390, height: 844 })
  await settled(page)
  expect(asked).toHaveLength(3)
})

test.describe('a worker that never answers', () => {
  test.beforeEach(({ page }) =>
    page.route('**/assets/prepare-*', (r) =>
      r.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {}' }),
    ),
  )

  test('is ended when the person leaves', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.goto('/sign-in')
    await expect.poll(() => page.workers().length).toBe(1)
    await signIn(page)
    await expect.poll(() => page.workers().length).toBe(0)
  })

  test('is ended after a time, and the plain ground stays', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-out')
    const bad = faults(page)
    await page.clock.install()
    await page.goto('/sign-in')
    await page.clock.runFor(2000)
    await expect.poll(() => page.workers().length).toBe(1)
    await page.clock.runFor(31_000)
    await expect.poll(() => page.workers().length).toBe(0)
    await expect(canvas(page)).toHaveCount(0)
    expect(bad).toEqual([])
  })
})

test('the still picture is painted once on arrival, and once more for a new mode or a new size', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.goto('/sign-in')
  await settled(page)
  const paints = () => canvas(page).evaluate((c) => Number(c.dataset.paints))
  await page.waitForTimeout(800)
  expect(await paints()).toBe(1)
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await expect.poll(paints).toBe(2)
  // A window dragged wider: many sizes, one painting.
  for (const width of [1300, 1320, 1340, 1360, 1380]) await page.setViewportSize({ width, height: 900 })
  await expect.poll(paints).toBeGreaterThan(2)
  await page.waitForTimeout(600)
  expect(await paints()).toBeLessThanOrEqual(4)
})

test('a long installation name crosses the scene and never the brain or the language', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-out')
  await page.route('**/v1/branding', async (r) => {
    const answer = await r.fetch()
    await r.fulfill({
      json: { ...(await answer.json()), name: 'The knowledge of every team '.repeat(8).trim() },
    })
  })
  for (const [width, height] of [
    [1440, 900],
    [820, 700],
    [844, 390],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/sign-in')
    await expect(page.getByText('The knowledge of every team').first()).toBeVisible()
    const [name, language] = [await box(page, '.door-bar .brand'), await box(page, '.language-picker--door')]
    expect(name.x + name.width).toBeLessThanOrEqual(language.x)
    expect(name.height).toBeLessThanOrEqual(44)
  }
})

for (const [width, height] of [
  [320, 640],
  [720, 450],
] as const)
  test(`nothing is cut at ${width}x${height} (a small phone, and a zoom of 200%)`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.setViewportSize({ width, height })
    for (const path of ['/sign-in', '/reset']) {
      await page.goto(path)
      await expect(page.getByLabel('Email')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const [name, language] = [
        await box(page, '.door-bar .brand'),
        await box(page, '.language-picker--door'),
      ]
      expect(name.x + name.width).toBeLessThanOrEqual(language.x)
    }
  })
