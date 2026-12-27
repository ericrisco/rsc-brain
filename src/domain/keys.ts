// Keys: a person's token, a service account's main key, and the short keys a service account mints
// for one job (spec B4, minimum for B1). The secret is returned once and stored only as its hash.

import { atLeast, type Role } from '../auth/can.ts'
import { ENDED, memberRole } from '../auth/principal.ts'
import { hashSecret, newSecret } from '../auth/secrets.ts'
import type { Clock } from '../core/clock.ts'
import { brainNotFound, denied, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import type { Db } from '../db/db.ts'
import { redact } from '../privacy/redact.ts'
import { NAMED } from './accounts.ts'
import { asAdmin } from './admin-turn.ts'
import { allow, type Ctx, ok } from './context.ts'

export type Minted = { id: string; secret: string; expiresAt: string | null }

export const MAX_TOKEN_DAYS = 365
export const MAX_SHORT_MINUTES = 24 * 60

async function insert(
  db: Db,
  at: Date,
  k: {
    accountId: string
    kind: 'token' | 'main' | 'short' | 'web'
    name: string
    perm: 'read' | 'write'
    allBrains?: boolean
    brainIds?: string[]
    writeBrainId?: string
    readBrainIds?: string[]
    ref?: string | null
    agent?: string | null
    onBehalfId?: string | null
    parentId?: string
    expiresAt: Date | null
    runRef?: string | null
    work?: Work
  },
): Promise<Minted> {
  const id = newId('crd')
  const secret = newSecret()
  await db.query(
    `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, brain_ids,
       write_brain_id, read_brain_ids, ref, agent, on_behalf_id, parent_id, created_at, expires_at, epoch, run_ref, work)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
             (SELECT key_epoch FROM installation WHERE id = 1), $18, $19)`,
    [
      id,
      k.accountId,
      k.kind,
      // A name or an agent may carry a pasted secret: stored redacted, so no reader of the key ever shows it.
      redact(k.name).text.slice(0, 80) || 'key',
      hashSecret(secret),
      secret.slice(-4),
      k.perm,
      Boolean(k.allBrains),
      k.brainIds ?? [],
      k.writeBrainId ?? null,
      k.readBrainIds ?? [],
      k.ref ?? null,
      k.agent == null ? null : redact(k.agent).text.slice(0, 80),
      k.onBehalfId ?? null,
      k.parentId ?? null,
      at,
      k.expiresAt,
      k.runRef ?? null,
      k.work ?? 'task',
    ],
  )
  return { id, secret, expiresAt: k.expiresAt?.toISOString() ?? null }
}

export async function mintPersonToken(
  db: Db,
  clock: Clock,
  o: {
    accountId: string
    name: string
    perm: 'read' | 'write'
    allBrains?: boolean
    brainIds?: string[]
    days: number
  },
): Promise<Minted> {
  if (!Number.isInteger(o.days) || o.days < 1 || o.days > MAX_TOKEN_DAYS) {
    throw invalid(`A token lasts 1 to ${MAX_TOKEN_DAYS} days.`, 'Choose 30, 90 or 365 days.')
  }
  if (!o.allBrains && !(o.brainIds && o.brainIds.length > 0)) {
    throw invalid('A token needs its brains: all of yours, or a list.', 'Pass allBrains or brainIds.')
  }
  const now = clock()
  return insert(db, now, {
    accountId: o.accountId,
    kind: 'token',
    name: o.name,
    perm: o.perm,
    allBrains: Boolean(o.allBrains),
    brainIds: o.allBrains ? [] : (o.brainIds ?? []),
    expiresAt: new Date(now.getTime() + o.days * 86_400_000),
  })
}

export const WEB_SESSION_HOURS = { default: 14 * 24, max: 24 * 30 }

// A person's session in the web (spec B2 clarifications): the only credential that approves wiki
// proposals, edits pages by hand or purges. Presented as a cookie, never as a bearer key. Signing in
// (spec B4) issues it; it lasts 14 days from its last use.
export async function mintWebSession(
  db: Db,
  clock: Clock,
  o: { accountId: string; hours?: number },
): Promise<Minted> {
  const hours = o.hours ?? WEB_SESSION_HOURS.default
  if (!Number.isInteger(hours) || hours < 1 || hours > WEB_SESSION_HOURS.max) {
    throw invalid(`A web session lasts 1 to ${WEB_SESSION_HOURS.max} hours.`, 'Sign in again.')
  }
  const acc = await db.one<{ kind: string }>('SELECT kind FROM accounts WHERE id = $1', [o.accountId])
  if (acc?.kind !== 'person') throw invalid('Only people sign in to the web.', 'Name a person account.')
  const now = clock()
  return insert(db, now, {
    accountId: o.accountId,
    kind: 'web',
    name: 'web session',
    perm: 'write',
    allBrains: true,
    expiresAt: new Date(now.getTime() + hours * 3_600_000),
  })
}

export async function mintMainKey(
  db: Db,
  clock: Clock,
  o: { accountId: string; name: string },
): Promise<Minted> {
  const acc = await db.one<{ kind: string }>('SELECT kind FROM accounts WHERE id = $1', [o.accountId])
  if (acc?.kind !== 'service')
    throw invalid('Main keys belong to service accounts.', 'Name a service account.')
  return insert(db, clock(), {
    accountId: o.accountId,
    kind: 'main',
    name: o.name,
    perm: 'write',
    expiresAt: null,
  })
}

export type ShortKeyRequest = {
  writeBrain: string // slug
  readBrains?: string[] // slugs
  perm?: 'read' | 'write'
  ref: string
  agent?: string
  onBehalf?: string // account id or email of a person
  ttlMinutes: number
  name?: string
  // The run of the service the key works for, and the kind of work (spec learning-memory C2): a whole run is one session
  // for the evidence; compiling and Sleep give none.
  run?: string
  work?: Work
}

export const WORKS = ['task', 'compile', 'sleep'] as const
export type Work = (typeof WORKS)[number]

const need = (perm: 'read' | 'write'): Role => (perm === 'write' ? 'contributor' : 'reader')

export async function mintShortKey(ctx: Ctx, r: ShortKeyRequest): Promise<Minted & { writeBrainId: string }> {
  await allow(ctx, 'key.short', {})
  const perm = r.perm ?? 'write'
  const ref = redact((r.ref ?? '').trim()).text
  if (!ref || ref.length > 200) {
    throw invalid(
      'A short key needs a reference of 1 to 200 characters.',
      'Pass "ref", such as "run r_x, step 3".',
    )
  }
  if (!Number.isInteger(r.ttlMinutes) || r.ttlMinutes < 1 || r.ttlMinutes > MAX_SHORT_MINUTES) {
    throw invalid(
      `A short key lasts 1 to ${MAX_SHORT_MINUTES} minutes.`,
      'Renew it before it ends if the job is longer.',
    )
  }
  let runRef: string | null = null
  if (r.run !== undefined) {
    runRef = redact(r.run.trim()).text
    if (!runRef || runRef.length > 200)
      throw invalid('"run" has 1 to 200 characters.', 'Pass the id of the run, such as "r_x".')
  }
  if (r.work !== undefined && !(WORKS as readonly string[]).includes(r.work))
    throw invalid(`"work" is one of: ${WORKS.join(', ')}.`, 'Leave it out for ordinary work ("task").')
  const agent = r.agent?.trim() || null
  if (agent && agent.length > 80) throw invalid('The agent name is longer than 80 characters.', 'Shorten it.')
  const brainId = async (slug: string, min: Role): Promise<string> => {
    const b = await ctx.db.one<{ id: string }>('SELECT id FROM brains WHERE slug = $1', [slug])
    if (!b) throw brainNotFound()
    const role = await memberRole(ctx.db, b.id, ctx.who.accountId)
    if (!role) throw brainNotFound()
    if (!atLeast(role, min)) {
      throw denied(
        `This service account is ${role} in "${slug}"; the key needs ${min}.`,
        'Ask a curator of the brain for that role, or mint a narrower key.',
      )
    }
    return b.id
  }
  const writeBrainId = await brainId(r.writeBrain, need(perm))
  const readBrainIds: string[] = []
  for (const slug of r.readBrains ?? []) {
    const id = await brainId(slug, 'reader')
    if (id !== writeBrainId && !readBrainIds.includes(id)) readBrainIds.push(id)
  }
  let onBehalfId: string | null = null
  if (r.onBehalf) {
    const who = await ctx.db.one<{ id: string }>(
      `SELECT id FROM accounts WHERE ${NAMED} AND kind = 'person' AND status = 'active'`,
      [r.onBehalf.trim()],
    )
    if (!who) {
      throw invalid(
        '"onBehalf" must be an active person account of this installation.',
        'Pass the id or email of a real account, or leave it out.',
      )
    }
    onBehalfId = who.id
  }
  if (readBrainIds.length > 0 && !onBehalfId) {
    throw invalid(
      'A short key with read-only brains must say on behalf of whom it reads them.',
      'Pass "onBehalf": the person who launched the job.',
    )
  }
  const now = ctx.clock()
  return ctx.db.tx(async (db) => {
    const minted = await insert(db, now, {
      accountId: ctx.who.accountId,
      kind: 'short',
      name: r.name?.trim().slice(0, 80) || ref.slice(0, 80),
      perm,
      writeBrainId,
      readBrainIds,
      ref,
      agent,
      onBehalfId,
      parentId: ctx.who.credential.id,
      expiresAt: new Date(now.getTime() + r.ttlMinutes * 60_000),
      runRef,
      work: r.work ?? 'task',
    })
    await ok({ ...ctx, db }, 'key.short.mint', writeBrainId, minted.id, ref)
    return { ...minted, writeBrainId }
  })
}

// Every key of an account. What an app was given to make its connection first, or it would make it after; then its
// connections, and then the keys, those of the connections too: the order of endGrant.
export async function endKeys(db: Db, id: string, now: Date): Promise<number> {
  await db.query('UPDATE oauth_codes SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL', [id, now])
  await db.query('UPDATE oauth_grants SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL', [
    id,
    now,
  ])
  const keys = await db.query(
    `UPDATE credentials SET revoked_at = $2
      WHERE revoked_at IS NULL AND (account_id = $1 OR parent_id IN (SELECT id FROM credentials WHERE account_id = $1))
      RETURNING id`,
    [id, now],
  )
  return keys.length
}

// Before a session makes something that outlives it (a token, a connection), in the same transaction: it is still open, and
// stays so until that is saved. Whoever ends the sessions of an account and then its keys finds what was made, or this finds
// the session ended.
export async function stillOpen(db: Db, credentialId: string): Promise<void> {
  if (
    !(await db.one('SELECT 1 FROM credentials WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [
      credentialId,
    ]))
  )
    throw ENDED('revoked', '')
}

