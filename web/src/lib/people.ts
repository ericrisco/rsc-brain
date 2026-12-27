// The people manager (spec rsc-brain-people-manager), as plain functions: the rows of its list from what the server
// sends (people, and the invitations nobody has used yet), who is found by a filter, what a role may be changed to, and
// the emails typed or pasted to invite. Who may do what is the server's; this only decides what the screen offers.
import { ROLES, type Role } from './roles.ts'

export { ROLES, type Role }

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

export function emailsOf(text: string): { emails: string[]; bad: string[] } {
  const emails: string[] = []
  const bad: string[] = []
  // "Ana Ruiz <ana@example.com>" pasted from a mail program counts as its email.
  const plain = text.replace(/[^,;\n<>]*<([^<>]+)>/g, ' $1 ')
  for (const raw of plain.split(/[\s,;]+/)) {
    const v = raw.trim()
    if (!v) continue
    const e = v.toLowerCase()
    if (!EMAIL.test(e)) {
      if (!bad.includes(v)) bad.push(v)
    } else if (!emails.includes(e)) emails.push(e)
  }
  return { emails, bad }
}

type Account = { kind: string; status: string }

export function firstPersonAlone(accounts: readonly Account[]): boolean {
  return accounts.filter((a) => a.kind === 'person' && a.status === 'active').length < 2
}

// GET /v1/people.
export type ManagedBrain = { slug: string; name: string; status: string; yourRole: string | null }
export type ManagedPerson = {
  id: string
  kind: string
  name: string
  email: string | null
  emailConfirmed?: boolean | null
  // What an administrator took off them; null for a curator.
  emailToConfirm?: boolean | null
  emailsTakenOff?: string[] | null
  // An invitation to that email is open.
  invitationOpen?: boolean
  status: string
  brains: Array<{ slug: string; role: string }>
  lastSeenAt: string | null
  rights: { isAdmin: boolean; canCreateBrains: boolean } | null
}
export type Managed = { scope: string; brains: ManagedBrain[]; people: ManagedPerson[] }
export type Invitation = {
  id: string
  email: string
  status: string
  brains: Array<{ slug: string; role: string }>
  isAdmin: boolean
  canCreateBrains: boolean
  invitedBy: string
  // Whoever had its link may no longer have it: it has to be sent again.
  linkEnded: boolean
  createdAt: string
  expiresAt: string
}

export type InBrain = {
  slug: string
  name: string
  role: string
  // The only active curator: a brain keeps one, so this role and this place do not change.
  only: boolean
}
export type RowState = 'active' | 'invited' | 'expired' | 'removed'
export type Row = {
  id: string
  kind: 'person' | 'service' | 'invitation'
  name: string
  email: string | null
  // They put it on themselves, and nobody confirmed it: what is given to it goes by an invitation, as if nobody had it.
  unconfirmed: boolean
  // The same, of somebody who administers: it counts while they do.
  toConfirm: boolean
  // What was taken off them, which they do not put on again unless an administrator lets them.
  takenOff: string[]
  state: RowState
  brains: InBrain[]
  lastSeenAt: string | null
  rights: ManagedPerson['rights']
  // The only active administrator: the installation keeps one.
  lastAdmin: boolean
  you: boolean
  invitation: Invitation | null
}

// Whose each email is. One somebody put on themselves is nobody's yet: it is invited, and its invitation waits in the list.
export const accountsByEmail = (people: readonly ManagedPerson[]) =>
  new Map(
    people.flatMap((p) =>
      p.email && p.emailConfirmed !== false ? [[p.email.toLowerCase(), p] as const] : [],
    ),
  )

// The one rsc-brain gives to sign in with, when theirs was taken off them and the one before is in use (accounts.ts).
export const isNobodys = (email: string | null) => email?.endsWith('@no-email.invalid') === true

// What a link for a new password does besides, on an account whose email is not the last confirmed one (src/domain/login.ts, Recovery). Null for
// any other: a new password, and nothing else.
export type Recovery = { email: string; emailBack: boolean; secondFactorOff: boolean } | null

const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

// Who has not come in yet goes first, since something waits there; then everyone by name, whoever cannot sign in last.
const GROUP: Record<RowState, number> = { expired: 0, invited: 0, active: 1, removed: 2 }

