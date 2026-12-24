// Spec rsc-brain-graph-3d: the graph as a cloud in three dimensions. C1: it turns by itself, and with reduced motion it
// is still. C2: its button stops it, and that is remembered; a drag turns it; the wheel zooms toward the pointer. C3:
// how many nodes are drawn. C4: a press on a node that is moving opens that node. C5: what the flat picture does, here
// too (the filters, the groups, the inspector, the keyboard and the list are in graph.spec.ts, graph-review.spec.ts,
// graph-pass2.spec.ts and canvas-graph.spec.ts, which run on the cloud: it is the view by default). C6 is in
// graph-perf.spec.ts.
import type { Page } from '@playwright/test'
import { expect, scenario, test } from './fixture.ts'

const GRAPH = '/b/growth/wiki/graph'
const canvasOf = (page: Page) => page.locator('canvas.graph-canvas')
const settled = (page: Page) =>
  expect(page.locator('canvas.graph-canvas[data-settled]')).toHaveCount(1, { timeout: 30_000 })
const upToDate = (page: Page) =>
  expect
    .poll(() =>
      canvasOf(page).evaluate(
        (c) => (c as HTMLElement).dataset.drawnSeq === (c as HTMLElement).dataset.sentSeq,
      ),
    )
    .toBe(true)
const yaw = async (page: Page) => Number(await canvasOf(page).getAttribute('data-yaw'))
const spinning = (page: Page) =>
  expect(canvasOf(page)).toHaveAttribute('data-spinning', 'true', { timeout: 15_000 })
const inspector = (page: Page) => page.getByRole('complementary', { name: /^Inspector \S/ })

type Item = { key: string; x: number; y: number; r: number; near3d: number; shown: boolean; near: number[] }
const items = (page: Page) =>
  page.evaluate(() => (window as unknown as { __graph: { items(): Item[] } }).__graph.items())
const boxOf = async (page: Page) =>
  (await canvasOf(page).boundingBox()) as { x: number; y: number; width: number; height: number }

// A node whose middle nothing covers: neither a panel nor a sphere in front. `k` chooses among them.
const clearItem = (page: Page, k: number) =>
  page.evaluate((k) => {
    const c = document.querySelector('canvas.graph-canvas') as HTMLElement
    const box = c.getBoundingClientRect()
    const all = (window as unknown as { __graph: { items(): Item[] } }).__graph
      .items()
      .filter((it) => it.shown && it.r > 0)
    const free = all.filter(
      (it) =>
        document.elementFromPoint(box.x + it.x, box.y + it.y) === c &&
        all.every((o) => o === it || o.near3d < it.near3d || Math.hypot(o.x - it.x, o.y - it.y) > o.r + 2),
    )
    const it = free[(k * 7) % free.length] as Item
    return { ...it, px: box.x + it.x, py: box.y + it.y, of: free.length }
  }, k)

