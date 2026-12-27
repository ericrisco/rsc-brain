// The administration (spec B4 «Roles y miembros», «Cuentas de servicio», «Avisos por email»): people
// and service accounts, removing and reactivating, the brains of the installation (without their
// content), joining one as a member, the settings and the mail.
import type { Role } from '../auth/can.ts'
import { memberRole } from '../auth/principal.ts'
import { AppError, brainNotFound, conflict, invalid, notFound } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import {
  type Letter,
  type MailSettings,
  mailSettings,
  sealPassword,
  send,
  sendAll,
  storeMail,
} from '../mail/mail.ts'
import { concerns, confirmEmail, createAccount, freeEmail, isConfirmed, isLast } from './accounts.ts'
import { tellAdmins, tellLateOfMail, tellOfAddress, tellOfMail } from './admin-notices.ts'
import { adminTurn, asAdmin } from './admin-turn.ts'
import { addMember } from './brains.ts'
import { type Ctx, ok } from './context.ts'
import { joinAsAdmin } from './curation.ts'
import { adminOnly, EMAIL, emailOf, NOBODYS } from './guards.ts'
import {
  addressOf,
  DEFAULT_RATE_LIMIT,
  factoryUrlOf,
  type Installation,
  installation,
  MAX_RATE_LIMIT,
  MIN_RATE_LIMIT,
} from './installation.ts'
import { standing } from './invitation-gives.ts'
import { INVITATION_LOCK, lockSentInvitations, withdrawFor, withdrawSent } from './invitations.ts'
import { endKeys, type Minted, mintMainKey } from './keys.ts'
import { lockResets } from './login.ts'
import { allCuratorsOf, NOTICE_DAYS, notify } from './notices.ts'

export const MAIN_KEYS_AT_ONCE = 2

export async function listAccounts(ctx: Ctx) {
  adminOnly(ctx)
  const rows = await ctx.db.query(
    `SELECT a.*, (SELECT max(last_used_at) FROM credentials c WHERE c.account_id = a.id) AS last_seen,
            (SELECT count(*)::int FROM credentials c WHERE c.account_id = a.id AND c.kind = 'main' AND c.revoked_at IS NULL) AS main_keys,
            (SELECT count(*)::int FROM memberships m WHERE m.account_id = a.id) AS brains,
            (SELECT coalesce(json_agg(json_build_object('slug', b.slug, 'name', b.name, 'role', m.role) ORDER BY b.slug), '[]')
               FROM memberships m JOIN brains b ON b.id = m.brain_id WHERE m.account_id = a.id) AS roles
       FROM accounts a WHERE a.kind <> 'author' ORDER BY a.kind, lower(a.name)`,
  )
  return rows.map((a) => ({
    id: String(a.id),
    kind: a.kind as 'person' | 'service',
    name: String(a.name),
    email: a.email == null ? null : String(a.email),
    isAdmin: Boolean(a.is_admin),
    canCreateBrains: Boolean(a.can_create_brains),
    canInvite: Boolean(a.can_invite),
    status: a.status === 'active' ? 'active' : 'removed',
    secondFactor: a.totp_secret != null,
    brains: Number(a.brains),
    // Its role in each brain: the administration sees the brains' names, never their content.
    roles: a.roles as Array<{ slug: string; name: string; role: Role }>,
    ...(a.kind === 'service' ? { mainKeys: Number(a.main_keys) } : {}),
    lastSeenAt: a.last_seen == null ? null : (a.last_seen as Date).toISOString(),
    createdAt: (a.created_at as Date).toISOString(),
  }))
}

// Imported authors (spec B7, review of PR32): names on what was imported, never people who sign in. The
// administration sees them apart, with the brains they wrote in and when they came in, and can erase a name.
export const FORMER_AUTHOR = 'Former author'
export async function listAuthors(ctx: Ctx) {
  adminOnly(ctx)
  const rows = await ctx.db.query(
    `SELECT a.id, a.name, a.created_at,
            (SELECT coalesce(json_agg(json_build_object('slug', b.slug, 'name', b.name) ORDER BY b.slug), '[]')
               FROM brains b
              WHERE EXISTS (SELECT 1 FROM entries e WHERE e.brain_id = b.id AND (e.author_id = a.id OR e.on_behalf_id = a.id))
                 OR EXISTS (SELECT 1 FROM sessions s WHERE s.brain_id = b.id AND s.account_id = a.id)
                 OR EXISTS (SELECT 1 FROM proposals p WHERE p.brain_id = b.id AND p.author_id = a.id)
                 OR EXISTS (SELECT 1 FROM wiki_log l WHERE l.brain_id = b.id AND l.actor_id = a.id)
                 OR EXISTS (SELECT 1 FROM page_revisions r JOIN pages g ON g.id = r.page_id
                             WHERE g.brain_id = b.id AND r.author_id = a.id)) AS brains
       FROM accounts a WHERE a.kind = 'author' ORDER BY lower(a.name), a.id`,
  )
  return rows.map((a) => ({
    id: String(a.id),
    name: String(a.name),
    brains: a.brains as Array<{ slug: string; name: string }>,
    importedAt: (a.created_at as Date).toISOString(),
  }))
}

export async function anonymiseAuthor(ctx: Ctx, id: string) {
  adminOnly(ctx)
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const a = await db.one("UPDATE accounts SET name = $2 WHERE id = $1 AND kind = 'author' RETURNING id", [
      id,
      FORMER_AUTHOR,
    ])
    if (!a) throw notFound('author')
    await ok({ ...ctx, db }, 'author.anonymise', null, id)
    return { id, name: FORMER_AUTHOR }
  })
}

// Two administrators demoting each other cannot both pass this: they take turns (adminTurn).
async function otherAdmins(db: Ctx['db'], id: string): Promise<number> {
  const r = await db.one<{ n: number }>(
    "SELECT count(*)::int AS n FROM accounts WHERE is_admin AND status = 'active' AND id <> $1",
    [id],
  )
  return r?.n ?? 0
}

