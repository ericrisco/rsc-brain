// Memory health against the real server and PostgreSQL (spec learning-memory E, plan T029; CA-E1, E2, E5, E6): an
// agent works in two sessions of the same day — one closes saying what it used, the other marks an entry misleading
// and closes without the lists — and the curator reads the panel in the web. Every figure the web shows is the API's
// (plan §11.X H8: a subset of the same day; the three-week figures are proven on the World clock). The links of what
// misled lead to correcting, editing and forgetting the entry. With SHOTS_DIR set, it leaves pictures in light and
// dark there.
import { expect, type Page, test } from '@playwright/test'
import { keepTheKey } from './key.ts'

const ADMIN = { name: 'Eric', email: 'eric@example.test', password: 'correct horse battery staple' }
const WEB = { 'x-requested-with': 'rsc-brain-web' }
const SLUG = 'memory-e2e'
const SHOTS = process.env.SHOTS_DIR ?? ''

test.describe.configure({ mode: 'serial' })

async function signedInAdmin(page: Page, baseURL: string): Promise<void> {
  await page.goto('/')
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1).toHaveText(/Set up rsc-brain|Sign in|Your brains/)
  const where = await h1.textContent()
  if (where === 'Set up rsc-brain') {
    await page.getByLabel('Name of this installation').fill('rsc-brain')
    await page.getByLabel('Address people open').fill(baseURL)
    await page.getByLabel('Your name').fill(ADMIN.name)
    await page.getByLabel('Your email').fill(ADMIN.email)
    await page.getByLabel('Password', { exact: true }).fill(ADMIN.password)
    await page.getByRole('button', { name: 'Set up and sign in' }).click()
    await keepTheKey(page)
  } else if (where === 'Sign in') {
    await page.getByLabel('Email').fill(ADMIN.email)
    await page.getByLabel('Password').fill(ADMIN.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Your brains' })).toBeVisible()
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  // The sheet scrolls inside the frame: a tall window shows the whole panel in one picture.
  const size = page.viewportSize()
  await page.setViewportSize({ width: 1280, height: 2600 })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png`, fullPage: true })
  }
  await page.emulateMedia({ colorScheme: 'light' })
  if (size) await page.setViewportSize(size)
}

type Health = {
  usage: { rate: number | null; used: number; shown: number }
  sessions: { declared: number; undeclared: number }
  moved: { entries: number; pages: number }
  weeks: { week: string; used: number; shown: number; facts: number }[]
  misleading: {
    id: string
    title: string
    note: string
    links: { correct: string; edit: string; forget: string }
  }[]
  mostUsed: { id: string; title: string; for: string }[]
  awaitingReview: number
}
const ids: Record<string, string> = {}

test('an agent uses the brain in two sessions; the panel in the web shows the API’s figures', async ({
  page,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  expect(
    (
      await page.request.post('/v1/brains', { headers: WEB, data: { slug: SLUG, name: 'Memory e2e' } })
    ).status(),
  ).toBe(201)
  const t = await page.request.post('/v1/me/tokens', {
    headers: WEB,
    data: { name: 'e2e memory agent', perm: 'write', brains: [SLUG], days: 30 },
  })
  const agent = {
    authorization: `Bearer ${((await t.json()) as { token: { secret: string } }).token.secret}`,
  }
  for (const [n, title] of [
    ['a', 'Releases ship on Tuesdays'],
    ['b', 'Reviews need two people'],
    ['c', 'Lynx has no staging'],
  ] as const) {
    const r = await page.request.post(`/v1/brains/${SLUG}/entries`, {
      headers: agent,
      data: { type: 'fact', title, content: `${title}.` },
    })
    ids[n] = ((await r.json()) as { receipt: { entryId: string } }).receipt.entryId
  }
  const open = async () =>
    (
      (await (
        await page.request.post(`/v1/brains/${SLUG}/sessions`, { headers: agent, data: { purpose: 'work' } })
      ).json()) as {
        session: { id: string }
      }
    ).session.id
  const s1 = await open()
  for (const n of ['a', 'b'])
    await page.request.get(`/v1/entries/${ids[n]}?session=${s1}`, { headers: agent })
  expect(
    (
      await page.request.post(`/v1/sessions/${s1}/summary`, {
        headers: agent,
        data: { content: 'Shipped.', used: [ids.a] },
      })
    ).status(),
  ).toBe(201)
  const s2 = await open()
  await page.request.get(`/v1/entries/${ids.c}?session=${s2}`, { headers: agent })
  const rated = await page.request.post(`/v1/brains/${SLUG}/ratings`, {
    headers: agent,
    data: { item: ids.c, verdict: 'misleading', note: 'Lynx has had staging since October.', session: s2 },
  })
  expect(rated.status(), await rated.text()).toBe(201)
  expect(
    (
      await page.request.post(`/v1/sessions/${s2}/summary`, {
        headers: agent,
        data: { content: 'Only the summary.' },
      })
    ).status(),
  ).toBe(201)

  const api = (await (
    await page.request.get(`/v1/brains/${SLUG}/memory/health`, { headers: WEB })
  ).json()) as Health
  expect(api.usage).toMatchObject({ used: 1, shown: 2, rate: 0.5 })
  await page.goto(`/b/${SLUG}`)
  await page.getByRole('link', { name: 'Memory use', exact: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Memory use' })).toBeVisible()
  const figures = page.getByRole('region', { name: 'Key figures' })
  await expect(figures.getByText(`${Math.round((api.usage.rate ?? 0) * 100)}%`)).toBeVisible()
  await expect(figures.getByText(`${api.usage.used} of ${api.usage.shown} items`)).toBeVisible()
  await expect(figures.locator('li').nth(1).locator('.tile-n')).toHaveText(String(api.sessions.undeclared))
  await expect(figures.locator('li').nth(2).locator('.tile-n')).toHaveText(
    String(api.moved.entries + api.moved.pages),
  )
  await expect(figures.locator('li').nth(3).locator('.tile-n')).toHaveText(String(api.awaitingReview))
  const week = api.weeks.at(-1) as Health['weeks'][number]
  const last = page.getByRole('table', { name: 'Week by week' }).getByRole('row').last()
  await expect(last.getByRole('cell').nth(0)).toHaveText(String(week.used))
  await expect(last.getByRole('cell').nth(1)).toHaveText(String(week.shown))
  await expect(last.getByRole('cell').nth(5)).toHaveText(String(week.facts))
  const most = page.getByRole('region', { name: 'Most used' })
  await expect(most.locator('.list-title a')).toHaveText(api.mostUsed.map((m) => m.title))
  const mis = page.getByRole('region', { name: 'What misled agents' })
  await expect(mis.getByText(api.misleading[0]?.note as string)).toBeVisible()
  await shot(page, 'memory-use')
})

test('what misled leads to correcting, editing and forgetting the entry', async ({ page, baseURL }) => {
  await signedInAdmin(page, baseURL as string)
  await page.goto(`/b/${SLUG}/memory`)
  const mis = page.getByRole('region', { name: 'What misled agents' })
  await mis.getByRole('link', { name: /^Correct:/ }).click()
  await expect(page).toHaveURL(new RegExp(`/b/${SLUG}/journal/correct\\?entry=${ids.c}&note=.*&from=memory$`))
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await shot(page, 'memory-use-correct')
  await page.goBack()
  await page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: /^Edit:/ })
    .click()
  await expect(page).toHaveURL(new RegExp(`/b/${SLUG}/journal/entries/${ids.c}\\?edit=1&from=memory$`))
  await expect(page.getByRole('heading', { name: 'Lynx has no staging' }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to Memory use' })).toBeVisible()
  await page.goBack()
  await page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: /^Forget:/ })
    .click()
  await expect(page).toHaveURL(
    new RegExp(`/b/${SLUG}/journal/entries/${ids.c}\\?forget=1&why=.*&from=memory$`),
  )
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('the misleading entry says how agents rated it; Correct and Forget open with the agent’s note', async ({
  page,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  await page.goto(`/b/${SLUG}/journal/entries/${ids.c}`)
  const ev = page.getByRole('region', { name: 'How agents rated this' })
  await expect(ev.getByText('Used in 0 sessions, not used in 0, flagged misleading once.')).toBeVisible()
  await expect(ev.getByRole('table', { name: 'What each session said' })).toContainText(
    'Lynx has had staging since October.',
  )
  await shot(page, 'memory-use-evidence')
  await page.goto(`/b/${SLUG}/memory`)
  await page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: /^Correct:/ })
    .click()
  await expect(page.getByLabel('The correction', { exact: true })).toHaveValue(
    'Lynx has had staging since October.',
  )
  await page.goto(`/b/${SLUG}/memory`)
  await page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: /^Forget:/ })
    .click()
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(
    'Lynx has had staging since October.',
  )
})
