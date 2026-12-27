// The people manager (spec rsc-brain-people-manager): everyone whoever asks may manage, in one answer. The
// administration gets every account of the installation with its role in each brain; a curator, the members of the
// brains they curate and only those brains. What a curator is not sent is the point of this file: not the other brains
// someone is in, not that they exist, not anyone's rights in the installation, nor when they were last seen elsewhere.
import type { Role } from '../auth/can.ts'
import { AppError } from '../core/errors.ts'
import { isConfirmed } from './accounts.ts'
import type { Ctx } from './context.ts'
import { inWeb } from './guards.ts'

export type ManagedBrain = {
  slug: string
  name: string
  status: 'active' | 'archived'
  // The caller's own role; null when the administration manages a brain it is not in (and does not read).
  yourRole: Role | null
}
export type ManagedPerson = {
  id: string
  kind: 'person' | 'service'
  name: string
  email: string | null
  // Whether it counts as theirs; null when no email is said.
  emailConfirmed: boolean | null
  // It counts because they administer, and nobody else confirmed it: another administrator can. Null for a curator.
  emailToConfirm: boolean | null
  // What an administrator took off them, which they do not put on again; null for a curator.
  emailsTakenOff: string[] | null
  // An invitation to their email is open: it goes on giving what it says to whoever opens its link. Only one that whoever
  // asks reads in their list of invitations.
  invitationOpen: boolean
  status: 'active' | 'removed'
  brains: Array<{ slug: string; role: Role }>
  // The administration: the last use of any of their keys. A curator: their last session in the brains of the list.
  lastSeenAt: string | null
  // Their rights in the installation: only the administration is told.
  rights: { isAdmin: boolean; canCreateBrains: boolean } | null
}
export type ManagedPeople = {
  scope: 'installation' | 'brains'
  brains: ManagedBrain[]
  people: ManagedPerson[]
}

export async function managedPeople(ctx: Ctx): Promise<ManagedPeople> {
  inWeb(ctx, 'Managing people')
  const admin = ctx.who.isAdmin && ctx.who.kind === 'person'
  const me = ctx.who.accountId
  const brains = await ctx.db.query(
    `SELECT b.id, b.slug, b.name, b.status, m.role
       FROM brains b LEFT JOIN memberships m ON m.brain_id = b.id AND m.account_id = $1
      WHERE $2 OR m.role = 'curator' ORDER BY b.slug`,
    [me, admin],
  )
  if (!admin && brains.length === 0) {
    throw new AppError(
      403,
      'forbidden',
      'Only the administration, and the curators of a brain in theirs, manage people.',
      'Ask a curator of your brain, or an administrator.',
    )
  }
  const ids = brains.map((b) => String(b.id))
  // $1: the only brains that may be named. Every other fact about a person comes from them, unless it is the
  // administration asking ($2).
  const rows = await ctx.db.query(
    `WITH mine AS (
       SELECT m.account_id, json_agg(json_build_object('slug', b.slug, 'role', m.role) ORDER BY b.slug) AS brains
         FROM memberships m JOIN brains b ON b.id = m.brain_id
        WHERE m.brain_id = ANY($1) GROUP BY m.account_id),
     seen AS (
       SELECT s.account_id, max(s.last_activity_at) AS at FROM sessions s
        WHERE NOT $2 AND s.brain_id = ANY($1) GROUP BY s.account_id
       UNION ALL
       SELECT c.account_id, max(c.last_used_at) FROM credentials c WHERE $2 GROUP BY c.account_id)
     SELECT a.id, a.kind, a.name, a.email, ${isConfirmed('a')} AS confirmed,
            a.email IS DISTINCT FROM a.confirmed_email AS changed, a.status, a.is_admin, a.can_create_brains,
            a.emails_off, EXISTS (SELECT 1 FROM invitations i WHERE i.email = a.email AND i.used_at IS NULL
              AND i.revoked_at IS NULL AND ($2 OR i.invited_by = $3)) AS invited,
            coalesce(mine.brains, '[]'::json) AS brains, seen.at AS last_seen
       FROM accounts a LEFT JOIN mine ON mine.account_id = a.id LEFT JOIN seen ON seen.account_id = a.id
      WHERE a.kind <> 'author' AND ($2 OR mine.account_id IS NOT NULL)
      ORDER BY lower(a.name), a.id`,
    [ids, admin, me],
  )
  return {
    scope: admin ? 'installation' : 'brains',
    brains: brains.map((b) => ({
      slug: String(b.slug),
      name: String(b.name),
      status: b.status as ManagedBrain['status'],
      yourRole: (b.role ?? null) as Role | null,
    })),
    people: rows.map((a) => {
      const active = a.status === 'active'
      return {
        id: String(a.id),
        kind: a.kind as ManagedPerson['kind'],
        name: String(a.name),
        // As in the members of a brain: a curator reads the email of whoever is active.
        email: a.email != null && (admin || active) ? String(a.email) : null,
        emailConfirmed: a.email != null && (admin || active) ? Boolean(a.confirmed) : null,
        emailToConfirm: admin && a.email != null ? Boolean(a.confirmed && a.changed) : null,
        emailsTakenOff: admin ? (a.emails_off as string[]) : null,
        invitationOpen: Boolean(a.invited) && a.email != null && (admin || active),
        status: active ? ('active' as const) : ('removed' as const),
        brains: a.brains as ManagedPerson['brains'],
        lastSeenAt: a.last_seen == null ? null : (a.last_seen as Date).toISOString(),
        rights: admin
          ? { isAdmin: Boolean(a.is_admin), canCreateBrains: Boolean(a.is_admin || a.can_create_brains) }
          : null,
      }
    }),
  }
}
