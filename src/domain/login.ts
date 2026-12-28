// Signing in (spec B4 «Entrar»): email and password, plus the code when the person has a second factor;
// a brake after five failures in a row; signing out here or everywhere; resetting a password with a
// single-use link; turning the second factor on and off.

import { checkPassword, dummyHash, hashPassword, PASSWORD, verifyPassword } from '../auth/password.ts'
import { hashSecret, newSecret } from '../auth/secrets.ts'
import { checkTotp, newTotpSecret, otpauthUrl, stepOf } from '../auth/totp.ts'
import { seal, unseal } from '../auth/vault.ts'
import type { Clock } from '../core/clock.ts'
import { AppError, conflict, invalid, notFound, unauthorized } from '../core/errors.ts'
import { hasHidden } from '../core/invisible.ts'
import type { Db, Row } from '../db/db.ts'
import { type Letter, type Outbox, send, sendAll } from '../mail/mail.ts'
import { holderOf, inDoubt, isLast, LEAVES_DOUBT, lastOrNobodys } from './accounts.ts'
import { asAdmin } from './admin-turn.ts'
import { audit } from './audit.ts'
import type { Ctx } from './context.ts'
import { administrationOnly, emailOf, inWeb, NOBODYS } from './guards.ts'
import { type ConnFacts, installation, requireSecure } from './installation.ts'
import { INVITATION_LOCK } from './invitations.ts'
import { endKeys, mintWebSession } from './keys.ts'
import { notify } from './notices.ts'
import { webOnly } from './wiki/review.ts'

export const BRAKE = { after: 5, firstS: 60, maxS: 3600 }
export const RESET_MINUTES = 60

const wrong = () =>
  unauthorized(
    'bad_credentials',
    'The email or the password is not right.',
    'Check them, or reset your password.',
  )

// The wait after the n-th failure in a row: none before five, then 1 minute doubling up to 1 hour.
export function brakeSeconds(failures: number): number {
  if (failures < BRAKE.after) return 0
  return Math.min(BRAKE.maxS, BRAKE.firstS * 2 ** (failures - BRAKE.after))
}

// Signing in may send the person to reset their password; inside the web (the profile) they are signed in
// already, so the advice there is only to wait.
const SIGN_IN_WAIT = 'Wait, then try again; or reset your password.'
const PROFILE_WAIT = 'Wait, then try again.'

function braked(until: Date, now: Date, how = SIGN_IN_WAIT): AppError {
  const s = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000))
  const err = new AppError(
    429,
    'too_many_attempts',
    `Too many failed attempts in a row. Try again in ${s} seconds (at ${until.toISOString().slice(11, 19)} UTC).`,
    how,
  )
  err.headers = { 'retry-after': String(s) }
  err.extra = { retryAfter: s }
  return err
}

// Counts one attempt for this email before anything is checked, in one statement: attempts sent at
// once each take their turn, and once the count reaches five the email waits. Says until when if the
// email is already waiting (nothing is counted then), or the wait this one started, if it did. Unknown emails are
// counted the same way.
type Turn = { waiting: Date | null; started: Date | null }
async function attempt(db: Db, email: string, now: Date): Promise<Turn> {
  const r = await db.one<{ failures: number; locked_until: Date | null }>(
    `INSERT INTO login_brakes (email, failures, locked_until) VALUES ($1, 1, NULL)
     ON CONFLICT (email) DO UPDATE
       SET failures = login_brakes.failures + 1,
           locked_until = CASE WHEN login_brakes.failures + 1 >= $3
             THEN $2::timestamptz + make_interval(secs => least($4, $5 * 2 ^ (login_brakes.failures + 1 - $3)))
             ELSE NULL END
       WHERE login_brakes.locked_until IS NULL OR login_brakes.locked_until <= $2
     RETURNING failures, locked_until`,
    [email, now, BRAKE.after, BRAKE.maxS, BRAKE.firstS],
  )
  if (r) return { waiting: null, started: r.locked_until }
  const held = await db.one<{ locked_until: Date }>(
    'SELECT locked_until FROM login_brakes WHERE email = $1',
    [email],
  )
  return { waiting: held?.locked_until ?? null, started: null }
}

// After a refusal: if this attempt was the one that started the wait, say so with the time.
async function refuse(
  db: Db,
  email: string,
  now: Date,
  plain: AppError,
  how = SIGN_IN_WAIT,
): Promise<AppError> {
  const r = await db.one<{ locked_until: Date | null }>(
    'SELECT locked_until FROM login_brakes WHERE email = $1',
    [email],
  )
  return r?.locked_until && r.locked_until.getTime() > now.getTime()
    ? braked(r.locked_until, now, how)
    : plain
}

const clearBrake = (db: Db, email: string) => db.query('DELETE FROM login_brakes WHERE email = $1', [email])

// The attempt was not a failure (a right password asked for its code, or all of it was right): it gives its turn back,
// and the wait it started. The others stay counted.
const giveBack = (db: Db, email: string, turn: Turn) =>
  db.query(
    `UPDATE login_brakes SET failures = failures - 1,
       locked_until = CASE WHEN failures - 1 >= $2 AND locked_until IS DISTINCT FROM $3 THEN locked_until END
     WHERE email = $1 AND failures > 0`,
    [email, BRAKE.after, turn.started],
  )

