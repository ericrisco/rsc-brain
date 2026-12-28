// What an agent writes is accepted, and undone from the log, against the real server and PostgreSQL (spec
// rsc-brain-trust-valid-keys, C1, C3, C5, C9; spec learning-memory A1–A4, B2): an agent's changes apply at once and wait
// for nobody; a curator goes from the log to one and undoes it by parts, and the part that needs it goes too, with a
// comment that becomes a correction for the agent; undoes another over a page written since only when choosing to
// overwrite; protects a page, and the agent's next change to it waits in Proposals; sets a lifetime. Nothing is simulated
// but the people. With SHOTS_DIR set, it leaves pictures in light and dark there.
import { type APIRequestContext, expect, type Page, test } from '@playwright/test'
import { keepTheKey } from './key.ts'

const ADMIN = { name: 'Eric', email: 'eric@example.test', password: 'correct horse battery staple' }
const WEB = { 'x-requested-with': 'rsc-brain-web' }
const SLUG = 'review-e2e'
const LOG = `/b/${SLUG}/wiki/log`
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
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png` })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

let agent = ''
let entry = ''
const changes: Record<string, string> = {}

type Receipt = {
  status: string
  undo: string | null
  held: Array<{ op: number; reason: string }>
  proposal: { id: string; status: string }
}
async function propose(request: APIRequestContext, title: string, ops: unknown[]): Promise<Receipt> {
  const r = await request.post(`/v1/brains/${SLUG}/proposals`, {
    headers: { authorization: `Bearer ${agent}` },
    data: { title, reason: 'The journal of October says so.', agent: 'Claude Code', ops },
  })
  expect(r.status(), await r.text()).toBe(201)
  return (await r.json()) as Receipt
}
const create = (address: string, body = `What the journal says about ${address}.`) => ({
  op: 'create',
  address,
  type: 'topic',
  title: `Page ${address}`,
  summary: `About ${address}.`,
  body,
  sources: [{ entryId: entry }],
  reason: 'One learning.',
})

test('an agent writes: each change applies at once, marks nothing and waits for nobody; the log offers to undo it', async ({
  page,
  request,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  expect(
    (
      await page.request.post('/v1/brains', { headers: WEB, data: { slug: SLUG, name: 'Review e2e' } })
    ).status(),
  ).toBe(201)
  const t = await page.request.post('/v1/me/tokens', {
    headers: WEB,
    data: { name: 'e2e review agent', perm: 'write', brains: [SLUG], days: 30 },
  })
  agent = ((await t.json()) as { token: { secret: string } }).token.secret
  const saved = await request.post(`/v1/brains/${SLUG}/entries`, {
    headers: { authorization: `Bearer ${agent}` },
    data: { type: 'learning', title: 'Short intros keep viewers', content: 'Under ten seconds.' },
  })
  entry = ((await saved.json()) as { receipt: { entryId: string } }).receipt.entryId
  const one = await propose(request, 'Retention basics', [create('retention/basics')])
  expect([one.status, one.proposal.status]).toEqual(['applied', 'applied'])
  changes.basics = one.undo as string
  // The second change creates a page and links the first to it: the link needs the page.
  const two = await propose(request, 'Short intros, linked from retention', [
    create('intros/short'),
    {
      op: 'link',
      address: 'retention/basics',
      to: 'intros/short',
      kind: 'related',
      reason: 'They go together.',
    },
  ])
  expect(two.status).toBe('applied')
  changes.intros = two.undo as string
  const three = await propose(request, 'Hooks', [create('intros/hooks')])
  changes.hooks = three.undo as string
  expect(Object.values(changes).every((c) => /^chg_/.test(c))).toBe(true)

  await page.goto(`/b/${SLUG}/proposals`)
  await expect(page.getByText('No proposal waits for approval')).toBeVisible()
  await expect(page.locator('.rail .rail-badge')).toHaveCount(0)
  await page.goto(`/b/${SLUG}/pages/intros/short`)
  await expect(page.getByRole('heading', { level: 1, name: 'Page intros/short' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/review/i)
  await page.goto(LOG)
  const lines = page.locator('ul.log > li')
  await expect(lines).toHaveCount(3)
  await expect(lines.nth(0)).toContainText('Hooks')
  await expect(page.getByRole('link', { name: /^Undo/ })).toHaveCount(3)
  await shot(page, 'log-undo')
})

test('undo by parts: the part that needs the undone one goes with it; the comment becomes a correction', async ({
  page,
  request,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  await page.goto(LOG)
  await page
    .locator('ul.log > li')
    .filter({ hasText: 'Short intros, linked from retention' })
    .getByRole('link', { name: /^Undo/ })
    .click()
  await expect(page).toHaveURL(`${LOG}/${changes.intros}`)
  await expect(page.locator('[data-part]')).toHaveCount(2)
  await page.getByRole('button', { name: 'Undo…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Undo this change' })
  await dialog.getByLabel('Only some parts').check()
  await dialog.getByLabel('intros/short').check()
  const needer = dialog.getByLabel('retention/basics')
  await expect(needer).toBeChecked()
  await expect(needer).toBeDisabled()
  await dialog.getByLabel('Comment (optional)').fill('Intros live under guides, not as a topic.')
  await shot(page, 'change-undo-parts')
  const answer = page.waitForResponse((r) => r.url().endsWith(`/v1/wiki/changes/${changes.intros}/undo`))
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
  const undone = (await (await answer).json()) as { correction?: string }
  await expect(page.getByText('Undone: 2 pages back as they were.')).toBeVisible()
  const detail = await (await page.request.get(`/v1/wiki/changes/${changes.intros}`)).json()
  expect(detail.change.state).toBe('undone')
  const short = await request.get(`/v1/brains/${SLUG}/pages/intros/short`, {
    headers: { authorization: `Bearer ${agent}` },
  })
  // The page it created is retired and its address freed (M7): nobody finds it there any more.
  expect(short.status()).toBe(404)
  // The comment is a correction the agent meets in the journal.
  expect(undone.correction).toBeTruthy()
  const correction = await page.request.get(`/v1/entries/${undone.correction}`)
  expect(correction.status()).toBe(200)
  expect(JSON.stringify(await correction.json())).toContain('Intros live under guides')
})

test('undo over a page written since: a conflict, then undone when the curator chooses to overwrite', async ({
  page,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  await page.goto(`${LOG}/${changes.basics}`)
  await page.getByRole('button', { name: 'Undo…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Undo this change' })
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
  const alert = dialog.locator('[data-state="undo-conflict"]')
  await expect(alert).toContainText('Some pages changed after this change')
  await shot(page, 'change-undo-conflict')
  await dialog.getByLabel('Undo over the later changes of retention/basics').check()
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByText('Undone: 1 page back as they were.')).toBeVisible()
})

test('the Protected switch: a change to a protected page waits; there is no mode to choose; a lifetime is saved', async ({
  page,
  request,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  await page.goto(`/b/${SLUG}/pages/intros/hooks`)
  const sw = page.getByRole('switch', { name: 'Protected' })
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('[data-mark="protected"]')).toBeVisible()
  await shot(page, 'page-protected')
  const read = await request.get(`/v1/brains/${SLUG}/pages/intros/hooks`, {
    headers: { authorization: `Bearer ${agent}` },
  })
  const revision = ((await read.json()) as { page: { revision: number } }).page.revision
  const held = await propose(request, 'Hooks, sharper', [
    { op: 'edit', address: 'intros/hooks', baseRevision: revision, body: 'Sharper.', reason: 'Tighter.' },
  ])
  expect([held.status, held.held[0]?.reason]).toEqual(['held', 'protected'])
  await page.goto(`/b/${SLUG}/proposals`)
  await expect(page.getByRole('link', { name: 'Hooks, sharper' })).toBeVisible()
  await expect(page.locator('.rail .rail-badge').first()).toHaveText('1')
  // No mode, and a lifetime by type.
  await page.goto(`/b/${SLUG}/settings/memory`)
  const life = page.getByRole('region', { name: 'How long entries last without use' })
  await expect(life.getByLabel('Days for notes')).toBeVisible()
  await expect(page.getByLabel('Ask first')).toHaveCount(0)
  await life.getByLabel('Days for notes').fill('45')
  await life.getByRole('button', { name: 'Save' }).click()
  await expect(life.locator('#lifetimes-said')).not.toBeEmpty()
  const settings = (await (await page.request.get(`/v1/brains/${SLUG}/wiki/settings`)).json()) as {
    writeMode: string
    entryLifetimes: Record<string, number | null>
  }
  expect([settings.writeMode, settings.entryLifetimes.note]).toEqual(['auto', 45])
  const applied = await propose(request, 'Greeting', [create('intros/greeting')])
  expect([applied.status, applied.held]).toEqual(['applied', []])
})

// Another account's key, let write to the wiki by the curator, undoes over MCP; without the permission it cannot.
test('an agent of another account undoes a change over MCP, only with the permission', async ({
  page,
  request,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  const change = (await propose(request, 'Endings', [create('outros/endings')])).undo as string
  const made = await page.request.post('/v1/admin/services', {
    headers: WEB,
    data: { name: 'Hermes', brains: [{ slug: SLUG, role: 'contributor' }] },
  })
  expect(made.status(), await made.text()).toBe(201)
  const { key } = (await made.json()) as { key: { id: string; secret: string } }
  let id = 0
  const tool = async (name: string, args: Record<string, unknown>) => {
    id += 1
    const r = await request.post('/mcp', {
      headers: {
        authorization: `Bearer ${key.secret}`,
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
      data: {
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name,
          arguments: args,
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
        },
      },
    })
    const { result } = (await r.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }
    return { failed: result.isError, text: result.content[0]?.text ?? '' }
  }
  const refused = await tool('brain_undo', { id: change })
  expect([refused.failed, refused.text.startsWith('web_only')]).toEqual([true, true])
  const given = await page.request.put(`/v1/brains/${SLUG}/wiki/writers/${key.id}`, { headers: WEB })
  expect(given.status(), await given.text()).toBe(200)
  const read = JSON.parse((await tool('brain_changes', { id: change })).text) as { change: { state: string } }
  expect(read.change.state).toBe('accepted')
  const undone = await tool('brain_undo', { id: change })
  expect(undone.failed, undone.text).toBe(false)
  // The change says so in the web, and offers nothing more to undo.
  await page.goto(`${LOG}/${change}`)
  await expect(page.locator('.title-row')).toContainText('Undone')
  await expect(page.getByRole('button', { name: 'Undo…' })).toHaveCount(0)
})

// Spec rsc-brain-agent-review, CA4: what a change did is all there to read, not only the body.
test('a change of only the title, or only the sources, shows it, in the web and to a program', async ({
  page,
  request,
  baseURL,
}) => {
  await signedInAdmin(page, baseURL as string)
  await propose(request, 'Fields', [create('fields/one')])
  const title = await propose(request, 'Only the title', [
    { op: 'edit', address: 'fields/one', baseRevision: 1, title: 'A better name', reason: 'Clearer.' },
  ])
  const sources = await propose(request, 'Only the sources', [
    {
      op: 'edit',
      address: 'fields/one',
      baseRevision: 2,
      sources: [{ url: 'https://example.test/report', title: 'The report' }],
      reason: 'It is where it comes from.',
    },
  ])
  const field = (name: string) => page.locator(`[data-part="0"] [data-field="${name}"]`)
  await page.goto(`${LOG}/${title.undo}`)
  await expect(field('title').locator('ins').last()).toContainText('better name')
  await expect(page.locator('[data-part="0"] [data-field]')).toHaveCount(1)
  await page.goto(`${LOG}/${sources.undo}`)
  await expect(field('sources').locator('del')).toContainText('Short intros keep viewers')
  await expect(field('sources').locator('ins')).toContainText('The report (https://example.test/report)')
  await expect(page.locator('[data-part="0"] [data-field]')).toHaveCount(1)
  await shot(page, 'change-only-sources')
  const read = (await (await page.request.get(`/v1/wiki/changes/${title.undo}`)).json()) as {
    parts: Array<{ diff: string; fields: unknown[] }>
  }
  expect([read.parts[0]?.diff, read.parts[0]?.fields]).toEqual([
    '',
    [{ field: 'title', before: 'Page fields/one', after: 'A better name' }],
  ])
})