const lastAdmin = () =>
  conflict(
    'last_admin',
    'This is the last administrator of the installation.',
    'Make another person an administrator first.',
  )

export async function updateAccount(
  ctx: Ctx,
  id: string,
  input: { name?: unknown; isAdmin?: unknown; canCreateBrains?: unknown; canInvite?: unknown },
) {
  adminOnly(ctx)
  if (input.name !== undefined)
    throw invalid(
      'Nobody changes the name of another person.',
      'Each one changes their own, in their profile.',
    )
  for (const k of ['isAdmin', 'canCreateBrains', 'canInvite'] as const) {
    if (input[k] !== undefined && typeof input[k] !== 'boolean') {
      throw invalid(`"${k}" is true or false.`, `Fix "${k}".`)
    }
  }
  const { letters, ...out } = await ctx.db.tx(async (db) => {
    await adminTurn(db, ctx.who, input.isAdmin === false)
    if (input.isAdmin === false || input.canInvite === false) await lockSentInvitations(db, id)
    const a = await db.one<Row>("SELECT * FROM accounts WHERE id = $1 AND kind <> 'author' FOR UPDATE", [id])
    if (!a) throw notFound('account')
    if (a.kind === 'service' && input.isAdmin === true) {
      throw invalid('A service account cannot be an administrator.', 'Choose a person.')
    }
    if (a.kind === 'person' && input.canInvite !== undefined) {
      throw invalid(
        '"canInvite" is for service accounts (naming a first curator by email).',
        'For people, the administration invites; curators can be allowed in the settings.',
      )
    }
    if (a.is_admin && input.isAdmin === false && (await otherAdmins(db, id)) === 0) throw lastAdmin()
    const next = {
      isAdmin: input.isAdmin === undefined ? Boolean(a.is_admin) : (input.isAdmin as boolean),
      canCreateBrains:
        input.canCreateBrains === undefined
          ? Boolean(a.can_create_brains)
          : (input.canCreateBrains as boolean),
      canInvite: input.canInvite === undefined ? Boolean(a.can_invite) : (input.canInvite as boolean),
    }
    await db.query(
      `UPDATE accounts SET is_admin = $2, can_create_brains = $3, can_invite = $4,
              admin_until = CASE WHEN is_admin AND NOT $2 THEN $5 ELSE admin_until END WHERE id = $1`,
      [id, next.isAdmin, next.canCreateBrains, next.canInvite, ctx.clock()],
    )
    if (a.is_admin && !next.isAdmin) await endResetsMadeBy(db, id, ctx.clock())
    await ok(
      { ...ctx, db },
      'account.update',
      null,
      id,
      `admin ${next.isAdmin}, create brains ${next.canCreateBrains}, invite ${next.canInvite}`,
    )
    // What they sent as an administrator, or as a service that could invite, does not outlive it.
    const less = (a.is_admin && !next.isAdmin) || (a.can_invite && !next.canInvite)
    const invitationsWithdrawn = less ? await withdrawSent({ ...ctx, db }, id) : 0
    let letters: Letter[] = []
    if (Boolean(a.is_admin) !== next.isAdmin) {
      const by = ctx.who.name
      const self = id === ctx.who.accountId
      ;({ letters } = await tellAdmins(db, ctx.clock, {
        by: [ctx.who.accountId],
        about: id,
        others: next.isAdmin
          ? `${by} made ${a.name} an administrator.`
          : self
            ? `${by} gave up being an administrator.`
            : `${by} took ${a.name}'s administrator rights away.`,
        them: next.isAdmin
          ? `${by} made you an administrator.`
          : `${by} took your administrator rights away.`,
      }))
      if (next.isAdmin && a.status === 'active') await tellLateOfMail(db, ctx.clock, id)
    }
    return { id, ...next, invitationsWithdrawn, letters }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, letters)
  return out
}

// An email a person put on themselves (accounts.ts): an administrator says that it is theirs, or takes it from them so that
// whoever it belongs to can have it. Nobody writes an email for another: what they are left with is the one they had.
// `email`: the one on screen. If it is another by now, nothing is done.
async function onOwnEmail(
  ctx: Ctx,
  id: string,
  email: unknown,
  work: (
    db: Db,
    a: { name: string; email: string; confirmed: boolean },
  ) => Promise<{ email: string; letters?: Letter[] }>,
) {
  adminOnly(ctx)
  const seen = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!seen) throw invalid('"email" is the one you see on that person.', 'Send the email you read.')
  if (seen.endsWith(NOBODYS))
    throw invalid(
      'That email is nobody’s: rsc-brain gave it to sign in with.',
      'They change it in their profile.',
    )
  const moved = () =>
    conflict('email_changed', 'The email of that person changed meanwhile.', 'Look at it again, then decide.')
  const out = await ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const read = () =>
      db.one<{ name: string; email: string; back: string | null; confirmed: boolean }>(
        `SELECT name, email, confirmed_email AS back, ${isConfirmed()} AS confirmed FROM accounts
          WHERE id = $1 AND kind = 'person'`,
        [id],
      )
    const before = await read()
    if (!before) throw notFound('account')
    if (before.email !== seen) throw moved()
    // The turns of the emails, then the account: the order of whoever changes their own (login.ts). The one they may go
    // back to as well, or somebody could take it at that instant.
    for (const e of [...new Set([seen, before.back ?? seen])].sort()) await db.query(INVITATION_LOCK, [e])
    await lockResets(db, id)
    // With whoever else it was of, in the order of everyone who takes several (invitations.ts, accepted).
    await db.query(`SELECT 1 FROM accounts WHERE id = $1 OR ${concerns('$2')} ORDER BY id FOR UPDATE`, [
      id,
      seen,
    ])
    const now = await read()
    if (now?.email !== seen || now.back !== before.back) throw moved()
    return work(db, now)
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, out.letters ?? [])
  return { id, email: out.email }
}