test.describe('it turns (motion allowed)', () => {
  test.use({ reducedMotion: 'no-preference' })

  test('C1: opened, it turns by itself: two pictures a second apart are different', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await spinning(page)
    const [a, y] = [await canvasOf(page).screenshot(), await yaw(page)]
    await page.waitForTimeout(1000)
    expect((await canvasOf(page).screenshot()).equals(a)).toBe(false)
    expect(await yaw(page)).toBeGreaterThan(y)
  })

  test('C2: its button stops it and starts it again, and that is remembered', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await spinning(page)
    await page.getByRole('button', { name: 'Stop turning' }).click()
    await expect(canvasOf(page)).toHaveAttribute('data-spinning', 'false')
    await page.reload()
    await settled(page)
    await expect(page.getByRole('button', { name: 'Turn by itself' })).toBeVisible()
    await upToDate(page)
    const y = await yaw(page)
    const draws = await canvasOf(page).getAttribute('data-draws')
    await page.waitForTimeout(1500)
    expect(await yaw(page)).toBe(y)
    expect(await canvasOf(page).getAttribute('data-draws'), 'still, nothing is painted').toBe(draws)
    await page.getByRole('button', { name: 'Turn by itself' }).click()
    await spinning(page)
  })

  test('it stops under the pointer, and starts again by itself when nothing is touched', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await spinning(page)
    const it = await clearItem(page, 1)
    await page.mouse.move(it.px, it.py)
    await expect(canvasOf(page)).toHaveAttribute('data-spinning', 'false')
    await expect(page.locator('.graph-tip')).toBeVisible()
    // On a node it waits for as long as the pointer is there.
    await page.waitForTimeout(5000)
    await expect(canvasOf(page)).toHaveAttribute('data-spinning', 'false')
    const b = await boxOf(page)
    await page.mouse.move(b.x + b.width - 4, b.y + b.height - 4)
    await spinning(page)
  })

  test('with the keyboard inside it stays still; picked, light travels the links of the node', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await canvasOf(page).focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(5000)
    await expect(canvasOf(page)).toHaveAttribute('data-spinning', 'false')
    await page.keyboard.press('Enter')
    await expect(inspector(page)).toBeVisible()
    await expect.poll(async () => Number(await canvasOf(page).getAttribute('data-pulses'))).toBeGreaterThan(0)
  })

  // C4: ten by mouse and ten by finger, each on a cloud that is turning when it is pressed. Between reading where a node
  // is and the press, the cloud goes on turning (on a busy machine, by a whole node): so what must open is worked out
  // here, at the press itself, from the picture then on screen: the sphere in front of all those that hold the point.
  for (const how of ['mouse', 'finger'] as const)
    test.describe(`C4 with the ${how}`, () => {
      if (how === 'finger') test.use({ hasTouch: true })
      test(`a press on a node that is moving opens that node, not another: 10 of 10 (${how})`, async ({
        page,
        context,
        baseURL,
      }) => {
        test.setTimeout(180_000)
        await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
        await page.addInitScript(() => {
          type Seen = { key: string; x: number; y: number; r: number; near3d: number; shown: boolean }
          const w = window as unknown as { __graph: { items(): Seen[] }; __under?: string | null }
          // Before the screen hears it.
          window.addEventListener(
            'pointerdown',
            (e) => {
              const c = document.querySelector('canvas.graph-canvas') as HTMLElement
              if (e.target !== c) return
              const b = c.getBoundingClientRect()
              const [x, y] = [e.clientX - b.x, e.clientY - b.y]
              const hit = w.__graph.items().filter((it) => it.shown && Math.hypot(it.x - x, it.y - y) <= it.r)
              w.__under = hit.sort((p, q) => q.near3d - p.near3d)[0]?.key ?? null
            },
            true,
          )
        })
        const opened: string[] = []
        const pressed: string[] = []
        // A press that finds bare ground (the node has moved on) is no press on a node: another is made.
        for (let k = 0; pressed.length < 10 && k < 20; k++) {
          await page.goto(GRAPH)
          await settled(page)
          await spinning(page)
          await page.waitForTimeout(150)
          const it = await clearItem(page, 3 * k + (how === 'mouse' ? 1 : 2))
          await expect(canvasOf(page)).toHaveAttribute('data-spinning', 'true')
          if (how === 'mouse') await page.mouse.click(it.px, it.py)
          else await page.touchscreen.tap(it.px, it.py)
          const under = await page.evaluate(() => (window as unknown as { __under?: string | null }).__under)
          expect(under, 'the press reached the picture').not.toBeUndefined()
          if (!under) continue
          pressed.push(under.slice(2))
          const address = inspector(page).locator('.inspector-address')
          await expect(address).toBeVisible()
          opened.push((await address.textContent()) ?? '')
          if (under !== it.key) console.log(`C4 ${how}: aimed at ${it.key}, under the pointer ${under}`)
          await page.mouse.move(0, 0)
        }
        expect(pressed.length).toBe(10)
        expect(opened).toEqual(pressed)
        expect(new Set(pressed).size).toBeGreaterThan(7)
      })
    })

  test('out of sight or in another tab nothing is painted', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await spinning(page)
    const still = async () => {
      await page.waitForTimeout(300)
      const draws = await canvasOf(page).getAttribute('data-draws')
      await page.waitForTimeout(1000)
      expect(await canvasOf(page).getAttribute('data-draws')).toBe(draws)
    }
    const hide = (to: string) =>
      page.evaluate((to) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => to })
        document.dispatchEvent(new Event('visibilitychange'))
      }, to)
    await hide('hidden')
    await still()
    await hide('visible')
    await spinning(page)
    await canvasOf(page).evaluate((c) => {
      ;(c as HTMLElement).style.transform = 'translateY(4000px)'
    })
    await still()
    await canvasOf(page).evaluate((c) => {
      ;(c as HTMLElement).style.transform = ''
    })
    await spinning(page)
    // The system asks for less motion: it stops at once, and its button goes.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await still()
    await expect(page.getByRole('button', { name: 'Stop turning' })).toHaveCount(0)
  })

  test('without OffscreenCanvas the page paints it itself, and it turns too', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.addInitScript(() => {
      delete (HTMLCanvasElement.prototype as { transferControlToOffscreen?: unknown })
        .transferControlToOffscreen
    })
    await page.goto(GRAPH)
    await settled(page)
    await spinning(page)
    const y = await yaw(page)
    await expect.poll(() => yaw(page)).toBeGreaterThan(y)
  })
})