// A code typed from the profile (replace or turn off the second factor) takes its turn at the same
// brake as signing in, so a stolen session cannot guess codes without end.
async function profileCode(
  ctx: Ctx,
  secret: string | undefined,
  sealed: string,
  code: unknown,
  last: unknown,
) {
  const key = ctx.who.email ?? `account:${ctx.who.accountId}`
  const now = ctx.clock()
  const turn = await attempt(ctx.db, key, now)
  if (turn.waiting) throw braked(turn.waiting, now, PROFILE_WAIT)
  const step = checkTotp(
    openSeed(secret, sealed),
    String(code ?? ''),
    now,
    last == null ? null : Number(last),
  )
  if (step === null) {
    throw await refuse(
      ctx.db,
      key,
      now,
      invalid('The code is not right.', 'Type the 6 digits your current app shows now.'),
      PROFILE_WAIT,
    )
  }
  await clearBrake(ctx.db, key)
  return step
}

async function failedAudit(db: Db, id: string | null, now: Date, why: string, conn: ConnFacts) {
  await audit(db, {
    at: now,
    actorId: id,
    credentialId: null,
    action: 'auth.failed',
    outcome: 'denied',
    detail: `${why} from ${conn.ip}`,
  })
}

export type SignedIn = {
  session: string
  account: { id: string; name: string; email: string; isAdmin: boolean }
}

export async function signIn(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  secret: string | undefined,
  input: { email: unknown; password: unknown; code?: unknown },
): Promise<SignedIn> {
  requireSecure(conn)
  return withCredentials(db, clock, conn, secret, input, async (tx, a) => {
    const s = await mintWebSession(tx, clock, { accountId: a.id })
    await audit(tx, {
      at: clock(),
      actorId: a.id,
      credentialId: s.id,
      action: 'auth.signin',
      outcome: 'ok',
      detail: `from ${conn.ip}`,
    })
    return { session: s.secret, account: a }
  })
}

// The code of a second factor and what it is asked for are one transaction: what could not be done (a busy server says
// that nothing was) leaves the code as it was, and what was done has used it for good. Only one request can use a
// step: the update wins for one of two at once, and the other gets `null`. So `work` says a refusal by returning it:
// throwing it would leave a code that was answered as right still good.
// It is called once everything typed was found right, so the turn is given back first: what fails from there on is ours,
// and is no failure of theirs. A code somebody used meanwhile was not right, and counts again. Nor was the password
// (`verified`: the one kept when it was checked) if there is another by now, or the person is out: a reset saved meanwhile
// ended every session, and nothing else is done on the word of the old one. The account is held until `work` is saved; the
// turn of its links goes before, as whoever makes one takes them. `o.before`: what `work` has to hold before that, in the
// order everyone takes it. `o.email`: the one they signed in with, when that is what they did: one they left meanwhile
// opens nothing.
async function usingCode<T>(
  db: Db,
  accountId: string,
  verified: unknown,
  step: number | null,
  brake: { key: string; turn: Turn; now: Date },
  work: (tx: Db, account: Row) => Promise<T>,
  o: { before?: (tx: Db) => Promise<unknown>; email?: string } = {},
): Promise<{ done: T } | { wrong: 'password' | 'code' }> {
  await giveBack(db, brake.key, brake.turn)
  const out = await db.tx(async (tx) => {
    await o.before?.(tx)
    await lockResets(tx, accountId)
    const now = await tx.one<Row>(
      "SELECT password_hash, name, email, confirmed_email, is_admin FROM accounts WHERE id = $1 AND status = 'active' FOR NO KEY UPDATE",
      [accountId],
    )
    if (!now || now.password_hash !== verified || (o.email !== undefined && now.email !== o.email))
      return { wrong: 'password' as const }
    if (
      step !== null &&
      !(await tx.one(
        'UPDATE accounts SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id',
        [accountId, step],
      ))
    )
      return { wrong: 'code' as const }
    const done = await work(tx, now)
    // The account first and its brake after, as a password reset.
    await clearBrake(tx, brake.key)
    return { done }
  })
  if ('wrong' in out) await attempt(db, brake.key, brake.now)
  return out
}

// The email, password and (with a second factor) code of an active person, behind the same brake as signing in:
// wrong attempts count per email and wait longer each time; each failure is audited. Signing in, and reconnecting
// rsc-factory in companion mode (domain/companion.ts), go through it: `work` is what they are for, as `usingCode` says.
export async function withCredentials<T>(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  secret: string | undefined,
  input: { email: unknown; password: unknown; code?: unknown },
  work: (tx: Db, account: SignedIn['account']) => Promise<T>,
): Promise<T> {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  const password = typeof input.password === 'string' ? input.password : ''
  if (!email || email.length > 320 || !password || password.length > 200) throw wrong()
  const now = clock()
  const turn = await attempt(db, email, now)
  if (turn.waiting) throw braked(turn.waiting, now)
  const a = await db.one<Row>(
    "SELECT * FROM accounts WHERE email = $1 AND kind = 'person' AND status = 'active'",
    [email],
  )
  if (!a?.password_hash) {
    // Same work as a real check, so a missing account takes as long as a wrong password.
    await verifyPassword(password, await dummyHash())
    await failedAudit(db, null, now, 'unknown account', conn)
    throw await refuse(db, email, now, wrong())
  }
  const id = String(a.id)
  const badPassword = async () => {
    await failedAudit(db, id, now, 'wrong password', conn)
    return refuse(db, email, now, wrong())
  }
  if (!(await verifyPassword(password, String(a.password_hash)))) throw await badPassword()
  const badCode = async () => {
    await failedAudit(db, id, now, 'wrong code', conn)
    return refuse(
      db,
      email,
      now,
      unauthorized(
        'bad_code',
        'The code is not right, or was already used.',
        'Wait for the next code and try again.',
      ),
    )
  }
  let step: number | null = null
  if (a.totp_secret != null) {
    const code = typeof input.code === 'string' ? input.code.trim() : ''
    if (!code) {
      // A right password is not a failure: its turn is given back. Wrong passwords still count, so
      // this does not become a free way to guess them.
      await giveBack(db, email, turn)
      throw unauthorized(
        'code_required',
        'This account asks for the code of its authenticator app.',
        'Send "code" with the 6 digits.',
      )
    }
    step = checkTotp(
      openSeed(secret, String(a.totp_secret)),
      code,
      now,
      a.totp_last_step == null ? null : Number(a.totp_last_step),
    )
    if (step === null) throw await badCode()
  }
  const r = await usingCode(
    db,
    id,
    a.password_hash,
    step,
    { key: email, turn, now },
    // As it is while it is held, not as it was before the password was checked.
    (tx, now) => work(tx, { id, name: String(now.name), email, isAdmin: Boolean(now.is_admin) }),
    { email },
  )
  if ('wrong' in r) throw await (r.wrong === 'password' ? badPassword() : badCode())
  return r.done
}

