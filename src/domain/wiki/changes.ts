// The changes of a wiki (spec learning-memory A1, A2; plan §2.4): every one that a curator in the web did not make by hand
// — a proposal applied at once, a key's direct write, a key's decision on parts that waited — is recorded as one change
// with its parts, one per page it touched, and what each page was before (the snapshot of the one writer of pages), so it
// can be undone from the log. It is accepted on arrival (spec rsc-brain-trust-valid-keys): it waits for nobody.
import { can, type Role } from '../../auth/can.ts'
import { actorOf } from '../../auth/principal.ts'
import { AppError, conflict, denied, notFound } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Db, Row } from '../../db/db.ts'
import { allow, type Brain, brainWith, type Ctx, curatorInWeb, inBrain, personInWeb } from '../context.ts'
import { webCorrection } from '../entries.ts'
import { decode, encode, PAGE, type Page as PageOf } from '../listing.ts'
import { countInSleep } from '../sleep.ts'
import type { Merged, PageBefore, Revised } from './apply.ts'
import { changesInNotes } from './chain.ts'
import { keepMarks, type Mark } from './cleanup-marks.ts'
import { type Guard, keepProtection } from './cleanup-protection.ts'
import type { Op, Source } from './model.ts'
import {
  bodyDiff,
  COMPARED,
  type Compared,
  changedFields,
  dependencies,
  type SourceEntry,
  sourceEntriesOf,
} from './review.ts'
import { hasPermission, keyName } from './writers.ts'