export async function confirmPersonEmail(ctx: Ctx, id: string, email: unknown) {
  adminOnly(ctx)
  // Theirs counts already, because they administer. Written down, it would go on counting after.
  if (id === ctx.who.accountId)
    throw invalid('You cannot confirm your own email.', 'Ask another administrator.')
  const out = await onOwnEmail(ctx, id, email, async (db, a) => {
    await confirmEmail(db, id, a.email)
    await ok({ ...ctx, db }, 'auth.email_confirm', null, id, `${a.email}, by the administration`)
    return { email: a.email }
  })
  return { ...out, emailConfirmed: true }
}

export async function freePersonEmail(ctx: Ctx, id: string, email: unknown) {
  let confirmed = false
  const out = await onOwnEmail(ctx, id, email, async (db, a) => {
    if (a.confirmed)
      throw conflict(
        'email_confirmed',
        'That email is confirmed as theirs, so it is not taken from them.',
        'If they must not come in with it, deactivate them.',
      )
    const back = await freeEmail(db, id, ctx.clock())
    confirmed = !back.endsWith(NOBODYS)
    await ok({ ...ctx, db }, 'auth.email_free', null, id, `${a.email} -> ${back}`)
    return {
      email: back,
      letters: await notify(db, ctx.clock, [id], {
        kind: 'account.email',
        brainId: null,
        subject: 'You sign in to rsc-brain with another email now',
        text: `${ctx.who.name} took the email ${a.email.slice(0, 160)} off your account, because nobody had confirmed it is yours. You sign in with ${back.slice(0, 160)} now, with the same password. You can change it in your profile.`,
        evenAway: true,
      }),
    }
  })
  return { ...out, emailConfirmed: confirmed }
}

// One that was taken off them is theirs to use after all: they put it on again themselves, as any other.
export async function allowPersonEmail(ctx: Ctx, id: string, email: unknown) {
  adminOnly(ctx)
  const seen = typeof email === 'string' ? email.trim().toLowerCase() : ''
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const a = await db.one<{ email: string; confirmed: boolean }>(
      `UPDATE accounts SET emails_off = array_remove(emails_off, $2)
        WHERE id = $1 AND kind = 'person' AND $2 = ANY(emails_off) RETURNING email, ${isConfirmed()} AS confirmed`,
      [id, seen],
    )
    if (!a) {
      if (!(await db.one("SELECT 1 FROM accounts WHERE id = $1 AND kind = 'person'", [id])))
        throw notFound('account')
      throw conflict(
        'email_changed',
        'That email is not one that was taken off them.',
        'Look at that person again, then decide.',
      )
    }
    await ok({ ...ctx, db }, 'auth.email_allow', null, id, seen)
    return { id, email: a.email, emailConfirmed: a.confirmed }
  })
}

// The links for a new password they made for others and nobody used yet: whoever has one opens that account, so none
// outlives their being an administrator (login.ts asks it again when one is used).
const endResetsMadeBy = (db: Db, id: string, now: Date) =>
  db.query('UPDATE password_resets SET used_at = $2 WHERE created_by = $1 AND used_at IS NULL', [id, now])

// Removing a person or a service account closes its sessions and revokes its tokens, connections and
// keys at once (and the short keys its main keys minted). What it wrote stays, signed with its name and
// «former member». Brains it was the last curator of are named, so the administration names another.
export async function removeAccount(ctx: Ctx, id: string) {
  adminOnly(ctx)
  if (id === ctx.who.accountId) {
    throw invalid('You cannot remove your own account.', 'Ask another administrator.')
  }
  const { letters, ...out } = await ctx.db.tx(async (db) => {
    await adminTurn(db, ctx.who, true)
    // The email somebody else confirmed as theirs: what waits for it ends with this. One they put on themselves may be of
    // another person, who goes on being invited; an administrator's own too (toCheck, staysOpen).
    const theirs = async () => {
      const e = await db.one<{ email: string | null }>(
        'SELECT confirmed_email AS email FROM accounts WHERE id = $1',
        [id],
      )
      return e?.email ? [e.email] : []
    }
    const emails = await theirs()
    await lockSentInvitations(db, id, emails)
    // The brains it curates are locked like a member change locks them, so a curator leaving at the
    // same moment is seen, and a brain left without a curator is reported. And those that wait for them.
    await db.query(
      `SELECT b.id FROM brains b WHERE b.pending_curator_email = ANY($2) OR b.id IN (
         SELECT brain_id FROM memberships WHERE account_id = $1 AND role = 'curator') ORDER BY b.id FOR UPDATE`,
      [id, emails],
    )
    // Its row, not its id: a connection of its being refreshed may still make its key, which names the account, and is then
    // ended here with the rest. Waiting for each other, one of the two would fail.
    const a = await db.one<Row>(
      "SELECT * FROM accounts WHERE id = $1 AND kind <> 'author' FOR NO KEY UPDATE",
      [id],
    )
    if (!a) throw notFound('account')
    if (a.status === 'removed') {
      return {
        removed: true,
        keysRevoked: 0,
        brainsWithoutCurator: [],
        invitationsWithdrawn: 0,
        letters: [] as Letter[],
      }
    }
    if (a.is_admin && (await otherAdmins(db, id)) === 0) throw lastAdmin()
    // Another email since, whose turn is not held.
    if ((await theirs()).join(' ') !== emails.join(' '))
      throw conflict(
        'email_changed',
        'The email of that person changed meanwhile.',
        'Look at it again, then decide.',
      )
    const now = ctx.clock()
    await db.query("UPDATE accounts SET status = 'removed', removed_at = $2 WHERE id = $1", [id, now])
    const keys = await endKeys(db, id, now)
    await endResetsMadeBy(db, id, now)
    const orphan = await db.query(
      `SELECT b.slug FROM brains b JOIN memberships m ON m.brain_id = b.id AND m.account_id = $1 AND m.role = 'curator'
        WHERE NOT EXISTS (SELECT 1 FROM memberships o JOIN accounts x ON x.id = o.account_id
                           WHERE o.brain_id = b.id AND o.role = 'curator' AND x.status = 'active')
        ORDER BY b.slug`,
      [id],
    )
    await ok({ ...ctx, db }, 'account.remove', null, id, `${keys} key(s) revoked`)
    return {
      removed: true,
      keysRevoked: keys,
      brainsWithoutCurator: orphan.map((r) => String(r.slug)),
      invitationsWithdrawn:
        (await withdrawFor({ ...ctx, db }, String(a.name), emails)) +
        (await withdrawSent({ ...ctx, db }, id)),
      letters: [
        ...(await tellOfCurator(ctx, db, id, 'deactivated')),
        ...(a.is_admin ? await tellOfAdmin(ctx, db, a, 'deactivated') : []),
      ],
    }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, letters)
  return out
}

// Deactivating an administrator, or bringing one back.
const tellOfAdmin = async (ctx: Ctx, db: Db, a: Row, did: 'deactivated' | 'reactivated') =>
  (
    await tellAdmins(db, ctx.clock, {
      by: [ctx.who.accountId],
      about: String(a.id),
      others: `${ctx.who.name} ${did} ${a.name}, an administrator.`,
      them: `${ctx.who.name} ${did} your account, which has administrator rights.`,
    })
  ).letters

// Deactivating a curator, or bringing one back, changes who curates each of their brains: told to the other curators of
// each, in one notice a person however many brains they share.
async function tellOfCurator(
  ctx: Ctx,
  db: Db,
  id: string,
  did: 'deactivated' | 'reactivated',
): Promise<Letter[]> {
  const a = await db.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [id])
  const brains = await db.query<{ id: string; slug: string }>(
    `SELECT b.id, b.slug FROM brains b JOIN memberships m ON m.brain_id = b.id
      WHERE m.account_id = $1 AND m.role = 'curator' ORDER BY b.slug`,
    [id],
  )
  const shared = new Map<string, Array<{ id: string; slug: string }>>()
  for (const b of brains)
    for (const c of await allCuratorsOf(db, b.id))
      if (c !== id && c !== ctx.who.accountId) shared.set(c, [...(shared.get(c) ?? []), b])
  const letters: Letter[] = []
  for (const [to, bs] of shared)
    letters.push(
      ...(await notify(db, ctx.clock, [to], {
        kind: 'curators.changed',
        brainId: bs.length === 1 ? String(bs[0]?.id) : null,
        subject: 'A curator of a brain of yours changed',
        text: `The administration (${ctx.who.name}) ${did} ${a?.name}, curator of ${bs.map((b) => b.slug).join(', ')}.`,
        evenAway: true,
      })),
    )
  return letters
}

