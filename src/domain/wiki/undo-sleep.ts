// Undoing a whole Sleep (spec rsc-brain-sleep, S9; plan §8): every change of the wiki made in it goes back, from the last to
// the first, and the entries it joined are apart again. In one transaction and one turn, each change through the one way there
// is of undoing one (undo.ts), so its pages, its marks and its errors are as if somebody undid them one by one.
//   - What changed after the Sleep, an address another page took, a text that was purged, or what only a person undoes is
//     told all at once, and nothing is undone. With «overwrite», over those pages, as with one change. With «partial», the
//     rest is undone, and the answer says what stays and why (`notUndone`): what a page that stays needs stays with it.
//   - What was undone and somebody brought back since, from the history or by undoing that undo, is of the Sleep again, by the
//     rule by which it is told (standing.ts). From the history, or written over since, it changed after the Sleep.
//   - The Sleep may have changed a page twice. Once the second change is undone the page has another number, and is as the
//     first one left it (`isAt`).
//   - The Sleep may have undone one of its own changes. That undo is not undone: both are left as they are, and what was
//     before them is already there. The undo of that undo is, and so on, by turns. When one of them went over something else,
//     they are undone one after the other, as they were done.
//   - One that is open still ends here, half done, before the first change is undone: what a key undoes is no change of the
//     Sleep, or undoing it again would undo that. A refusal ends nothing, nor does an undo that took nothing back.
//   - In a cleanup with the permission of a person (permit.ts), what it returned waits again, and the marks it took off are there
//     again with their pages (cleanup-marks.ts). What it approved stays decided, as the proposals of a Sleep.
//   - Of the entries, only what the Sleep said by itself: that one supersedes another. What a person confirmed is theirs. The
//     entry goes back to whatever superseded it before, if anything did.
import { AppError, conflict, denied, notFound } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { type Brain, brainWith, type Ctx, ok, personInWeb } from '../context.ts'
import { emit } from '../events.ts'
import { lockItems } from '../evidence.ts'
import { type Kind, named, refuseInSleep, TITLES, takeAway } from '../sleep.ts'
import { keptLinks, mayUndoIn, partsOf, teach, UNDONE } from './changes.ts'
import { type Did, pagesNow } from './standing.ts'
import { inTurn } from './turn.ts'
import {
  discardWith,
  type InGroup,
  onceFor,
  type Refusal,
  refusalOf,
  saidWith,
  UndoRefused,
  undoParts,
  whoMade,
} from './undo.ts'
import { type Before, beforeUndo, broughtBack } from './undone.ts'

export type UndoSleepInput = {
  comment?: string
  overwrite?: string[]
  partial?: boolean
  requestKey?: string
}
export const NOT_UNDONE = [
  // Written again after the Sleep, or what links to it was.
  'changed',
  // Another page has an address it had.
  'address_taken',
  // The text it would go back to was purged.
  'purged',
  // For a key: a person corrected it, protected it, or marked it as fine.
  'corrected',
  'protected',
  'marked',
  // It goes with another page that stays.
  'linked',
] as const
export type NotUndone = {
  address: string
  why: (typeof NOT_UNDONE)[number]
  // The page it is because of, when it is another.
  other?: string
  // Who changed it last, and when.
  editedBy?: string
  editedAt?: string
}
// As kept with a request key: names are read when answering.
type Stays = Omit<NotUndone, 'editedBy'> & { editedById?: string }
// While it is undone: `other` by its id too, as two pages may say that they have one address.
type Staying = Stays & { otherId?: string }
const asKept = ({ otherId: _, ...x }: Staying): Stays => x
type Pair = { from: string; to: string }
export const STILL = ['person', 'others', 'said', 'waits'] as const
export type SleepUndone =
  | {
      sleep: string
      undone: { address: string; revision: number }[]
      notUndone: NotUndone[]
      // The entries that are apart again: `to` was superseded by `from`.
      separated: Pair[]
      // What it said of two entries that stays: a person confirmed it (person); somebody else says it too, or something else
      // since (others); it is no joining (said); or it waits for a person (waits).
      stillRelated: (Pair & { kind: string; why: (typeof STILL)[number] })[]
      // Parts of its proposals that waited and needed what was undone.
      discarded: { proposal: string; parts: number[] }[]
      // Its proposals that still wait for a person.
      waiting: string[]
      // Those that it returned, with the permission of a person, and that wait again.
      waitingAgain?: string[]
      correction?: string
      // The revisions of others that it went over, and what of theirs it left as it is, as in the undo of one change.
      overwritten?: { address: string; revisions: number[]; leftAsIs: string[] }[]
    }
  | { alreadyUndone: true }

type Kept =
  | (Omit<Exclude<SleepUndone, { alreadyUndone: true }>, 'notUndone'> & { notUndone: Stays[] })
  | { alreadyUndone: true }

