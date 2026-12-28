// Undo (spec learning-memory A2, R7; plan §2.5): a curator in the web, or a key with the permission to write to the wiki,
// undoes a change of the wiki whole or by parts, from its log. Each page goes back exactly as the change found it, through the
// one writer of pages (an internal «restore», kind 'undo'): a revision and a line in the log, so the log shows both the
// change and its undo. A page the change created is retired and its address freed (CA-A3, M7).
//   - By parts, dependencies hold: a part another part that stays needs is not undone alone (400 missing_dependencies).
//   - A page written again since is a conflict (409 undo_conflict): a person resends with «overwrite» for those pages;
//     what came after stays in the history (CA-A10).
//     A key does not, over a page a person protected: a person does it (403 undo_needs_person; spec
//     rsc-brain-trust-valid-keys, A2).
//   - A key undoes nothing of a page a person's correction points at, changed since or not: the undo is refused whole (403
//     undo_needs_person), as any other text of a key over a correction waits (A1). Nor when it would write the links of
//     another page that has one: undoing a merge moves back the links it had moved. «overwrite» leaves them as they are.
//     Nor when it would take off what a person marked as fine (marks-in-undo.ts; spec
//     rsc-brain-health-for-agents, A6).
//   - A revision before that was purged cannot be put back: the undo is refused whole (409 undo_purged), never split.
//   - An address another page took since is a conflict too, which «overwrite» does not force: it stays with that page.
//   - Parts of the proposal still waiting that need an undone part are discarded with it ("discarded").
//   - Twice: 200 {alreadyUndone: true}, nothing changes (CA-A21); a request key returns the same answer.
//   - A person's undo speaks against the entries the undone parts had added as sources (CA-A15); a key's does not (CA-A16).
//   - A comment becomes a correction for whoever made the change (CA-A25), redacted, as when a proposal is returned.
import { createHash } from 'node:crypto'
import { AppError, conflict, invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { type Ctx, personInWeb } from '../context.ts'
import { errorsOfUndo, lockItems, personUndid } from '../evidence.ts'
import { refuseInSleep } from '../sleep.ts'
import { lift, marksOfUndo, markUndone, sourcesOf } from '../undone-sources.ts'
import {
  type ApplyItem,
  applyOps,
  inForceBefore,
  type RestoreOp,
  type Settled,
  settledWords,
} from './apply.ts'
import { rootProposal } from './chain.ts'
import {
  type AfterState,
  afterStates,
  asEachFound,
  type ChangeView,
  changedSince,
  keptLinks,
  mayUndoChange,
  partsOf,
  recordChange,
  teach,
  UNDONE,
  viewOfChange,
} from './changes.ts'
import { marksBack } from './cleanup-marks.ts'
import { protectionBack } from './cleanup-protection.ts'
import { guardedInUndo, type PartOfChange } from './corrected.ts'
import { marksInUndo, type Undoing } from './marks-in-undo.ts'
import { type Op, WIKI_LIMITS } from './model.ts'
import { dependencies } from './review.ts'
import { inTurn } from './turn.ts'
import { beforeUndo, broughtBack } from './undone.ts'

export type UndoInput = { parts?: number[]; comment?: string; overwrite?: string[]; requestKey?: string }
export type Undone =
  | {
      change: ChangeView
      undone: { address: string; revision: number }[]
      discarded: number[]
      correction?: string
      // The later revisions an overwrite replaced, who wrote them, and what it left as it is (usability T1, M4).
      overwritten?: Overwritten[]
    }
  | { alreadyUndone: true }
export type Overwritten = { address: string; revisions: number[]; editedBy: string[]; leftAsIs: string[] }
// As kept with a request key (plan §8.3 H4): ids, revisions and codes only; names are read when answering.
type OverwrittenKept = { address: string; revisions: number[]; editedById: string[]; leftAsIs: string[] }

// What a retry with the same request key gets: ids, addresses and revisions, never text (plan §8.3 H4).
type Stored =
  | { alreadyUndone: true }
  | {
      changeId: string
      undone: { address: string; revision: number }[]
      discarded: number[]
      correction?: string
      overwritten?: OverwrittenKept[]
    }

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

// What an undo answers from what it kept: the change read again, and the names of whoever wrote what an overwrite
// replaced, read now (a name is never kept with a request key).
async function answerOf(db: Ctx['db'], s: Exclude<Stored, { alreadyUndone: true }>): Promise<Undone> {
  const { overwritten, ...rest } = s
  const named = overwritten
    ? await Promise.all(
        overwritten.map(async ({ editedById, ...o }) => ({
          ...o,
          editedBy: editedById.length
            ? (
                await db.query<{ name: string }>(
                  'SELECT name FROM accounts WHERE id = ANY($1) ORDER BY array_position($1, id)',
                  [editedById],
                )
              ).map((a) => a.name)
            : [],
        })),
      )
    : undefined
  return { ...rest, change: await viewOfChange(db, s.changeId), ...(named ? { overwritten: named } : {}) }
}

// What is said with an undo, redacted, and its request key, before anything else.
export function saidWith(input: { comment?: string; requestKey?: string }): string | undefined {
  const comment = input.comment === undefined ? undefined : redact(input.comment.trim()).text
  if (comment !== undefined && (!comment || comment.length > WIKI_LIMITS.comment))
    throw invalid(
      `A comment has 1 to ${WIKI_LIMITS.comment} characters.`,
      'Say why, briefly; it teaches the agent.',
    )
  if (input.requestKey !== undefined && (!input.requestKey.trim() || input.requestKey.length > 200))
    throw invalid('A request key has 1 to 200 characters.', 'Use a fresh random id per request, e.g. a UUID.')
  return comment
}

// What the same request key was answered before, if it was for the same request, and how to keep the answer of this one.
export async function onceFor<S>(
  c: Ctx,
  requestKey: string | undefined,
  request: unknown[],
): Promise<{ seen?: S; keep: (s: S) => Promise<void> }> {
  if (requestKey === undefined) return { keep: async () => {} }
  const { db } = c
  const credential = c.who.credential.id
  const key = sha(requestKey)
  const hash = sha(JSON.stringify(request))
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${credential}:${key}`])
  const seen = await db.one<{ request_hash: string; receipt: S }>(
    'SELECT request_hash, receipt FROM request_keys WHERE credential_id = $1 AND key = $2',
    [credential, key],
  )
  if (seen && seen.request_hash !== hash)
    throw conflict(
      'request_key_reused',
      'This request key was already used for a different request.',
      'Use a new request key for a new undo; reuse a key only to retry the very same request.',
    )
  return {
    ...(seen ? { seen: seen.receipt } : {}),
    keep: async (s) => {
      await db.query(
        'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
        [credential, key, hash, JSON.stringify(s), c.clock()],
      )
    },
  }
}

export async function undoChange(ctx: Ctx, id: string, input: UndoInput): Promise<Undone> {
  const comment = saidWith(input)
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const answer = (s: Exclude<Stored, { alreadyUndone: true }>) => answerOf(db, s)
    // The conflict check and the restore see the same pages.
    const { row, brain, role, purged: waited } = await inTurn(c, (lock) => mayUndoChange(c, id, lock))
    const byKey = !personInWeb(c)
    const { seen, keep } = await onceFor<Stored>(c, input.requestKey, [
      'wiki.undo',
      id,
      input.parts ?? null,
      comment ?? null,
      input.overwrite ?? null,
    ])
    if (seen) return 'alreadyUndone' in seen ? seen : answer(seen)
    const done = async (s: Stored): Promise<Undone> => {
      await keep(s)
      return 'alreadyUndone' in s ? s : answer(s)
    }
    // Its comment becomes a correction: said before any work, and not at the end of it (webCorrection).
    if (comment !== undefined) await refuseInSleep(c, brain.id, 'write corrections, and a comment is one')
    if (row.state === 'undone') return done({ alreadyUndone: true })
    // Its comment was written before the purge, and would put back what it took away.
    if (waited)
      throw await changedSince(
        db,
        row,
        role,
        'Text was purged from this wiki while your undo waited; nothing was undone.',
        'Look at the change as it is now and undo it again, with the comment written anew.',
      )
    const out = await undoParts(
      c,
      { row, brain },
      { ...input, ...(comment === undefined ? {} : { comment }) },
    )
    if (!out) return done({ alreadyUndone: true })
    const { title, discarded } = out
    const overwritten = out.overwritten.map(({ part: _, ...o }) => o)
    const undone = out.undone.map(({ address, revision }) => ({ address, revision }))
    let correction: string | undefined
    if (comment) {
      const who = await whoMade(c, row)
      const receipt = await teach(
        c,
        brain.id,
        { ...who, title },
        comment,
        `${UNDONE(id)}${undone.map((u) => u.address).join(', ')}.`,
        byKey,
        `Undone: ${title}`,
      )
      correction = receipt.entryId
      await db.query('UPDATE wiki_changes SET correction_id = $2 WHERE id = $1', [id, correction])
    }
    return done({
      changeId: id,
      undone,
      discarded,
      ...(correction ? { correction } : {}),
      ...(overwritten.length ? { overwritten } : {}),
    })
  })
}

// How the group of a Sleep undoes one of its changes among the others (undo-sleep.ts).
export type InGroup = {
  // Whether a page is now as this revision left it: once the later ones of the group were undone, though it has another
  // number, it is.
  isAt: (pageId: string, revision: number) => boolean
  // Whether the last revision of a page was purged, so that it shows an earlier one: it mentions what that one says, and
  // nobody changed it.
  purged: (pageId: string) => boolean
  // The parts undone before that are there again (standing.ts): they are undone again.
  again: ReadonlySet<number>
  // The revision each page was at before the group, and those that are of the Sleep or of its undo, and of nobody else.
  was: ReadonlyMap<string, number>
  own: ReadonlyMap<string, ReadonlySet<number>>
  // The pages to undo over what came after.
  over: ReadonlySet<string>
}

// A page that changed after what is undone, and how.
type Diff = {
  address: string
  changeRevision: number
  currentRevision: number
  editedBy: string
  editedAt: string
  differs: string[]
  links: { from: string; kind: string; now: 'added' | 'removed' }[]
}
// Why parts cannot be undone. `by`: the pages that changed.
export type Refusal = {
  purged: { part: number; address: string }[]
  guarded: {
    part: number
    address: string
    reason: 'protected' | 'correction'
    changed: boolean
    linksOnly?: true
  }[]
  // Whether a person has to do it for those guarded; else they only say more of a conflict.
  refused: boolean
  marks: Settled[]
  conflicts: (Diff & { part: number; by: string[]; who: string | null })[]
  taken: { part: number; address: string; heldBy: string; holder: string }[]
}
export class UndoRefused extends AppError {
  readonly why: Refusal
  constructor(why: Refusal, e: AppError) {
    super(e.status, e.code, e.message, e.howToProceed)
    this.why = why
    if (e.extra) this.extra = e.extra
  }
}
const REFUSED: Refusal = { purged: [], guarded: [], refused: false, marks: [], conflicts: [], taken: [] }

// The refusal as it is told: `what` was to be undone. First what nobody can do, then what only a person does, and then
// what they may do anyway.
export function refusalOf(
  why: Refusal,
  what: 'this change' | 'this Sleep' | 'this cleanup' = 'this change',
): UndoRefused {
  const { purged, refused, marks, conflicts, taken } = why
  const rest =
    what !== 'this change' ? ' Or send "partial": true to undo the rest and leave those as they are.' : ''
  if (purged.length)
    return new UndoRefused(
      why,
      conflict(
        'undo_purged',
        `Text was purged from what ${purged.map(({ address }) => `"${address}"`).join(', ')} was before ${what}, so it cannot be put back. Nothing was undone.`,
        `Edit the pages by hand to what they should say, or leave ${what.replace('this', 'the')} as it is.${rest}`,
      ),
    )
  const guarded = why.guarded
  const personDoes =
    'Ask a curator of the brain to undo it in the web, from the log of the wiki, or leave the page as it is.'
  if (refused || marks.length) {
    const err = new AppError(
      403,
      'undo_needs_person',
      `${[
        ...(refused ? guarded : []).map(
          (g) =>
            `A person ${g.reason === 'protected' ? 'protected' : 'corrected'} the page "${g.address}"${g.linksOnly ? ', whose links this undo would write' : g.changed ? `, which changed again after ${what}` : ''}.`,
        ),
        ...marks.map((m) => `${settledWords(m)}, and this undo would take the mark off.`),
      ].join(' ')} A key does not undo over it. Nothing was undone.`,
      personDoes + rest,
    )
    err.extra = {
      pages: [
        ...(refused ? guarded : []).map(({ address, reason }) => ({ address, reason })),
        ...marks.flatMap((m) =>
          [m.a, ...(m.b === null ? [] : [m.b])].map((address) => ({ address, reason: 'marked' as const })),
        ),
      ],
    }
    return new UndoRefused(why, err)
  }
  const said = (d: Diff) =>
    `"${d.address}" (${d.differs
      .map((x) =>
        x === 'revision'
          ? `revision ${d.changeRevision}, now ${d.currentRevision}`
          : x === 'links_in'
            ? `links into it ${d.links.map((l) => `${l.now} from "${l.from}" (${l.kind})`).join(', ')}`
            : x.startsWith('linked_page:')
              ? `"${x.slice(12)}", a page of ${what} that links to it, was written since`
              : `${x.replace('_', ' ')} changed`,
      )
      .join('; ')})`
  const err = conflict(
    'undo_conflict',
    [
      conflicts.length ? `Some pages changed after ${what}: ${conflicts.map(said).join(', ')}.` : '',
      taken.length
        ? `Another page holds an address ${what} would give back: ${taken.map((x) => `"${x.address}" (now the page "${x.heldBy}")`).join(', ')}.`
        : '',
      'Nothing was undone.',
    ]
      .filter(Boolean)
      .join(' '),
    (taken.length
      ? 'An address another page took stays with it: move or retire that page first, by hand, then undo again.'
      : guarded.length
        ? `A person protected ${guarded.map((g) => `"${g.address}"`).join(', ')}: a key does not undo over that. ${personDoes}`
        : 'Look at what came after. To undo a page anyway, send again with "overwrite": the addresses of those pages. Only each page\'s own text, status, addresses and links out go back; links into it from other pages stay as they are. What came after stays in the history.') +
      rest,
  )
  err.extra = {
    pages: conflicts.map(({ part: _p, by: _b, who: _w, ...d }) => d),
    ...(taken.length ? { addresses: taken.map(({ address, heldBy }) => ({ address, heldBy })) } : {}),
  }
  return new UndoRefused(why, err)
}

// Undoes parts of a change, for whoever may, in the turn; null when there is nothing of them to undo. Nothing was written when it
// refuses (UndoRefused).
export async function undoParts(
  c: Ctx,
  { row, brain }: { row: Row; brain: { id: string } },
  input: { parts?: number[]; comment?: string; overwrite?: string[] },
  group?: InGroup,
): Promise<{
  title: string
  undone: { pageId: string; address: string; revision: number }[]
  discarded: number[]
  overwritten: (OverwrittenKept & { part: number })[]
} | null> {
  const { db } = c
  const id = String(row.id)
  const { comment } = input
  const byKey = !personInWeb(c)
  const parts = await partsOf(db, row)
  const numbers = parts.map((p) => p.part)
  for (const n of input.parts ?? [])
    if (!numbers.includes(n))
      throw invalid(`The change has no part ${n}.`, `Its parts are 0 to ${numbers.length - 1}.`)
  const chosen = new Set(input.parts ?? numbers)
  const todo = parts.filter((p) => chosen.has(p.part) && (p.state === 'applied' || group?.again.has(p.part)))
  if (todo.length === 0) return null
  const going = new Set(todo.map((p) => p.part))
  const missing = parts
    .filter((p) => p.state === 'applied' && !going.has(p.part))
    .flatMap((p) => {
      const needs = p.dependsOn.filter((d) => going.has(d))
      return needs.length ? [{ part: p.part, needs }] : []
    })
  if (missing.length) {
    const err = new AppError(
      400,
      'missing_dependencies',
      `Some parts cannot be undone while others stay: ${missing.map((m) => `part ${m.part} needs ${m.needs.join(', ')}`).join('; ')}.`,
      'Undo them together, or leave them all.',
    )
    err.problems = missing
    throw err
  }
  const rows = new Map(
    (await db.query('SELECT * FROM wiki_change_parts WHERE change_id = $1', [id])).map((r) => [
      Number(r.part),
      r,
    ]),
  )
  const pages = new Map(
    (
      await db.query<{ id: string; revision: number; address: string }>(
        'SELECT id, revision, address FROM pages WHERE id = ANY($1)',
        [todo.map((p) => p.pageId)],
      )
    ).map((p) => [p.id, p]),
  )
  const partPages = new Set(parts.map((p) => p.pageId))
  await asEachFound(db, brain.id, [{ change: row, rows: [...rows.values()], going }])
  // A revision before that was purged: the whole undo is refused, so a merge is never split (review round 1, U2).
  const purged: Refusal['purged'] = []
  // Asked for all of them at once, here and below: a whole Sleep is undone one change after another, in the turn.
  const back = todo.filter((p) => !rows.get(p.part)?.created)
  const there = new Set(
    (
      await db.query<{ page_id: string }>(
        `SELECT r.page_id FROM unnest($1::text[], $2::int[]) x(page, revision)
           JOIN page_revisions r ON r.page_id = x.page AND r.revision = x.revision WHERE r.purged_at IS NULL`,
        [back.map((p) => p.pageId), back.map((p) => rows.get(p.part)?.revision_before)],
      )
    ).map((r) => r.page_id),
  )
  for (const p of back) if (!there.has(p.pageId)) purged.push({ part: p.part, address: p.address })
  if (purged.length) throw refusalOf({ ...REFUSED, purged })
  // Written again since: a person decides (CA-A10). An address another page took since stays with it: overwrite does
  // not take it away (review round 1, U4).
  const overwrite = new Set(input.overwrite ?? [])
  const taken: Refusal['taken'] = []
  const had = (p: { part: number }) => (rows.get(p.part)?.addresses_before as string[] | null) ?? []
  const holders = new Map(
    (
      await db.query<{ a: string; id: string; address: string }>(
        `SELECT a.address AS a, p.id, p.address FROM page_addresses a JOIN pages p ON p.id = a.page_id
          WHERE a.brain_id = $1 AND a.address = ANY($2)`,
        [brain.id, back.flatMap(had)],
      )
    ).map((h) => [h.a, h]),
  )
  // Also one of the change itself that is not undone now: it stays as it is, with its addresses.
  const goes = new Set(todo.map((p) => p.pageId))
  for (const p of back) {
    for (const a of had(p)) {
      const h = holders.get(a)
      if (h && h.id !== p.pageId && !goes.has(h.id))
        taken.push({ part: p.part, address: a, heldBy: h.address, holder: h.id })
    }
  }
  // Detect, never merge (replanteo of CA-A10): each page to undo is compared with the state the change left it in —
  // revision, status, what supersedes it, addresses, links out, links in from pages outside the change — and every
  // other page of the change that links to it or did must be as the change (or its earlier undo) left it. Anything
  // different is a conflict for a person; nothing changes. «overwrite» undoes a page anyway, but only its own state:
  // the links into it from outside the change and an address another page holds are left as they are.
  const byPart = new Map(parts.map((p) => [p.pageId, p]))
  const set = (xs: string[]) => new Set(xs)
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, k) => x === b[k])
  // Whether a page is as a revision left it.
  const isAt = async (pageId: string, revision: number) =>
    group
      ? group.isAt(pageId, revision)
      : (await db.one<{ revision: number }>('SELECT revision FROM pages WHERE id = $1', [pageId]))
          ?.revision === revision
  // Who wrote last in these pages; in the group of a Sleep, of the others.
  const own = [...(group?.own ?? [])].flatMap(([page, revisions]) => [...revisions].map((n) => ({ page, n })))
  const lastWrite = async (pageIds: string[]) =>
    pageIds.length
      ? await db.one<{ author_id: string; name: string; at: Date }>(
          `SELECT r.author_id, coalesce(a.name, '') AS name, r.created_at AS at
             FROM pages p JOIN page_revisions r ON r.page_id = p.id
                 AND ${
                   group
                     ? 'NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::int[]) o(page, n) WHERE o.page = r.page_id AND o.n = r.revision)'
                     : 'r.revision = p.revision'
                 }
             LEFT JOIN accounts a ON a.id = r.author_id WHERE p.id = ANY($1) ORDER BY r.created_at DESC, r.revision DESC LIMIT 1`,
          [pageIds, ...(group ? [own.map((o) => o.page), own.map((o) => o.n)] : [])],
        )
      : undefined
  const addressOf = async (pageId: string) =>
    String(
      (await db.one<{ address: string }>('SELECT address FROM pages WHERE id = $1', [pageId]))?.address ??
        pageId,
    )
  // For a key: the pages only a person undoes, and why: those corrected, and those protected that changed since.
  const asked = new Map<number, PartOfChange>(
    todo.map((p) => [p.part, { pageId: p.pageId, row: rows.get(p.part) as Row, changePages: partPages }]),
  )
  const { protectedPages, correctedParts, outside } = await guardedInUndo(c, brain.id, [...asked.values()])
  const correctedPages = new Set([...correctedParts].map((p) => p.pageId))
  const guarded: Refusal['guarded'] = []
  let refused = false
  const conflicts: Refusal['conflicts'] = []
  const overwritten: (OverwrittenKept & { part: number })[] = []
  const incoming = new Map<string, boolean>()
  const states = await afterStates(
    db,
    todo.map((p) => p.pageId),
  )
  const into = new Map(todo.map((p) => [p.pageId, [] as { fromPage: string; kind: string }[]]))
  for (const l of await db.query<{ to_page: string; from_page: string; kind: string }>(
    'SELECT to_page, from_page, kind FROM page_links WHERE to_page = ANY($1)',
    [todo.map((p) => p.pageId)],
  ))
    into.get(l.to_page)?.push({ fromPage: l.from_page, kind: l.kind })
  for (const p of todo) {
    const r = rows.get(p.part) as Row
    const now = pages.get(p.pageId)
    const differs: string[] = []
    const links: Diff['links'] = []
    const blame = new Set<string>()
    if (!now || !(await isAt(p.pageId, p.revisionAfter))) {
      differs.push('revision')
      blame.add(p.pageId)
    }
    if (r.status_after != null || r.addresses_after != null || r.links_out_after != null) {
      const st = states.get(p.pageId) as AfterState
      if (
        r.status_after != null &&
        (st.status !== r.status_after || st.supersededBy !== (r.superseded_by_after ?? null))
      )
        differs.push('status')
      if (r.addresses_after != null && !same(st.addresses, r.addresses_after as string[]))
        differs.push('addresses')
      const typed = (links: string[]) =>
        group?.purged(p.pageId) ? links.filter((l) => !l.startsWith('mentions ')) : links
      if (r.links_out_after != null && !same(typed(st.linksOut), typed(r.links_out_after as string[])))
        differs.push('links_out')
    }
    type L = { fromPage: string; kind: string }
    const before = (r.links_in_before as L[] | null) ?? []
    const after = (r.links_in_after as L[] | null) ?? null
    const nowIn = into.get(p.pageId) ?? []
    if (after) {
      const outside = (l: L) => l.fromPage !== p.pageId && !partPages.has(l.fromPage)
      const k = (l: L) => `${l.fromPage} ${l.kind}`
      const want = set(after.filter(outside).map(k))
      const have = set(nowIn.filter(outside).map(k))
      for (const l of nowIn.filter(outside)) {
        if (!want.has(k(l))) {
          links.push({ from: await addressOf(l.fromPage), kind: l.kind, now: 'added' })
          blame.add(l.fromPage)
        }
      }
      for (const l of after.filter(outside)) {
        if (!have.has(k(l))) {
          links.push({ from: await addressOf(l.fromPage), kind: l.kind, now: 'removed' })
          blame.add(l.fromPage)
        }
      }
      if (links.length) differs.push('links_in')
      // Pages of the change that link (or linked) to it: each must be as the change, or its own earlier undo, left it.
      const related = new Set(
        [...before, ...after, ...nowIn]
          .map((l) => l.fromPage)
          .filter((f) => f !== p.pageId && partPages.has(f)),
      )
      for (const f of related) {
        const q = byPart.get(f)
        if (!q || going.has(q.part)) continue
        const qr = rows.get(q.part) as Row
        const expected = q.state === 'applied' ? q.revisionAfter : Number(qr.undo_revision ?? -1)
        if (!(await isAt(f, expected))) {
          differs.push(`linked_page:${await addressOf(f)}`)
          blame.add(f)
        }
      }
    }
    const address = now?.address ?? p.address
    // In a group, a page is named for all its changes, and only those that are not as they were left go over anything.
    const forced =
      group === undefined
        ? overwrite.has(p.address) || overwrite.has(address)
        : group.over.has(p.pageId) && differs.length > 0
    incoming.set(p.pageId, !forced)
    // The other pages whose links it would write; none with «overwrite», which leaves them as they are.
    for (const o of forced ? [] : (outside.get(asked.get(p.part) as PartOfChange) ?? [])) {
      refused = true
      if (!guarded.some((g) => g.linksOnly && g.address === o.address))
        guarded.push({
          part: p.part,
          address: o.address,
          reason: 'correction',
          changed: false,
          linksOnly: true,
        })
    }
    if (correctedPages.has(p.pageId)) {
      guarded.push({ part: p.part, address, reason: 'correction', changed: differs.length > 0 })
      refused = true
    }
    if (!differs.length) continue
    if (protectedPages.has(p.pageId) && !correctedPages.has(p.pageId)) {
      guarded.push({ part: p.part, address, reason: 'protected', changed: true })
      if (forced) refused = true
    }
    const later = (
      await db.query<{ revision: number; author_id: string }>(
        'SELECT revision, author_id FROM page_revisions WHERE page_id = $1 AND revision > $2 ORDER BY revision',
        [p.pageId, p.revisionAfter],
      )
    ).filter((x) => !group?.own.get(p.pageId)?.has(Number(x.revision)))
    if (forced) {
      overwritten.push({
        part: p.part,
        address,
        revisions: later.map((x) => Number(x.revision)),
        editedById: [...new Set(later.map((x) => String(x.author_id)))],
        leftAsIs: differs.filter((d) => d !== 'revision'),
      })
      continue
    }
    const who = await lastWrite([...blame])
    conflicts.push({
      part: p.part,
      by: [...blame],
      who: who?.author_id ?? null,
      address,
      changeRevision: p.revisionAfter,
      currentRevision: Number(group?.was.get(p.pageId) ?? now?.revision ?? p.revisionAfter),
      editedBy: who?.name ?? '',
      editedAt: who ? who.at.toISOString() : '',
      differs,
      links,
    })
  }
  // Each as the undo would leave it: with «overwrite», the links into a page stay.
  const undoing = [...asked.values()].map(
    (p): Undoing => ({ ...p, keepsIncoming: incoming.get(p.pageId) === false }),
  )
  const marks = (await marksInUndo(c, brain.id, [undoing])).get(undoing) ?? []
  if (refused || marks.length || conflicts.length || taken.length)
    throw refusalOf({ purged, guarded, refused, marks, conflicts, taken })
  const items: ApplyItem[] = []
  const restore: { part: number; op: RestoreOp; lost: boolean }[] = []
  const ownersBefore: Record<string, string> = {}
  for (const p of todo) {
    const r = rows.get(p.part) as Row
    if (!r.created) for (const a of (r.addresses_before as string[]) ?? []) ownersBefore[a] = p.pageId
  }
  for (const p of todo) {
    const r = rows.get(p.part) as Row
    const addressesBefore = (r.addresses_before as string[]) ?? []
    // A page whose addresses another page of the change now holds (a merge) goes first, so the others' links find it.
    const lost = addressesBefore.some((a) => holders.has(a) && holders.get(a)?.id !== p.pageId)
    const kept = keptLinks(r)
    restore.push({
      part: p.part,
      lost,
      op: {
        op: 'restore',
        address: pages.get(p.pageId)?.address ?? p.address,
        reason: comment ?? 'Undone.',
        pageId: p.pageId,
        created: Boolean(r.created),
        revisionBefore: r.revision_before == null ? null : Number(r.revision_before),
        addressBefore: r.address_before == null ? null : String(r.address_before),
        statusBefore: r.status_before == null ? null : String(r.status_before),
        supersededByBefore: r.superseded_by_before == null ? null : String(r.superseded_by_before),
        addressesBefore,
        addressesAdded: (r.addresses_added as string[]) ?? [],
        linksInBefore: (r.links_in_before as RestoreOp['linksInBefore']) ?? [],
        linksInAfter: (r.links_in_after as RestoreOp['linksInAfter']) ?? null,
        restoreIncoming: incoming.get(p.pageId) ?? false,
        changePages: [...partPages],
        ownersBefore,
        linksOutBefore: kept?.typed ?? null,
        mentionsBefore: kept?.mentions ?? null,
        note: `undo of change ${id}`,
      },
    })
  }
  restore.sort((a, b) => Number(b.lost) - Number(a.lost))
  for (const r of restore) items.push({ op: r.op, index: r.part })
  const title = await titleOf(c, row)
  // The parts of the proposal: those undone, and those still waiting that need one of them (review round 1, U3).
  const discarded = row.proposal_id ? await discardWith(c, String(row.proposal_id), todo) : []
  const all = parts.every((p) => p.state !== 'applied' || going.has(p.part))
  // The proposal it comes from, through however many undos: the log, the activity and the revisions name it, so
  // purging the proposal reaches them all.
  const root = await rootProposal(db, id)
  // A group looks at it once, before and after all of it.
  const was =
    byKey || group
      ? null
      : await beforeUndo(
          c,
          brain.id,
          restore.map((r) => r.op.pageId),
        )
  const these = { brainId: brain.id, changeId: id, parts: restore.map((r) => r.part) }
  const errors = byKey ? [] : await errorsOfUndo(db, these)
  // Its sources are undone, whoever did it: those of the errors, and more.
  const sources = await sourcesOf(db, these)
  const applied = await applyOps(c, db, brain.id, items, {
    kind: 'undo',
    entries: sources.map((r) => r.id),
    ...(root === null ? {} : { proposalId: root }),
    summary: `${all ? 'Undone' : 'Partly undone'}: ${title}${discarded.length ? ` (${discarded.length} waiting part${discarded.length === 1 ? '' : 's'} discarded)` : ''}`,
    reason: comment ?? '',
  })
  await marksBack(db, id)
  const guards = await protectionBack(
    db,
    id,
    restore.map((r) => r.op.pageId),
  )
  if (was) await broughtBack(c, brain.id, was, comment ?? '')
  const last = new Map(applied.revised.map((r) => [r.pageId, r]))
  await db.query(
    `UPDATE wiki_change_parts x SET state = 'undone', undone_by_person = $4, undo_revision = u.revision
       FROM unnest($2::int[], $3::int[]) u(part, revision) WHERE x.change_id = $1 AND x.part = u.part`,
    [id, restore.map((r) => r.part), restore.map((r) => last.get(r.op.pageId)?.revision ?? null), !byKey],
  )
  const left = await db.one<{ n: number }>(
    "SELECT count(*)::int AS n FROM wiki_change_parts WHERE change_id = $1 AND state = 'applied'",
    [id],
  )
  await db.query(
    `UPDATE wiki_changes SET state = $2, decided_by = $3, decided_at = $4, comment = coalesce($5, comment),
            undo_log_id = $6 WHERE id = $1`,
    [id, left?.n ? 'partly_undone' : 'undone', c.who.accountId, c.clock(), comment ?? null, applied.logId],
  )
  // A key that undoes an undo brings back what that one had undone, and nothing else; a curator's hand did more
  // already, in applyOps. All the entries are locked together, and in order.
  const lifted = byKey ? await marksOfUndo(db, id, inForceBefore(applied.before)) : []
  await lockItems(db, brain.id, [...sources.map((r) => r.id), ...lifted.map((m) => m.entry_id)])
  if (!byKey) await personUndid(db, c, these, errors)
  await lift(db, lifted)
  await markUndone(db, { ...these, at: c.clock() }, sources)
  // The log line of the undo belongs to this change; a key's undo is itself a change, which can be undone (plan §2.4).
  if (byKey)
    await recordChange(db, c, {
      brainId: brain.id,
      logId: applied.logId,
      before: applied.before,
      revised: applied.revised,
      marks: applied.marks,
      guards,
      merged: applied.merged,
      undo: row,
    })
  else await db.query('UPDATE wiki_log SET change_id = $2 WHERE id = $1', [applied.logId, id])
  const undone = restore.map((r) => {
    const v = last.get(r.op.pageId)
    return { pageId: r.op.pageId, address: v?.address ?? r.op.address, revision: v?.revision ?? 0 }
  })
  return { title, undone, discarded, overwritten }
}

// The operations of the proposal behind the parts undone are «undone»; a part of it still waiting that needs one of them
// (directly or through others) cannot apply any more, so it is discarded with the undo, «undone» too (review round 1,
// U3). Returns the discarded parts.
export async function discardWith(
  ctx: Ctx,
  proposalId: string,
  todo: { opIndex?: number | null }[],
): Promise<number[]> {
  const db = ctx.db
  const rows = await db.query<{ idx: number; op: Op; status: string }>(
    'SELECT idx, op, status FROM proposal_ops WHERE proposal_id = $1 ORDER BY idx',
    [proposalId],
  )
  const undone = new Set(todo.flatMap((p) => (p.opIndex == null ? [] : [p.opIndex])))
  await db.query(
    "UPDATE proposal_ops SET status = 'undone' WHERE proposal_id = $1 AND idx = ANY($2) AND status = 'applied'",
    [proposalId, [...undone]],
  )
  const deps = dependencies(rows.map((r) => r.op))
  // Also one undone before, for a proposal that had been returned meanwhile (undo-sleep.ts).
  const gone = new Set([...undone, ...rows.filter((r) => r.status === 'undone').map((r) => Number(r.idx))])
  const out: number[] = []
  let grew = true
  while (grew) {
    grew = false
    for (const r of rows) {
      const i = Number(r.idx)
      if (r.status !== 'pending' || gone.has(i)) continue
      if ((deps[i] ?? []).some((j) => gone.has(j))) {
        gone.add(i)
        out.push(i)
        grew = true
      }
    }
  }
  if (out.length)
    await db.query("UPDATE proposal_ops SET status = 'undone' WHERE proposal_id = $1 AND idx = ANY($2)", [
      proposalId,
      out,
    ])
  // A proposal left with nothing waiting stops waiting (review round 2, V3): it was applied at once, and its undone
  // parts say the rest (M2 keeps «applied» for a proposal applied at once and undone after, as for a whole undo).
  await db.query(
    `UPDATE proposals SET status = 'applied'
      WHERE id = $1 AND status IN ('partially_applied', 'pending')
        AND NOT EXISTS (SELECT 1 FROM proposal_ops WHERE proposal_id = $1 AND status = 'pending')
        AND EXISTS (SELECT 1 FROM proposal_ops WHERE proposal_id = $1 AND status IN ('applied', 'undone'))`,
    [proposalId],
  )
  return out.sort((a, b) => a - b)
}

// What the change was called: its proposal's title, or its log line (a direct write: «Written directly by …: …»).
async function titleOf(ctx: Ctx, row: Row): Promise<string> {
  const r = await ctx.db.one<{ title: string }>(
    `SELECT coalesce(p.title, l.summary) AS title FROM wiki_log l LEFT JOIN proposals p ON p.id = $2 WHERE l.id = $1`,
    [row.log_id, row.proposal_id],
  )
  return r?.title ?? 'a change'
}

// Who made it, for the correction: the proposal's author and agent, or the account of the key that wrote it (M7). The
// correction refers to the proposal when there is one, so purging the proposal takes it away too.
export async function whoMade(
  ctx: Ctx,
  row: Row,
): Promise<{ authorId: string; agent: string | null; ref: string }> {
  if (row.proposal_id) {
    const p = await ctx.db.one<{ author_id: string; agent: string | null }>(
      'SELECT author_id, agent FROM proposals WHERE id = $1',
      [row.proposal_id],
    )
    if (p) return { authorId: p.author_id, agent: p.agent, ref: String(row.proposal_id) }
  }
  return { authorId: String(row.actor_id), agent: null, ref: String(row.id) }
}
