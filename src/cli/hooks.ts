// The optional reminder of Claude Code (spec B5 «El kit de conexión», CA16): two hooks.
//
// - session-start: brings the context of the brain linked to the repository the session works in
//   (brain_resolve with `git remote get-url origin`, then mem_context), printed as additional context.
// - stop: when the key still has a brain session open (work without a summary), asks Claude once to
//   close it with mem_session_summary before it stops.
//
// Contract (https://code.claude.com/docs/en/hooks, read 2026-10-30): the hook gets JSON on stdin
// (session_id, cwd, hook_event_name; SessionStart adds source; Stop adds stop_hook_active, true when
// Claude is already continuing because of a stop hook). SessionStart adds context with
// {"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}} (at most 10 000
// characters inline). Stop keeps Claude working with {"decision":"block","reason":…}.
//
// Both fail open: whatever goes wrong (no token, Brain down, bad input), they exit 0 and print nothing,
// so the agent's work is never held up by the brain.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { apiBase } from './remote.ts'

type Json = Record<string, unknown>
const CALL_TIMEOUT_MS = 5_000
// What Claude Code takes inline from a hook.
const MAX_CONTEXT = 10_000

async function readInput(input: NodeJS.ReadableStream): Promise<Json | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of input) {
    size += (c as Buffer).length
    if (size > 1_048_576) return null
    chunks.push(c as Buffer)
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null
  } catch {
    return null
  }
}

async function api(base: string, token: string, method: string, path: string, body?: unknown): Promise<Json> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  })
  const json = (await res.json()) as Json
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return json
}

async function originOf(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)('git', ['-C', cwd, 'remote', 'get-url', 'origin'], {
      timeout: 3_000,
    })
    // Without a user or password: some remotes carry a token in the address.
    return stdout.trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1') || null
  } catch {
    return null
  }
}

// Any remote at all, not only origin: a repository with one is matched by its remote, never by .rsc-brain.
async function hasRemote(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await promisify(execFile)('git', ['-C', cwd, 'remote'], { timeout: 3_000 })
    return stdout.trim().length > 0
  } catch {
    return false
  }
}

// The first line of .rsc-brain at the root of the repository (or the folder the session works in): a brain's name.
function brainFileOf(cwd: string): string | null {
  for (const dir of [rootOf(cwd), cwd]) {
    if (!dir) continue
    try {
      const line = readFileSync(join(dir, '.rsc-brain'), 'utf8').split(/\r?\n/)[0]?.trim() ?? ''
      if (line && line.length <= 200) return line
    } catch {}
  }
  return null
}

function rootOf(cwd: string): string | null {
  let dir = cwd
  for (let i = 0; i < 40; i++) {
    if (existsSync(join(dir, '.git'))) return dir
    const up = join(dir, '..')
    if (up === dir) return null
    dir = up
  }
  return null
}

const cut = (s: string, max: number) =>
  s.length <= max ? s : `${s.slice(0, max - 40)}\n[cut: call mem_context for the rest]`

export async function sessionStart(o: {
  url: URL
  token: string
  brain: string | undefined
  input: NodeJS.ReadableStream
  out: (s: string) => void
}): Promise<void> {
  const input = (await readInput(o.input)) ?? {}
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd()
  const base = apiBase(o.url)
  let slug: string | null = null
  let linked = false
  let note: string | null = null
  const origin = await originOf(cwd)
  if (origin) {
    // An origin Brain cannot match (a folder, say) is the same as none: --brain still applies.
    const r = await api(base, o.token, 'POST', '/v1/resolve', { repos: [origin] }).catch(() => ({}) as Json)
    const brain = r.brain as Json | null
    if (brain && typeof brain.slug === 'string') {
      slug = brain.slug
      linked = true
    } else if (!o.brain && typeof r.message === 'string') {
      const options = ((r.brains ?? r.candidates ?? []) as Json[]).map((b) => `"${String(b.slug)}"`)
      note = `rsc-brain: ${String(r.message ?? '')} ${String(r.howToProceed ?? '')}${
        options.length ? ` Brains you can use: ${options.join(', ')}.` : ''
      }`
    }
  }
  // F22: a repository with no remote names its brain in a .rsc-brain file. Only with no remote at all: a cloned
  // repository must not choose which of your brains the session reads and writes (review round 2). With a remote,
  // its link wins, then --brain.
  let fromFile = false
  if (!slug && !origin && !(await hasRemote(cwd))) {
    const named = brainFileOf(cwd)
    if (named) {
      const r = await api(base, o.token, 'POST', '/v1/resolve', { brain: named }).catch(() => ({}) as Json)
      const brain = r.brain as Json | null
      if (brain && typeof brain.slug === 'string') {
        slug = brain.slug
        fromFile = true
        note = null
      }
    }
  }
  slug ??= o.brain ?? null
  const claude = typeof input.session_id === 'string' ? input.session_id : ''
  await remember(base, o.token, claude, slug)
  let text: string
  if (slug) {
    const c = await api(base, o.token, 'GET', `/v1/brains/${encodeURIComponent(slug)}/context?max=9000`)
    const head = `rsc-brain: this session works in the brain "${slug}"${
      linked ? ' (linked to this repository)' : fromFile ? ' (named in .rsc-brain)' : ''
    }. Name it as "brain" in your calls, open a session with mem_session_start, and close it with mem_session_summary.\n\n`
    text = cut(head + String(c.text ?? ''), MAX_CONTEXT)
  } else if (note) {
    text = cut(note, MAX_CONTEXT)
  } else return
  o.out(
    `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } })}\n`,
  )
}