test('C1: with reduced motion two pictures a second apart are the same, and it turns by hand', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.goto(GRAPH)
  await settled(page)
  await upToDate(page)
  const a = await canvasOf(page).screenshot()
  await page.waitForTimeout(1000)
  expect((await canvasOf(page).screenshot()).equals(a)).toBe(true)
  await expect(page.getByRole('button', { name: /turn/i })).toHaveCount(0)
  // Picked, it is brought to the middle at once, and no light travels.
  await canvasOf(page).focus()
  await page.keyboard.press('Enter')
  await expect(inspector(page)).toBeVisible()
  await upToDate(page)
  const draws = await canvasOf(page).getAttribute('data-draws')
  await page.waitForTimeout(700)
  expect(await canvasOf(page).getAttribute('data-draws')).toBe(draws)
  await expect(canvasOf(page)).toHaveAttribute('data-pulses', '0')
})

test('C2: a drag turns it (from a node too, without opening it); with Shift it moves; Fit brings it back', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.goto(GRAPH)
  await settled(page)
  await upToDate(page)
  const y0 = await yaw(page)
  const it = await clearItem(page, 2)
  await page.mouse.move(it.px, it.py)
  await page.mouse.down()
  await page.mouse.move(it.px + 140, it.py + 10, { steps: 6 })
  await page.mouse.up()
  await upToDate(page)
  expect(Math.abs((await yaw(page)) - y0)).toBeGreaterThan(0.5)
  await expect(inspector(page)).toHaveCount(0)
  const y1 = await yaw(page)
  const before = await items(page)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(it.px + 60, it.py + 50, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await upToDate(page)
  expect(await yaw(page)).toBe(y1)
  const after = await items(page)
  // Every node by the same amount (what the threshold of a drag eats, at most, is missing).
  const [dx, dy] = [
    (after[0] as Item).x - (before[0] as Item).x,
    (after[0] as Item).y - (before[0] as Item).y,
  ]
  expect(Math.abs(dx + 80)).toBeLessThan(5)
  expect(Math.abs(dy - 40)).toBeLessThan(5)
  expect(Math.abs((after[9] as Item).x - (before[9] as Item).x - dx)).toBeLessThan(0.1)
  await page.getByRole('button', { name: 'Fit', exact: true }).click()
  await upToDate(page)
  const b = await boxOf(page)
  for (const x of (await items(page)).filter((i) => i.shown)) {
    expect(x.x - x.r).toBeGreaterThanOrEqual(0)
    expect(x.x + x.r).toBeLessThanOrEqual(b.width)
    expect(x.y + x.r).toBeLessThanOrEqual(b.height)
  }
})

test('C2: the wheel zooms toward the pointer: the node under it stays under it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.goto(GRAPH)
  await settled(page)
  const it = await clearItem(page, 4)
  const scale = Number(await canvasOf(page).getAttribute('data-scale'))
  await page.mouse.move(it.px, it.py)
  await page.mouse.wheel(0, -400)
  await expect
    .poll(async () => Number(await canvasOf(page).getAttribute('data-scale')))
    .toBeGreaterThan(scale * 1.8)
  await upToDate(page)
  const now = (await items(page)).find((x) => x.key === it.key) as Item
  expect(Math.hypot(now.x - it.x, now.y - it.y)).toBeLessThan(2)
  expect(now.r).toBeGreaterThan(it.r)
})

test('near nodes are bigger, and a node picked comes to the middle, in front, with its links lit', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto(GRAPH)
  await settled(page)
  const far = (await items(page)).filter((x) => x.shown && x.near3d < 0.45)
  const it = far.sort((a, b) => a.near3d - b.near3d)[0] as Item
  // From the list or a link too: the address says what is picked.
  await page.goto(`${GRAPH}?inspect=${encodeURIComponent(it.key)}`)
  await settled(page)
  await upToDate(page)
  const now = (await items(page)).find((x) => x.key === it.key) as Item
  expect(now.near3d).toBeGreaterThan(0.6)
  expect(now.r).toBeGreaterThan(it.r)
  const panel = (await page.locator('#graph-inspector').boundingBox()) as { x: number }
  const b = await boxOf(page)
  const middle = (panel.x - b.x) / 2
  expect(Math.abs(now.x - middle)).toBeLessThan(b.width * 0.2)
  const [lit, dim] = ((await canvasOf(page).getAttribute('data-counts')) ?? '').split(',').map(Number)
  expect(lit).toBe(new Set(it.near).size + 1)
  expect(dim).toBeGreaterThan(200)
  // Let go: all of it again.
  await page.keyboard.press('Escape')
  await expect(inspector(page)).toHaveCount(0)
  await upToDate(page)
  for (const x of (await items(page)).filter((i) => i.shown)) expect(x.x + x.r).toBeLessThanOrEqual(b.width)
})