async function withNames(db: Db, stays: Stays[]): Promise<NotUndone[]> {
  const ids = [...new Set(stays.flatMap((x) => x.editedById ?? []))]
  const names = new Map(
    (ids.length
      ? await db.query<{ id: string; name: string }>('SELECT id, name FROM accounts WHERE id = ANY($1)', [
          ids,
        ])
      : []
    ).map((a) => [a.id, a.name]),
  )
  return stays.map(({ editedById, ...x }) => ({
    ...x,
    ...(editedById === undefined ? {} : { editedBy: names.get(editedById) ?? '' }),
  }))
}

type Part = {
  change: string
  part: number
  page: string
  created: boolean
  // The page was retired before the change.
  wasRetired: boolean
  state: string
  before: number | null
  after: number
  undoneAt: number | null
  // The part of the Sleep that it undid, if any.
  undid?: Part | undefined
  address: string
  // The pages at the other end of its links, in or out, before the change or after it.
  linked: string[]
  // Its state, its addresses and its links out and in, as the change found them and as it left them.
  found: string
  leaves: string
}

// The links out as a change left them, but for those of the text, which go with it.
const typed = (links: unknown): string[] =>
  ((links as string[] | null) ?? []).filter((l) => !l.startsWith('mentions '))
function stateOf(status: unknown, by: unknown, addresses: unknown, out: string[], into: unknown): string {
  const from = ((into as { fromPage: string; kind: string }[] | null) ?? []).map(
    (l) => `${l.kind} ${l.fromPage}`,
  )
  return JSON.stringify([
    status,
    by,
    [...((addresses as string[] | null) ?? [])].sort(),
    out.sort(),
    from.sort(),
  ])
}

export async function undoSleep(ctx: Ctx, id: string, input: UndoSleepInput): Promise<SleepUndone> {
  const comment = saidWith(input)
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { sleep, brain, role, purged } = await inTurn(c, (lock) => mayUndoSleep(c, id, lock), {
      notes: comment !== undefined,
    })
    const answer = async (k: Kept): Promise<SleepUndone> =>
      'alreadyUndone' in k ? k : { ...k, notUndone: await withNames(db, k.notUndone) }
    const { seen, keep } = await onceFor<Kept>(c, input.requestKey, [
      'sleep.undo',
      sleep.id,
      comment ?? null,
      input.overwrite ?? null,
      input.partial ?? false,
    ])
    if (seen) return answer(seen)
    // Its comment becomes a correction: said before any work.
    if (comment !== undefined) await refuseInSleep(c, brain.id, 'write corrections, and a comment is one')
    if (purged)
      throw conflict(
        'purged_meanwhile',
        'Text was purged from this brain while your undo waited; nothing was undone.',
        `Look at the ${named(sleep.kind)} as it is now and undo it again, with the comment written anew.`,
      )
    // The session first, as whoever closes it: the entries come after (turn.ts).
    const running = sleep.state === 'open'
    if (running) {
      await db.query('SAVEPOINT brain_sleep_ends')
      await takeAway(c, sleep, true)
      await ok(c, 'sleep.end', brain.id, String(sleep.id))
    }
    // Its session is over, and nothing of this is of it.
    const { session, ...rest } = c
    const mine = session === undefined || session === sleep.session_id ? rest : c
    const { out, did } = await undoAll(mine, { brain, role }, sleep, {
      ...input,
      ...(comment === undefined ? {} : { comment }),
    })
    // It is over because something of it was undone: else whoever may not end it would end it so. A cleanup also with nothing
    // to undo, for whoever may end one (endSleep): they said no to it, and its permission would go on.
    if (running) {
      if (!did && !(sleep.kind === 'cleanup' && role === 'curator'))
        await db.query('ROLLBACK TO SAVEPOINT brain_sleep_ends')
      await db.query('RELEASE SAVEPOINT brain_sleep_ends')
    }
    await keep(out)
    return answer(out)
  })
}

// Whoever may undo a change of the wiki may undo a Sleep; outside the brain it does not exist.
async function mayUndoSleep(
  c: Ctx,
  id: string,
  lock: boolean,
): Promise<{ sleep: Row; brain: Brain; role: string }> {
  const of = await c.db.one('SELECT id, brain_id FROM sleeps WHERE id = $1 OR session_id = $1', [id])
  if (!of) throw notFound('Sleep')
  const at = await brainWith(c, 'Sleep', of.brain_id, lock ? 'share' : null)
  await mayUndoIn(c, at, lock)
  // Not locked: whoever writes in it has the turn, or its session (the sweep), which comes before it.
  const sleep = (await c.db.one('SELECT * FROM sleeps WHERE id = $1', [of.id])) as Row
  return { sleep, brain: at.brain, role: at.role }
}

