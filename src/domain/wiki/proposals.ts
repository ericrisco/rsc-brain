// Proposals (spec B2): a package of operations an agent sends, with its reason and sources. Checked on
// arrival: blocking problems refuse it with the full list; the rest travels as warnings, worked out
// again whenever it is read (a source forgotten after sending shows up for the curator). Only people,
// in the web, decide (decide.ts); here agents send, read, withdraw and replace their own.
import { createHash } from 'node:crypto'
import { AppError, conflict, invalid, notFound } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Db, Row } from '../../db/db.ts'
import { type Letter, sendAll } from '../../mail/mail.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Brain, brainWith, type Ctx, inBrain, personInWeb } from '../context.ts'
import { emit } from '../events.ts'
import { installation } from '../installation.ts'
import { decode, encode, PAGE, type Page as PageOf } from '../listing.ts'
import { sleepOf } from '../sleep.ts'
import type { PageBefore, Revised } from './apply.ts'
import { takenBy } from './apply.ts'
import { recordChange } from './changes.ts'
import { type Checked, checkChange, checksNow } from './coherence.ts'
import { correctedAddresses, guardedAmong } from './corrected.ts'
import { writtenLabel } from './labels.ts'
import { mentionsOf, type Op, type Problem, readOp, shareWords, titleWords, WIKI_LIMITS } from './model.ts'
import { getPage, type WikiPage } from './pages.ts'
import {
  type Classified,
  classify,
  droppedDetail,
  type Facts,
  givesAddress,
  type Held,
  type HoldReason,
  holdDetail,
  type Returned,
} from './parts.ts'
import { type Allowed, allowedNow, followed } from './permit.ts'
import { inTurn, markCompiled } from './turn.ts'
import { hasPermission, keyName } from './writers.ts'

export const OLD_AFTER_MS = 30 * 24 * 60 * 60 * 1000

export type Warning = { op: number | null; code: string; message: string }

// Spec learning-memory A1 (plan §8.3 M2): «applied», every part applied at once; «partially_applied», some parts wait for
// a person; «stale», every part came back to redo. «pending» is all of it waiting (or a brain that asks first);
// approved, returned and partially_approved come after a person decides what waits, as before.
export const PROPOSAL_STATUSES = [
  'pending',
  'approved',
  'partially_approved',
  'returned',
  'withdrawn',
  'superseded',
  'applied',
  'partially_applied',
  'stale',
] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

export type ProposalOp = {
  index: number
  op: Op
  status: 'pending' | 'approved' | 'returned' | 'applied' | 'stale' | 'undone'
  // Why a pending part waits (spec learning-memory A1); null for a part sent before, or not waiting.
  holdReason: HoldReason | null
  // The revision of the page when a part came back for being written on an old one.
  staleCurrent: number | null
  correctedBy: string | null
  baseReviewedBy: string | null
  appliedPage: string | null
  appliedRevision: number | null
}

export type Proposal = {
  id: string
  brainId: string
  title: string
  reason: string
  authorId: string
  agent: string | null
  status: ProposalStatus
  old: boolean
  supersedes: string | null
  supersededBy: string | null
  collected: string[]
  comment: string | null
  decidedBy: string | null
  decidedAt: string | null
  lastError: string | null
  createdAt: string
  purged: boolean
  // A cleanup of the wiki (spec v0.6 «Limpieza diaria»).
  maintenance: boolean
}

// Only the declared agent is a correction target. An unnamed submitter's token or app supplies a
// display label, including for proposals submitted before the inbox showed key names.
export const PROPOSAL_KEY_NAME = `(SELECT CASE WHEN c.kind = 'app' THEN g.client_name ELSE c.name END
  FROM credentials c LEFT JOIN oauth_grants g ON g.id = c.grant_id AND g.account_id = c.account_id
  WHERE p.purged_at IS NULL AND p.agent IS NULL AND c.id = p.credential_id AND c.account_id = p.author_id
    AND c.kind IN ('token', 'app')) AS key_name`

function displayAgent(agent: unknown, keyName: unknown): string | null {
  if (agent != null) return String(agent)
  if (keyName == null) return null
  return redact(String(keyName)).text.slice(0, WIKI_LIMITS.agent) || null
}

export const proposalOf = (r: Row, now: Date): Proposal => ({
  id: String(r.id),
  brainId: String(r.brain_id),
  title: String(r.title),
  reason: String(r.reason),
  authorId: String(r.author_id),
  agent: displayAgent(r.agent, r.key_name),
  status: r.status as ProposalStatus,
  old: r.status === 'pending' && now.getTime() - (r.created_at as Date).getTime() > OLD_AFTER_MS,
  supersedes: r.supersedes_id == null ? null : String(r.supersedes_id),
  supersededBy: r.superseded_by == null ? null : String(r.superseded_by),
  collected: (r.collected as string[]) ?? [],
  comment: r.comment == null ? null : String(r.comment),
  decidedBy: r.decided_by == null ? null : String(r.decided_by),
  decidedAt: r.decided_at == null ? null : (r.decided_at as Date).toISOString(),
  lastError: r.last_error == null ? null : String(r.last_error),
  createdAt: (r.created_at as Date).toISOString(),
  purged: r.purged_at != null,
  maintenance: Boolean(r.maintenance),
})

// Who proposed and who decided, by name: what a person reads in the inbox (spec B6 «Proposals»).
export type NamedProposal = Proposal & { authorName: string; decidedByName: string | null }

