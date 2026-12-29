// A brain's settings and the administration of people and service accounts (spec B6 «Settings de un
// cerebro», «Admin»; PR25a): what each row may offer, what a save sends, and how numbers read. Who may
// do what is the server's (B4); this only decides what the screen offers and how it says why not.
import { formatNumber, locale } from '../locale.ts'
import { localizeMessage, T } from '../text.ts'

// The server's own reading of a repository address (src/domain/repos.ts), so the screen shows what a link
// will match before it is sent: host (with an unusual port) and path, lowercase, without ".git".
// A test checks both read every address the same way.
const USUAL: Record<string, string> = {
  ssh: '22',
  'git+ssh': '22',
  'ssh+git': '22',
  https: '443',
  http: '80',
  git: '9418',
}
export function repoKey(v: unknown): string | null {
  if (typeof v !== 'string') return null
  let s = v.trim()
  if (!s || s.length > 500) return null
  if (s.startsWith('.')) return null
  const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^[^/@\s]+@/.test(s)
  if (bare && !/^(localhost|[^/:]*\.[^/:]*)(:\d+)?\//i.test(s)) return null
  let scheme = 'ssh'
  const scp = /^[^/@\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(s)
  if (scp) s = `${scp[1]}/${scp[2]}`
  else {
    scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s)?.[1]?.toLowerCase() ?? 'https'
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    s = s.replace(/^[^/@]*@/, '')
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

import { ROLES } from './roles.ts'

export { ROLES }

export type Member = {
  accountId: string
  kind: string
  name: string
  email: string | null
  // False: they put it on themselves, and nobody confirmed it.
  emailConfirmed?: boolean | null
  role: string
}
export type MemberRow = Member & {
  you: boolean
  // The only curator: a brain always keeps one (B4), so its role and its place cannot change.
  lastCurator: boolean
  // The roles it may be given: a service account is never a curator.
  roles: string[]
}

export function memberRows(members: readonly Member[], me: string): MemberRow[] {
  const curators = members.filter((m) => m.role === 'curator').length
  return members.map((m) => ({
    ...m,
    you: m.accountId === me,
    lastCurator: m.role === 'curator' && curators === 1,
    roles: m.kind === 'service' ? ['reader', 'contributor'] : [...ROLES],
  }))
}

// Who somebody means when they type an id or an email. An email its person put on themselves is nobody's yet, here as for
// the server: whoever types it means whoever it belongs to.
export const memberNamed = (rows: readonly MemberRow[], typed: string): MemberRow | undefined =>
  rows.find(
    (m) =>
      m.accountId === typed || (m.emailConfirmed !== false && m.email?.toLowerCase() === typed.toLowerCase()),
  )

// The health thresholds, with the ranges the server accepts (src/domain/wiki/direct.ts). Since v0.6 a cleanup is
// suggested daily, so how often by approvals is no longer one of them.
export const THRESHOLDS = {
  staleDays: { min: 1, max: 3650 },
  longChars: { min: 1000, max: 100_000 },
} as const
export type ThresholdName = keyof typeof THRESHOLDS
// When a Sleep is due (spec rsc-brain-sleep), with the ranges of the server.
export const SLEEP_LIMITS = {
  sleepHours: { min: 1, max: 720 },
  sleepEntries: { min: 1, max: 1000 },
} as const
export type SleepLimit = keyof typeof SLEEP_LIMITS

export const thresholdProblems = (v: Record<ThresholdName, string>) => rangeProblems(THRESHOLDS, v)
export const sleepProblems = (v: Record<SleepLimit, string>) => rangeProblems(SLEEP_LIMITS, v)

function rangeProblems<K extends string>(
  limits: Record<K, { min: number; max: number }>,
  v: Record<K, string>,
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {}
  for (const k of Object.keys(limits) as K[]) {
    const { min, max } = limits[k]
    const t = v[k].trim()
    const n = /^\d+$/.test(t) ? Number(t) : Number.NaN
    if (!(n >= min && n <= max))
      out[k] = localizeMessage(
        `A whole number from ${locale.value === 'es' ? formatNumber(min) : min} to ${locale.value === 'es' ? formatNumber(max) : max}.`,
      )
  }
  return out
}

export type SettingsRead = {
  guide: string
  guideDefault: string
  customGuide: boolean
  usageNote: string
  usageNoteDefault: string
  meaningExcluded: boolean
  staleDays: number
  longChars: number
  // Spec learning-memory B2 (older servers do not send them).
  entryLifetimes?: Record<string, number | null>
  entryLifetimesDefault?: Record<string, number | null>
  // Spec rsc-brain-sleep.
  sleepEnabled: boolean
  sleepHours: number
  sleepEntries: number
  // Spec rsc-brain-cleanup-with-permission.
  cleanupEnabled: boolean
}
type Edit = Partial<{
  guide: string
  usageNote: string
  meaningExcluded: boolean
  staleDays: number
  longChars: number
  entryLifetimes: Record<string, number | null>
  sleepEnabled: boolean
  sleepHours: number
  sleepEntries: number
  cleanupEnabled: boolean
}>
// The days a person typed for a type of entry: whole days from 1 to 3650, or empty for never (null). Undefined when
// it is neither.
export function lifetimeOf(v: string): number | null | undefined {
  const t = v.trim()
  if (!t) return null
  if (!/^\d{1,4}$/.test(t)) return undefined
  const n = Number(t)
  return n >= 1 && n <= 3650 ? n : undefined
}

// What lasts least first and «never» last, equal ones in the order given: how the types are listed on opening.
export function lifetimeOrder(
  types: readonly string[],
  days: Record<string, number | null | undefined>,
): string[] {
  const at = (t: string) => days[t] ?? Number.POSITIVE_INFINITY
  return [...types].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)))
}