// A seed sealed with another installation secret cannot be read: say so, not "internal error".
function openSeed(secret: string | undefined, sealed: string): string {
  try {
    return unseal(secret, sealed, 'account.totp')
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError(
      409,
      'installation_secret_changed',
      'The second factor of this account cannot be checked: the installation secret changed.',
      'Ask the administration to put back the previous RSC_BRAIN_SECRET, or to reset your second factor.',
    )
  }
}

export async function signOut(ctx: Ctx, everywhere: boolean): Promise<number> {
  webOnly(ctx)
  const now = ctx.clock()
  return ctx.db.tx(async (db) => {
    const r = everywhere
      ? await db.query(
          "UPDATE credentials SET revoked_at = $2 WHERE account_id = $1 AND kind = 'web' AND revoked_at IS NULL AND expires_at > $2 RETURNING id",
          [ctx.who.accountId, now],
        )
      : await db.query(
          'UPDATE credentials SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id',
          [ctx.who.credential.id, now],
        )
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: everywhere ? 'auth.signout_everywhere' : 'auth.signout',
      outcome: 'ok',
      detail: `${r.length} ${r.length === 1 ? 'session' : 'sessions'}`,
    })
    return r.length
  })
}

// Only the newest reset link of an account works: a new link, and any new password, end every older
// link that was not used yet (they count as spent). Whatever changes a password calls this, before it changes the account.
// But while somebody else may be in the account (accounts.ts, inDoubt), nothing done from inside it, nor asked for with the
// email it has, ends a link that recovers it: that one ends when it is used, when whoever makes them makes another or stops
// administering, or in an hour.
export const endResets = (db: Db, accountId: string, now: Date) =>
  db.query(
    `UPDATE password_resets SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL
        AND NOT (recovers AND EXISTS (SELECT 1 FROM accounts WHERE id = $1 AND ${inDoubt}))`,
    [accountId, now],
  )
const endAllResets = (db: Db, accountId: string, now: Date) =>
  db.query('UPDATE password_resets SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL', [
    accountId,
    now,
  ])

// Links for one account take turns on one lock, whoever makes them (email, the administration, the CLI):
// ending the older links and adding the new one happen together, so exactly one link works.
export const lockResets = (db: Db, accountId: string) =>
  db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain reset ' || $1))", [accountId])

