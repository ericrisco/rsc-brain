// Activity in words (spec B6 «Activity: en vivo», T037): who did what, with which client, and the filters by
// client, kind and reference. A Factory reference links to its run only when the installation has a Factory
// address that passes the same safe-address rule as the server (plan §3.5, CA9); otherwise it is text.
import { KEEP, type LiveEvent } from '../live/stream.ts'
import { T } from '../text.ts'
import { clientLabel } from './brains.ts'
import { isAddress } from './markdown.ts'
import { doerKey, placeKey } from './pulse.ts'

// The same rule as src/core/urls.ts (a test keeps them equal): http(s), a plain host, an optional port and
// path; no credentials, no query, no fragment.
export const SAFE_URL = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/

// The kinds a person filters by, in the order they matter: what changed first, what was looked at last.
export const KINDS = [
  { id: 'writes', test: (k: string) => k.startsWith('entry.') },
  { id: 'sessions', test: (k: string) => k.startsWith('session.') },
  { id: 'proposals', test: (k: string) => k.startsWith('proposal.') },
  { id: 'wiki', test: (k: string) => k.startsWith('wiki.') },
  { id: 'searches', test: (k: string) => k === 'search' },
  { id: 'reads', test: (k: string) => k === 'read' },
] as const

export const kindOf = (k: string) => KINDS.find((x) => x.test(k))?.id ?? ''

export type Said = {
  who: string
  client: string | null
  did: string
  what: string | null
  kind: string
  // Who an agent's key acted for.
  forWhom: string | null
}

// What a change to an entry was, from its label: forgetting and recovering say so (the label is not a title
// then), a relation says how, anything else is an edit (the label is the new title).
function entryChange(label: string | null): { did: string; what: string | null } {
  const d = T.activity.changed
  if (label === 'forgotten') return { did: d.forgot, what: null }
  if (label === 'recovered') return { did: d.recovered, what: null }
  const rel = label ? /^([a-z_-]+) \(([a-z_ ]+)\)$/.exec(label) : null
  if (rel) return { did: d.related, what: `${rel[1]?.replace(/[-_]/g, ' ')} (${rel[2]})` }
  return { did: d.edited, what: label }
}

// A label holds names and titles people chose, so it can look like anything: reading one never fails.
const own = (words: Record<string, string>, k: string) => (Object.hasOwn(words, k) ? words[k] : undefined)
// A name in quotes, as JSON (src/domain/wiki/labels.ts writes them so): it may hold a colon, or quotes of its own.
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"'
const unquoted = (json: string): string => {
  try {
    return String(JSON.parse(json))
  } catch {
    return json
  }
}

// Which key did it, and to what, in the labels that name one: «<verb> by <who> with the key <key>: <title>», and for a
// write only «by <key>». The key comes in quotes, so nothing in it is taken for the title. Before v0.10 it came bare:
// with one colon after it there is one way to read it; with more, a name or a title holds one, nobody can tell which,
// and all of it is shown as it is.
function byKey(label: string): { verb: string; key: string | null; title: string } | null {
  const m = /^(Kept|Approved|Partly approved|Written directly) by (.+)$/s.exec(label)
  if (!m) return null
  const [, verb, rest] = m as unknown as [string, string, string]
  const who = verb === 'Written directly' ? '' : `(?:${QUOTED}|[^":]+?) with the key `
  const quoted = new RegExp(`^${who}(${QUOTED}): (.+)$`, 's').exec(rest)
  if (quoted) return { verb, key: unquoted(quoted[1] as string), title: quoted[2] as string }
  const bare = new RegExp(
    `^${verb === 'Written directly' ? '' : '.+? with the key '}([^":]+): (.+)$`,
    's',
  ).exec(rest)
  if (bare && rest.indexOf(': ') === rest.lastIndexOf(': '))
    return { verb, key: bare[1] as string, title: bare[2] as string }
  return { verb, key: null, title: rest }
}

// What a key wrote, without the words that say it was a key: the line says who and with which key beside it.
export function writtenTitle(label: string): string | null {
  const by = byKey(label)
  return by?.verb === 'Written directly' && by.key !== null ? by.title : null
}