// How much of its bar a lifetime fills, from 0 to 1: a logarithmic scale, so a week, a month and a year are told
// apart. Never fills it whole; the longest number stops short of it, so the two do not read alike.
export function lifetimeShare(days: number | null | undefined): number {
  if (days === null) return 1
  return days === undefined ? 0 : (0.92 * Math.log(days + 1)) / Math.log(3651)
}

// The days a type goes back to when «never» is switched off: the last ones there were in the box, or the saved ones,
// or the default, or a year when there was never a number.
export function lifetimeBack(
  last: string | undefined,
  saved: number | null | undefined,
  standard: number | null | undefined,
): string {
  return last ?? String(saved ?? standard ?? 365)
}

export type SettingsBody = Record<string, unknown> & { base: Record<string, unknown> }

// What a save of one part sends (per-field compare-and-set): in "base", what every field the part shows
// was when it read it, and beside it only the fields it changed. Nothing changed still goes, as a
// compare-only request: the server says whether someone changed those fields since (409 with their
// values) or that nothing changed. The guide goes as null when it is the default (empty, or the default
// text itself) and is compared as stored (null while the default).
export function settingsSave(read: SettingsRead, edit: Edit): SettingsBody {
  const out: SettingsBody = { base: {} }
  if (edit.guide !== undefined) {
    const g = edit.guide.trim()
    const next = !g || g === read.guideDefault.trim() ? null : g
    const was = read.customGuide ? read.guide : null
    out.base.guide = was
    if (next !== was) out.guide = next
  }
  if (edit.usageNote !== undefined) {
    out.base.usageNote = read.usageNote
    if (edit.usageNote.trim() !== read.usageNote) out.usageNote = edit.usageNote.trim()
  }
  for (const k of [
    'meaningExcluded',
    'staleDays',
    'longChars',
    'sleepEnabled',
    'sleepHours',
    'sleepEntries',
    'cleanupEnabled',
  ] as const) {
    if (edit[k] === undefined) continue
    out.base[k] = read[k]
    if (edit[k] !== read[k]) out[k] = edit[k]
  }
  // The lifetimes are compared whole (as the server reads them in force); only the types changed are sent.
  if (edit.entryLifetimes !== undefined && read.entryLifetimes) {
    out.base.entryLifetimes = read.entryLifetimes
    const changed = Object.fromEntries(
      Object.entries(edit.entryLifetimes).filter(([t, d]) => read.entryLifetimes?.[t] !== d),
    )
    if (Object.keys(changed).length) out.entryLifetimes = changed
  }
  return out
}

// What a person typed in the settings and did not save (texts, thresholds, the meaning search box): in
// this tab's memory only (never in storage, so a secret pasted by mistake never lands there), by account,
// brain and field, so moving between tabs keeps it; gone once saved, and at sign-out.
const drafts = new Map<string, string>()
const draftKey = (account: string, slug: string, field: string) => `${account}\u0000${slug}\u0000${field}`
export const fieldDrafts = {
  get: (account: string, slug: string, field: string) => drafts.get(draftKey(account, slug, field)),
  set: (account: string, slug: string, field: string, v: string) =>
    drafts.set(draftKey(account, slug, field), v),
  clear: (account: string, slug: string, field: string) => drafts.delete(draftKey(account, slug, field)),
  clearAll: () => drafts.clear(),
}
export const textDrafts = fieldDrafts

export type AdminAccount = {
  id: string
  kind: string
  name: string
  email: string | null
  isAdmin: boolean
  canCreateBrains: boolean
  status: string
  brains: number
  roles: Array<{ slug: string; name: string; role: string }>
  lastSeenAt: string | null
  createdAt: string
  mainKeys?: number
}
const byStatusThenName = (a: AdminAccount, b: AdminAccount) =>
  Number(a.status !== 'active') - Number(b.status !== 'active') ||
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })

export function serviceRows(accounts: readonly AdminAccount[]): AdminAccount[] {
  return accounts.filter((a) => a.kind === 'service').sort(byStatusThenName)
}

export function rolesLabel(roles: AdminAccount['roles']): string {
  if (!roles.length) return localizeMessage('No brains yet')
  return roles.map((r) => `${r.name} (${T.invite.role[r.role] ?? r.role})`).join(' · ')
}

// How many short keys of a main key work now, and the references they carry (at most five named).
export function refsLabel(live: number, refs: readonly string[]): string {
  if (!live) return localizeMessage('No short keys live')
  const head = `${formatNumber(live)} short ${live === 1 ? 'key' : 'keys'} live`
  if (!refs.length) return localizeMessage(head)
  const shown = refs.slice(0, 5).join(', ')
  return localizeMessage(
    refs.length > 5 ? `${head}: ${shown} and ${refs.length - 5} more` : `${head}: ${shown}`,
  )
}