// `recovers`: made for whoever cannot get in, by another administrator or at the terminal, and not asked for by the person.
// One an administrator makes for their own account is as one they asked for: whoever is in would end that of the owner with it.
export async function newReset(
  db: Db,
  accountId: string,
  by: string | null,
  now: Date,
  recovers = by !== null && by !== accountId,
): Promise<string> {
  const token = newSecret()
  // Inside a caller's transaction this reuses it (and its lock); otherwise it is its own.
  await db.tx(async (tx) => {
    await lockResets(tx, accountId)
    // The account before its links, as whoever changes the account takes them.
    await tx.query('SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE', [accountId])
    await (recovers ? endAllResets : endResets)(tx, accountId, now)
    await tx.query(
      `INSERT INTO password_resets (token_hash, account_id, created_by, created_at, expires_at, recovers)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [hashSecret(token), accountId, by, now, new Date(now.getTime() + RESET_MINUTES * 60_000), recovers],
    )
  })
  return token
}

export async function resetLink(db: Db, token: string): Promise<string> {
  const base = (await installation(db)).publicUrl ?? ''
  return `${base}/reset#token=${token}`
}

// What a link for a new password does besides, on an account somebody else may have been in: nothing (null) on any other.
// One that recovers puts back the last email somebody else confirmed, or whoever has the one there is now would ask for a
// password with it and be in again; and turns the second factor off, because nobody can tell whose it is. `email`: the one
// they sign in with after.
export type Recovery = { email: string; emailBack: boolean; secondFactorOff: boolean }
export async function recoveryBy(db: Db, accountId: string, recovers: boolean): Promise<Recovery | null> {
  const a = await db.one<{ doubt: boolean; email: string; back: string; factor: boolean }>(
    `SELECT ${inDoubt} AS doubt, email, ${lastOrNobodys} AS back, totp_secret IS NOT NULL AS factor
       FROM accounts WHERE id = $1`,
    [accountId],
  )
  if (!a?.doubt) return null
  if (!recovers) return { email: a.email, emailBack: false, secondFactorOff: false }
  return { email: a.back, emailBack: a.back !== a.email, secondFactorOff: a.factor }
}

// Someone asks to reset a password. The answer is the same whether the account exists or not; the link
// goes by email (B4 PR12), or the administration makes one by hand.
export async function requestReset(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  email: unknown,
  send?: (to: string, link: string) => Promise<void>,
): Promise<void> {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : ''
  const now = clock()
  const a = e
    ? await db.one<Row>(
        "SELECT id FROM accounts WHERE email = $1 AND kind = 'person' AND status = 'active'",
        [e],
      )
    : undefined
  await audit(db, {
    at: now,
    actorId: a ? String(a.id) : null,
    credentialId: null,
    action: 'auth.reset_requested',
    outcome: 'ok',
    detail: `from ${conn.ip}`,
  })
  if (!a || !send) return
  // In the background, so the answer takes as long for an email with an account as for one without;
  // at most three links an hour, so nobody fills a mailbox with them.
  const id = String(a.id)
  void (async () => {
    // Requests for one account take turns, so requests sent at once cannot pass the cap together.
    const token = await db.tx(async (tx) => {
      await lockResets(tx, id)
      // They changed it meanwhile: a link sent there would open an account that is no longer of that email.
      if (!(await tx.one('SELECT 1 FROM accounts WHERE id = $1 AND email = $2', [id, e]))) return null
      const recent = await tx.one<{ n: number }>(
        "SELECT count(*)::int AS n FROM password_resets WHERE account_id = $1 AND created_by IS NULL AND NOT recovers AND created_at > $2::timestamptz - interval '1 hour'",
        [id, now],
      )
      if ((recent?.n ?? 0) >= RESETS_PER_HOUR) return null
      return newReset(tx, id, null, now)
    })
    if (token) await send(e, await resetLink(db, token))
  })().catch(() => {})
}

export const RESETS_PER_HOUR = 3

const notAdmin = () =>
  new AppError(403, 'forbidden', 'Only the administration makes reset links.', 'Ask the administration.')

// The administration makes a reset link to copy by hand (no mail, or mail failing).
export async function adminResetLink(
  ctx: Ctx,
  accountId: string,
): Promise<{ link: string; expiresAt: string; recovery: Recovery | null }> {
  webOnly(ctx)
  if (!ctx.who.isAdmin) throw notAdmin()
  const a = await ctx.db.one("SELECT id FROM accounts WHERE id = $1 AND kind = 'person'", [accountId])
  if (!a) throw notFound('account')
  const now = ctx.clock()
  return ctx.db.tx(async (db) => {
    // The turn of its links before the account, as whoever changes their own password takes them.
    await lockResets(db, accountId)
    // Still an administrator, and until this is saved: whoever takes it from them then finds the link and ends it.
    await db.query('SELECT 1 FROM accounts WHERE id = ANY($1) ORDER BY id FOR SHARE', [
      [accountId, ctx.who.accountId],
    ])
    const still = await db.one(
      "SELECT 1 FROM accounts WHERE id = $1 AND kind = 'person' AND is_admin AND status = 'active'",
      [ctx.who.accountId],
    )
    if (!still) throw notAdmin()
    const token = await newReset(db, accountId, ctx.who.accountId, now)
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'auth.reset_link',
      target: accountId,
      outcome: 'ok',
    })
    return {
      link: await resetLink(db, token),
      expiresAt: new Date(now.getTime() + RESET_MINUTES * 60_000).toISOString(),
      recovery: await recoveryBy(db, accountId, accountId !== ctx.who.accountId),
    }
  })
}

const badLink = () =>
  new AppError(
    400,
    'link_invalid',
    'This reset link is not valid: it expired, was already used, or is wrong.',
    'Ask for a new one.',
  )

// A link opens an account, so it stands on whoever made it: the person themselves, or the command line (nobody written),
// or someone who is an administrator still.
const STANDS = `(created_by IS NULL OR EXISTS (
  SELECT 1 FROM accounts m WHERE m.id = created_by AND m.kind = 'person' AND m.is_admin AND m.status = 'active'))`

// Whether a reset link still works, before the person types a new password (spec B6 «Reset»). It does
// not spend the link, and names no account unless it recovers one: then, what it does and the email to sign in with.
export async function lookReset(
  db: Db,
  clock: Clock,
  token: unknown,
): Promise<{ valid: true; recovery: Recovery | null }> {
  if (typeof token !== 'string' || !token) throw badLink()
  const r = await db.one<Row>(
    `SELECT account_id, recovers FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 AND ${STANDS}`,
    [hashSecret(token), clock()],
  )
  if (!r) throw badLink()
  return { valid: true, recovery: await recoveryBy(db, String(r.account_id), Boolean(r.recovers)) }
}

// A new password from a reset link: the link works once, and every web session of the person ends. On an account somebody
// else may have been in, it ends all they could come back with too (Recovery), and says so.
export async function confirmReset(
  db: Db,
  clock: Clock,
  conn: ConnFacts,
  input: { token: unknown; password: unknown },
  outbox?: Outbox,
): Promise<{ recovery: Recovery | null }> {
  requireSecure(conn)
  const token = typeof input.token === 'string' ? input.token : ''
  const password = checkPassword(input.password)
  const hash = await hashPassword(password)
  const now = clock()
  const out = await db.tx(async (tx) => {
    // Whose it is and who made it, held until this is saved, before the link: the order of whoever changes them. Before
    // them, the turn of the email that comes back, as whoever takes an email takes it, and the turn of the links.
    const on = await tx.one<Row>(
      `SELECT r.account_id, r.created_by, r.recovers, a.confirmed_email
         FROM password_resets r JOIN accounts a ON a.id = r.account_id WHERE r.token_hash = $1`,
      [hashSecret(token)],
    )
    if (!on) throw badLink()
    const id = String(on.account_id)
    if (on.recovers && on.confirmed_email != null) await tx.query(INVITATION_LOCK, [on.confirmed_email])
    await lockResets(tx, id)
    await tx.query('SELECT 1 FROM accounts WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE', [
      [on.account_id, on.created_by].filter(Boolean),
    ])
    const r = await tx.one<Row>(
      `UPDATE password_resets SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 AND ${STANDS}
       RETURNING recovers`,
      [hashSecret(token), now],
    )
    if (!r) throw badLink()
    const was = await tx.one<{ email: string; confirmed_email: string | null }>(
      'SELECT email, confirmed_email FROM accounts WHERE id = $1',
      [id],
    )
    const before = String(was?.email)
    const recovery = await recoveryBy(tx, id, Boolean(r.recovers))
    // Another was confirmed meanwhile, whose turn is not held.
    if (recovery?.emailBack && was?.confirmed_email && was.confirmed_email !== on.confirmed_email)
      throw conflict(
        'email_changed',
        'The email of this account changed meanwhile.',
        'Try again: the link still works.',
      )
    await tx.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, hash])
    // A new password lifts the brake on its email.
    await clearBrake(tx, before)
    await tx.query(
      "UPDATE credentials SET revoked_at = $2 WHERE account_id = $1 AND kind = 'web' AND revoked_at IS NULL",
      [id, now],
    )
    let detail = `from ${conn.ip}`
    const letters: Letter[] = []
    if (recovery) {
      // Whoever comes back may be another person than whoever was in: the keys of that one would go on reading what is given
      // to the one of now, and the links they made as an administrator would open the accounts of others.
      const keys = await endKeys(tx, id, now)
      await tx.query('UPDATE password_resets SET used_at = $2 WHERE created_by = $1 AND used_at IS NULL', [
        id,
        now,
      ])
      if (r.recovers)
        await tx.query(
          'UPDATE accounts SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = $1',
          [id],
        )
      // The email last: it is a key of the account, and whoever makes something of the account meanwhile is waited for, who may
      // be waiting for what is ended above.
      if (recovery.emailBack) {
        await tx.query('UPDATE accounts SET email = $2 WHERE id = $1', [id, recovery.email])
        await clearBrake(tx, recovery.email)
      }
      detail += `, ${keys} key(s) revoked: the email ${recovery.emailBack || !r.recovers ? 'is' : 'was'} not confirmed`
      if (recovery.secondFactorOff) detail += ', second factor off'
      // The doubt is over, unless they go on with an email nobody confirmed.
      await tx.query(
        `UPDATE accounts SET email_unsure = false WHERE id = $1 AND (${isLast} OR email LIKE '%${NOBODYS}')`,
        [id],
      )
    }
    await (r.recovers ? endAllResets : endResets)(tx, id, now)
    const line = (action: string, detail: string) =>
      audit(tx, { at: now, actorId: id, credentialId: null, action, outcome: 'ok', detail })
    await line('auth.password_reset', detail)
    if (r.recovers && recovery)
      await line(RECOVERED, recovery.emailBack ? `${before} -> ${recovery.email}` : recovery.email)
    if (recovery?.emailBack) letters.push(...(await tellRecovered(tx, clock, id, before, recovery)))
    return { recovery, letters }
  })
  await sendAll(db, clock, outbox, out.letters)
  return { recovery: out.recovery }
}

