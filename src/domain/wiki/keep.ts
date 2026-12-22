// Keep (spec learning-memory A2; spec rsc-brain-agent-review): the change was looked at and stays.
//   - A person, a curator in the web, has seen it: its pages count as reviewed by a person up to the revision the
//     change left in each (a later change no person saw keeps its mark). Keeping again changes nothing.
//   - A key a curator let write to the wiki keeps it alone, with a reason, over MCP and the API. It is stored as an
//     agent's review, apart from a person's, and a person's later one counts over it. The permission is asked inside,
//     so taking it back counts at once. Never a change of its own account, through whichever key (own_change). Only
//     what was read: the fingerprint of the change must match, or the current state comes back (change_changed).
//     A retry with the same request key gets the same answer.
import { createHash } from 'node:crypto'
import { AppError, conflict, invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Brain, type Ctx, ok, personInWeb } from '../context.ts'
import { emit } from '../events.ts'
import { accountsBehind, markAgentReviewed } from './agent-reviews.ts'
import { type ChangeView, changeDetail, changeFingerprint, changeOf, viewOfChange } from './changes.ts'
import { WIKI_LIMITS } from './model.ts'
import { takeWikiTurn } from './turn.ts'
import { hasPermission, keyName } from './writers.ts'

export type KeepInput = { fingerprint?: string; reason?: string; requestKey?: string }
export type Kept = { change: ChangeView }

export async function keepChange(ctx: Ctx, id: string, input: KeepInput = {}): Promise<Kept> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    // What is checked is what is marked.
    await takeWikiTurn(c, 'change', id)
    const { row, brain, role } = await changeOf(c, id, true)
    if (!personInWeb(c)) return keepWithKey(c, row, brain, role, input)
    await allow(c, 'wiki.decide', { role: role as 'curator', brainStatus: brain.status }, brain.id)
    if (row.state === 'undone') throw alreadyUndone()
    if (row.state !== 'kept') {
      await db.query(
        `UPDATE pages p SET reviewed_revision = greatest(p.reviewed_revision, x.revision_after)
           FROM wiki_change_parts x WHERE x.change_id = $1 AND x.state = 'applied' AND p.id = x.page_id`,
        [id],
      )
      await db.query(
        "UPDATE wiki_changes SET state = 'kept', decided_by = $2, decided_at = $3 WHERE id = $1",
        [id, ctx.who.accountId, ctx.clock()],
      )
      // What an agent kept on top of it may count now that nothing waits under it.
      await markAgentReviewed(db, id)
    }
    return { change: await viewOfChange(db, id) }
  })
}

const alreadyUndone = () =>
  conflict('already_undone', 'This change was undone; there is nothing to keep.', 'Nothing to do.')

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

async function keepWithKey(ctx: Ctx, row: Row, brain: Brain, role: string, input: KeepInput): Promise<Kept> {
  const { db } = ctx
  const { credential, accountId } = ctx.who
  const id = String(row.id)
  if (!(await hasPermission(db, brain.id, credential, true)))
    throw new AppError(
      403,
      'web_only',
      'Keeping a change happens in the web, or with a key that may write to the wiki.',
      'Open «Review later» in the rsc-brain web as a curator; or ask a curator to give this key the permission to write to the wiki.',
    )
  await allow(ctx, 'wiki.propose', { role: role as 'contributor', brainStatus: brain.status }, brain.id)
  if ((await accountsBehind(db, id)).has(accountId))
    throw new AppError(
      403,
      'own_change',
      'This change was made or proposed by your own account, or puts back words of it: another account reviews it.',
      'Leave it for a curator in the web, or for a key of another account. You can still undo it.',
    )
  const reason = redact((input.reason ?? '').trim()).text
  if (!reason || reason.length > WIKI_LIMITS.reason)
    throw invalid(
      `A key says why it keeps a change, in 1 to ${WIKI_LIMITS.reason} characters.`,
      'Add "reason": what you checked.',
    )
  if (!input.fingerprint)
    throw invalid(
      'A key keeps only what it read.',
      'Read the change (brain_changes with its id, or GET /v1/wiki/changes/:id) and send back its "fingerprint".',
    )
  const { requestKey } = input
  if (requestKey !== undefined && (!requestKey.trim() || requestKey.length > 200))
    throw invalid('A request key has 1 to 200 characters.', 'Use a fresh random id per request, e.g. a UUID.')
  const key = requestKey === undefined ? null : sha(requestKey)
  const hash = sha(JSON.stringify(['wiki.keep', id, input.fingerprint, reason]))
  if (key !== null) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${credential.id}:${key}`])
    const seen = await db.one<{ request_hash: string }>(
      'SELECT request_hash FROM request_keys WHERE credential_id = $1 AND key = $2',
      [credential.id, key],
    )
    if (seen && seen.request_hash !== hash)
      throw conflict(
        'request_key_reused',
        'This request key was already used for a different request.',
        'Use a new request key for a new review; reuse a key only to retry the very same request.',
      )
    if (seen) return { change: await viewOfChange(db, id) }
  }
  if (row.state === 'undone') throw alreadyUndone()
  if (row.state === 'kept' || row.state === 'kept_by_agent') {
    const err = conflict(
      'already_kept',
      `This change was kept already, by ${row.state === 'kept' ? 'a person' : 'an agent'}.`,
      'Nothing to do.',
    )
    err.current = { change: await viewOfChange(db, id) }
    throw err
  }
  if ((await changeFingerprint(db, row)) !== input.fingerprint) {
    const err = conflict(
      'change_changed',
      'The change, or a page it touched, is not as you read it; nothing was kept.',
      'Read it again (it is in "current", with its new fingerprint) before you keep it.',
    )
    err.current = await changeDetail(db, row, role === 'curator')
    throw err
  }
  const now = ctx.clock()
  const name = (await keyName(db, ctx)).slice(0, 200)
  await db.query(
    `UPDATE wiki_changes SET state = 'kept_by_agent', decided_by = $2, decided_at = $3, agent_reviewed_by = $2,
            agent_reviewed_key = $4, agent_reviewed_reason = $5, agent_reviewed_at = $3 WHERE id = $1`,
    [id, accountId, now, name, reason],
  )
  await markAgentReviewed(db, id)
  const change = await viewOfChange(db, id)
  const owner = change.agentReview?.account.name ?? 'someone'
  await ok(ctx, 'wiki.keep', brain.id, id, `with the key ${name} of ${owner}`)
  // The proposal it comes from, also for an undo: a purge of it takes this line away.
  const from = await db.one<{ id: string | null }>('SELECT proposal_id AS id FROM wiki_log WHERE id = $1', [
    row.log_id,
  ])
  await emit(db, ctx, {
    brainId: brain.id,
    kind: 'wiki.changed',
    targetId: change.proposalId ?? from?.id ?? null,
    // The name in quotes, as JSON: it may hold a colon, and what follows it is the title.
    label: `Kept by ${owner} with the key ${JSON.stringify(name.slice(0, 80))}: ${change.title}`,
  })
  if (key !== null)
    await db.query(
      'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
      [credential.id, key, hash, JSON.stringify({ changeId: id }), now],
    )
  return { change }
}
