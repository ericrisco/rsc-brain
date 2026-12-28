// Profile as a person reads it (spec B6 «Profile»): what a token reaches and may do, when it was last
// used and by what, the form of a new token checked before it is sent, the email notices by brain, and
// the key of the second factor in groups people can type.
import { localizeMessage, T } from '../text.ts'
import { ago, clientLabel } from './brains.ts'
import { hasHidden } from './invisible.ts'

export function brainsLabel(t: { allBrains: boolean; brains: string[] | null }): string {
  if (t.allBrains) return localizeMessage('All your brains, and the ones you join later')
  return (t.brains ?? []).join(', ')
}

export function permLabel(perm: string): string {
  return localizeMessage(perm === 'read' ? 'Read' : 'Read and write')
}

export function lastUseLabel(
  t: { lastUsedAt: string | null; lastClient: string | null },
  now: Date = new Date(),
): string {
  if (!t.lastUsedAt) return localizeMessage('Never used')
  const when = ago(t.lastUsedAt, now) ?? ''
  const by = clientLabel(t.lastClient)
  return localizeMessage(by ? `Used ${when} by ${by}` : `Used ${when}`)
}

// A token works with the person's role in each brain (B4): «write» means something only where the person
// writes. `roles`: the person's role in each of their brains, by slug.
const writes = (role: string | undefined) => role === 'contributor' || role === 'curator'

export function writeAllowed(
  f: { scope: 'all' | 'some'; brains: readonly string[] },
  roles: ReadonlyMap<string, string>,
): boolean {
  const slugs = f.scope === 'all' ? [...roles.keys()] : f.brains
  return slugs.some((s) => writes(roles.get(s)))
}

// What a token can do, as it works: a write token over brains the person only reads works as read.
export function effectivePerm(
  t: { perm: string; allBrains: boolean; brains: readonly string[] | null },
  roles: ReadonlyMap<string, string>,
): 'read' | 'write' {
  if (t.perm !== 'write') return 'read'
  const slugs = t.allBrains ? [...roles.keys()] : (t.brains ?? [])
  return slugs.some((s) => writes(roles.get(s))) ? 'write' : 'read'
}

export const TOKEN_DAYS = [30, 90, 365] as const

export type TokenForm = {
  name: string
  perm: 'read' | 'write'
  days: number
  // all: every brain of mine, including later ones; some: the ones chosen.
  scope: 'all' | 'some'
  brains: string[]
  // The brains where it may write to the wiki directly (v0.6), of those wikiWriteChoices offers.
  wikiWrite?: string[]
}

export type TokenBody = { name: string; perm: 'read' | 'write'; days: number; wikiWrite?: string[] } & (
  | { allBrains: true }
  | { brains: string[] }
)

type BrainRole = { slug: string; name: string; role: string }

// Where a token may be let write to the wiki directly (spec v0.6): the brains it reaches with read + write in
// which the person is a curator — only a curator gives that permission. `on`: it has it now.
export function wikiWriteChoices(
  t: { perm: string; allBrains: boolean; brains: readonly string[] | null; wikiWrite?: readonly string[] },
  brains: readonly BrainRole[],
): { slug: string; name: string; on: boolean }[] {
  if (t.perm !== 'write') return []
  return brains
    .filter((b) => b.role === 'curator' && (t.allBrains || (t.brains ?? []).includes(b.slug)))
    .map((b) => ({ slug: b.slug, name: b.name, on: (t.wikiWrite ?? []).includes(b.slug) }))
}

// What to send, or what to fix first (by field), in the server's own rules (B4: 1 to 80 characters).
export function tokenRequest(f: TokenForm): {
  body: TokenBody | null
  problems: { name?: string; brains?: string }
} {
  const name = f.name.trim()
  const problems: { name?: string; brains?: string } = {}
  if (!name) problems.name = localizeMessage('Enter a name.')
  else if (name.length > 80) problems.name = localizeMessage('Shorten the name to 80 characters or fewer.')
  if (f.scope === 'some' && f.brains.length === 0)
    problems.brains = localizeMessage('Choose at least one brain, or all of them.')
  if (problems.name || problems.brains) return { body: null, problems }
  // Only what the token reaches with read + write, and only where the person is a curator (wikiWriteChoices).
  const wikiWrite = f.perm === 'write' ? (f.wikiWrite ?? []) : []
  const base = {
    name,
    perm: f.perm,
    days: f.days,
    ...(wikiWrite.length ? { wikiWrite: [...wikiWrite] } : {}),
  }
  return {
    body: f.scope === 'all' ? { ...base, allBrains: true } : { ...base, brains: [...f.brains] },
    problems,
  }
}

type BrainNotice = { slug: string; name: string; role: string; notifyProposals: boolean; status: string }

// Only a curator gets the notices of new proposals (B4), so only a curator can choose them.
export function notifyRows(brains: readonly BrainNotice[]) {
  return brains.map((b) => ({ slug: b.slug, name: b.name, on: b.notifyProposals, can: b.role === 'curator' }))
}

// The four tabs of the profile, each at its own address. The tokens had one before the tabs, and links in mails and in the
// answers of the server go to it: it is in the tab of the agents.
export const PROFILE_TABS = [
  { id: 'account', href: '/profile' },
  { id: 'security', href: '/profile/security' },
  { id: 'agents', href: '/profile/agents' },
  { id: 'notices', href: '/profile/notices' },
] as const
export type ProfileTab = (typeof PROFILE_TABS)[number]['id']
export function profileTab(path: string): ProfileTab {
  if (path === '/profile/tokens') return 'agents'
  return PROFILE_TABS.find((t) => t.href === path)?.id ?? 'account'
}

export function nameProblem(text: string): string | null {
  const n = text.trim()
  if (!n || n.length > 80) return T.profile.nameNeed
  // As the server takes it: with characters nobody sees, or nothing but them, it would read as another.
  return hasHidden(n) || /[\p{Cc}\p{Cs}]/u.test(n) || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(n)
    ? T.profile.nameHidden
    : null
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/
// Another email to sign in with, before it is sent; whether somebody has it already, only the server knows.
export function emailProblem(text: string, now: string | null): string | null {
  const e = text.trim().toLowerCase()
  if (!EMAIL.test(e) || hasHidden(e)) return T.profile.emailNeed
  return e === now ? T.profile.emailSame : null
}

export function groupKey(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ')
}

// After a new password: what still works, so the person can stop it too. Expired tokens and ended apps no
// longer work, so they are not counted; when the lists could not be read again, the change is still said.
export function passwordChanged(
  tokens: readonly { expired: boolean }[] | undefined,
  apps: readonly { ended: boolean }[] | undefined,
): string {
  if (!tokens || !apps) return T.profile.changedPlain
  return T.profile.changed(tokens.filter((t) => !t.expired).length, apps.filter((a) => !a.ended).length)
}