export async function named(db: Db, p: Proposal): Promise<NamedProposal> {
  const row = await db.one<{ author_name: string; decider_name: string | null; key_name: string | null }>(
    `SELECT a.name AS author_name, d.name AS decider_name, ${PROPOSAL_KEY_NAME}
       FROM proposals p JOIN accounts a ON a.id = p.author_id LEFT JOIN accounts d ON d.id = p.decided_by
      WHERE p.id = $1`,
    [p.id],
  )
  return {
    ...p,
    agent: displayAgent(p.agent, row?.key_name),
    authorName: row?.author_name ?? '',
    decidedByName: row?.decider_name ?? null,
  }
}

export const proposalOpOf = (r: Row): ProposalOp => ({
  index: Number(r.idx),
  op: r.op as Op,
  status: r.status as ProposalOp['status'],
  holdReason: r.hold_reason == null ? null : (r.hold_reason as HoldReason),
  staleCurrent: r.stale_current == null ? null : Number(r.stale_current),
  correctedBy: r.corrected_by == null ? null : String(r.corrected_by),
  baseReviewedBy: r.base_reviewed_by == null ? null : String(r.base_reviewed_by),
  appliedPage: r.applied_page == null ? null : String(r.applied_page),
  appliedRevision: r.applied_revision == null ? null : Number(r.applied_revision),
})

// What the addresses of a proposal lead to now: the page behind each address it names.
type Known = Map<string, { pageId: string; address: string; status: string; revision: number; title: string }>

export function addressesOf(ops: Op[]): Set<string> {
  const out = new Set<string>()
  for (const o of ops) {
    out.add(o.address)
    if (o.op === 'create') for (const l of o.links) out.add(l.to)
    if (o.op === 'move' || o.op === 'link' || o.op === 'unlink') out.add(o.to)
    if (o.op === 'status' && o.supersededBy) out.add(o.supersededBy)
    if (o.op === 'merge') out.add(o.from)
    if ('body' in o && typeof o.body === 'string') for (const m of mentionsOf(o.body)) out.add(m)
  }
  out.delete('')
  return out
}

export async function knownAddresses(db: Db, brainId: string, ops: Op[]): Promise<Known> {
  const rows = await db.query(
    `SELECT a.address AS asked, p.id, p.address, p.status, p.revision, p.title
       FROM page_addresses a JOIN pages p ON p.id = a.page_id
      WHERE a.brain_id = $1 AND a.address = ANY($2)`,
    [brainId, [...addressesOf(ops)]],
  )
  return new Map(
    rows.map((r) => [
      String(r.asked),
      {
        pageId: String(r.id),
        address: String(r.address),
        status: String(r.status),
        revision: Number(r.revision),
        title: String(r.title),
      },
    ]),
  )
}

// Addresses the proposal itself brings into being (new pages and new addresses of moved pages).
export function bornIn(ops: Op[]): Set<string> {
  const out = new Set<string>()
  for (const o of ops) {
    if (o.op === 'create') out.add(o.address)
    if (o.op === 'move') out.add(o.to)
  }
  return out
}

