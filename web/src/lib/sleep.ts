// Sleep as the web tells it (spec rsc-brain-sleep, S9, S10, S15): how it is, what the last one changed, what of that was undone
// and what it leaves for a person; the lines of the log gathered by Sleep; and the instruction to ask an agent for one.
import { T } from '../text.ts'

export type SleepTold = {
  id: string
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
  running: { by: { id: string; name: string }; key: string; since: string; until: string } | null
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
    }
  | { alreadyUndone: true }
// What stopping one with nothing to undo answers: it may have changed something meanwhile, or somebody undone it.
export type SleepStopped = {
  sleep: { state: string; pages: { changed: number }; undoneAt?: string | null }
}

// A brain's name in the instruction is its slug, an address-like word; anything else is left out.
export const askSleep = (slug: string): string =>
  T.sleep.askText(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? slug : 'this brain')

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

// How much of it was undone. A Sleep that changed nothing has nothing undone.
export function undoneOf(s: SleepTold): { how: 'none' | 'some' | 'all'; pages: number } {
  const pages = s.changedPages.filter((p) => p.undone).length
  const all = pages === s.changedPages.length && s.separated >= s.joined
  if (pages === 0 && s.separated === 0) return { how: 'none', pages }
  return { how: all ? 'all' : 'some', pages }
}

// Something that it changed is there still.
export const stays = (s: SleepTold): boolean =>
  s.changedPages.some((p) => !p.undone) || s.joined > s.separated

// The start of a long text, up to the end of a word.
export function startOf(text: string, most = 600): { text: string; cut: boolean } {
  if (text.length <= most) return { text, cut: false }
  const head = text.slice(0, most)
  const end = head.lastIndexOf(' ')
  return { text: `${(end > most / 2 ? head.slice(0, end) : head).trimEnd()}…`, cut: true }
}

export type LogItem<L> = { line: L } | { sleep: SleepTold; at: string; lines: L[] }

// The lines of the log with those of each Sleep together, where the last of them is. A line of a Sleep that is not told
// stays alone.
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
  return out
}

// What stands in the way of undoing one: the pages a person may undo anyway, and those that stay whatever they say.
export const inTheWay = (stays: NotUndone[]): { ask: NotUndone[]; stay: NotUndone[] } => ({
  ask: stays.filter((x) => x.why === 'changed'),
  stay: stays.filter((x) => x.why !== 'changed'),
})
