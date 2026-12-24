// Spec B6 «Home: mis cerebros» (T014, PR18) and home-brains: a card per brain with its portrait, its purpose, my
// role, its pages, entries and use, what waits for review and the last activity; a greeting that says what waits; the count of proposals waiting for me in the
// top bar; «Create brain» for whoever may; «Connect your agent» always; and, for an administrator still
// alone in the installation, the way to invite people.
import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import { expect, INVITE, noSideScroll, PASSWORD, scenario, test } from './fixture.ts'

const card = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) })

// The middle of a portrait, where the link of its card lies over it.
const middle = async (page: Page, name: string): Promise<[number, number]> => {
  const box = await card(page, name).locator('.sky').boundingBox()
  assert.ok(box)
  return [box.x + box.width / 2, box.y + box.height / 2]
}

test.describe('the cards', () => {
  test('each brain says what it is for, my role, its size, its use, what waits and when it last moved', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    const growth = card(page, 'Growth')
    await expect(growth).toContainText('What we learn about audience, retention and intros.')
    await expect(growth).toContainText('curator')
    await expect(growth).toContainText('300 pages')
    await expect(growth).toContainText('1,284 entries')
    await expect(growth).toContainText(/\d+ quer(y|ies) in 7 days/)
    await expect(growth).toContainText('3 proposals to review')
    await expect(growth).toContainText(/Last activity/)
    // It draws itself, and the drawing says nothing that is not in words.
    await expect(growth.locator('.sky[aria-hidden="true"] canvas[data-painted]')).toHaveCount(1)
    // An archived brain is put away, and still there.
    await expect(page.getByRole('link', { name: 'Legal archive' })).toBeHidden()
    await page.getByText('1 archived brain').click()
    await expect(card(page, 'Legal archive')).toContainText('archived')
    // The whole card opens the brain: also its portrait.
    await page.mouse.click(...(await middle(page, 'Growth')))
    await expect(page).toHaveURL(/\/b\/growth$/)
  })

  test('it greets with what waits, which leads to it, and how today goes', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    const greeting = page.locator('.greeting')
    await expect(greeting).toContainText('Hello, Eric.')
    await expect(greeting).toContainText(/quer(y|ies) today/)
    await expect(greeting).toContainText('3 proposals wait for your decision in Growth.')
    await greeting.getByRole('link', { name: '3 proposals wait for your decision' }).click()
    await expect(page).toHaveURL(/\/b\/growth\/proposals$/)
  })

  test('who does not curate a brain is told it counts only their own queries, and decides nothing', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/')
    await expect(card(page, 'Growth')).toContainText(/quer(y|ies) of yours in 7 days/)
    await expect(page.locator('.greeting')).not.toContainText('decision')
  })

  test('the names come first: the portraits and the use are not shown as nothing meanwhile', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'signed-in', { portraits: 'loading' })
    await page.goto('/')
    const growth = card(page, 'Growth')
    await expect(growth).toContainText('300 pages')
    await expect(growth).not.toContainText('in 7 days')
    await expect(page.locator('.greeting')).not.toContainText('today')
    await s.state('portraits', 'error')
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('The portraits and the queries could not be loaded.')
    await expect(growth).not.toContainText('in 7 days')
    await s.state('portraits', 'normal')
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
    await expect(growth).toContainText('in 7 days')
  })

  test('pointing at a portrait names its largest areas; the keyboard does too', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    const growth = card(page, 'Growth')
    await expect(growth.locator('canvas[data-painted]')).toHaveCount(1)
    await expect(growth.locator('.names span')).toHaveCount(0)
    await page.mouse.move(...(await middle(page, 'Growth')))
    await expect(growth.locator('.names b').first()).toBeVisible()
    await page.mouse.move(0, 0)
    await expect(growth.locator('.names span')).toHaveCount(0)
    await growth.getByRole('link', { name: 'Growth' }).focus()
    await expect(growth.locator('.names b').first()).toBeVisible()
  })

  test('a brain pinned goes first, and stays so', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    const names = page.getByRole('list', { name: 'Your brains' }).getByRole('heading')
    await expect(names).toHaveText(['Growth', 'Support'])
    const pin = page.getByRole('button', { name: 'Pin Support first' })
    await pin.click()
    await expect(names).toHaveText(['Support', 'Growth'])
    await expect(pin).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(names).toHaveText(['Support', 'Growth'])
    await pin.click()
    await expect(names).toHaveText(['Growth', 'Support'])
  })

  test('many brains are found by name; none with it says so and leads back', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    await page.goto('/')
    const find = page.getByRole('searchbox', { name: 'Find a brain by its name' })
    await find.fill('GROW')
    const shown = page.getByRole('list', { name: 'Your brains' }).getByRole('heading')
    await expect(shown).toHaveText(['Growth'])
    await find.fill('zzz')
    await expect(page.getByText('No brain is called “zzz”.')).toBeVisible()
    await page.getByRole('button', { name: 'Show them all' }).click()
    await expect(shown.first()).toBeVisible()
    await expect(find).toHaveValue('')
  })

  test('they are looked for by name from nine on, not with eight', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    let n = 8
    await page.route('**/v1/brains', async (route) => {
      const r = await route.fetch()
      const { brains } = (await r.json()) as { brains: { status: string }[] }
      await route.fulfill({
        response: r,
        json: { brains: brains.filter((b) => b.status !== 'archived').slice(0, n) },
      })
    })
    const cards = page.getByRole('list', { name: 'Your brains' }).getByRole('heading')
    const find = page.getByRole('searchbox', { name: 'Find a brain by its name' })
    await page.goto('/')
    await expect(cards).toHaveCount(8)
    await expect(find).toHaveCount(0)
    n = 9
    await page.reload()
    await expect(cards).toHaveCount(9)
    await expect(find).toBeVisible()
  })

  test('the latest says who did what, where and when', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    const latest = page.getByRole('region', { name: 'The latest' }).getByRole('listitem')
    await expect(latest).toHaveCount(5)
    await expect(latest.first()).toContainText('Eric with Claude Code')
    await expect(latest.first()).toContainText('audience/retention and 13 more')
    await expect(latest.first()).toContainText('Growth')
    // It opens what it names, when there is something to open.
    await expect(latest.nth(1).getByRole('link')).toHaveCount(0)
    await latest.first().getByRole('link', { name: 'audience/retention' }).click()
    await expect(page).toHaveURL(/\/b\/growth\/pages\/audience\/retention$/)
  })

  test('it moves only in view, and never with reduced motion', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    const first = page.locator('.sky canvas').first()
    const picture = () => first.evaluate((c: HTMLCanvasElement) => c.toDataURL())
    await page.goto('/')
    await expect(first).toHaveAttribute('data-painted', '')
    const still = await picture()
    await page.waitForTimeout(400)
    expect((await picture()) === still).toBe(true)
    await expect(page.locator('canvas[data-moving]')).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(async () => (await picture()) === still).toBe(false)
    // Of more than sixty, only those in the window.
    await expect.poll(() => page.locator('canvas[data-moving]').count()).toBeLessThan(12)
    await page.locator('.brain').nth(50).scrollIntoViewIfNeeded()
    await expect(first).not.toHaveAttribute('data-moving', '')
  })

  test('asked for less motion while it moves, each portrait ends in its still picture', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    const first = page.locator('.sky canvas').first()
    const picture = () => first.evaluate((c: HTMLCanvasElement) => c.toDataURL())
    await page.goto('/')
    await expect(first).toHaveAttribute('data-painted', '')
    const still = await picture()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(async () => (await picture()) === still).toBe(false)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('canvas[data-moving]')).toHaveCount(0)
    await expect.poll(async () => (await picture()) === still).toBe(true)
  })

  test('a browser that loses what was painted gets the portraits again, with all they are made of', async ({
    page,
    context,
    baseURL,
  }) => {
    // Every canvas of the page, also the ones that are never in it: they are lost together.
    await page.addInitScript(() => {
      const all: HTMLCanvasElement[] = []
      const make = document.createElement.bind(document)
      document.createElement = ((name: string, o?: ElementCreationOptions) => {
        const el = make(name, o)
        if (el instanceof HTMLCanvasElement) all.push(el)
        return el
      }) as typeof document.createElement
      Object.assign(window, {
        lose: () => {
          const lost = new Set([...all, ...document.querySelectorAll('canvas')])
          for (const c of lost) c.getContext('2d')?.reset()
          for (const c of lost) c.dispatchEvent(new Event('contextrestored'))
        },
      })
    })
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    const first = page.locator('.sky canvas').first()
    const picture = () => first.evaluate((c: HTMLCanvasElement) => c.toDataURL())
    await page.goto('/')
    await expect(first).toHaveAttribute('data-painted', '')
    const before = await picture()
    const lose = () => page.evaluate(() => (window as unknown as { lose(): void }).lose())
    await lose()
    await expect.poll(async () => (await picture()) === before).toBe(true)
    // Lost on another page of the web, they are there on the way back.
    await page.getByRole('list', { name: 'Your brains' }).getByRole('link').first().click()
    await expect(page.locator('.sky canvas')).toHaveCount(0)
    await lose()
    await page.goBack()
    await expect(first).toHaveAttribute('data-painted', '')
    await expect.poll(async () => (await picture()) === before).toBe(true)
  })

  test('the use, the portraits and the latest come again with the figures, without opening anew', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.clock.install()
    await scenario(context, baseURL as string, 'signed-in')
    let uses = 0
    await page.route('**/v1/home?*', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      for (const b of body.brains) b.week[6].uses = b.slug === 'growth' ? uses : 0
      if (uses) body.latest[0].label = 'Direct edit: audience/just-now'
      await route.fulfill({ json: body })
    })
    await page.goto('/')
    await expect(page.locator('.greeting')).toContainText('You have made no queries today.')
    const canvas = await card(page, 'Growth').locator('canvas').elementHandle()
    uses = 5000
    await page.clock.fastForward(30_000)
    await expect(page.locator('.greeting')).toContainText('5,000 queries today')
    await expect(page.getByRole('region', { name: 'The latest' })).toContainText('audience/just-now')
    expect(await canvas?.evaluate((c) => c.isConnected)).toBe(true)
  })

  test('nothing waiting: no counter in the top bar', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Growth' })).toBeVisible()
    await expect(page.getByRole('banner').getByRole('link', { name: /to review/ })).toHaveCount(0)
  })

  test('at 320 px the cards fit, nothing scrolls sideways', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in', { home: 'much-data' })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/')
    await expect(page.getByText('62 active brains')).toBeVisible()
    await noSideScroll(page)
  })
})