// Records a change, inside the caller's transaction, right after the writer applied it. A curator in the web records
// nothing: null. Otherwise (an agent, a key, a contributor in the web) the change's id, for the answer's «undo».
export async function recordChange(
  db: Db,
  ctx: Ctx,
  c: {
    brainId: string
    logId: string
    proposalId?: string | null
    before: PageBefore[]
    revised: Revised[]
    marks: Mark[] | null
    guards: Guard[]
    merged: Merged[]
    // An undo, and the change it undoes: a page it puts in force again has all its sources from it, as when it was made.
    undo?: Row
  },
): Promise<string | null> {
  if (c.revised.length === 0 || (await curatorInWeb(db, ctx, c.brainId))) return null
  const id = newId('chg')
  const now = ctx.clock()
  const sleepId = await countInSleep({ ...ctx, db }, c.brainId, c.revised, c.undo)
  await db.query(
    `INSERT INTO wiki_changes (id, brain_id, log_id, proposal_id, actor_id, credential_id, key_name, ref, created_at, sleep_id,
       sleep_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             CASE WHEN $10::text IS NOT NULL THEN (SELECT count(*) + 1 FROM wiki_changes WHERE sleep_id = $10) END)`,
    [
      id,
      c.brainId,
      c.logId,
      c.proposalId ?? null,
      ctx.who.accountId,
      ctx.who.credential.id,
      (await keyName(db, ctx)).slice(0, 200),
      ctx.who.credential.ref?.slice(0, 200) ?? null,
      now,
      sleepId,
    ],
  )
  if (sleepId !== null && c.marks)
    await keepMarks(db, c.brainId, sleepId, id, c.marks, now, {
      merged: c.merged,
      undid: c.undo ? String(c.undo.id) : null,
    })
  await keepProtection(db, c.brainId, id, c.guards)
  const last = new Map<string, Revised>()
  const first = new Map<string, Revised>()
  for (const r of c.revised) {
    last.set(r.pageId, r)
    if (!first.has(r.pageId)) first.set(r.pageId, r)
  }
  const states = await afterStates(db, [...last.keys()])
  // One part per page the change revised, in the order the writer first locked them.
  let part = 0
  for (const b of c.before) {
    const after = last.get(b.pageId)
    if (!after) continue
    const now = await db.query<{ address: string }>('SELECT address FROM page_addresses WHERE page_id = $1', [
      b.pageId,
    ])
    const had = new Set(b.addresses)
    const added = now.map((a) => a.address).filter((a) => !had.has(a))
    const sourcesNow = await db.query<{ entry_id: string }>(
      'SELECT entry_id FROM page_sources WHERE page_id = $1 AND entry_id IS NOT NULL',
      [b.pageId],
    )
    let sourcesBefore = new Set<string>()
    if (b.revision !== null && !(c.undo && b.status !== 'current' && b.status !== 'stale')) {
      const r = await db.one<{ sources: Source[] }>(
        'SELECT sources FROM page_revisions WHERE page_id = $1 AND revision = $2',
        [b.pageId, b.revision],
      )
      sourcesBefore = new Set((r?.sources ?? []).flatMap((s) => ('entryId' in s ? [s.entryId] : [])))
    }
    const sourcesAdded = sourcesNow.map((s) => s.entry_id).filter((e) => !sourcesBefore.has(e))
    // The links into the page as the change left them: with those before, the exact delta an undo takes back (round 2).
    const linksAfter = await db.query<{ from_page: string; kind: string }>(
      'SELECT from_page, kind FROM page_links WHERE to_page = $1 ORDER BY from_page, kind',
      [b.pageId],
    )
    // The rest of the state the change left the page in: an undo compares it with the page now (replanteo of CA-A10).
    const state = states.get(b.pageId) as AfterState
    await db.query(
      `INSERT INTO wiki_change_parts (change_id, part, op_index, page_id, created, revision_before, revision_after,
         address_before, address_after, status_before, superseded_by_before, addresses_before, addresses_added,
         links_in_before, sources_added, links_in_after, status_after, superseded_by_after, addresses_after,
         links_out_after, links_out_before)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        id,
        part,
        first.get(b.pageId)?.index ?? null,
        b.pageId,
        b.created,
        b.revision,
        after.revision,
        b.created ? null : b.address,
        after.address,
        b.status,
        b.supersededBy,
        JSON.stringify(b.addresses),
        JSON.stringify(added),
        JSON.stringify(b.linksIn),
        JSON.stringify(sourcesAdded),
        JSON.stringify(linksAfter.map((l) => ({ fromPage: l.from_page, kind: l.kind }))),
        state.status,
        state.supersededBy,
        JSON.stringify(state.addresses),
        JSON.stringify(state.linksOut),
        sleepId === null || b.created
          ? null
          : JSON.stringify([
              ...linksOutBefore(b, c.before),
              ...b.mentions.map((address) => ({ kind: 'mentions', address })),
            ]),
      ],
    )
    part += 1
  }
  await db.query('UPDATE wiki_log SET change_id = $2 WHERE id = $1', [c.logId, id])
  return id
}

// Where the links of a page led before a change. Each page was looked at when the change first needed it, and what the change
// did before to others (a merge) may have moved links of this one: a link between two of them is as the first one looked at
// had it, for nothing changes a link without looking at one of its ends.
function linksOutBefore(b: PageBefore, all: PageBefore[]): PageBefore['linksOut'] {
  const sooner = all.slice(0, all.indexOf(b))
  const its = new Set(sooner.map((x) => x.pageId))
  return [
    ...b.linksOut.filter((l) => !its.has(l.toPage)),
    ...sooner.flatMap((x) =>
      x.linksIn.filter((l) => l.fromPage === b.pageId).map((l) => ({ toPage: x.pageId, kind: l.kind })),
    ),
  ]
}

// An undo keeps how all its pages were before the first of them was put back, so that the undo of all of it gives a page that
// was merged its address back to the one that had taken it in. But each was put back over what the ones before it did, and a
// page undone without those finds it done: what they gave their pages (an address, links) is theirs still. The same for an
// address that a page of no part of it has taken since. Changes the rows of the parts of an undo to what each of those in
// `going` found. In a Sleep the pages of a merge go together (partsOf), and all is as it was before.
export async function asEachFound(
  db: Db,
  brainId: string,
  undos: { change: Row; rows: Row[]; going: ReadonlySet<number> }[],
): Promise<void> {
  type L = { fromPage: string; kind: string }
  const given = (rows: Row[]) => new Set(rows.flatMap((r) => (r.addresses_added as string[] | null) ?? []))
  const some = undos.filter((u) => u.change.sleep_id == null && given(u.rows).size > 0)
  if (some.length === 0) return
  const kinds = await db.query<{ id: string }>(
    "SELECT id FROM wiki_log WHERE id = ANY($1) AND kind = 'undo'",
    [some.map((u) => u.change.log_id)],
  )
  const its = some.filter((u) => kinds.some((l) => l.id === u.change.log_id))
  if (its.length === 0) return
  const holders = new Map(
    (
      await db.query<{ address: string; page_id: string }>(
        'SELECT address, page_id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)',
        [brainId, its.flatMap((u) => [...given(u.rows)])],
      )
    ).map((r) => [r.address, r.page_id]),
  )
  for (const { rows, going } of its) {
    const pages = new Set(rows.map((r) => String(r.page_id)))
    const ofOthers = (a: string) => holders.has(a) && !pages.has(holders.get(a) as string)
    for (const r of rows.filter((x) => going.has(Number(x.part)))) {
      const sooner = rows.filter((x) => Number(x.part) < Number(r.part))
      const stay = sooner.filter((x) => !going.has(Number(x.part)))
      const [theirs, all] = [given(stay), given(sooner)]
      r.addresses_before = ((r.addresses_before as string[] | null) ?? []).filter(
        (a) => !theirs.has(a) && !(all.has(a) && ofOthers(a)),
      )
      const after = r.links_in_after as L[] | null
      if (!after) continue
      // Nothing is written by this: the links between pages of the change are not put back from here. It is for the check of
      // the pages of the change that link to it, or did (undo.ts): one whose link the undo had taken off already when it came
      // to this page did not link to it, so it may have been written since, as in v0.23.0.
      const from = new Set(stay.map((x) => String(x.page_id)))
      r.links_in_before = [
        ...((r.links_in_before as L[] | null) ?? []).filter((l) => !from.has(l.fromPage)),
        ...after.filter((l) => from.has(l.fromPage)),
      ]
    }
  }
}

// What a change of a Sleep kept of where the links of a page led: the typed ones, by page, and the addresses it mentioned. Null
// when it kept nothing.
export function keptLinks(row: Row): { typed: PageBefore['linksOut']; mentions: string[] } | null {
  const all = row.links_out_before as (PageBefore['linksOut'][number] & { address?: string })[] | null
  return (
    all && {
      typed: all.filter((l) => l.address === undefined),
      mentions: all.flatMap((l) => l.address ?? []),
    }
  )
}

// The state of a page an undo compares (replanteo of CA-A10): status, what supersedes it, its addresses and its links
// out (kind and the page, or the address of a mention that names no page), each sorted.
export type AfterState = {
  status: string
  supersededBy: string | null
  addresses: string[]
  linksOut: string[]
}
export async function afterStates(db: Db, pageIds: string[]): Promise<Map<string, AfterState>> {
  const rows = await db.query<Row>(
    `SELECT p.id, p.status, p.superseded_by,
            ARRAY(SELECT address FROM page_addresses WHERE page_id = p.id ORDER BY address) AS addresses,
            ARRAY(SELECT kind || ' ' || coalesce(to_page, '@' || to_address) AS k FROM page_links WHERE from_page = p.id ORDER BY 1) AS out
       FROM pages p WHERE p.id = ANY($1)`,
    [pageIds],
  )
  return new Map(
    rows.map((p) => [
      String(p.id),
      {
        status: String(p.status),
        supersededBy: p.superseded_by == null ? null : String(p.superseded_by),
        addresses: p.addresses as string[],
        linksOut: p.out as string[],
      },
    ]),
  )
}

// What a correction left by a return or an undo says of it, in its own words: teach() ends with it.
export const RETURNED = (proposalId: string) => `Returned operations of proposal ${proposalId}: `
export const UNDONE = (changeId: string) => `Undone parts of change ${changeId}: `

// The corrections the returns of a proposal and the undos of its changes left, told by how they were written, whatever
// anyone edited since: they refer to the proposal or to a change of it, and say it in teach()'s words, whatever ids those
// hold (an import may have given the proposal another, and brings no changes). Any other that only names the proposal or
// a change of it, written by a person or relayed by a service, is somebody else's, and is not here.
const TAUGHT = `\n\n(${RETURNED('prp_[0-9a-f]{12}')}|${UNDONE('chg_[0-9a-f]{12}')})`
export async function taughtBy(
  db: Db,
  brainId: string,
  proposalId: string,
  changes: string[],
): Promise<string[]> {
  // Every reference is one of them. Joined and not compared one with one: an import can bring many of both.
  const rows = await db.query<{ id: string }>(
    `SELECT e.id FROM entries e JOIN entry_revisions r ON r.entry_id = e.id AND r.revision = 1
       CROSS JOIN LATERAL unnest(r.refs) said(ref)
       LEFT JOIN (SELECT DISTINCT unnest($2::text[]) AS ref) its ON its.ref = said.ref
      WHERE e.brain_id = $1 AND e.type = 'correction' AND e.state <> 'purged' AND r.content ~ $3
      GROUP BY e.id HAVING bool_and(its.ref IS NOT NULL)`,
    [brainId, [proposalId, ...changes, ...(await changesInNotes(db, proposalId))], TAUGHT],
  )
  return rows.map((r) => r.id)
}

// A returned or undone part becomes a person's correction that applies to whoever proposed (spec B2, CA8; spec
// learning-memory A2, CA-A25): the agent learns why. `byKey`: a key with the wiki write permission decided.
export async function teach(
  ctx: Ctx,
  brainId: string,
  who: { authorId: string; agent: string | null; title: string; ref: string },
  comment: string,
  what: string,
  byKey: boolean,
  title = `Returned: ${who.title}`,
) {
  const author = await ctx.db.one<{ name: string }>('SELECT name FROM accounts WHERE id = $1', [who.authorId])
  const appliesTo = String(who.agent ?? author?.name ?? 'the proposer').slice(0, 80)
  return webCorrection(
    ctx,
    ctx.db,
    brainId,
    {
      title: title.slice(0, 200),
      content: `${comment}\n\n${what}`.slice(0, 32_000),
      appliesTo,
      refs: [who.ref],
    },
    { decidedByKey: byKey },
  )
}

// «kept» (by a person) and «kept_by_agent» are history: what somebody reviewed before v0.16.
export type ChangeState = 'accepted' | 'kept' | 'kept_by_agent' | 'undone' | 'partly_undone'
export const CHANGE_STATES: readonly ChangeState[] = [
  'accepted',
  'kept',
  'kept_by_agent',
  'undone',
  'partly_undone',
]

export type ChangeView = {
  id: string
  at: string
  actor: { id: string; name: string }
  keyName: string | null
  ref: string | null
  proposalId: string | null
  title: string
  parts: number
  state: ChangeState
  decidedBy: string | null
  decidedAt: string | null
  // The pages it touched, at their address now, with the operation that touched each (usability T1, M1).
  pages: { address: string; op: string | null }[]
  // Why it was undone, and the correction that became (usability T1, M5); null otherwise or once purged.
  comment: string | null
  correction: string | null
  // The agent that kept it, before v0.16: what it is called, whose key, its name then, why (null once purged) and when. It
  // is history; null when no agent did.
  agentReview: {
    agent: string
    account: { id: string; name: string }
    keyName: string
    reason: string | null
    at: string
  } | null
}

// A service is the agent itself; a person's key is the agent it was made for, by the key's name.
const VIEW = `SELECT c.*, a.name AS actor_name, ra.name AS agent_reviewed_name,
       CASE WHEN ra.kind = 'service' THEN ra.name ELSE c.agent_reviewed_key END AS agent_name, coalesce(p.title, l.summary) AS title,
       (SELECT count(*)::int FROM wiki_change_parts x WHERE x.change_id = c.id) AS part_count,
       (SELECT coalesce(json_agg(json_build_object('address', pg.address,
                 'op', coalesce(po.op->>'op', CASE WHEN x.created THEN 'create' END)) ORDER BY x.part), '[]')
          FROM wiki_change_parts x JOIN pages pg ON pg.id = x.page_id
          LEFT JOIN proposal_ops po ON po.proposal_id = c.proposal_id AND po.idx = x.op_index
         WHERE x.change_id = c.id) AS touched
  FROM wiki_changes c JOIN accounts a ON a.id = c.actor_id JOIN wiki_log l ON l.id = c.log_id
  LEFT JOIN accounts ra ON ra.id = c.agent_reviewed_by
  LEFT JOIN proposals p ON p.id = c.proposal_id`

const viewOf = (r: Row): ChangeView => ({
  id: String(r.id),
  at: (r.created_at as Date).toISOString(),
  actor: { id: String(r.actor_id), name: String(r.actor_name) },
  keyName: r.key_name == null ? null : String(r.key_name),
  ref: r.ref == null ? null : String(r.ref),
  proposalId: r.proposal_id == null ? null : String(r.proposal_id),
  title: String(r.title),
  parts: Number(r.part_count),
  state: r.state as ChangeState,
  decidedBy: r.decided_by == null ? null : String(r.decided_by),
  decidedAt: r.decided_at == null ? null : (r.decided_at as Date).toISOString(),
  pages: (r.touched as { address: string; op: string | null }[]) ?? [],
  comment: r.comment == null ? null : String(r.comment),
  correction: r.correction_id == null ? null : String(r.correction_id),
  agentReview:
    r.agent_reviewed_at == null
      ? null
      : {
          agent: String(r.agent_name),
          account: { id: String(r.agent_reviewed_by), name: String(r.agent_reviewed_name) },
          keyName: String(r.agent_reviewed_key),
          reason: r.agent_reviewed_reason == null ? null : String(r.agent_reviewed_reason),
          at: (r.agent_reviewed_at as Date).toISOString(),
        },
})

// Who reads the changes (plan §2.5): the curators, in the web and through their keys, and the keys a curator let write to
// the wiki. A reader, and a contributor without the permission, are told no; outside the brain, they do not exist.
export const CHANGES_ARE_FOR_CURATORS = [
  'The changes of the wiki are for the curators of the brain and the keys they let write to it.',
  'Ask a curator of the brain to look at it, or to give your key the permission to write to the wiki.',
] as const
async function mayRead(ctx: Ctx, brain: Brain, role: string): Promise<void> {
  if (role === 'curator') return
  if (ctx.who.credential.kind !== 'web' && (await hasPermission(ctx.db, brain.id, ctx.who.credential))) {
    await allow(ctx, 'wiki.propose', { role: role as 'contributor', brainStatus: brain.status }, brain.id)
    return
  }
  throw denied(...CHANGES_ARE_FOR_CURATORS)
}

// What the log says of the changes to whoever reads it: whether they may read them, and whether they may undo them now.
export async function mayWithChanges(
  ctx: Ctx,
  brain: Brain,
  role: Role,
): Promise<{ read: boolean; undo: boolean }> {
  const web = personInWeb(ctx)
  const keyMay = !web && (await hasPermission(ctx.db, brain.id, ctx.who.credential))
  const facts = { role, brainStatus: brain.status }
  const undo = (web || keyMay) && can(actorOf(ctx.who), keyMay ? 'wiki.propose' : 'wiki.decide', facts).ok
  return { read: role === 'curator' || undo, undo }
}

// A change by its id: the brain it belongs to is resolved first, and someone outside it gets the same 404 as for an id
// that does not exist (P4; plan §8.3 H2).
export async function changeOf(
  ctx: Ctx,
  id: string,
  lock = false,
): Promise<{ row: Row; brain: Brain; role: string }> {
  const row = await ctx.db.one(`SELECT * FROM wiki_changes WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!row) throw notFound('change')
  const { brain, role } = await brainWith(ctx, 'change', row.brain_id, lock ? 'share' : null)
  return { row, brain, role }
}

// Who undoes a change: a curator in the web, or a key a curator let write to the wiki. The permission is held until the
// transaction ends (`lock`), so taking it back counts at once.
export async function mayUndoChange(
  ctx: Ctx,
  id: string,
  lock: boolean,
): Promise<{ row: Row; brain: Brain; role: string }> {
  const at = await changeOf(ctx, id, lock)
  await mayUndoIn(ctx, at, lock)
  return at
}
export async function mayUndoIn(ctx: Ctx, at: { brain: Brain; role: string }, lock: boolean): Promise<void> {
  const byKey = !personInWeb(ctx)
  if (byKey && !(await hasPermission(ctx.db, at.brain.id, ctx.who.credential, lock)))
    throw new AppError(
      403,
      'web_only',
      'Undoing a change happens in the web, or with a key that may write to the wiki.',
      'Open the log of the wiki in the rsc-brain web as a curator; or ask a curator to give this key the permission to write to the wiki.',
    )
  await allow(
    ctx,
    byKey ? 'wiki.propose' : 'wiki.decide',
    { role: at.role as 'curator', brainStatus: at.brain.status },
    at.brain.id,
  )
}

export async function listChanges(
  ctx: Ctx,
  slug: string,
  o: { state?: ChangeState | 'all'; cursor?: string; limit?: number; since?: string },
): Promise<PageOf<ChangeView>> {
  const { brain, role } = await inBrain(ctx, { slug })
  await mayRead(ctx, brain, role)
  const state = o.state ?? 'all'
  const c = decode(o.cursor)
  const limit = o.limit ?? PAGE.default
  const params: unknown[] = [brain.id, c?.at ?? null, c?.id ?? '', limit + 1]
  let filter = ''
  if (state !== 'all') {
    params.push(state)
    filter = ` AND c.state = $${params.length}`
  }
  if (o.since !== undefined) {
    params.push(o.since)
    filter += ` AND c.created_at >= $${params.length}::timestamptz`
  }
  const rows = await ctx.db.query(
    `${VIEW} WHERE c.brain_id = $1${filter} AND ($2::timestamptz IS NULL OR (c.created_at, c.id) < ($2, $3))
      ORDER BY c.created_at DESC, c.id DESC LIMIT $4`,
    params,
  )
  const totalParams: unknown[] = [brain.id]
  let totalFilter = ''
  if (state !== 'all') {
    totalParams.push(state)
    totalFilter += ` AND c.state = $${totalParams.length}`
  }
  if (o.since !== undefined) {
    totalParams.push(o.since)
    totalFilter += ` AND c.created_at >= $${totalParams.length}::timestamptz`
  }
  const total = await ctx.db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM wiki_changes c WHERE c.brain_id = $1${totalFilter}`,
    totalParams,
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    items: page.map(viewOf),
    total: total?.n ?? 0,
    next: rows.length > limit && last ? encode(last.created_at as Date, String(last.id)) : null,
  }
}

export type ChangePart = {
  part: number
  op: string | null
  address: string
  // What the page was called once the change was made; null when it went with a purge.
  title: string | null
  revisionBefore: number | null
  revisionAfter: number
  created: boolean
  dependsOn: number[]
  diff: string
  state: 'applied' | 'undone'
  // The operation that made it, in its own words (usability T1, M2): its reason, and for a link, move, merge or status
  // what it linked, where it moved, what it took in, the status it set. Null for a part with no operation known.
  operation: PartOperation | null
  // What it changed besides the body, each before and after, and only what changed. A new page has nothing before. The sources name entries by id: `sourceEntries`.
  fields: ChangedField[]
}
// `purged`: a revision of the part was purged, so whether this changed, and from what to what, is gone.
export type ChangedField = {
  field: Compared | 'supersededBy' | 'address'
  before: unknown
  after: unknown
  purged?: true
}
export type PartOperation = {
  op: string
  reason: string | null
  kind?: string
  to?: string
  from?: string
  status?: string
}

function operationOf(o: Op | undefined, addressBefore: string | null): PartOperation | null {
  if (!o) return null
  const x = o as Op & { reason?: string; kind?: string; to?: string; from?: string; status?: string }
  const out: PartOperation = { op: x.op, reason: x.reason ?? null }
  if (x.op === 'link' || x.op === 'unlink') Object.assign(out, { kind: x.kind, to: x.to })
  if (x.op === 'move') Object.assign(out, { from: addressBefore ?? x.address, to: x.to })
  if (x.op === 'merge') Object.assign(out, { from: x.from })
  if (x.op === 'status') Object.assign(out, { status: x.status })
  return out
}

type Revision = Record<Compared, unknown> & {
  revision: number
  body: string
  purged_at: Date | null
  links: { to: string }[]
}
// What a purge takes from a revision (purge.ts); its type, status and address stay.
const PURGED: readonly Compared[] = ['title', 'summary', 'tags', 'sources', 'links']
const isEmpty = (v: unknown) => v === '' || (Array.isArray(v) && v.length === 0)

// The fields of a part, from the revisions it goes between and what the part itself keeps (address, what supersedes it).
function fieldsOf(
  r: Row,
  before: Revision | undefined,
  after: Revision | undefined,
  purged: boolean,
): ChangedField[] {
  const out: ChangedField[] = []
  const created = Boolean(r.created)
  const changed = new Set(after ? changedFields(created ? null : (before ?? null), after) : [])
  for (const field of COMPARED) {
    if (purged && PURGED.includes(field)) out.push({ field, before: null, after: null, purged: true })
    else if (created) {
      // Of a new page, what it holds; that it is current goes without saying.
      const v = after?.[field]
      if (changed.has(field) && !isEmpty(v) && !(field === 'status' && v === 'current'))
        out.push({ field, before: null, after: v })
    } else if (changed.has(field)) out.push({ field, before: before?.[field] ?? null, after: after?.[field] })
  }
  // Recorded with the state the change left, since v0.8.0.
  if (r.status_after != null && (r.superseded_before ?? null) !== (r.superseded_after ?? null))
    out.push({
      field: 'supersededBy',
      before: r.superseded_before ?? null,
      after: r.superseded_after ?? null,
    })
  if (!created && r.address_before !== r.address_after)
    out.push({ field: 'address', before: r.address_before, after: r.address_after })
  return out
}

// The parts of a change and what each needs to stay (plan §2.5): a part needs the parts of the same operation (a merge,
// a «supersedes» link: one gesture, several pages), the parts that created a page it links to, and — for a proposal —
// the parts of the operations its own operation needed (dependencies of a proposal). An undo keeps no operations, and what
// two pages gave each other in it (an address, being superseded by the other) ties them too: in one of a Sleep, so that it
// can be undone whole after.
export async function partsOf(
  db: Db,
  row: Row,
): Promise<(ChangePart & { pageId: string; opIndex: number | null })[]> {
  const rows = await db.query(
    `SELECT x.*, b.address AS superseded_before, a.address AS superseded_after
       FROM wiki_change_parts x LEFT JOIN pages b ON b.id = x.superseded_by_before
       LEFT JOIN pages a ON a.id = x.superseded_by_after WHERE x.change_id = $1 ORDER BY x.part`,
    [row.id],
  )
  const ops =
    row.proposal_id == null
      ? new Map<number, Op>()
      : new Map(
          (
            await db.query<{ idx: number; op: Op }>(
              'SELECT idx, op FROM proposal_ops WHERE proposal_id = $1',
              [row.proposal_id],
            )
          ).map((o) => [Number(o.idx), o.op]),
        )
  const opDeps = ops.size
    ? dependencies([...ops.keys()].sort((a, b) => a - b).map((i) => ops.get(i) as Op))
    : []
  type Built = {
    part: ChangePart & { pageId: string }
    links: Set<string>
    opIndex: number | null
    had: string[]
    has: string[]
    under: unknown[]
  }
  const gave = (a: Built, b: Built) =>
    row.sleep_id != null &&
    (a.had.some((x) => b.has.includes(x)) ||
      b.had.some((x) => a.has.includes(x)) ||
      a.under.includes(b.part.pageId) ||
      b.under.includes(a.part.pageId))
  const built: Built[] = []
  for (const r of rows) {
    const revs = await db.query<Revision>(
      `SELECT revision, type, title, summary, body, tags, status, sources, links, purged_at
         FROM page_revisions WHERE page_id = $1 AND revision = ANY($2)`,
      [r.page_id, [r.revision_before ?? -1, r.revision_after]],
    )
    const before = revs.find((x) => x.revision === r.revision_before)
    const after = revs.find((x) => x.revision === Number(r.revision_after))
    const purged = Boolean(before?.purged_at) || !after || Boolean(after.purged_at)
    const opIndex = r.op_index == null ? null : Number(r.op_index)
    built.push({
      links: new Set((after?.links ?? []).map((l) => l.to)),
      opIndex,
      had: (r.addresses_before as string[] | null) ?? [],
      has: (r.addresses_after as string[] | null) ?? [],
      under: [r.superseded_by_before, r.superseded_by_after],
      part: {
        pageId: String(r.page_id),
        part: Number(r.part),
        op: opIndex == null ? null : (ops.get(opIndex)?.op ?? null),
        address: String(r.address_after),
        title: purged || !after ? null : String(after.title),
        revisionBefore: r.revision_before == null ? null : Number(r.revision_before),
        revisionAfter: Number(r.revision_after),
        created: Boolean(r.created),
        dependsOn: [],
        diff: purged ? 'purged' : bodyDiff(before?.body ?? '', after?.body ?? ''),
        state: r.state as 'applied' | 'undone',
        operation: operationOf(
          opIndex == null ? undefined : ops.get(opIndex),
          r.address_before == null ? null : String(r.address_before),
        ),
        fields: fieldsOf(r, before, after, purged),
      },
    })
  }
  for (const a of built) {
    const needOps = new Set(a.opIndex == null ? [] : (opDeps[a.opIndex] ?? []))
    a.part.dependsOn = built
      .filter(
        (b) =>
          b !== a &&
          ((a.opIndex != null && b.opIndex === a.opIndex) ||
            (b.part.created && a.links.has(b.part.address)) ||
            gave(a, b) ||
            (b.opIndex != null && needOps.has(b.opIndex))),
      )
      .map((b) => b.part.part)
  }
  return built.map((b) => ({ ...b.part, opIndex: b.opIndex }))
}

// A change, read again.
export async function viewOfChange(db: Db, id: string): Promise<ChangeView> {
  return viewOf((await db.one(`${VIEW} WHERE c.id = $1`, [id])) as Row)
}

export type ChangeDetail = {
  change: ChangeView
  parts: ChangePart[]
  // The journal entries among the sources it changed, named as the reader may read them, as a proposal's review does: a
  // forgotten one keeps its words only for a curator, a purged one for nobody.
  sourceEntries: SourceEntry[]
}

// The change as it is read.
export async function changeDetail(db: Db, row: Row, curator: boolean): Promise<ChangeDetail> {
  const parts = (await partsOf(db, row)).map(({ pageId: _p, opIndex: _o, ...p }) => p)
  const sources = parts.flatMap((p) =>
    p.fields.flatMap((f) =>
      f.field === 'sources' ? [f.before, f.after].flatMap((x) => (x as Source[] | null) ?? []) : [],
    ),
  )
  return {
    change: await viewOfChange(db, String(row.id)),
    parts,
    sourceEntries: await sourceEntriesOf(db, String(row.brain_id), sources, curator),
  }
}

// The change is not as whoever decides on it saw it: nothing is done, and they get what is there now.
export async function changedSince(
  db: Db,
  row: Row,
  role: string | null,
  why: string,
  next: string,
): Promise<AppError> {
  const err = conflict('change_changed', why, next)
  err.current = await changeDetail(db, row, role === 'curator')
  return err
}

export async function getChange(ctx: Ctx, id: string): Promise<ChangeDetail> {
  const { row, brain, role } = await changeOf(ctx, id)
  await mayRead(ctx, brain, role)
  return changeDetail(ctx.db, row, role === 'curator')
}
