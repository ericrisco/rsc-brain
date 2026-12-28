// Accounts: people (with an email) and service accounts (programs such as RSC Factory). The full
// lifecycle (invitations, removal from the web) is spec B4; this is what the journal needs.
import type { Clock } from '../core/clock.ts'
import { conflict, invalid } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import { nameOf } from '../core/invisible.ts'
import type { Db } from '../db/db.ts'
import { type Ctx, ok } from './context.ts'
import { inWeb, NOBODYS } from './guards.ts'

export type NewAccount = {
  kind: 'person' | 'service'
  name: string
  email?: string
  isAdmin?: boolean
  canCreateBrains?: boolean
  canInvite?: boolean
}

// Whether the email of an account counts as that person's, in SQL (spec own-email-and-address, D19). One they put on
// themselves signs them in and nothing else: whoever gives something to an email asks this, and finds nobody. An
// administrator already enters any brain, so theirs counts while they are one; that is written nowhere, so it ends with it.
export const isConfirmed = (a = 'accounts') =>
  `coalesce(${a}.email = ${a}.confirmed_email OR (${a}.is_admin AND ${a}.status = 'active'), false)`

// The account behind $1, an id or an email that counts as theirs.
export const NAMED = `(accounts.id = $1 OR (accounts.email = lower($1) AND ${isConfirmed()}))`

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// `byAdmin`: an administrator, or whoever is at the terminal, says whose its email is (notOthers).
export async function createAccount(db: Db, clock: Clock, a: NewAccount, byAdmin = true): Promise<string> {
  const name = a.name.trim()
  if (!name || name.length > 80) throw invalid('An account name has 1 to 80 characters.', 'Shorten the name.')
  const email = a.email?.trim().toLowerCase()
  if (a.kind === 'person' && (!email || !EMAIL.test(email))) {
    throw invalid('A person needs a valid email.', 'Give an email such as ana@example.com.')
  }
  if (a.kind === 'service' && email) {
    throw invalid('A service account has no email.', 'Leave the email out.')
  }
  if (a.kind === 'service' && a.isAdmin) {
    throw invalid('A service account cannot be an administrator.', 'Create a person account instead.')
  }
  const id = newId('acc')
  if (email) await notOthers(db, id, email, byAdmin)
  try {
    // Whoever makes one vouches for its email: an invitation, the setup, the command line.
    await db.query(
      `INSERT INTO accounts (id, kind, email, name, is_admin, can_create_brains, can_invite, created_at, confirmed_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $3)`,
      [
        id,
        a.kind,
        email ?? null,
        name,
        Boolean(a.isAdmin),
        Boolean(a.canCreateBrains),
        Boolean(a.canInvite),
        clock(),
      ],
    )
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw conflict('email_taken', 'An account with that email already exists.', 'Use another email.')
    }
    throw err
  }
  return id
}

// What a person says they are called, here or when they accept an invitation: with characters nobody sees, it would read as
// somebody else's.
export function ownName(v: unknown): string {
  const name = nameOf(v)
  if (!name) throw invalid('Your name has 1 to 80 characters.', 'Type the name others will see.')
  return name
}

// A person's own name, from the web (spec own-email-and-address): whose it is, only the session says. What they signed
// names their account, so it shows the new one; notices and lines of the audit keep the name of that day.
export async function changeName(ctx: Ctx, input: { name: unknown }): Promise<{ name: string }> {
  inWeb(ctx, 'Changing your name')
  const name = ownName(input.name)
  return ctx.db.tx(async (db) => {
    const was = await db.one<{ name: string }>(
      "SELECT name FROM accounts WHERE id = $1 AND kind = 'person' FOR NO KEY UPDATE",
      [ctx.who.accountId],
    )
    if (was && was.name !== name) {
      await db.query('UPDATE accounts SET name = $2 WHERE id = $1', [ctx.who.accountId, name])
      await ok({ ...ctx, db }, 'account.rename', null, ctx.who.accountId, `${was.name} -> ${name}`)
    }
    return { name }
  })
}

// The person whose email this is; one who put it on themselves is nobody.
export async function accountByEmail(
  db: Db,
  email: string,
): Promise<{ id: string; status: string } | undefined> {
  return db.one<{ id: string; status: string }>(
    `SELECT id, status FROM accounts WHERE email = $1 AND kind = 'person' AND ${isConfirmed()}`,
    [email.trim().toLowerCase()],
  )
}

