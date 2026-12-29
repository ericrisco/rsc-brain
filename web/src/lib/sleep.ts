// Sleep as the web tells it (spec rsc-brain-sleep, S9, S10, S15): how it is, what the last one changed, what of that was undone
// and what it leaves for a person; the lines of the log gathered by Sleep; and the instruction to ask an agent for one. A
// cleanup of what is blocked, with the permission of a person, is kept and told in the same way, in words of its own (spec
// rsc-brain-cleanup-with-permission).
import { T } from '../text.ts'
import { inSight } from './invisible.ts'

// A yes of a person, as the curators are told of it. A title or an address that is gone is null.
export type PermitProposal = {
  id: string
  title: string | null
  outcome: 'approved' | 'returned' | 'waits' | null
}
export type PermitPage = { address: string; title: string | null; outcome: 'changed' | null }
export type Permit = {
  id: string
  at: string
  by: { id: string; name: string }
  // asked: rsc-brain asked in their program, and the answer was yes. told: their agent said so, and it could not ask.
  how: 'asked' | 'told'
  scope: 'all' | 'some'
  words: string
  proposals: PermitProposal[]
  pages: PermitPage[]
  // What the agent had read that says those same words. With no title, it was purged, or whoever looks may not read it.
  seenIn?: { kind: 'entry' | 'page'; id: string; title?: string; address?: string }
}
export type SleepTold = {
  id: string
  // Only of a cleanup with permission.
  kind?: 'cleanup'
  // A Sleep that was given a permission has it too.
  permits?: Permit[]
  // The pages it left protected, as the one whose place each took was, and who had protected that one.
  protectedPages?: { address: string; title: string | null; by: { id: string; name: string } | null }[]
  session: string
  state: 'open' | 'closed' | 'left'
  by: { id: string; name: string }
  key: string
  openedAt: string
  until: string
  endedAt: string | null
  pages: { changed: number; left: number }
  left: string | null
  undoneAt: string | null
  undoneBy: { id: string; name: string } | null
  summary: string | null
  changes: number
  changedPages: { address: string; title: string; undone: boolean }[]
  joined: number
  separated: number
  waiting: string[]
  undoable: boolean
}
export type Keeper = { by: { id: string; name: string }; since: string; late: boolean }
export type SleepStatus = {
  enabled: boolean
  due: boolean
  since: string | null
  why: string[]
  running: {
    kind?: 'cleanup'
    by: { id: string; name: string }
    key: string
    since: string
    until: string
  } | null
  counts?: Record<string, number> | null
  nextFrom?: string | null
  last?: SleepTold | null
  // The one under way, for the curators.
  current?: SleepTold | null
  keeper?: Keeper | null
}
export type NotUndone = {
  address: string
  why: string
  other?: string
  editedBy?: string
  editedAt?: string
}
export type SleepUndone =
  | {
      undone: { address: string; revision: number }[]
      notUndone: NotUndone[]
      separated: { from: string; to: string }[]
      discarded?: { proposal: string; parts: number[] }[]
      // Of a cleanup, the proposals that it had returned.
      waitingAgain?: string[]
    }
  | { alreadyUndone: true }
// What stopping one with nothing to undo answers: it may have changed something meanwhile, or somebody undone it.
export type SleepStopped = {
  sleep: { state: string; pages: { changed: number }; undoneAt?: string | null }
}

// The words for one of them: those of a Sleep, but for the ones that a cleanup has of its own.
type Words = typeof T.sleep & Omit<typeof T.cleanup, keyof typeof T.sleep>
export const textOf = (x: { kind?: string } | null | undefined): Words =>
  (x?.kind === 'cleanup' ? { ...T.sleep, ...T.cleanup } : T.sleep) as Words

// A brain's name in the instruction is its slug, an address-like word; anything else is left out.
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const askSleep = (slug: string): string => T.sleep.askText(SLUG.test(slug) ? slug : 'this brain')
export const askCleanup = (slug: string): string =>
  SLUG.test(slug) ? T.cleanup.askText(slug) : T.cleanup.askTextHere

// What was done with a permission, by what came of each thing. `nothing`: with none of them.
export function doneWith(p: Permit) {
  const of = (outcome: PermitProposal['outcome']) => p.proposals.filter((x) => x.outcome === outcome)
  const changed = p.pages.filter((x) => x.outcome === 'changed')
  const untouched: (PermitProposal | PermitPage)[] = [
    ...of(null),
    ...p.pages.filter((x) => x.outcome === null),
  ]
  return {
    approved: of('approved'),
    returned: of('returned'),
    again: of('waits'),
    changed,
    untouched,
    nothing: untouched.length === p.proposals.length + p.pages.length,
  }
}
// The words of a permission, with what nobody sees written out; null once they were purged.
export function saidOf(words: string | null | undefined): string | null {
  const said = (words ?? '').trim()
  return said === '' || said === '[purged]' ? null : inSight(said)
}
export function seenSaid(seen: NonNullable<Permit['seenIn']>, who: string): string {
  const c = T.cleanup
  const page = seen.kind === 'page'
  if (!seen.title) return page ? c.seenPageHidden(who) : c.seenEntryHidden(who)
  return (page ? c.seenPage : c.seenEntry)(inSight(seen.title), who)
}