// A change to the wiki, from its summary: a direct edit names the page without jargon; a proposal applied
// names its summary.
function wikiChange(label: string | null): { did: string; what: string | null } {
  const d = T.activity.wiki
  if (!label) return { did: d.changed, what: null }
  if (label === 'purge') return { did: d.purged, what: null }
  const direct = /^Direct (create|edit|move|retire|supersede|delete|[a-z]+): (.+)$/.exec(label)
  if (direct) return { did: own(d.op, direct[1] as string) ?? d.changed, what: direct[2] ?? null }
  const status = /^Direct status → ([a-z]+): (.+)$/.exec(label)
  if (status) return { did: d.status(status[1] as string), what: status[2] ?? null }
  const back = /^Back to revision (\d+): (.+)$/.exec(label)
  if (back) return { did: d.back(back[1] as string), what: back[2] ?? null }
  const undone = /^(?:Undone|Partly undone): (.+?)(?: \(\d+ waiting parts? discarded\))?$/.exec(label)
  if (undone) return { did: d.undone, what: undone[1] ?? null }
  const by = byKey(label)
  if (by?.verb === 'Written directly') return { did: d.written, what: by.title }
  if (by?.verb === 'Kept')
    return { did: d.keptByAgent, what: by.key === null ? by.title : d.withKey(by.title, by.key) }
  if (by) return { did: d.applied, what: by.title }
  const debate = /^(Marked|Unmarked) debate: (.+)$/.exec(label)
  if (debate) return { did: debate[1] === 'Marked' ? d.debate : d.undebate, what: debate[2] ?? null }
  const fine = /^(Marked|Unmarked) as fine: (.+)$/.exec(label)
  if (fine) return { did: fine[1] === 'Marked' ? d.fine : d.unfine, what: fine[2] ?? null }
  // An applied proposal: its summary is the proposal's title, after the server's own words for how it went in.
  return {
    did: d.applied,
    what: label.replace(/^(?:Approved|Partly approved|Applied at once): /, ''),
  }
}

const isEntry = (e: LiveEvent) => e.target?.id?.startsWith('ent_') === true

// A program that copies the wiki reads many pages at once, and the server says how many where the address of one would
// go (src/domain/wiki/sync.ts). How many, or null when it is not that: an address holds no space.
export function copiedPages(e: LiveEvent): number | null {
  if (e.kind !== 'read' || isEntry(e)) return null
  const m = /^(\d+) pages$/.exec(e.target?.label ?? '')
  return m ? Number(m[1]) : null
}

// Where it happened, by the same names as the drawing (lib/pulse.ts), as far as the event says it: a change to the wiki
// names its page only when someone wrote it directly.
export function placeOf(e: LiveEvent): string | null {
  if (e.kind === 'search' || copiedPages(e) !== null) return placeKey({ kind: 'several', area: null })
  if (e.kind.startsWith('entry.') || (e.kind === 'read' && isEntry(e)))
    return placeKey({ kind: 'journal', area: null })
  const page = e.kind === 'read' ? e.target?.label : e.kind === 'wiki.changed' ? directPage(e) : null
  return page && isAddress(page) ? (page.split('/')[0] as string) : null
}
const directPage = (e: LiveEvent) =>
  /^(?:Direct [a-z]+(?: → [a-z]+)?|Back to revision \d+): (.+)$/.exec(e.target?.label ?? '')?.[1] ?? null

export function describeEvent(e: LiveEvent): Said {
  const a = T.activity
  const label = e.target?.label ?? null
  let did = own(a.did, e.kind) ?? e.kind
  let what: string | null = label
  const copied = copiedPages(e)
  if (copied !== null) {
    did = a.copied(copied, 1)
    what = null
  } else if (e.kind === 'read' && isEntry(e)) did = a.readEntry
  else if (e.kind === 'search') what = e.query ? `“${e.query}”` : null
  else if (e.kind === 'proposal.decided') {
    // Its status, then, when a key decided (spec v0.7), "with the key <name>".
    const [status, ...key] = (label ?? '').split(' ')
    did = status ? `${did}: ${status.replace(/_/g, ' ')}` : did
    what = key.length ? key.join(' ') : null
  } else if (e.kind === 'entry.changed') ({ did, what } = entryChange(label))
  else if (e.kind === 'wiki.changed') ({ did, what } = wikiChange(label))
  return {
    who: e.who?.name || a.installation,
    client: clientLabel(e.client),
    did,
    what,
    kind: kindOf(e.kind),
    forWhom: e.onBehalf?.name || null,
  }
}