test.describe('create a brain', () => {
  test('an administrator alone creates the first brain and lands on its overview', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible()
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Onboarding emails')
    // The address follows the name until the person edits it.
    await expect(dialog.getByLabel('Address')).toHaveValue('onboarding-emails')
    await dialog.getByLabel('What it is for').fill('What we learn about the first week.')
    await dialog.getByRole('button', { name: 'Create brain' }).click()
    await expect(page).toHaveURL(/\/b\/onboarding-emails$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Onboarding emails' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'First steps' })).toBeVisible()
  })

  test('a name already taken is said next to the address, and what was typed stays', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    await page.getByRole('button', { name: 'Create brain' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Growth')
    await dialog.getByLabel('What it is for').fill('Kept.')
    await dialog.getByRole('button', { name: 'Create brain' }).click()
    await expect(dialog.getByText('A brain named "growth" already exists.')).toBeVisible()
    await expect(dialog.getByLabel('Address')).toBeFocused()
    await expect(dialog.getByLabel('What it is for')).toHaveValue('Kept.')
  })

  // Walked by keyboard (PR18): Enter in the last field creates the brain, as in the others.
  test('Enter in "What it is for" creates the brain', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Support desk')
    await dialog.getByLabel('What it is for').fill('How customers get unstuck.')
    await dialog.getByLabel('What it is for').press('Enter')
    await expect(page).toHaveURL(/\/b\/support-desk$/)
  })

  test('a person who may not create brains is not offered to', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Growth' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create brain' })).toHaveCount(0)
  })
})