test('C5: in focus the page is in the middle with its neighbours around it, in depth', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.goto(`${GRAPH}?focus=pricing%2Fpersona&hops=2`)
  await settled(page)
  await upToDate(page)
  const shown = (await items(page)).filter((x) => x.shown)
  const at = shown.find((x) => x.key === 'p:pricing/persona') as Item
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2
  expect(Math.abs(at.near3d - 0.5)).toBeLessThan(0.05)
  expect(Math.abs(at.x - mid(shown.map((x) => x.x)))).toBeLessThan(160)
  expect(Math.max(...shown.map((x) => x.near3d)) - Math.min(...shown.map((x) => x.near3d))).toBeGreaterThan(
    0.5,
  )
  await page.getByRole('button', { name: 'Leave focus' }).click()
  await expect.poll(async () => (await items(page)).filter((x) => x.shown).length).toBeGreaterThan(200)
})

test.describe('C3: how many nodes are drawn, in a wiki of 2 352 groups', () => {
  const number = (page: Page) => page.getByRole('spinbutton', { name: 'Groups drawn' })
  const drawn = (page: Page, n: number) =>
    expect.poll(async () => (await items(page).catch(() => [])).filter((x) => x.shown).length).toBe(n)

  test('150 are drawn, and it says so; the address keeps it', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
    await page.goto(GRAPH)
    await settled(page)
    await drawn(page, 60)
    await expect(page.getByText('Drawn: the 60 largest groups of 2,352. Left out: 2,292.')).toBeVisible()
    await expect(number(page)).toHaveValue('60')
    await number(page).fill('150')
    await number(page).press('Enter')
    await expect(page).toHaveURL(/[?&]n=150(&|$)/)
    await drawn(page, 150)
    await expect(page.getByText('Drawn: the 150 largest groups of 2,352. Left out: 2,202.')).toBeVisible()
    await page.reload()
    await settled(page)
    await drawn(page, 150)
    await expect(page.getByRole('slider')).toHaveValue('150')
    // The slider, by keyboard; the flat picture draws as many.
    await page.getByRole('slider').focus()
    await page.keyboard.press('ArrowLeft')
    await expect(page).toHaveURL(/[?&]n=149(&|$)/)
    await drawn(page, 149)
    await page.getByRole('button', { name: 'Flat', exact: true }).click()
    await settled(page)
    await expect(canvasOf(page)).toHaveAttribute('data-items', '149')
  })

  test('a number out of range is brought in and explained; the most is asked of the server', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
    await page.goto(GRAPH)
    await settled(page)
    const said = page.getByText('Choose from 10 to 1,000. The nearest is drawn.')
    await expect(said).toHaveCount(0)
    await number(page).fill('5000')
    await number(page).press('Enter')
    await expect(number(page)).toHaveValue('1000')
    await expect(said).toBeVisible()
    await expect(page).toHaveURL(/[?&]n=1000(&|$)/)
    await drawn(page, 1000)
    await number(page).fill('3')
    await number(page).press('Enter')
    await expect(number(page)).toHaveValue('10')
    await expect(said).toBeVisible()
    await drawn(page, 10)
    // Written in the address by hand, the same.
    await page.goto(`${GRAPH}?n=99999`)
    await settled(page)
    await expect(said).toBeVisible()
    await drawn(page, 1000)
  })

  test('with a filter, the largest are those with most pages that match it', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'few-laws' })
    await page.goto(`${GRAPH}?type=guide&n=10`)
    await settled(page)
    // Four guides in a law of five pages, against one in a law of twelve. What matches comes in an answer of its own, so
    // the picture before it is of others.
    const guides = async () =>
      (await items(page).catch(() => []))
        .filter((x) => x.shown)
        .map((x) => Number(/^g:law-(\d+)$/.exec(x.key)?.[1]))
        .map((law) => (1 + (((law - 1) * 37) % 11) === 4 ? 4 : `law ${law}`))
    await expect.poll(guides).toEqual(Array(10).fill(4))
  })

  test('a group opens with its own number, and a small wiki draws all it has, or the most linked', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    const pages = page.getByRole('spinbutton', { name: 'Pages drawn' })
    await expect(pages).toHaveValue('282')
    const most = (await items(page)).sort((a, b) => new Set(b.near).size - new Set(a.near).size)[0] as Item
    await pages.fill('40')
    await pages.press('Enter')
    await drawn(page, 40)
    expect(
      (await items(page)).some((x) => x.key === most.key),
      'the most linked is among them',
    ).toBe(true)
    await expect(
      page.getByText(/Drawn: the 40 pages with most links of 282\..*Left out: 242\./),
    ).toBeVisible()
    // The filters look in all of them, not only in the forty.
    await page.goto(`${GRAPH}?n=40&type=decision`)
    await settled(page)
    const some = (await items(page)).filter((x) => x.shown).length
    expect(some).toBeGreaterThan(10)
    expect(some).toBeLessThanOrEqual(40)
  })
})