export function rowsOf(d: Managed, invitations: readonly Invitation[], me: string): Row[] {
  const names = new Map(d.brains.map((b) => [b.slug, b.name]))
  const curators = new Map<string, number>()
  for (const p of d.people)
    if (p.status === 'active')
      for (const b of p.brains)
        if (b.role === 'curator') curators.set(b.slug, (curators.get(b.slug) ?? 0) + 1)
  const admins = d.people.filter((p) => p.status === 'active' && p.rights?.isAdmin).length
  const people = d.people.map((p): Row => {
    const active = p.status === 'active'
    return {
      id: p.id,
      kind: p.kind === 'service' ? 'service' : 'person',
      name: p.name,
      email: p.email,
      unconfirmed: p.emailConfirmed === false,
      toConfirm: p.emailToConfirm === true,
      takenOff: p.emailsTakenOff ?? [],
      state: active ? 'active' : 'removed',
      brains: p.brains.map((b) => ({
        slug: b.slug,
        name: names.get(b.slug) ?? b.slug,
        role: b.role,
        only: active && b.role === 'curator' && curators.get(b.slug) === 1,
      })),
      lastSeenAt: p.lastSeenAt,
      rights: p.rights,
      lastAdmin: active && p.rights?.isAdmin === true && admins === 1,
      you: p.id === me,
      invitation: null,
    }
  })
  // Someone who came in between one answer and the other is a person already. An invitation that is still open is a row,
  // though its email is of somebody here by now: its link gives what it says.
  const here = new Set(
    [...accountsByEmail(d.people)].flatMap(([email, p]) => (p.invitationOpen ? [] : [email])),
  )
  const waiting = invitations
    .filter((i) => (i.status === 'pending' || i.status === 'expired') && !here.has(i.email.toLowerCase()))
    .map(
      (i): Row => ({
        id: i.id,
        kind: 'invitation',
        name: i.email,
        email: i.email,
        unconfirmed: false,
        toConfirm: false,
        takenOff: [],
        state: i.status === 'pending' ? 'invited' : 'expired',
        brains: i.brains.map((b) => ({
          slug: b.slug,
          name: names.get(b.slug) ?? b.slug,
          role: b.role,
          only: false,
        })),
        lastSeenAt: null,
        rights: i.isAdmin || i.canCreateBrains ? { isAdmin: i.isAdmin, canCreateBrains: true } : null,
        lastAdmin: false,
        you: false,
        invitation: i,
      }),
    )
  return [...waiting, ...people].sort((a, b) => GROUP[a.state] - GROUP[b.state] || byName(a, b))
}

export type Order = 'name' | 'seen'
// By when they were last seen, the most recent first; whoever never came goes last.
export function ordered(rows: readonly Row[], order: Order): Row[] {
  if (order === 'name') return [...rows]
  return [...rows].sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '') || byName(a, b))
}

export type Filters = { q: string; brain: string; role: string; state: string }

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

const inState = (r: Row, state: string) =>
  !state || r.state === state || (state === 'invited' && r.state === 'expired')

export function found(rows: readonly Row[], f: Filters): Row[] {
  const words = plain(f.q).split(/\s+/).filter(Boolean)
  return rows.filter((r) => {
    if (!inState(r, f.state)) return false
    const here = f.brain ? r.brains.filter((b) => b.slug === f.brain) : r.brains
    if (f.brain && here.length === 0) return false
    if (f.role === 'admin') {
      if (!r.rights?.isAdmin) return false
    } else if (f.role === 'service') {
      if (r.kind !== 'service') return false
    } else if (f.role && !here.some((b) => b.role === f.role)) return false
    const text = plain(`${r.name} ${r.email ?? ''}`)
    return words.every((w) => text.includes(w))
  })
}

// What is searched, as the address keeps it: someone's email stays out of the history and of a link that is shared.
export const forAddress = (q: string): string => (q.includes('@') ? '' : q)

// How many there are in each state, among those the other filters find.
export function counts(
  rows: readonly Row[],
  f: Filters,
): Record<'' | 'active' | 'invited' | 'removed', number> {
  const all = found(rows, { ...f, state: '' })
  const n = (state: string) => all.filter((r) => inState(r, state)).length
  return { '': all.length, active: n('active'), invited: n('invited'), removed: n('removed') }
}

// The brains in use that nobody active curates: someone has to be named, and only the administration can.
export function withoutCurator(d: Managed): ManagedBrain[] {
  if (d.scope !== 'installation') return []
  const cared = new Set(
    d.people
      .filter((p) => p.status === 'active')
      .flatMap((p) => p.brains.filter((b) => b.role === 'curator').map((b) => b.slug)),
  )
  return d.brains.filter((b) => b.status !== 'archived' && !cared.has(b.slug))
}

// Why a role cannot be given to this row in this brain, or null when it can (the rules are the server's).
export type WhyNot = 'only-curator' | 'service'
export function whyNot(r: Row, slug: string, role: string): WhyNot | null {
  const now = r.brains.find((b) => b.slug === slug)
  if (now?.role === role) return null
  if (now?.only) return 'only-curator'
  if (r.kind === 'service' && role === 'curator') return 'service'
  return null
}

// One of eight colours, always the same for the same person.
// The hues of the graph, which are six: the same number of tones in people.css.
export const TONES = 6
export function toneOf(id: string): number {
  let h = 0
  for (const c of id) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0
  return h % TONES
}

// «Ana Ruiz» is AR; an email, its first letter.
export function initials(name: string): string {
  const w =
    name
      .split('@')[0]
      ?.split(/[\s._-]+/)
      .filter(Boolean) ?? []
  const first = [...(w[0] ?? '?')][0] ?? '?'
  const last = !name.includes('@') && w.length > 1 ? ([...(w[w.length - 1] as string)][0] ?? '') : ''
  return (first + last).toUpperCase()
}

// Whether the page is for this person: the administration, a curator of some brain, or whoever may invite.
export function managesPeople(
  me: { account: { isAdmin: boolean; canInvite: boolean } },
  brains: readonly { role: string }[] | undefined,
): boolean {
  return me.account.isAdmin || me.account.canInvite || (brains ?? []).some((b) => b.role === 'curator')
}
