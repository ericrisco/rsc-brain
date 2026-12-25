// The list of what waits in all the brains I curate (spec rsc-brain-one-queue): its address, with the filter in it, and
// that of a proposal opened from it. The proposal keeps the filter in its own address, so what comes next, going back and
// a reload all go on with the same list.
export const QUEUE = '/review'
export const REASONS = ['protected', 'correction', 'marked', 'ask_first'] as const
export type Reason = (typeof REASONS)[number]
export type QueueFilter = { brain: string; reason: string }
export const EVERYTHING: QueueFilter = { brain: '', reason: '' }

const reasonOf = (v: string | undefined) =>
  (REASONS as readonly string[]).includes(v ?? '') ? (v ?? '') : ''

const withFilter = (path: string, f: QueueFilter, first: Record<string, string> = {}): string => {
  const q = new URLSearchParams(first)
  if (f.brain) q.set('brain', f.brain)
  if (f.reason) q.set('reason', f.reason)
  const text = q.toString()
  return text ? `${path}?${text}` : path
}

type Query = Record<string, string | undefined>
export const filterOf = (q: Query): QueueFilter => ({ brain: q.brain ?? '', reason: reasonOf(q.reason) })
export const queueHref = (f: QueueFilter = EVERYTHING): string => withFilter(QUEUE, f)

export const queuedHref = (p: { id: string; brain: { slug: string } }, f: QueueFilter): string =>
  withFilter(`/b/${encodeURIComponent(p.brain.slug)}/proposals/${encodeURIComponent(p.id)}`, f, {
    queue: '1',
  })

// The list a proposal was opened from; null when it was opened from anywhere else.
export const queueOf = (q: Query): QueueFilter | null => (q.queue === '1' ? filterOf(q) : null)

// What to ask the server for, for a filter.
export const queryOf = (f: QueueFilter): Record<string, string> => ({
  ...(f.brain ? { brain: f.brain } : {}),
  ...(f.reason ? { reason: f.reason } : {}),
})