test.describe('connect your agent', () => {
  test('always there; leads to the page with the command of each agent for this installation', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'member')
    await page.goto('/')
    await page.getByRole('main').getByRole('link', { name: 'Connect your agent' }).click()
    await expect(page).toHaveURL(/\/connect$/)
    const panel = page.getByRole('tabpanel', { name: 'Claude Code' })
    await expect(panel.locator('pre.command').first()).toContainText(
      'claude mcp add --transport http rsc-brain https://brain.example.test/mcp',
    )
    await page.getByRole('tab', { name: 'Codex' }).click()
    await expect(page.getByRole('tabpanel', { name: 'Codex' }).locator('pre.command').first()).toContainText(
      'codex mcp add rsc-brain',
    )
    await expect(page.getByRole('region', { name: 'How to check it works' })).toBeVisible()
    // Back home, where it started.
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Your brains' })).toBeVisible()
  })
})

test.describe('a token instead', () => {
  test('«Connect your agent» offers a token for agents without the browser sign-in, shown once', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    await page.getByRole('main').getByRole('link', { name: 'Connect your agent' }).first().click()
    const instead = page.getByRole('region', { name: 'Token connection' })
    await expect(instead).toContainText('shown once')
    await instead.getByRole('button', { name: 'Create a token' }).click()
    const copy = instead.getByRole('button', { name: 'Copy the token' })
    await expect(copy).toBeFocused()
    const once = instead.getByRole('region', { name: 'Your new token' })
    await expect(once.locator('pre.command').first()).toContainText('rscb_')
    await expect(instead).toContainText('all your brains')
    await expect(instead).toContainText('every brain you are a member of')
    const secret = String(await once.locator('pre.command').first().textContent()).trim()
    // Leaving the page is enough: coming back, the token is gone.
    await page.goBack()
    await page.goForward()
    await expect(page.getByRole('heading', { level: 1, name: 'Connect your agent' })).toBeVisible()
    await expect(page.getByText(secret)).toHaveCount(0)
    const kept = await page.evaluate(
      () =>
        JSON.stringify({ ...sessionStorage }) +
        JSON.stringify({ ...localStorage }) +
        location.href +
        JSON.stringify(history.state),
    )
    expect(kept).not.toContain(secret)
  })
})