// The cloud's colours: the body of the spheres in front against the ground, in each mode.
for (const mode of ['light', 'dark', 'contrast'] as const)
  test(`the spheres in front read at 3:1 or more against the ground in ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.addInitScript((m) => localStorage.setItem('rscb.theme', m), mode)
    await page.goto(GRAPH)
    await settled(page)
    await upToDate(page)
    const all = await items(page)
    // Superseded pages are paler on purpose, and struck through.
    const old = new Set(
      await page.evaluate(async () => {
        const r = await fetch('/v1/brains/growth/wiki/graph')
        const { nodes } = (await r.json()) as { nodes: string[][] }
        return nodes.filter((n) => n[3] === 'superseded').map((n) => `p:${n[0]}`)
      }),
    )
    const front = all.filter(
      (x) =>
        x.shown &&
        x.near3d > 0.7 &&
        !old.has(x.key) &&
        // Nothing nearer over the point that is read.
        all.every(
          (o) =>
            o === x ||
            !o.shown ||
            o.near3d < x.near3d ||
            Math.hypot(o.x - x.x, o.y - (x.y + x.r * 0.4)) > o.r + 2,
        ),
    )
    expect(front.length).toBeGreaterThan(10)
    const shot = (await canvasOf(page).screenshot()).toString('base64')
    const ratios = await page.evaluate(
      async ({ shot, spots }) => {
        const img = new Image()
        img.src = `data:image/png;base64,${shot}`
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const ctx = c.getContext('2d') as CanvasRenderingContext2D
        ctx.drawImage(img, 0, 0)
        const lum = (d: Uint8ClampedArray) => {
          const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
          return 0.2126 * f(d[0] as number) + 0.7152 * f(d[1] as number) + 0.0722 * f(d[2] as number)
        }
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--graph-space').trim()
        const ground = (() => {
          const k = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
          k.fillStyle = ctx.fillStyle
          k.fillRect(0, 0, 1, 1)
          return lum(k.getImageData(0, 0, 1, 1).data)
        })()
        return spots.map(([x, y]) => {
          const l = lum(ctx.getImageData(Math.round(x as number), Math.round(y as number), 1, 1).data)
          return (Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05)
        })
      },
      // A little under the middle: the colour itself, neither the light nor the shade. Names lie over some.
      { shot, spots: front.map((x) => [x.x, x.y + x.r * 0.4]) },
    )
    const good = ratios.filter((r) => r >= 3).length
    expect(good / ratios.length, ratios.map((r) => r.toFixed(1)).join(' ')).toBeGreaterThanOrEqual(0.9)
  })

test.describe('by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } })
  test('one finger turns it, two bring it nearer', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.goto(GRAPH)
    await settled(page)
    await upToDate(page)
    const cdp = await context.newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id: id + 1 })),
      })
    const y0 = await yaw(page)
    await send('touchStart', [[150, 520]])
    for (let k = 1; k <= 6; k++) await send('touchMove', [[150 + 15 * k, 520]])
    await send('touchEnd', [])
    await upToDate(page)
    expect(Math.abs((await yaw(page)) - y0)).toBeGreaterThan(0.3)
    await expect(inspector(page)).toHaveCount(0)
    const y1 = await yaw(page)
    const scale = Number(await canvasOf(page).getAttribute('data-scale'))
    await send('touchStart', [
      [150, 520],
      [230, 520],
    ])
    for (let k = 1; k <= 6; k++)
      await send('touchMove', [
        [150 - 7 * k, 520],
        [230 + 7 * k, 520],
      ])
    await send('touchEnd', [])
    await upToDate(page)
    expect(Number(await canvasOf(page).getAttribute('data-scale')) / scale).toBeGreaterThan(1.7)
    expect(await yaw(page)).toBe(y1)
  })
})

test('in Spanish too', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
  await page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))
  await page.goto(`${GRAPH}?n=5`)
  await settled(page)
  await expect(page.getByRole('button', { name: 'Plano', exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Grupos dibujados' })).toHaveValue('10')
  await expect(page.getByText('de 2.352', { exact: true })).toBeVisible()
  await expect(page.getByText('Elige entre 10 y 1.000. Se dibuja el más cercano.')).toBeVisible()
  await expect(
    page.getByText('Se dibujan los 10 grupos más grandes de 2.352. Quedan fuera: 2.342.'),
  ).toBeVisible()
})

// What is painted, read from the pixels: a picture that says it drew something may have drawn it with no ink.
type Spot = { x: number; y: number; r: number }
// How much of a line there is along the best arc from one node to another: the quarter of its middle that differs least
// from the ground at both its sides, from 0 to 255.
const inkBetween = (page: Page, shot: Buffer, pairs: [Spot, Spot][]) =>
  page.evaluate(
    async ({ src, pairs }) => {
      const img = new Image()
      img.src = `data:image/png;base64,${src}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d') as CanvasRenderingContext2D
      ctx.drawImage(img, 0, 0)
      const { data } = ctx.getImageData(0, 0, c.width, c.height)
      const at = (x: number, y: number) => 4 * (Math.round(y) * c.width + Math.round(x))
      const differ = (i: number, j: number) =>
        Math.max(...[0, 1, 2].map((k) => Math.abs((data[i + k] as number) - (data[j + k] as number))))
      return pairs.map(([a, b]) => {
        const [dx, dy] = [b.x - a.x, b.y - a.y]
        const l = Math.hypot(dx, dy)
        const [nx, ny] = [-dy / l, dx / l]
        let best = 0
        for (let bend = -0.22 * l; bend <= 0.22 * l; bend += 1)
          for (const along of [-0.2, -0.1, 0, 0.1, 0.2]) {
            const cx = (a.x + b.x) / 2 + nx * bend + dx * along
            const cy = (a.y + b.y) / 2 + ny * bend + dy * along
            const ink: number[] = []
            for (let t = 0.3; t <= 0.7; t += 0.02) {
              const u = 1 - t
              const x = u * u * a.x + 2 * u * t * cx + t * t * b.x
              const y = u * u * a.y + 2 * u * t * cy + t * t * b.y
              ink.push(
                Math.min(
                  differ(at(x, y), at(x + 5 * nx, y + 5 * ny)),
                  differ(at(x, y), at(x - 5 * nx, y - 5 * ny)),
                ),
              )
            }
            ink.sort((p, q) => p - q)
            best = Math.max(best, ink[Math.floor(ink.length / 4)] as number)
          }
        return best
      })
    },
    { src: shot.toString('base64'), pairs },
  )

