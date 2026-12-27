// The party in charge of the Sleep of a brain (spec rsc-brain-sleep, «Quién lo hace»; plan §10): a service that says that it
// will do it, such as a factory of agents in the brains of its projects. While there is one, no other agent is offered the
// small care of a save; but when a Sleep is due for 72 hours and it was not done, they are again. It counts only while it may
// do one, with a main key that works. And when that small care is offered at all, and with what (health.ts).
import { conflict, denied } from '../core/errors.ts'
import type { Db } from '../db/db.ts'
import { allow, type Ctx, inBrain, ok } from './context.ts'
import { runningIn } from './sleep.ts'
import { settingsOf } from './wiki/pages.ts'

const HOUR = 3_600_000
export const KEEPER_MS = 72 * HOUR
const AFTER_MS = 24 * HOUR

// `late`: one is due for so long and it did not do it.
export type Keeper = { by: { id: string; name: string }; since: string; late: boolean }

// Whether it may still do one, of a row of sleep_state `s` (SQL; `now`: a placeholder): its account, its role, and one main
// key at least that works, as resolveKey would say (principal.ts).
const valid = (now: string) =>
  `EXISTS (SELECT 1 FROM accounts a JOIN memberships m ON m.account_id = a.id AND m.brain_id = s.brain_id
                JOIN credentials k ON k.account_id = a.id AND k.kind = 'main' AND k.revoked_at IS NULL
                  AND (k.expires_at IS NULL OR k.expires_at > ${now}::timestamptz)
                JOIN installation i ON i.key_epoch = k.epoch
                WHERE a.id = s.keeper_account_id AND a.status = 'active' AND m.role IN ('contributor', 'curator'))`

const keeperOf = (db: Db, brainId: string, now: Date) =>
  db.one<{ id: string; name: string; at: Date }>(
    `SELECT a.id, a.name, s.keeper_at AS at FROM sleep_state s JOIN accounts a ON a.id = s.keeper_account_id
      WHERE s.brain_id = $1 AND ${valid('$2')}`,
    [brainId, now],
  )

const isLate = (dueSince: Date | null, now: Date) =>
  dueSince !== null && now.getTime() - dueSince.getTime() >= KEEPER_MS

export async function keeperView(
  { db, clock }: Pick<Ctx, 'db' | 'clock'>,
  brainId: string,
  dueSince: Date | null,
): Promise<Keeper | null> {
  const k = await keeperOf(db, brainId, clock())
  return k
    ? { by: { id: k.id, name: k.name }, since: k.at.toISOString(), late: isLate(dueSince, clock()) }
    : null
}

const dueIn = async (db: Db, brainId: string): Promise<Date | null> =>
  (await settingsOf(db, brainId)).sleepEnabled
    ? ((
        await db.one<{ at: Date | null }>('SELECT due_since AS at FROM sleep_state WHERE brain_id = $1', [
          brainId,
        ])
      )?.at ?? null)
    : null

// A service puts itself in charge. Saying it again changes nothing.
export async function takeCharge(ctx: Ctx, slug: string): Promise<{ keeper: Keeper }> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    await allow(c, 'wiki.propose', { role, brainStatus: brain.status }, brain.id)
    if (ctx.who.kind !== 'service' || ctx.who.credential.kind !== 'main')
      throw denied(
        'Only a service is in charge of the Sleep of a brain, and it says so with its main key.',
        'Ask your agent to do Sleep in this brain when you want one.',
      )
    // Two at once go one after the other.
    await db.query(
      `INSERT INTO sleep_state (brain_id, since) SELECT id, created_at FROM brains WHERE id = $1
       ON CONFLICT (brain_id) DO UPDATE SET brain_id = EXCLUDED.brain_id`,
      [brain.id],
    )
    const now = await keeperOf(db, brain.id, ctx.clock())
    // Not who: only a service comes here, which is never a curator, and the state of the Sleep does not tell it either.
    if (now && now.id !== ctx.who.accountId)
      throw conflict(
        'keeper_taken',
        `Another service is in charge of the Sleep of "${brain.slug}".`,
        'Leave it to them, or ask a curator of the brain, who sees which one it is, to take it out.',
      )
    if (!now) {
      await db.query('UPDATE sleep_state SET keeper_account_id = $2, keeper_at = $3 WHERE brain_id = $1', [
        brain.id,
        ctx.who.accountId,
        ctx.clock(),
      ])
      await ok(c, 'sleep.keeper.set', brain.id, ctx.who.accountId)
    }
    return { keeper: (await keeperView(c, brain.id, await dueIn(db, brain.id))) as Keeper }
  })
}

// It leaves, or a curator takes it out.
export async function leaveCharge(ctx: Ctx, slug: string): Promise<{ keeper: null }> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    await allow(c, 'wiki.propose', { role, brainStatus: 'active' }, brain.id)
    const s = await db.one<{ id: string | null }>(
      'SELECT keeper_account_id AS id FROM sleep_state WHERE brain_id = $1 FOR UPDATE',
      [brain.id],
    )
    if (role !== 'curator' && !(s?.id === ctx.who.accountId && ctx.who.credential.kind === 'main'))
      throw denied(
        'Only a curator of the brain, or whoever is in charge of its Sleep, takes them out of it.',
        'Ask a curator of the brain.',
      )
    if (s?.id != null) {
      await db.query(
        'UPDATE sleep_state SET keeper_account_id = NULL, keeper_at = NULL WHERE brain_id = $1',
        [brain.id],
      )
      await ok(c, 'sleep.keeper.remove', brain.id, s.id)
    }
    return { keeper: null }
  })
}

// Those that may not do one any more are not in charge, nor are they when they may again (the sweep of the server).
export async function forgetKeepers(db: Db, now: Date): Promise<void> {
  await db.query(
    `UPDATE sleep_state s SET keeper_account_id = NULL, keeper_at = NULL WHERE s.keeper_account_id IS NOT NULL AND NOT ${valid('$1')}`,
    [now],
  )
}

// Whether the small care of a save may be offered to an account now, as far as Sleep goes: not while somebody does one, nor in
// the day after one, nor to others than who is in charge, unless it is late. With Sleep off it is offered as if there were none.
export async function mayOffer(ctx: Ctx, brainId: string): Promise<boolean> {
  const { db } = ctx
  if (!(await settingsOf(db, brainId)).sleepEnabled) return true
  const now = ctx.clock()
  const s = await db.one<{ closed: Date | null; due: Date | null; keeper: string | null }>(
    `SELECT s.last_closed_at AS closed, s.due_since AS due, CASE WHEN ${valid('$2')} THEN s.keeper_account_id END AS keeper
       FROM sleep_state s WHERE s.brain_id = $1`,
    [brainId, now],
  )
  if (s?.closed && now.getTime() - s.closed.getTime() < AFTER_MS) return false
  if (s?.keeper && s.keeper !== ctx.who.accountId && !isLate(s.due, now)) return false
  return (await runningIn(ctx, brainId)) === null
}