// The blocking checks (spec B2 «Al enviarla»).
// Operations that could not be read are null here and skipped; the others keep their index.
// `byAgent`: a new page proposed by an agent must cite a source; a curator writing in the web need not.
export async function problemsOf(
  db: Db,
  brainId: string,
  all: (Op | null)[],
  collected: string[],
  byAgent = true,
): Promise<Problem[]> {
  const problems: Problem[] = []
  const ops = all.filter((o): o is Op => o !== null)
  const known = await knownAddresses(db, brainId, ops)
  // Which page each address names once the proposal's own creates and moves are played in order: an
  // existing page's id, or "new:<op>" for a page the proposal creates. Self-references and "is it an
  // existing page" are decided on that, not on the address text (an old address is the same page).
  const ident = new Map<string, string>([...known].map(([a, k]) => [a, k.pageId]))
  const byId = new Map([...known.values()].map((k) => [k.pageId, k]))
  all.forEach((o, i) => {
    if (o?.op === 'create' && !ident.has(o.address)) ident.set(o.address, `new:${i}`)
  })
  for (const o of all) {
    if (o?.op !== 'move') continue
    const id = ident.get(o.address)
    if (id && !ident.has(o.to)) ident.set(o.to, id)
  }
  const exists = (a: string) => ident.has(a)
  const same = (a: string, b: string) => ident.get(a) !== undefined && ident.get(a) === ident.get(b)
  const claimed = new Map<string, number>()
  all.forEach((o, i) => {
    if (o === null) return
    const p = (message: string) => problems.push({ op: i, message })
    const claim = (a: string, ownPage: string | null) => {
      const k = known.get(a)
      if (k && k.pageId !== ownPage) {
        p(
          k.address === a
            ? `The address "${a}" is already taken by the page "${k.title}".`
            : `The address "${a}" is reserved: it was an address of the page now at "${k.address}".`,
        )
      }
      const prev = claimed.get(a)
      if (prev !== undefined) p(`Operation ${prev} already gives the address "${a}" to a page.`)
      claimed.set(a, i)
    }
    if (o.op === 'create') {
      claim(o.address, null)
      if (byAgent && o.sources.length === 0) {
        p(
          `The new page "${o.address}" cites no sources. Cite the journal entries (or addresses) it comes from; if it is made out of another page, the "url" of that page (brain_page).`,
        )
      }
      for (const l of o.links) {
        if (!exists(l.to))
          p(`The ${l.kind} link points at "${l.to}", which does not exist and is not created here.`)
        else if (same(l.to, o.address)) p(`The ${l.kind} link points at the page itself.`)
      }
      return
    }
    if (!exists(o.address)) {
      p(`There is no page at "${o.address}", and this proposal does not create it.`)
      return
    }
    const id = ident.get(o.address) as string
    const k = byId.get(id)
    switch (o.op) {
      case 'edit':
        if (k && o.baseRevision === undefined) {
          p(`Say which revision of "${o.address}" you edited, in "baseRevision" (it is at ${k.revision}).`)
        }
        if (k && o.baseRevision !== undefined && o.baseRevision > k.revision) {
          p(`"${o.address}" has no revision ${o.baseRevision}; it is at ${k.revision}.`)
        }
        break
      case 'move':
        claim(o.to, k?.pageId ?? null)
        break
      case 'link':
      case 'unlink':
        if (!exists(o.to))
          p(`The ${o.kind} link points at "${o.to}", which does not exist and is not created here.`)
        else if (same(o.to, o.address)) p(`"${o.to}" is the page itself; a page cannot link to itself.`)
        break
      case 'status':
        if (o.supersededBy !== undefined && !exists(o.supersededBy)) {
          p(`"supersededBy" points at "${o.supersededBy}", which does not exist and is not created here.`)
        } else if (o.supersededBy !== undefined && same(o.supersededBy, o.address)) {
          p('A page cannot supersede itself.')
        }
        break
      case 'merge':
        if (!exists(o.from))
          p(`There is no page at "${o.from}" to merge, and this proposal does not create it.`)
        else if (same(o.from, o.address))
          p(`"${o.from}" is the page itself; a page cannot be merged into itself.`)
        break
      case 'revert':
        if (!k) p(`"${o.address}" is created in this proposal; there is nothing to go back to.`)
        else if (o.toRevision >= k.revision) {
          p(`"${o.address}" is at revision ${k.revision}; go back to an earlier one.`)
        }
        break
    }
  })
  // Sources and collected entries: journal entries of this very brain that still exist.
  const cited = new Set<string>(collected)
  for (const o of ops) {
    if (o.op === 'create' || o.op === 'edit')
      for (const s of o.sources ?? []) if ('entryId' in s) cited.add(s.entryId)
  }
  if (cited.size > 0) {
    const rows = await db.query(
      "SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) AND state <> 'purged'",
      [brainId, [...cited]],
    )
    const found = new Set(rows.map((r) => String(r.id)))
    for (const id of cited) {
      if (!found.has(id)) problems.push({ op: null, message: `There is no entry "${id}" in this brain.` })
    }
  }
  return problems
}

// The warnings that do not block (spec B2), worked out on arrival and again whenever it is read.
export async function warningsOf(
  db: Db,
  brainId: string,
  ops: Op[],
  skip: Set<number> = new Set(),
): Promise<Warning[]> {
  const out: Warning[] = []
  // A purged proposal keeps of each part what it did and where, and nothing to look at.
  if (ops.some((o) => 'purged' in o)) return out
  const known = await knownAddresses(db, brainId, ops)
  const born = bornIn(ops)
  const titles = await db.query(
    "SELECT address, title FROM pages WHERE brain_id = $1 AND status <> 'retired'",
    [brainId],
  )
  const entryIds = new Set<string>()
  ops.forEach((o, i) => {
    if (skip.has(i)) return
    const w = (code: string, message: string) => out.push({ op: i, code, message })
    if (o.op === 'create') {
      if (o.links.length === 0 && mentionsOf(o.body).length === 0) {
        w('no_links', `The new page "${o.address}" links to no other page.`)
      }
      if (!o.summary.trim())
        w('empty_summary', `The new page "${o.address}" has no summary; the map shows it.`)
    }
    if (o.op === 'create' || (o.op === 'edit' && o.title !== undefined)) {
      const title = o.title as string
      const mine = titleWords(title)
      const twin = titles.find(
        (t) =>
          t.address !== o.address &&
          known.get(o.address)?.address !== t.address &&
          shareWords(mine, titleWords(String(t.title))),
      )
      if (twin) w('similar_title', `The title "${title}" is almost the same as the page "${twin.address}".`)
    }
    if ('body' in o && typeof o.body === 'string') {
      for (const m of mentionsOf(o.body)) {
        if (!known.has(m) && !born.has(m)) {
          w('broken_mention', `[[${m}]] points at no page yet; it will show as a broken link.`)
        }
      }
    }
    if (o.op === 'create' || o.op === 'edit')
      for (const s of o.sources ?? []) if ('entryId' in s) entryIds.add(s.entryId)
  })
  if (entryIds.size > 0) {
    const gone = await db.query(
      "SELECT id, state FROM entries WHERE brain_id = $1 AND id = ANY($2) AND state <> 'active'",
      [brainId, [...entryIds]],
    )
    const state = new Map(gone.map((r) => [String(r.id), String(r.state)]))
    ops.forEach((o, i) => {
      if (skip.has(i) || (o.op !== 'create' && o.op !== 'edit')) return
      for (const s of o.sources ?? []) {
        if ('entryId' in s && state.has(s.entryId)) {
          out.push({
            op: i,
            code: state.get(s.entryId) === 'purged' ? 'source_purged' : 'source_forgotten',
            message: `The source ${s.entryId} was ${state.get(s.entryId)} after this proposal was written.`,
          })
        }
      }
    })
  }
  return out
}