// `did`: whether anything was taken back: a change, or what the Sleep said of two entries, which may have been apart no more or
// joined by somebody else too.
async function undoAll(
  c: Ctx,
  { brain, role }: { brain: Brain; role: string },
  sleep: Row,
  input: UndoSleepInput,
): Promise<{ out: Kept; did: boolean }> {
  const { db } = c
  const changes = await db.query('SELECT * FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order DESC', [
    sleep.id,
  ])
  const parts = (
    await db.query(
      `SELECT change_id, part, page_id, created, state, revision_before, revision_after, undo_revision, address_after,
              links_in_before, links_in_after,
              status_before, status_after, superseded_by_before, superseded_by_after, addresses_before, addresses_after,
              links_out_before, links_out_after
         FROM wiki_change_parts WHERE change_id = ANY($1) ORDER BY change_id, part`,
      [changes.map((x) => x.id)],
    )
  ).map(
    (r): Part => ({
      change: String(r.change_id),
      part: Number(r.part),
      page: String(r.page_id),
      created: Boolean(r.created),
      wasRetired: r.status_before === 'retired',
      state: String(r.state),
      before: r.revision_before == null ? null : Number(r.revision_before),
      after: Number(r.revision_after),
      undoneAt: r.undo_revision == null ? null : Number(r.undo_revision),
      address: String(r.address_after),
      linked: [
        ...[r.links_in_before, r.links_in_after].flatMap((l) =>
          ((l as { fromPage: string }[] | null) ?? []).map((x) => x.fromPage),
        ),
        ...(keptLinks(r)?.typed ?? []).map((x) => x.toPage),
        ...typed(r.links_out_after).map((x) => x.split(' ')[1] as string),
      ],
      found: r.created
        ? stateOf('retired', null, [], [], [])
        : stateOf(
            r.status_before,
            r.superseded_by_before,
            r.addresses_before,
            (keptLinks(r)?.typed ?? []).map((l) => `${l.kind} ${l.toPage}`),
            r.links_in_before,
          ),
      leaves: stateOf(
        r.status_after,
        r.superseded_by_after,
        r.addresses_after,
        typed(r.links_out_after),
        r.links_in_after,
      ),
    }),
  )
  const partsBy = new Map(changes.map((x) => [String(x.id), parts.filter((p) => p.change === x.id)]))
  const pages = new Map(
    (
      await db.query<{ id: string; address: string; revision: number }>(
        'SELECT id, address, revision FROM pages WHERE id = ANY($1)',
        [[...new Set(parts.map((p) => p.page))]],
      )
    ).map((p) => [p.id, p]),
  )
  const said = await db.query(
    'SELECT * FROM relations WHERE brain_id = $1 AND sleep_id = $2 ORDER BY created_at, id',
    [brain.id, sleep.id],
  )
  const joined = said.filter((r) => r.kind === 'supersedes' && r.status === 'active' && r.decided_at == null)

  // Which revision each page is as. What an undo wrote is as what it put back.
  const restores = new Map<string, number>()
  for (const r of await db.query(
    `SELECT page_id, revision, restores, substr(note, length('undo of change ') + 1) AS undid FROM page_revisions
      WHERE page_id = ANY($1) AND kind = 'undo'`,
    [[...pages.keys()]],
  )) {
    if (r.restores != null) restores.set(`${r.page_id} ${r.revision}`, Number(r.restores))
    // By what the revision says, for the part that was undone only says who undid it last; that goes in a purge.
    const u = parts.find((p) => p.page === r.page_id && p.after === Number(r.revision))
    if (u)
      u.undid = parts.find(
        (p) =>
          p.page === u.page && p !== u && (r.undid == null ? p.undoneAt === u.after : p.change === r.undid),
      )
  }
  const at = new Map<string, Set<number>>()
  const now = (page: string, ...revisions: number[]) => {
    const all = new Set<number>()
    for (let n of revisions) for (; !all.has(n); n = restores.get(`${page} ${n}`) ?? n) all.add(n)
    at.set(page, all)
  }
  for (const p of pages.values()) now(p.id, p.revision)
  const isAt = (page: string, revision: number) => at.get(page)?.has(revision) ?? false
  const its = await pagesNow(db, [...pages.keys()])
  const did = (p: Part): Did => ({ ...p, applied: p.state === 'applied' })
  const standing = (p: Part) => its.stands(did(p))
  // Of those undone before, what is there again because what had undone it is undone here.
  const returned = new Set<Part>()

  const untouched = ownUndos(changes, partsBy)
  const left = changes.filter((x) => !untouched.has(String(x.id)))
  const sentBack = await returnedIn(db, String(sleep.id))
  // A curator allowed that it was returned, so only a curator makes it wait again.
  if (sentBack.length > 0 && role !== 'curator')
    throw denied(
      `This ${named(sleep.kind)} returned ${sentBack.length} proposal${sentBack.length === 1 ? '' : 's'}, and only a curator makes them wait again. Nothing was undone.`,
      'Leave it, and tell the person: a curator undoes it in the log of the wiki, in the web, or with their own key.',
    )
  if (
    joined.length === 0 &&
    sentBack.length === 0 &&
    !left.some((x) => partsBy.get(String(x.id))?.some(standing))
  )
    return { out: { alreadyUndone: true }, did: false }

  // All that this will write in, at once and in order: the pages, and then the entries they cite, would cite again or cited
  // for the Sleep, and the two of each that it joined. Whoever relates two of them takes no turn (turn.ts).
  await lockItems(db, brain.id, [
    ...pages.keys(),
    ...(await citedIn(
      db,
      left.map((x) => String(x.id)),
    )),
    ...joined.flatMap((r) => [String(r.from_id), String(r.to_id)]),
  ])

  const own = new Map<string, Set<number>>([...pages.keys()].map((p) => [p, new Set()]))
  for (const p of parts) for (let n = (p.before ?? 0) + 1; n <= p.after; n++) own.get(p.page)?.add(n)
  const over = pagesNamed(
    input.overwrite ?? [],
    parts,
    pages,
    await holders(db, brain.id, input.overwrite ?? []),
  )
  const stays = new Map<string, Staying>()
  const refused: Refusal = { purged: [], guarded: [], refused: false, marks: [], conflicts: [], taken: [] }
  const undone = new Map<string, { address: string; revision: number }>()
  const discarded: { proposal: string; parts: number[] }[] = []
  const overwritten = new Map<string, { revisions: Set<number>; leftAsIs: Set<string> }>()
  const done: Row[] = []
  // Before the changes are undone: a part that needs one that is taken back goes with it, as one that waited all the time.
  await waitAgain(db, String(sleep.id), sentBack)
  for (const id of sentBack) {
    const gone = await discardWith(c, id, [])
    if (gone.length > 0) discarded.push({ proposal: id, parts: gone })
  }
  const looked: Before | null = personInWeb(c) ? await beforeUndo(c, brain.id, [...pages.keys()]) : null

  for (const change of left) {
    const mine = partsBy.get(String(change.id)) as Part[]
    const there = new Set(mine.filter(standing).map((p) => p.part))
    const again = new Set(mine.filter((p) => p.state !== 'applied' && there.has(p.part)).map((p) => p.part))
    const going = new Set(there)
    const group: InGroup = {
      isAt,
      purged: its.purged,
      again,
      own,
      over,
      was: new Map([...pages.values()].map((p) => [p.id, p.revision])),
    }
    const out = await (async () => {
      for (;;) {
        await keepWhatIsNeeded(c, change, mine, there, going, stays, pages)
        if (going.size === 0) return null
        await db.query('SAVEPOINT brain_undo')
        try {
          const r = await undoParts(
            c,
            { row: change, brain },
            {
              parts: [...going],
              // Said once, with the last change: whoever purges any of them takes it away (purge.ts).
              ...(input.comment !== undefined && done.length === 0 ? { comment: input.comment } : {}),
            },
            group,
          )
          await db.query('RELEASE SAVEPOINT brain_undo')
          return r
        } catch (e) {
          // Told late, by the one that writes: what a key undoes would take off what a person marked (apply.ts).
          const marked = e instanceof AppError && e.code === 'waits_for_person' && input.partial === true
          if (!marked && !(e instanceof UndoRefused)) throw e
          await db.query('ROLLBACK TO SAVEPOINT brain_undo')
          await db.query('RELEASE SAVEPOINT brain_undo')
          if (e instanceof UndoRefused) notNow(e.why, { mine, going, stays, pages, refused })
          else
            for (const p of mine.filter((x) => going.has(x.part)))
              stays.set(p.page, { address: String(pages.get(p.page)?.address), why: 'marked' })
        }
      }
    })()
    if (!out) continue
    done.push(change)
    for (const u of out.undone) {
      const p = mine.find((x) => x.page === u.pageId) as Part
      own.get(p.page)?.add(u.revision)
      now(p.page, u.revision, ...(p.before === null ? [] : [p.before]))
      its.undone(did(p), u.revision, p.before, p.created || p.wasRetired)
      undone.set(p.page, { address: u.address, revision: u.revision })
      // What it had undone is back; and if that was an undo, what that one had undone is not.
      if (p.undid) returned.add(p.undid)
      if (p.undid?.undid) returned.delete(p.undid.undid)
    }
    for (const o of out.overwritten) {
      const page = String(mine.find((p) => p.part === o.part)?.page)
      const was = overwritten.get(page) ?? { revisions: new Set(), leftAsIs: new Set() }
      overwritten.set(page, {
        revisions: new Set([...was.revisions, ...o.revisions]),
        leftAsIs: new Set([...was.leftAsIs, ...o.leftAsIs]),
      })
    }
    if (out.discarded.length > 0)
      discarded.push({ proposal: String(change.proposal_id), parts: out.discarded })
  }
  if (stays.size > 0 && !input.partial) {
    const err = refusalOf(refused, sleep.kind === 'cleanup' ? 'this cleanup' : 'this Sleep')
    err.extra = { ...err.extra, notUndone: await withNames(db, [...stays.values()].map(asKept)) }
    throw err
  }

  await markApplied(
    db,
    [...returned].filter((p) => stays.has(p.page)),
  )
  const { separated, still } = await separate(c, brain.id, joined)
  if (looked && undone.size > 0)
    await broughtBack(c, brain.id, { ...looked, pages: new Set(undone.keys()) }, input.comment ?? '')
  const correction =
    input.comment !== undefined && (done.length > 0 || separated.length > 0)
      ? await teachOf(c, brain.id, sleep, done, [...undone.values()], input.comment)
      : null
  if (done.length > 0 || separated.length > 0 || sentBack.length > 0)
    await db.query(
      `UPDATE sleeps SET undone_at = $2, undone_by = $3,
              stopped_by = CASE WHEN state = 'left' AND $4 THEN coalesce(stopped_by, $3) ELSE stopped_by END WHERE id = $1`,
      [sleep.id, c.clock(), c.who.accountId, personInWeb(c)],
    )
  const waiting = await db.query<{ id: string }>(
    "SELECT id FROM proposals WHERE sleep_id = $1 AND status IN ('pending', 'partially_applied') ORDER BY created_at, id",
    [sleep.id],
  )
  // Not those of which nothing is left to decide.
  const waitsAgain = await db.query<{ id: string }>(
    "SELECT id FROM proposals WHERE id = ANY($1) AND status IN ('pending', 'partially_applied')",
    [sentBack],
  )
  const again = sentBack.filter((id) => waitsAgain.some((p) => p.id === id))
  const lost = new Map<string, number[]>()
  for (const d of discarded) lost.set(d.proposal, [...(lost.get(d.proposal) ?? []), ...d.parts])
  const pair = (r: Row): Pair => ({ from: String(r.from_id), to: String(r.to_id) })
  // Where each page is now: undoing the last changes of one that stays may have moved it.
  const moved = new Map([...pages.values()].map((p) => [p.address, undone.get(p.id)?.address ?? p.address]))
  const out: Kept = {
    sleep: String(sleep.id),
    undone: [...undone.values()],
    notUndone: [...stays].map(([page, x]) => ({
      ...asKept(x),
      address: undone.get(page)?.address ?? x.address,
      ...(x.other === undefined
        ? {}
        : {
            other: (x.otherId === undefined ? moved.get(x.other) : undone.get(x.otherId)?.address) ?? x.other,
          }),
    })),
    separated,
    stillRelated: [
      ...still,
      ...said
        .filter((r) => r.status !== 'rejected' && !joined.includes(r))
        .map((r) => ({
          ...pair(r),
          kind: String(r.kind),
          why: (r.status === 'pending_person'
            ? 'waits'
            : r.decided_at == null
              ? 'said'
              : 'person') as (typeof STILL)[number],
        })),
    ],
    discarded: [...lost].map(([proposal, its]) => ({ proposal, parts: its.sort((a, b) => a - b) })),
    waiting: waiting.map((p) => p.id),
    ...(again.length > 0 ? { waitingAgain: again } : {}),
    ...(correction ? { correction } : {}),
    ...(overwritten.size > 0
      ? {
          overwritten: [...overwritten].map(([page, { revisions, leftAsIs }]) => ({
            address: String(undone.get(page)?.address ?? pages.get(page)?.address),
            revisions: [...revisions].sort((a, b) => a - b),
            leftAsIs: [...leftAsIs],
          })),
        }
      : {}),
  }
  return { out, did: done.length > 0 || joined.length > 0 || sentBack.length > 0 }
}

