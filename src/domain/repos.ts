// Repositories linked to a brain (spec B5 «brain_resolve»): curators link the repositories a brain is
// about; an agent working in one asks which brain is its. A repository may be linked to several
// brains (each team links its own); a key is only told about the ones it can see.
import { atLeast, type Role } from '../auth/can.ts'
import { roleIn } from '../auth/principal.ts'
import { brainNotInKey, denied, invalid, notFound } from '../core/errors.ts'
import { listBrains } from './brains.ts'
import { type Ctx, inBrain, keyLacks, ok } from './context.ts'
import { inWeb } from './guards.ts'

// The port of a server tells servers on one host apart; the usual port of the scheme says nothing.
const USUAL: Record<string, string> = {
  ssh: '22',
  'git+ssh': '22',
  'ssh+git': '22',
  https: '443',
  http: '80',
  git: '9418',
}

// A repository address as people and tools write it, reduced to host (and an unusual port) and path:
// "https://user@github.com/Org/Repo.git", "git@github.com:org/repo" and "ssh://git@github.com:22/org/repo/"
// are all "github.com/org/repo".
export function repoKey(v: unknown): string | null {
  if (typeof v !== 'string') return null
  let s = v.trim()
  if (!s || s.length > 500) return null
  // A relative path is a folder, not an address.
  if (s.startsWith('.')) return null
  // Without a scheme nor a user (git@…), the first part must name a host: "org/repo" names none.
  const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^[^/@\s]+@/.test(s)
  if (bare && !/^(localhost|[^/:]*\.[^/:]*)(:\d+)?\//i.test(s)) return null
  let scheme = 'ssh'
  // git@host:path has no port: in "git@host:2024/app", 2024 is the owner.
  const scp = /^[^/@\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(s)
  if (scp) s = `${scp[1]}/${scp[2]}`
  else {
    scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s)?.[1]?.toLowerCase() ?? 'https'
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '') // scheme
    s = s.replace(/^[^/@]*@/, '') // user
  }
  s = s
    .replace(/:(\d+)(?=\/)/, (_, port: string) => (port === USUAL[scheme] ? '' : `:${port}`))
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+/g, '/')
    .toLowerCase()
  if (!/^[a-z0-9][a-z0-9.-]*(:\d+)?\/\S+$/.test(s) || s.length > 300 || s.includes('..')) return null
  return s
}

export async function listRepos(ctx: Ctx, slug: string) {
  const { brain } = await inBrain(ctx, { slug })
  const rows = await ctx.db.query(
    'SELECT url_key, created_at FROM repo_links WHERE brain_id = $1 ORDER BY url_key',
    [brain.id],
  )
  return rows.map((r) => ({ repo: String(r.url_key), linkedAt: (r.created_at as Date).toISOString() }))
}

async function asCurator(ctx: Ctx, slug: string) {
  inWeb(ctx, 'Linking repositories')
  const { brain, role } = await inBrain(ctx, { slug })
  if (!atLeast(role, 'curator')) {
    throw invalid(`Only curators of "${slug}" link repositories to it.`, 'Ask a curator of the brain.')
  }
  return brain
}

// An archived brain is read-only: no new link (agents could not write to it anyway). Unlinking stays.
const ARCHIVED_LINK = () =>
  denied(
    'This brain is archived, so no repository can be linked to it.',
    'A curator of the brain can unarchive it first.',
  )

export async function linkRepo(ctx: Ctx, slug: string, url: unknown) {
  const brain = await asCurator(ctx, slug)
  if (brain.status === 'archived') throw ARCHIVED_LINK()
  const key = repoKey(url)
  if (!key) {
    throw invalid(
      'That is not a repository address.',
      'Use the full address, e.g. github.com/org/repo (or the output of "git remote get-url origin").',
    )
  }
  // Linking is per brain: what other brains link is never shown, nor in the way.
  const added = await ctx.db.one(
    `INSERT INTO repo_links (url_key, brain_id, added_by, created_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (url_key, brain_id) DO NOTHING RETURNING url_key`,
    [key, brain.id, ctx.who.accountId, ctx.clock()],
  )
  if (added) await ok(ctx, 'repo.link', brain.id, key)
  return { repo: key }
}