// One row of the feed: an event, or what one person did in a row with one program (`events`, newest first), said once
// and opened to see each. What was looked at always goes together; what was written keeps its titles in sight, unless
// there are many.
type Burst = 'copies' | 'reads' | 'entries' | 'searches' | 'writes' | 'wiki'
// `key`: the same as long as the row is.
export type FeedRow = { key: string; e: LiveEvent; events: LiveEvent[]; burst: Burst | null; pages: number }
// As long as nothing breaks it for this long, and no longer than an hour: the list still has to say when.
export const BREAK_MS = 10 * 60_000
export const ROW_MS = 60 * 60_000
export const MANY_WRITES = 5

function burstOf(e: LiveEvent): Burst | null {
  if (e.kind === 'search') return 'searches'
  if (e.kind === 'read') return copiedPages(e) !== null ? 'copies' : isEntry(e) ? 'entries' : 'reads'
  if (e.kind === 'entry.saved' || e.kind === 'entry.revised' || e.kind === 'entry.repeated') return 'writes'
  return e.kind === 'wiki.changed' ? 'wiki' : null
}

// Which row each event went to, and when that row began, from one time to the next: a row keeps its name, and what is in
// it, while it grows and while its oldest events leave the day.
export type Rows = Map<string, { key: string; from: number }>

export function groupEvents(events: readonly LiveEvent[], known: Rows = new Map()): FeedRow[] {
  type Open = FeedRow & { from: number; last: number; at: number }
  const rows: Open[] = []
  const open = new Map<string, Open>()
  // Oldest first: an hour is counted from the first of a row, which does not change when something new comes.
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as LiveEvent
    const burst = burstOf(e)
    const by = burst && JSON.stringify([burst, e.who?.id, clientLabel(e.client), e.onBehalf?.id])
    const at = Date.parse(e.at)
    const was = known.get(e.id)
    const row = by ? open.get(by) : undefined
    if (row && (was ? was.key === row.key : at - row.last <= BREAK_MS && at - row.from <= ROW_MS)) {
      row.events.unshift(e)
      row.e = e
      row.last = at
      row.at = i
      row.pages += copiedPages(e) ?? 0
      if (!was) known.set(e.id, { key: row.key, from: row.from })
      continue
    }
    const { key, from } = was ?? { key: e.id, from: at }
    const made = { key, e, events: [e], burst, pages: copiedPages(e) ?? 0, from, last: at, at: i }
    if (!was) known.set(e.id, { key, from })
    rows.push(made)
    if (by) open.set(by, made)
  }
  const few = (r: FeedRow) => (r.burst === 'writes' || r.burst === 'wiki') && r.events.length < MANY_WRITES
  const place = new Map(events.map((e, i) => [e, i]))
  return rows
    .flatMap((r): Pick<Open, keyof FeedRow | 'at'>[] =>
      few(r) ? r.events.map((e) => ({ ...r, key: `${e.id}.`, e, events: [e], at: place.get(e) ?? 0 })) : [r],
    )
    .sort((x, y) => x.at - y.at)
    .map(({ key, e, events, burst, pages }) => ({ key, e, events, burst, pages }))
}

// The words of a row: what was done, to what, and how many times when that is not said already (0 when it is).
const NAMED = 3
export function sayRow(r: FeedRow): { did: string; what: string | null; times: number } {
  const a = T.activity
  const n = r.events.length
  const one = describeEvent(r.e)
  if (n === 1 || !r.burst) return { did: one.did, what: one.what, times: 0 }
  if (r.burst === 'copies') return { did: a.copied(r.pages, n), what: null, times: 0 }
  if (r.burst === 'writes') return { did: a.wroteTimes(n), what: null, times: 0 }
  if (r.burst === 'wiki') return { did: a.wikiTimes(n), what: null, times: 0 }
  const what = [...new Set(r.events.map((e) => describeEvent(e).what).filter((w) => w !== null))]
  if (what.length <= 1) return { did: one.did, what: what[0] ?? null, times: n }
  const named = what.slice(0, NAMED).join(', ')
  const said = what.length > NAMED ? a.andMore(named, what.length - NAMED) : named
  if (r.burst === 'searches') return { did: a.searchedTimes(n), what: said, times: 0 }
  return {
    did: (r.burst === 'reads' ? a.readPages : a.readEntries)(what.length),
    what: said,
    times: n > what.length ? n : 0,
  }
}