// The undos the Sleep made of its own changes that are left alone: with what they undid, they change nothing. By turns: of a
// change undone, brought back and undone again, the last. Only when what the Sleep did between the two has nothing to do with
// their pages, nor with those linked with them, so that it would have been the same without them. Else all of it is undone one
// after the other, as it was done, and each finds its pages as it left them.
function ownUndos(changes: Row[], partsBy: Map<string, Part[]>): Set<string> {
  const order = changes.map((x) => String(x.id)).reverse()
  const place = new Map(order.map((id, i) => [id, i]))
  const partsOfAll = (ids: string[]) => ids.flatMap((id) => partsBy.get(id) ?? [])
  // Each change with its undos, the undos of those, and so on. `steps`: a page as the one before left it, as this one found it
  // and as it left it, and whether it was then all as before what it undid: «overwrite» leaves some things as they are.
  type Step = { page: string; left: number; found: number | null; after: number; whole: boolean }
  type Chain = { ids: string[]; steps: Step[] }
  // How many undos there are from the first: those in odd places are left alone.
  const depth = new Map<string, number>()
  const chains = new Map<string, Chain>()
  for (const id of order)
    for (const u of partsBy.get(id) ?? []) {
      const p = u.undid
      if (!p) continue
      const chain = chains.get(p.change) ?? { ids: [p.change], steps: [] }
      if (!chain.ids.includes(id)) chain.ids.push(id)
      const before = chain.steps.filter((x) => x.page === u.page)
      chain.steps.push({
        page: u.page,
        left: before.at(-1)?.after ?? p.after,
        found: u.before,
        after: u.after,
        whole: u.leaves === p.found,
      })
      depth.set(id, before.length + 1)
      for (const x of chain.ids) chains.set(x, chain)
    }
  const at = (id: string) => place.get(id) as number
  const ends = ({ ids }: Chain) => [Math.min(...ids.map(at)), Math.max(...ids.map(at))] as const
  const span = (c: Chain) => ends(c)[1] - ends(c)[0]
  const touch = (a: Part[], b: Part[]) => {
    const pages = new Set(a.map((p) => p.page))
    return b.some((p) => pages.has(p.page) || p.linked.some((x) => pages.has(x)))
  }
  const out = new Set<string>()
  const nothing = new Set<string>()
  // The revisions of each page that change nothing, together.
  const idle = new Set<string>()
  const over = (c: Chain) =>
    c.steps.some(({ page, left, found, whole }) => {
      if (!whole) return true
      for (let n = left + 1; n <= (found ?? 0); n++) if (!idle.has(`${page} ${n}`)) return true
      return false
    })
  // The shortest first: one that is whole inside another, and changes nothing, is not between its ends.
  for (const chain of [...new Set(chains.values())].sort((a, b) => span(a) - span(b))) {
    const [from, to] = ends(chain)
    const between = order.slice(from, to).filter((id) => !chain.ids.includes(id) && !nothing.has(id))
    const [own, others] = [partsOfAll(chain.ids), partsOfAll(between)]
    if (over(chain) || touch(own, others) || touch(others, own)) continue
    const odd = chain.ids.filter((id) => (depth.get(id) ?? 0) % 2 === 1)
    for (const id of odd) out.add(id)
    // Each undid the whole of the one before, and the last was an undo.
    const whole = chain.ids.every(
      (id, i) =>
        (depth.get(id) ?? 0) === i && partsBy.get(id)?.length === partsBy.get(chain.ids[0] as string)?.length,
    )
    if (!whole || chain.ids.length % 2 === 1) continue
    for (const id of chain.ids) nothing.add(id)
    for (const p of own) for (let n = (p.before ?? 0) + 1; n <= p.after; n++) idle.add(`${p.page} ${n}`)
  }
  return out
}