export async function unlinkRepo(ctx: Ctx, slug: string, url: unknown) {
  const brain = await asCurator(ctx, slug)
  const key = repoKey(url)
  const r = key
    ? await ctx.db.one('DELETE FROM repo_links WHERE url_key = $1 AND brain_id = $2 RETURNING url_key', [
        key,
        brain.id,
      ])
    : undefined
  if (!r) throw notFound('linked repository')
  await ok(ctx, 'repo.unlink', brain.id, key ?? '')
}

async function workedIn(ctx: Ctx, slug: string) {
  const r = await ctx.db.one(
    `SELECT 1 FROM brains b WHERE b.slug = $1 AND (
       EXISTS (SELECT 1 FROM entries e WHERE e.brain_id = b.id AND e.author_id = $2)
       OR EXISTS (SELECT 1 FROM sessions s WHERE s.brain_id = b.id AND s.account_id = $2))`,
    [slug, ctx.who.accountId],
  )
  return Boolean(r)
}

const HOW_TO_LINK =
  'A curator can link this repository to a brain in the rsc-brain web (the brain’s settings, Repositories); until then, name the brain in each call.'

// F22: a repository with no remote (a side project, a folder not pushed yet) names its brain in a file of its own.
// The file is ".rsc-brain" at the root of the repository, one line: the brain's address (as in /b/<address>); its
// name works too when only one of your brains has it. The server cannot read the person's disk: the agent reads the
// file and passes its line as "brain". Only without a remote: a repository with a remote is matched by its remote, so
// a cloned repository cannot choose which of your brains a session reads and writes (review round 2).
export const BRAIN_FILE = '.rsc-brain'
const HOW_TO_NAME = `Write the brain's address (one line, such as "my-brain", as in /b/my-brain) in a file named ${BRAIN_FILE} at the root of the repository, then pass that line as "brain" to brain_resolve (or name the brain in each call). With a remote, pass the output of "git remote get-url origin" instead.`

const asCandidates = async (ctx: Ctx) =>
  (await listBrains(ctx)).map((b) => ({ slug: b.slug, name: b.name, purpose: b.purpose, role: b.role }))

// The brain named by the repository's .rsc-brain file, when the key can use it: its address in any case, or its
// name when only one of the brains the key reaches has it. Otherwise the brains it can use.
async function resolveNamed(ctx: Ctx, name: string) {
  const want = name.trim().toLowerCase()
  const usable = await listBrains(ctx)
  const bySlug = usable.filter((b) => b.slug.toLowerCase() === want)
  const byName = usable.filter((b) => b.name.trim().toLowerCase() === want)
  const hit =
    bySlug.length === 1 ? bySlug[0] : bySlug.length === 0 && byName.length === 1 ? byName[0] : undefined
  if (hit) {
    return {
      brain: { slug: hit.slug, name: hit.name, purpose: hit.purpose, role: hit.role },
      repo: null,
      via: 'file' as const,
    }
  }
  const candidates = usable.map((b) => ({ slug: b.slug, name: b.name, purpose: b.purpose, role: b.role }))
  if (byName.length > 1) {
    return {
      brain: null,
      message: `Several of your brains are named "${name.trim().slice(0, 64)}".`,
      howToProceed: `Write the brain's address in ${BRAIN_FILE} instead of its name (one of the candidates below).`,
      candidates,
    }
  }
  // A brain the person is in, that this key or connection was not given (e2e Alex B01).
  const b = await ctx.db.one<{ id: string; slug: string }>(
    'SELECT id, slug FROM brains WHERE lower(slug) = $1',
    [want],
  )
  if (b && (await keyLacks(ctx, b.id))) {
    const e = brainNotInKey(b.slug)
    return { brain: null, message: e.message, howToProceed: e.howToProceed, candidates }
  }
  return {
    brain: null,
    message: `No brain named "${name.trim().slice(0, 64)}" that you can use.`,
    howToProceed: `Check the address in ${BRAIN_FILE} (one of the candidates below), or ask a curator of that brain to add you.`,
    candidates,
  }
}

