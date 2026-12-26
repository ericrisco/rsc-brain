// The evidence of an item, line by line, and what it comes to (spec learning-memory C2, CA-C19).
import { T } from '../text.ts'

export type EvidenceLine = {
  fact: string
  side: 'for' | 'against'
  weight: string
  error: boolean
  at: string
  session: string
  note?: string
}

// The lines summed up in plain words: how many sessions used it, left it unused (a use later in the same run takes
// that back) and flagged it misleading, how many times agents repeated it, and how many changes that cited it a person
// undid and did not bring back.
export function summary(facts: EvidenceLine[]): {
  used: number
  unused: number
  misleading: number
  repeated: number
  undone: number
} {
  const n = (f: string) => facts.filter((x) => x.fact === f).length
  return {
    used: facts.filter((x) => (x.fact === 'used' || x.fact === 'useful') && Number(x.weight) > 0).length,
    unused: Math.max(0, n('unused') - n('unused_retracted')),
    misleading: n('misleading'),
    repeated: n('reinforced'),
    undone: Math.max(0, n('person_error') - n('person_error_retracted')),
  }
}

// In words. What agents said, when any did; and what a person did, which is said alone when no agent said anything.
export function sentence(facts: EvidenceLine[]): string {
  const e = T.evidence
  const s = summary(facts)
  const agents = s.used || s.unused || s.misleading || s.repeated
  const said = [e.usedIn(s.used), e.notUsedIn(s.unused), e.misled(s.misleading)]
  if (s.repeated) said.push(e.repeated(s.repeated))
  const byPerson = facts.some((f) => f.fact === 'person_error')
  const parts = agents || !byPerson ? [`${said.join(', ')}.`] : []
  if (s.undone) parts.push(e.undone(s.undone))
  else if (byPerson) parts.push(e.broughtBack)
  return parts.join(' ')
}

// What a person undid in the wiki has no session: its key is the change.
export const isChange = (key: string) => key.startsWith('change:')