test.describe('invite people from home', () => {
  test('an administrator alone in the installation is offered to invite people', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    // The setup made only them.
    await page.getByRole('link', { name: 'Invite people' }).first().click()
    await expect(page).toHaveURL(/\/people$/)
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible()
  })

  test('B05: on the first start at localhost, the step that invites people says the links reach nobody else', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'alone', {}, { publicUrl: 'http://localhost:8090' })
    await page.goto('/')
    const step = page.locator('[data-state="empty"] .steps li').filter({ hasText: /invite/i })
    await expect(step.locator('.local-only')).toContainText('This installation runs on this machine only')
  })

  test('B05: on a server with a domain, the first start invites with no such warning', async ({
    page,
    context,
    baseURL,
  }) => {
    await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await expect(page.locator('[data-state="empty"]')).toBeVisible()
    await expect(page.locator('[data-state="empty"] .local-only')).toHaveCount(0)
  })

  test('someone joins while the web is open: back on home (no reload) the panel is gone', async ({
    page,
    context,
    baseURL,
  }) => {
    const s = await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Onboarding')
    await dialog.getByRole('button', { name: 'Create brain' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Onboarding' })).toBeVisible()
    await page.getByRole('link', { name: 'All brains', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Invite people' })).toBeVisible()
    await page.getByRole('link', { name: 'Onboarding' }).click()
    // Someone accepts an invitation elsewhere.
    const res = await fetch(`${baseURL}/v1/invitations/accept`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-requested-with': 'rsc-brain-web',
        'x-fixture-scenario': s.id,
      },
      body: JSON.stringify({ token: INVITE, name: 'Marta', password: PASSWORD }),
    })
    expect(res.status).toBe(201)
    await page.getByRole('link', { name: 'All brains', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Onboarding' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Invite people' })).toHaveCount(0)
  })

  test('closed, the offer never comes back', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'alone')
    await page.goto('/')
    await page.getByRole('button', { name: 'Create brain' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create a brain' })
    await dialog.getByLabel('Name').fill('Onboarding')
    await dialog.getByRole('button', { name: 'Create brain' }).click()
    await page.getByRole('link', { name: 'All brains', exact: true }).click()
    const offer = page.getByRole('region', { name: 'Invite people' })
    await offer.getByRole('button', { name: 'Do not show this again' }).click()
    await expect(offer).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('link', { name: 'Onboarding' })).toBeVisible()
    await expect(offer).toHaveCount(0)
  })

  test('once someone else has joined, home no longer asks', async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, 'signed-in')
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Growth' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Invite people' })).toHaveCount(0)
  })
})

