// What waits in all the brains, against the real server and PostgreSQL (spec rsc-brain-one-queue; local lane): somebody
// who curates four brains, with something waiting in three, reads a fifth and is not in a sixth. The counter leads to the
// list; with the keyboard alone one decision leads to the next until nothing is left; an agent's new one and another
// curator's decision move the list and the counter while it is open; and nothing of the other two brains is there.
import { type APIRequestContext, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { keepTheKey } from './key.ts'

const ADMIN = { name: 'Eric', email: 'eric@example.test', password: 'correct horse battery staple' }
const WEB = { 'x-requested-with': 'rsc-brain-web' }
const LIST = 'Waiting for you, the oldest first'

async function signedInAdmin(page: Page, baseURL: string): Promise<void> {
  await page.goto('/')
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1).toHaveText(/Set up rsc-brain|Sign in|Your brains|Hello/)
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
  await expect(page.getByRole('banner').getByRole('button', { name: /Account/ })).toBeVisible()
}

const post = async (
  r: APIRequestContext,
  path: string,
  data: unknown,
  headers: Record<string, string> = WEB,
) => {
  const res = await r.post(path, { headers, data })
  expect(res.status(), await res.text()).toBeLessThan(300)
  return res.json()
}

test('one list for what waits in all my brains, from the first decision to the last', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000)
  await signedInAdmin(page, baseURL as string)
  const admin = page.request
  const brains = {
    'q-sales': 'Sales',
    'q-legal': 'Legal',
    'q-support': 'Support',
    'q-calm': 'Calm',
    'q-read': 'Only read',
    'q-secret': 'Secret',
  }
  for (const [slug, name] of Object.entries(brains)) {
    await post(admin, '/v1/brains', { slug, name })
    await post(admin, `/v1/brains/${slug}/wiki/changes`, {
      op: 'create',
      address: 'rules',
      type: 'topic',
      title: 'The rules',
      summary: 'As they were.',
      body: 'Before.',
    })
    const r = await admin.put(`/v1/brains/${slug}/protection/rules`, {
      headers: WEB,
      data: { protected: true },
    })
    expect(r.status()).toBe(200)
  }
  const { token } = await post(admin, '/v1/me/tokens', {
    name: 'queue agent',
    perm: 'write',
    allBrains: true,
    days: 30,
  })
  const agent = { authorization: `Bearer ${token.secret}` }
  const propose = (slug: string, title: string) =>
    post(
      request,
      `/v1/brains/${slug}/proposals`,
      {
        title,
        agent: 'Claude Code',
        ops: [{ op: 'edit', address: 'rules', baseRevision: 1, body: title, reason: 'One learning.' }],
      },
      agent,
    )
  // Somebody else curates the first four with the administrator.
  const quim = await (async (): Promise<BrowserContext> => {
    const { invitations } = await post(admin, '/v1/invitations', {
      emails: ['quim@example.test'],
      brains: [
        ...['q-sales', 'q-legal', 'q-support', 'q-calm'].map((slug) => ({ slug, role: 'curator' })),
        { slug: 'q-read', role: 'reader' },
      ],
    })
    const ctx = await browser.newContext()
    await post(ctx.request, '/v1/invitations/accept', {
      token: /#token=([\w-]+)/.exec(invitations[0].link)?.[1] ?? '',
      name: 'Quim',
      password: ADMIN.password,
    })
    return ctx
  })()
  await propose('q-secret', 'S1 not to be seen')
  await propose('q-sales', 'A1 of Sales')
  await propose('q-read', 'R1 not to be seen')
  await propose('q-legal', 'B1 of Legal')
  await propose('q-support', 'C1 of Support')
  await propose('q-sales', 'A2 of Sales')

  const q = await quim.newPage()
  const seen: string[] = []
  q.on('response', async (r) => {
    if (r.url().includes('/v1/proposals?')) seen.push(await r.text().catch(() => ''))
  })
  await q.goto('/')
  const counter = q.getByRole('banner').getByRole('link', { name: /^To review in all/ })
  await expect(counter).toHaveAccessibleName(/4 pending/)
  await counter.focus()
  await q.keyboard.press('Enter')
  const items = q.getByRole('list', { name: LIST }).getByRole('listitem')
  await expect(items.getByRole('link')).toHaveText([
    'A1 of Sales',
    'B1 of Legal',
    'C1 of Support',
    'A2 of Sales',
  ])
  await expect(items.first()).toContainText('Protected page')
  await expect(items.first()).toContainText('Claude Code of Eric')

  // While it is open: an agent sends one more, and the administrator decides another.
  await propose('q-calm', 'D1 of Calm')
  await expect(items).toHaveCount(5)
  await expect(counter).toHaveAccessibleName(/5 pending/)
  const { items: hers } = await (await admin.get('/v1/proposals?brain=q-support')).json()
  const { fingerprint } = await (await admin.get(`/v1/proposals/${hers[0].id}/review`)).json()
  await post(admin, `/v1/proposals/${hers[0].id}/approve`, { fingerprint })
  await expect(items).toHaveCount(4)
  await expect(counter).toHaveAccessibleName(/4 pending/)

  // From the first to the last with the keyboard: approve, and on.
  await items.first().getByRole('link').focus()
  await q.keyboard.press('Enter')
  for (const title of ['A1 of Sales', 'B1 of Legal', 'A2 of Sales', 'D1 of Calm']) {
    await expect(q.getByRole('heading', { level: 1, name: title })).toBeFocused()
    // A2 was written before A1 was approved: it is an old edit now, which is looked at and sent back.
    if (title === 'A2 of Sales') {
      await q.keyboard.press('r')
      await q.keyboard.type('Superseded.')
      const back = q.getByRole('button', { name: 'Return', exact: true })
      await back.focus()
    } else {
      await expect(q.getByRole('button', { name: 'Approve all' })).toBeVisible()
      await q.keyboard.press('a')
      await expect(q.getByRole('button', { name: 'Approve all' })).toBeFocused()
    }
    await q.keyboard.press('Enter')
    await expect(q.locator('main .result')).toBeFocused()
    await expect(q.locator('main .onward a')).toHaveText(
      title === 'D1 of Calm' ? 'Back to the list' : 'Next proposal →',
    )
    await q.keyboard.press('n')
  }
  await expect(q.locator('main [data-state="empty"]')).toContainText('The last one was decided on')
  await expect(counter).toHaveCount(0)
  const page1 = await request.get('/v1/brains/q-legal/pages/rules', { headers: agent })
  expect((await page1.json()).page.body).toBe('B1 of Legal')
  // Nothing of the brains Quim does not curate went over the wire.
  expect(seen.length).toBeGreaterThan(4)
  expect(seen.join('\n')).not.toMatch(/not to be seen|q-read|q-secret|Secret|Only read/)
  await quim.close()
  // The other two are the administrator's to decide: the tests after this one find nothing waiting.
  const { items: left } = await (await admin.get('/v1/proposals')).json()
  expect(left.map((p: { title: string }) => p.title)).toEqual(['S1 not to be seen', 'R1 not to be seen'])
  for (const p of left) {
    const seenNow = await (await admin.get(`/v1/proposals/${p.id}/review`)).json()
    await post(admin, `/v1/proposals/${p.id}/return`, {
      fingerprint: seenNow.fingerprint,
      comment: 'Not now.',
    })
  }
})
