// The one writer of wiki pages (spec B2). An approved proposal, a curator's direct edit and going back
// to a revision all come through here, inside the caller's transaction: every operation applies, or
// the error rolls everything back (CA5). Each change leaves a revision of the page it changed, with
// its sources and typed links as they stood, and the whole call leaves one line in the log.
import { AppError } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Db, Row } from '../../db/db.ts'
import { type Ctx, curatorInWeb } from '../context.ts'
import { emit } from '../events.ts'
import { errorsBroughtBack, lockItems, takeBackErrors } from '../evidence.ts'
import { noteWikiWrite } from '../sessions.ts'
import { type Before, lift, marksByHand } from '../undone-sources.ts'
import { type Mark, marksNow } from './cleanup-marks.ts'
import { type Guard, passProtection } from './cleanup-protection.ts'
import { citedCorrections } from './corrected.ts'
import type { HealthKind } from './health-todo.ts'
import { type LinkKind, mentionsOf, type Op, type Source, sourceKey } from './model.ts'
import { uses } from './review.ts'
import { wikiTurn } from './turn.ts'
import { keyName } from './writers.ts'

export class ApplyError extends AppError {
  constructor(index: number | undefined, message: string) {
    super(
      409,
      'apply_failed',
      index === undefined ? message : `Operation ${index}: ${message}`,
      'Nothing was applied. Correct the operation, or return it to its author.',
    )
  }
}

// Undoing a change (spec learning-memory A2, R7; plan §2.5): put one page back as the change found it — its content,
// sources and links out of the revision before, its status, its address and every address row, and the typed links into
// it — or, for a page the change created, retire it and free its address (M7). Internal: never accepted from clients
// (readOp knows no «restore»); only undo.ts builds it.
export type RestoreOp = {
  op: 'restore'
  address: string
  reason: string
  pageId: string
  created: boolean
  revisionBefore: number | null
  addressBefore: string | null
  statusBefore: string | null
  supersededByBefore: string | null
  addressesBefore: string[]
  addressesAdded: string[]
  linksInBefore: { fromPage: string; kind: LinkKind }[]
  // The links into it as the change left them (null for a change recorded before round 2: nothing is taken back). The
  // undo is the exact inverse of that delta, never a guess from the other pages of the change (review round 2, V1–V2).
  linksInAfter: { fromPage: string; kind: LinkKind }[] | null
  // Put back the links into it from pages outside the change: only when undo.ts found them exactly as the change left
  // them (nothing changed since); never for a page undone with «overwrite» (replanteo of CA-A10).
  restoreIncoming: boolean
  // Every page of the change: an address goes back only from one of them (review round 1, U4).
  changePages: string[]
  // Who held each address before the change, among the pages undone with it: a link out named by address goes to that
  // page even while another page undone in the same call still holds the address (two merges undone together).
  ownersBefore: Record<string, string>
  // Its typed links out as the change found them, when it kept them (those of a Sleep): then its revision is not asked, which
  // names them by addresses that may be of others, or of nobody, since.
  linksOutBefore: { toPage: string; kind: LinkKind }[] | null
  // The addresses its text mentioned then, also only when they were kept. The text does not say it: the address a page had when
  // it was written is no link of it, though it moved since; and one that was taken away has none.
  mentionsBefore: string[] | null
  note: string
}
export type ApplyItem = { op: Op | RestoreOp; index?: number; corrected?: boolean; baseReviewed?: boolean }
export type ApplyMeta = {
  // 'write': a key with the permission wrote it directly (spec v0.6).
  // 'undo': a change undone (spec learning-memory A2).
  kind: 'proposal' | 'direct' | 'revert' | 'write' | 'undo'
  proposalId?: string
  summary: string
  // Why, for a change by hand or a restore (a proposal keeps its reasons on itself and its operations).
  reason?: string
  // The key that wrote it directly, by its name then (spec v0.6 «escrito directamente por <clave>»).
  keyName?: string
  // The entries the caller will mark besides those the operations cite: locked with the rest of them.
  entries?: Iterable<string>
  // A maintenance pass: an approved maintenance proposal or a write marked as one (spec v0.6 «Limpieza diaria»).
  maintenance?: boolean
  // Only to see what it would do: it is undone right after. `taken`: the operations that take off what a person marked.
  check?: true
  taken?: Set<number | undefined>
  // The pages, by their ids, that the permission of a person covers in a cleanup (wiki/permit.ts): what somebody marked of them
  // may go, when all the pages of the mark are of these.
  granted?: ReadonlySet<string>
  // With it, no page stops citing the correction of a person that it cites: it would be about that page no more, and nobody was
  // asked that. `dropped`: only to see, the operations that would do it. `mayDrop`: whoever approves may, without the permission.
  dropped?: Set<number | undefined>
  mayDrop?: boolean
}
export type Merged = { from: string; into: string }
export type Revised = { index?: number; pageId: string; address: string; revision: number }

// What a page was before a call changed it, taken the first time the call locks it (spec learning-memory A2, plan §2.4):
// what an exact undo puts back. A merge moves addresses and incoming links of other pages without a revision there,
// and a revision does not keep the status, so they are kept here. Never the text of a page: that stays in
// page_revisions, where a purge reaches it. `revision` is null for a page the call created.
export type PageBefore = {
  pageId: string
  revision: number | null
  address: string
  status: string | null
  supersededBy: string | null
  addresses: string[]
  linksIn: { fromPage: string; kind: LinkKind }[]
  linksOut: { toPage: string; kind: LinkKind }[]
  mentions: string[]
  created: boolean
}

// The order operations apply in: the proposal's own, except that an operation using an address
// another operation brings into being (a page it creates, the new address of a move) goes after it, so
// a link listed before the page it points at still applies. Approval grouping (dependencies) is a
// different question: "edit y" before "merge y into x" must still edit y, then merge.
// The addresses an operation brings into being: the page it creates, or the new address of a move.
function bornOf(o: Op | RestoreOp): string[] {
  return o.op === 'create' ? [o.address] : o.op === 'move' ? [o.to] : []
}