// To the account, in the web and by mail, and to the email that no longer opens it: whoever changed it themselves, and
// forgot the password, reads it there.
async function tellRecovered(db: Db, clock: Clock, id: string, left: string, r: Recovery): Promise<Letter[]> {
  const subject = 'You sign in to rsc-brain with another email now'
  const factor = r.secondFactorOff ? ' The second factor is off: turn it on again in your profile.' : ''
  const letters = await notify(db, clock, [id], {
    kind: 'account.email',
    brainId: null,
    subject,
    text: `A link for a new password, made by an administrator or at the terminal of the server, put back the last confirmed email of your account. You sign in with ${r.email.slice(0, 160)} now. Your sessions, tokens and connected apps ended.${factor} You can change the email in your profile.`,
  })
  const { name, publicUrl } = await installation(db)
  letters.push({
    kind: 'notice',
    message: {
      to: left,
      subject,
      text: [
        `Your account in ${name || 'rsc-brain'} (${publicUrl ?? ''}) has a new password, set with a link made by an administrator or at the terminal of the server.`,
        `That link also put back the last confirmed email of the account, ${masked(r.email)}. This one no longer opens it.`,
        '',
        'If this is the email you want, sign in with the other one and change it in your profile. If you did not ask for that link, tell an administrator.',
      ].join('\n'),
    },
  })
  return letters
}

