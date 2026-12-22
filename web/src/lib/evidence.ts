// The evidence of an item, line by line, and what it comes to (spec learning-memory C2, CA-C19).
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
// that back) and flagged it misleading, and how many times agents repeated it.
export function summary(facts: EvidenceLine[]): {
  used: number
  unused: number
  misleading: number
  repeated: number
} {
  const n = (f: string) => facts.filter((x) => x.fact === f).length
  return {
    used: facts.filter((x) => (x.fact === 'used' || x.fact === 'useful') && Number(x.weight) > 0).length,
    unused: Math.max(0, n('unused') - n('unused_retracted')),
    misleading: n('misleading'),
    repeated: n('reinforced'),
  }
}