export type ProposalInput = {
  title: string
  reason?: string
  ops?: unknown
  collected?: unknown
  supersedes?: string
  agent?: string
  // A maintenance pass: the cleanup of the wiki (spec v0.6).
  maintenance?: boolean
  // Spec learning-memory CA-A11: a retry with the same key gets the same receipt and applies nothing twice.
  requestKey?: string
}

const loadOps = async (db: Db, id: string): Promise<ProposalOp[]> =>
  (await db.query('SELECT * FROM proposal_ops WHERE proposal_id = $1 ORDER BY idx', [id])).map(proposalOpOf)

// What a proposal and a direct write both carry (spec v0.6: «las mismas operaciones»), read and redacted, with
// the problems of each operation collected so the agent gets them all at once.
export type Package = {
  title: string
  reason: string
  collected: string[]
  agent: string | null
  ops: (Op | null)[]
  problems: Problem[]
}

export function readPackage(ctx: Ctx, input: ProposalInput, what = 'A proposal'): Package {
  const title = redact(input.title.trim()).text
  const reason = redact((input.reason ?? '').trim()).text
  if (!title || title.length > WIKI_LIMITS.proposal) {
    throw invalid(
      `${what} needs a title of 1 to ${WIKI_LIMITS.proposal} characters.`,
      'Say in one line what it changes.',
    )
  }
  if (reason.length > WIKI_LIMITS.reason) {
    throw invalid(`The reason is longer than ${WIKI_LIMITS.reason} characters.`, 'Shorten it.')
  }
  if (!Array.isArray(input.ops) || input.ops.length === 0) {
    throw invalid(`${what} carries a list "ops" with at least one operation.`, 'Add the operations.')
  }
  const collectedRaw = input.collected ?? []
  if (
    !Array.isArray(collectedRaw) ||
    collectedRaw.some((x) => typeof x !== 'string' || !/^ent_[0-9a-f]{12}$/.test(x)) ||
    collectedRaw.length > WIKI_LIMITS.collected
  ) {
    throw invalid(
      `"collected" is a list of at most ${WIKI_LIMITS.collected} entry ids ("ent_…").`,
      'List the entries read that add nothing new.',
    )
  }
  const collected = [...new Set(collectedRaw as string[])]
  const agent = redact((ctx.who.credential.agent ?? input.agent ?? '').trim()).text || null
  if (agent && agent.length > WIKI_LIMITS.agent)
    throw invalid('"agent" is too long.', 'Name the agent briefly.')
  const problems: Problem[] = []
  if (input.ops.length > WIKI_LIMITS.ops) {
    problems.push({
      op: null,
      message: `${what} has at most ${WIKI_LIMITS.ops} operations; this one has ${input.ops.length}.`,
    })
  }
  const ops = input.ops.slice(0, WIKI_LIMITS.ops).map((raw, i) => readOp(raw, i, problems))
  return { title, reason, collected, agent, ops, problems }
}

// The facts classify() needs (plan §2.1, §2.2), read under the wiki's lock: whether this caller may write
// protected pages, which pages the parts name (any address they had) and their revisions, which of those — and
// of the pages linking into a page a merge takes in — are protected, and which a person's correction points at
// (corrected.ts).
export async function factsOf(ctx: Ctx, brainId: string, ops: Op[]): Promise<Facts> {
  const db = ctx.db
  const known = await knownAddresses(db, brainId, ops)
  const current = new Map([...known].map(([a, k]) => [a, { pageId: k.pageId, revision: k.revision }]))
  const linksInto = new Map<string, { pageId: string; address: string }[]>()
  for (const o of ops) {
    if (o.op !== 'merge') continue
    const y = known.get(o.from)
    if (!y) continue
    const rows = await db.query<{ id: string; address: string }>(
      `SELECT DISTINCT p.id, p.address FROM page_links l JOIN pages p ON p.id = l.from_page
        WHERE l.to_page = $1 ORDER BY p.address`,
      [y.pageId],
    )
    linksInto.set(
      o.from,
      rows.map((r) => ({ pageId: r.id, address: r.address })),
    )
  }
  const ids = [
    ...new Set([
      ...[...current.values()].map((c) => c.pageId),
      ...[...linksInto.values()].flat().map((p) => p.pageId),
    ]),
  ]
  const { protectedPages, correctedPages } = await guardedAmong(ctx, brainId, ids)
  return {
    canWrite: personInWeb(ctx) || (await hasPermission(db, brainId, ctx.who.credential, true)),
    protectedPages,
    correctedPages,
    correctedAddresses: await correctedAddresses(
      ctx,
      brainId,
      ops.flatMap((o) => givesAddress(o) ?? []),
    ),
    current,
    linksInto,
  }
}

