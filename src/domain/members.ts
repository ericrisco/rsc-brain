// Members of a brain (spec B4 «Roles y miembros»): a curator, or the administration, adds people who
// already have an account and service accounts, changes roles and removes members. A brain always keeps
// a curator; a service account is never one. A role change counts from the next request of that
// person and every key of theirs, because roles are looked up on every request.

import { atLeast, ROLES, type Role } from '../auth/can.ts'
import { memberRole } from '../auth/principal.ts'
import { AppError, brainNotFound, conflict, invalid, notFound } from '../core/errors.ts'
import type { Db } from '../db/db.ts'
import { type Letter, sendAll } from '../mail/mail.ts'
import { isConfirmed, NAMED } from './accounts.ts'
import { rightsNow } from './admin-turn.ts'
import { addMember } from './brains.ts'
import { type Ctx, inBrain, ok } from './context.ts'
import { inWeb } from './guards.ts'
import { lockSentInvitations, withdrawSent } from './invitations.ts'
import { allCuratorsOf, notify, tellCurators } from './notices.ts'

export type Member = {
  accountId: string
  kind: 'person' | 'service'
  name: string
  email: string | null
  // Whether it counts as theirs; null when no email is said.
  emailConfirmed: boolean | null
  role: Role
  notifyProposals?: boolean
}
export type Former = { accountId: string; name: string; label: 'former member' }

// Members as the brain's members see them, and the people who wrote here and are no longer members,
// so what they wrote still shows their name with «former member».
export async function listMembers(ctx: Ctx, slug: string) {
  const { brain, role } = await inBrain(ctx, { slug })
  const rows = await ctx.db.query(
    `SELECT m.account_id, m.role, m.notify_proposals, a.kind, a.name, a.email, a.status, ${isConfirmed('a')} AS confirmed
       FROM memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.brain_id = $1 ORDER BY array_position(ARRAY['curator','contributor','reader'], m.role), lower(a.name)`,
    [brain.id],
  )
  const curator = atLeast(role, 'curator')
  const members: Member[] = []
  const former: Former[] = []
  for (const r of rows) {
    if (r.status !== 'active') {
      former.push({ accountId: String(r.account_id), name: String(r.name), label: 'former member' })
      continue
    }
    members.push({
      accountId: String(r.account_id),
      kind: r.kind as Member['kind'],
      name: String(r.name),
      // Emails are for whoever manages the brain.
      email: curator && r.email != null ? String(r.email) : null,
      emailConfirmed: curator && r.email != null ? Boolean(r.confirmed) : null,
      role: r.role as Role,
      ...(r.account_id === ctx.who.accountId ? { notifyProposals: Boolean(r.notify_proposals) } : {}),
    })
  }
  const authors = await ctx.db.query(
    `SELECT DISTINCT a.id, a.name FROM entries e JOIN accounts a ON a.id = e.author_id
      WHERE e.brain_id = $1 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.brain_id = $1 AND m.account_id = a.id)`,
    [brain.id],
  )
  for (const a of authors)
    former.push({ accountId: String(a.id), name: String(a.name), label: 'former member' })
  // Whose email is pending is for curators; the others see only that one is.
  const pending = brain.pendingCuratorEmail
  return { members, former, pendingCurator: curator ? pending : pending !== null }
}

// Who manages the members of this brain: its curators, and the administration (which does not need to
// be a member to manage who is in it; reading it does need that).
// `lock`: takes the brain, so the changes to its members go one after another; without it, only the refusal, before
// anything else is taken.
async function manager(
  ctx: Ctx,
  db: Db,
  slug: string,
  lock = true,
): Promise<{ brainId: string; asCurator: boolean }> {
  inWeb(ctx, 'Changing who is in a brain')
  const b = await db.one<{ id: string }>(
    `SELECT id FROM brains WHERE slug = $1${lock ? ' FOR UPDATE' : ''}`,
    [slug],
  )
  if (!b) throw brainNotFound()
  const role = await memberRole(db, b.id, ctx.who.accountId)
  const admin = ctx.who.isAdmin && ctx.who.kind === 'person'
  if (atLeast(role, 'curator')) return { brainId: b.id, asCurator: true }
  if (admin) return { brainId: b.id, asCurator: false }
  if (!role) throw brainNotFound()
  throw new AppError(
    403,
    'forbidden',
    `Only curators of "${slug}" change its members; you are ${role}.`,
    'Ask a curator of the brain.',
  )
}

