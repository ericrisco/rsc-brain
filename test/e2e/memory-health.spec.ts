// Memory health against the real server and PostgreSQL (spec learning-memory E, plan T029; CA-E1, E2, E5, E6): an
// agent works in two sessions of the same day — one closes saying what it used, the other marks an entry misleading
// and closes without the lists — and the curator reads the panel in the web. Every figure the web shows is the API's
// (plan §11.X H8: a subset of the same day; the three-week figures are proven on the World clock). The links of what
// misled lead to correcting, editing and forgetting the entry. What several agents used and repeated is a candidate to a
// page, and leaves the list when a page cites it (spec A5, CA-E7, A22). With SHOTS_DIR set, it leaves pictures in light and
// dark there.
import AxeBuilder from '@axe-core/playwright'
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
  await page.getByRole('link', { name: 'Health', exact: true }).first().click()
  await page.getByRole('link', { name: 'Memory use', exact: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Memory use' })).toBeVisible()
  const figures = page.getByRole('region', { name: 'Key figures' })
  await expect(figures.getByText(`${Math.round((api.usage.rate ?? 0) * 100)}%`)).toBeVisible()
  await expect(figures.getByText(`${api.usage.used} of ${api.usage.shown} items`)).toBeVisible()
  await expect(figures.locator('li').nth(1).locator('.tile-n')).toHaveText(String(api.sessions.undeclared))
  await expect(figures.locator('li').nth(2).locator('.tile-n')).toHaveText(
    String(api.moved.entries + api.moved.pages),
  )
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

// Closing review T2-T3 and T2-R4: with sessions that read by context, search and a page, every row of the three cuts in
// the web is the API's (used of shown, and the rate), and a page that misled opens the page itself.
test('the cuts in the web are the API’s, row by row; a page that misled opens the page', async ({
  page,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  const made = await page.request.post(`/v1/brains/${SLUG}/wiki/changes`, {
    headers: WEB,
    data: {
      op: 'create',
      address: 'release-guide',
      type: 'topic',
      title: 'Release guide',
      summary: 'How releases ship.',
      body: 'Releases ship on Tuesdays after two reviews.',
      links: [],
    },
  })
  expect(made.status(), await made.text()).toBe(201)
  const pageId = ((await made.json()) as { page: { page: { id: string } } }).page.page.id
  const t = await page.request.post('/v1/me/tokens', {
    headers: WEB,
    data: { name: 'e2e memory agent 2', perm: 'write', brains: [SLUG], days: 30 },
  })
  const agent = {
    authorization: `Bearer ${((await t.json()) as { token: { secret: string } }).token.secret}`,
  }
  const open = async () =>
    (
      (await (
        await page.request.post(`/v1/brains/${SLUG}/sessions`, { headers: agent, data: { purpose: 'work' } })
      ).json()) as { session: { id: string } }
    ).session.id
  const s3 = await open()
  await page.request.get(`/v1/brains/${SLUG}/context?session=${s3}`, { headers: agent })
  await page.request.get(`/v1/search?q=Releases&brains=${SLUG}&session=${s3}`, { headers: agent })
  await page.request.get(`/v1/brains/${SLUG}/pages/release-guide?session=${s3}`, { headers: agent })
  const rated = await page.request.post(`/v1/brains/${SLUG}/ratings`, {
    headers: agent,
    data: { item: pageId, verdict: 'misleading', note: 'Releases moved to Wednesdays.', session: s3 },
  })
  expect(rated.status(), await rated.text()).toBe(201)
  expect(
    (
      await page.request.post(`/v1/sessions/${s3}/summary`, {
        headers: agent,
        data: { content: 'Read around.', used: [ids.b] },
      })
    ).status(),
  ).toBe(201)

  type Cut = { key: string; used: number; shown: number; rate: number | null }
  const api = (await (
    await page.request.get(`/v1/brains/${SLUG}/memory/health`, { headers: WEB })
  ).json()) as { usage: { byType: Cut[]; byVia: Cut[]; byOrigin: Cut[] } }
  await page.goto(`/b/${SLUG}/memory`)
  await expect(page.getByRole('heading', { level: 1, name: 'Memory use' })).toBeVisible()
  const want = (cuts: Cut[]) =>
    cuts
      .map((c) =>
        [`${c.used} of ${c.shown}`, c.rate === null ? '-' : `${Math.round(c.rate * 100)}%`].join(' | '),
      )
      .sort()
  for (const [name, cuts] of [
    ['By type', api.usage.byType],
    ['By how it was found', api.usage.byVia],
    ['By origin', api.usage.byOrigin],
  ] as const) {
    const rows = page.getByRole('table', { name, exact: true }).locator('tbody tr')
    await expect(rows).toHaveCount(cuts.length)
    const seen = (
      await rows.evaluateAll((trs) =>
        trs.map((tr) => {
          const td = [...tr.querySelectorAll('td')].map((x) => (x.textContent ?? '').trim())
          return [td[0], td[1]?.includes('%') ? td[1] : '-'].join(' | ')
        }),
      )
    ).sort()
    expect(seen, name).toEqual(want(cuts))
  }
  // More than one row somewhere, so the comparison is not of a single line.
  expect(api.usage.byVia.length + api.usage.byOrigin.length + api.usage.byType.length).toBeGreaterThan(3)
  const types = await page
    .getByRole('table', { name: 'By type', exact: true })
    .locator('tbody th')
    .allTextContents()
  expect(types.sort()).toEqual(api.usage.byType.map((c) => c.key).sort())

  const link = page
    .getByRole('region', { name: 'What misled agents' })
    .getByRole('link', { name: 'Release guide', exact: true })
  await expect(link).toHaveAttribute('href', `/b/${SLUG}/pages/release-guide#evidence`)
  await link.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Release guide' })).toBeVisible()
})

test('the candidates and the most useful are the API’s; a page that cites a candidate takes it off the list', async ({
  page,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  const candidates = page.getByRole('region', { name: 'Candidates to a page' })
  await page.goto(`/b/${SLUG}/memory`)
  await expect(candidates.getByText('Nothing has been used enough to be a candidate yet.')).toBeVisible()
  await expect(candidates.getByText('Nobody has to approve them')).toHaveCount(0)

  // Two agents of their own accounts use it in two sessions each, and one says it again.
  const entry = { type: 'fact', title: 'Reviews need two people', content: 'Reviews need two people.' }
  for (const name of ['Iris', 'Juno']) {
    const made = await page.request.post('/v1/admin/services', {
      headers: WEB,
      data: { name, brains: [{ slug: SLUG, role: 'contributor' }] },
    })
    expect(made.status(), await made.text()).toBe(201)
    const headers = {
      authorization: `Bearer ${((await made.json()) as { key: { secret: string } }).key.secret}`,
    }
    for (const again of [false, true]) {
      const s = await page.request.post(`/v1/brains/${SLUG}/sessions`, { headers, data: { purpose: 'work' } })
      const session = ((await s.json()) as { session: { id: string } }).session.id
      await page.request.get(`/v1/entries/${ids.b}?session=${session}`, { headers })
      if (again)
        expect(
          (
            await page.request.post(`/v1/brains/${SLUG}/entries`, { headers, data: { ...entry, session } })
          ).ok(),
        ).toBe(true)
      const closed = await page.request.post(`/v1/sessions/${session}/summary`, {
        headers,
        data: { content: 'Reviewed.', used: [ids.b] },
      })
      expect(closed.status(), await closed.text()).toBe(201)
    }
  }
  type Useful = {
    candidates: {
      count: number
      items: { id: string; title: string; type: string; usefulness: number; sessions: number }[]
    }
    mostUseful: { title: string; usefulness: number }[]
  }
  const health = async () =>
    (await (await page.request.get(`/v1/brains/${SLUG}/memory/health`, { headers: WEB })).json()) as Useful
  const api = await health()
  expect(api.candidates.items.map((x) => x.id)).toEqual([ids.b])
  await page.reload()
  await expect(candidates.locator('.sec-meta')).toHaveText(String(api.candidates.count))
  await expect(
    candidates.getByText('Nobody has to approve them: an agent takes them to the wiki.'),
  ).toBeVisible()
  await expect(candidates.locator('.list-title a')).toHaveText(api.candidates.items.map((x) => x.title))
  const two = (n: number) => String(Math.round(n * 100) / 100)
  await expect(candidates.locator('.meta')).toHaveText(
    api.candidates.items.map(
      (x) => `${x.type} · usefulness ${two(x.usefulness)} of 2 · used in ${x.sessions} sessions`,
    ),
  )
  const useful = page.getByRole('region', { name: 'Most useful' })
  expect(api.mostUseful.length).toBeGreaterThan(1)
  await expect(useful.locator('.list-title a')).toHaveText(api.mostUseful.map((x) => x.title))
  await expect(useful.locator('.meta')).toHaveText(
    api.mostUseful.map((x) => `usefulness ${two(x.usefulness)} of 2 · How agents rated it`),
  )

  // Contrast on light and on dark, and a phone without scrolling sideways.
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    const r = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()
    expect(
      r.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' '))),
      colorScheme,
    ).toEqual([])
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await shot(page, 'memory-use-candidates')
  const size = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  const wide = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ])
  expect(wide[0]).toBeLessThanOrEqual(wide[1] as number)
  if (size) await page.setViewportSize(size)

  // It waits for nobody.
  await page.goto(`/b/${SLUG}/proposals`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('main').getByText(entry.title)).toHaveCount(0)
  await page.goto(`/b/${SLUG}/memory`)
  await candidates.getByRole('link', { name: entry.title }).click()
  await expect(page).toHaveURL(new RegExp(`/b/${SLUG}/journal/entries/${ids.b}$`))
  await expect(page.getByRole('heading', { level: 1, name: entry.title })).toBeVisible()

  const cited = await page.request.post(`/v1/brains/${SLUG}/wiki/changes`, {
    headers: WEB,
    data: {
      op: 'create',
      address: 'reviews',
      type: 'topic',
      title: 'Reviews',
      summary: 'How reviews go.',
      body: 'Two people review each change.',
      sources: [{ entryId: ids.b }],
    },
  })
  expect(cited.status(), await cited.text()).toBe(201)
  expect((await health()).candidates).toEqual({ count: 0, items: [] })
  await page.goto(`/b/${SLUG}/memory`)
  await expect(candidates.getByText('Nothing has been used enough to be a candidate yet.')).toBeVisible()
})
