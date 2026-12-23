// The logic of the journal screens (spec B6 «Journal», B1), kept free of the DOM so it is tested on its
// own: authorship in words, what a person may do with an entry (the server's can() rules, so the web
// never offers what the API refuses nor hides what it allows), what a correction is about, relations in
// words and as requests, the filters of Sessions, and draft keys.

import { T } from '../text.ts'
import { clientLabel } from './brains.ts'
import { plainText } from './markdown.ts'

type Named = { id: string; name: string }

// «Claude Code of Eric», «RSC Factory (run r_x, step 3) on behalf of Eric» (spec B6 «Entry»).
export function byline(e: {
  author: Named
  onBehalf: Named | null
  client: string | null
  ref: string | null
}) {
  const ref = e.ref ? ` (${e.ref})` : ''
  const j = T.journal
  if (e.onBehalf) return j.onBehalf(e.author.name, ref, e.onBehalf.name)
  if (e.client === 'web') return j.inTheWeb(e.author.name)
  // The client as Activity and «Who read this» say it (one name everywhere).
  const client = clientLabel(e.client)
  if (client) return j.clientOf(client, e.author.name, ref)
  return `${e.author.name}${ref}`
}

export type Powers = {
  correct: boolean
  forget: boolean
  schedule: boolean
  pin: boolean
  relate: boolean
  recover: boolean
  addCorrection: boolean
}

const RANK: Record<string, number> = { reader: 1, contributor: 2, curator: 3 }
const atLeast = (role: string | null, min: string) => (RANK[role ?? ''] ?? 0) >= (RANK[min] ?? 99)

// What the person signed in to the web may do with an entry (src/auth/can.ts): changing, dating and
// forgetting are for its author (contributor or more) or a curator; pinning and recovering for curators;
// relating and adding corrections for contributors or more. An archived brain is read-only.
export function entryPowers(
  e: { state: string; authorId: string },
  who: { role: string | null; me: string; archived: boolean },
): Powers {
  const open = !who.archived
  const active = open && e.state === 'active'
  const curator = atLeast(who.role, 'curator')
  const mine = e.authorId === who.me && atLeast(who.role, 'contributor')
  return {
    correct: active && (curator || mine),
    forget: active && (curator || mine),
    schedule: active && (curator || mine),
    pin: active && curator,
    relate: active && atLeast(who.role, 'contributor'),
    recover: open && e.state === 'forgotten' && curator,
    addCorrection: open && e.state !== 'purged' && atLeast(who.role, 'contributor'),
  }
}

// Superseding an entry, or dismissing it when it is a correction, decides about someone's word: its
// author (contributor or more) or a curator, in an active brain (src/auth/can.ts relation.decide).
export function mayDecide(
  e: { authorId: string },
  who: { role: string | null; me: string; archived: boolean },
): boolean {
  if (who.archived) return false
  return atLeast(who.role, 'curator') || (e.authorId === who.me && atLeast(who.role, 'contributor'))
}

// What a person may decide on a conflict: keep one side (the other is superseded), or say they are not
// related (each correction among them is dismissed). Keeping `to` against what an agent asked (that `from`
// supersedes it, waiting for a person) is an answer about `to`: its author may give it.
export function conflictActions(
  c: {
    from: { authorId: string; type: string }
    to: { authorId: string; type: string }
    relation?: { kind: string; status: string }
  },
  who: { role: string | null; me: string; archived: boolean },
): { keepFrom: boolean; keepTo: boolean; notRelated: boolean } {
  const asked = c.relation?.kind === 'supersedes' && c.relation.status === 'pending_person'
  return {
    keepFrom: mayDecide(c.to, who),
    keepTo: mayDecide(c.from, who) || (asked && mayDecide(c.to, who)),
    notRelated:
      [c.from, c.to].every((x) => x.type !== 'correction' || mayDecide(x, who)) &&
      atLeast(who.role, 'contributor') &&
      !who.archived,
  }
}

// A correction written in the web names what it is about among its references.
export function aboutOf(refs: string[]): { page: string | null; entry: string | null; rest: string[] } {
  let page: string | null = null
  let entry: string | null = null
  const rest: string[] = []
  for (const r of refs) {
    if (page === null && r.startsWith('page:')) page = r.slice(5)
    else if (entry === null && r.startsWith('entry:')) entry = r.slice(6)
    else rest.push(r)
  }
  return { page, entry, rest }
}

export type RelationLike = {
  kind: string
  direction: 'out' | 'in'
  status: string
  other: { id: string; title: string | null; type: string; state: string }
}

// The relation from this entry's side.
export function relationWords(r: RelationLike): string {
  const j = T.journal.relation
  const base =
    r.kind === 'contradicts'
      ? r.direction === 'out'
        ? j.contradicts
        : j.contradictedBy
      : r.kind === 'supersedes'
        ? r.direction === 'out'
          ? j.supersedes
          : j.supersededBy
        : j.notRelated
  if (r.status === 'pending_person') return `${base} ${j.waits}`
  if (r.status === 'rejected') return `${base} ${j.turnedDown}`
  return base
}

// A choice in the "Relate" form, as the request: «this one is superseded by the other» swaps the two.
export type RelateChoice = 'contradicts' | 'supersedes' | 'superseded' | 'not_related'
export function relateBody(choice: RelateChoice, here: string, other: string) {
  if (choice === 'superseded') return { from: other, to: here, kind: 'supersedes' }
  return { from: here, to: other, kind: choice }
}

