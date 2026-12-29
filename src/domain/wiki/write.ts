// Writing to the wiki directly (spec v0.6 «Escritura directa»; constitution P5 v2.1.0): a key a curator let write
// sends the operations of a proposal, checked the same way, and they apply at once through the one writer of
// pages — all or nothing, a revision per page, one log line that says which key wrote it. A retry with the same
// request key gets the same receipt and writes nothing twice (CA5). A page that moved on since the revision the
// agent read is not written: nothing is, and the current version comes back (CA6). The permission is asked on
// every request (writers.ts), so taking it back counts from the next one (CA3). What goes against a person's
// correction waits for a person, as in a proposal, and is kept as one; the rest applies (spec rsc-brain-trust-valid-keys, A1).
import { createHash } from 'node:crypto'
import { AppError, conflict, invalid } from '../../core/errors.ts'
import type { Db } from '../../db/db.ts'
import { sendAll } from '../../mail/mail.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import type { Revised } from './apply.ts'
import { recordChange } from './changes.ts'
import { type Checked, checkChange, checksNow } from './coherence.ts'
import type { Op, Problem } from './model.ts'
import { getPage } from './pages.ts'
import type { Held } from './parts.ts'
import { followed } from './permit.ts'
import {
  heldAgain,
  heldKept,
  keepPackage,
  knownAddresses,
  type ProposalInput,
  partsOf,
  problemsOf,
  proposalNotice,
  readPackage,
  writtenBy,
} from './proposals.ts'
import { inTurn, markCompiled, wikiTurn } from './turn.ts'
import { keyName, mayWriteWiki } from './writers.ts'

export type WriteInput = ProposalInput & { maintenance?: boolean; requestKey?: string }

// What a retry with the same request key gets again, as stored: ids and revisions only, never page text (a purge
// since must not survive in it). Warnings and neighbours are added to it from the wiki as it stands.
type Stored = {
  // Whether anything was written: false when all of it waits.
  applied: boolean
  logId: string | null
  revised: { index?: number; address: string; revision: number }[]
  // The change that undoes it (spec learning-memory A1, CA-A17).
  undo: string | null
  // What waits for a person, and the proposal that keeps it.
  proposalId: string | null
  held: Omit<Held, 'detail'>[]
}
export type WriteReceipt = Omit<Stored, 'held'> & Checked & { held: Held[]; message: string | null }

// What a write says of what waits, for an agent to act on.
function waitingMessage(r: Stored): string | null {
  const n = r.held.length
  if (n === 0) return null
  const wait = `${n} operation${n === 1 ? ' waits' : 's wait'} for a person`
  return `${r.applied ? `${wait}; the rest was written.` : `Nothing was written: ${wait}.`} The proposal ${r.proposalId} keeps what waits, and "held" says why. Do not send it again: read what became of it with GET /v1/proposals/${r.proposalId} or brain_proposals.`
}

const receiptOf = (r: Stored, checked: Checked, held?: Held[]): WriteReceipt => ({
  ...r,
  held: held ?? r.held.map(heldAgain),
  message: waitingMessage(r),
  coherence: checked.coherence,
  neighbours: checked.neighbours,
})

// The checks of a stored receipt, from the pages it wrote as they are now (by any address they have had).
async function rebuilt(db: Db, brainId: string, r: Stored, now: Date): Promise<WriteReceipt> {
  const ids = await db.query<{ id: string }>(
    'SELECT DISTINCT page_id AS id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)',
    [brainId, r.revised.map((x) => x.address)],
  )
  return receiptOf(
    r,
    await checksNow(
      db,
      brainId,
      ids.map((x) => x.id),
      now,
    ),
  )
}

