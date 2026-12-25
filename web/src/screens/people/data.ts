// What the people manager reads: everyone I may manage, the invitations nobody has used yet, and, for the
// administration, what the agents of one person reach.
import { api } from '../../api/index.ts'
import { invalidate, resource } from '../../api/resource.ts'
import type { Invitation, Managed } from '../../lib/people.ts'
import { me } from '../../session.ts'

export const peopleResource = () => resource<Managed>('people:all', () => api.call<Managed>('people'))

type InvitationsPage = { invitations: Invitation[]; next: string | null }
// Both kinds of open invitation, whole: there are few (each ends after 72 hours, or waits to be withdrawn), and the
// list, its counts and its filters are of all of them.
async function open(status: 'pending' | 'expired'): Promise<Invitation[]> {
  const out: Invitation[] = []
  let cursor: string | null = null
  for (let i = 0; i < 10; i++) {
    const page: InvitationsPage = await api.call<InvitationsPage>('invitations', {
      query: { status, limit: '200', ...(cursor ? { cursor } : {}) },
    })
    out.push(...page.invitations)
    cursor = page.next
    if (!cursor) break
  }
  return out
}
export const invitationsResource = () =>
  resource<Invitation[]>('people:invitations', async () =>
    (await Promise.all([open('pending'), open('expired')])).flat(),
  )

type AdminBrain = { slug: string; name: string; status: string }
export const allBrainsResource = () =>
  resource<{ brains: AdminBrain[] }>('admin:brains', () => api.call<{ brains: AdminBrain[] }>('allBrains'))

export type AgentKey = {
  id: string
  kind: string
  name: string
  last4: string
  perm: string
  status: string
  lastUsedAt: string | null
  lastClient: string | null
  allBrains?: boolean
  brains?: string[]
  liveShortKeys?: number
}
export type AgentApp = {
  id: string
  name: string
  perm: string
  brains: string[]
  allBrains: boolean
  lastRequestAt: string | null
  ended: boolean
}
export const agentsResource = (id: string) =>
  resource<{ keys: AgentKey[]; apps: AgentApp[] }>(`people:agents:${id}`, async () => {
    const path = { id }
    const [k, a] = await Promise.all([
      api.call<{ keys: AgentKey[] }>('accountKeys', { path }),
      api.call<{ apps: AgentApp[] }>('accountApps', { path }),
    ])
    return { keys: k.keys.filter((x) => x.status === 'active'), apps: a.apps.filter((x) => !x.ended) }
  })

// After a change the list is read again before what was done is said; the rest of the web that shows people or roles
// follows. One's own change also changes what one may do.
export async function changed(own: boolean): Promise<void> {
  await Promise.all([peopleResource().reload(), invitationsResource().reload()])
  invalidate('brain')
  invalidate('admin:')
  if (own) await me().reload()
}