// The owner of a key, or the administration, revokes it. Revoking a main key revokes every short key
// it minted, at once.
export async function revokeKey(ctx: Ctx, id: string): Promise<void> {
  const k = await ctx.db.one<{
    account_id: string
    parent_id: string | null
    parent_account: string | null
    name: string
  }>(
    `SELECT c.account_id, c.parent_id, p.account_id AS parent_account, a.name
       FROM credentials c JOIN accounts a ON a.id = c.account_id LEFT JOIN credentials p ON p.id = c.parent_id WHERE c.id = $1`,
    [id],
  )
  // A short key only revokes itself; other keys of its service are out of its reach.
  const self = id === ctx.who.credential.id
  // An app's connection key and a narrowed token, too: they reach only their own brains, not the
  // person's other keys and sessions.
  const c = ctx.who.credential
  const whole =
    c.kind === 'web' || c.kind === 'main' || (c.kind === 'token' && c.allBrains && c.perm === 'write')
  const mine = k && whole && (k.account_id === ctx.who.accountId || k.parent_account === ctx.who.accountId)
  if (!k || !(self || mine || (ctx.who.isAdmin && ctx.who.kind === 'person'))) throw notFound('key')
  if (ctx.who.credential.perm === 'read') {
    throw denied('This key is read-only.', 'Use a key with read + write permission.')
  }
  const now = ctx.clock()
  await ctx.db.tx(async (db) => {
    if (!(self || mine)) await asAdmin(db, ctx.who)
    await db.query(
      'UPDATE credentials SET revoked_at = $2 WHERE (id = $1 OR parent_id = $1) AND revoked_at IS NULL',
      [id, now],
    )
    await ok(
      { ...ctx, db },
      'key.revoke',
      null,
      id,
      `of ${k.name} (${k.account_id})${self || mine ? '' : ', by the administration'}`,
    )
  })
}
