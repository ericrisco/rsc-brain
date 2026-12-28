// What waits in all the brains I curate (spec rsc-brain-one-queue), as shared resources under `queue`: a decision taken
// here, a proposal event of a brain on screen, or the feed of the list reloads them.
import { api } from '../../api/index.ts'
import { resource } from '../../api/resource.ts'
import { type QueueFilter, queryOf } from '../../lib/queue.ts'
import { type InboxItem, PAGE_SIZE } from '../proposals/data.ts'

export type QueueItem = InboxItem & {
  brain: { slug: string; name: string }
  reasons: string[]
  waiting: number
}
export type QueuePage = {
  items: QueueItem[]
  total: number
  next: string | null
  brains: Array<{ slug: string; name: string; count: number }>
  reasons: Array<{ reason: string; count: number }>
  lastDecisionAt: string | null
  mark: string
}

export const askQueue = (f: QueueFilter, more: { cursor?: string; after?: string; limit?: number } = {}) =>
  api.call<QueuePage>('queue', { query: { ...queryOf(f), limit: PAGE_SIZE, ...more } })

export const queueResource = (f: QueueFilter) =>
  resource(`queue:list:${f.brain}:${f.reason}`, () => askQueue(f))

// What comes after a proposal in the list it was opened from (then what is before it), and how many are left.
export const nextKey = (id: string, f: QueueFilter) => `queue:next:${id}:${f.brain}:${f.reason}`
export const nextResource = (id: string, f: QueueFilter) =>
  resource(nextKey(id, f), () => askQueue(f, { after: id, limit: 1 }))