for (const mode of ['dark', 'light', 'contrast'] as const)
  test(`at rest the links are seen: there is a line between two nodes that are linked, and none between two that are not, in ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.addInitScript((m) => localStorage.setItem('rscb.theme', m), mode)
    await page.goto(`${GRAPH}?n=100`)
    await settled(page)
    await upToDate(page)
    const all = await items(page)
    // Pairs in front, far enough apart, with nothing over the middle of the way.
    const clear = (a: Item, b: Item) => {
      const l = Math.hypot(b.x - a.x, b.y - a.y)
      if (!a.shown || !b.shown || l < 60 || l > 420 || a.near3d + b.near3d < 0.9) return false
      return all.every((o) => {
        if (o === a || o === b || !o.shown) return true
        const t = ((o.x - a.x) * (b.x - a.x) + (o.y - a.y) * (b.y - a.y)) / (l * l)
        const off = Math.abs((o.x - a.x) * (b.y - a.y) - (o.y - a.y) * (b.x - a.x)) / l
        return t < 0.2 || t > 0.8 || off > o.r + 0.11 * l + 3
      })
    }
    const pairs = { linked: [] as [Item, Item][], apart: [] as [Item, Item][] }
    for (const [i, a] of all.entries())
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j] as Item
        if (clear(a, b)) (a.near.includes(j) ? pairs.linked : pairs.apart).push([a, b])
      }
    const shot = await canvasOf(page).screenshot()
    const [linked, apart] = [
      await inkBetween(page, shot, pairs.linked),
      await inkBetween(page, shot, pairs.apart),
    ]
    expect(linked.length).toBeGreaterThan(10)
    const seen = linked.filter((v) => v >= 20).length
    expect(seen / linked.length, linked.join(' ')).toBeGreaterThanOrEqual(0.8)
    // Where nothing links them there is as a rule no line (another link may pass there).
    const middle = apart.sort((a, b) => a - b)[Math.floor(apart.length / 2)] as number
    expect(middle, apart.join(' ')).toBeLessThan(10)
  })

test.describe('what moves is seen', () => {
  test.use({ reducedMotion: 'no-preference' })
  test('the lights on the links of the node picked are seen moving, on those links and nowhere else', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    // Without the turn, the lights are all that moves once the camera is there.
    await page.addInitScript(() => localStorage.setItem('rscb.graphSpin', 'off'))
    await page.goto(`${GRAPH}?inspect=p%3Apricing%2Fpersona`)
    await settled(page)
    await expect(canvasOf(page)).toHaveAttribute('data-moving', 'false')
    await expect.poll(async () => Number(await canvasOf(page).getAttribute('data-pulses'))).toBeGreaterThan(0)
    // The names have come in.
    await page.waitForTimeout(1500)
    const all = await items(page)
    const it = all.find((x) => x.key === 'p:pricing/persona') as Item
    const ways = it.near.map((j) => all[j] as Item).filter((x) => x.shown)
    const shots: string[] = []
    for (let k = 0; k < 4; k++) {
      shots.push((await canvasOf(page).screenshot()).toString('base64'))
      await page.waitForTimeout(350)
    }
    const moved = await page.evaluate(
      async ({ shots, it, ways }) => {
        const pictures = await Promise.all(
          shots.map(async (src) => {
            const img = new Image()
            img.src = `data:image/png;base64,${src}`
            await img.decode()
            const c = document.createElement('canvas')
            c.width = img.width
            c.height = img.height
            const ctx = c.getContext('2d') as CanvasRenderingContext2D
            ctx.drawImage(img, 0, 0)
            return ctx.getImageData(0, 0, c.width, c.height)
          }),
        )
        const [first, ...rest] = pictures as [ImageData, ...ImageData[]]
        let on = 0
        let off = 0
        for (const p of rest)
          for (let k = 0; k < first.data.length; k += 4) {
            const d = Math.max(
              ...[0, 1, 2].map((c) => Math.abs((p.data[k + c] as number) - (first.data[k + c] as number))),
            )
            if (d < 40) continue
            const [x, y] = [(k / 4) % first.width, Math.floor(k / 4 / first.width)]
            const near = ways.some((w) => {
              const [dx, dy] = [w.x - it.x, w.y - it.y]
              const l = Math.hypot(dx, dy)
              const t = ((x - it.x) * dx + (y - it.y) * dy) / (l * l)
              return t > -0.1 && t < 1.1 && Math.abs((x - it.x) * dy - (y - it.y) * dx) / l < 0.13 * l + 6
            })
            if (near) on++
            else off++
          }
        return { on, off }
      },
      { shots, it, ways },
    )
    expect(moved.on, JSON.stringify(moved)).toBeGreaterThan(30)
    expect(moved.off, JSON.stringify(moved)).toBe(0)
  })

  test('the wheel while the camera flies to many more nodes loses none of them', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
    await page.addInitScript(() => localStorage.setItem('rscb.graphSpin', 'off'))
    await page.goto(`${GRAPH}?n=10`)
    await settled(page)
    const b = await boxOf(page)
    await page.mouse.move(b.x + b.width / 2, b.y + b.height - 40)
    const number = page.getByRole('spinbutton', { name: 'Groups drawn' })
    await number.fill('1000')
    // The wheel turns in the very picture in which the thousand begin to open.
    await canvasOf(page).evaluate((c) => {
      const w = window as unknown as { __graph: { items(): Item[] }; __wheeled?: boolean }
      const r = c.getBoundingClientRect()
      const look = () => {
        const open = (c as HTMLElement).dataset.moving === 'true'
        if (!open || w.__graph.items().filter((x) => x.shown && x.r > 0).length < 100)
          return requestAnimationFrame(look)
        w.__wheeled = true
        c.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: 30,
            clientX: r.x + r.width / 2,
            clientY: r.y + r.height / 2,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
      requestAnimationFrame(look)
    })
    await number.press('Enter')
    await expect(page).toHaveURL(/[?&]n=1000(&|$)/)
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __wheeled?: boolean }).__wheeled))
      .toBe(true)
    await expect(canvasOf(page)).toHaveAttribute('data-moving', 'false', { timeout: 15_000 })
    const shown = (await items(page)).filter((x) => x.shown)
    expect(shown.length).toBe(1000)
    expect(shown.filter((x) => !(x.r > 0)).length, 'nodes with no place in the picture').toBe(0)
  })
})

test('3D and Flat keep the keyboard on the button pressed', async ({ page, context, baseURL }) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
  await page.goto(GRAPH)
  await settled(page)
  const flat = page.getByRole('button', { name: 'Flat', exact: true })
  const deep = page.getByRole('button', { name: '3D', exact: true })
  await flat.focus()
  await page.keyboard.press('Enter')
  await expect(flat).toHaveAttribute('aria-pressed', 'true')
  await expect(flat).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(deep).toBeFocused()
  await page.keyboard.press('Space')
  await expect(deep).toHaveAttribute('aria-pressed', 'true')
  await settled(page)
  await expect(deep).toBeFocused()
  await flat.click()
  await settled(page)
  await expect(flat).toBeFocused()
})

for (const mode of ['light', 'dark'] as const)
  test(`the dot of the small communities has the colour of their nodes, in the cloud and flat, in ${mode}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
    await page.addInitScript((m) => localStorage.setItem('rscb.theme', m), mode)
    await page.goto(GRAPH)
    await settled(page)
    const dots = () =>
      page.evaluate(() => {
        const colour = (el: Element) => getComputedStyle(el).backgroundColor
        const token = (name: string) => {
          const el = document.body.appendChild(document.createElement('i'))
          el.style.backgroundColor = `var(${name})`
          const c = colour(el)
          el.remove()
          return c
        }
        const all = [...document.querySelectorAll('.com-dot-other, .com-dot-lone')]
        return {
          dots: all.map((el) => [el.classList.contains('com-dot-lone') ? 'lone' : 'other', colour(el)]),
          quiet: token('--graph-quiet'),
          other: token('--graph-node'),
          lone: token('--graph-lone'),
        }
      })
    const d = await dots()
    expect(d.dots.length).toBeGreaterThan(0)
    for (const [, c] of d.dots) expect(c).toBe(d.quiet)
    await page.getByRole('button', { name: 'Flat', exact: true }).click()
    await settled(page)
    const f = await dots()
    for (const [what, c] of f.dots) expect(c).toBe(what === 'lone' ? f.lone : f.other)
  })