// F1-PR13: with a long address (rsc-factory's brain.<its domain>) the command of «Get started» wrapped in a
// muddle: a word was split on spaces only, so «user» and the next command were one block and «--scope» came
// after «user». Each command is its own line; a long one wraps at its spaces, and the copy is the command.
test.describe('Get started: the command to connect an agent', () => {
  const LONG = 'https://brain.factory.a-rather-long-company-name.example.test'
  for (const width of [320, 1280])
    test(`at ${width} px a long address wraps cleanly, in reading order, and the copy is the command`, async ({
      page,
      context,
      baseURL,
    }) => {
      await scenario(context, baseURL as string, 'alone', {}, { publicUrl: LONG })
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL as string })
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      const block = page.locator('pre.command').first()
      await expect(block).toContainText(`${LONG}/mcp`)
      // Every word, top to bottom and left to right in the order of the command.
      const words = await block.locator('.word').evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect()
          return { text: e.textContent ?? '', top: Math.round(r.top), left: Math.round(r.left) }
        }),
      )
      const command = `claude mcp add --transport http rsc-brain ${LONG}/mcp --scope user\nclaude mcp login rsc-brain`
      assert.deepEqual(
        words.map((w) => w.text),
        command.split(/\s+/),
      )
      for (let i = 1; i < words.length; i++) {
        const [a, b] = [words[i - 1], words[i]] as [(typeof words)[0], (typeof words)[0]]
        assert.ok(b.top > a.top || (b.top === a.top && b.left > a.left), `${a.text} then ${b.text}`)
      }
      // The second command starts a line of its own.
      const login = words.findIndex((w) => w.text === 'login') - 2
      assert.ok(
        (words[login]?.top ?? 0) > (words[login - 1]?.top ?? 0),
        'claude mcp login starts its own line',
      )
      // Nothing sticks out of the block, and the page does not scroll sideways.
      const fits = await block.evaluate((el) => el.scrollWidth <= el.clientWidth)
      assert.equal(fits, true)
      await noSideScroll(page)
      await page.getByRole('button', { name: 'Copy the command' }).click()
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command)
      if (width === 320) await page.screenshot({ path: 'test-results/get-started-320.png', fullPage: true })
    })
})

// Closing review C2: the totals count the brains in use and say so; the archived ones are counted where they are.
test('the totals count the active brains and say so; the archived ones are told apart', async ({
  page,
  context,
  baseURL,
}) => {
  await scenario(context, baseURL as string, 'signed-in')
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto('/')
  await expect(page.getByText('2 active brains')).toBeVisible()
  await expect(page.getByText('1 archived brain')).toBeVisible()
})