// Whether they sign in with the last email somebody else vouched for. An administrator's own counts as theirs, and yet may
// have been put there by whoever got into their account.
export const isLast = 'coalesce(email = confirmed_email, false)'

// Whether somebody else may have been in the account: its email is not the last confirmed one, or was not at some moment
// since the last new password by link (login.ts, confirmReset). Putting the email back takes from nobody the keys they made
// meanwhile, so this outlives it. An email that was confirmed as it was put on, with no other in between, leaves no doubt.
export const inDoubt = `(email_unsure OR NOT ${isLast})`

// In the change of an email: the one that goes leaves the doubt behind, unless it was confirmed, or ours (NOBODYS).
export const LEAVES_DOUBT = `email_unsure = email_unsure OR NOT (${isLast} OR email LIKE '%${NOBODYS}')`

// The email an account goes back to: the last one somebody else confirmed. If somebody has that one by now, or none ever
// was, one that is nobody's.
export const lastOrNobodys = `CASE WHEN confirmed_email IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM accounts o WHERE o.email = accounts.confirmed_email AND o.id <> accounts.id)
  THEN confirmed_email ELSE id || '${NOBODYS}' END`

// Whoever signs in with this email, confirmed or not.
export const holderOf = (db: Db, email: string) =>
  db.one<{ id: string; status: string; confirmed: boolean; last: boolean }>(
    `SELECT id, status, ${isConfirmed()} AS confirmed, ${isLast} AS last FROM accounts WHERE email = $1`,
    [email],
  )

// Whose account an email becoming somebody's may change: whoever has it, had it, or had it taken off. For whoever holds the
// accounts in order before that.
export const concerns = (email: string) =>
  `(email = ${email} OR confirmed_email = ${email} OR ${email} = ANY(emails_off))`

// An email that becomes somebody's stops being whoever's it was before and left it. Whoever had it taken off was in its
// owner's way, and that is over: they came in. On the word of nobody who administers, that account is left in doubt: a
// stranger in it may have had its email taken to a second account, so that theirs counts there (joiningConfirms).
const notOthers = (db: Db, id: string, email: string, byAdmin: boolean) =>
  db.query(
    `UPDATE accounts SET emails_off = array_remove(emails_off, $2),
            confirmed_email = CASE WHEN confirmed_email = $2 AND id <> $1 THEN NULL ELSE confirmed_email END,
            email_unsure = email_unsure OR (NOT $3 AND coalesce(confirmed_email = $2 AND id <> $1, false))
      WHERE (confirmed_email = $2 AND id <> $1) OR $2 = ANY(emails_off)`,
    [id, email, byAdmin],
  )

// Whether accepting an invitation confirms the email it was sent to, on an account that is here already. One that an
// administrator sent does. Of anybody else, it does not replace one that was confirmed before: whoever got into the account
// has it sent by a friend who curates a brain, and nobody could put the owner's back.
export const joiningConfirms = async (db: Db, id: string, byAdmin: boolean): Promise<boolean> =>
  byAdmin ||
  !!(await db.one('SELECT 1 FROM accounts WHERE id = $1 AND confirmed_email IS NULL AND NOT email_unsure', [
    id,
  ]))

// From now on it counts as theirs. The caller has the turn of the email (INVITATION_LOCK).
export async function confirmEmail(db: Db, id: string, email: string, byAdmin = true): Promise<void> {
  await notOthers(db, id, email, byAdmin)
  await db.query('UPDATE accounts SET confirmed_email = $2 WHERE id = $1', [id, email])
}

// Takes from an account an email that never counted as theirs, so that whoever it belongs to can have it. They sign in
// again with the one that did (lastOrNobodys): no mail is sent to one that is nobody's, and they change it in their profile.
// The links for a new password they asked for went to the one that goes; those of an administrator go on. They do not take it
// again (login.ts, changeEmail), or it would be a race with whoever it belongs to.
export async function freeEmail(db: Db, id: string, now: Date): Promise<string> {
  const r = await db.one<{ email: string }>(
    `UPDATE accounts SET email = ${lastOrNobodys}, ${LEAVES_DOUBT},
            emails_off = array_append(array_remove(emails_off, email), email)
      WHERE id = $1 RETURNING email`,
    [id],
  )
  await db.query(
    'UPDATE password_resets SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL AND NOT recovers',
    [id, now],
  )
  return String(r?.email)
}
