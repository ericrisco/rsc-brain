// Invitations (spec B4 «Invitar»): the administration (or a curator, when the installation allows it)
// invites emails to brains with a role each. The link works once and for 72 hours; it goes by mail, and
// the administration can always copy it (no mail set up, or a failed send). Only its hash is kept.
import { atLeast, ROLES, type Role, rank } from '../auth/can.ts'
import { checkPassword, hashPassword } from '../auth/password.ts'
import { memberRole } from '../auth/principal.ts'
import { hashSecret, newSecret } from '../auth/secrets.ts'
import type { Clock } from '../core/clock.ts'
import { AppError, brainNotFound, conflict, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import { afterwards, type Db, type Row } from '../db/db.ts'
import { type Letter, type Message, type Outbox, send, sendAll } from '../mail/mail.ts'
import { createAccount } from './accounts.ts'
import { audit } from './audit.ts'
import { addMember } from './brains.ts'
import { type Ctx, ok } from './context.ts'
import { emailOf, inWeb } from './guards.ts'
import { type ConnFacts, installation, requireSecure } from './installation.ts'
import { mintWebSession } from './keys.ts'
import { decode, encode, limitOf } from './listing.ts'
import { notify, tellCurators } from './notices.ts'

export const INVITE_HOURS = 72
export const MAX_EMAILS = 50
export const RESEND_EVERY_MS = 60_000

// `by`: who gave it, when it is not who holds the invitation now (a service took it over).
export type Grant = { brainId: string; role: Role; by?: string }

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

async function brainNames(db: Db, grants: Grant[]): Promise<Map<string, { slug: string; name: string }>> {
  const rows = await db.query('SELECT id, slug, name FROM brains WHERE id = ANY($1)', [
    grants.map((g) => g.brainId),
  ])
  return new Map(rows.map((r) => [String(r.id), { slug: String(r.slug), name: String(r.name) }]))
}

// "- <name>" for each of these brains that still exists.
export async function brainLines(db: Db, grants: Grant[]): Promise<string[]> {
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
  o: { email: string; token: string; by: string; grants: Grant[]; isAdmin: boolean },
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
//   link is kept (nothing new is mailed). When someone else made it, nothing is changed here: the caller gets
//   a takeover to finish after its commit (takeOver), only if the new link reaches the person; then the old
//   link stops working, so whoever held it gains nothing (F1-PR2 review). An expired one is closed, and a new
//   one is made.
// A closed expired invitation passes on the first-curator places of brains still waiting for this
// email, never the administrator rights.
export const INVITATION_LOCK = "SELECT pg_advisory_xact_lock(hashtext('rsc-brain invitation ' || $1))"
// add: the grants this service adds; merged again, raise only, onto the invitation as it is when it is taken over,
// so a grant someone added meanwhile (the own path of the service that holds it keeps the link) is not lost.
export type Takeover = { previousBy: string; expectHash: string; add: Grant[] }

// grants with `add` on top: a new brain is added; a brain already there only rises, never lowers.
export function raiseGrants(base: Grant[], add: Grant[]): Grant[] {
  const grants = [...base]
  for (const g of add) {
    const i = grants.findIndex((x) => x.brainId === g.brainId)
    if (i < 0) grants.push(g)
    // The same role too: it stands from now on who adds it, not only on who gave it before.
    else if (rank(g.role) >= rank((grants[i] as Grant).role)) grants[i] = g
  }
  return grants
}
export type Stored = {
  id: string
  token: string | null
  expiresAt: Date
  grants: Grant[]
  isAdmin: boolean
  // Someone else's open invitation, left as it is: takeOver makes it this service's once the mail went out.
  takeover?: Takeover
}

export async function storeInvitation(
  db: Db,
  clock: Clock,
  o: {
    email: string
    grants: Grant[]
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
  if (unused && o.as === 'curator') {
    throw conflict(
      'invitation_open',
      `${o.email} already has an invitation that was not used yet.`,
      'Once the person is in, add them to your brain; or ask the administration.',
    )
  }
  const merge = (base: Grant[]) => {
    const grants = [...base]
    for (const g of o.grants) {
      const i = grants.findIndex((x) => x.brainId === g.brainId)
      if (i < 0) grants.push(g)
      else if (o.as !== 'service' || rank(g.role) >= rank((grants[i] as Grant).role)) grants[i] = g
    }
    return grants
  }
  let carried: Grant[] = []
  if (unused && (unused.expires_at as Date).getTime() <= now.getTime()) {
    await db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [unused.id, now])
    const waiting = await db.query('SELECT id FROM brains WHERE pending_curator_email = $1', [o.email])
    const ids = new Set(waiting.map((b) => String(b.id)))
    carried = (unused.grants as Grant[]).filter((g) => g.role === 'curator' && ids.has(g.brainId))
  } else if (unused) {
    const grants = merge(unused.grants as Grant[])
    if (o.as === 'service' && unused.invited_by === o.by) {
      await db.query('UPDATE invitations SET grants = $2 WHERE id = $1', [unused.id, JSON.stringify(grants)])
      return {
        id: String(unused.id),
        token: null,
        expiresAt: unused.expires_at as Date,
        grants,
        isAdmin: Boolean(unused.is_admin),
      }
    }
    if (o.as === 'service') {
      return {
        id: String(unused.id),
        token,
        expiresAt,
        grants,
        isAdmin: Boolean(unused.is_admin),
        takeover: {
          previousBy: String(unused.invited_by),
          expectHash: String(unused.token_hash),
          add: o.grants,
        },
      }
    }
    const isAdmin = Boolean(unused.is_admin) || Boolean(o.isAdmin)
    await db.query(
      `UPDATE invitations SET grants = $2, is_admin = $3, can_create_brains = can_create_brains OR $4,
              token_hash = $5, expires_at = $6, invited_by = $7 WHERE id = $1`,
      [
        unused.id,
        JSON.stringify(grants),
        isAdmin,
        Boolean(o.canCreateBrains),
        hashSecret(token),
        expiresAt,
        o.by,
      ],
    )
    return { id: String(unused.id), token, expiresAt, grants, isAdmin }
  }
  const grants = merge(carried)
  const id = newId('inv')
  await db.query(
    `INSERT INTO invitations (id, email, token_hash, grants, is_admin, can_create_brains, invited_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      o.email,
      hashSecret(token),
      JSON.stringify(grants),
      Boolean(o.isAdmin),
      Boolean(o.canCreateBrains),
      o.by,
      now,
      expiresAt,
    ],
  )
  return { id, token, expiresAt, grants, isAdmin: Boolean(o.isAdmin) }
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
    // Still open? Its grants are read again and ours merged on top (raise only), so none added meanwhile is lost.
    const now = await db.one<{ grants: Grant[]; token_hash: string; invited_by: string }>(
      `SELECT grants, token_hash, invited_by FROM invitations
        WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL FOR UPDATE`,
      [t.id],
    )
    if (!now) return { done: false, letters: [] }
    if (now.token_hash !== t.expectHash) {
      // Another request of this same service took it over first (fourth pass): it is ours now, so ours merge in as
      // the own path does, its link kept. Not a lost race: no refusal; the person is pointed at the newest link.
      if (now.invited_by !== ctx.who.accountId) return { done: false, letters: [] }
      await db.query('UPDATE invitations SET grants = $2 WHERE id = $1', [
        t.id,
        JSON.stringify(raiseGrants(now.grants, t.add)),
      ])
      return { done: 'merged', letters: [] }
    }
    await db.query(
      `UPDATE invitations SET token_hash = $2, grants = $3, expires_at = $4, invited_by = $5, resent_at = NULL
        WHERE id = $1`,
      [
        t.id,
        hashSecret(t.token),
        JSON.stringify(
          raiseGrants(
            now.grants.map((g) => ({ by: now.invited_by, ...g })),
            t.add,
          ),
        ),
        t.expiresAt,
        ctx.who.accountId,
      ],
    )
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
  const admin = ctx.who.isAdmin && ctx.who.kind === 'person'
  const made = await ctx.db.tx(async (db) => {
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
    const grants: Grant[] = []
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
      const has = await db.one<{ status: string }>('SELECT status FROM accounts WHERE email = $1', [email])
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
async function describe(db: Db, grants: Grant[], isAdmin: boolean): Promise<string> {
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
  invitedBy: string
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
    `SELECT i.id, i.email, i.is_admin, i.created_at, i.expires_at, a.name AS by_name, ${STATUS_SQL} AS status,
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
      invitedBy: String(r.by_name),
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
  for (const g of r.grants as Grant[]) {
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
    const r = await mine(ctx, db, id, true)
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
    await db.query('UPDATE invitations SET token_hash = $2, expires_at = $3, resent_at = $4 WHERE id = $1', [
      id,
      hashSecret(token),
      expiresAt,
      now,
    ])
    await ok({ ...ctx, db }, 'invitation.resend', null, String(r.email))
    const mail = await invitationMail(db, {
      email: String(r.email),
      token,
      by: ctx.who.name,
      grants: r.grants as Grant[],
      isAdmin: Boolean(r.is_admin),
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
    // The email's turn first, as everyone takes it before brain and invitation rows (no deadlock with a service
    // inviting the same email into a brain that waits for it).
    const peek = await db.one<{ email: string }>('SELECT email FROM invitations WHERE id = $1', [id])
    if (peek) await db.query(INVITATION_LOCK, [peek.email])
    const r = await mine(ctx, db, id, false)
    if (r.used_at != null) {
      throw conflict(
        'invitation_closed',
        'This invitation was already used.',
        'Remove the person, or change their roles.',
      )
    }
    if (r.revoked_at != null) return
    await db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [id, ctx.clock()])
    // A brain waiting for this person as its first curator no longer waits.
    await db.query('UPDATE brains SET pending_curator_email = NULL WHERE pending_curator_email = $1', [
      r.email,
    ])
    await ok({ ...ctx, db }, 'invitation.revoke', null, String(r.email))
  })
}

// What an invitation gives is given on the word of whoever sent it, so it is asked again when it is opened and when it is
// accepted: only what they could still give today. An administrator, anything; a curator, their brains (whether curators may
// invite now is about new ones); a service that may invite, the brains it made and is in. A grant that came with an invitation a service took over
// stands on who gave it before; so do the rights, which a service never gives.
type StillGives = { grants: Grant[]; isAdmin: boolean; canCreateBrains: boolean; valid: boolean }
async function stillGives(db: Db, r: Row): Promise<StillGives> {
  const sender = String(r.invited_by)
  const people = new Map<string, Row | undefined>()
  const who = async (id: string) => {
    if (!people.has(id))
      people.set(
        id,
        await db.one<Row>(
          "SELECT kind, is_admin, can_invite FROM accounts WHERE id = $1 AND status = 'active'",
          [id],
        ),
      )
    return people.get(id)
  }
  const administers = async (id: string) => {
    const a = await who(id)
    return a?.kind === 'person' && Boolean(a.is_admin)
  }
  const gives = async (g: Grant) => {
    const id = g.by ?? sender
    const a = await who(id)
    if (!a) return false
    if (await administers(id)) return true
    const role = await memberRole(db, g.brainId, id)
    if (a.kind === 'person') return atLeast(role, 'curator')
    return (
      Boolean(a.can_invite) &&
      role !== null &&
      Boolean(await db.one('SELECT 1 FROM brains WHERE id = $1 AND created_by = $2', [g.brainId, id]))
    )
  }
  const grants: Grant[] = []
  for (const g of r.grants as Grant[]) if (await gives(g)) grants.push(g)
  let rights = false
  if (r.is_admin || r.can_create_brains) {
    const from = [sender]
    if ((await who(sender))?.kind === 'service') {
      const before = await db.query<{ detail: string }>(
        `SELECT detail FROM audit WHERE action = 'invitation.taken_over' AND target = $1 AND at >= $2`,
        [r.email, r.created_at],
      )
      from.push(...before.map((x) => String(x.detail).replace(/^from /, '')))
    }
    for (const id of from) rights ||= await administers(id)
  }
  const isAdmin = rights && Boolean(r.is_admin)
  const canCreateBrains = rights && Boolean(r.can_create_brains)
  // An administrator may invite to the installation alone; anyone else, only to something they give.
  const valid = grants.length > 0 || isAdmin || canCreateBrains || (await administers(sender))
  return { grants, isAdmin, canCreateBrains, valid }
}

// Before their sender loses what they stood on: the turns of the emails of what they sent, before the brain (as everyone
// takes them). Then, once it is lost, withdrawSent.
export async function lockSentInvitations(db: Db, account: unknown): Promise<void> {
  if (typeof account !== 'string') return
  const rows = await db.query(
    `SELECT DISTINCT i.email FROM invitations i JOIN accounts a ON a.id = i.invited_by
      WHERE (a.id = $1 OR a.email = lower($1)) AND i.used_at IS NULL AND i.revoked_at IS NULL ORDER BY i.email`,
    [account.trim()],
  )
  for (const r of rows) await db.query(INVITATION_LOCK, [r.email])
}

// The open invitations this person sent are left with what they can still give, or withdrawn when that is nothing. What
// closes the door is the check when one is accepted; this keeps the list of open ones true. Answers how many that still
// worked changed. `c` is inside the caller's transaction, after the change.
export async function withdrawSent(c: Ctx, accountId: string): Promise<number> {
  const now = c.clock()
  const rows = await c.db.query<Row>(
    `SELECT i.*, a.name AS by_name FROM invitations i JOIN accounts a ON a.id = i.invited_by
      WHERE i.invited_by = $1 AND i.used_at IS NULL AND i.revoked_at IS NULL ORDER BY i.id FOR UPDATE OF i`,
    [accountId],
  )
  let n = 0
  for (const r of rows) {
    const left = await stillGives(c.db, r)
    const lost = await missing(c.db, r, left)
    if (left.valid && !lost) continue
    if (left.valid)
      await c.db.query(
        'UPDATE invitations SET grants = $2, is_admin = $3, can_create_brains = $4 WHERE id = $1',
        [r.id, JSON.stringify(left.grants), left.isAdmin, left.canCreateBrains],
      )
    else await c.db.query('UPDATE invitations SET revoked_at = $2 WHERE id = $1', [r.id, now])
    await noLongerWaits(c.db, String(r.email), r.grants as Grant[], left.valid ? left.grants : [])
    await ok(
      c,
      'invitation.revoke',
      null,
      String(r.email),
      `${r.by_name}, who sent it, can no longer give ${lost?.words || 'it'}`,
    )
    if ((r.expires_at as Date).getTime() > now.getTime()) n += 1
  }
  return n
}

// A brain that waited for this person as its first curator no longer waits, when it is not given to them.
const noLongerWaits = (db: Db, email: string, all: Grant[], kept: Grant[]) =>
  db.query(
    'UPDATE brains SET pending_curator_email = NULL WHERE pending_curator_email = $1 AND id = ANY($2)',
    [email, all.map((g) => g.brainId).filter((id) => !kept.some((g) => g.brainId === id))],
  )

// What of an invitation is not given, or null when nothing is missing (a brain deleted meanwhile is not missed).
async function missing(db: Db, r: Row, left: StillGives) {
  const gone = (r.grants as Grant[]).filter((g) => !left.grants.some((x) => x.brainId === g.brainId))
  const names = await brainNames(db, gone)
  const brains = gone.filter((g) => names.has(g.brainId))
  const isAdmin = Boolean(r.is_admin) && !left.isAdmin
  const canCreateBrains = Boolean(r.can_create_brains) && !left.canCreateBrains
  if (!brains.length && !isAdmin && !canCreateBrains) return null
  return {
    brains: brains.map((g) => names.get(g.brainId)?.name ?? ''),
    isAdmin,
    canCreateBrains,
    words: [
      ...(isAdmin ? ['administrator'] : []),
      ...(canCreateBrains ? ['creating brains'] : []),
      ...brains.map((g) => `${g.role} of ${names.get(g.brainId)?.slug}`),
    ].join(', '),
  }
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
  const { grants, isAdmin, valid } = await stillGives(db, r)
  if (!valid) throw badInvitation()
  const names = await brainNames(db, grants)
  return {
    email: String(r.email),
    installation: (await installation(db)).name,
    brains: grants.flatMap((g) => {
      const b = names.get(g.brainId)
      return b ? [{ slug: b.slug, name: b.name, role: g.role }] : []
    }),
    isAdmin,
    expiresAt: (r.expires_at as Date).toISOString(),
  }
}

// The person accepts: an account with their name and password, the roles they were given, and a web
// session. The link works once.
export async function acceptInvitation(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  input: { token: unknown; name: unknown; password: unknown },
  outbox?: Outbox,
) {
  requireSecure(conn)
  if (typeof input.token !== 'string' || !input.token) throw badInvitation()
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 80)
    throw invalid('Your name has 1 to 80 characters.', 'Type the name others will see.')
  const password = checkPassword(input.password)
  const hash = await hashPassword(password)
  const now = clock()
  const out = await db.tx(async (tx) => {
    // The email's turn first, as everything that makes or changes its invitation takes it (a service
    // inviting the same email at once then sees the account this makes); then the invitation, read again.
    const peek = await tx.one<{ email: string }>('SELECT email FROM invitations WHERE token_hash = $1', [
      hashSecret(input.token as string),
    ])
    if (!peek) throw badInvitation()
    await tx.query(INVITATION_LOCK, [peek.email])
    // Then what it stands on, held until this is saved: the brains (whoever changes who curates one takes it) and the
    // accounts of who gives it. In the order of whoever takes something from its sender: brains, account, invitation.
    const on = await tx.one<{ invited_by: string; grants: Grant[] }>(
      'SELECT invited_by, grants FROM invitations WHERE token_hash = $1',
      [hashSecret(input.token as string)],
    )
    if (!on) throw badInvitation()
    await tx.query('SELECT id FROM brains WHERE id = ANY($1) ORDER BY id FOR SHARE', [
      on.grants.map((g) => g.brainId),
    ])
    await tx.query('SELECT id FROM accounts WHERE id = ANY($1) ORDER BY id FOR SHARE', [
      [on.invited_by, ...on.grants.flatMap((g) => g.by ?? [])],
    ])
    const r = await tx.one<Row>(
      'SELECT * FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2 FOR UPDATE',
      [hashSecret(input.token as string), now],
    )
    if (!r) throw badInvitation()
    const left = await stillGives(tx, r)
    if (!left.valid) throw badInvitation()
    const lost = await missing(tx, r, left)
    const email = String(r.email)
    const id = await createAccount(tx, clock, {
      kind: 'person',
      name,
      email,
      isAdmin: left.isAdmin,
      canCreateBrains: left.canCreateBrains,
    })
    await tx.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, hash])
    const grants = left.grants
    await noLongerWaits(tx, email, r.grants as Grant[], grants)
    const alive = await brainNames(tx, grants)
    // In the order of the ids, as whoever takes several brains.
    for (const g of [...grants].sort((a, b) => (a.brainId < b.brainId ? -1 : 1))) {
      if (!alive.has(g.brainId)) continue
      await addMember(tx, g.brainId, id, g.role, now)
      if (g.role === 'curator') {
        await tx.query(
          'UPDATE brains SET pending_curator_email = NULL WHERE id = $1 AND pending_curator_email = $2',
          [g.brainId, email],
        )
      }
    }
    await tx.query('UPDATE invitations SET used_at = $2, account_id = $3 WHERE id = $1', [r.id, now, id])
    for (const g of grants) {
      if (!alive.has(g.brainId)) continue
      await audit(tx, {
        at: now,
        actorId: id,
        credentialId: null,
        action: 'member.join',
        brainId: g.brainId,
        target: id,
        outcome: 'ok',
        detail: `${g.role}, by invitation`,
      })
    }
    // A curator who comes in this way is told to those who were there, as one named by hand.
    const letters: Letter[] = []
    for (const g of grants) {
      const b = alive.get(g.brainId)
      if (!b || g.role !== 'curator') continue
      const by = await tx.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [
        g.by ?? r.invited_by,
      ])
      letters.push(
        ...(await tellCurators(tx, clock, {
          brainId: g.brainId,
          before: [],
          by: id,
          everyone: true,
          subject: `The curators of "${b.slug}" changed`,
          text: `${name} joined "${b.slug}" as curator, invited by ${by?.name ?? 'rsc-brain'}.`,
        })),
      )
    }
    await audit(tx, {
      at: now,
      actorId: id,
      credentialId: null,
      action: 'invitation.accept',
      target: email,
      outcome: 'ok',
      detail: `from ${conn.ip}${lost ? `; not given: ${lost.words}` : ''}`,
    })
    // What the person joined, for the welcome of the web.
    const brains = grants.flatMap((g) => {
      const b = alive.get(g.brainId)
      return b ? [{ slug: b.slug, name: b.name, role: g.role }] : []
    })
    // Signed in with it: the link is spent, so the session cannot fail on its own.
    const s = await mintWebSession(tx, clock, { accountId: id })
    // Who to ask for what its sender could no longer give.
    const admins = lost
      ? await tx.query(
          "SELECT name FROM accounts WHERE is_admin AND status = 'active' AND id <> $1 ORDER BY lower(name) LIMIT 3",
          [id],
        )
      : []
    const notGiven = lost && {
      brains: lost.brains,
      isAdmin: lost.isAdmin,
      canCreateBrains: lost.canCreateBrains,
      ask: admins.map((a) => String(a.name)),
    }
    return { id, email, isAdmin: left.isAdmin, brains, notGiven, session: s.secret, letters }
  })
  // Whoever comes in does not wait for the mails to the curators, nor learns whether they went.
  void afterwards(() => sendAll(db, clock, outbox, out.letters))
  return {
    session: out.session,
    account: { id: out.id, name, email: out.email, isAdmin: out.isAdmin },
    brains: out.brains,
    notGiven: out.notGiven,
  }
}