// Reactivating gives the account back its memberships; its old keys stay revoked, also one that was being made while the
// account was removed and that the removal could not see.
export async function restoreAccount(ctx: Ctx, id: string) {
  adminOnly(ctx)
  const letters = await ctx.db.tx(async (db) => {
    await adminTurn(db, ctx.who)
    const a = await db.one<Row>(
      "SELECT id, name, status, is_admin FROM accounts WHERE id = $1 AND kind <> 'author' FOR NO KEY UPDATE",
      [id],
    )
    if (!a) throw notFound('account')
    if (a.status === 'removed') await endKeys(db, id, ctx.clock())
    // The time they were away, for what they were told meanwhile (notices.ts). Gone again before a month here passed, it is
    // one: from the first time they left.
    await db.query(
      `UPDATE accounts SET status = 'active', removed_at = NULL,
              away_from = CASE WHEN removed_at IS NULL OR away_until > removed_at - make_interval(hours => $2)
                               THEN away_from ELSE removed_at END,
              away_until = CASE WHEN removed_at IS NULL THEN away_until ELSE $3 END WHERE id = $1`,
      [id, NOTICE_DAYS * 24, ctx.clock()],
    )
    await ok({ ...ctx, db }, 'account.restore', null, id)
    if (a.status !== 'removed') return []
    const told = await tellOfCurator(ctx, db, id, 'reactivated')
    if (!a.is_admin) return told
    await tellLateOfMail(db, ctx.clock, id)
    return [...told, ...(await tellOfAdmin(ctx, db, a, 'reactivated'))]
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, letters)
  return { restored: true }
}

// The brains of the installation, as the administration manages them: names, status, curators and a
// pending curator. Never their content.
export async function adminBrains(ctx: Ctx) {
  adminOnly(ctx)
  const rows = await ctx.db.query(
    `SELECT b.id, b.slug, b.name, b.status, b.pending_curator_email,
            (SELECT count(*)::int FROM memberships m WHERE m.brain_id = b.id) AS members,
            (SELECT coalesce(json_agg(json_build_object('id', a.id, 'name', a.name) ORDER BY a.name), '[]')
               FROM memberships m JOIN accounts a ON a.id = m.account_id
              WHERE m.brain_id = b.id AND m.role = 'curator' AND a.status = 'active') AS curators,
            (SELECT i.id FROM invitations i WHERE i.email = b.pending_curator_email AND i.used_at IS NULL AND i.revoked_at IS NULL
              LIMIT 1) AS invitation_id
       FROM brains b ORDER BY b.slug`,
  )
  const out = []
  for (const b of rows) {
    out.push({
      slug: String(b.slug),
      name: String(b.name),
      status: String(b.status),
      members: Number(b.members),
      curators: b.curators as Array<{ id: string; name: string }>,
      pendingCurator:
        b.pending_curator_email == null
          ? null
          : {
              email: String(b.pending_curator_email),
              invitationId: b.invitation_id == null ? null : String(b.invitation_id),
            },
      youAreMember: (await memberRole(ctx.db, String(b.id), ctx.who.accountId)) !== null,
    })
  }
  return out
}

// The administration joins a brain as a reader, to read it; the audit and the brain's curators see it.
export async function joinBrain(ctx: Ctx, slug: string) {
  adminOnly(ctx)
  const b = await ctx.db.one<{ id: string }>('SELECT id FROM brains WHERE slug = $1', [slug])
  if (!b) throw brainNotFound()
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const joined = await joinAsAdmin({ ...ctx, db }, b.id, 'joined from the administration')
    return { joined, role: (await memberRole(db, b.id, ctx.who.accountId)) as Role }
  })
}