// The proposals that it returned with the permission of a person and that are so still. Not one that was purged since: it says
// nothing any more.
const returnedIn = async (db: Db, sleepId: string): Promise<string[]> =>
  (
    await db.query<{ id: string }>(
      `SELECT id FROM proposals WHERE status = 'returned' AND purged_at IS NULL AND id IN (
         SELECT i.target_id FROM cleanup_permits p JOIN cleanup_permit_items i ON i.permit_id = p.id
          WHERE p.sleep_id = $1 AND i.kind = 'proposal' AND i.outcome = 'returned') ORDER BY created_at, id FOR UPDATE`,
      [sleepId],
    )
  ).map((r) => r.id)
// They wait as before the cleanup: whole, or the parts that were left when the rest applied at once.
async function waitAgain(db: Db, sleepId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await db.query(
    `UPDATE proposals p SET decided_by = NULL, decided_at = NULL, comment = NULL,
            status = CASE WHEN EXISTS (SELECT 1 FROM proposal_ops o WHERE o.proposal_id = p.id AND o.status IN ('applied', 'undone'))
                          THEN 'partially_applied' ELSE 'pending' END WHERE id = ANY($1)`,
    [ids],
  )
  await db.query(
    "UPDATE proposal_ops SET status = 'pending' WHERE proposal_id = ANY($1) AND status = 'returned'",
    [ids],
  )
  await db.query(
    `UPDATE cleanup_permit_items SET outcome = 'waits' WHERE kind = 'proposal' AND target_id = ANY($2) AND outcome = 'returned'
        AND permit_id IN (SELECT id FROM cleanup_permits WHERE sleep_id = $1)`,
    [sleepId, ids],
  )
}