// Which parts apply, wait or come back. Those that would apply are tried first, in a wiki that has marks of people: one
// that takes a mark off waits, whatever operation it is, and so does what needs it. Without it another may be the one that
// does, so they are tried again until none does.
// Every way a key has of changing pages by its operations asks this, in the turn. What a person allowed in this cleanup is
// asked here, once, and goes with the answer (`allowed`): whoever applies them says it to the writer of pages (apply.ts), and
// then how they are left (followed, in permit.ts).
const DROPS_LINKS = new Set<Op['op']>(['unlink', 'merge', 'revert'])
export type Parts = Classified & { allowed: Allowed | null }
export async function partsOf(ctx: Ctx, brain: Pick<Brain, 'id' | 'status'>, ops: Op[]): Promise<Parts> {
  const brainId = brain.id
  const allowed = await allowedNow(ctx, brain)
  const facts: Facts = {
    ...(await factsOf(ctx, brainId, ops)),
    ...(allowed ? { granted: allowed.pages, changed: allowed.changed } : {}),
  }
  const unmarks = new Set<number>()
  const drops = new Set<number>()
  const tries = (o: Op) => DROPS_LINKS.has(o.op) || (allowed && o.op === 'edit' && o.sources !== undefined)
  for (;;) {
    const parts = classify(ops, { ...facts, unmarks, drops })
    if (!parts.apply.some((i) => tries(ops[i] as Op))) return { ...parts, allowed }
    const { marks, corrections } = await takenBy(
      ctx,
      ctx.db,
      brainId,
      parts.apply.map((i) => ({ op: ops[i] as Op, index: i })),
      allowed?.pages,
    )
    if (marks.length + corrections.length === 0) return { ...parts, allowed }
    for (const i of marks) unmarks.add(i)
    for (const i of corrections) drops.add(i)
  }
}

// R1 (spec learning-memory): what the answer to a proposal says, part by part.
export type ReceiptPage = { page: string; revision: number; change: 'created' | 'updated' }
export type Receipt = {
  status: 'applied' | 'held' | 'returned'
  // Always null: what applied waits for nobody (spec rsc-brain-trust-valid-keys). For the clients that read it.
  review: null
  pages: ReceiptPage[]
  undo: string | null
  held: Held[]
  returned: (Returned & { current: WikiPage | null })[]
}

// What a retry with the same request key gets again, as stored: ids, addresses, revisions and reason codes only — never
// a title or the text of a page (plan §8.3 H4). The proposal, its parts and the pages are read again as they are.
type Stored = {
  proposalId: string
  status: Receipt['status']
  pages: (ReceiptPage & { pageId: string })[]
  undo: string | null
  held: { op: number; address: string; reason: HoldReason; changed?: true; dropsCorrection?: true }[]
  returned: Returned[]
}

// What waits, as a receipt keeps it, and as it is told again.
export const heldKept = (held: Held[]) => held.map(({ detail: _, ...h }) => h)
export const heldAgain = (h: Omit<Held, 'detail'>): Held => ({
  ...h,
  detail: h.dropsCorrection ? droppedDetail(h.address) : holdDetail(h.reason, h.address, [], h.changed),
})

const sha = (x: string) => createHash('sha256').update(x).digest('hex')

// The pages a call changed, once each, at the revision it left them, and whether it created them.
export function pagesOf(revised: Revised[], before: PageBefore[]): (ReceiptPage & { pageId: string })[] {
  const last = new Map<string, Revised>()
  for (const r of revised) last.set(r.pageId, r)
  const created = new Set(before.filter((b) => b.created).map((b) => b.pageId))
  return [...last.values()].map((r) => ({
    pageId: r.pageId,
    page: r.address,
    revision: r.revision,
    change: created.has(r.pageId) ? 'created' : 'updated',
  }))
}

// How the log says what a key wrote to the wiki directly.
export const writtenBy = (key: string, pkg: { title: string; reason: string; ops: Op[] }) => ({
  kind: 'write' as const,
  summary: writtenLabel(key, pkg.title),
  reason: pkg.reason || (pkg.ops.length === 1 ? (pkg.ops[0]?.reason ?? '') : ''),
  keyName: key,
})