// The settings of the installation, as the administration reads and saves them: each field compared on
// save with the value it was read at (per-field compare-and-set), like a brain's settings.
const INSTALLATION_FIELDS = ['name', 'publicUrl', 'curatorsInvite', 'rateLimit', 'factoryUrl'] as const
type InstallationField = (typeof INSTALLATION_FIELDS)[number]

function settingsView(i: Installation) {
  return {
    name: i.name,
    publicUrl: i.publicUrl,
    curatorsInvite: i.curatorsInvite,
    rateLimit: i.rateLimit,
    rateLimitDefault: DEFAULT_RATE_LIMIT,
    rateLimitMin: MIN_RATE_LIMIT,
    rateLimitMax: MAX_RATE_LIMIT,
    factoryUrl: i.factoryUrl,
  }
}

export async function getSettings(ctx: Ctx) {
  adminOnly(ctx)
  return settingsView(await installation(ctx.db))
}

// What every field was when the person read it: a plain object of known fields, or nothing.
export function baseOf<K extends string>(
  v: unknown,
  fields: readonly K[],
): Partial<Record<K, unknown>> | undefined {
  if (v === undefined) return undefined
  if (
    v === null ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !(fields as readonly string[]).includes(k))
  ) {
    throw invalid(
      `"base" holds what each field was when you read it: ${fields.join(', ')}.`,
      'Send the values you read, or leave "base" out.',
    )
  }
  return v as Partial<Record<K, unknown>>
}

const settingsChanged = (moved: string[], current: unknown) => {
  const e = conflict(
    'settings_changed',
    `Someone changed ${moved.join(', ')} since you read ${moved.length === 1 ? 'it' : 'them'}.`,
    'Read the current values in "current", then save your change again on top of them.',
  )
  e.current = current
  return e
}

// rateLimit: the requests per minute each key may make (spec B5). factoryUrl: where runs of RSC Factory
// open (plan G4). publicUrl: the address people open, in every link; nothing calls it to see whether it answers. `base`: what each field was when read; a field someone changed since refuses the whole
// save (409 with the values now); only a base, nothing to change, asks whether it is still so.
export async function updateSettings(
  ctx: Ctx,
  input: {
    base?: unknown
    name?: unknown
    publicUrl?: unknown
    curatorsInvite?: unknown
    rateLimit?: unknown
    factoryUrl?: unknown
  },
) {
  adminOnly(ctx)
  const base = baseOf(input.base, INSTALLATION_FIELDS)
  if (input.curatorsInvite !== undefined && typeof input.curatorsInvite !== 'boolean') {
    throw invalid('"curatorsInvite" is true or false.', 'Fix "curatorsInvite".')
  }
  const limit = input.rateLimit
  if (
    limit !== undefined &&
    (typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < MIN_RATE_LIMIT ||
      limit > MAX_RATE_LIMIT)
  ) {
    throw invalid(
      `"rateLimit" is the requests per minute of each key: a whole number from ${MIN_RATE_LIMIT} to ${MAX_RATE_LIMIT}.`,
      `Fix "rateLimit" (the default is ${DEFAULT_RATE_LIMIT}).`,
    )
  }
  let name: string | undefined
  if (input.name !== undefined) {
    name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 80)
      throw invalid('The installation name has 1 to 80 characters.', 'Shorten it.')
  }
  const factoryUrl = input.factoryUrl === undefined ? undefined : factoryUrlOf(input.factoryUrl)
  // The one there is, sent back with the rest of the settings, is no change: it may have a path, from a version that took it.
  const publicUrl =
    input.publicUrl === undefined || input.publicUrl === (await installation(ctx.db)).publicUrl
      ? undefined
      : addressOf(input.publicUrl)
  const { letters, ...out } = await ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    // Saves of the installation's settings take turns, so two on the same value cannot both pass.
    await db.query('SELECT 1 FROM installation WHERE id = 1 FOR UPDATE')
    const now = await installation(db)
    if (base) {
      const moved = (Object.keys(base) as InstallationField[]).filter((f) => now[f] !== base[f])
      if (moved.length) throw settingsChanged(moved, settingsView(now))
    }
    const next: Partial<Record<InstallationField, unknown>> = {}
    if (name !== undefined && name !== now.name) next.name = name
    if (publicUrl !== undefined && publicUrl !== now.publicUrl) next.publicUrl = publicUrl
    if (input.curatorsInvite !== undefined && input.curatorsInvite !== now.curatorsInvite)
      next.curatorsInvite = input.curatorsInvite
    if (limit !== undefined && limit !== now.rateLimit) next.rateLimit = limit
    if (factoryUrl !== undefined && factoryUrl !== now.factoryUrl) next.factoryUrl = factoryUrl
    const changed = Object.keys(next) as InstallationField[]
    if (changed.length === 0)
      return { ...settingsView(now), ...(base ? { unchanged: true as const } : {}), letters: [] as Letter[] }
    const column = {
      name: 'name',
      publicUrl: 'public_url',
      curatorsInvite: 'curators_invite',
      rateLimit: 'rate_limit',
      factoryUrl: 'factory_url',
    }
    await db.query(
      `UPDATE installation SET ${changed.map((f, i) => `${column[f]} = $${i + 1}`).join(', ')} WHERE id = 1`,
      changed.map((f) => next[f]),
    )
    await ok({ ...ctx, db }, 'settings.update', null, 'installation', JSON.stringify(next).slice(0, 300))
    const letters =
      next.publicUrl === undefined
        ? []
        : await tellOfAddress(db, ctx.clock, ctx.who, now.publicUrl, String(next.publicUrl))
    return { ...settingsView(await installation(db)), letters }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, letters)
  return out
}