// Parts that the Sleep had undone, whose undo is undone, and that stay: they are there, under what came after.
async function markApplied(db: Db, parts: Part[]): Promise<void> {
  for (const p of parts) {
    await db.query(
      `UPDATE wiki_change_parts SET state = 'applied', undone_by_person = false, undo_revision = NULL WHERE change_id = $1 AND part = $2`,
      [p.change, p.part],
    )
    await db.query(
      `UPDATE wiki_changes SET state = CASE WHEN EXISTS (SELECT 1 FROM wiki_change_parts WHERE change_id = $1 AND state = 'undone')
                                            THEN 'partly_undone' ELSE 'accepted' END WHERE id = $1`,
      [p.change],
    )
  }
}

// The entries that these changes cited for the first time, and those that their pages cited before.
async function citedIn(db: Db, changes: string[]): Promise<string[]> {
  return (
    await db.query<{ id: string }>(
      `SELECT jsonb_array_elements_text(sources_added) AS id FROM wiki_change_parts WHERE change_id = ANY($1)
       UNION
       SELECT s ->> 'entryId' FROM wiki_change_parts x
         JOIN page_revisions r ON r.page_id = x.page_id AND r.revision = x.revision_before
         CROSS JOIN LATERAL jsonb_array_elements(r.sources) s WHERE x.change_id = ANY($1) AND s ? 'entryId'`,
      [changes],
    )
  ).map((r) => r.id)
}