// Typing the password again (and the code, with a second factor) before something a stolen session must not be
// enough for (spec B7: the installation key, restoring a copy). Only in the web. Every refusal is 401
// reauth_failed, audited, and takes its turn at the brake of signing in (same email, same count). `work` is done with
// the code, as `usingCode` says, and is told whether there was one: what cannot be done there (a restore) comes after,
// through `afterCode`.
export async function reauth<T>(
  ctx: Ctx,
  conn: ConnFacts,
  secret: string | undefined,
  input: { password?: unknown; code?: unknown },
  what: string,
  work: (tx: Db, withCode: boolean) => Promise<T>,
): Promise<T> {
  inWeb(ctx, what)
  const password = typeof input.password === 'string' ? input.password : ''
  const key = ctx.who.email ?? `account:${ctx.who.accountId}`
  const now = ctx.clock()
  if (!password || password.length > PASSWORD.max) {
    throw unauthorized(
      'reauth_failed',
      `${what} asks for your password again.`,
      'Type the password you sign in with in "password".',
    )
  }
  const turn = await attempt(ctx.db, key, now)
  if (turn.waiting) throw braked(turn.waiting, now, PROFILE_WAIT)
  const a = await ctx.db.one<Row>(
    'SELECT password_hash, totp_secret, totp_last_step FROM accounts WHERE id = $1',
    [ctx.who.accountId],
  )
  const badPassword = async () => {
    await failedAudit(ctx.db, ctx.who.accountId, now, 'wrong password to confirm', conn)
    return refuse(
      ctx.db,
      key,
      now,
      unauthorized(
        'reauth_failed',
        'The password is not right.',
        'Type the password you sign in with. Forgot it? Sign out and reset it from the sign-in page.',
      ),
      PROFILE_WAIT,
    )
  }
  if (!a?.password_hash || !(await verifyPassword(password, String(a.password_hash))))
    throw await badPassword()
  const code = typeof input.code === 'string' ? input.code.trim() : ''
  const badCode = async () => {
    await failedAudit(
      ctx.db,
      ctx.who.accountId,
      now,
      code ? 'wrong code to confirm' : 'no code to confirm',
      conn,
    )
    return refuse(
      ctx.db,
      key,
      now,
      unauthorized(
        'reauth_failed',
        code
          ? 'The code is not right, or was already used.'
          : 'This account has a second factor: the code of the authenticator app is asked too.',
        'Type the 6 digits your app shows now in "code".',
      ),
      PROFILE_WAIT,
    )
  }
  const step = stepFor(secret, a, code, now)
  if (a.totp_secret != null && step === null) throw await badCode()
  // Everything that asks for it is the administration's, and they may have stopped being it since the request came in. Said
  // once the code is used, as any refusal.
  const r = await usingCode(
    ctx.db,
    ctx.who.accountId,
    a.password_hash,
    step,
    { key, turn, now },
    (tx, now) => (now.is_admin ? work(tx, step !== null).then((done) => ({ done })) : Promise.resolve(null)),
  )
  if ('wrong' in r) throw await (r.wrong === 'password' ? badPassword() : badCode())
  if (!r.done) throw administrationOnly()
  return r.done.done
}

// The step of the code typed inside the web, for whoever has a second factor; none without one, or when it is not right.
const stepFor = (secret: string | undefined, a: Row, code: string, now: Date): number | null =>
  a.totp_secret != null && code
    ? checkTotp(
        openSeed(secret, String(a.totp_secret)),
        code,
        now,
        a.totp_last_step == null ? null : Number(a.totp_last_step),
      )
    : null

// What comes after a code was used and cannot be done with it, all or nothing: a busy server did not do it, and still
// cannot say that nothing was done, nor to try the same again.
export async function afterCode<T>(withCode: boolean, said: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (!withCode || !(err instanceof AppError) || err.code !== 'busy') throw err
    const e = new AppError(
      503,
      'busy',
      said,
      'Wait until your app shows the next code, then try again with it.',
    )
    if (err.headers) e.headers = err.headers
    e.cause = err.cause
    throw e
  }
}

const noCurrent = () =>
  invalid('Send your current password in "current".', 'Type the password you sign in with now.')

// What a person changes about how they sign in, from their profile, asks for the password they have now, and the code too
// with a second factor on: a stolen session, or a known password, is not enough. A wrong one, or a code that is missing,
// takes its turn at the brake of signing in (same email, same count), so a stolen session cannot guess without end. The
// answer does the change, as `usingCode` says.
async function confirmed(
  ctx: Ctx,
  conn: ConnFacts,
  secret: string | undefined,
  input: { current: unknown; code?: unknown },
): Promise<
  <T>(work: (tx: Db, account: Row) => Promise<T>, before?: (tx: Db) => Promise<unknown>) => Promise<T>
> {
  const current = typeof input.current === 'string' ? input.current : ''
  if (!current || current.length > PASSWORD.max) throw noCurrent()
  const key = ctx.who.email ?? `account:${ctx.who.accountId}`
  const now = ctx.clock()
  const turn = await attempt(ctx.db, key, now)
  if (turn.waiting) throw braked(turn.waiting, now, PROFILE_WAIT)
  const a = await ctx.db.one<Row>(
    'SELECT password_hash, totp_secret, totp_last_step FROM accounts WHERE id = $1',
    [ctx.who.accountId],
  )
  const badPassword = async () => {
    await failedAudit(ctx.db, ctx.who.accountId, now, 'wrong current password', conn)
    return refuse(
      ctx.db,
      key,
      now,
      new AppError(
        400,
        'wrong_password',
        'The current password is not right.',
        'Type it again. Forgot it? Sign out and reset it from the sign-in page ("Forgot your password?").',
      ),
      PROFILE_WAIT,
    )
  }
  if (!a?.password_hash || !(await verifyPassword(current, String(a.password_hash))))
    throw await badPassword()
  const code = typeof input.code === 'string' ? input.code.trim() : ''
  const badCode = async () => {
    await failedAudit(ctx.db, ctx.who.accountId, now, code ? 'wrong code' : 'no code', conn)
    return refuse(
      ctx.db,
      key,
      now,
      code
        ? invalid('The code is not right, or was already used.', 'Type the 6 digits your app shows now.')
        : invalid(
            'This account has a second factor: send the code of the authenticator app in "code" too.',
            'Type the 6 digits your app shows now.',
          ),
      PROFILE_WAIT,
    )
  }
  const step = stepFor(secret, a, code, now)
  if (a.totp_secret != null && step === null) throw await badCode()
  return async (work, before) => {
    const r = await usingCode(
      ctx.db,
      ctx.who.accountId,
      a.password_hash,
      step,
      { key, turn, now },
      work,
      before ? { before } : {},
    )
    if ('wrong' in r) throw await (r.wrong === 'password' ? badPassword() : badCode())
    return r.done
  }
}