// Service accounts: a name, brains with at most the contributor role, whether it may create brains and
// name a first curator by email. Its main key is shown once.
export async function createService(
  ctx: Ctx,
  input: { name: unknown; canCreateBrains?: unknown; canInvite?: unknown; brains?: unknown },
): Promise<{ id: string; key: Minted }> {
  adminOnly(ctx)
  const name = typeof input.name === 'string' ? input.name : ''
  const brains = Array.isArray(input.brains) ? input.brains : input.brains == null ? [] : null
  if (!brains || brains.length > 100)
    throw invalid('"brains" is a list of {"slug", "role"}.', 'Fix the list.')
  const made = await ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const id = await createAccount(db, ctx.clock, {
      kind: 'service',
      name,
      canCreateBrains: input.canCreateBrains === true,
      canInvite: input.canInvite === true,
    })
    const added: Array<{ brainId: string; slug: string; role: Role }> = []
    for (const g of brains) {
      const slug = (g as { slug?: unknown })?.slug
      const role = (g as { role?: unknown })?.role
      if (typeof slug !== 'string' || (role !== 'contributor' && role !== 'reader')) {
        throw invalid(
          'A service account joins a brain as contributor or reader, never curator.',
          'Give each brain a "slug" and a "role" of contributor or reader.',
        )
      }
      const b = await db.one<{ id: string }>('SELECT id FROM brains WHERE slug = $1', [slug])
      if (!b) throw brainNotFound()
      added.push({ brainId: b.id, slug, role })
    }
    // A brain takes a member in the order of the ids, as whoever takes several of them.
    added.sort((x, y) => (x.brainId < y.brainId ? -1 : 1))
    for (const b of added) {
      await addMember(db, b.brainId, id, b.role, ctx.clock())
      await ok({ ...ctx, db }, 'member.add', b.brainId, id, `none -> ${b.role}, by the administration`)
    }
    const key = await mintMainKey(db, ctx.clock, { accountId: id, name: 'main' })
    await ok({ ...ctx, db }, 'service.create', null, id, name.trim())
    await ok({ ...ctx, db }, 'key.main.create', null, key.id, id)
    const letters: Letter[] = []
    for (const a of added) {
      letters.push(
        ...(await notify(db, ctx.clock, await allCuratorsOf(db, a.brainId), {
          kind: 'service.added',
          evenAway: true,
          brainId: a.brainId,
          subject: `A service account joined "${a.slug}"`,
          text: `The administration (${ctx.who.name}) added the service account "${name.trim()}" to "${a.slug}" as ${a.role}.`,
        })),
      )
    }
    return { id, key, letters }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, made.letters)
  return { id: made.id, key: made.key }
}

// A second main key, to rotate without a cut: make the new one, move the program to it, revoke the old.
export async function newMainKey(ctx: Ctx, serviceId: string, name: unknown): Promise<Minted> {
  adminOnly(ctx)
  const n = typeof name === 'string' && name.trim() ? name.trim() : 'main'
  if (n.length > 80) throw invalid('A key name has at most 80 characters.', 'Shorten it.')
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const a = await db.one<Row>("SELECT * FROM accounts WHERE id = $1 AND kind = 'service' FOR UPDATE", [
      serviceId,
    ])
    if (!a) throw notFound('service account')
    if (a.status !== 'active') throw invalid('This service account is deactivated.', 'Reactivate it first.')
    const open = await db.one<{ n: number }>(
      "SELECT count(*)::int AS n FROM credentials WHERE account_id = $1 AND kind = 'main' AND revoked_at IS NULL",
      [serviceId],
    )
    if ((open?.n ?? 0) >= MAIN_KEYS_AT_ONCE) {
      throw conflict(
        'too_many_main_keys',
        `A service account has at most ${MAIN_KEYS_AT_ONCE} main keys at once.`,
        'Revoke the old key once the program uses the new one, then make another.',
      )
    }
    const key = await mintMainKey(db, ctx.clock, { accountId: serviceId, name: n })
    await ok({ ...ctx, db }, 'key.main.create', null, key.id, serviceId)
    return key
  })
}

// The keys of an account, as the administration sees them: never the secret, its last 4 characters.
export async function accountKeys(ctx: Ctx, accountId: string) {
  adminOnly(ctx)
  const a = await ctx.db.one("SELECT id FROM accounts WHERE id = $1 AND kind <> 'author'", [accountId])
  if (!a) throw notFound('account')
  const rows = await ctx.db.query(
    `SELECT c.*, (SELECT count(*)::int FROM credentials s WHERE s.parent_id = c.id AND s.revoked_at IS NULL AND s.expires_at > $2) AS live_short,
            (SELECT coalesce(array_agg(x.ref ORDER BY x.ref), '{}') FROM (
               SELECT DISTINCT s.ref FROM credentials s
                WHERE s.parent_id = c.id AND s.revoked_at IS NULL AND s.expires_at > $2 AND s.ref IS NOT NULL
                ORDER BY s.ref LIMIT 20) x) AS live_refs,
            (SELECT coalesce(array_agg(b.slug ORDER BY b.slug), '{}') FROM brains b WHERE b.id = ANY(c.brain_ids)) AS reaches
       FROM credentials c WHERE c.account_id = $1 AND c.kind IN ('token', 'main')
      ORDER BY c.created_at DESC LIMIT 200`,
    [accountId, ctx.clock()],
  )
  // What each reaches: every brain of its account, or only these (always with the role the account has there).
  return rows.map((k) => {
    const all = k.kind === 'main' || Boolean(k.all_brains)
    return { ...keyView(k, ctx.clock()), allBrains: all, brains: all ? [] : (k.reaches as string[]) }
  })
}