const holders = async (db: Db, brainId: string, addresses: string[]): Promise<Map<string, string>> =>
  new Map(
    (addresses.length
      ? await db.query<{ address: string; page_id: string }>(
          'SELECT address, page_id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)',
          [brainId, addresses],
        )
      : []
    ).map((r) => [r.address, r.page_id]),
  )
// The pages of the Sleep that these addresses name. First as a refusal names them, by the address each says it has, though it
// leads to another: one that was merged since. Else by where the address leads now, or as the Sleep left them.
function pagesNamed(
  addresses: string[],
  parts: Part[],
  pages: Map<string, { address: string }>,
  held: Map<string, string>,
): Set<string> {
  const out = new Set<string>()
  for (const a of addresses) {
    const named = [...pages].filter(([, p]) => p.address === a).map(([id]) => id)
    for (const id of named) out.add(id)
    if (named.length > 0) continue
    const holder = held.get(a)
    if (holder && pages.has(holder)) out.add(holder)
    else for (const p of parts) if (p.address === a) out.add(p.page)
  }
  return out
}

// Out of what goes: the pages that stay, and what the parts that stay (of those that are there) need.
async function keepWhatIsNeeded(
  c: Ctx,
  change: Row,
  mine: Part[],
  there: ReadonlySet<number>,
  going: Set<number>,
  stays: Map<string, Staying>,
  pages: Map<string, { address: string }>,
): Promise<void> {
  for (const p of mine) if (stays.has(p.page)) going.delete(p.part)
  const wait = mine.filter((p) => there.has(p.part) && !going.has(p.part))
  if (wait.length === 0) return
  const all = new Map((await partsOf(c.db, change)).map((p) => [p.part, p]))
  for (const p of wait)
    for (const n of all.get(p.part)?.dependsOn ?? []) {
      const needed = mine.find((x) => x.part === n) as Part
      if (!going.delete(n)) continue
      stays.set(needed.page, {
        address: String(pages.get(needed.page)?.address),
        why: 'linked',
        other: String(pages.get(p.page)?.address),
        otherId: p.page,
      })
      wait.push(needed)
    }
}

// Takes out what cannot be undone, and keeps why. What only stays because of a page that stays is no reason of its own, so
// whoever is asked about a page is asked about that one.
function notNow(
  why: Refusal,
  o: {
    mine: Part[]
    going: Set<number>
    stays: Map<string, Staying>
    pages: Map<string, { address: string }>
    refused: Refusal
  },
): void {
  const { mine, going, stays, pages, refused } = o
  const pageOf = (part: number) => (mine.find((p) => p.part === part) as Part).page
  const addressOf = (page: string) => String(pages.get(page)?.address ?? page)
  const stay = (page: string, x: Omit<Staying, 'address'>) => {
    if (!stays.has(page)) stays.set(page, { address: addressOf(page), ...x })
    for (const p of mine) if (p.page === page) going.delete(p.part)
  }
  for (const x of why.purged) {
    refused.purged.push({ ...x, address: addressOf(pageOf(x.part)) })
    stay(pageOf(x.part), { why: 'purged' })
  }
  if (why.refused) {
    refused.refused = true
    for (const g of why.guarded) {
      refused.guarded.push(g.linksOnly ? g : { ...g, address: addressOf(pageOf(g.part)) })
      stay(pageOf(g.part), {
        why: g.reason === 'protected' ? 'protected' : 'corrected',
        ...(g.linksOnly ? { other: g.address } : {}),
      })
    }
  }
  if (why.marks.length > 0) {
    refused.marks.push(...why.marks)
    const marked = new Set(why.marks.flatMap((m) => [m.a, m.b]))
    const those = mine.filter((p) => going.has(p.part) && marked.has(addressOf(p.page)))
    for (const p of those.length > 0 ? those : mine.filter((x) => going.has(x.part)))
      stay(p.page, { why: 'marked' })
  }
  // First those that changed themselves.
  const itself = (d: Refusal['conflicts'][number]) => d.by.includes(pageOf(d.part))
  for (const d of [...why.conflicts].sort((x, y) => Number(itself(y)) - Number(itself(x)))) {
    const page = pageOf(d.part)
    const needs = itself(d) ? undefined : d.by.find((x) => stays.has(x))
    if (needs !== undefined && d.by.every((x) => stays.has(x)))
      stay(page, { why: 'linked', other: addressOf(needs), otherId: needs })
    else {
      refused.conflicts.push({ ...d, address: addressOf(page) })
      const from = itself(d) ? undefined : d.links[0]?.from
      stay(page, {
        why: 'changed',
        ...(from === undefined ? {} : { other: from }),
        ...(d.who === null ? {} : { editedById: d.who, editedAt: d.editedAt }),
      })
    }
  }
  for (const x of why.taken) {
    if (stays.has(x.holder))
      stay(pageOf(x.part), { why: 'linked', other: addressOf(x.holder), otherId: x.holder })
    else {
      refused.taken.push(x)
      stay(pageOf(x.part), { why: 'address_taken', other: x.heldBy })
    }
  }
}