const isFolder = (x: unknown) => /^(\/|~|[a-z]:\\|\.)/i.test(String(x).trim())

// Which brain is this repository's: the brains linked to the first address that has any the key can
// see. One is the answer; several are listed for the agent to choose. A folder on the agent's machine
// is not something the server can read. The brain of a .rsc-brain file counts only when no remote is given.
export async function resolveRepo(ctx: Ctx, repos: unknown, brain?: unknown) {
  const list = Array.isArray(repos) ? repos : repos === undefined || repos === null ? [] : [repos]
  if (list.length > 20 || list.some((x) => typeof x !== 'string')) {
    throw invalid(
      `Give 1 to 20 repository addresses ("repos"), or the brain named in the repository's ${BRAIN_FILE} file ("brain").`,
      HOW_TO_NAME,
    )
  }
  const remote = list.some((x) => !isFolder(x))
  if (brain !== undefined && brain !== null) {
    if (typeof brain !== 'string' || !brain.trim() || brain.length > 200)
      throw invalid(`"brain" is the one line of the ${BRAIN_FILE} file: a brain's address.`, HOW_TO_NAME)
    if (!remote) return resolveNamed(ctx, brain)
  }
  if (list.length === 0) {
    throw invalid(
      `Give 1 to 20 repository addresses ("repos"), or the brain named in the repository's ${BRAIN_FILE} file ("brain").`,
      HOW_TO_NAME,
    )
  }
  if (!remote) {
    throw invalid(
      'That is a folder on your machine, and a folder has no remote that rsc-brain can match.',
      `If the repository has a remote, run "git remote get-url origin" in that folder and pass its output. If it has no remote: ${HOW_TO_NAME}`,
    )
  }
  const keys = list.map(repoKey).filter((k): k is string => k !== null)
  for (const key of keys) {
    const rows = await ctx.db.query('SELECT brain_id FROM repo_links WHERE url_key = $1', [key])
    const seen: Array<{ slug: string; name: string; purpose: string; role: string }> = []
    for (const row of rows) {
      const role = await roleIn(ctx.db, ctx.who, String(row.brain_id))
      if (!role) continue
      const b = await ctx.db.one('SELECT slug, name, purpose FROM brains WHERE id = $1', [row.brain_id])
      if (b) seen.push({ slug: String(b.slug), name: String(b.name), purpose: String(b.purpose), role })
    }
    seen.sort((x, y) => x.slug.localeCompare(y.slug))
    // Anyone who curates a brain can add a person to it and link that person's repository. So a brain
    // is chosen alone only when it is already the person's: they curate it, or they have worked in it.
    // The first time, the person chooses.
    const only = seen.length === 1 ? seen[0] : undefined
    if (only && (atLeast(only.role as Role, 'curator') || (await workedIn(ctx, only.slug)))) {
      return { brain: only, repo: key }
    }
    if (only) {
      return {
        brain: null,
        repo: key,
        brains: seen,
        message: `This repository is linked to "${only.slug}", a brain you have not worked in yet.`,
        howToProceed:
          'Ask the person whether to use it. If they agree, pass it as "brain" in your calls; after the first entry it is chosen alone.',
      }
    }
    if (seen.length > 1) {
      return {
        brain: null,
        repo: key,
        brains: seen,
        message: 'Several of your brains are linked to this repository.',
        howToProceed: 'Ask the person which one, and pass it as "brain" in your calls.',
      }
    }
  }
  return {
    brain: null,
    repos: keys,
    message: 'No brain you can use is linked to this repository.',
    howToProceed: `${HOW_TO_LINK} A ${BRAIN_FILE} file counts only in a repository with no remote: this one has a remote, so it is matched by it.`,
    candidates: await asCandidates(ctx),
  }
}
