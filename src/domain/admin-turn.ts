// The rights of an administrator, held until what they do with them is saved. A request reads the rights of its account when
// it comes in (auth/principal.ts), and then may wait for somebody else: by the time it goes on, whoever sent it may have been
// demoted, or deactivated. So whatever an administrator changes takes this lock before any other, and asks again with it.
// Three ways, all in the transaction of the change:
//   adminTurn    who administers, and the mail: one at a time.
//   asAdmin      any other change that is only for administrators: side by side, and a demotion waits for them, as they do
//                for one that came before.
//   rightsNow    what others may do too, by another right (a curator): the caller as they are now, for the checks after it.
// What confirms with the password (login.ts, reauth) holds the row of the account instead, which a demotion takes too.
import type { Principal } from '../auth/principal.ts'
import type { Db } from '../db/db.ts'
import { administrationOnly } from './guards.ts'

const TURN = "hashtext('rsc-brain administrators')"

// How long anyone waits for it, and then the answer is «busy» (db.ts) and nothing was done. Whoever has it may be waiting up
// to 15 s for the turn of a wiki (wiki/turn.ts: deleting a brain, a purge), and each one behind keeps a connection of the
// server's ten meanwhile. Well under the 20 s someone else waits for a free one (db.ts, CONNECTION_WAIT_MS), so whoever only
// reads is still answered when they are all here; and far over what any other of these changes takes. Tests make it shorter.
export const ADMIN_TURN = { waitMs: 5_000 }

// The limit is of this wait only: what comes after in the transaction has the one it had. When it runs out the transaction
// is over, and its settings with it.
async function take(db: Db, lock: 'pg_advisory_xact_lock' | 'pg_advisory_xact_lock_shared'): Promise<void> {
  const limit = (v: string) => db.query("SELECT set_config('lock_timeout', $1, true)", [v])
  const was = await db.one<{ v: string }>("SELECT current_setting('lock_timeout') AS v")
  await limit(String(ADMIN_TURN.waitMs))
  await db.query(`SELECT ${lock}(${TURN})`)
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
// again there), and there is nothing to ask.
export async function adminTurn(db: Db, by: Principal | null): Promise<void> {
  await take(db, 'pg_advisory_xact_lock')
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
