// The modes (spec web redesign, «Los tres modos»; CA10, CA10b–CA10e): light and dark; and, apart, more contrast on either
// (spec rsc-brain-one-queue, C7 and C8). With no choice stored the web follows the system from its first frame; the
// picker in the account menu changes it without a reload and it is remembered; what an older version stored is kept.
import type { Page } from '@playwright/test'
import { expect, keepMode, MODES, noSideScroll, scenario, test } from './fixture.ts'
import { contrast, DARK, LIGHT, luminance, parseRgb } from './look.ts'

const READY = (p: Page) => p.getByRole('region', { name: "Today's sessions" })

// The colour of the window's ground in the first frame the browser draws, recorded before any script of
// the page runs.
async function firstFrame(page: Page) {
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      ;(window as unknown as { __first: string }).__first =
        `${document.documentElement.dataset.theme ?? ''}|${getComputedStyle(document.documentElement).backgroundColor}`
    })
  })
}

const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme)
const HIGH = ['contrast', 'contrast-dark'] as const

async function openMenu(page: Page) {
  if (!(await page.getByRole('group', { name: 'Mode' }).isVisible()))
    await page
      .locator('.rail')
      .getByRole('button', { name: /Account/ })
      .click()
}
async function pick(page: Page, name: 'System' | 'Light' | 'Dark') {
  await openMenu(page)
  await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name, exact: true }).click()
}
const more = (page: Page) => page.getByRole('switch', { name: 'More contrast' })

test.describe('CA10: the first visit follows the system, with no flash of the wrong mode', () => {
  for (const [scheme, contrastPref, mode, ground] of [
    ['light', null, 'light', LIGHT.ground],
    ['dark', null, 'dark', DARK.ground],
    ['light', 'more', 'contrast', 'rgb(255, 255, 255)'],
    ['dark', 'more', 'contrast-dark', 'rgb(0, 0, 0)'],
  ] as const)
    test(`a system asking ${scheme}${contrastPref ? ' with more contrast' : ''} gets ${mode}`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in')
      await page.emulateMedia({ colorScheme: scheme, contrast: contrastPref })
      await firstFrame(page)
      await page.goto('/b/growth')
      await expect(READY(page)).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(mode)
      const first = await page.evaluate(() => (window as unknown as { __first: string }).__first)
      expect(first.split('|')[1]).toBe(ground)
    })
})

test('CA10: the picker changes the mode without a reload; it stays; System follows the system again', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/b/growth')
  await expect(READY(page)).toBeVisible()
  await page.evaluate(() => {
    ;(window as unknown as { __same: boolean }).__same = true
  })
  await pick(page, 'Dark')
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true)
  await expect(
    page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Dark' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(READY(page)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await pick(page, 'System')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'contrast')
  await expect(page.locator('html')).not.toHaveAttribute('data-dark-contrast', '')
  await pick(page, 'High contrast')
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
})

test('C7: more contrast is a switch apart: it stays on light and on dark, with the keyboard, and after a reload', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/b/growth')
  await expect(READY(page)).toBeVisible()
  await openMenu(page)
  await expect(more(page)).not.toBeChecked()
  await more(page).focus()
  await page.keyboard.press('Space')
  await expect(more(page)).toBeChecked()
  expect(await themeOf(page)).toBe('contrast')
  await pick(page, 'Dark')
  expect(await themeOf(page)).toBe('contrast-dark')
  await page.reload()
  await expect(READY(page)).toBeVisible()
  expect(await themeOf(page)).toBe('contrast-dark')
  await openMenu(page)
  await expect(more(page)).toBeChecked()
  await more(page).click()
  expect(await themeOf(page)).toBe('dark')
  // With the system's: what it asks for is what the switch says.
  await pick(page, 'System')
  await page.emulateMedia({ colorScheme: 'dark', contrast: 'more' })
  await expect.poll(() => themeOf(page)).toBe('contrast-dark')
  await expect(more(page)).toBeChecked()
})

