// The candidates to a page and the most useful, in words (spec learning-memory A5, CA-E7).
import { T } from '../text.ts'

export type Candidate = {
  id: string
  title: string
  type: string
  for: string
  against: string
  usefulness: number
  sessions: number
}
export type Candidates = { count: number; items: Candidate[] }

// Two decimals say enough to compare them.
export const usefulness = (n: number): string => T.memory.usefulness(Math.round(n * 100) / 100)

// What there is besides those listed; nothing to say when they are all here.
export const notAllOf = (c: Candidates): string | null =>
  c.count > c.items.length ? T.memory.onlyTop(c.items.length, c.count) : null