// A cycle is one dependency group: finish its creates and links before any operation consuming it.
// At most 50 operations (WIKI_LIMITS.ops), so transitive closure keeps the grouping small and explicit.
function applyGroups(ops: (Op | RestoreOp)[]): number[][] {
  const born = ops.map(bornOf)
  const after = ops.map((o, i) => {
    // A restore names its page by id: it needs nothing another operation brings into being.
    const mine = new Set(o.op === 'restore' ? [] : uses(o))
    return ops.flatMap((_, j) => (j !== i && (born[j] ?? []).some((a) => mine.has(a)) ? [j] : []))
  })
  const reaches = after.map((deps, i) => new Set([i, ...deps]))
  for (const [pivot, targets] of reaches.entries()) {
    for (const sources of reaches) {
      if (sources.has(pivot)) for (const target of targets) sources.add(target)
    }
  }
  const unseen = new Set(ops.map((_, i) => i))
  const pending: number[][] = []
  for (const i of unseen) {
    const group = [...unseen].filter((j) => reaches[i]?.has(j) && reaches[j]?.has(i))
    pending.push(group)
    for (const j of group) unseen.delete(j)
  }
  // A cycle waits for its last producer, just as an acyclic forward link does. Independent
  // operations between its members keep their turn instead of being jumped by a later create.
  pending.sort((a, b) => Math.max(...a) - Math.max(...b))
  const done = new Set<number>()
  const out: number[][] = []
  while (pending.length) {
    const next = pending.findIndex((g) =>
      g.every((i) => (after[i] ?? []).every((j) => done.has(j) || g.includes(j))),
    )
    const group = pending.splice(next, 1)[0] as number[]
    const remaining = new Set(group)
    const ordered: number[] = []
    while (remaining.size) {
      // A create can defer its links, but a move still needs its source page to exist first.
      const ready =
        [...remaining].find(
          (i) => ops[i]?.op === 'create' || (after[i] ?? []).every((j) => !remaining.has(j)),
        ) ?? ([...remaining][0] as number)
      ordered.push(ready)
      remaining.delete(ready)
      done.add(ready)
    }
    out.push(ordered)
  }
  return out
}

// What undoing a change does to the links into one of its pages from pages outside the change: those the change put there
// go, and those it took away are there again. None for a change that did not keep how it left them.
type LinkIn = { fromPage: string; kind: LinkKind }
export function linksPutBack(
  pageId: string,
  before: LinkIn[],
  after: LinkIn[] | null,
  changePages: ReadonlySet<string>,
): { gone: LinkIn[]; again: LinkIn[] } {
  if (!after) return { gone: [], again: [] }
  const outside = (l: LinkIn) => l.fromPage !== pageId && !changePages.has(l.fromPage)
  const key = (l: LinkIn) => `${l.fromPage} ${l.kind}`
  const [was, left] = [new Set(before.map(key)), new Set(after.map(key))]
  return {
    gone: after.filter((l) => outside(l) && !was.has(key(l))),
    again: before.filter((l) => outside(l) && !left.has(key(l))),
  }
}

export function applyOrder(ops: Op[]): number[] {
  return applyGroups(ops).flat()
}

// What a person marked that a change of a key may not take off, by its pages (`b`: null when it is of one page).
export type Settled = { kind: HealthKind; a: string; b: string | null }
export const settledWords = (m: Settled): string =>
  m.b === null
    ? `A person marked "${m.a}" as fine as it is`
    : m.kind === 'conflicts'
      ? `A person marked the contradiction between "${m.a}" and "${m.b}" as a known debate`
      : `A person said that "${m.a}" and "${m.b}" are different things`

// The pairs: a contradiction that is fine, while the two are linked; and two titles almost the same, while the two pages
// are two (a merge makes one of them). With other titles the mark lapses for the list of the health; whoever said that the
// two are different goes on having said it, until a person merges them or takes the mark off.
type Pair = Settled & { key: string; pages: string[] }
// Which page the one of a mark is by now, in SQL (`$1`: the brain): the one it was merged into, else itself.
export const nowAt = (p: string) =>
  `coalesce((SELECT a.page_id FROM page_addresses a WHERE a.brain_id = $1 AND a.address = ${p}.address), ${p}.id)`
const covered = (granted: ReadonlySet<string> | undefined, m: { pages: string[] }) =>
  granted !== undefined && m.pages.every((p) => granted.has(p))
