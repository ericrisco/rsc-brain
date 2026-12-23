// Usage of T028 (spec learning-memory B3, B11, C11, C12 over MCP): a real MCP client (initialize, tools/list,
// tools/call) on a clean installation does a session's whole loop with the memory of use — mem_session_start,
// mem_context with the session, mem_get with it, mem_rate, mem_save with "used", and mem_session_summary with the three
// lists. A read-only key does not see mem_rate; rating twice, or what was not shown, is refused with its reason.
// The counts are read over the API (GET …/items/:id/evidence, curator).
//
//   RSC_BRAIN_PG_URL=… node scripts/usage/t2-mcp.ts [--no-build]
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { api, cleanInstall, ROOT, say } from './clean-install.ts'

const run = promisify(execFile)
let failed = 0
const check = (what: string, ok: boolean) => {
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed += 1
}
type Json = Record<string, unknown>

// An MCP client: one handshake per key, then requests over the same endpoint.
class Client {
  n = 0
  version = '2025-06-18'
  base: string
  token: string
  name: string
  constructor(base: string, token: string, name: string) {
    this.base = base
    this.token = token
    this.name = name
  }
  async send(method: string, params: Json = {}, notify = false): Promise<Json> {
    const res = await fetch(`${this.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': this.version,
      },
      body: JSON.stringify(
        notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++this.n, method, params },
      ),
    })
    const text = await res.text()
    return text ? (JSON.parse(text) as Json) : {}
  }
  async connect(): Promise<void> {
    const r = await this.send('initialize', {
      protocolVersion: this.version,
      capabilities: {},
      clientInfo: { name: 'usage-client', version: '1.0.0' },
    })
    const info = (r.result as { serverInfo: { name: string }; protocolVersion: string }) ?? {}
    await this.send('notifications/initialized', {}, true)
    say(`> mcp initialize as ${this.name} -> ${info.serverInfo?.name} ${info.protocolVersion}`)
  }
  async tools(): Promise<string[]> {
    const r = await this.send('tools/list')
    return ((r.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name)
  }
  async call(name: string, args: Json, show: (b: Json) => unknown = () => undefined) {
    const r = await this.send('tools/call', { name, arguments: args })
    const result = r.result as { isError: boolean; content: Array<{ text: string }> } | undefined
    const text = result?.content[0]?.text ?? JSON.stringify(r.error ?? r)
    const out = !result || result.isError ? { error: text } : { result: JSON.parse(text) as Json }
    let shown: unknown
    try {
      shown = out.result ? show(out.result) : String(out.error).slice(0, 160)
    } catch {
      shown = Object.keys(out.result ?? {})
    }
    say(
      `> mcp ${name} as ${this.name} -> ${out.error ? 'error' : 'ok'}${shown === undefined ? '' : ` ${JSON.stringify(shown)}`}`,
    )
    return out
  }
}

const commit = (await run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
say(`# t2-mcp ${new Date().toISOString()} · commit ${commit}`)
const inst = await cleanInstall({ build: !process.argv.includes('--no-build') })
const call = api(inst.base)
try {
  const cora = { token: inst.curator.token, name: 'Cora' }
  const coraWeb = { cookie: inst.curator.cookie, name: 'Cora (web)' }
  const ritaWeb = { cookie: inst.reader.cookie, name: 'Rita (web)' }
  const ids: Record<string, string> = {}
  for (const n of ['a', 'b', 'c']) {
    const r = await call(
      cora,
      'POST',
      '/v1/brains/demo/entries',
      { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` },
      (x) => (x.receipt as { entryId: string }).entryId,
    )
    ids[n] = (r.body.receipt as { entryId: string }).entryId
  }
  const counts = async (id: string) => {
    const r = await call(coraWeb, 'GET', `/v1/brains/demo/items/${id}/evidence`, undefined, (x) => x.counts)
    const c = r.body.counts as { for: string; against: string }
    return `${c.for}/${c.against}`
  }

  const cole = new Client(inst.base, inst.contributor.token as string, 'Cole')
  await cole.connect()
  const tools = await cole.tools()
  check('Cole’s key lists mem_rate', tools.includes('mem_rate'))
  const ro = await call(
    ritaWeb,
    'POST',
    '/v1/me/tokens',
    { name: 'Rita read', perm: 'read', brains: ['demo'], days: 30 },
    (x) => (x.token as Json)?.id,
  )
  const rita = new Client(inst.base, (ro.body.token as { secret: string }).secret, 'Rita (read-only key)')
  await rita.connect()
  check(
    'a read-only key does not see mem_rate (nor mem_save)',
    !(await rita.tools()).some((t) => t === 'mem_rate' || t === 'mem_save'),
  )

  const s = await cole.call(
    'mem_session_start',
    { brain: 'demo', purpose: 'Fix the release' },
    (x) => (x.session as Json).id,
  )
  const sid = String(((s.result as Json).session as Json).id)
  await cole.call('mem_context', { brain: 'demo', session: sid, max: 8000 }, (x) => x.chars)
  await cole.call('mem_get', { id: ids.c, session: sid }, (x) => (x.entry as Json).title)
  const rated = await cole.call(
    'mem_rate',
    { brain: 'demo', session: sid, item: ids.c, verdict: 'useful' },
    (x) => x,
  )
  check('mem_rate: c rated useful, counted', (rated.result as Json)?.evidence === 'counted')
  const twice = await cole.call('mem_rate', { brain: 'demo', session: sid, item: ids.c, verdict: 'useful' })
  check(
    'CA-C11: rating c again → «already rated in this session»',
    String(twice.error).startsWith('already_rated'),
  )
  const saved = await cole.call(
    'mem_save',
    {
      brain: 'demo',
      session: sid,
      type: 'learning',
      title: 'Release needs a tag',
      content: 'Tag before you ship.',
      used: [ids.a, 'ent_000000000000'],
    },
    (x) => (x.receipt as { used: Json[] }).used,
  )
  const used = ((saved.result as Json).receipt as { used: Json[] }).used
  check(
    'CA-C12 (MCP): mem_save with "used": a (shown in the context) counts; an id never shown is rejected «not shown in this session»',
    used[0]?.status === 'counted' &&
      used[1]?.status === 'rejected' &&
      used[1]?.reason === 'not shown in this session',
  )
  const closed = await cole.call(
    'mem_session_summary',
    {
      session: sid,
      content: 'Goal: fix the release. Done: tagged it.',
      learnings: [{ title: 'Check the tag first', content: 'A release without a tag fails silently.' }],
      used: [ids.a],
      misleading: [{ id: ids.b, note: 'b says the opposite of what happened.' }],
    },
    (x) => x.closed,
  )
  const c = (closed.result as Json).closed as {
    declared: boolean
    learnings: Json[]
    used: Json[]
    misleading: Json[]
    unused: number
  }
  check(
    'B3 (MCP): mem_session_summary with the three lists: one lesson saved, a already counted today, b misleading counted, nothing else unused',
    c.declared === true &&
      c.learnings[0]?.status === 'saved' &&
      c.used[0]?.status === 'no_evidence' &&
      c.misleading[0]?.status === 'counted' &&
      c.unused === 0,
  )
  say(
    `$ counts over the API: a ${await counts(ids.a as string)}, b ${await counts(ids.b as string)}, c ${await counts(ids.c as string)}`,
  )
  check(
    'the counts: a 1.50/1.00 (used), b 1.00/2.00 (misleading), c 1.50/1.00 (rated useful)',
    (await counts(ids.a as string)) === '1.50/1.00' &&
      (await counts(ids.b as string)) === '1.00/2.00' &&
      (await counts(ids.c as string)) === '1.50/1.00',
  )
} finally {
  await inst.stop()
  await inst.drop()
}
say(failed === 0 ? 'PASS' : `FAIL (${failed})`)
process.exit(failed === 0 ? 0 : 1)