for (const [stored, ground] of [
  ['light', LIGHT.ground],
  ['dark', DARK.ground],
  ['contrast', 'rgb(255, 255, 255)'],
] as const)
  test(`C8, CA10: a ${stored} choice stored by an earlier version is kept from the first frame, whatever the system`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.emulateMedia({
      colorScheme: stored === 'dark' ? 'light' : 'dark',
      contrast: stored === 'contrast' ? null : 'more',
    })
    await page.addInitScript((m) => localStorage.setItem('rscb.theme', m), stored)
    await firstFrame(page)
    await page.goto('/b/growth')
    await expect(READY(page)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(stored)
    const first = await page.evaluate(() => (window as unknown as { __first: string }).__first)
    expect(first).toBe(`${stored}|${ground}`)
    // The menu says it as it is now: high contrast is light, with more contrast.
    await openMenu(page)
    await expect(
      page
        .getByRole('group', { name: 'Mode' })
        .getByRole('button', { name: stored === 'dark' ? 'Dark' : 'Light' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(more(page)).toBeChecked({ checked: stored === 'contrast' })
  })

test('Annex C 18: changing the mode keeps what was being typed', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/b/growth/journal/correct')
  const box = page.getByRole('textbox').first()
  await box.fill('Half a sentence')
  await pick(page, 'Dark')
  await page.keyboard.press('Escape')
  await expect(box).toHaveValue('Half a sentence')
})

// The geometry and the type of a screen: every box of the rail, the top bar and the sheet's first levels.
async function shape(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.rail *, .topbar *, main#main, main#main > * *')]
      .slice(0, 400)
      .map((el) => {
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)} ${cs.fontFamily} ${cs.fontSize} ${cs.fontWeight}`
      }),
  )
}

for (const [name, path, ready] of [
  ['overview', '/b/growth', READY],
  [
    'page',
    '/b/growth/pages/audience/retention',
    (p: Page) => p.getByRole('heading', { name: 'What keeps viewers' }),
  ],
  ['proposal', '/b/growth/proposals/prp_growth1', (p: Page) => p.getByRole('heading', { level: 1 })],
] as const)
  test(`CA10b: ${name} has the same boxes and type in every mode`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    const shapes: string[][] = []
    for (const mode of MODES) {
      await page.addInitScript(keepMode, mode)
      await page.goto(path)
      await expect(ready(page)).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(mode)
      shapes.push(await shape(page))
    }
    expect(shapes[1]).toEqual(shapes[0])
    expect(shapes[2]).toEqual(shapes[0])
    expect(shapes[3]).toEqual(shapes[0])
  })

test('CA10c: dark — the sheet a step darker than the rail, no blue tint, the main button light', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.addInitScript(() => localStorage.setItem('rscb.theme', 'dark'))
  await page.goto('/b/growth')
  await expect(READY(page)).toBeVisible()
  const v = await page.evaluate(() => ({
    frame: getComputedStyle(document.querySelector('.rail') as Element).backgroundColor,
    sheet: getComputedStyle(document.querySelector('main#main') as Element).backgroundColor,
    sheetShadow: getComputedStyle(document.querySelector('main#main') as Element).boxShadow,
    // The marks of a chart are data, not ground: their colour says something.
    grounds: [...document.querySelectorAll('body *')]
      .filter((el) => !/\b(viz|shade)-/.test(el.getAttribute('class') ?? ''))
      .map((el) => getComputedStyle(el).backgroundColor)
      .filter((c) => c !== 'rgba(0, 0, 0, 0)'),
  }))
  expect(v.frame).toBe(DARK.surface)
  expect(v.sheet).toBe(DARK.ground)
  expect(luminance(v.sheet)).toBeLessThan(luminance(v.frame))
  expect(v.sheetShadow).toBe('none')
  // A neutral dark: blue never more than a hair above red on a ground darker than mid grey.
  for (const g of new Set(v.grounds)) {
    const [r, , b] = parseRgb(g)
    if (luminance(g) < 0.2) expect(b - r, `${g} has a blue tint`).toBeLessThanOrEqual(6)
  }
  // The main button, on a screen that always has one.
  await page.goto('/admin/limits')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0)
  await expect(page.locator('main input').first()).toBeVisible()
  const primary = await page.evaluate(() => {
    const b = document.querySelector('main .button.primary')
    return b ? [getComputedStyle(b).backgroundColor, getComputedStyle(b).color] : null
  })
  expect(primary, 'a main button on the limits screen').not.toBeNull()
  expect(luminance(primary?.[0] as string)).toBeGreaterThan(0.7)
  expect(luminance(primary?.[1] as string)).toBeLessThan(0.05)
})

// Every word on the page with the ink it has as seen and the ground it lies on, and the edge of every control.
const wordsAndControls = (page: Page) =>
  page.evaluate(() => {
    const groundOf = (el: Element | null): string => {
      for (let p = el; p; p = p.parentElement) {
        const c = getComputedStyle(p).backgroundColor
        // A mix of two colours comes as color(srgb …), from 0 to 1.
        const mixed = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(c)
        if (mixed)
          return `rgb(${mixed
            .slice(1)
            .map((v) => Math.round(Number(v) * 255))
            .join(', ')})`
        if (c !== 'rgba(0, 0, 0, 0)') return c
      }
      return 'rgb(255, 255, 255)'
    }
    const words = [...document.querySelectorAll('body *')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return (
          r.width > 0 &&
          !el.closest('.sr-only') &&
          [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())
        )
      })
      .map((el) => {
        // The ink as seen: its own alpha times the opacity of the element and of every ancestor.
        let k = 1
        for (let p: Element | null = el; p; p = p.parentElement) k *= Number(getComputedStyle(p).opacity)
        const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).color)
        if (!m)
          throw new Error(
            `the ink ${getComputedStyle(el).color} is not rgb() or rgba(): the check cannot read it`,
          )
        const [r, g, b, a] = (
          (m[1] as string)
            .split(/[,\s/]+/)
            .filter(Boolean)
            .map(Number) as number[]
        ).concat([1])
        const ink = `rgba(${r}, ${g}, ${b}, ${(a ?? 1) * k})`
        return [ink, groundOf(el), (el.textContent ?? '').trim().slice(0, 20), k]
      })
      // Nobody sees them now: what a row offers comes out with the pointer or the focus on it, and is looked at then.
      .filter(([, , , k]) => k !== 0)
    const controls = [
      ...document.querySelectorAll('main input, main select, main textarea, main .button.secondary'),
    ]
      .filter((el) => el.getBoundingClientRect().width > 0)
      // A box to tick that the system draws by itself has the edge of the system.
      .filter(
        (el) =>
          !el.matches('[type="checkbox"], [type="radio"]') || getComputedStyle(el).borderTopWidth !== '0px',
      )
      .map((el) => [
        getComputedStyle(el).borderTopColor,
        groundOf(el.parentElement),
        getComputedStyle(el).borderTopWidth,
      ])
    return { words, controls }
  })

for (const mode of HIGH)
  for (const [path, seen] of [
    ['/admin/limits', 'main input'],
    ['/', '.brain-card, main article, main .portrait'],
    ['/b/growth', '.tile-map a'],
    ['/review', '#queue-brain'],
    ['/b/growth/proposals/prp_growth3?queue=1', '#proposal-comment'],
    ['/b/growth/health', 'main h2'],
  ] as const)
    test(`C7, CA10d: ${mode}, ${path}: every word at 7:1, every control edged at 4.5:1, a 3px focus`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in', {}, { queue: true })
      await page.addInitScript(keepMode, mode)
      await page.goto(path)
      await expect(page.locator('[data-state="loading"]')).toHaveCount(0)
      await expect(page.locator(seen).first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await openMenu(page)
      const v = await wordsAndControls(page)
      expect(v.words.length).toBeGreaterThan(20)
      const pale = v.words
        .map(([ink, ground, what]) => ({ what, ink, ground, c: contrast(ink as string, ground as string) }))
        .filter((x) => x.c < 7)
      expect(pale).toEqual([])
      if (path !== '/' && path !== '/b/growth' && path !== '/b/growth/health')
        expect(v.controls.length).toBeGreaterThan(0)
      for (const [edge, ground, width] of v.controls) {
        expect(width).not.toBe('0px')
        expect(contrast(edge as string, ground as string)).toBeGreaterThanOrEqual(4.5)
      }
      await page.keyboard.press('Tab')
      const outline = await page.evaluate(
        () => getComputedStyle(document.activeElement as Element).outlineWidth,
      )
      expect(outline).toBe('3px')
    })

// What is drawn and not written: how much of a picture stands out from its ground at 3:1 or more.
async function standsOut(page: Page, selector: string): Promise<number> {
  const shot = (await page.locator(selector).first().screenshot()).toString('base64')
  return page.evaluate(async (src) => {
    const img = new Image()
    img.src = `data:image/png;base64,${src}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d') as CanvasRenderingContext2D
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    const lum = (r: number, g: number, b: number) => 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    const ground =
      getComputedStyle(document.documentElement).getPropertyValue('--ground').trim() === '#000' ? 0 : 1
    let n = 0
    for (let i = 0; i < d.length; i += 4) {
      const l = lum(d[i] as number, d[i + 1] as number, d[i + 2] as number)
      if ((Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05) >= 3) n += 1
    }
    return n / (d.length / 4)
  }, shot)
}
for (const mode of HIGH) {
  test(`C7: the portraits of the brains stand out from their ground, in ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript(keepMode, mode)
    await page.goto('/')
    await expect(page.locator('.portrait canvas').first()).toBeVisible()
    await expect.poll(() => standsOut(page, '.portrait canvas'), { timeout: 15_000 }).toBeGreaterThan(0.02)
    // And they are drawn on it, not on a sheet of the other colour.
    expect(await standsOut(page, '.portrait canvas')).toBeLessThan(0.3)
  })
  test(`C7: the scene of the sign-in stands out from its ground, in ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-out')
    await page.addInitScript(keepMode, mode)
    await page.goto('/sign-in')
    await expect(page.locator('.door-scene canvas').first()).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => standsOut(page, '.door-stage'), { timeout: 15_000 }).toBeGreaterThan(0.05)
    expect(await standsOut(page, '.door-stage')).toBeLessThan(0.3)
  })
}