async function settledPairs(db: Db, brainId: string): Promise<Pair[]> {
  return (
    await db.query(
      `SELECT 'conflicts' AS kind, d.page_a AS x, d.page_b AS y, p.address AS a, q.address AS b, ARRAY[p.id, q.id] AS pages
         FROM wiki_debates d JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b
        WHERE d.brain_id = $1 AND d.key_name IS NULL
       UNION ALL
       SELECT m.kind, m.page_id, m.other_page, p.address, q.address, ARRAY[${nowAt('p')}, ${nowAt('q')}]
         FROM wiki_health_ok m JOIN pages p ON p.id = m.page_id JOIN pages q ON q.id = m.other_page
        WHERE m.brain_id = $1 AND m.kind = 'similarTitles' AND m.key_name IS NULL AND ${nowAt('p')} <> ${nowAt('q')}`,
      [brainId],
    )
  ).map((r) => ({
    kind: r.kind as HealthKind,
    a: String(r.a),
    b: String(r.b),
    key: `${r.kind} ${r.x} ${r.y}`,
    pages: r.pages as string[],
  }))
}
// What a change made lapse, as the database writes it down (migration 0051).
async function lapsedNow(db: Db, brainId: string): Promise<(Settled & { id: string; pages: string[] })[]> {
  return (
    await db.query(
      `SELECT t.id, t.kind, p.address AS a, q.address AS b, array_remove(ARRAY[p.id, q.id], NULL) AS pages
         FROM wiki_health_ended t JOIN pages p ON p.id = t.page_id LEFT JOIN pages q ON q.id = t.other_page
        WHERE t.brain_id = $1 AND t.why = 'changed' AND t.key_name IS NULL`,
      [brainId],
    )
  ).map((r) => ({
    id: String(r.id),
    kind: r.kind as HealthKind,
    a: String(r.a),
    b: r.b == null ? null : String(r.b),
    pages: r.pages as string[],
  }))
}
const anyOfPeople = async (db: Db, brainId: string): Promise<boolean> =>
  Boolean(
    (
      await db.one<{ any: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM wiki_debates WHERE brain_id = $1 AND key_name IS NULL)
             OR EXISTS (SELECT 1 FROM wiki_health_ok WHERE brain_id = $1 AND key_name IS NULL) AS any`,
        [brainId],
      )
    )?.any,
  )
// These bring back what was, and write nothing new: what a person marked does not lapse with them (D2 is of what is written).
const GOES_BACK = new Set<string>(['revert', 'restore'])

// Which of these operations would take off what a person marked, and, with the permission of a person (`granted`), a correction
// from the sources of a page, as far as they can be applied: tried, and undone.
export async function takenBy(
  ctx: Ctx,
  db: Db,
  brainId: string,
  items: { op: Op; index: number }[],
  granted?: ReadonlySet<string>,
): Promise<{ marks: number[]; corrections: number[] }> {
  const cites = granted !== undefined && (await citedCorrections(db, brainId, ctx.clock())).size > 0
  if (!cites && !(await anyOfPeople(db, brainId))) return { marks: [], corrections: [] }
  const taken = new Set<number | undefined>()
  const dropped = new Set<number | undefined>()
  await db.query('SAVEPOINT brain_marks')
  try {
    await applyOps(ctx, db, brainId, items, {
      kind: 'proposal',
      summary: 'check',
      check: true,
      taken,
      ...(granted === undefined ? {} : { granted, dropped }),
    })
  } catch (e) {
    // What cannot be applied says so when it is. A lock not had, or a deadlock, is the database's.
    if (!(e instanceof ApplyError)) throw e
  } finally {
    await db.query('ROLLBACK TO SAVEPOINT brain_marks')
    await db.query('RELEASE SAVEPOINT brain_marks')
  }
  const some = (x: Set<number | undefined>) => [...x].filter((i): i is number => i !== undefined)
  return { marks: some(taken), corrections: some(dropped) }
}

export const inForceBefore = (before: PageBefore[]): Before =>
  before.map((b) => ({
    pageId: b.pageId,
    revision: b.status === 'current' || b.status === 'stale' ? b.revision : null,
  }))

export async function applyOps(
  ctx: Ctx,
  db: Db,
  brainId: string,
  items: ApplyItem[],
  meta: ApplyMeta,
): Promise<{
  revised: Revised[]
  pages: string[]
  logId: string
  before: PageBefore[]
  // The known debates there were, for a change of a key (recordChange).
  marks: Mark[] | null
  // What it did to the protection of its pages.
  guards: Guard[]
  // The pages it merged into others, in order.
  merged: Merged[]
}> {
  // One writer per brain's wiki at a time. Whoever calls has the turn already, from before its first lock (turn.ts).
  await wikiTurn(db, brainId)
  const now = ctx.clock()
  // For what the database does on its own with the marks of the health (migration 0051).
  const byKey = ctx.who.credential.kind !== 'web'
  await db.query(
    "SELECT set_config('rsc.wiki_who', $1, true), set_config('rsc.wiki_key', $2, true), set_config('rsc.wiki_at', $3, true)",
    [ctx.who.accountId, byKey ? await keyName(db, ctx) : '', now.toISOString()],
  )
  // What a person marked, for a change of a key: the pairs as they are, and what lapses by going back.
  const watches = ((byKey && !meta.check) || meta.taken !== undefined) && (await anyOfPeople(db, brainId))
  const marks = byKey && !meta.check ? await marksNow(db, brainId) : null
  const settled = watches ? (await settledPairs(db, brainId)).filter((m) => !covered(meta.granted, m)) : []
  let left = settled
  // The corrections that each page cites, for a change with the permission of a person: «page entry».
  const citesNow = async () =>
    new Set(
      [...(await citedCorrections(db, brainId, now))].flatMap(([p, ids]) => [...ids].map((c) => `${p} ${c}`)),
    )
  let cites = meta.granted && !meta.mayDrop ? await citesNow() : new Set<string>()
  const lapsed: (Settled & { id: string })[] = []
  const revised: Revised[] = []
  const guards: Guard[] = []
  const merged: Merged[] = []
  const touched = new Set<string>()
  const groups = applyGroups(items.map((x) => x.op)).map((group) =>
    group.map((i) => ({ it: items[i] as ApplyItem })),
  )
  // Each page's revision before this call: an edit's baseRevision is checked against it, not against
  // what earlier operations of the same approval made of the page (a move, then an edit of it).
  const startRevision = new Map<string, number>()
  const before: PageBefore[] = []
  const snapped = new Set<string>()
  type Around = {
    addresses: string[]
    links_in: LinkIn[]
    links_out: PageBefore['linksOut']
    mentions: string[]
  }
  // What there is around a page now: its addresses, its links in and out, and the addresses its text names.
  const aroundOf = async (id: string) =>
    (await db.one<Around>(
      `SELECT ARRAY(SELECT address FROM page_addresses WHERE page_id = $1 ORDER BY address) AS addresses,
              coalesce((SELECT json_agg(json_build_object('fromPage', from_page, 'kind', kind) ORDER BY from_page, kind)
                          FROM page_links WHERE to_page = $1), '[]') AS links_in,
              coalesce((SELECT json_agg(json_build_object('toPage', to_page, 'kind', kind) ORDER BY to_page, kind)
                          FROM page_links WHERE from_page = $1 AND to_page IS NOT NULL), '[]') AS links_out,
              ARRAY(SELECT to_address FROM page_links WHERE from_page = $1 AND to_address IS NOT NULL ORDER BY 1) AS mentions`,
      [id],
    )) as Around
  const snapshot = async (r: Row) => {
    const id = String(r.id)
    const x = await aroundOf(id)
    before.push({
      pageId: id,
      revision: Number(r.revision),
      address: String(r.address),
      status: String(r.status),
      supersededBy: r.superseded_by == null ? null : String(r.superseded_by),
      addresses: x.addresses,
      linksIn: x.links_in,
      linksOut: x.links_out,
      mentions: x.mentions,
      created: false,
    })
  }
  // Creates that link each other (an index and its pages, which point back with part-of) have no order in
  // which every link finds its page, yet the proposal was accepted because each page "is created here". A
  // create's link to an address its dependency group still brings into being waits for that group,
  // then lands before downstream operations: one more revision of the page it starts from.
  const unborn = new Map<string, number>()
  for (const { it } of groups.flat()) for (const a of bornOf(it.op)) unborn.set(a, (unborn.get(a) ?? 0) + 1)
  const deferred = new Map<string, { it: ApplyItem; links: { kind: LinkKind; to: string }[] }>()

  const fail = (it: ApplyItem, message: string): never => {
    throw new ApplyError(it.index, message)
  }
  const page = async (it: ApplyItem, address: string): Promise<Row> => {
    const r = await db.one(
      `SELECT p.* FROM page_addresses a JOIN pages p ON p.id = a.page_id
        WHERE a.brain_id = $1 AND a.address = $2 FOR UPDATE OF p`,
      [brainId, address],
    )
    if (r && !startRevision.has(String(r.id))) startRevision.set(String(r.id), Number(r.revision))
    if (r && !snapped.has(String(r.id))) {
      snapped.add(String(r.id))
      await snapshot(r)
    }
    return r ?? fail(it, `there is no page at "${address}".`)
  }
  const checkEntries = async (it: ApplyItem, sources: Source[]) => {
    const ids = sources.flatMap((s) => ('entryId' in s ? [s.entryId] : []))
    if (ids.length === 0) return
    const rows = await db.query(
      "SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) AND state <> 'purged'",
      [brainId, ids],
    )
    const found = new Set(rows.map((r) => String(r.id)))
    for (const id of ids) if (!found.has(id)) fail(it, `the source ${id} is not an entry of this brain.`)
  }
  // What stays is not written again: the undo of a whole Sleep goes over the same pages many times in one transaction, and each
  // row it writes for nothing is one more that the next has to pass over.
  const setSources = async (pageId: string, all: Source[]) => {
    const sources = [...new Map([...all].reverse().map((s) => [sourceKey(s), s])).values()].reverse()
    // Most pages of a wiki cite nothing, before or after.
    if (
      sources.length === 0 &&
      !(await db.one('SELECT 1 FROM page_sources WHERE page_id = $1 LIMIT 1', [pageId]))
    )
      return
    await db.query(
      `DELETE FROM page_sources WHERE page_id = $1 AND NOT coalesce(entry_id = ANY($2::text[]), false)
          AND NOT EXISTS (SELECT 1 FROM unnest($3::text[], $4::text[]) w(url, title)
                           WHERE w.url = page_sources.url AND w.title IS NOT DISTINCT FROM page_sources.title)`,
      [
        pageId,
        sources.flatMap((s) => ('entryId' in s ? [s.entryId] : [])),
        sources.flatMap((s) => ('entryId' in s ? [] : [s.url])),
        sources.flatMap((s) => ('entryId' in s ? [] : [s.title ?? null])),
      ],
    )
    const has = new Set(
      (
        await db.query<{ k: string }>(
          'SELECT coalesce(entry_id, url) AS k FROM page_sources WHERE page_id = $1',
          [pageId],
        )
      ).map((r) => r.k),
    )
    await addSources(
      pageId,
      sources.filter((s) => !has.has('entryId' in s ? s.entryId : s.url)),
    )
  }
  const addSources = async (pageId: string, sources: Source[]) => {
    for (const s of sources) {
      if ('entryId' in s) {
        await db.query(
          'INSERT INTO page_sources (page_id, entry_id) VALUES ($1, $2) ON CONFLICT (page_id, entry_id) WHERE entry_id IS NOT NULL DO NOTHING',
          [pageId, s.entryId],
        )
      } else {
        await db.query(
          'INSERT INTO page_sources (page_id, url, title) VALUES ($1, $2, $3) ON CONFLICT (page_id, url) WHERE url IS NOT NULL DO NOTHING',
          [pageId, s.url, s.title ?? null],
        )
      }
    }
  }
  // `has`: those there are, when they are known: with the same ones there is nothing to ask.
  const setMentions = async (
    p: { id: string; address: string },
    body: string,
    known?: string[] | null,
    has?: string[],
  ) => {
    const to = known ?? mentionsOf(body).filter((a) => a !== p.address)
    if (has?.length === new Set(to).size && to.every((a) => has.includes(a))) return
    await db.query(
      "DELETE FROM page_links WHERE from_page = $1 AND kind = 'mentions' AND NOT coalesce(to_address = ANY($2::text[]), false)",
      [p.id, to],
    )
    if (to.length > 0)
      await db.query(
        `INSERT INTO page_links (brain_id, from_page, kind, to_address)
         SELECT $1, $2, 'mentions', a FROM unnest($3::text[]) WITH ORDINALITY w(a, n)
          WHERE NOT EXISTS (SELECT 1 FROM page_links WHERE from_page = $2 AND to_address = a) ORDER BY n
         ON CONFLICT (from_page, to_address) WHERE to_address IS NOT NULL DO NOTHING`,
        [brainId, p.id, to],
      )
  }
  const addLink = async (it: ApplyItem, from: Row, kind: LinkKind, to: Row) => {
    if (from.id === to.id) fail(it, 'a page cannot link to itself.')
    await db.query(
      `INSERT INTO page_links (brain_id, from_page, kind, to_page) VALUES ($1, $2, $3, $4)
       ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
      [brainId, from.id, kind, to.id],
    )
  }
  // A revision of the page as it now stands: content, current sources and typed links. `restores`: the earlier
  // revision it puts back, for every operation that does (a purge follows it: purge.ts).
  const revise = async (it: ApplyItem, pageId: string, note?: string, restores?: number) => {
    // All in one question: the undo of a whole Sleep asks it for each page of each change.
    const p = (await db.one(
      `SELECT p.*,
              ARRAY(SELECT json_build_object('entry_id', s.entry_id, 'url', s.url, 'title', s.title) FROM page_sources s
                     WHERE s.page_id = p.id ORDER BY s.entry_id NULLS LAST, s.url) AS its_sources,
              ARRAY(SELECT json_build_object('kind', l.kind, 'to', t.address) FROM page_links l JOIN pages t ON t.id = l.to_page
                     WHERE l.from_page = p.id ORDER BY l.kind, t.address) AS its_links
         FROM pages p WHERE p.id = $1`,
      [pageId],
    )) as Row
    const sources = p.its_sources as Row[]
    const links = p.its_links as { kind: string; to: string }[]
    await db.query(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, sources, links,
         kind, author_id, credential_id, proposal_id, op_index, corrected, base_reviewed, note, created_at, reason,
         restores)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        pageId,
        p.revision,
        p.address,
        p.type,
        p.title,
        p.summary,
        p.body,
        p.tags,
        p.status,
        JSON.stringify(
          sources.map((s) =>
            s.entry_id != null
              ? { entryId: s.entry_id }
              : s.title == null
                ? { url: s.url }
                : { url: s.url, title: s.title },
          ),
        ),
        JSON.stringify(links.map((l) => ({ kind: l.kind, to: l.to }))),
        meta.kind,
        ctx.who.accountId,
        ctx.who.credential.id,
        meta.proposalId ?? null,
        it.index ?? null,
        Boolean(it.corrected),
        Boolean(it.baseReviewed),
        note ?? null,
        now,
        meta.kind === 'proposal' ? null : it.op.reason,
        restores ?? null,
      ],
    )
    revised.push({
      ...(it.index === undefined ? {} : { index: it.index }),
      pageId,
      address: String(p.address),
      revision: Number(p.revision),
    })
    touched.add(String(p.address))
  }
  const bump = async (pageId: string, sets: string, values: unknown[]) => {
    await db.query(
      `UPDATE pages SET ${sets}${sets ? ', ' : ''}revision = revision + 1, updated_at = $2 WHERE id = $1`,
      [pageId, now, ...values],
    )
  }
  const setStatus = async (it: ApplyItem, p: Row, status: string, supersededBy: string | null) => {
    await bump(String(p.id), 'status = $3, superseded_by = $4', [status, supersededBy])
    await revise(it, String(p.id))
  }

  // What an undo puts back moves addresses from one of its pages to another: each is kept as it was before all of it.
  for (const { op } of items) {
    if (op.op !== 'restore') continue
    const r = await db.one('SELECT * FROM pages WHERE id = $1 AND brain_id = $2 FOR UPDATE', [
      op.pageId,
      brainId,
    ])
    if (!r || snapped.has(op.pageId)) continue
    startRevision.set(op.pageId, Number(r.revision))
    snapped.add(op.pageId)
    await snapshot(r)
  }
  for (const group of groups) {
    // A cyclic group's supersedes effects follow create order, whether its links were ready or deferred.
    const supersedes: { it: ApplyItem; from: string; to: string }[] = []
    // What a person protected is not open to every key because another page takes its place with their permission: that one is
    // protected as it was, a page it is merged into or one that supersedes it.
    const pass = async (from: Row, into: string) => {
      const passed = meta.granted && (await passProtection(db, String(from.id), into))
      if (passed) guards.push(passed)
    }
    for (const { it } of group) {
      const o = it.op
      const went =
        watches && GOES_BACK.has(o.op) ? new Set((await lapsedNow(db, brainId)).map((x) => x.id)) : null
      for (const a of bornOf(o)) unborn.set(a, (unborn.get(a) ?? 1) - 1)
      switch (o.op) {
        case 'create': {
          const taken = await db.one(
            'SELECT page_id FROM page_addresses WHERE brain_id = $1 AND address = $2',
            [brainId, o.address],
          )
          if (taken) fail(it, `the address "${o.address}" is taken or reserved.`)
          await checkEntries(it, o.sources)
          const id = newId('pg')
          await db.query(
            `INSERT INTO pages (id, brain_id, address, type, title, summary, body, tags, status, revision, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'current',1,$9,$9)`,
            [id, brainId, o.address, o.type, o.title, o.summary, o.body, o.tags, now],
          )
          await db.query(
            'INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1,$2,$3,$4)',
            [brainId, o.address, id, now],
          )
          snapped.add(id)
          before.push({
            pageId: id,
            revision: null,
            address: o.address,
            status: null,
            supersededBy: null,
            addresses: [],
            linksIn: [],
            linksOut: [],
            mentions: [],
            created: true,
          })
          await addSources(id, o.sources)
          await setMentions({ id, address: o.address }, o.body)
          for (const l of o.links) {
            if (l.kind === 'supersedes') supersedes.push({ it, from: id, to: l.to })
            if ((unborn.get(l.to) ?? 0) > 0) {
              const waiting = deferred.get(id) ?? { it, links: [] }
              waiting.links.push(l)
              deferred.set(id, waiting)
              continue
            }
            const to = await page(it, l.to)
            await db.query(
              `INSERT INTO page_links (brain_id, from_page, kind, to_page) VALUES ($1, $2, $3, $4)
             ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
              [brainId, id, l.kind, to.id],
            )
          }
          await revise(it, id)
          break
        }
        case 'edit': {
          const p = await page(it, o.address)
          if (
            o.baseRevision !== undefined &&
            (startRevision.get(String(p.id)) ?? Number(p.revision)) !== o.baseRevision &&
            !it.baseReviewed
          ) {
            fail(
              it,
              `"${p.address}" changed since revision ${o.baseRevision} (it is at ${startRevision.get(String(p.id)) ?? p.revision}).`,
            )
          }
          const sets: string[] = []
          const values: unknown[] = []
          const set = (col: string, v: unknown) => {
            values.push(v)
            sets.push(`${col} = $${values.length + 2}`)
          }
          if (o.type !== undefined) set('type', o.type)
          if (o.title !== undefined) set('title', o.title)
          if (o.summary !== undefined) set('summary', o.summary)
          if (o.body !== undefined) set('body', o.body)
          if (o.tags !== undefined) set('tags', o.tags)
          await bump(String(p.id), sets.join(', '), values)
          if (o.sources !== undefined) {
            await checkEntries(it, o.sources)
            await setSources(String(p.id), o.sources)
          }
          if (o.body !== undefined)
            await setMentions({ id: String(p.id), address: String(p.address) }, o.body)
          await revise(it, String(p.id))
          break
        }
        case 'move': {
          const p = await page(it, o.address)
          const holder = await db.one(
            'SELECT page_id FROM page_addresses WHERE brain_id = $1 AND address = $2',
            [brainId, o.to],
          )
          if (holder && holder.page_id !== p.id)
            fail(it, `the address "${o.to}" is taken or reserved by another page.`)
          if (!holder) {
            await db.query(
              'INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1,$2,$3,$4)',
              [brainId, o.to, p.id, now],
            )
          }
          await bump(String(p.id), 'address = $3', [o.to])
          await revise(it, String(p.id), `moved from "${p.address}"`)
          break
        }
        case 'link': {
          const p = await page(it, o.address)
          const t = await page(it, o.to)
          await addLink(it, p, o.kind, t)
          await bump(String(p.id), '', [])
          await revise(it, String(p.id))
          // "supersedes": this page replaces that one, which becomes superseded (spec B2 «Enlaces»).
          if (o.kind === 'supersedes') {
            await pass(t, String(p.id))
            await setStatus(it, t, 'superseded', String(p.id))
          }
          break
        }
        case 'unlink': {
          const p = await page(it, o.address)
          const t = await page(it, o.to)
          await db.query('DELETE FROM page_links WHERE from_page = $1 AND kind = $2 AND to_page = $3', [
            p.id,
            o.kind,
            t.id,
          ])
          await bump(String(p.id), '', [])
          await revise(it, String(p.id))
          break
        }
        case 'status': {
          const p = await page(it, o.address)
          const by =
            o.status === 'superseded' && o.supersededBy ? String((await page(it, o.supersededBy)).id) : null
          if (by === p.id) fail(it, 'a page cannot supersede itself.')
          // Said again of one that was so already, it changes nothing.
          if (by !== null && !(p.status === 'superseded' && p.superseded_by === by)) await pass(p, by)
          await setStatus(it, p, o.status, by)
          break
        }
        case 'merge': {
          const x = await page(it, o.address)
          const y = await page(it, o.from)
          if (x.id === y.id) fail(it, 'a page cannot be merged into itself.')
          const drop = new Set(o.dropSources.map(sourceKey))
          const ys = await db.query('SELECT entry_id, url, title FROM page_sources WHERE page_id = $1', [
            y.id,
          ])
          await addSources(
            String(x.id),
            ys
              .map(
                (s): Source =>
                  s.entry_id != null
                    ? { entryId: String(s.entry_id) }
                    : s.title == null
                      ? { url: String(s.url) }
                      : { url: String(s.url), title: String(s.title) },
              )
              .filter((s) => !drop.has(sourceKey(s))),
          )
          // Remove excluded links before transferring debates. When the last direction goes, the
          // unlink trigger clears y's mark even if x already had its own contradiction with that page.
          if (o.dropLinks.length)
            await db.query(
              `DELETE FROM page_links l USING pages t WHERE l.from_page = $1 AND l.to_page = t.id
                AND (l.kind, t.address) IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
              [y.id, o.dropLinks.map((l) => l.kind), o.dropLinks.map((l) => l.to)],
            )
          await db.query("SELECT set_config('rsc.wiki_merging', 'on', true)")
          // What a person said of y holds over what an agent had said of x and the same page.
          await db.query(
            `WITH gone AS (
               DELETE FROM wiki_debates d USING wiki_debates m
                WHERE m.brain_id = $3 AND m.key_name IS NULL AND (m.page_a = $1 OR m.page_b = $1)
                  AND d.brain_id = $3 AND d.key_name IS NOT NULL
                  AND d.page_a = least($2::text, CASE WHEN m.page_a = $1 THEN m.page_b ELSE m.page_a END)
                  AND d.page_b = greatest($2::text, CASE WHEN m.page_a = $1 THEN m.page_b ELSE m.page_a END)
               RETURNING d.*)
             INSERT INTO wiki_health_ended (brain_id, kind, page_id, other_page, reason, marked_by, marked_at, key_name, why,
                                            ended_by, ended_key, ended_at)
             SELECT brain_id, 'conflicts', page_a, page_b, reason, acknowledged_by, acknowledged_at, key_name, 'merged',
                    w.who, w.key, w.at FROM gone, brain_wiki_writer() w`,
            [y.id, x.id, brainId],
          )
          // y's known debates pass to x (not with x itself); the links y loses below take the old ones away.
          await db.query(
            `INSERT INTO wiki_debates (brain_id, page_a, page_b, acknowledged_by, acknowledged_at, reason, key_name)
             SELECT brain_id, least($2::text, CASE WHEN page_a = $1 THEN page_b ELSE page_a END),
                    greatest($2::text, CASE WHEN page_a = $1 THEN page_b ELSE page_a END), acknowledged_by, acknowledged_at, reason, key_name
               FROM wiki_debates WHERE brain_id = $3 AND (page_a = $1 OR page_b = $1)
                AND CASE WHEN page_a = $1 THEN page_b ELSE page_a END <> $2
             ON CONFLICT DO NOTHING`,
            [y.id, x.id, brainId],
          )
          // y's remaining typed links now leave from x.
          await db.query(
            `INSERT INTO page_links (brain_id, from_page, kind, to_page)
             SELECT brain_id, $2, kind, to_page FROM page_links
              WHERE from_page = $1 AND to_page IS NOT NULL AND to_page <> $2
             ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
            [y.id, x.id],
          )
          await db.query('DELETE FROM page_links WHERE from_page = $1 AND to_page IS NOT NULL', [y.id])
          // Links that went to y now lead to x.
          await db.query(
            `INSERT INTO page_links (brain_id, from_page, kind, to_page)
           SELECT brain_id, from_page, kind, $2 FROM page_links WHERE to_page = $1 AND from_page <> $2
              AND kind <> 'supersedes'
           ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
            [y.id, x.id],
          )
          await db.query('DELETE FROM page_links WHERE to_page = $1', [y.id])
          // Every address y had now leads to x, so [[y]] mentions resolve to x without touching bodies.
          await db.query('UPDATE page_addresses SET page_id = $2 WHERE page_id = $1', [y.id, x.id])
          // Older data may contain a mark without a link. Leave only actual debates on the survivor.
          await db.query(
            `WITH gone AS (
               DELETE FROM wiki_debates d WHERE d.brain_id = $2 AND (d.page_a = $1 OR d.page_b = $1)
                 AND NOT EXISTS (SELECT 1 FROM page_links l WHERE l.kind = 'contradicts'
                   AND ((l.from_page = d.page_a AND l.to_page = d.page_b) OR (l.from_page = d.page_b AND l.to_page = d.page_a)))
               RETURNING *)
             INSERT INTO wiki_health_ended (brain_id, kind, page_id, other_page, reason, marked_by, marked_at, key_name, why,
                                            ended_by, ended_key, ended_at)
             SELECT brain_id, 'conflicts', page_a, page_b, reason, acknowledged_by, acknowledged_at, key_name, 'merged',
                    w.who, w.key, w.at FROM gone, brain_wiki_writer() w`,
            [x.id, brainId],
          )
          await db.query("SELECT set_config('rsc.wiki_merging', '', true)")
          await bump(String(x.id), 'body = $3', [o.body])
          await setMentions({ id: String(x.id), address: String(x.address) }, o.body)
          await pass(y, String(x.id))
          merged.push({ from: String(y.id), into: String(x.id) })
          await revise(it, String(x.id), `merged "${y.address}" into it`)
          await setStatus(it, y, 'superseded', String(x.id))
          break
        }
        case 'restore': {
          const p = (await db.one('SELECT * FROM pages WHERE id = $1 AND brain_id = $2 FOR UPDATE', [
            o.pageId,
            brainId,
          ])) as Row | undefined
          if (!p) fail(it, `the page "${o.address}" is gone.`)
          const row = p as Row
          const id = String(row.id)
          if (o.created) {
            // Created by the change: retired, out of search and context, its links gone and its address free (M7).
            await db.query('DELETE FROM page_links WHERE from_page = $1', [id])
            await db.query('DELETE FROM page_addresses WHERE page_id = $1', [id])
            await bump(id, "status = 'retired', superseded_by = NULL", [])
            await revise(it, id, o.note)
            break
          }
          const old = (await db.one('SELECT * FROM page_revisions WHERE page_id = $1 AND revision = $2', [
            id,
            o.revisionBefore,
          ])) as Row | undefined
          if (!old || old.purged_at)
            fail(it, `revision ${o.revisionBefore} of "${o.address}" is not there to go back to.`)
          const was = old as Row
          // Its address rows: those it had come back to it (a merge gave them to another page); those the change
          // added go.
          const has = await aroundOf(id)
          for (const a of o.addressesBefore.filter((x) => !has.addresses.includes(x))) {
            // Only from a page of the change (a merge): an address another page took since is a conflict undo.ts
            // refused before getting here (review round 1, U4).
            await db.query(
              'UPDATE page_addresses SET page_id = $3 WHERE brain_id = $1 AND address = $2 AND page_id = ANY($4) AND page_id <> $3',
              [brainId, a, id, o.changePages],
            )
            await db.query(
              `INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1, $2, $3, $4)
               ON CONFLICT DO NOTHING`,
              [brainId, a, id, now],
            )
          }
          const keep = new Set(o.addressesBefore)
          const drop = o.addressesAdded.filter((a) => !keep.has(a))
          if (drop.length)
            await db.query('DELETE FROM page_addresses WHERE page_id = $1 AND address = ANY($2)', [id, drop])
          // Only what is not so already: its words are made ready to be searched again whenever any of them is written.
          const goes = Object.entries({
            type: was.type,
            title: was.title,
            summary: was.summary,
            body: was.body,
            tags: was.tags,
            status: o.statusBefore ?? was.status,
            superseded_by: o.supersededByBefore,
            address: o.addressBefore ?? row.address,
          }).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(row[k]))
          await bump(
            id,
            goes.map(([k], n) => `${k} = $${n + 3}`).join(', '),
            goes.map(([, v]) => v),
          )
          // Sources purged since do not come back.
          const before = (was.sources as Source[]) ?? []
          const ids = before.flatMap((x) => ('entryId' in x ? [x.entryId] : []))
          const alive = new Set(
            ids.length === 0
              ? []
              : (
                  await db.query(
                    "SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) AND state <> 'purged'",
                    [brainId, ids],
                  )
                ).map((r) => String(r.id)),
          )
          await setSources(
            id,
            before.filter((x) => !('entryId' in x) || alive.has(x.entryId)),
          )
          // Its typed links out, as the revision lists them.
          const want: { kind: LinkKind; to: string }[] = []
          const undone = new Set(Object.values(o.ownersBefore))
          for (const l of o.linksOutBefore ?? []) {
            // A page that others merged since into another has no address: its links went to the one that took it in.
            const t = undone.has(l.toPage)
              ? null
              : await db.one(
                  `SELECT a.page_id AS id FROM pages p JOIN page_addresses a ON a.brain_id = p.brain_id AND a.address = p.address
                    WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM page_addresses WHERE page_id = p.id)
                      AND NOT EXISTS (SELECT 1 FROM page_links WHERE from_page = $2 AND kind = $3 AND to_page = p.id)`,
                  [l.toPage, id, l.kind],
                )
            const to = t ? String(t.id) : l.toPage
            if (to !== id) want.push({ kind: l.kind, to })
          }
          for (const l of o.linksOutBefore ? [] : ((was.links as { kind: LinkKind; to: string }[]) ?? [])) {
            const owner = o.ownersBefore[l.to]
            if (owner) {
              if (owner !== id) want.push({ kind: l.kind, to: owner })
              continue
            }
            const t = await db.one(
              'SELECT p.id FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 AND a.address = $2',
              [brainId, l.to],
            )
            if (t && t.id !== id) want.push({ kind: l.kind, to: String(t.id) })
          }
          const [is, due] = [
            new Set(has.links_out.map((l) => `${l.kind} ${l.toPage}`)),
            new Set(want.map((l) => `${l.kind} ${l.to}`)),
          ]
          if ([...is].some((l) => !due.has(l)))
            await db.query(
              `DELETE FROM page_links WHERE from_page = $1 AND to_page IS NOT NULL
                 AND (kind, to_page) NOT IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
              [id, want.map((l) => l.kind), want.map((l) => l.to)],
            )
          for (const l of want.filter((l) => !is.has(`${l.kind} ${l.to}`)))
            await db.query(
              `INSERT INTO page_links (brain_id, from_page, kind, to_page) VALUES ($1, $2, $3, $4)
               ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
              [brainId, id, l.kind, l.to],
            )
          // The links into it from pages outside the change, back as they were before (replanteo of CA-A10). undo.ts
          // restores only when it found them exactly as the change left them, so this puts back what the change did and
          // nothing else. Links from pages of the change are theirs: each page's own links out are set above.
          if (o.restoreIncoming) {
            const back = linksPutBack(id, o.linksInBefore, o.linksInAfter, new Set(o.changePages))
            for (const l of back.gone) {
              await db.query('DELETE FROM page_links WHERE from_page = $1 AND kind = $2 AND to_page = $3', [
                l.fromPage,
                l.kind,
                id,
              ])
            }
            for (const l of back.again) {
              await db.query(
                `INSERT INTO page_links (brain_id, from_page, kind, to_page)
                 SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM pages WHERE id = $2)
                 ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
                [brainId, l.fromPage, l.kind, id],
              )
            }
          }
          await setMentions(
            { id, address: String(o.addressBefore ?? row.address) },
            String(was.body),
            // Those that the text still says: a purge may have taken some off it since.
            o.mentionsBefore?.filter((a) => mentionsOf(String(was.body)).includes(a)),
            has.mentions,
          )
          await revise(it, id, o.note, Number(was.revision))
          break
        }
        case 'revert': {
          const p = await page(it, o.address)
          const r = await db.one('SELECT * FROM page_revisions WHERE page_id = $1 AND revision = $2', [
            p.id,
            o.toRevision,
          ])
          if (!r) fail(it, `"${p.address}" has no revision ${o.toRevision}.`)
          const old = r as Row
          if (old.purged_at) fail(it, `revision ${o.toRevision} of "${p.address}" was purged.`)
          await bump(String(p.id), 'type = $3, title = $4, summary = $5, body = $6, tags = $7', [
            old.type,
            old.title,
            old.summary,
            old.body,
            old.tags,
          ])
          // Sources purged since that revision do not come back.
          const was = (old.sources as Source[]) ?? []
          const ids = was.flatMap((s) => ('entryId' in s ? [s.entryId] : []))
          const alive = new Set(
            ids.length === 0
              ? []
              : (
                  await db.query(
                    "SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) AND state <> 'purged'",
                    [brainId, ids],
                  )
                ).map((r) => String(r.id)),
          )
          await setSources(
            String(p.id),
            was.filter((s) => !('entryId' in s) || alive.has(s.entryId)),
          )
          // Only the links the revision does not list go, and only the missing ones come back: a link the page
          // keeps is never deleted (a known debate rides on its contradicts link).
          const want: { kind: LinkKind; to: string }[] = []
          for (const l of (old.links as { kind: LinkKind; to: string }[]) ?? []) {
            const t = await db.one(
              'SELECT p.id FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 AND a.address = $2',
              [brainId, l.to],
            )
            if (t && t.id !== p.id) want.push({ kind: l.kind, to: String(t.id) })
          }
          await db.query(
            `DELETE FROM page_links WHERE from_page = $1 AND to_page IS NOT NULL
               AND (kind, to_page) NOT IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
            [p.id, want.map((l) => l.kind), want.map((l) => l.to)],
          )
          for (const l of want) {
            await db.query(
              `INSERT INTO page_links (brain_id, from_page, kind, to_page) VALUES ($1, $2, $3, $4)
               ON CONFLICT (from_page, kind, to_page) WHERE to_page IS NOT NULL DO NOTHING`,
              [brainId, p.id, l.kind, l.to],
            )
          }
          await setMentions({ id: String(p.id), address: String(p.address) }, String(old.body))
          await revise(it, String(p.id), `back to revision ${o.toRevision}`, Number(old.revision))
          break
        }
      }
      if (meta.taken && left.length) {
        const now = new Set((await settledPairs(db, brainId)).map((x) => x.key))
        if (left.some((x) => !now.has(x.key))) meta.taken.add(it.index)
        left = left.filter((x) => now.has(x.key))
      }
      if (cites.size > 0) {
        // The page that takes another in cites what that one did.
        const m = o.op === 'merge' ? merged.at(-1) : undefined
        const due = [...cites].map((x) => (m && x.startsWith(`${m.from} `) ? x.replace(m.from, m.into) : x))
        const now = await citesNow()
        const lost = due.find((x) => !now.has(x))
        if (lost !== undefined && !meta.dropped)
          throw new AppError(
            403,
            'waits_for_person',
            `A person's correction is a source of "${o.op === 'merge' ? o.from : o.address}", and this would take it out. Nothing was changed.`,
            'Return it, or leave it: a curator decides it in To review, in the web.',
          )
        if (lost !== undefined) meta.dropped?.add(it.index)
        cites = new Set(due.filter((x) => now.has(x)))
      }
      if (went) {
        const more = (await lapsedNow(db, brainId)).filter(
          (x) => !went.has(x.id) && !covered(meta.granted, x),
        )
        if (more.length) meta.taken?.add(it.index)
        lapsed.push(...more)
      }
    }

    for (const [pageId, { it, links }] of deferred) {
      const from = await db.one('SELECT * FROM pages WHERE id = $1 FOR UPDATE', [pageId])
      if (!from) fail(it, 'the page it creates is gone before its links could be added.')
      for (const l of links) {
        const to = await page(it, l.to)
        await addLink(it, from as Row, l.kind, to)
      }
      await bump(pageId, '', [])
      await revise(it, pageId, 'links to pages created in the same approval')
    }

    for (const effect of supersedes) {
      const old = await page(effect.it, effect.to)
      await pass(old, effect.from)
      await setStatus(effect.it, old, 'superseded', effect.from)
    }
    deferred.clear()
  }

  // Whatever the way it came (written directly, approved by a key, undone), a key does not take off what a person marked.
  if (watches && !meta.taken) {
    const now = new Set(settled.length ? (await settledPairs(db, brainId)).map((x) => x.key) : [])
    const still = new Set(lapsed.length ? (await lapsedNow(db, brainId)).map((x) => x.id) : [])
    const gone = settled.find((x) => !now.has(x.key)) ?? lapsed.find((x) => still.has(x.id))
    if (gone)
      throw new AppError(
        403,
        'waits_for_person',
        `${settledWords(gone)}, and this would take the mark off. Nothing was changed.`,
        meta.kind === 'undo'
          ? 'Leave it, and tell the person: a curator undoes it in the log of the wiki, in the web.'
          : meta.kind === 'write'
            ? 'Leave that part out, or propose it (brain_propose): a curator decides it in the web.'
            : 'Leave it, and tell the person: a curator decides it in the web.',
      )
  }
  const pages = [...touched]
  const logId = newId('wlg')
  await db.query(
    `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, proposal_id, summary, pages, reason, credential_id,
       key_name, maintenance)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      logId,
      brainId,
      now,
      ctx.who.accountId,
      meta.kind,
      meta.proposalId ?? null,
      meta.summary.slice(0, 500),
      pages,
      meta.kind === 'proposal' ? null : (meta.reason ?? null),
      ctx.who.credential.id,
      meta.keyName?.slice(0, 200) ?? null,
      Boolean(meta.maintenance),
    ],
  )
  await emit(db, ctx, {
    brainId,
    kind: 'wiki.changed',
    targetId: meta.proposalId ?? null,
    label: meta.summary,
    at: now,
  })
  // What a person undid and now brings back is no longer an error (spec learning-memory A2, CA-A15), nor undone (CA-A28).
  if (!meta.check && (await curatorInWeb(db, ctx, brainId))) {
    const cited = items.flatMap(({ op }) =>
      (op.op === 'create' || op.op === 'edit' ? (op.sources ?? []) : []).flatMap((s) =>
        'entryId' in s ? [s.entryId] : [],
      ),
    )
    const was = inForceBefore(before)
    const errors = await errorsBroughtBack(db, brainId, was)
    const marks = await marksByHand(db, was)
    if (errors.length > 0 || marks.length > 0) {
      // With what else of the journal this transaction will lock, all together and in order, or it could wait for
      // whoever has one of them and waits for another (relate).
      await lockItems(db, brainId, [
        ...cited,
        ...(meta.entries ?? []),
        ...errors.map((r) => r.item_id),
        ...marks.map((m) => m.entry_id),
      ])
      await takeBackErrors(db, ctx, errors)
      await lift(db, marks)
    }
  }
  // The pages a key wrote are its session's, or its own (spec learning-memory C2, CA-C13): it gives them no evidence.
  await noteWikiWrite(
    db,
    ctx,
    brainId,
    revised.map((r) => r.pageId),
  )
  return { revised, pages, logId, before, marks, guards, merged }
}
