// Accounts: people (with an email) and service accounts (programs such as RSC Factory). The full
// lifecycle (invitations, removal from the web) is spec B4; this is what the journal needs.
import type { Clock } from '../core/clock.ts'
import { conflict, invalid } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import type { Db } from '../db/db.ts'
import { type Ctx, ok } from './context.ts'
import { inWeb } from './guards.ts'

export type NewAccount = {
  kind: 'person' | 'service'
  name: string
  email?: string
  isAdmin?: boolean
  canCreateBrains?: boolean
  canInvite?: boolean
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function createAccount(db: Db, clock: Clock, a: NewAccount): Promise<string> {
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
  try {
    await db.query(
      `INSERT INTO accounts (id, kind, email, name, is_admin, can_create_brains, can_invite, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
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

// Controls, line ends, and what is not seen or turns the text around: a name with them would read as somebody else's.
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u

// A person's own name, from the web (spec own-email-and-address): whose it is, only the session says. What they signed
// names their account, so it shows the new one; notices and lines of the audit keep the name of that day.
export async function changeName(ctx: Ctx, input: { name: unknown }): Promise<{ name: string }> {
  inWeb(ctx, 'Changing your name')
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 80 || HIDDEN.test(name))
    throw invalid('Your name has 1 to 80 characters.', 'Type the name others will see.')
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

export async function accountByEmail(
  db: Db,
  email: string,
): Promise<{ id: string; status: string } | undefined> {
  return db.one<{ id: string; status: string }>(
    "SELECT id, status FROM accounts WHERE email = $1 AND kind = 'person'",
    [email.trim().toLowerCase()],
  )
}