// Keeps a package that was classified as a proposal, applies its parts that wait for nobody and leaves the rest waiting,
// in the caller's transaction and turn. A direct write of which something waits comes here too (write.ts).
export async function keepPackage(
  c: Ctx,
  brainId: string,
  pkg: { title: string; reason: string; agent: string | null; collected: string[]; ops: Op[] },
  parts: Parts,
  // `direct`: the name of the key that wrote it to the wiki directly, with its permission (write.ts).
  o: { maintenance: boolean; replaces: string | null; direct?: string },
): Promise<{
  id: string
  checked: Checked
  pages: (ReceiptPage & { pageId: string })[]
  undo: string | null
  logId: string | null
  revised: Revised[]
}> {
  const db = c.db
  const { title, reason, agent, collected, ops: good } = pkg
  const applying = parts.apply.length > 0
  const waiting = parts.held.length > 0
  const status: ProposalStatus =
    applying && waiting ? 'partially_applied' : waiting ? 'pending' : applying ? 'applied' : 'stale'
  const now = c.clock()
  const id = newId('prp')
  await db.query(
    `INSERT INTO proposals (id, brain_id, title, reason, author_id, credential_id, agent, supersedes_id, collected, created_at,
       maintenance, status, sleep_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      brainId,
      title,
      reason,
      c.who.accountId,
      c.who.credential.id,
      agent,
      o.replaces,
      collected,
      now,
      o.maintenance,
      status,
      (await sleepOf(c, brainId))?.id ?? null,
    ],
  )
  const heldAt = new Map(parts.held.map((h) => [h.op, h]))
  const backAt = new Map(parts.returned.map((r) => [r.op, r]))
  for (const [i, op] of good.entries()) {
    const h = heldAt.get(i)
    const b = backAt.get(i)
    await db.query(
      `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason, stale_current)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        i,
        JSON.stringify(op),
        h ? 'pending' : b ? 'stale' : 'applied',
        h?.reason ?? null,
        b?.currentRevision ?? null,
      ],
    )
  }
  if (o.replaces !== null) {
    await db.query("UPDATE proposals SET status = 'superseded', superseded_by = $2 WHERE id = $1", [
      o.replaces,
      id,
    ])
  }
  await emit(db, c, { brainId: brainId, kind: 'proposal.submitted', targetId: id, label: title })
  let checked: Checked
  let pages: (ReceiptPage & { pageId: string })[] = []
  let undo: string | null = null
  let logId: string | null = null
  let revised: Revised[] = []
  if (applying) {
    // The parts that apply go to the one writer of pages in one call; what it leaves incoherent, and the pages linked
    // to it, come from the wiki as it now stands (spec v0.6 CA7, CA9).
    // What a key wrote directly is said as that, also when part of it waits; the proposal is only what keeps that part.
    const how =
      o.direct === undefined
        ? {
            kind: 'proposal' as const,
            summary: `Applied at once: ${title}`,
            ...(personInWeb(c) ? {} : { keyName: await keyName(db, c) }),
          }
        : writtenBy(o.direct, { title, reason, ops: parts.apply.map((i) => good[i] as Op) })
    const done = await checkChange(
      c,
      db,
      brainId,
      parts.apply.map((i) => good[i] as Op),
      {
        keep: true,
        indices: parts.apply,
        meta: {
          ...how,
          proposalId: id,
          maintenance: o.maintenance,
          entries: collected,
          ...(parts.allowed ? { granted: parts.allowed.pages } : {}),
        },
      },
    )
    checked = { coherence: done.coherence, neighbours: done.neighbours }
    const applied = done.applied as NonNullable<typeof done.applied>
    for (const i of parts.apply) {
      // The operation's own page (a supersedes link also revises the page it supersedes, after).
      const first = applied.revised.find((r) => r.index === i)
      await db.query(
        'UPDATE proposal_ops SET applied_page = $3, applied_revision = $4 WHERE proposal_id = $1 AND idx = $2',
        [id, i, first?.pageId ?? null, first?.revision ?? null],
      )
    }
    logId = applied.logId
    revised = applied.revised
    pages = pagesOf(applied.revised, applied.before)
    // The change that undoes it, unless a curator in the web proposed it (plan §2.4).
    undo = await recordChange(db, c, {
      brainId: brainId,
      logId: applied.logId,
      proposalId: id,
      before: applied.before,
      revised: applied.revised,
      marks: applied.marks,
      guards: applied.guards,
      merged: applied.merged,
    })
    if (parts.allowed) await followed(c, brainId, parts.allowed, { ...applied, changed: applied.revised })
    // The entries the applied parts cite, and those collected without changes, are compiled, as on approval.
    const cited = new Set<string>(collected)
    for (const i of parts.apply) {
      const op = good[i] as Op
      if (op.op === 'create' || op.op === 'edit')
        for (const x of op.sources ?? []) if ('entryId' in x) cited.add(x.entryId)
    }
    await markCompiled(db, brainId, cited)
    // An applied proposal counts towards the next cleanup, as an approved one does. A direct write does not.
    if (o.direct === undefined)
      await db.query(
        `INSERT INTO wiki_settings (brain_id, approvals_since) VALUES ($1, 1)
         ON CONFLICT (brain_id) DO UPDATE SET approvals_since = wiki_settings.approvals_since + 1`,
        [brainId],
      )
  } else {
    // Nothing applied: what it would leave incoherent, on the wiki as it would be, as before (spec v0.6 CA7, CA9).
    checked = await checkChange(c, db, brainId, good, { keep: false })
  }
  return { id, checked, pages, undo, logId, revised }
}

type Submitted = { proposal: Proposal; ops: ProposalOp[]; warnings: Warning[] } & Checked & Receipt