// Health (v0.20.0): every kind open, a row with its actions out, what is fine unfolded, and the form that marks it.
// What is drawn there and means something, with its colour and its ground as they are painted (a mix of two too).
const drawnInHealth = (page: Page) =>
  page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D
    const painted = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      return `rgb(${[...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(', ')})`
    }
    const groundOf = (el: Element | null): string => {
      for (let p = el; p; p = p.parentElement) {
        const c = getComputedStyle(p).backgroundColor
        if (c !== 'rgba(0, 0, 0, 0)') return painted(c)
      }
      return 'rgb(255, 255, 255)'
    }
    const all = (what: string, q: string, of: 'borderTopColor' | 'backgroundColor' | 'color') =>
      [...document.querySelectorAll(q)]
        .filter((el) => el.getBoundingClientRect().width > 0)
        .map((el) => ({
          what,
          c: painted(getComputedStyle(el)[of]),
          ground: groundOf(of === 'color' ? el : el.parentElement),
        }))
    return [
      ...all('card', '.hk', 'borderTopColor'),
      ...all('who fixes it', '.hs-bar span', 'backgroundColor'),
      ...all('icon', '.hk-tile svg, .hs svg, .hk-arrow, .hk-none svg', 'color'),
      ...all('word that differs', '.hp mark', 'color'),
      ...all('length', '.hp-bar > span, .hp-bar > b', 'backgroundColor'),
    ]
  })