// Every other web session of the person ends; this one stays, and tokens and connected apps are not sessions. In words,
// for the audit.
async function endOtherSessions(ctx: Ctx, tx: Db, now: Date): Promise<string> {
  const ended = await tx.query(
    `UPDATE credentials SET revoked_at = $3 WHERE account_id = $1 AND kind = 'web' AND id <> $2
      AND revoked_at IS NULL RETURNING id`,
    [ctx.who.accountId, ctx.who.credential.id, now],
  )
  return `${ended.length} other ${ended.length === 1 ? 'session' : 'sessions'} ended`
}

// A new password from the profile (spec B6 «Profile», plan G6): only in the web, confirmed as above. It ends every
// pending reset link and every other web session of the person.
export async function changePassword(
  ctx: Ctx,
  conn: ConnFacts,
  secret: string | undefined,
  input: { current: unknown; next: unknown; code?: unknown },
): Promise<void> {
  inWeb(ctx, 'Changing a password')
  if (typeof input.current !== 'string' || !input.current) throw noCurrent()
  const next = checkPassword(input.next)
  const change = await confirmed(ctx, conn, secret, input)
  const hash = await hashPassword(next)
  const now = ctx.clock()
  await change(async (tx) => {
    await tx.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [ctx.who.accountId, hash])
    await endResets(tx, ctx.who.accountId, now)
    await audit(tx, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'auth.password_change',
      outcome: 'ok',
      detail: await endOtherSessions(ctx, tx, now),
    })
  })
}

// How many times a day a person may change their email, or ask for one that is taken: whoever has an account could
// otherwise ask, one by one, which emails have another.
export const EMAIL_CHANGES_PER_DAY = 5
const EMAIL_CHANGE = 'auth.email_change'
// Going back to the last email somebody else confirmed is another thing, and is never refused for being one too many: whoever
// got into an account would use up the changes of the day, and its owner could not put theirs back. It asks about one
// email only, that was theirs.
const EMAIL_BACK = 'auth.email_back'
// And whoever came back in with a link that recovers starts to count again: those before were not theirs.
const RECOVERED = 'auth.recovered'

// Enough for its owner to know which it is, and little for whoever reads the old mailbox now.
const masked = (email: string) => `${[...email][0]}…${email.slice(email.lastIndexOf('@'))}`