export async function submitProposal(ctx: Ctx, slug: string, input: ProposalInput): Promise<Submitted> {
  const { title, reason, collected, agent, ops, problems } = readPackage(ctx, input)
  if (input.requestKey !== undefined && (!input.requestKey.trim() || input.requestKey.length > 200)) {
    throw invalid('A request key has 1 to 200 characters.', 'Use a fresh random id per request, e.g. a UUID.')
  }
  const out = await ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      await allow(c, 'wiki.propose', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    })
    // Same key, same request: the same receipt (CA-A11). Two retries racing are serialised here, as a write's are.
    let keyHash: string | null = null
    let requestHash: string | null = null
    if (input.requestKey !== undefined) {
      keyHash = sha(input.requestKey)
      requestHash = sha(
        JSON.stringify([
          'wiki.propose',
          brain.id,
          title,
          reason,
          ops,
          collected,
          input.supersedes ?? null,
          Boolean(input.maintenance),
          agent,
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
        if (seen.request_hash !== requestHash)
          throw conflict(
            'request_key_reused',
            'This request key was already used for a different request.',
            'Use a new request key for a new proposal; reuse a key only to retry the very same request.',
          )
        return { brain, again: seen.receipt as Stored, answer: null, letters: [] }
      }
    }
    // In the wiki's turn since the start (plan §8.3 M1): two proposals on the same revision are serialised, and the
    // second sees the page the first left (CA-A20).
    const good = ops.filter((o): o is Op => o !== null)
    problems.push(...(await problemsOf(db, brain.id, ops, collected)))
    let replaced: Row | undefined
    if (input.supersedes !== undefined) {
      replaced = await db.one('SELECT * FROM proposals WHERE id = $1 AND brain_id = $2 FOR UPDATE', [
        input.supersedes,
        brain.id,
      ])
      if (!replaced)
        problems.push({ op: null, message: `There is no proposal "${input.supersedes}" in this brain.` })
      else if (replaced.author_id !== ctx.who.accountId) {
        problems.push({ op: null, message: 'Only the author of a proposal can replace it.' })
      } else if (replaced.status !== 'pending') {
        problems.push({
          op: null,
          message: `Proposal ${replaced.id} is ${replaced.status}; only a pending one can be replaced.`,
        })
      }
    }
    if (problems.length > 0) {
      const err = new AppError(
        400,
        'proposal_invalid',
        `The proposal has ${problems.length} problem${problems.length === 1 ? '' : 's'}; nothing was saved.`,
        'Fix each problem listed in "problems" and send it again.',
      )
      err.problems = problems
      throw err
    }
    // The warnings of every part, on the wiki as it was when the proposal came (as before).
    const warnings = await warningsOf(db, brain.id, good)
    const parts = await partsOf(c, brain, good)
    const now = ctx.clock()
    const kept = await keepPackage(c, brain.id, { title, reason, agent, collected, ops: good }, parts, {
      maintenance: Boolean(input.maintenance),
      replaces: replaced ? String(replaced.id) : null,
    })
    const { id, checked, pages, undo } = kept
    const stored: Stored = {
      proposalId: id,
      status: parts.apply.length > 0 ? 'applied' : parts.held.length > 0 ? 'held' : 'returned',
      pages,
      undo,
      held: heldKept(parts.held),
      returned: parts.returned,
    }
    if (keyHash && requestHash) {
      await db.query(
        'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
        [ctx.who.credential.id, keyHash, requestHash, JSON.stringify(stored), now],
      )
    }
    const answer = await receiptOf(c, brain, stored, { held: parts.held, checked, warnings })
    const letters = parts.held.length > 0 ? await proposalNotice(c, brain, id, parts.held.length) : []
    return { brain, again: null, answer, letters }
  })
  if (out.again) {
    // A retry: the same receipt, read again from the proposal and the pages as they are now.
    const again = out.again
    return ctx.db.tx(async (db) => receiptOf({ ...ctx, db }, out.brain, again))
  }
  await sendAll(ctx.db, ctx.clock, ctx.mail, out.letters)
  return out.answer as Submitted
}

// The answer to a proposal from what was stored: the proposal and its parts as they are, the warnings, the checks (given, or worked out again from the pages it wrote), and each part that came back with its page.
async function receiptOf(
  ctx: Ctx,
  brain: { id: string; slug: string },
  s: Stored,
  given: { held?: Held[]; checked?: Checked; warnings?: Warning[] } = {},
): Promise<Submitted> {
  const db = ctx.db
  const row = (await db.one(`SELECT p.*, ${PROPOSAL_KEY_NAME} FROM proposals p WHERE p.id = $1`, [
    s.proposalId,
  ])) as Row
  const ops = await loadOps(db, s.proposalId)
  const returned: Receipt['returned'] = []
  for (const r of s.returned) {
    const current = await getPage(ctx, brain.slug, r.address).then(
      (x) => x.page,
      () => null,
    )
    returned.push({ ...r, current })
  }
  return {
    proposal: proposalOf(row, ctx.clock()),
    ops,
    warnings:
      given.warnings ??
      (await warningsOf(
        db,
        brain.id,
        ops.map((o) => o.op),
      )),
    ...(given.checked ??
      (await checksNow(
        db,
        brain.id,
        s.pages.map((p) => p.pageId),
        ctx.clock(),
      ))),
    status: s.status,
    review: null,
    pages: s.pages.map(({ page, revision, change }) => ({ page, revision, change })),
    undo: s.undo ?? null,
    held: given.held ?? s.held.map(heldAgain),
    returned,
  }
}

// Curators who asked for it get a mail: which brain, who proposes, how many changes and a link that
// needs signing in. Never the content (spec B4 «Avisos por email»).
export async function proposalNotice(
  ctx: Ctx,
  brain: { id: string; slug: string; name: string },
  id: string,
  n: number,
): Promise<Letter[]> {
  const to = await ctx.db.query(
    `SELECT a.email FROM memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.brain_id = $1 AND m.role = 'curator' AND m.notify_proposals AND a.status = 'active'
        AND a.email IS NOT NULL AND a.id <> $2`,
    [brain.id, ctx.who.accountId],
  )
  if (!to.length) return []
  const base = (await installation(ctx.db)).publicUrl ?? ''
  const by = ctx.who.credential.ref ? `${ctx.who.name} (${ctx.who.credential.ref})` : ctx.who.name
  return to.map((r) => ({
    kind: 'proposal',
    message: {
      to: String(r.email),
      subject: `New proposal in "${brain.name}"`,
      text: [
        `${by} proposed ${n} change${n === 1 ? '' : 's'} to the wiki of "${brain.name}".`,
        '',
        `Review it (you will be asked to sign in): ${base}/b/${brain.slug}/proposals/${id}`,
      ].join('\n'),
    },
  }))
}

