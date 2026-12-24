// A change of the wiki as the web reads it (spec learning-memory A2 through v1), a shared resource under
// `brain:<slug>:review`: an Undo here, or a wiki.changed event of the live feed, reloads it. It is reached from the log.
import { api } from '../../api/index.ts'
import { invalidate, resource } from '../../api/resource.ts'

export type Change = {
  id: string
  at: string
  actor: { id: string; name: string }
  keyName: string | null
  ref: string | null
  proposalId: string | null
  title: string
  parts: number
  // `kept` and `kept_by_agent`: what somebody kept while changes were reviewed, before v0.16.
  state: 'accepted' | 'kept' | 'kept_by_agent' | 'undone' | 'partly_undone'
  decidedBy: string | null
  decidedAt: string | null
  pages?: Array<{ address: string; op: string | null }>
  comment?: string | null
  correction?: string | null
  // The agent that kept it then, also once a person undid it.
  agentReview?: {
    agent: string
    account: { id: string; name: string }
    keyName: string
    reason: string | null
    at: string
  } | null
}
export type Part = {
  part: number
  op: string | null
  address: string
  // Its title once the change was made (older servers do not say it; null when purged).
  title?: string | null
  revisionBefore: number | null
  revisionAfter: number
  created: boolean
  dependsOn: number[]
  diff: string
  state: 'applied' | 'undone'
  operation?: {
    op: string
    reason: string | null
    kind?: string
    to?: string
    from?: string
    status?: string
  } | null
  // What it changed besides the body, before and after; `purged`: it went with a purge, so it cannot be shown.
  fields: Field[]
}
export type SourceRef = { entryId: string } | { url: string; title?: string | null }
type Of<K extends string, V> = { field: K; before: V | null; after: V | null; purged?: boolean }
export type Field =
  | Of<'type' | 'title' | 'summary' | 'status' | 'supersededBy' | 'address', string>
  | Of<'tags', string[]>
  | Of<'sources', SourceRef[]>
  | Of<'links', Array<{ kind: string; to: string }>>
// An entry among the sources, named as this person may read it: no title when it is forgotten or purged for them.
export type SourceEntry = { id: string; title: string | null; state: 'active' | 'forgotten' | 'purged' }
export type ChangeDetail = { change: Change; parts: Part[]; sourceEntries: SourceEntry[] }
export type UndoAnswer =
  | {
      change: Change
      undone: Array<{ address: string; revision: number }>
      discarded: number[]
      correction?: string
      overwritten?: Array<{ address: string; revisions: number[]; editedBy: string[]; leftAsIs?: string[] }>
    }
  | { alreadyUndone: true }
export type Conflict = {
  pages: Array<{
    address: string
    changeRevision: number
    currentRevision: number
    editedBy?: string
    editedAt?: string
    differs?: string[]
    links?: Array<{ from: string; kind: string; now: 'added' | 'removed' }>
  }>
  addresses?: Array<{ address: string; heldBy: string }>
}

export const changeHref = (slug: string, id: string) =>
  `/b/${encodeURIComponent(slug)}/wiki/log/${encodeURIComponent(id)}`

export const changeResource = (slug: string, id: string) =>
  resource(`brain:${slug}:review:one:${id}`, () => api.call<ChangeDetail>('change', { path: { id } }))

// After an undo: the change, the brain's numbers and the pages it touched read again.
export function undone(slug: string): void {
  invalidate(`brain:${slug}:review`)
  invalidate('brains')
  invalidate(`brain:${slug}:wiki`)
  invalidate(`brain:${slug}:proposals`)
}

// The parts an undo of `chosen` must take along: a part that stays may not need one that goes, so whatever needs a
// chosen part (directly or through others) goes too (the server refuses otherwise: missing_dependencies).
export function withNeeders(parts: Part[], chosen: number[]): number[] {
  const out = new Set(chosen)
  let grew = true
  while (grew) {
    grew = false
    for (const p of parts) {
      if (p.state !== 'applied' || out.has(p.part)) continue
      if (p.dependsOn.some((d) => out.has(d))) {
        out.add(p.part)
        grew = true
      }
    }
  }
  return [...out].sort((a, b) => a - b)
}