const revisedOf = (revised: Revised[]): Stored['revised'] =>
  revised.map((r) => ({
    ...(r.index === undefined ? {} : { index: r.index }),
    address: r.address,
    revision: r.revision,
  }))

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export async function writeWiki(ctx: Ctx, slug: string, input: WriteInput): Promise<WriteReceipt> {
  const pkg = readPackage(ctx, input, 'A write')
  if (input.requestKey !== undefined && (!input.requestKey.trim() || input.requestKey.length > 200)) {
    throw invalid('A request key has 1 to 200 characters.', 'Use a fresh random id per request, e.g. a UUID.')
  }
  const out = await ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      await mayWriteWiki(c, at.brain, at.role, lock)
      return at
    })
    // Same key, same request: the same receipt. Two retries racing are serialised here (as the journal does).
    let keyHash: string | null = null
    let requestHash: string | null = null
    if (input.requestKey !== undefined) {
      keyHash = sha(input.requestKey)
      requestHash = sha(
        JSON.stringify([
          'wiki.write',
          brain.id,
          pkg.title,
          pkg.reason,
          pkg.ops,
          pkg.collected,
          Boolean(input.maintenance),
        ]),
      )
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${ctx.who.credential.id}:${keyHash}`,
      ])
      const seen = await db.one<{ request_hash: string; receipt: Stored }>(
        'SELECT request_hash, receipt FROM request_keys WHERE credential_id = $1 AND key = $2',
        [ctx.who.credential.id, keyHash],
      )
      if (seen) {
        if (seen.request_hash === requestHash) {
          // One kept before v0.16 says nothing of what waits: nothing did.
          const { applied, logId, revised, undo, proposalId, held } = seen.receipt
          const again: Stored = {
            applied,
            logId,
            revised,
            undo: undo ?? null,
            proposalId: proposalId ?? null,
            held: held ?? [],
          }
          return { receipt: await rebuilt(db, brain.id, again, ctx.clock()), letters: [] }
        }
        throw conflict(
          'request_key_reused',
          'This request key was already used for a different request.',
          'Use a new request key for a new write; reuse a key only to retry the very same request.',
        )
      }
    }
    // The checks of a proposal block a write too, all at once (an agent's new page cites its sources).
    const problems = [...pkg.problems, ...(await problemsOf(db, brain.id, pkg.ops, pkg.collected))]
    if (problems.length > 0) {
      const err = new AppError(
        400,
        'write_invalid',
        `The write has ${problems.length} problem${problems.length === 1 ? '' : 's'}; nothing was written.`,
        'Fix each problem listed in "problems" and send it again.',
      )
      err.problems = problems
      throw err
    }
    const ops = pkg.ops as Op[]
    // An edit goes against the revision the agent read: if the page moved on, nothing is written (CA6). Checked
    // in the wiki's turn (turn.ts), so a write racing on the
    // same revision waits, then sees the page moved and gets page_changed with it, not a failure to apply.
    const known = await knownAddresses(db, brain.id, ops)
    for (const o of ops) {
      if (o.op !== 'edit' || o.baseRevision === undefined) continue
      const now = known.get(o.address)
      if (now && now.revision !== o.baseRevision) {
        const err = conflict(
          'page_changed',
          `"${o.address}" changed since revision ${o.baseRevision}; it is at ${now.revision}. Nothing was written.`,
          'Apply your change to the current version (in "current") and send it again with its revision.',
        )
        err.current = await getPage(c, slug, o.address)
        throw err
      }
    }
    const keep = async (s: Stored) => {
      if (keyHash && requestHash)
        await db.query(
          'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
          [ctx.who.credential.id, keyHash, requestHash, JSON.stringify(s), ctx.clock()],
        )
    }
    const name = await keyName(db, c)
    // Against a person's correction, or taking off what a person marked, it waits, whoever gave the key its permission (A1).
    const parts = await partsOf(c, brain, ops)
    if (parts.held.length > 0) {
      const kept = await keepPackage(c, brain.id, { ...pkg, ops }, parts, {
        maintenance: Boolean(input.maintenance),
        replaces: null,
        direct: name,
      })
      const stored: Stored = {
        applied: kept.logId !== null,
        logId: kept.logId,
        revised: revisedOf(kept.revised),
        undo: kept.undo,
        proposalId: kept.id,
        held: heldKept(parts.held),
      }
      await keep(stored)
      return {
        receipt: receiptOf(stored, kept.checked, parts.held),
        letters: await proposalNotice(c, brain, kept.id, parts.held.length),
      }
    }
    // Applied, and looked at as it now stands: the warnings and the neighbours come with the receipt (CA7, CA9).
    const { applied, coherence, neighbours } = await checkChange(c, db, brain.id, ops, {
      keep: true,
      meta: {
        ...writtenBy(name, { ...pkg, ops }),
        maintenance: Boolean(input.maintenance),
        ...(parts.allowed ? { granted: parts.allowed.pages } : {}),
      },
    })
    if (!applied) throw invalid('Nothing to write.', 'Send at least one operation.')
    const { revised, logId } = applied
    const undo = await recordChange(db, c, {
      brainId: brain.id,
      logId,
      before: applied.before,
      revised,
      marks: applied.marks,
      guards: applied.guards,
      merged: applied.merged,
    })
    if (parts.allowed) await followed(c, brain.id, parts.allowed, { ...applied, changed: revised })
    // The entries it cites, and those collected without changes, are compiled, as with an approved proposal.
    const cited = new Set<string>(pkg.collected)
    for (const o of ops) {
      if (o.op === 'create' || o.op === 'edit')
        for (const s of o.sources ?? []) if ('entryId' in s) cited.add(s.entryId)
    }
    await markCompiled(db, brain.id, cited)
    const stored: Stored = {
      applied: true,
      logId,
      revised: revisedOf(revised),
      undo,
      proposalId: null,
      held: [],
    }
    await keep(stored)
    return { receipt: receiptOf(stored, { coherence, neighbours }), letters: [] }
  })
  await sendAll(ctx.db, ctx.clock, ctx.mail, out.letters)
  return out.receipt
}

// Asking first (CA8): the problems that would block the change, and when there are none, the warnings and the
// neighbours it would have, and the parts that would wait for a person — worked out on the wiki as it would be, then undone. For anyone who may propose.
export async function checkWiki(
  ctx: Ctx,
  slug: string,
  input: ProposalInput,
): Promise<{ problems: Problem[]; held: Held[] } & Checked> {
  const pkg = readPackage(ctx, input, 'A change')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug })
    await allow(c, 'wiki.propose', { role, brainStatus: brain.status }, brain.id)
    const problems = [...pkg.problems, ...(await problemsOf(db, brain.id, pkg.ops, pkg.collected))]
    if (problems.length > 0) return { problems, held: [], coherence: [], neighbours: [] }
    // Which parts of it would wait for a person if it were proposed, in the turn of the wiki as proposing is.
    await wikiTurn(db, brain.id)
    const { held } = await partsOf(c, brain, pkg.ops as Op[])
    return { problems, held, ...(await checkChange(c, db, brain.id, pkg.ops as Op[], { keep: false })) }
  })
}