async function loadProposal(ctx: Ctx, id: string, lock = false): Promise<{ row: Row; slug: string }> {
  const row = await ctx.db.one(`SELECT * FROM proposals WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!row) throw notFound('proposal')
  const { brain } = await brainWith(ctx, 'proposal', row.brain_id)
  return { row, slug: brain.slug }
}

export async function getProposal(
  ctx: Ctx,
  id: string,
): Promise<{ proposal: NamedProposal; ops: ProposalOp[]; warnings: Warning[] }> {
  const { row } = await loadProposal(ctx, id)
  const ops = await loadOps(ctx.db, id)
  const pending = new Set(ops.filter((o) => o.status !== 'pending').map((o) => o.index))
  return {
    proposal: await named(ctx.db, proposalOf(row, ctx.clock())),
    ops,
    warnings:
      row.status === 'pending' || row.status === 'partially_approved' || row.status === 'partially_applied'
        ? await warningsOf(
            ctx.db,
            String(row.brain_id),
            ops.map((o) => o.op),
            pending,
          )
        : [],
  }
}

export type InboxItem = NamedProposal & { opCount: number }

// A line of a list of proposals, from a row with author_name, decider_name and op_count beside its columns.
export const inboxItemOf = (r: Row, now: Date): InboxItem => ({
  ...proposalOf(r, now),
  authorName: r.author_name == null ? '' : String(r.author_name),
  decidedByName: r.decider_name == null ? null : String(r.decider_name),
  opCount: Number(r.op_count),
})

// `counts`: how many proposals of the brain are in each status (mine=1: of mine), on the first page only.
export async function listProposals(
  ctx: Ctx,
  slug: string,
  o: {
    status?: ProposalStatus | 'all'
    cursor?: string
    limit?: number
    mine?: boolean
    // oldest: what waited longest first (the inbox of the web reviews pending ones in that order).
    order?: 'newest' | 'oldest'
  },
): Promise<PageOf<InboxItem> & { counts?: Record<ProposalStatus, number> }> {
  const { brain } = await inBrain(ctx, { slug })
  const status = o.status ?? 'pending'
  const c = decode(o.cursor)
  const limit = o.limit ?? PAGE.default
  const params: unknown[] = [brain.id, c?.at ?? null, c?.id ?? '', limit + 1]
  // "mine": the proposals of the caller's account (an agent asking what became of its proposals).
  let filter = ''
  if (status !== 'all') {
    params.push(status)
    filter += ` AND p.status = $${params.length}`
  }
  if (o.mine) {
    params.push(ctx.who.accountId)
    filter += ` AND p.author_id = $${params.length}`
  }
  const rows = await ctx.db.query(
    `SELECT p.*, ${PROPOSAL_KEY_NAME}, (SELECT count(*)::int FROM proposal_ops o WHERE o.proposal_id = p.id) AS op_count,
            (SELECT name FROM accounts a WHERE a.id = p.author_id) AS author_name,
            (SELECT name FROM accounts a WHERE a.id = p.decided_by) AS decider_name
       FROM proposals p
      WHERE p.brain_id = $1${filter} AND ($2::timestamptz IS NULL OR (p.created_at, p.id) ${o.order === 'oldest' ? '>' : '<'} ($2, $3))
      ORDER BY p.created_at ${o.order === 'oldest' ? 'ASC, p.id ASC' : 'DESC, p.id DESC'} LIMIT $4`,
    params,
  )
  const totalArgs: unknown[] = [brain.id]
  let totalFilter = ''
  if (status !== 'all') {
    totalArgs.push(status)
    totalFilter += ` AND p.status = $${totalArgs.length}`
  }
  if (o.mine) {
    totalArgs.push(ctx.who.accountId)
    totalFilter += ` AND p.author_id = $${totalArgs.length}`
  }
  const total = await ctx.db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM proposals p WHERE p.brain_id = $1${totalFilter}`,
    totalArgs,
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const now = ctx.clock()
  const out: PageOf<InboxItem> & { counts?: Record<ProposalStatus, number> } = {
    items: page.map((r) => inboxItemOf(r, now)),
    total: total?.n ?? 0,
    next: rows.length > limit && last ? encode(last.created_at as Date, String(last.id)) : null,
  }
  if (!c) {
    const by = await ctx.db.query<{ status: string; n: number }>(
      `SELECT p.status, count(*)::int AS n FROM proposals p
        WHERE p.brain_id = $1${o.mine ? ' AND p.author_id = $2' : ''} GROUP BY p.status`,
      o.mine ? [brain.id, ctx.who.accountId] : [brain.id],
    )
    out.counts = Object.fromEntries(
      PROPOSAL_STATUSES.map((st) => [st, by.find((r) => r.status === st)?.n ?? 0]),
    ) as Record<ProposalStatus, number>
  }
  return out
}

export async function withdrawProposal(ctx: Ctx, id: string): Promise<Proposal> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row } = await inTurn(c, async (lock) => {
      const { row } = await loadProposal(c, id, lock)
      // Withdrawing is a write: the same bar as proposing (a read-only key or an archived brain cannot).
      const { brain, role } = await inBrain(c, { id: String(row.brain_id) }, lock ? 'share' : null)
      await allow(c, 'wiki.propose', { role, brainStatus: brain.status }, brain.id)
      if (row.author_id !== ctx.who.accountId) {
        throw new AppError(
          403,
          'forbidden',
          'Only the author of a proposal can withdraw it.',
          'Ask its author.',
        )
      }
      return { row, brain }
    })
    if (row.status !== 'pending') {
      throw conflict(
        'proposal_decided',
        `This proposal is ${row.status}; only a pending one can be withdrawn.`,
        'Nothing to do.',
      )
    }
    const out = await db.one(
      `UPDATE proposals AS p SET status = 'withdrawn' WHERE id = $1 RETURNING *, ${PROPOSAL_KEY_NAME}`,
      [id],
    )
    await emit(db, c, {
      brainId: String(row.brain_id),
      kind: 'proposal.withdrawn',
      targetId: id,
      label: String(row.title),
    })
    return proposalOf(out as Row, ctx.clock())
  })
}
