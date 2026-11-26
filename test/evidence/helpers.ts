// Helpers for the evidence tests (spec learning-memory C2): sessions made directly in the database, a context for an
// account, and recordFacts in its own transaction.
import type { Principal } from '../../src/auth/principal.ts'
import type { Ctx } from '../../src/domain/context.ts'
import { type FactInput, recordFacts } from '../../src/domain/evidence.ts'
import type { World } from '../helpers/world.ts'

export const asAccount = (w: World, accountId: string, credentialId = `crd_${accountId}`): Ctx => ({
  db: w.db,
  clock: w.clock,
  tz: 'UTC',
  who: { accountId, credential: { id: credentialId, kind: 'token' } } as unknown as Principal,
})

// A session row of its own (or of a run), opened at `at`, of a kind of work.
export async function session(
  w: World,
  o: { id: string; brainId: string; accountId: string; at: Date; evidenceKey?: string; work?: string },
): Promise<{ id: string; evidenceKey: string; work: 'task' | 'compile' | 'sleep' }> {
  await w.db.query(
    `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
     VALUES ($1, $2, 'token', 't', $1, 'abcd', 'write', true, $3, $3) ON CONFLICT (id) DO NOTHING`,
    [`crd_${o.accountId}`, o.accountId, o.at],
  )
  await w.db.query(
    `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at, evidence_key, work)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7)`,
    [o.id, o.brainId, o.accountId, `crd_${o.accountId}`, o.at, o.evidenceKey ?? o.id, o.work ?? 'task'],
  )
  return { id: o.id, evidenceKey: o.evidenceKey ?? o.id, work: (o.work ?? 'task') as 'task' }
}

export const record = (ctx: Ctx, facts: FactInput[]) =>
  ctx.db.tx((tx) => recordFacts(tx, { ...ctx, db: tx }, facts))
