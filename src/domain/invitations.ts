// Invitations (spec B4 «Invitar»): the administration (or a curator, when the installation allows it)
// invites emails to brains with a role each. The link works once and for 72 hours; it goes by mail, and
// the administration can always copy it (no mail set up, or a failed send). Only its hash is kept.
import { atLeast, ROLES, type Role } from '../auth/can.ts'
import { checkPassword, hashPassword } from '../auth/password.ts'
import { memberRole } from '../auth/principal.ts'
import { hashSecret, newSecret } from '../auth/secrets.ts'
import type { Clock } from '../core/clock.ts'
import { AppError, brainNotFound, conflict, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import { afterwards, type Db, type Row } from '../db/db.ts'
import { type Letter, type Message, type Outbox, send, sendAll } from '../mail/mail.ts'
import {
  accountByEmail,
  concerns,
  confirmEmail,
  createAccount,
  freeEmail,
  holderOf,
  joiningConfirms,
  ownName,
} from './accounts.ts'
import { tellAdmins, tellLateOfMail } from './admin-notices.ts'
import { adminTurn, rightsNow } from './admin-turn.ts'
import { audit } from './audit.ts'
import { raiseMember } from './brains.ts'
import { type Ctx, ok } from './context.ts'
import { emailOf, inWeb } from './guards.ts'
import { type ConnFacts, installation, requireSecure } from './installation.ts'
import {
  carried,
  GIVES,
  type Gives,
  give,
  giversOf,
  givesValues,
  inWords,
  knownTo,
  NOTHING,
  type Offer,
  PART_OF,
  type Standing,
  saveGives,
  standing,
  standsOn,
} from './invitation-gives.ts'
import { mintWebSession } from './keys.ts'
import { decode, encode, limitOf } from './listing.ts'
import { notify, tellCurators } from './notices.ts'
import type { Wait } from './wiki/turn.ts'

// A brain and a role in it, whoever gives it.
type Place = { brainId: string; role: Role }

export const INVITE_HOURS = 72
export const MAX_EMAILS = 50
export const RESEND_EVERY_MS = 60_000

export type Invited = {
  id: string
  email: string
  link: string
  expiresAt: string
  mailed: boolean
  mailError: string | null
}

const linkOf = async (db: Db, token: string) =>
  `${(await installation(db)).publicUrl ?? ''}/invite#token=${token}`

async function brainNames(db: Db, grants: Place[]): Promise<Map<string, { slug: string; name: string }>> {
  const rows = await db.query('SELECT id, slug, name FROM brains WHERE id = ANY($1)', [
    grants.map((g) => g.brainId),
  ])
  return new Map(rows.map((r) => [String(r.id), { slug: String(r.slug), name: String(r.name) }]))
}

// "- <name>" for each of these brains that still exists.
export async function brainLines(db: Db, grants: Place[]): Promise<string[]> {
  const names = await brainNames(db, grants)
  return grants.flatMap((g) => {
    const b = names.get(g.brainId)
    return b ? [`- ${b.name}`] : []
  })
}

// The link of an invitation and its mail, written in the transaction that stores it, so whoever invited has the link
// whatever happens to the mail, which goes once it is saved (sendInvitation).
export type InvitationMail = { link: string; message: Message }
export async function invitationMail(
  db: Db,
  o: { email: string; token: string; by: string; grants: Place[]; isAdmin: boolean },
): Promise<InvitationMail> {
  const link = await linkOf(db, o.token)
  const inst = (await installation(db)).name || 'rsc-brain'
  const names = await brainNames(db, o.grants)
  const lines = o.grants
    .map((g) => names.get(g.brainId))
    .map((b, i) => (b ? `- ${b.name} (${o.grants[i]?.role})` : null))
    .filter(Boolean)
  const message = {
    to: o.email,
    subject: `${o.by} invited you to ${inst}`,
    text: [
      `${o.by} invited you to ${inst}, a shared memory for people and their AI agents.`,
      '',
      ...(lines.length ? ['You will join:', ...lines, ''] : []),
      ...(o.isAdmin ? ['You will also administer the installation.', ''] : []),
      'Open this link to choose your name and password. It works once, for 72 hours:',
      link,
      '',
      'If you did not expect this, ignore this mail.',
    ].join('\n'),
  }
  return { link, message }
}

// Stores one invitation. Invitations to one email take turns (callers lock emails in sorted order).
// Who stores it decides what happens when the email already has one that was never used:
// - a curator never touches it (409): its link, and whatever it grants, stay with whoever made it;
// - the administration adds these grants to an open one, takes it over and makes its link again (the
//   old link stops working). An expired one is closed, and a new one is made;
// - a service adds its grants to an open one, never lowering a role there. When that service made it, the
//   link is kept (nothing new is mailed), unless the link is not its own: someone sent it again, or it ended. Then
//   it makes another, so nobody's link ever opens more than when it was handed to them. When someone else made it,
//   nothing is changed here: the caller gets a takeover to finish after its commit (takeOver), only if the new link
//   reaches the person; then the old link stops working, so whoever held it gains nothing (F1-PR2 review). An
//   expired one is closed, and a new one is made.
// Whoever is handed a new link is checked once more before the commit (handedTo).
// What an invitation gave until now counts only while whoever gave it still can (invitation-gives.ts): nobody who invites
// after brings back what fell. A closed expired invitation passes on only the first-curator places of brains still waiting.
export const INVITATION_LOCK = "SELECT pg_advisory_xact_lock(hashtext('rsc-brain invitation ' || $1))"
// add: the grants this service adds; merged again, raise only, onto the invitation as it is when it is taken over,
// so a grant someone added meanwhile (the own path of the service that holds it keeps the link) is not lost.
export type Takeover = { previousBy: string; expectHash: string; add: Place[] }

export type Stored = {
  id: string
  token: string | null
  expiresAt: Date
  grants: Place[]
  isAdmin: boolean
  // Someone else's open invitation, left as it is: takeOver makes it this service's once the mail went out.
  takeover?: Takeover
}

export async function storeInvitation(
  db: Db,
  clock: Clock,
  o: {
    email: string
    grants: Place[]
    isAdmin?: boolean
    canCreateBrains?: boolean
    by: string
    as: 'admin' | 'service' | 'curator'
  },
): Promise<Stored> {
  const now = clock()
  const token = newSecret()
  const expiresAt = new Date(now.getTime() + INVITE_HOURS * 3_600_000)
  await db.query(INVITATION_LOCK, [o.email])
  const unused = await db.one<Row>(
    'SELECT * FROM invitations WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL FOR UPDATE',
    [o.email],
  )
  const stands = unused && (await standing(db, unused))
  const expired = unused && (unused.expires_at as Date).getTime() <= now.getTime()
  const offer: Offer = { ...o, isAdmin: o.isAdmin === true, canCreateBrains: o.canCreateBrains === true }
  const raise = o.as === 'service'
  let on: Gives = NOTHING
  if (unused && stands && expired && o.as !== 'curator') on = await carried(db, o.email, stands)
  // One that gives nothing any more is in nobody's way: it is closed, and what fell from it is still told, as far as whoever
  // invites now may know of it.
  else if (stands && !expired && !stands.valid)
    on = { ...NOTHING, leftOut: await knownTo(db, o.by, stands.leftOut) }
  else if (unused && stands) {
    if (o.as === 'curator') {
      throw conflict(
        'invitation_open',
        `${o.email} already has an invitation that was not used yet.`,
        'Once the person is in, add them to your brain; or ask the administration.',
      )
    }
    const next = give(stands, offer, raise)
    const is = { id: String(unused.id), grants: next.grants, isAdmin: next.adminBy.length > 0 }
    const own = o.as === 'service' && unused.invited_by === o.by
    if (own && unused.link_by === o.by) {
      await saveGives(db, unused.id, next)
      return { ...is, token: null, expiresAt: unused.expires_at as Date }
    }
    if (o.as === 'service' && !own) {
      return {
        ...is,
        token,
        expiresAt,
        takeover: {
          previousBy: String(unused.invited_by),
          expectHash: String(unused.token_hash),
          add: o.grants,
        },
      }
    }
    await saveGives(db, unused.id, next)
    await newLink(db, unused.id, { token, expiresAt, to: o.by, heldBy: o.by })
    return { ...is, token, expiresAt }
  }
  if (unused) await db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [unused.id, now])
  const next = give(on, offer, raise)
  const id = newId('inv')
  await db.query(
    `INSERT INTO invitations (id, email, token_hash, invited_by, link_by, created_at, expires_at, ${GIVES.join(', ')})
     VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, o.email, hashSecret(token), o.by, now, expiresAt, ...givesValues(next)],
  )
  return { id, token, expiresAt, grants: next.grants, isAdmin: next.adminBy.length > 0 }
}

// A new link: the one before opens nothing from now on. Every time a link is handed to someone it is a new one, so `to` is
// the only one who has it (besides the person it is for).
const newLink = (
  db: Db,
  id: unknown,
  o: { token: string; expiresAt: Date; to: string; heldBy: string; resentAt?: Date },
) =>
  db.query(
    `UPDATE invitations SET token_hash = $2, expires_at = $3, link_by = $4, invited_by = $5, resent_at = $6 WHERE id = $1`,
    [id, hashSecret(o.token), o.expiresAt, o.to, o.heldBy, o.resentAt ?? null],
  )

// The last thing before the commit that hands someone new links: they may still have them. Whoever takes something from them
// at that instant is waited for, or waits for this and then finds the link and ends it. Every email's turn is held already;
// then the brains and the account, in the order of everyone.
export async function handedTo(db: Db, ids: string[]): Promise<void> {
  const now = await db.query<Row>('SELECT * FROM invitations WHERE id = ANY($1) ORDER BY id', [ids])
  await db.query('SELECT id FROM brains WHERE id = ANY($1) ORDER BY id FOR SHARE', [
    now.flatMap((r) => standsOn(r).brains),
  ])
  await db.query('SELECT id FROM accounts WHERE id = ANY($1) ORDER BY id FOR SHARE', [
    now.map((r) => r.link_by),
  ])
  for (const r of now) {
    const { valid, linked } = await standing(db, r)
    if (!valid || !linked)
      throw new AppError(
        403,
        'forbidden',
        'You may no longer invite people to this.',
        'Your role changed a moment ago. Ask an administrator to invite them.',
      )
  }
}

// Sends the mail of an invitation already stored. Never throws: the invitation stands, and its link can be given by hand.
export const sendInvitation = (db: Db, clock: Clock, outbox: Outbox | undefined, m: InvitationMail) =>
  send(db, clock, outbox, 'invitation', m.message)

type TakenOver = { done: 'taken' | 'merged' | false; letters: Letter[] }
// The change itself, in one transaction with the notice to whoever invited before.
const takenOver = (
  ctx: Ctx,
  brainId: string | null,
  t: { email: string; id: string; token: string; expiresAt: Date } & Takeover,
): Promise<TakenOver> =>
  ctx.db.tx(async (db) => {
    await db.query(INVITATION_LOCK, [t.email])
    // Still open? What it gives is read again and ours put on top (raise only), so nothing added meanwhile is lost.
    const now = await db.one<Row>(
      'SELECT * FROM invitations WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL FOR UPDATE',
      [t.id],
    )
    if (!now) return { done: false, letters: [] }
    const next = give(await standing(db, now), { by: ctx.who.accountId, grants: t.add }, true)
    if (now.token_hash !== t.expectHash) {
      // Another request of this same service took it over first (fourth pass): it is ours now, so ours merge in as
      // the own path does, its link kept. Not a lost race: no refusal; the person is pointed at the newest link.
      if (now.invited_by !== ctx.who.accountId || now.link_by !== ctx.who.accountId)
        return { done: false, letters: [] }
      await saveGives(db, t.id, next)
      return { done: 'merged', letters: [] }
    }
    await saveGives(db, t.id, next)
    const me = ctx.who.accountId
    await newLink(db, t.id, { token: t.token, expiresAt: t.expiresAt, to: me, heldBy: me })
    await handedTo(db, [t.id])
    await ok({ ...ctx, db }, 'invitation.taken_over', brainId, t.email, `from ${t.previousBy}`)
    const before = await db.one<{ kind: string }>('SELECT kind FROM accounts WHERE id = $1', [t.previousBy])
    if (before?.kind !== 'person') return { done: 'taken', letters: [] }
    // No brain named: the previous inviter may not be in the brain the service invites to.
    const letters = await notify(db, ctx.clock, [t.previousBy], {
      kind: 'invitation.taken_over',
      brainId: null,
      subject: `Your invitation of ${t.email} was taken over`,
      text: `The service account "${ctx.who.name}" took over your invitation of ${t.email}: it mailed them a new link, and the one you had no longer works. The administration of rsc-brain can still see and withdraw it.`,
    })
    return { done: 'taken', letters }
  })

// A service takes over someone else's open invitation (F1-PR2 review): the new link is mailed first, and only once
// the mail was accepted is the invitation changed, under the email's turn, if it is still open:
// - same link as when it was read: taken over. Its grants are read again and this service's merged on top (raise
//   only); the old link stops working; audited with the previous inviter, who is told in the app (no brain named);
// - another link, but now this service's (another of its requests took it over first): this request's grants merge
//   into it, its link kept; the person is told to use the most recent working link, which covers them too;
// - otherwise (closed, or someone else's): nothing changes; the person is told the link just mailed is void, and
//   the caller refuses that person. Without a sent mail nothing changes either.
// Only the service invite route takes over: a brain is never made on a takeover (fourth pass).
export async function takeOver(
  ctx: Ctx,
  brainId: string | null,
  t: {
    email: string
    id: string
    token: string
    expiresAt: Date
    written: InvitationMail
    lines: string[]
  } & Takeover,
): Promise<boolean> {
  // The rest of what the service asked for is saved by now: nothing here fails it. An invitation that could not be
  // taken over is refused, that person alone.
  const failed = async (why: string) => {
    await afterwards(() =>
      ok(ctx, 'invitation.takeover_failed', brainId, t.email, `${why}; it stays with ${t.previousBy}`),
    )
    return false
  }
  const sent = await sendInvitation(ctx.db, ctx.clock, ctx.mail, t.written)
  if (!sent.sent) return failed('the new link could not be mailed')
  let out: TakenOver = { done: false, letters: [] }
  const tried = async () => {
    out = await takenOver(ctx, brainId, t)
  }
  await afterwards(tried)
  const { done, letters } = out as TakenOver
  if (!done) {
    // The link just mailed opens nothing: the person is told so, best effort (the send never throws), naming
    // only the brains this service was inviting them to, never the other invitation's.
    await send(ctx.db, ctx.clock, ctx.mail, 'invitation', {
      to: t.email,
      subject: 'The rsc-brain invitation you just received is no longer valid',
      text: [
        'The rsc-brain invitation you just received is no longer valid.',
        ...(t.lines.length ? ['', 'It was for:', ...t.lines] : []),
        '',
        'You will get a new one if needed; nothing else needs doing.',
      ].join('\n'),
    })
    return failed('the invitation changed meanwhile')
  }
  // The request that took it over told the previous inviter. One that merged into it tells the person only that
  // its own link is void and the most recent one covers its brains too (the other link's token is not kept).
  if (done === 'merged') {
    await send(ctx.db, ctx.clock, ctx.mail, 'invitation', {
      to: t.email,
      subject: 'Use the most recent rsc-brain invitation link',
      text: [
        'The link in one of the rsc-brain invitations you just received does not work.',
        'Use the most recent working link from rsc-brain; it also covers:',
        ...t.lines,
      ].join('\n'),
    })
    return true
  }
  await sendAll(ctx.db, ctx.clock, ctx.mail, letters)
  return true
}

export type InviteInput = {
  emails: unknown
  brains?: unknown // [{ slug, role }]
  isAdmin?: unknown
  canCreateBrains?: unknown
}

function grantsOf(v: unknown): Array<{ slug: string; role: Role }> {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 100) {
    throw invalid('"brains" is a list of {"slug", "role"}.', 'Send at most 100 brains.')
  }
  return v.map((g) => {
    const slug = (g as { slug?: unknown })?.slug
    const role = (g as { role?: unknown })?.role
    if (typeof slug !== 'string' || !ROLES.includes(role as Role)) {
      throw invalid(
        'Each brain of an invitation has a "slug" and a "role" (curator, contributor or reader).',
        'Fix the list of brains.',
      )
    }
    return { slug, role: role as Role }
  })
}

// Who may invite: the administration, anyone and anywhere; a curator, when the installation allows it,
// only to brains they curate, and never as an administrator or with the right to create brains.
export async function invite(ctx: Ctx, input: InviteInput): Promise<Invited[]> {
  inWeb(ctx, 'Inviting people')
  const raw = Array.isArray(input.emails) ? input.emails : [input.emails]
  if (raw.length === 0 || raw.length > MAX_EMAILS) {
    throw invalid(`Invite 1 to ${MAX_EMAILS} emails at a time.`, 'Send "emails" as a list.')
  }
  const emails: string[] = []
  for (const v of raw) {
    const e = emailOf(v)
    if (!e)
      throw invalid(
        `"${String(v).slice(0, 80)}" is not an email.`,
        'Give plain emails such as ana@example.com.',
      )
    if (!emails.includes(e)) emails.push(e)
  }
  // Sorted, so two invitations of the same emails at once take their turns in the same order.
  emails.sort()
  const isAdmin = input.isAdmin === true
  const canCreateBrains = input.canCreateBrains === true
  const asked = grantsOf(input.brains)
  const made = await ctx.db.tx(async (db) => {
    const who = await rightsNow(db, ctx.who)
    const admin = who.isAdmin && who.kind === 'person'
    if (!admin) {
      const inst = await installation(db)
      if (!inst.curatorsInvite || ctx.who.kind !== 'person') {
        throw new AppError(
          403,
          'forbidden',
          'Only the administration invites new people to this installation.',
          'Ask the administration, or add someone who already has an account to your brain.',
        )
      }
      if (isAdmin || canCreateBrains || asked.length === 0) {
        throw new AppError(
          403,
          'forbidden',
          'A curator invites people only to the brains they curate, with a role there.',
          'Choose brains you curate; the administration gives wider permissions.',
        )
      }
    }
    const grants: Place[] = []
    for (const g of asked) {
      const b = await db.one<{ id: string }>('SELECT id FROM brains WHERE slug = $1', [g.slug])
      if (!b) throw brainNotFound()
      if (!admin && !atLeast(await memberRole(db, b.id, ctx.who.accountId), 'curator')) throw brainNotFound()
      if (!grants.some((x) => x.brainId === b.id)) grants.push({ brainId: b.id, role: g.role })
    }
    const out: Array<{
      email: string
      stored: Awaited<ReturnType<typeof storeInvitation>>
      mail: InvitationMail | null
    }> = []
    for (const email of emails) {
      // One somebody put on themselves is invited as if nobody had it. Not one's own: that would be saying it is one's.
      const has =
        (await accountByEmail(db, email)) ?? (email === who.email ? { status: 'active' } : undefined)
      if (has) {
        throw conflict(
          'email_taken',
          `${email} already has an account${has.status === 'removed' ? ' (removed)' : ''}.`,
          has.status === 'removed'
            ? 'The administration can reactivate it, then add it to brains.'
            : 'Add that person to the brain as a member instead.',
        )
      }
      const stored = await storeInvitation(db, ctx.clock, {
        email,
        grants,
        isAdmin,
        canCreateBrains,
        by: ctx.who.accountId,
        as: admin ? 'admin' : 'curator',
      })
      // The administration and curators always get a fresh link.
      const mail = stored.token
        ? await invitationMail(db, {
            email,
            token: stored.token,
            by: ctx.who.name,
            grants: stored.grants,
            isAdmin: stored.isAdmin,
          })
        : null
      out.push({ email, stored, mail })
      await ok({ ...ctx, db }, 'invitation.create', null, email, await describe(db, grants, isAdmin))
    }
    await handedTo(
      db,
      out.map((x) => x.stored.id),
    )
    return out
  })
  // Mail goes after the commit: a slow mail server never holds the invitation back.
  const result: Invited[] = []
  for (const { email, stored, mail } of made) {
    if (!mail) continue
    const sent = await sendInvitation(ctx.db, ctx.clock, ctx.mail, mail)
    result.push({
      id: stored.id,
      email,
      link: mail.link,
      expiresAt: stored.expiresAt.toISOString(),
      mailed: sent.sent,
      mailError: sent.error,
    })
  }
  return result
}

// What an invitation gives, for the audit: each brain by its address, as people know it (e2e Alex B10), not its id.
async function describe(db: Db, grants: Place[], isAdmin: boolean): Promise<string> {
  const slugs = new Map<string, string>()
  if (grants.length)
    for (const r of await db.query('SELECT id, slug FROM brains WHERE id = ANY($1)', [
      grants.map((g) => g.brainId),
    ]))
      slugs.set(String(r.id), String(r.slug))
  return [
    ...grants.map((g) => `${g.role} of ${slugs.get(g.brainId) ?? g.brainId}`),
    ...(isAdmin ? ['administrator'] : []),
  ].join(', ')
}

export type InvitationListed = {
  id: string
  email: string
  status: 'pending' | 'expired' | 'used' | 'revoked'
  brains: Array<{ slug: string; role: Role }>
  isAdmin: boolean
  canCreateBrains: boolean
  invitedBy: string
  // Whoever had its link may no longer have it: nobody can use it until it is sent again.
  linkEnded: boolean
  createdAt: string
  expiresAt: string
}

export const INVITATION_STATUSES = ['pending', 'expired', 'used', 'revoked'] as const
export type InvitationStatus = (typeof INVITATION_STATUSES)[number]

// The status of an invitation, as SQL (the same order of checks as the list shows it).
const STATUS_SQL = `CASE WHEN i.used_at IS NOT NULL THEN 'used'
  WHEN i.revoked_at IS NOT NULL THEN 'revoked'
  WHEN i.expires_at <= $3 THEN 'expired' ELSE 'pending' END`

// The administration sees every invitation; a curator who may invite sees the ones they sent and could
// still make today (inReach, as SQL). By pages, newest first, with a cursor (created_at, id) and an
// optional status, in one query: the brains' names are joined, never read row by row.
export async function listInvitations(
  ctx: Ctx,
  o: { status?: string | null; cursor?: string | null; limit?: string | null } = {},
): Promise<{ invitations: InvitationListed[]; next: string | null }> {
  inWeb(ctx, 'Managing invitations')
  const admin = ctx.who.isAdmin && ctx.who.kind === 'person'
  const status = o.status || null
  if (status !== null && !(INVITATION_STATUSES as readonly string[]).includes(status))
    throw invalid(
      `There is no invitation status "${status}".`,
      `Use one of: ${INVITATION_STATUSES.join(', ')}.`,
    )
  const c = decode(o.cursor ?? undefined)
  const limit = limitOf(o.limit)
  const now = ctx.clock()
  const rows = await ctx.db.query(
    `SELECT i.id, i.email, i.is_admin, i.can_create_brains, i.created_at, i.expires_at, a.name AS by_name, ${STATUS_SQL} AS status,
            i.link_by IS NULL AND i.used_at IS NULL AND i.revoked_at IS NULL AS link_ended,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('slug', b.slug, 'role', g.value->>'role') ORDER BY g.ordinality)
                        FROM jsonb_array_elements(i.grants) WITH ORDINALITY g
                        JOIN brains b ON b.id = g.value->>'brainId'), '[]'::jsonb) AS brains
       FROM invitations i JOIN accounts a ON a.id = i.invited_by
      WHERE ($1 OR (i.invited_by = $2 AND NOT i.is_admin AND NOT i.can_create_brains
                    AND NOT EXISTS (
                      SELECT 1 FROM jsonb_array_elements(i.grants) g
                       WHERE NOT EXISTS (
                         SELECT 1 FROM memberships m JOIN accounts me ON me.id = m.account_id
                          WHERE m.brain_id = g->>'brainId' AND m.account_id = $2
                            AND m.role = 'curator' AND me.status = 'active'))))
        AND ($4::text IS NULL OR ${STATUS_SQL} = $4)
        AND ($5::timestamptz IS NULL OR (i.created_at, i.id) < ($5, $6))
      ORDER BY i.created_at DESC, i.id DESC LIMIT $7`,
    [admin, ctx.who.accountId, now, status, c?.at ?? null, c?.id ?? '', limit + 1],
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    invitations: page.map((r) => ({
      id: String(r.id),
      email: String(r.email),
      status: r.status as InvitationStatus,
      brains: r.brains as Array<{ slug: string; role: Role }>,
      isAdmin: Boolean(r.is_admin),
      canCreateBrains: Boolean(r.can_create_brains),
      invitedBy: String(r.by_name),
      linkEnded: Boolean(r.link_ended),
      createdAt: (r.created_at as Date).toISOString(),
      expiresAt: (r.expires_at as Date).toISOString(),
    })),
    next: rows.length > limit && last ? encode(last.created_at as Date, String(last.id)) : null,
  }
}

// A curator reaches an invitation only while it is still one they could make today: theirs, no
// administrator nor brain-creating rights, and only brains they curate now.
async function inReach(ctx: Ctx, db: Db, r: Row): Promise<boolean> {
  if (ctx.who.isAdmin && ctx.who.kind === 'person') return true
  if (r.invited_by !== ctx.who.accountId || r.is_admin || r.can_create_brains) return false
  for (const g of r.grants as Place[]) {
    if (!atLeast(await memberRole(db, g.brainId, ctx.who.accountId), 'curator')) return false
  }
  return true
}

async function mine(ctx: Ctx, db: Db, id: string, resend: boolean): Promise<Row> {
  const r = await db.one<Row>('SELECT * FROM invitations WHERE id = $1 FOR UPDATE', [id])
  if (!r || !(await inReach(ctx, db, r))) throw notFound('invitation')
  if (resend && !(ctx.who.isAdmin && ctx.who.kind === 'person') && !(await installation(db)).curatorsInvite) {
    throw new AppError(
      403,
      'forbidden',
      'Curators may no longer invite in this installation.',
      'Ask the administration to resend or withdraw it.',
    )
  }
  return r
}

// A new link (the old one stops working) for 72 more hours, sent again.
export async function resendInvitation(ctx: Ctx, id: string): Promise<Invited> {
  inWeb(ctx, 'Managing invitations')
  const token = newSecret()
  const now = ctx.clock()
  const expiresAt = new Date(now.getTime() + INVITE_HOURS * 3_600_000)
  const r = await ctx.db.tx(async (db) => {
    const who = await rightsNow(db, ctx.who)
    // The email's turn first, as everyone.
    const peek = await db.one<{ email: string }>('SELECT email FROM invitations WHERE id = $1', [id])
    if (peek) await db.query(INVITATION_LOCK, [peek.email])
    const r = await mine({ ...ctx, who }, db, id, true)
    if (r.used_at != null || r.revoked_at != null) {
      throw conflict(
        'invitation_closed',
        'This invitation was already used or withdrawn.',
        'Invite the email again if it still needs access.',
      )
    }
    // One new link a minute per invitation: a mailbox is not flooded, and links are not churned.
    const last = r.resent_at as Date | null
    const wait = last ? Math.ceil((last.getTime() + RESEND_EVERY_MS - now.getTime()) / 1000) : 0
    if (wait > 0) {
      const e = new AppError(
        429,
        'too_soon',
        'A new link for this invitation was made less than a minute ago.',
        `Wait ${wait} s, then make another; the last link still works.`,
      )
      e.extra = { retryAfter: wait }
      e.headers = { 'retry-after': String(wait) }
      throw e
    }
    // It promises only what stands; with nothing left, a new link would open nothing.
    const stands = await standing(db, r)
    if (!stands.valid) {
      throw conflict(
        'invitation_closed',
        'Whoever sent this invitation can no longer give what it offers.',
        'Invite the email again if it still needs access.',
      )
    }
    await saveGives(db, id, { ...stands, leftOut: await knownTo(db, ctx.who.accountId, stands.leftOut) })
    await newLink(db, id, {
      token,
      expiresAt,
      to: ctx.who.accountId,
      heldBy: String(r.invited_by),
      resentAt: now,
    })
    await handedTo(db, [id])
    await ok({ ...ctx, db }, 'invitation.resend', null, String(r.email))
    const mail = await invitationMail(db, {
      email: String(r.email),
      token,
      by: ctx.who.name,
      grants: stands.grants,
      isAdmin: stands.adminBy.length > 0,
    })
    return { email: String(r.email), mail }
  })
  const sent = await sendInvitation(ctx.db, ctx.clock, ctx.mail, r.mail)
  return {
    id,
    email: r.email,
    link: r.mail.link,
    expiresAt: expiresAt.toISOString(),
    mailed: sent.sent,
    mailError: sent.error,
  }
}

export async function revokeInvitation(ctx: Ctx, id: string): Promise<void> {
  inWeb(ctx, 'Managing invitations')
  await ctx.db.tx(async (db) => {
    const who = await rightsNow(db, ctx.who)
    // The email's turn first, as everyone takes it before brain and invitation rows (no deadlock with a service
    // inviting the same email into a brain that waits for it).
    const peek = await db.one<{ email: string }>('SELECT email FROM invitations WHERE id = $1', [id])
    if (peek) await db.query(INVITATION_LOCK, [peek.email])
    const r = await mine({ ...ctx, who }, db, id, false)
    if (r.used_at != null) {
      throw conflict(
        'invitation_closed',
        'This invitation was already used.',
        'Remove the person, or change their roles.',
      )
    }
    if (r.revoked_at != null) return
    await db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [id, ctx.clock()])
    // A brain waiting for this person as its first curator no longer waits: whoever withdraws it says so. In the order of
    // the ids, as whoever takes several brains.
    await db.query('SELECT id FROM brains WHERE pending_curator_email = $1 ORDER BY id FOR NO KEY UPDATE', [
      r.email,
    ])
    await db.query('UPDATE brains SET pending_curator_email = NULL WHERE pending_curator_email = $1', [
      r.email,
    ])
    await ok({ ...ctx, db }, 'invitation.revoke', null, String(r.email))
  })
}

// Before someone loses what an invitation stands on: the turns of the emails of those, before the brain (as everyone takes
// them). Then, once it is lost, withdrawSent.
// `also`: other emails whose turn is wanted, in the same order.
export async function lockSentInvitations(db: Db, account: unknown, also: string[] = []): Promise<void> {
  if (typeof account !== 'string') return
  const a = await db.one<{ id: string }>('SELECT id FROM accounts WHERE id = $1 OR email = lower($1)', [
    account.trim(),
  ])
  if (!a) return
  const rows = await db.query(
    `SELECT i.email FROM invitations i WHERE ${PART_OF} UNION SELECT unnest($2::text[]) ORDER BY email`,
    [a.id, also],
  )
  for (const r of rows) await db.query(INVITATION_LOCK, [r.email])
}

// The open invitations this account has a part in are left with what still stands, or withdrawn when that is nothing; and if
// it had the link of one that stays and may no longer have it, that link ends here, in the same transaction, and whoever
// gave what is in it is told to send it again. What closes the door is the check when one is accepted; this keeps the list
// of open ones true, and makes what fell stay fallen. A brain that waited for its first curator goes on waiting: refusing a
// place names nobody. Answers how many that still worked gave less or nothing. `c` is inside the caller's transaction,
// after the change.
export async function withdrawSent(c: Ctx, accountId: string): Promise<number> {
  const now = c.clock()
  const who = await c.db.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [accountId])
  const rows = await c.db.query<Row>(
    `SELECT i.* FROM invitations i WHERE ${PART_OF} ORDER BY i.id FOR UPDATE`,
    [accountId],
  )
  let n = 0
  for (const r of rows) {
    const stands = await standing(c.db, r)
    if (!stands.valid) await c.db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [r.id, now])
    else if (stands.changed) await saveGives(c.db, r.id, stands)
    if (!stands.valid || stands.fell.length) {
      const { words } = await inWords(c.db, stands.fell)
      await ok(
        c,
        stands.valid ? 'invitation.trim' : 'invitation.revoke',
        null,
        String(r.email),
        `${who?.name} can no longer give ${words || 'it'}`,
      )
      if ((r.expires_at as Date).getTime() > now.getTime()) n += 1
    }
    if (stands.valid && !stands.linked) await endLink(c, r, stands)
  }
  return n
}

// Whoever is deactivated is invited to nothing: brought back, a link from before would give them what it says. The caller
// has the turns of these emails and the brains that wait for them. How many still worked.
export async function withdrawFor(c: Ctx, name: string, emails: string[]): Promise<number> {
  const now = c.clock()
  const rows = await c.db.query<Row>(
    `UPDATE invitations SET revoked_at = $2 WHERE email = ANY($1) AND used_at IS NULL AND revoked_at IS NULL
     RETURNING email, expires_at`,
    [emails, now],
  )
  await c.db.query('UPDATE brains SET pending_curator_email = NULL WHERE pending_curator_email = ANY($1)', [
    emails,
  ])
  for (const r of rows) await ok(c, 'invitation.revoke', null, String(r.email), `${name} was deactivated`)
  return rows.filter((r) => (r.expires_at as Date).getTime() > now.getTime()).length
}

// Deleting a brain takes from its service what let it have a link too. Before the brain: the turns of the emails invited to
// it, each asked through `wait` (wiki/turn.ts, oneLimit). The answer, once it is deleted, ends those links.
export async function lockInvitedTo(db: Db, brainId: string, wait: Wait): Promise<(c: Ctx) => Promise<void>> {
  const rows = await db.query(
    `SELECT id, email FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL
        AND grants @> jsonb_build_array(jsonb_build_object('brainId', $1::text)) ORDER BY email`,
    [brainId],
  )
  for (const r of rows) await wait(() => db.query(INVITATION_LOCK, [r.email]))
  return async (c) => {
    const open = await c.db.query<Row>(
      'SELECT * FROM invitations WHERE id = ANY($1) AND used_at IS NULL AND revoked_at IS NULL ORDER BY id FOR UPDATE',
      [rows.map((r) => r.id)],
    )
    for (const r of open) {
      const stands = await standing(c.db, r)
      if (stands.valid && !stands.linked) await endLink(c, r, stands)
    }
  }
}

// The link stops opening anything, for whoever has it. The invitation stays with whoever held it while they may still send
// it; if not, it passes to one of those who gave what is in it, one who may if there is one.
async function endLink(c: Ctx, r: Row, stands: Standing): Promise<void> {
  if (r.link_by === null) return
  const givers = giversOf(stands)
  let held = r.invited_by === r.link_by ? (givers[0] ?? r.invited_by) : r.invited_by
  for (const id of [String(r.invited_by), ...givers])
    if (await stands.mayHave(id)) {
      held = id
      break
    }
  const ended = hashSecret(newSecret())
  await c.db.query(
    `UPDATE invitations SET token_hash = $2, link_by = NULL, invited_by = $3, resent_at = NULL, left_out = $4
      WHERE id = $1`,
    [r.id, ended, held, JSON.stringify(await knownTo(c.db, String(held), stands.leftOut))],
  )
  // Out of time already, nothing stops working today.
  if ((r.expires_at as Date).getTime() <= c.clock().getTime()) return
  const by = await c.db.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [r.link_by])
  const who = by?.name
  await ok(c, 'invitation.link_ended', null, String(r.email), `${who} had its link and may no longer`)
  const people = (sql: string, v: unknown[]) =>
    c.db.query<{ id: string; is_admin: boolean }>(
      `SELECT id, is_admin FROM accounts WHERE kind = 'person' AND status = 'active' AND ${sql}`,
      v,
    )
  // One that names nothing was given by whoever holds it. A service reads no notices: for what it gave, the
  // administration is told.
  const told = await people('id = ANY($1)', [givers.length ? givers : [held]])
  const to = told.length ? told : await people('is_admin', [])
  // Whoever gave only part cannot send the rest: only an administrator, or the curator who holds it (inReach).
  const curators = (await installation(c.db)).curatorsInvite && (await stands.mayHave(String(held)))
  const letters: Letter[] = []
  for (const a of to)
    letters.push(
      ...(await notify(c.db, c.clock, [a.id], {
        kind: 'invitation.link_ended',
        brainId: null,
        subject: `The invitation of ${r.email} has to be sent again`,
        text: `${who} had the link of the invitation of ${r.email} and may no longer have it, so that link stopped working. ${
          a.is_admin || (curators && a.id === held)
            ? 'Send the invitation again from People.'
            : 'Ask an administrator to send the invitation again.'
        }`,
      })),
    )
  // Not if the change was undone after all.
  await c.db.after(async (db) => {
    if (await db.one('SELECT 1 FROM invitations WHERE token_hash = $1', [ended]))
      await sendAll(db, c.clock, c.mail, letters)
  })
}

const badInvitation = () =>
  new AppError(
    400,
    'invitation_invalid',
    'This invitation link is not valid: it expired, was already used, or was withdrawn.',
    'Ask an administrator to send a new one.',
  )

// What the invitation page shows before the person accepts.
export async function lookInvitation(db: Db, clock: Clock, token: unknown) {
  if (typeof token !== 'string' || !token) throw badInvitation()
  const r = await db.one<Row>(
    'SELECT * FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2',
    [hashSecret(token), clock()],
  )
  if (!r) throw badInvitation()
  const { grants, adminBy, valid, linked } = await standing(db, r)
  if (!valid || !linked) throw badInvitation()
  const names = await brainNames(db, grants)
  const holder = await holderOf(db, String(r.email))
  return {
    email: String(r.email),
    // Whether somebody here signs in with it: accepting goes by that account then, not by a new one.
    hasAccount: holder !== undefined && !inNobodysWay(holder),
    // And nobody can sign in with it now.
    accountOff: holder?.status === 'removed' && holder.confirmed,
    installation: (await installation(db)).name,
    brains: grants.flatMap((g) => {
      const b = names.get(g.brainId)
      return b ? [{ slug: b.slug, name: b.name, role: g.role }] : []
    }),
    isAdmin: adminBy.length > 0,
    expiresAt: (r.expires_at as Date).toISOString(),
  }
}

// An account the administration deactivated, with an email nobody confirmed: whoever that belongs to does not wait for it.
const inNobodysWay = (holder: { status: string; confirmed: boolean }) =>
  holder.status === 'removed' && !holder.confirmed

// What both ways of accepting do, all or nothing. `as`: whose it is from now on, made or found once everything it stands on
// is held; `me`: the account that accepts, when there is one, held with the others. The link works once.
type Accepting = { id: string; name: string; credentialId: string | null; wasAdmin: boolean }
async function accepted<T extends Accepting>(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  token: string,
  me: string | null,
  as: (tx: Db, r: Row, stands: Standing) => Promise<T>,
  outbox?: Outbox,
) {
  const now = clock()
  const out = await db.tx(async (tx) => {
    // The email's turn first, as everything that makes or changes its invitation takes it (a service
    // inviting the same email at once then sees the account this makes); then the invitation, read again. Before it, the
    // turn of the administrators, for one more.
    const peek = await tx.one<{ email: string; is_admin: boolean }>(
      'SELECT email, is_admin FROM invitations WHERE token_hash = $1',
      [hashSecret(token)],
    )
    if (!peek) throw badInvitation()
    if (peek.is_admin) await adminTurn(tx, null)
    await tx.query(INVITATION_LOCK, [peek.email])
    // Then what it stands on, held until this is saved: the brains (whoever changes who curates one takes it) and the
    // accounts of who gives it. In the order of whoever takes something from them: brains, accounts, invitation. The
    // brains whole from the start, each after the other: one that waits for this person is written below, and two people
    // who come in at once to the same brains, sharing them, would each wait for the other to let go.
    const on = await tx.one<Row>('SELECT * FROM invitations WHERE token_hash = $1', [hashSecret(token)])
    if (!on) throw badInvitation()
    const needs = standsOn(on)
    await tx.query('SELECT id FROM brains WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE', [needs.brains])
    // With them, whoever's this email was: it stops being theirs. Each held after another, two people with their emails
    // crossed would each wait for the other. Whoever has it and is in nobody's way loses it, and it is a key of the account.
    const had = await tx.query(`SELECT id, email FROM accounts WHERE ${concerns('$1')}`, [peek.email])
    const loses = had.some((a) => a.email === peek.email && a.id !== me)
    await tx.query(
      `SELECT id FROM accounts WHERE id = ANY($1) ORDER BY id FOR ${loses ? 'UPDATE' : me || had.length ? 'NO KEY UPDATE' : 'SHARE'}`,
      [[...needs.accounts, ...had.map((a) => a.id), ...(me ? [me] : [])]],
    )
    const r = await tx.one<Row>(
      'SELECT * FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2 FOR UPDATE',
      [hashSecret(token), now],
    )
    if (!r) throw badInvitation()
    const stands = await standing(tx, r)
    if (!stands.valid || !stands.linked) throw badInvitation()
    const lost = await inWords(tx, stands.leftOut)
    const isAdmin = stands.adminBy.length > 0
    const email = String(r.email)
    const who = await as(tx, r, stands)
    const { id, name } = who
    const { grants } = stands
    const alive = await brainNames(tx, grants)
    // What they had already, or higher, stays: whoever has an account may be there.
    const came = new Set<string>()
    // In the order of the ids, as whoever takes several brains.
    for (const g of [...grants].sort((a, b) => (a.brainId < b.brainId ? -1 : 1))) {
      if (!alive.has(g.brainId)) continue
      if ((await raiseMember(tx, g.brainId, id, g.role, now)) !== 'already') came.add(g.brainId)
      // It waited for this, also when the email does not count as theirs yet.
      if (g.role === 'curator')
        await tx.query(
          'UPDATE brains SET pending_curator_email = NULL WHERE id = $1 AND pending_curator_email = $2',
          [g.brainId, email],
        )
    }
    await tx.query('UPDATE invitations SET used_at = $2, account_id = $3 WHERE id = $1', [r.id, now, id])
    for (const g of grants) {
      if (!came.has(g.brainId)) continue
      await audit(tx, {
        at: now,
        actorId: id,
        credentialId: who.credentialId,
        action: 'member.join',
        brainId: g.brainId,
        target: id,
        outcome: 'ok',
        detail: `${g.role}, by invitation`,
      })
    }
    // A curator who comes in this way is told to those who were there, as one named by hand.
    const letters: Letter[] = []
    // An administrator who comes in is told to the others, not to whoever gave it, in one notice with what they curate.
    let told: string[] = []
    if (isAdmin && !who.wasAdmin) {
      const by = await tx.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [
        stands.adminBy[0],
      ])
      const curates = grants.flatMap((g) =>
        g.role === 'curator' && came.has(g.brainId) ? (alive.get(g.brainId)?.slug ?? []) : [],
      )
      const joined = `${name} joined as an administrator, invited by ${by?.name ?? 'rsc-brain'}`
      const out = await tellAdmins(tx, clock, {
        by: stands.adminBy,
        about: id,
        others: curates.length ? `${joined}, and curates ${curates.join(', ')}.` : `${joined}.`,
      })
      letters.push(...out.letters)
      told = out.told
      await tellLateOfMail(tx, clock, id)
    }
    for (const g of grants) {
      const b = alive.get(g.brainId)
      if (!b || g.role !== 'curator' || !came.has(g.brainId)) continue
      const by = await tx.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [g.by])
      letters.push(
        ...(await tellCurators(tx, clock, {
          brainId: g.brainId,
          before: [],
          by: id,
          everyone: true,
          except: told,
          subject: `The curators of "${b.slug}" changed`,
          text: `${name} joined "${b.slug}" as curator, invited by ${by?.name ?? 'rsc-brain'}.`,
        })),
      )
    }
    await audit(tx, {
      at: now,
      actorId: id,
      credentialId: who.credentialId,
      action: 'invitation.accept',
      target: email,
      outcome: 'ok',
      detail: `from ${conn.ip}${lost.any ? `; not given: ${lost.words}` : ''}`,
    })
    // What the person joined, for the welcome of the web, with the role they have there now.
    const brains: Array<{ slug: string; name: string; role: Role }> = []
    for (const g of grants) {
      const b = alive.get(g.brainId)
      if (b)
        brains.push({ slug: b.slug, name: b.name, role: (await memberRole(tx, g.brainId, id)) ?? g.role })
    }
    // Who to ask for what fell from it, now or before.
    const admins = lost.any
      ? await tx.query(
          "SELECT name FROM accounts WHERE is_admin AND status = 'active' AND id <> $1 ORDER BY lower(name) LIMIT 3",
          [id],
        )
      : []
    const notGiven = lost.any
      ? {
          brains: lost.brains,
          isAdmin: lost.isAdmin,
          canCreateBrains: lost.canCreateBrains,
          ask: admins.map((a) => String(a.name)),
        }
      : null
    return {
      who,
      account: { id, name, email, isAdmin: isAdmin || who.wasAdmin },
      brains,
      notGiven,
      letters,
    }
  })
  // Whoever comes in does not wait for the mails to the curators, nor learns whether they went.
  void afterwards(() => sendAll(db, clock, outbox, out.letters))
  return out
}

// The person accepts: an account with their name and password, the roles they were given, and a web session.
export async function acceptInvitation(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  input: { token: unknown; name: unknown; password: unknown },
  outbox?: Outbox,
) {
  requireSecure(conn)
  if (typeof input.token !== 'string' || !input.token) throw badInvitation()
  const name = ownName(input.name)
  const password = checkPassword(input.password)
  const hash = await hashPassword(password)
  const make = async (tx: Db, r: Row, stands: Standing) => {
    const email = String(r.email)
    // Somebody here took it since (login.ts, changeEmail). What the invitation gives is not theirs by that.
    const holder = await holderOf(tx, email)
    if (holder && inNobodysWay(holder)) await freeEmail(tx, holder.id, clock())
    else if (holder?.status === 'removed')
      throw conflict(
        'email_taken',
        'The account of this email is deactivated, and this invitation cannot make another.',
        'Ask an administrator to reactivate it in People. Then sign in with it and open this link again.',
      )
    else if (holder)
      throw conflict(
        'email_taken',
        'An account here already signs in with this email, so this invitation cannot make another.',
        'If that account is yours, sign in with it and open this link again. If it is not, ask an administrator to look at it in People: once they free the email, this link works.',
      )
    const id = await createAccount(
      tx,
      clock,
      {
        kind: 'person',
        name,
        email,
        isAdmin: stands.adminBy.length > 0,
        canCreateBrains: stands.createBy.length > 0,
      },
      stands.byAdmin,
    )
    await tx.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, hash])
    // Signed in with it: the link is spent, so the session cannot fail on its own.
    const s = await mintWebSession(tx, clock, { accountId: id })
    return { id, name, credentialId: null, wasAdmin: false, session: s.secret }
  }
  const out = await accepted(db, clock, conn, input.token, null, make, outbox)
  return {
    session: out.who.session,
    account: out.account,
    brains: out.brains,
    notGiven: out.notGiven,
  }
}

// Whoever signs in with that email already accepts with their account: being signed in gives nothing, the link does. It is
// what shows that they read what is sent to that email, so it counts as theirs from then on, if whoever sent it administers
// or none did before (accounts.ts, joiningConfirms). The link they were handed themselves, to pass it on, shows nothing.
export async function joinWithInvitation(ctx: Ctx, conn: ConnFacts, token: unknown) {
  inWeb(ctx, 'Accepting an invitation')
  if (typeof token !== 'string' || !token) throw badInvitation()
  const me = ctx.who.accountId
  const join = async (tx: Db, r: Row, stands: Standing) => {
    const a = await tx.one<{ name: string; email: string; is_admin: boolean }>(
      "SELECT name, email, is_admin FROM accounts WHERE id = $1 AND kind = 'person' AND status = 'active'",
      [me],
    )
    const email = String(r.email)
    if (a?.email !== email)
      throw conflict(
        'invitation_for_another',
        `This invitation is for ${email}, and you sign in with another email.`,
        'Sign in with the account of that email, or sign out to make one.',
      )
    if (r.link_by === me)
      throw conflict(
        'invitation_own',
        'You made this link yourself, so it does not show that the email is yours.',
        'Ask an administrator to confirm your email in People, or to send the invitation again.',
      )
    if (await joiningConfirms(tx, me, stands.byAdmin)) {
      await confirmEmail(tx, me, email, stands.byAdmin)
      await audit(tx, {
        at: ctx.clock(),
        actorId: me,
        credentialId: ctx.who.credential.id,
        action: 'auth.email_confirm',
        target: me,
        outcome: 'ok',
        detail: `${email}, by its invitation`,
      })
    }
    await tx.query(
      'UPDATE accounts SET is_admin = is_admin OR $2, can_create_brains = can_create_brains OR $3 WHERE id = $1',
      [me, stands.adminBy.length > 0, stands.createBy.length > 0],
    )
    return { id: me, name: a.name, credentialId: ctx.who.credential.id, wasAdmin: a.is_admin }
  }
  const { account, brains, notGiven } = await accepted(ctx.db, ctx.clock, conn, token, me, join, ctx.mail)
  return { account, brains, notGiven }
}