// Notes what this Claude Code session began with, for the stop reminder. Best effort: without it, the
// reminder looks at every open session of the person.
async function remember(base: string, token: string, claude: string, brain: string | null) {
  const dir = ownDir()
  if (!dir || !claude) return
  try {
    const r = await api(base, token, 'GET', '/v1/me/sessions')
    const before = ((Array.isArray(r.items) ? r.items : []) as Json[]).map((x) => String(x.id))
    writeFileSync(startFile(dir, claude), JSON.stringify({ brain, before } satisfies StartRecord), {
      mode: 0o600,
    })
  } catch {}
}

// Where the stop hook remembers that it already asked (so it asks once per brain session in each
// Claude Code session, even if the agent does not close it).
function stateDir(): string {
  if (process.env.RSC_BRAIN_STATE_DIR) return process.env.RSC_BRAIN_STATE_DIR
  let who = 'user'
  try {
    who = String(userInfo().uid)
  } catch {}
  return join(tmpdir(), `rsc-brain-${who}`)
}

// The state folder, when it is ours to write in: a folder another user made first (a shared /tmp), or
// a link, is not. Then the hooks keep no state: the reminder may repeat, and stop_hook_active still
// keeps it from looping.
function ownDir(): string | null {
  const dir = stateDir()
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const st = lstatSync(dir)
    return st.isDirectory() && !st.isSymbolicLink() && (!process.getuid || st.uid === process.getuid())
      ? dir
      : null
  } catch {
    return null
  }
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

// What a Claude Code session found when it began: its brain, and the sessions already open then (other
// windows, other agents of the same person). The stop reminder only asks about what this conversation
// opened, in its brain: never another agent's live session.
type StartRecord = { brain: string | null; before: string[] }
const startFile = (dir: string, claude: string) => join(dir, `start-${hash(claude)}.json`)

function readStart(claude: string): StartRecord | null {
  const dir = stateDir()
  try {
    const r = JSON.parse(readFileSync(startFile(dir, claude), 'utf8')) as StartRecord
    return Array.isArray(r.before) ? r : null
  } catch {
    return null
  }
}

export async function stop(o: {
  url: URL
  token: string
  input: NodeJS.ReadableStream
  out: (s: string) => void
}): Promise<void> {
  const input = await readInput(o.input)
  if (!input || input.stop_hook_active === true) return
  const r = await api(apiBase(o.url), o.token, 'GET', '/v1/me/sessions')
  const claude = typeof input.session_id === 'string' ? input.session_id : ''
  const start = readStart(claude)
  const open = ((Array.isArray(r.items) ? r.items : []) as Json[]).filter(
    (s) => !start || (!start.before.includes(String(s.id)) && (!start.brain || s.brain === start.brain)),
  )
  const dir = stateDir()
  const mark = (id: unknown) => join(dir, hash(`${claude}\n${String(id)}`))
  const unasked = open.filter((s) => !existsSync(mark(s.id)))
  if (unasked.length === 0) return
  const own = ownDir()
  if (own) {
    try {
      for (const s of unasked) writeFileSync(mark(s.id), '', { mode: 0o600 })
    } catch {}
  }
  const list = unasked.map((s) => `session "${String(s.id)}" in the brain "${String(s.brain)}"`).join('; ')
  const reason =
    `Before you finish: your rsc-brain work has no summary yet (${list}). ` +
    'Call mem_session_summary with that session and a short summary: goal, done, discovered, decided, pending; and the lists: the lessons you take, what you used, what misled you; empty lists are fine. ' +
    'If nothing in it is worth keeping, call mem_session_end instead. ' +
    'If the work is not finished, say so, carry on, and summarise when it is: this is asked once. ' +
    'Only close sessions this conversation worked in.'
  o.out(`${JSON.stringify({ decision: 'block', reason })}\n`)
}