// Another email to sign in with, from the profile (spec own-email-and-address): only in the web, confirmed as above, with
// the same password after. It ends what a new password ends: the links for a new one went to the old email. Nothing goes to
// the new one to confirm it (many installations send no mail), so having an email here proves nothing about who reads it:
// what waits for that email (an invitation, a brain without a curator) goes on waiting, and only its own link gives it; and
// whatever is given to it later waits the same way (accounts.ts, isConfirmed). Going back to the one that was theirs, unless
// it became somebody else's, needs no confirming, and does not count.
export async function changeEmail(
  ctx: Ctx,
  conn: ConnFacts,
  secret: string | undefined,
  input: { current: unknown; email: unknown; code?: unknown },
): Promise<{ email: string; told: boolean; confirmed: boolean }> {
  inWeb(ctx, 'Changing an email')
  const email = emailOf(input.email)
  // Nor one with characters nobody sees: it would read as somebody else's.
  if (!email || /[\p{C}\p{Z}]/u.test(email) || hasHidden(email))
    throw invalid('The new email is not an email.', 'Type it like ana@example.com.')
  const same = () => invalid('That is already the email you sign in with.', 'Type another one.')
  if (email === ctx.who.email) throw same()
  const change = await confirmed(ctx, conn, secret, input)
  const now = ctx.clock()
  const me = ctx.who.accountId
  const out = await change(
    async (tx, account): Promise<{ before: string; confirmed: boolean } | { refused: AppError }> => {
      const back = email === account.confirmed_email
      const line = (outcome: 'ok' | 'denied', detail: string) =>
        audit(tx, {
          at: now,
          actorId: me,
          credentialId: ctx.who.credential.id,
          action: back ? EMAIL_BACK : EMAIL_CHANGE,
          outcome,
          detail,
        })
      const before = String(account.email)
      if (before === email) return { refused: same() }
      const lately = await tx.one<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit WHERE actor_id = $1 AND action = $2
            AND at > greatest($3::timestamptz, (SELECT max(at) FROM audit WHERE actor_id = $1 AND action = $4))`,
        [me, EMAIL_CHANGE, new Date(now.getTime() - 24 * 3_600_000), RECOVERED],
      )
      if (!back && (lately?.n ?? 0) >= EMAIL_CHANGES_PER_DAY)
        return {
          refused: new AppError(
            429,
            'too_many_changes',
            `You can change your email, or try to, ${EMAIL_CHANGES_PER_DAY} times a day.`,
            'Try again tomorrow. Your email stays as it is.',
          ),
        }
      if (
        !account.is_admin &&
        (await tx.one('SELECT 1 FROM accounts WHERE id = $1 AND $2 = ANY(emails_off)', [me, email]))
      ) {
        await line('denied', 'an email taken off them')
        return {
          refused: conflict(
            'email_taken_off',
            'An administrator took that email off your account.',
            'Type another email. If that one is yours, ask an administrator to let you use it, in People.',
          ),
        }
      }
      if (await tx.one('SELECT 1 FROM accounts WHERE email = $1', [email])) {
        await line('denied', 'an email another account has')
        return {
          refused: conflict(
            'email_taken',
            'Another account here already uses that email.',
            'Type another email. If that account is yours too, sign in with it, or ask an administrator.',
          ),
        }
      }
      await endResets(tx, me, now)
      await tx.query(`UPDATE accounts SET email = $2, ${LEAVES_DOUBT} WHERE id = $1`, [me, email])
      const confirmed = (await holderOf(tx, email))?.confirmed === true
      // Nobody had it, so what failed with it before was nobody's.
      await clearBrake(tx, email)
      await line(
        'ok',
        `${before} -> ${email}${confirmed ? '' : ' (not confirmed)'}, ${await endOtherSessions(ctx, tx, now)}`,
      )
      return { before, confirmed }
    },
    // The turn of the new email, as whoever invites it or accepts its invitation takes it, before the account. The account
    // whole from the start: its email is a key of it, and taken later, whoever refers to it meanwhile would be waited for.
    async (tx) => {
      await tx.query(INVITATION_LOCK, [email])
      await lockResets(tx, me)
      await tx.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [me])
    },
  )
  if ('refused' in out) throw out.refused
  const { name, publicUrl } = await installation(ctx.db)
  const { sent } = await send(ctx.db, ctx.clock, ctx.mail, 'notice', {
    to: out.before,
    subject: `You sign in to ${name || 'rsc-brain'} with another email now`,
    text: [
      `The email of your account in ${name || 'rsc-brain'} (${publicUrl ?? ''}) was changed to ${masked(email)}.`,
      'This one no longer opens it. The password is the same.',
      '',
      'If it was not you, tell an administrator at once: they can make you a link for a new password, which signs out whoever is in and puts back the last confirmed email.',
    ].join('\n'),
  })
  return { email, told: sent, confirmed: out.confirmed }
}

const codeUsed = () => invalid('The code was already used.', 'Type the next 6 digits your current app shows.')

// Second factor: start (a secret to scan), confirm with a first code, turn off with a current code.
// With a second factor already on, replacing it needs its current code: a stolen session must not be
// enough to bind another authenticator.
export async function startTotp(ctx: Ctx, secret: string | undefined, code?: unknown) {
  webOnly(ctx)
  const cur = await ctx.db.one<Row>('SELECT totp_secret, totp_last_step FROM accounts WHERE id = $1', [
    ctx.who.accountId,
  ])
  const step = cur?.totp_secret
    ? await profileCode(ctx, secret, String(cur.totp_secret), code, cur.totp_last_step)
    : null
  const s = newTotpSecret()
  const name = (await installation(ctx.db)).name || 'rsc-brain'
  // A code is used once: one that signed somebody in since it was checked starts nothing.
  const started = await ctx.db.one(
    `UPDATE accounts SET totp_pending = $2, totp_last_step = coalesce($3, totp_last_step)
      WHERE id = $1 AND ($3::bigint IS NULL OR totp_last_step IS NULL OR totp_last_step < $3) RETURNING id`,
    [ctx.who.accountId, seal(secret, s, 'account.totp'), step],
  )
  if (!started) throw codeUsed()
  return { secret: s, otpauthUrl: otpauthUrl(s, ctx.who.email ?? ctx.who.name, name) }
}

const nothingStarted = () => invalid('There is no second factor being set up.', 'Start it first.')

export async function confirmTotp(ctx: Ctx, secret: string | undefined, code: unknown) {
  webOnly(ctx)
  const a = await ctx.db.one<Row>('SELECT totp_pending FROM accounts WHERE id = $1', [ctx.who.accountId])
  if (!a?.totp_pending) throw nothingStarted()
  const step = checkTotp(openSeed(secret, String(a.totp_pending)), String(code ?? ''), ctx.clock(), null)
  if (step === null) throw invalid('The code is not right.', 'Type the 6 digits your app shows now.')
  await ctx.db.tx(async (db) => {
    // Only what was checked is turned on. A double click sends two: the second finds it on already.
    const on = await db.one(
      `UPDATE accounts SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = $2
        WHERE id = $1 AND totp_pending = $3 RETURNING id`,
      [ctx.who.accountId, step, a.totp_pending],
    )
    if (!on) {
      const now = await db.one<Row>('SELECT totp_secret FROM accounts WHERE id = $1', [ctx.who.accountId])
      if (now?.totp_secret === a.totp_pending) return
      throw nothingStarted()
    }
    await audit(db, {
      at: ctx.clock(),
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'auth.totp_on',
      outcome: 'ok',
    })
  })
  return { enabled: true }
}

export async function disableTotp(ctx: Ctx, secret: string | undefined, code: unknown) {
  webOnly(ctx)
  const a = await ctx.db.one<Row>('SELECT totp_secret, totp_last_step FROM accounts WHERE id = $1', [
    ctx.who.accountId,
  ])
  if (!a?.totp_secret) return { enabled: false }
  const step = await profileCode(ctx, secret, String(a.totp_secret), code, a.totp_last_step)
  await ctx.db.tx(async (db) => {
    // As in startTotp: one that signed somebody in since it was checked turns nothing off.
    const off = await db.one(
      `UPDATE accounts SET totp_secret = NULL, totp_last_step = NULL
        WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`,
      [ctx.who.accountId, step],
    )
    if (!off) throw codeUsed()
    await audit(db, {
      at: ctx.clock(),
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'auth.totp_off',
      outcome: 'ok',
    })
  })
  return { enabled: false }
}

// The administration removes a person's second factor (a lost phone); audited.
export async function adminResetTotp(ctx: Ctx, accountId: string) {
  webOnly(ctx)
  if (!ctx.who.isAdmin)
    throw new AppError(403, 'forbidden', 'Only the administration does this.', 'Ask the administration.')
  await ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const r = await db.one(
      'UPDATE accounts SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = $1 RETURNING id',
      [accountId],
    )
    if (!r) throw notFound('account')
    await audit(db, {
      at: ctx.clock(),
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'auth.totp_reset',
      target: accountId,
      outcome: 'ok',
    })
  })
  return { enabled: false }
}

export const stepNow = (clock: Clock) => stepOf(clock())