async function lastCuratorCheck(db: Db, brainId: string, accountId: string, slug: string) {
  const r = await db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.brain_id = $1 AND m.role = 'curator' AND a.status = 'active' AND m.account_id <> $2`,
    [brainId, accountId],
  )
  if ((r?.n ?? 0) === 0) {
    throw conflict(
      'last_curator',
      `This is the last curator of "${slug}"; a brain always keeps one.`,
      'Make another member curator first, then change this one.',
    )
  }
}

// The administration is so even in a brain it curates: naming itself curator first does not make what it does next quieter.
const byAdministration = (ctx: Ctx) => ctx.who.isAdmin && ctx.who.kind === 'person'
const actor = (ctx: Ctx) => (byAdministration(ctx) ? `The administration (${ctx.who.name})` : ctx.who.name)

async function accountOf(db: Db, ref: unknown) {
  const v = typeof ref === 'string' ? ref.trim() : ''
  if (!v || v.length > 320) throw invalid('"account" is an account id or an email.', 'Name who to add.')
  const a = await db.one<{ id: string; kind: string; name: string; status: string }>(
    `SELECT id, kind, name, status FROM accounts WHERE kind <> 'author' AND ${NAMED}`,
    [v],
  )
  if (!a) {
    throw invalid(
      'There is no account with that id or email.',
      'Only people who already have an account can be added; the administration invites new ones.',
    )
  }
  if (a.status !== 'active') {
    throw invalid('That account was deactivated.', 'The administration can reactivate it first.')
  }
  return a
}

// `adding`: the add form (POST): someone already in the brain is refused, so adding never changes a role
// (yours included); roles change through the role route (PUT). `was`: the role whoever asks saw; if it is another by now,
// or they are out, nothing is done, so a page left open never undoes someone else's change nor adds anyone back.
export async function setMember(
  ctx: Ctx,
  slug: string,
  input: { account: unknown; role: unknown; was?: unknown },
  adding = false,
) {
  if (!ROLES.includes(input.role as Role)) {
    throw invalid('"role" is curator, contributor or reader.', 'Choose one of the three.')
  }
  if (input.was !== undefined && !ROLES.includes(input.was as Role)) {
    throw invalid('"was" is curator, contributor or reader.', 'Send the role you saw, or leave it out.')
  }
  const role = input.role as Role
  const out = await ctx.db.tx(async (db) => {
    const c = { ...ctx, db, who: await rightsNow(db, ctx.who) }
    if (role !== 'curator') {
      await manager(c, db, slug, false)
      await lockSentInvitations(db, input.account)
    }
    const { brainId, asCurator } = await manager(c, db, slug)
    const a = await accountOf(db, input.account)
    if (a.kind === 'service' && role === 'curator') {
      throw invalid('A service account is never a curator.', 'Give it the contributor or reader role.')
    }
    const before = await db.one<{ role: Role }>(
      'SELECT role FROM memberships WHERE brain_id = $1 AND account_id = $2',
      [brainId, a.id],
    )
    if (adding && before) {
      throw conflict(
        'already_member',
        `${a.name} is already a ${before.role} of "${slug}" — change their role in the list.`,
        `Change the role with PUT /v1/brains/${slug}/members/${a.id}.`,
      )
    }
    if (input.was !== undefined && input.was !== before?.role) {
      throw conflict(
        'role_changed',
        before
          ? `The role of ${a.name} in "${slug}" changed meanwhile: now ${before.role}.`
          : `${a.name} is no longer in "${slug}".`,
        'Look at the list again, then decide.',
      )
    }
    if (before?.role === 'curator' && role !== 'curator') await lastCuratorCheck(db, brainId, a.id, slug)
    const curators = await allCuratorsOf(db, brainId)
    await addMember(db, brainId, a.id, role, ctx.clock())
    if (role === 'curator') {
      // Naming a curator ends the wait for a pending one.
      await db.query('UPDATE brains SET pending_curator_email = NULL WHERE id = $1', [brainId])
    }
    await ok(
      c,
      before ? 'member.role' : 'member.add',
      brainId,
      a.id,
      `${before?.role ?? 'none'} -> ${role}${asCurator ? '' : ', by the administration'}`,
    )
    const letters: Letter[] = []
    const withdrawn = before?.role === 'curator' && role !== 'curator' ? await withdrawSent(c, a.id) : 0
    const self = a.id === ctx.who.accountId
    // The administration making itself a member is told as its joining, below.
    const joins = self && !asCurator && !before
    if (!joins && before?.role !== role && (before?.role === 'curator' || role === 'curator')) {
      const who = actor(c)
      letters.push(
        ...(await tellCurators(db, ctx.clock, {
          brainId,
          before: curators,
          by: ctx.who.accountId,
          everyone: byAdministration(c),
          subject: `The curators of "${slug}" changed`,
          text:
            role === 'curator'
              ? self
                ? `The administration (${ctx.who.name}) made itself curator of "${slug}".`
                : `${who} made ${a.name} curator of "${slug}".`
              : self
                ? `${a.name} gave up being curator of "${slug}".`
                : `${who} changed ${a.name} from curator to ${role} of "${slug}".`,
        })),
      )
    }
    // Nor does it raise itself in silence, short of curator either.
    if (self && before?.role === 'reader' && role === 'contributor' && byAdministration(c)) {
      letters.push(
        ...(await tellCurators(db, ctx.clock, {
          brainId,
          before: curators,
          by: ctx.who.accountId,
          everyone: true,
          subject: `The administration has more rights in "${slug}"`,
          text: `The administration (${ctx.who.name}) made itself contributor of "${slug}".`,
        })),
      )
    }
    // The administration adding a service account to a brain is told to its curators.
    if (a.kind === 'service' && !asCurator && !before) {
      letters.push(
        ...(await notify(db, ctx.clock, await allCuratorsOf(db, brainId), {
          kind: 'service.added',
          evenAway: true,
          brainId,
          subject: `A service account joined "${slug}"`,
          text: `The administration (${ctx.who.name}) added the service account "${a.name}" to "${slug}" as ${role}.`,
        })),
      )
    }
    // The administration making itself a member is the same as joining: its curators see it.
    if (joins) {
      letters.push(
        ...(await tellCurators(db, ctx.clock, {
          kind: 'admin.joined',
          brainId,
          before: curators,
          by: ctx.who.accountId,
          everyone: true,
          subject: `The administration joined "${slug}"`,
          text: `${ctx.who.name} (administration) joined "${slug}" as ${role}.`,
        })),
      )
    }
    return { a, letters, withdrawn }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, out.letters)
  return { accountId: out.a.id, name: out.a.name, role, invitationsWithdrawn: out.withdrawn }
}

export async function removeMember(ctx: Ctx, slug: string, accountId: string) {
  const out = await ctx.db.tx(async (db) => {
    const c = { ...ctx, db, who: await rightsNow(db, ctx.who) }
    const self = accountId === ctx.who.accountId
    if (self) inWeb(ctx, 'Leaving a brain')
    else await manager(c, db, slug, false)
    await lockSentInvitations(db, accountId)
    let brainId: string
    let asCurator = true
    if (self) {
      // Anyone can leave a brain.
      const b = await db.one<{ id: string }>('SELECT id FROM brains WHERE slug = $1 FOR UPDATE', [slug])
      if (!b) throw brainNotFound()
      brainId = b.id
    } else ({ brainId, asCurator } = await manager(c, db, slug))
    const before = await db.one<{ role: Role; name: string }>(
      `SELECT m.role, a.name FROM memberships m JOIN accounts a ON a.id = m.account_id
        WHERE m.brain_id = $1 AND m.account_id = $2`,
      [brainId, accountId],
    )
    if (!before) throw notFound('member')
    if (before.role === 'curator') await lastCuratorCheck(db, brainId, accountId, slug)
    const curators = await allCuratorsOf(db, brainId)
    await db.query('DELETE FROM memberships WHERE brain_id = $1 AND account_id = $2', [brainId, accountId])
    await ok(
      c,
      'member.remove',
      brainId,
      accountId,
      `was ${before.role}${asCurator ? '' : ', by the administration'}`,
    )
    // What stood on their being here falls: a curator's, or a service's, which only needs to be in the brain it made.
    const withdrawn = await withdrawSent(c, accountId)
    if (before.role !== 'curator') return { withdrawn, letters: [] }
    return {
      withdrawn,
      letters: await tellCurators(db, ctx.clock, {
        brainId,
        before: curators,
        by: ctx.who.accountId,
        everyone: byAdministration(c),
        subject: `The curators of "${slug}" changed`,
        text: self
          ? `${before.name}, a curator, left "${slug}".`
          : `${actor(c)} took ${before.name}, a curator, out of "${slug}".`,
      }),
    }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, out.letters)
  return { invitationsWithdrawn: out.withdrawn }
}

// A curator chooses whether new proposals in this brain reach them by mail.
export async function setNotify(ctx: Ctx, slug: string, on: boolean) {
  inWeb(ctx, 'Choosing notices')
  const { brain, role } = await inBrain(ctx, { slug })
  if (!atLeast(role, 'curator')) {
    throw invalid('Only curators get notices of new proposals.', 'Ask a curator of the brain.')
  }
  await ctx.db.query('UPDATE memberships SET notify_proposals = $3 WHERE brain_id = $1 AND account_id = $2', [
    brain.id,
    ctx.who.accountId,
    on,
  ])
  return { notifyProposals: on }
}