export function keyView(k: Row, now: Date) {
  const ended =
    k.revoked_at != null
      ? 'revoked'
      : k.expires_at != null && (k.expires_at as Date).getTime() <= now.getTime()
        ? 'expired'
        : null
  return {
    id: String(k.id),
    kind: String(k.kind),
    name: String(k.name),
    last4: String(k.last4),
    perm: String(k.perm),
    createdAt: (k.created_at as Date).toISOString(),
    expiresAt: k.expires_at == null ? null : (k.expires_at as Date).toISOString(),
    lastUsedAt: k.last_used_at == null ? null : (k.last_used_at as Date).toISOString(),
    lastClient: k.last_client == null ? null : String(k.last_client),
    status: ended ?? 'active',
    // The references its live short keys carry (stored redacted), so the administration sees what runs.
    ...(k.kind === 'main'
      ? { liveShortKeys: Number(k.live_short ?? 0), liveShortRefs: (k.live_refs as string[] | null) ?? [] }
      : {}),
  }
}

// Mail: the account that sends. The password is sealed with the installation secret and never shown, not even
// in part: the administration sees whether one is set. A version number, raised at each new password, lets a
// save see that someone set another one meanwhile (whatever its characters).
const MAIL_FIELDS = [
  'configured',
  'host',
  'port',
  'secure',
  'user',
  'fromName',
  'fromAddress',
  'hasPassword',
  'passwordVersion',
] as const
type MailField = (typeof MAIL_FIELDS)[number]

// What the mail form shows, as a save compares it (the password by whether it is set and its version).
function mailBase(s: MailSettings | null, version: number): Record<MailField, unknown> {
  return {
    configured: s !== null,
    host: s?.host ?? null,
    port: s?.port ?? null,
    secure: s?.secure ?? null,
    user: s?.user ?? null,
    fromName: s?.from.name ?? null,
    fromAddress: s?.from.address ?? null,
    hasPassword: Boolean(s?.password),
    passwordVersion: version,
  }
}

// The password version lives in its own column: removing the mail settings never takes it back, so a save
// based on what was read before a remove and a new password is still seen as stale.
async function passwordVersion(db: Ctx['db']): Promise<number> {
  const r = await db.one<{ v: number }>('SELECT mail_password_version AS v FROM installation WHERE id = 1')
  return Number(r?.v ?? 0)
}

const MAIL_FAILURES = 20

async function mailView(db: Ctx['db']) {
  const s = await mailSettings(db)
  const version = await passwordVersion(db)
  const row = (l: Row) => ({
    at: (l.at as Date).toISOString(),
    to: String(l.to_addr),
    kind: String(l.kind),
    status: String(l.status),
    error: String(l.error) || null,
  })
  const log = await db.query(
    'SELECT at, to_addr, kind, status, error FROM mail_log ORDER BY at DESC, id DESC LIMIT 50',
  )
  // Mail that did not go (failed, or skipped while mail was not set up), however many went since.
  const failures = await db.query(
    `SELECT at, to_addr, kind, status, error FROM mail_log WHERE status <> 'sent'
      ORDER BY at DESC, id DESC LIMIT ${MAIL_FAILURES}`,
  )
  const base = mailBase(s, version)
  return {
    configured: s !== null,
    settings: s
      ? {
          host: s.host,
          port: s.port,
          secure: s.secure,
          user: s.user,
          hasPassword: base.hasPassword as boolean,
          from: s.from,
        }
      : null,
    base,
    recent: log.map(row),
    failures: failures.map(row),
  }
}

export async function getMail(ctx: Ctx) {
  adminOnly(ctx)
  return mailView(ctx.db)
}

export async function setMail(
  ctx: Ctx,
  input: {
    base?: unknown
    host?: unknown
    port?: unknown
    secure?: unknown
    user?: unknown
    password?: unknown
    fromName?: unknown
    fromAddress?: unknown
  },
) {
  adminOnly(ctx)
  const base = baseOf(input.base, MAIL_FIELDS)
  const host = typeof input.host === 'string' ? input.host.trim() : ''
  if (!host || host.length > 253 || /[\s/]/.test(host)) {
    throw invalid('"host" is the name of the mail server.', 'Such as smtp.example.com.')
  }
  const port = input.port ?? 587
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw invalid('"port" is a number from 1 to 65535.', 'Usually 587, or 465 with "secure".')
  }
  if (input.secure !== undefined && typeof input.secure !== 'boolean') {
    throw invalid('"secure" is true or false.', 'True for port 465.')
  }
  const user = input.user == null || input.user === '' ? null : input.user
  if (user !== null && (typeof user !== 'string' || user.length > 320)) {
    throw invalid('"user" is the account name on the mail server.', 'Fix "user".')
  }
  const fromAddress = emailOf(input.fromAddress)
  if (!fromAddress)
    throw invalid('"fromAddress" is the email mail is sent from.', 'Such as brain@example.com.')
  const fromName = typeof input.fromName === 'string' ? input.fromName.trim().slice(0, 80) : ''
  if (
    input.password !== undefined &&
    input.password !== null &&
    (typeof input.password !== 'string' || input.password.length > 500)
  ) {
    throw invalid('"password" is text.', 'Fix "password".')
  }
  // Sealed before the transaction: a missing installation secret refuses before anything is read.
  const typed = typeof input.password === 'string' && input.password !== '' ? input.password : null
  const sealed = typed ? sealPassword(ctx.mail?.secret, typed) : null
  const { view, letters, via } = await ctx.db.tx(async (db): Promise<MailChange> => {
    await adminTurn(db, ctx.who)
    // Saves of the mail settings take turns, so two on the same base cannot both pass.
    await db.query('SELECT 1 FROM installation WHERE id = 1 FOR UPDATE')
    const before = await mailSettings(db)
    const version = await passwordVersion(db)
    const was = mailBase(before, version)
    if (base) {
      const moved = (Object.keys(base) as MailField[]).filter((f) => was[f] !== base[f])
      if (moved.length) throw settingsChanged(moved, await mailView(db))
    }
    // Removing a password that is not there is no change.
    const keep = input.password === undefined || (!typed && !before?.password)
    // The password set belongs to a server, port and account: sending it to another needs it typed again.
    if (
      keep &&
      before?.password &&
      (before.host !== host || before.port !== port || (before.user ?? null) !== (user as string | null))
    ) {
      throw invalid(
        'The mail password belongs to the server, port and user it was set for.',
        'Type the password again for the new server (or remove it, if the new one needs none).',
      )
    }

    const s: MailSettings = {
      host,
      port,
      secure: input.secure === true,
      user: user as string | null,
      password: keep ? (before?.password ?? null) : sealed,

      // Empty: the name of the installation when sending, so a rename applies.
      from: { name: fromName, address: fromAddress },
    }
    const same = before !== null && keep && JSON.stringify(mailBase(s, version)) === JSON.stringify(was)
    if (same) return { view: { ...(await mailView(db)), ...(base ? { unchanged: true as const } : {}) } }
    await storeMail(db, s)
    if (
      !before ||
      before.host !== s.host ||
      before.port !== s.port ||
      (before.user ?? null) !== (s.user ?? null)
    )
      await serverChanged(ctx, db)
    if (!keep)
      await db.query('UPDATE installation SET mail_password_version = $1 WHERE id = 1', [version + 1])
    const pw = keep ? '' : sealed ? '; password set' : '; password removed'
    await ok({ ...ctx, db }, 'settings.mail', null, 'mail', `${host}:${port} from ${fromAddress}${pw}`)
    const letters = await tellOfMail(db, ctx.clock, { id: ctx.who.accountId, name: ctx.who.name }, host)
    return { letters, via: before, view: await mailView(db) }
  })
  sendVia(ctx, letters, via)
  return view
}