const proposalsOf = (s: SleepTold, outcome: PermitProposal['outcome']) =>
  new Set((s.permits ?? []).flatMap((p) => p.proposals.filter((x) => x.outcome === outcome).map((x) => x.id)))
    .size
// How many proposals it returned that are so still: undoing it makes them wait again.
export const gaveBack = (s: SleepTold): number => proposalsOf(s, 'returned')

// What undoing one did, in words.
export function whatWent(a: SleepUndone, sleep: SleepTold): string {
  if ('alreadyUndone' in a) return T.review.alreadyUndone
  const z = textOf(sleep)
  const c = T.cleanup
  const again = a.waitingAgain?.length ?? 0
  const withPermit = sleep.kind === 'cleanup' || (sleep.permits?.length ?? 0) > 0
  const discarded = withPermit ? (a.discarded ?? []).reduce((n, d) => n + d.parts.length, 0) : 0
  return [
    sleep.kind === 'cleanup' && a.undone.length === 0
      ? a.notUndone.length === 0
        ? c.doneAll
        : null
      : z.done(a.undone.length),
    a.separated.length ? z.doneApart(a.separated.length) : null,
    again ? c.doneAgain(again) : null,
    discarded ? c.doneDiscarded(discarded) : null,
    a.notUndone.length ? z.doneStays(a.notUndone.length) : null,
  ]
    .filter(Boolean)
    .join(' ')
}

// One word for how it is now. Somebody doing one comes before whether it is due.
export const stateOf = (s: SleepStatus): 'running' | 'off' | 'due' | 'resting' =>
  s.running ? 'running' : !s.enabled ? 'off' : s.due ? 'due' : 'resting'

export const reasonsOf = (s: SleepStatus): string[] =>
  s.why.flatMap((k) => T.sleep.why[k]?.(s.counts?.[k] ?? 1) ?? [])

// What it leaves for a person, one thing a line, without the marks of a list.
export const leftOf = (left: string | null): string[] =>
  (left ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)

// How much of it was undone, with what it returned and waits again. One that changed nothing has nothing undone.
export function undoneOf(s: SleepTold): { how: 'none' | 'some' | 'all'; pages: number } {
  const pages = s.changedPages.filter((p) => p.undone).length
  if (pages === 0 && s.separated === 0 && proposalsOf(s, 'waits') === 0) return { how: 'none', pages }
  return { how: stays(s) ? 'some' : 'all', pages }
}

// Something that it did is there still.
export const stays = (s: SleepTold): boolean =>
  s.changedPages.some((p) => !p.undone) || s.joined > s.separated || gaveBack(s) > 0

// The start of a long text, up to the end of a word.
export function startOf(text: string, most = 600): { text: string; cut: boolean } {
  if (text.length <= most) return { text, cut: false }
  const head = text.slice(0, most)
  const end = head.lastIndexOf(' ')
  return { text: `${(end > most / 2 ? head.slice(0, end) : head).trimEnd()}…`, cut: true }
}

export type LogItem<L> = { line: L } | { sleep: SleepTold; at: string; lines: L[] }

// The lines of the log with those of each Sleep together, where the last of them is. A line of a Sleep that is not told
// stays alone. A cleanup may have no line, as one that only returned proposals, and so may a Sleep that was given a permission:
// it is where it ended.
export function bySleep<L extends { at: string; sleep?: string | null }>(
  lines: L[],
  sleeps: Record<string, SleepTold>,
): LogItem<L>[] {
  const found = new Map<string, { sleep: SleepTold; at: string; lines: L[] }>()
  const out: LogItem<L>[] = []
  for (const line of lines) {
    const sleep = line.sleep ? sleeps[line.sleep] : undefined
    if (!sleep) {
      out.push({ line })
      continue
    }
    const group = found.get(sleep.id)
    if (group) group.lines.push(line)
    else {
      const made = { sleep, at: line.at, lines: [line] }
      found.set(sleep.id, made)
      out.push(made)
    }
  }
  for (const sleep of Object.values(sleeps)) {
    if ((sleep.kind !== 'cleanup' && !sleep.permits?.length) || found.has(sleep.id)) continue
    const at = sleep.endedAt ?? sleep.openedAt
    const older = out.findIndex((x) => Date.parse('line' in x ? x.line.at : x.at) < Date.parse(at))
    out.splice(older < 0 ? out.length : older, 0, { sleep, at, lines: [] })
  }
  return out
}

// What stands in the way of undoing one: the pages a person may undo anyway, and those that stay whatever they say.
export const inTheWay = (stays: NotUndone[]): { ask: NotUndone[]; stay: NotUndone[] } => ({
  ask: stays.filter((x) => x.why === 'changed'),
  stay: stays.filter((x) => x.why !== 'changed'),
})