for (const mode of HIGH)
  test(`C7: health, ${mode}: every kind, its rows, marks and form: words at 7:1, edges and drawings at 4.5:1`, async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(60_000)
    const seen = new Set<string>()
    const look = async (where: string) => {
      const { words, controls } = await wordsAndControls(page)
      const drawn = await drawnInHealth(page)
      for (const d of drawn) seen.add(d.what)
      const faint = [
        ...words
          .map(([ink, ground, what]) => ({ what, ink, ground, r: contrast(ink as string, ground as string) }))
          .filter((x) => x.r < 7),
        ...controls
          .map(([edge, ground]) => ({ what: 'edge', edge, r: contrast(edge as string, ground as string) }))
          .filter((x) => x.r < 4.5),
        ...drawn.map((d) => ({ ...d, r: contrast(d.c, d.ground) })).filter((x) => x.r < 4.5),
      ]
      expect(faint, where).toEqual([])
      expect(
        controls.filter(([, , width]) => width === '0px'),
        where,
      ).toEqual([])
    }
    const open = async (kind: string) => {
      await page.goto('/')
      await page.goto(`/b/growth/health#health-${kind}`)
      await expect(page.locator('.hk-body li').first()).toBeVisible()
    }
    await page.addInitScript(keepMode, mode)
    await scenario(context, baseURL as string, 'signed-in')
    for (const kind of ['broken', 'conflicts', 'orphans', 'stale', 'similarTitles']) {
      await open(kind)
      await look(kind)
      await page.locator('.hk-body li a').first().focus()
      await look(`${kind}, a row in use`)
    }
    // A big wiki, with long pages, on a wide window: the kinds in a column, and the form that marks a whole kind.
    await scenario(context, baseURL as string, 'signed-in', { health: 'much-data' })
    await page.setViewportSize({ width: 1920, height: 1080 })
    await open('long')
    await look('long pages')
    await open('similarTitles')
    await page.getByRole('button', { name: 'Mark all 222 as fine' }).click()
    await look('the form')
    await page.getByRole('dialog').getByRole('button', { name: 'Mark 222 as fine' }).click()
    await expect(page.getByText('217 things to look at')).toBeVisible()
    await open('marked')
    await look('what is fine as it is')
    expect([...seen].sort()).toEqual(['card', 'icon', 'length', 'who fixes it', 'word that differs'])
  })

test('the menu fits a phone, in Spanish', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))
  await scenario(context, baseURL as string, 'signed-in')
  await page.goto('/')
  await page.locator('.account-button').click()
  await expect(page.getByRole('switch', { name: 'Más contraste' })).toBeVisible()
  for (const b of await page.locator('.mode-choices button').all())
    expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth), (await b.textContent()) ?? '').toBe(
      true,
    )
  await noSideScroll(page)
})

test('CA10e: with forced colours, buttons and fields keep their outline', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.emulateMedia({ forcedColors: 'active' })
  await page.goto('/admin/limits')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('[data-state="loading"]')).toHaveCount(0)
  await expect(page.locator('main input').first()).toBeVisible()
  const styles = await page.evaluate(() =>
    [...document.querySelectorAll('main .button, main input, .rail-item[aria-current]')]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => {
        const cs = getComputedStyle(el)
        return `${cs.borderTopStyle}/${cs.borderTopWidth}`
      }),
  )
  expect(styles.length).toBeGreaterThan(0)
  for (const s of styles) expect(s).not.toMatch(/^none|\/0px$/)
})
