// The rights of an administrator, held until what they do with them is saved. A request reads the rights of its account when
// it comes in (auth/principal.ts), and then may wait for somebody else: by the time it goes on, whoever sent it may have been
// demoted, or deactivated. So whatever an administrator changes takes this lock before any other, and asks again with it.
// Three ways, all in the transaction of the change:
//   adminTurn    who administers, and the mail: one at a time.
//   asAdmin      any other change that is only for administrators: side by side, and a demotion waits for them, as they do
//                for one that came before.
//   rightsNow    what others may do too, by another right (a curator): the caller as they are now, for the checks after it.
// Making a copy and sending a test mail take none, on purpose: they change nothing about who administers.
// What confirms with the password (login.ts, reauth) holds the row of the account instead, which a demotion takes too.
import type { Principal } from '../auth/principal.ts'
import type { Db } from '../db/db.ts'
import { administrationOnly } from './guards.ts'
import { TURN } from './wiki/turn.ts'

const KEY = "hashtext('rsc-brain administrators')"

// How long it is waited for, and then the answer is «busy» (db.ts) and nothing was done. Whoever has it may be waiting for the
// turn of a wiki (wiki/turn.ts: deleting a brain, a purge), up to TURN.waitMs, and each one behind keeps a connection of the
// server's ten meanwhile. So almost everyone waits a little: well under what someone waits for a free connection (db.ts,
// CONNECTION_WAIT_MS), and far over what any other of these changes takes.
// Whoever takes the rights of somebody away waits until those who came before have ended, their wait for a wiki and `workMs`
// for what they do: or an administrator could put off their own demotion by deleting. Those who come later stand behind it.
// Under the wait for a connection too, so what stands behind it is not left without one. Tests make them shorter.
export const ADMIN_TURN = { waitMs: 5_000, workMs: 3_000 }
export const demotionWaitMs = () => TURN.waitMs + ADMIN_TURN.workMs

// The limit is of this wait only: what comes after in the transaction has the one it had. When it runs out the transaction
// is over, and its settings with it.
async function take(
  db: Db,
  lock: 'pg_advisory_xact_lock' | 'pg_advisory_xact_lock_shared',
  waitMs = ADMIN_TURN.waitMs,
): Promise<void> {
  const limit = (v: string) => db.query("SELECT set_config('lock_timeout', $1, true)", [v])
  const was = await db.one<{ v: string }>("SELECT current_setting('lock_timeout') AS v")
  await limit(String(waitMs))
  await db.query(`SELECT ${lock}(${KEY})`)
  await limit(was?.v ?? '0')
}

// Nobody else than who they are now: another statement than the lock, or it would read as before waiting.
async function isNow(db: Db, who: Principal): Promise<{ active: boolean; admin: boolean }> {
  const a = await db.one<{ active: boolean; admin: boolean }>(
    `SELECT status = 'active' AS active, status = 'active' AND is_admin AND kind = 'person' AS admin
       FROM accounts WHERE id = $1`,
    [who.accountId],
  )
  return a ?? { active: false, admin: false }
}

// `by`: whoever does it as an administrator. Null: nobody does (whoever accepts an invitation, whose givers are looked at
// again there), and there is nothing to ask. `takesRights`: a demotion or a deactivation, which waits demotionWaitMs. The
// others wait a little as everyone: they can be tried again with no harm, and would keep connections for long.
export async function adminTurn(db: Db, by: Principal | null, takesRights = false): Promise<void> {
  await take(db, 'pg_advisory_xact_lock', takesRights ? demotionWaitMs() : ADMIN_TURN.waitMs)
  if (by && !(await isNow(db, by)).admin) throw administrationOnly()
}

export async function asAdmin(db: Db, by: Principal): Promise<void> {
  await take(db, 'pg_advisory_xact_lock_shared')
  if (!(await isNow(db, by)).admin) throw administrationOnly()
}

// Whoever came in without those rights takes nothing: there is nothing to lose.
export async function rightsNow(db: Db, who: Principal): Promise<Principal> {
  if (!(who.isAdmin && who.kind === 'person')) return who
  await take(db, 'pg_advisory_xact_lock_shared')
  const now = await isNow(db, who)
  if (!now.active) throw administrationOnly()
  return now.admin ? who : { ...who, isAdmin: false }
}