// How many new events wait while paused, as the filters would show them; past the cap, its number and a «+».
export function waitingLabel(
  waiting: readonly LiveEvent[],
  f: ActivityFilters,
  overflow: boolean,
  keep = KEEP,
): string {
  if (overflow) return `${keep}+`
  return String(filterEvents(waiting, f).length)
}

// `who`, `area` and the stretch [from, to) are the choices of the drawing (lib/pulse.ts); the rest, the list's own.
export type ActivityFilters = {
  client: string
  kind: string
  ref: string
  who?: string
  area?: string
  from?: number | null
  to?: number | null
}

export function filterEvents(events: readonly LiveEvent[], f: ActivityFilters): LiveEvent[] {
  const ref = f.ref.trim().toLowerCase()
  const { from = null, to = null } = f
  const during = (e: LiveEvent) => {
    const at = Date.parse(e.at)
    return (from === null || at >= from) && (to === null || at < to)
  }
  return events.filter(
    (e) =>
      (!f.client || clientLabel(e.client) === f.client) &&
      (!f.kind || kindOf(e.kind) === f.kind) &&
      (!ref ||
        (e.key?.ref ?? '').toLowerCase().includes(ref) ||
        (e.sessionRef ?? '').toLowerCase().includes(ref)) &&
      (!f.who || doerKey(e.who?.id ?? null, e.client) === f.who) &&
      (!f.area || placeOf(e) === f.area) &&
      ((from === null && to === null) || during(e)),
  )
}

// The clients seen, as a person says them, for the filter.
export function clientsOf(events: readonly LiveEvent[]): string[] {
  const seen = new Set<string>()
  for (const e of events) {
    const c = clientLabel(e.client)
    if (c) seen.add(c)
  }
  return [...seen].sort((x, y) => x.localeCompare(y))
}

// The run id RSC Factory gives a run and stamps on its keys' references: "r_" and 8 lowercase hex characters
// (rsc-factory src/core/engine.ts), a word of its own (not part of a longer one, nor joined by a hyphen).
export const RUN_ID = /(?:^|[^A-Za-z0-9_-])(r_[0-9a-f]{8})(?![A-Za-z0-9_-])/

// `<factoryUrl>/runs/<runId>` for a reference that names a Factory run, written by a service account (an
// event's key.service, a session's viaService), with a safe Factory address; null otherwise (the reference is
// shown as text). A person may type a run-like id into a reference of their own: that is not a run.
export function factoryRunHref(
  factoryUrl: string | null | undefined,
  ref: string | null | undefined,
  byService: boolean | undefined,
): string | null {
  if (byService !== true || !factoryUrl || !ref || !SAFE_URL.test(factoryUrl)) return null
  const run = RUN_ID.exec(ref)?.[1]
  if (!run) return null
  return `${factoryUrl.replace(/\/+$/, '')}/runs/${run}`
}

// A forget heard live (entry.changed «forgotten») takes the title off the rows already shown for that entry,
// for anyone but a curator, as the server does for what it sends after (pack rule 7, the journal's rule). A
// recovery heard after it gives the title back. A closed session's label is its summary's title: the row
// goes blank when its summary entry is forgotten. Newest first.
export function hideForgotten(events: readonly LiveEvent[], curator: boolean): LiveEvent[] {
  if (curator) return [...events]
  const gone = new Set<string>()
  const back = new Set<string>()
  return events.map((e) => {
    const id = e.target?.id
    if (!id) return e
    if (e.kind === 'entry.changed' && (e.target?.label === 'forgotten' || e.target?.label === 'recovered')) {
      if (!gone.has(id) && !back.has(id)) (e.target?.label === 'forgotten' ? gone : back).add(id)
      return e
    }
    const entry = e.kind === 'session.closed' ? e.summaryEntryId : id
    return entry && gone.has(entry) && e.target ? { ...e, target: { ...e.target, label: null } } : e
  })
}