// A session in a line: its purpose. The session a key gets by writing without opening one has none: it is
// «Unnamed work · <client>», and the one the web keeps for a person's edits is «Web edits · <person>», the
// same everywhere it is named.
export function sessionLabel(s: {
  purpose: string
  day: string | null
  client?: string | null
  author?: { name: string } | null
  who?: string
  // A session with no purpose is titled by the first line of its summary, when it has one.
  summary?: string | null
}): string {
  if (s.day) {
    if (s.client === 'web') return T.journal.webEdits(s.author?.name ?? s.who ?? '')
    return T.journal.unnamedWork(clientLabel(s.client) ?? T.journal.anAgent)
  }
  const purpose = s.purpose.trim()
  if (purpose) return purpose
  const head = firstLine(s.summary ?? '')
  return head || T.journal.noPurpose
}

// A session as a row of a list says it (spec web-decidir-brain-factory, B6): what it did first. A service names all its
// sessions by the role of the step, and a key that wrote without opening one gives no purpose at all; those go by the
// last thing they wrote, and what they were opened as is said after it.
export function sessionWhat(
  s: Parameters<typeof sessionLabel>[0] & { headline?: string | null; ref?: string | null },
): { title: string; as: string | null } {
  const label = sessionLabel(s)
  const did = plainText(s.headline ?? '').trim()
  const generic = s.day ? s.client !== 'web' : !s.purpose.trim() || runOf(s.ref) !== null
  if (!did || !generic) return { title: label, as: null }
  // A key that wrote without opening a session gave no name to say after it.
  const as = !s.day && s.purpose.trim() ? label : null
  return { title: did.length <= TITLE_MAX ? did : `${did.slice(0, TITLE_MAX - 1).trimEnd()}…`, as }
}

// The run a session belongs to, when its reference is a run's own («run r_3f9a1c2e, step 1»), and its step. A person's
// reference that mentions a run among other things is not one.
export const runOf = (ref: string | null | undefined): string | null =>
  /^\s*run\s+([\w-]+)/i.exec(ref ?? '')?.[1] ?? null
export const stepOf = (ref: string | null | undefined): string | null =>
  /\bstep\s+([\w.-]+)/i.exec(ref ?? '')?.[1] ?? null

// The sessions of a list as it reads: those of one run that follow each other go together.
export function byRun<S extends { id: string; ref: string | null }>(
  items: readonly S[],
): Array<{ run: string | null; items: S[] }> {
  const out: Array<{ run: string | null; items: S[] }> = []
  for (const s of items) {
    const run = runOf(s.ref)
    const before = out.at(-1)
    if (run && before?.run === run) before.items.push(s)
    else out.push({ run, items: [s] })
  }
  return out
}

const TITLE_MAX = 90
// The first line of a summary as a title: its words without marks, cut to fit a heading.
function firstLine(summary: string): string {
  const line = summary
    .split('\n')
    .map((l) => plainText(l))
    .find((l) => l.length > 0)
  if (!line) return ''
  return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1).trimEnd()}…`
}

// A session the web or a key opened by writing, with no one to close it with a summary: it is ongoing, and no
// summary is waited for. (The idle sweep closes it later.)
type Status = { status: string; day: string | null }
export const isImplicit = (s: Status) => s.status === 'open' && s.day !== null
export const statusWord = (s: Status, words: Record<string, string>) =>
  isImplicit(s) ? T.journal.ongoing : (words[s.status] ?? s.status)
export const withoutSummaryNote = (s: Status & { status: string }, stillOpen: string, closed: string) =>
  isImplicit(s) ? T.journal.ongoingNote : s.status === 'open' ? stillOpen : closed

export const SESSION_FILTERS = [
  'status',
  'client',
  'author',
  'type',
  'ref',
  'from',
  'to',
  'uncompiled',
] as const
export type SessionFilters = Partial<Record<(typeof SESSION_FILTERS)[number], string>>

// The filters of Sessions as the query of GET /v1/brains/{slug}/sessions.
export function sessionQuery(f: SessionFilters): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of SESSION_FILTERS) {
    const v = (f[k] ?? '').trim()
    if (!v) continue
    out[k] = k === 'uncompiled' ? '1' : k === 'from' ? localDay(v) : k === 'to' ? localDay(v, true) : v
  }
  return out
}

// A day typed in a date field, as the instant it starts (or, with `end`, the last millisecond of it) where the person
// is: the same days the times on screen are shown in, as the audit filters them (round 3). Anything else goes as typed.
function localDay(ymd: string, end = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0))
  return new Date(start.getTime() - (end ? 1 : 0)).toISOString()
}

// A later page of a list, added after what the first page holds (a fresh first page may already have it).
export function mergeById<T extends { id: string }>(first: T[], more: T[]): T[] {
  const seen = new Set(first.map((x) => x.id))
  return [...first, ...more.filter((x) => !seen.has(x.id))]
}

// The day of a date-only value (a review date, an expiry), for its date field. Such a value is kept as midnight UTC of
// its day and shown with T.day in UTC, so the field and the text agree wherever the person is.
export const dayOf = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '')

// A draft of the journal, per person, brain and thing, in hex: a name made of letters could spell a word
// the draft's guard against secrets refuses ("code"), and the form would break.
export function journalDraftKey(account: string, slug: string, what: string): string {
  let h = 0x811c9dc5
  for (const ch of `${account}\u0000${slug}\u0000${what}`) {
    h ^= ch.codePointAt(0) ?? 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `journal.${h.toString(16).padStart(8, '0')}`
}

// What a new correction is about at first: what the person came from; else a page, unless the wiki has
// none yet (a new brain), where a page could not be picked and «nothing in particular» is the way through.
export function correctionAbout(o: {
  fromEntry: string
  fromPage: string
  pages: number | undefined
}): 'entry' | 'page' | 'nothing' {
  if (o.fromEntry) return 'entry'
  if (o.fromPage) return 'page'
  return o.pages === 0 ? 'nothing' : 'page'
}