type MailChange = {
  view: Awaited<ReturnType<typeof mailView>> & { unchanged?: true }
  letters?: Letter[]
  via?: MailSettings | null
}

// Who has the mail go through where it goes, and since when: not whoever saved another of its fields.
const serverChanged = (ctx: Ctx, db: Db) =>
  db.query('UPDATE installation SET mail_server_by = $1, mail_server_at = $2 WHERE id = 1', [
    ctx.who.accountId,
    ctx.clock(),
  ])

// Once a change is saved, it is told by the server there was, which whoever changed it may not run. The answer waits for
// no mail.
function sendVia(ctx: Ctx, letters: Letter[] = [], via: MailSettings | null = null): void {
  if (via) void sendAll(ctx.db, ctx.clock, ctx.mail, letters, via).catch(() => {})
}

export async function deleteMail(ctx: Ctx) {
  adminOnly(ctx)
  const { view, letters, via } = await ctx.db.tx(async (db): Promise<MailChange> => {
    await adminTurn(db, ctx.who)
    await db.query('SELECT 1 FROM installation WHERE id = 1 FOR UPDATE')
    const before = await mailSettings(db)
    if (!before) return { view: await mailView(db) }
    await storeMail(db, null)
    await serverChanged(ctx, db)
    await ok({ ...ctx, db }, 'settings.mail', null, 'mail', 'removed')
    const letters = await tellOfMail(db, ctx.clock, { id: ctx.who.accountId, name: ctx.who.name }, null)
    return { letters, via: before, view: await mailView(db) }
  })
  sendVia(ctx, letters, via)
  return view
}

// What another administrator should look at when this person stops being one: whether they were the last to change the
// server the mail goes through, and the services that work with a key they made (whoever makes a key sees it). And, of anybody,
// the open invitation for an email they put on themselves, which outlives them (removeAccount). Nothing is changed.
export async function toCheck(ctx: Ctx, id: string) {
  adminOnly(ctx)
  if (!(await ctx.db.one("SELECT 1 FROM accounts WHERE id = $1 AND kind <> 'author'", [id])))
    throw notFound('account')
  const last = await ctx.db.one<{ by: string | null; at: Date | null }>(
    'SELECT mail_server_by AS by, mail_server_at AS at FROM installation WHERE id = 1',
  )
  const services = await ctx.db.query<{ id: string; name: string }>(
    `SELECT s.id, s.name FROM accounts s
      WHERE s.kind = 'service' AND s.status = 'active' AND EXISTS (
        SELECT 1 FROM credentials c JOIN audit a ON a.actor_id = $1 AND a.outcome = 'ok' AND (
                 (a.action = 'key.main.create' AND a.target = c.id)
                 -- rsc-factory connected again with their password: it ended the keys there were and made one.
              OR (a.action = 'installation.companion.reconnect' AND a.target = c.account_id
                  AND c.created_at BETWEEN a.at - interval '5 seconds' AND a.at + interval '5 seconds'))
         WHERE c.account_id = s.id AND c.kind = 'main' AND c.revoked_at IS NULL)
      ORDER BY lower(s.name), s.id`,
    [id],
  )
  const open = await ctx.db.one<Row>(
    `SELECT * FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > $2
        AND email = (SELECT email FROM accounts WHERE id = $1 AND NOT ${isLast}) LIMIT 1`,
    [id, ctx.clock()],
  )
  // Without them: what only they gave goes with them (withdrawSent), and a link in their hands opens nothing after.
  const after = open && (await standing(ctx.db, open, id))
  return {
    staysOpen:
      open && after?.valid && after.linked ? { id: String(open.id), email: String(open.email) } : null,
    mail:
      last?.at && last.by === id
        ? { at: last.at.toISOString(), host: (await mailSettings(ctx.db))?.host ?? null }
        : null,
    services: services.map((s) => ({ id: s.id, name: s.name })),
  }
}

// A test mail to the administrator who asks, to check the settings.
export async function testMail(ctx: Ctx, to?: unknown) {
  adminOnly(ctx)
  const addr = to === undefined ? ctx.who.email : emailOf(to)
  if (!addr || !EMAIL.test(addr)) throw invalid('"to" is an email.', 'Leave it out to use yours.')
  const name = (await installation(ctx.db)).name || 'rsc-brain'
  const r = await send(ctx.db, ctx.clock, ctx.mail, 'test', {
    to: addr,
    subject: `Test mail from ${name}`,
    text: `This is a test mail from ${name}. Mail works.`,
  })
  if (!r.sent && r.error === 'Mail is not set up.') {
    throw new AppError(409, 'mail_not_set_up', 'Mail is not set up.', 'Save the mail settings first.')
  }
  return r
}