test('C3: a number of the address that is not the one drawn: the nearest is drawn, and writing that one settles it', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
  const said = page.getByText('Choose from 10 to 1,000. The nearest is drawn.')
  const number = page.getByRole('spinbutton', { name: 'Groups drawn' })
  for (const [raw, n] of [
    ['-5', '10'],
    ['12.5', '13'],
    ['9999999999', '1000'],
  ] as const) {
    await page.goto(`${GRAPH}?n=${raw}`)
    await settled(page)
    await expect(number).toHaveValue(n)
    await expect(said).toBeVisible()
  }
  await page.goto(`${GRAPH}?n=5000`)
  await settled(page)
  await expect(said).toBeVisible()
  await number.fill('1000')
  await number.press('Enter')
  await expect(page).toHaveURL(/[?&]n=1000(&|$)/)
  await expect(said).toHaveCount(0)
  // Out of range again from there: the address takes the nearest, and it is said.
  await page.goto(`${GRAPH}?n=5000`)
  await settled(page)
  await number.fill('2000')
  await number.press('Enter')
  await expect(page).toHaveURL(/[?&]n=1000(&|$)/)
  await expect(said).toBeVisible()
})

for (const depth of ['3d', 'flat'])
  for (const by of ['worker', 'page'])
    test(`a picture the browser has thrown away is painted again (${depth}, painted by the ${by})`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 300 })
      await page.addInitScript((d) => localStorage.setItem('rscb.graphDepth', d), depth)
      if (by === 'page')
        await page.addInitScript(() => {
          delete (HTMLCanvasElement.prototype as { transferControlToOffscreen?: unknown })
            .transferControlToOffscreen
        })
      // What the worker paints on is only its own: it is kept at hand as it arrives, with the sheets it makes.
      else
        await page.route(/\/assets\/worker-[^/]*\.js$/, async (route) => {
          const r = await route.fetch()
          const keep = `{
            const Sheet = OffscreenCanvas
            const sheets = []
            self.OffscreenCanvas = class extends Sheet {
              constructor(w, h) { super(w, h); sheets.push(this) }
            }
            let canvas
            addEventListener('message', (e) => { if (e.data.type === 'canvas') canvas = e.data.canvas })
            self.lose = () => {
              for (const c of [canvas, ...sheets]) c.getContext('2d').reset()
              canvas.dispatchEvent(new Event('contextrestored'))
            }
          };`
          await route.fulfill({ response: r, body: keep + (await r.text()) })
        })
      await page.goto(GRAPH)
      await settled(page)
      await upToDate(page)
      const whole = await canvasOf(page).screenshot()
      // As the browser leaves it when it gives the canvas back: blank, and it says so.
      if (by === 'worker') {
        const [worker] = page.workers()
        if (!worker) throw new Error('no worker paints the graph')
        await worker.evaluate(() => (self as unknown as { lose(): void }).lose())
      } else
        await canvasOf(page).evaluate((c) => {
          ;(c as HTMLCanvasElement).getContext('2d')?.reset()
          c.dispatchEvent(new Event('contextrestored'))
        })
      await expect.poll(async () => (await canvasOf(page).screenshot()).equals(whole)).toBe(true)
    })

for (const locale of ['en', 'es'])
  test(`the name of the number keeps its words whole beside an open inspector in a small window (${locale})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', {}, { seeded: 'laws' })
    await page.addInitScript((l) => localStorage.setItem('rscb.locale', l), locale)
    for (const width of [1100, 1200, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`${GRAPH}?n=5&inspect=g%3Alaw-1`)
      await settled(page)
      const row = page.locator('.graph-amount')
      const label = (await row.locator('label').boundingBox()) as { height: number }
      expect(label.height, `at ${width}`).toBeLessThan(60)
      const [scroll, client] = await row.evaluate((el) => [el.scrollWidth, el.clientWidth])
      expect(scroll, `at ${width}`).toBeLessThanOrEqual(client as number)
    }
  })