// Takes back what the Sleep said by itself, that one entry supersedes another. The entries are locked already, and the lock of
// whoever makes one supersede another comes after them, as there (relations.ts).
async function separate(
  c: Ctx,
  brainId: string,
  joined: Row[],
): Promise<{ separated: Pair[]; still: (Pair & { kind: string; why: 'others' })[] }> {
  const { db } = c
  const separated: Pair[] = []
  const still: (Pair & { kind: string; why: 'others' })[] = []
  if (joined.length === 0) return { separated, still }
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`supersede:${brainId}`])
  await db.query("UPDATE relations SET status = 'rejected', decided_at = $2 WHERE id = ANY($1)", [
    joined.map((r) => r.id),
    c.clock(),
  ])
  // First all of them are free of it, and then each goes back to what it lost to: that one may have been joined in turn.
  const its = new Map<string, string | null>()
  for (const to of new Set(joined.map((r) => String(r.to_id)))) {
    const by = await supersededBy(db, to)
    its.set(to, by)
    if (joined.some((r) => r.to_id === to && r.from_id === by))
      await db.query('UPDATE entries SET superseded_by = NULL, updated_at = $2 WHERE id = $1', [
        to,
        c.clock(),
      ])
  }
  for (const [to, by] of its) {
    const mine = joined.filter((r) => r.to_id === to)
    // What others say of it: the last of them holds.
    const said = await db.one<{ from_id: string; at: Date }>(
      `SELECT from_id, coalesce(decided_at, created_at) AS at FROM relations
        WHERE brain_id = $1 AND to_id = $2 AND kind = 'supersedes' AND status = 'active' ORDER BY 2 DESC, id DESC LIMIT 1`,
      [brainId, to],
    )
    if (mine.some((r) => r.from_id === by)) {
      const back = said && !(await leadsTo(db, said.from_id, to)) ? said.from_id : null
      if (back !== null) await db.query('UPDATE entries SET superseded_by = $2 WHERE id = $1', [to, back])
      await emit(db, c, { brainId, kind: 'entry.changed', targetId: to, label: 'supersedes (rejected)' })
    }
    const now = await supersededBy(db, to)
    for (const r of mine) if (r.from_id !== now) separated.push({ from: String(r.from_id), to })
    // Whoever said it, or something else, after the Sleep.
    const since = !mine.some((r) => r.from_id === by) || (said && said.at > (mine.at(-1)?.created_at as Date))
    if (now !== null && since) still.push({ from: now, to, kind: 'supersedes', why: 'others' })
  }
  return { separated, still }
}
const supersededBy = async (db: Db, id: string): Promise<string | null> =>
  (await db.one<{ by: string | null }>('SELECT superseded_by AS by FROM entries WHERE id = $1', [id]))?.by ??
  null
// Whether an entry loses, through any chain, to another.
async function leadsTo(db: Db, from: string, to: string): Promise<boolean> {
  return Boolean(
    await db.one(
      `WITH RECURSIVE chain(id) AS (
         SELECT superseded_by FROM entries WHERE id = $1 AND superseded_by IS NOT NULL
         UNION SELECT e.superseded_by FROM entries e JOIN chain ON e.id = chain.id WHERE e.superseded_by IS NOT NULL)
       SELECT 1 AS hit FROM chain WHERE id = $2 LIMIT 1`,
      [from, to],
    ),
  )
}

// The comment becomes one correction, for whoever did the Sleep. It refers to the last change, and all of them to it.
async function teachOf(
  c: Ctx,
  brainId: string,
  sleep: Row,
  done: Row[],
  undone: { address: string }[],
  comment: string,
): Promise<string> {
  const last = done[0]
  const who = last
    ? await whoMade(c, last)
    : { authorId: String(sleep.account_id), agent: null, ref: String(sleep.id) }
  const { entryId } = await teach(
    c,
    brainId,
    { ...who, title: TITLES[sleep.kind as Kind] },
    comment,
    last
      ? `${UNDONE(String(last.id))}${undone.map((u) => u.address).join(', ')}.`
      : `Undone what the ${named(sleep.kind)} ${sleep.id} joined.`,
    !personInWeb(c),
    `Undone: ${TITLES[sleep.kind as Kind]}`,
  )
  await c.db.query('UPDATE wiki_changes SET correction_id = $2 WHERE id = ANY($1)', [
    done.map((x) => x.id),
    entryId,
  ])
  return entryId
}
