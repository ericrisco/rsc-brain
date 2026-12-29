// The permission of a person for one cleanup (spec rsc-brain-cleanup-with-permission; constitution P5; plan §2.3, §2.4): they
// say in the conversation with their agent that it cleans what is blocked too, and it may, in the things they were shown, as
// they were, until the cleanup is closed or its 2 hours are over. It is not the permission of a key (writers.ts) made short:
// it is a list of things, each as it was, and it counts only in the calls that name the session of the cleanup.
//
// It is asked in each call, in the turn, and never kept: the setting, the role and the key are those of that moment.
import { createHash } from 'node:crypto'
import { can } from '../../auth/can.ts'
import { actorOf, roleIn } from '../../auth/principal.ts'
import { conflict, invalid } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { type Brain, type Ctx, ok } from '../context.ts'
import { sleeperOf } from '../sessions.ts'
import { groupFor, type Sleep } from '../sleep.ts'
import type { Merged, Revised } from './apply.ts'
import {
  type Guarded,
  guardDigest,
  type PageNow,
  pagesNow,
  proposalsNow,
  protectedAs,
  type State,
  sameState,
  sameThing,
  type Thing,
} from './blocked.ts'
import { type Ask, answered, askFor, type Question, questionOver, wordCounts } from './cleanup-ask.ts'
import { cleanupOn, LIST, mayClean } from './cleanup-list.ts'
import type { Guard } from './cleanup-protection.ts'
import { wordsSeen } from './seen-in.ts'
import { allPurges, inTurn } from './turn.ts'

export const WORDS_MAX = 500
// With room for the marks of what is redacted or purged, as the column has.
const WORDS_KEPT = 650

export type OpenInput = {
  list: string
  // All that was on the list, or the ids of what the person agreed to.
  items: 'all' | string[]
  words: string
  // The person asks for it after they stopped the one before.
  again?: boolean
}
export type Opened = {
  sleep: Sleep
  // It was open already: the permission is of the cleanup, or the Sleep, that the key was doing, with no more time.
  resumed: boolean
  permit: {
    id: string
    how: 'asked' | 'told'
    until: string
    proposals: string[]
    pages: { id: string; address: string }[]
  }
  // What changed since they were shown it, or waits no more: it has no permission.
  again: { kind: Thing['kind']; id: string }[]
  guide: string
}

// `ask`: the caller can show the person a question, so their answer opens it and not the word of the agent (cleanup-ask.ts).
export function openCleanup(ctx: Ctx, slug: string, input: OpenInput): Promise<Opened>
export function openCleanup(
  ctx: Ctx,
  slug: string,
  input: OpenInput,
  ask: Ask | undefined,
): Promise<Opened | { question: Question }>
export async function openCleanup(
  ctx: Ctx,
  slug: string,
  input: OpenInput,
  ask?: Ask,
): Promise<Opened | { question: Question }> {
  const words = wordsOf(input.words)
  if (input.items !== 'all' && input.items.length === 0)
    throw invalid('"items" is empty.', 'Send "all", or the ids of what the person agreed to.')
  // Taken before anything else, and kept whatever comes of it: a yes that opens nothing is used too.
  const yes = ask?.state === undefined ? null : await answered(ctx, slug, input, ask)
  let told: string | null = null
  const out = await ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, purged } = await inTurn(c, (lock) => mayClean(c, slug, lock), { notes: true })
    if (ask === undefined) await wordCounts(c, brain.id)
    // Asking opens nothing, nor ends what is over.
    await db.query('SAVEPOINT brain_cleanup_asks')
    // First whether there may be one: somebody else is doing one, or the person stopped the one before.
    const { sleep, resumed } = await groupFor(c, brain, 'cleanup', input.again ?? false)
    if (purged)
      throw conflict(
        'purged_meanwhile',
        'Text was purged from this brain while this waited, and "words" may quote it. Nothing was opened.',
        'List what is blocked again, show it to the person and ask, and send their words written anew.',
      )
    const { things, purges } = await listed(c, brain, input, sleep.id)
    const request = createHash('sha256')
      .update(JSON.stringify(things.map((t) => `${t.kind} ${t.id}`).sort()))
      .digest('base64url')
    const same = await db.one<Row>(
      'SELECT id, at FROM cleanup_permits WHERE sleep_id = $1 AND list_id = $2 AND request = $3 AND purges = $4',
      [sleep.id, input.list, request, await allPurges(db, brain.id)],
    )
    if (same) return answerOf(c, sleep, resumed, String(same.id), things)
    if (yes === false) throw questionOver()
    const now = await asNow(c, brain.id, things, purges)
    const covered = things.filter((t) => sameNow(t, now))
    if (covered.length === 0) throw allChanged(things)
    if (ask !== undefined && yes === null) {
      await db.query('ROLLBACK TO SAVEPOINT brain_cleanup_asks')
      return { question: await askFor(c, brain, input, covered, { it: sleep, resumed }) }
    }
    const how = yes ? 'asked' : 'told'
    const id = newId('prm')
    // After the one before, also in the same moment: of two that cover the same thing, the last counts (permitFor).
    await db.query(
      `INSERT INTO cleanup_permits (id, brain_id, sleep_id, account_id, key_id, at, purges, how, scope, words, list_id, request)
       VALUES ($1, $2, $3, $4, $5,
               greatest($6::timestamptz, (SELECT max(at) + interval '1 ms' FROM cleanup_permits WHERE sleep_id = $3)), $7, $12, $8, $9, $10, $11)`,
      [
        id,
        brain.id,
        sleep.id,
        ctx.who.accountId,
        sleeperOf(ctx.who.credential),
        ctx.clock(),
        purges,
        input.items === 'all' ? 'all' : 'some',
        words,
        input.list,
        request,
        how,
      ],
    )
    await db.query(
      `INSERT INTO cleanup_permit_items (permit_id, kind, target_id, version, pages, older)
       SELECT $1, x.kind, x.id, x.version, x.pages, coalesce(x.older, '{}')
         FROM jsonb_to_recordset($2::jsonb) x(kind text, id text, version text, pages jsonb, older integer[])`,
      [id, JSON.stringify(covered)],
    )
    const [proposals, pages] = [ofKind(covered, 'proposal'), ofKind(covered, 'page')]
    // Never their words: the log of the administration outlives a purge.
    await ok(
      c,
      'cleanup.open',
      brain.id,
      sleep.id,
      `${how}; ${proposals.length} proposals and ${pages.length} pages`,
    )
    if (how === 'told') told = id
    return answerOf(c, sleep, resumed, id, things)
  })
  // It takes a while, so out of the turn, which the others wait for; and only of what opened something, or anybody would make
  // the server look. It refuses nothing: with no answer, there is no sign, and what was opened is open.
  if (told !== null) {
    try {
      const seen = await wordsSeen(ctx, words)
      if (seen !== null) await seenIn(ctx, told, seen)
    } catch {}
  }
  return out
}

// The words are also in this entry or page, maybe of another brain. Whoever purges it empties them (curation.ts and purge.ts):
// here, if it was purged while it was being read. Its row is held first, as they do, so one of the two sees the other.
async function seenIn(ctx: Ctx, permit: string, seen: string): Promise<void> {
  await ctx.db.tx(async (db) => {
    await db.query('SELECT 1 FROM entries WHERE id = $1 FOR SHARE', [seen])
    await db.query('SELECT 1 FROM pages WHERE id = $1 FOR SHARE', [seen])
    // A purge is dated when it starts, which may be some time before.
    await db.query(
      `UPDATE cleanup_permits p SET seen_in = $2, words = CASE
           WHEN EXISTS (SELECT 1 FROM entries WHERE id = $2 AND state = 'purged')
             OR EXISTS (SELECT 1 FROM page_revisions r WHERE r.page_id = $2 AND r.purged_at > p.at - interval '1 minute')
           THEN '[purged]' ELSE p.words END
        WHERE p.id = $1`,
      [permit, seen],
    )
  })
}

// What was allowed, and what of these things was not, from what is kept of it: the same for whoever asks again.
async function answerOf(
  c: Ctx,
  sleep: Sleep,
  resumed: boolean,
  id: string,
  things: Thing[],
): Promise<Opened> {
  const how = await c.db.one<{ how: 'asked' | 'told' }>('SELECT how FROM cleanup_permits WHERE id = $1', [id])
  const its = await c.db.query<{ kind: Thing['kind']; id: string; address: string | null }>(
    `SELECT i.kind, i.target_id AS id, p.address FROM cleanup_permit_items i
       LEFT JOIN pages p ON i.kind = 'page' AND p.id = i.target_id WHERE i.permit_id = $1`,
    [id],
  )
  const covered = new Map(its.map((i) => [i.id, i]))
  const ids = (kind: Thing['kind']) => ofKind(things, kind).filter((x) => covered.has(x))
  return {
    sleep,
    resumed,
    permit: {
      id,
      how: how?.how ?? 'told',
      until: sleep.until,
      proposals: ids('proposal'),
      pages: ids('page').map((p) => ({ id: p, address: String(covered.get(p)?.address) })),
    },
    again: things.filter((t) => !covered.has(t.id)).map(({ kind, id }) => ({ kind, id })),
    guide: GUIDE,
  }
}

const GUIDE = `Name "session" in every call of this cleanup: without it, what is blocked waits. Read each proposal (brain_review), and then approve it whole, or return it whole and say why (brain_decide). Change pages with brain_propose. The permission covers only what is in "permit", as it was shown. What is in "again", what comes back in "held", and what is answered with not_covered or changed_since_shown, is not covered: list it again, show it to the person and ask. A page that takes the place of a protected one (merge, supersedes) is protected too: if it is not in "permit", its next change waits. What would take a person's correction out of the sources of a page always waits for a person. You cannot purge, unprotect a page, nor give permissions. When you are done, close it with brain_sleep_done, and tell the person what you did, and that a curator can undo all of it at once in the web.`

const ofKind = (things: Thing[], kind: Thing['kind']) =>
  things.filter((t) => t.kind === kind).map((t) => t.id)

function wordsOf(raw: string): string {
  const said = raw.trim()
  if (!said || said.length > WORDS_MAX)
    throw invalid(
      `"words" is what the person typed to allow it, as they typed it: 1 to ${WORDS_MAX} characters.`,
      said ? 'Send the part of it that gives the permission.' : 'If they did not say so, ask them first.',
    )
  return redact(said).text.slice(0, WORDS_KEPT)
}

const notNow = (message: string) =>
  conflict(
    'list_over',
    `${message} Nothing was opened.`,
    'List what is blocked again, show it to the person and ask.',
  )

// The things of the list that the person was shown, if it is still good: the last one this key was given in this brain, 2
// hours old at most, given after they stopped the cleanup before, if they did, and with which no other was opened than the one
// going on (`sleep`): what they allowed was for that one, and it is over.
async function listed(
  c: Ctx,
  brain: Brain,
  input: OpenInput,
  sleep: string,
): Promise<{ things: Thing[]; purges: number }> {
  const [now, key] = [c.clock(), sleeperOf(c.who.credential)]
  const row = await c.db.one<Row>(
    'SELECT * FROM cleanup_lists WHERE brain_id = $1 AND key_id = $2 AND account_id = $3 FOR UPDATE',
    [brain.id, key, c.who.accountId],
  )
  if (row?.id !== input.list) throw notNow('That is not the last list your key was given in this brain.')
  const made = row.made_at as Date
  if (now.getTime() - made.getTime() >= LIST.ms) throw notNow('That list is more than 2 hours old.')
  const stopped = await c.db.one(
    `SELECT 1 FROM sleeps WHERE brain_id = $1 AND (key_id = $2 OR (account_id = $3 AND kind = 'cleanup'))
        AND stopped_by IS NOT NULL AND ended_at >= $4`,
    [brain.id, key, c.who.accountId, made],
  )
  if (stopped) throw notNow('That list is from before a person stopped the last cleanup.')
  if (await c.db.one('SELECT 1 FROM cleanup_permits WHERE list_id = $1 AND sleep_id <> $2', [row.id, sleep]))
    throw notNow('That list was for another cleanup, which is over.')
  const all = row.items as Thing[]
  if (all.length === 0) throw invalid('That list is empty: nothing was blocked.', 'There is nothing to open.')
  if (input.items === 'all') return { things: all, purges: Number(row.purges) }
  const wanted = new Set(input.items)
  const things = all.filter((t) => wanted.has(t.id))
  if (things.length < wanted.size) {
    const there = new Set(all.map((t) => t.id))
    const err = invalid(
      'Some of "items" are not on the list the person was shown. Nothing was opened.',
      'Send ids of that list. For something else, list what is blocked again and ask.',
    )
    err.problems = [...wanted].filter((id) => !there.has(id)).map((id) => ({ id }))
    throw err
  }
  return { things, purges: Number(row.purges) }
}

// These things as they are now. With a purge since, all of them are others: a text they were shown may be gone.
async function asNow(c: Ctx, brainId: string, things: Thing[], purges: number): Promise<Map<string, Thing>> {
  if ((await allPurges(c.db, brainId)) !== purges) return new Map()
  const { pages } = await pagesNow(c, brainId, ofKind(things, 'page'))
  const proposals = await proposalsNow(c, brainId, ofKind(things, 'proposal'), purges)
  const out = new Map<string, Thing>()
  for (const [id, p] of proposals) out.set(id, p.thing)
  for (const [id, p] of pages) out.set(id, { kind: 'page', id, version: null, pages: { [id]: p.state } })
  return out
}
const sameNow = (t: Thing, now: Map<string, Thing>): boolean => {
  const is = now.get(t.id)
  return is !== undefined && sameThing(t, is)
}

const allChanged = (things: Thing[]) => {
  const err = conflict(
    'list_changed',
    'All of it changed since the person was shown it, or waits no more. Nothing was opened.',
    'List what is blocked again, show it to the person and ask.',
  )
  err.extra = { again: things.map(({ kind, id }) => ({ kind, id })) }
  return err
}

// What the permission of the caller covers now, in this call.
export type Permit = {
  sleep: string
  // Each page, as it was when the person was shown it, or as the cleanup itself left it. By its id.
  pages: Map<string, { permit: string; state: State }>
  // Each proposal, as it was.
  proposals: Map<string, { permit: string; thing: Thing }>
  // Allowed, and then a text of the wiki was purged: they have to be shown again. By their ids.
  lapsed: Set<string>
}

// The permission of the caller in this brain, or null. Only for a call that names the session of a cleanup, or of a Sleep that
// was given one, still open and in time, by the key that opened it, of a person who curates the brain now, with the setting on.
// A Sleep that is out of time still takes in what names it (sleep.ts, sleepOf): the permission does not outlive its hours.
// `lock`: held until what is done with it is saved.
export async function permitFor(
  ctx: Ctx,
  brain: Pick<Brain, 'id' | 'status'>,
  lock = false,
): Promise<Permit | null> {
  const { db, who } = ctx
  if (ctx.session === undefined || who.kind !== 'person' || who.credential.kind === 'web') return null
  const sleep = await db.one<{ id: string }>(
    `SELECT id FROM sleeps WHERE session_id = $1 AND brain_id = $2 AND state = 'open' AND key_id = $3 AND account_id = $4
        AND ends_at > $5${lock ? ' FOR SHARE' : ''}`,
    [ctx.session, brain.id, sleeperOf(who.credential), who.accountId, ctx.clock()],
  )
  if (!sleep) return null
  const given = await db.query<Row>(
    `SELECT i.permit_id, i.kind, i.target_id, i.version, i.pages, i.older, p.purges FROM cleanup_permits p
       JOIN cleanup_permit_items i ON i.permit_id = p.id WHERE p.sleep_id = $1 AND p.key_id = $2 ORDER BY p.at, p.id, i.kind, i.target_id`,
    [sleep.id, sleeperOf(who.credential)],
  )
  if (given.length === 0 || !(await mayNow(ctx, brain, lock))) return null
  const purges = await allPurges(db, brain.id)
  const out: Permit = { sleep: sleep.id, pages: new Map(), proposals: new Map(), lapsed: new Set() }
  // Of two that cover the same thing, the last: it is how they were shown it last.
  for (const r of given) {
    const [id, permit] = [String(r.target_id), String(r.permit_id)]
    const pages = r.pages as Record<string, State>
    if (Number(r.purges) !== purges) out.lapsed.add(id)
    else if (r.kind === 'page') out.pages.set(id, { permit, state: pages[id] as State })
    else
      out.proposals.set(id, {
        permit,
        thing: {
          kind: 'proposal',
          id,
          version: r.version == null ? null : String(r.version),
          pages,
          older: r.older as number[],
        },
      })
  }
  // Not those they were shown again since.
  for (const id of [...out.pages.keys(), ...out.proposals.keys()]) out.lapsed.delete(id)
  return out
}

// As mayClean (cleanup-list.ts), for whoever may do something else without it: it says no, and refuses nothing.
async function mayNow(ctx: Ctx, brain: Pick<Brain, 'id' | 'status'>, lock: boolean): Promise<boolean> {
  const role = await roleIn(ctx.db, ctx.who, brain.id)
  return (
    can(actorOf(ctx.who), 'wiki.decide', { role, brainStatus: brain.status }).ok &&
    (await cleanupOn(ctx.db, brain.id, lock))
  )
}

// What the caller may do now with the permission, in the turn and until what they do is saved: this is the one place that says
// so, for whoever changes pages (partsOf, in proposals.ts) and for whoever decides what waits (decide.ts).
export type Allowed = {
  permit: Permit
  // The pages it may change, by their ids: covered, and as they were shown or as the cleanup left them.
  pages: ReadonlySet<string>
  // Those that were covered, and changed since.
  changed: ReadonlySet<string>
  // Every page that the permission names, as it is before this call.
  was: Map<string, PageNow>
}

export async function allowedNow(ctx: Ctx, brain: Pick<Brain, 'id' | 'status'>): Promise<Allowed | null> {
  const permit = await permitFor(ctx, brain, true)
  if (!permit) return null
  const named = new Set([
    ...permit.pages.keys(),
    ...[...permit.proposals.values()].flatMap((p) => pageIds(p.thing)),
  ])
  const { pages: was } = await pagesNow(ctx, brain.id, [...named])
  const pages = new Set<string>()
  const changed = new Set(permit.lapsed)
  for (const [id, { state }] of permit.pages) (sameState(state, was.get(id)?.state) ? pages : changed).add(id)
  return { permit, pages, changed, was }
}
// Not the addresses (atAddress).
const pageIds = (t: Thing) => Object.keys(t.pages).filter((k) => !k.startsWith('@'))

// Whether it covers this proposal, whole and as it was shown.
export async function coversProposal(
  ctx: Ctx,
  brainId: string,
  { permit }: Allowed,
  id: string,
): Promise<'yes' | 'changed' | 'no'> {
  const p = permit.proposals.get(id)
  if (!p) return permit.lapsed.has(id) ? 'changed' : 'no'
  const now = (await proposalsNow(ctx, brainId, [id], await allPurges(ctx.db, brainId))).get(id)
  return now && sameThing(p.thing, now.thing) ? 'yes' : 'changed'
}

// What the cleanup did does not block what it does next: each page it names that this call changed, or took a mark off, is from
// now on as the call leaves it, in each thing where it was as it was before the call. What protects a page and what corrects it (`c`)
// changes only as a merge of pages makes it change: the one that stays has what both had, and all of it was shown. With any
// other correction, or one written again, it has to be shown again. And it is written down what became of each thing.
export async function followed(
  ctx: Ctx,
  brainId: string,
  { permit, was, pages }: Allowed,
  did: {
    changed: Revised[]
    merged?: Merged[]
    guards?: Guard[]
    proposal?: { id: string; outcome: 'approved' | 'returned' }
  },
): Promise<void> {
  const { db } = ctx
  const its = 'permit_id IN (SELECT id FROM cleanup_permits WHERE sleep_id = $1)'
  const { pages: now } = await pagesNow(ctx, brainId, [...was.keys()])
  // What each page would have after the merges, and nothing else.
  const due = new Map([...was].map(([id, w]) => [id, w.guard]))
  for (const { from, into } of did.merged ?? []) {
    const [x, y] = [due.get(into), due.get(from)]
    if (x && y) due.set(into, { ...x, said: [...x.said, ...y.said] })
  }
  for (const g of did.guards ?? []) {
    const x = due.get(g.pageId)
    if (x) due.set(g.pageId, { ...x, protected: g.on ? protectedAs(g.by, g.at) : null })
  }
  const moved = [...was].filter(([id, w]) => {
    const n = now.get(id)
    if (n === undefined) return false
    // One that is protected for what was done to another has no new revision.
    const guarded = n.state.c !== w.state.c && n.state.c === guardDigest(due.get(id) as Guarded)
    return guarded || n.state.r !== w.state.r || n.state.m !== w.state.m
  })
  if (moved.length > 0) {
    const items = await db.query<Row>(
      `SELECT permit_id, kind, target_id, pages FROM cleanup_permit_items WHERE ${its} AND pages ?| $2::text[]`,
      [permit.sleep, moved.map(([id]) => id)],
    )
    const next = items.flatMap((i) => {
      const at = i.pages as Record<string, State>
      const to = moved.flatMap(([id, w]) => {
        const { r, c, m } = (now.get(id) as PageNow).state
        const asDue = c === guardDigest(due.get(id) as Guarded)
        return sameState(at[id], w.state) ? [[id, { r, c: asDue ? c : w.state.c, m }] as const] : []
      })
      return to.length === 0
        ? []
        : [
            {
              permit: i.permit_id,
              kind: i.kind,
              id: i.target_id,
              pages: { ...at, ...Object.fromEntries(to) },
            },
          ]
    })
    if (next.length > 0)
      await db.query(
        `UPDATE cleanup_permit_items i SET pages = x.pages
           FROM jsonb_to_recordset($1::jsonb) x(permit text, kind text, id text, pages jsonb)
          WHERE i.permit_id = x.permit AND i.kind = x.kind AND i.target_id = x.id`,
        [JSON.stringify(next)],
      )
  }
  const changed = [...new Set(did.changed.map((r) => r.pageId))].filter((id) => pages.has(id))
  if (changed.length > 0 && !did.proposal)
    await db.query(
      `UPDATE cleanup_permit_items SET outcome = 'changed' WHERE ${its} AND kind = 'page' AND target_id = ANY($2)`,
      [permit.sleep, changed],
    )
  if (did.proposal)
    await db.query(
      `UPDATE cleanup_permit_items SET outcome = $3 WHERE ${its} AND kind = 'proposal' AND target_id = $2`,
      [permit.sleep, did.proposal.id, did.proposal.outcome],
    )
}

// Whether the caller may read the review of a proposal, to show it to the person or to decide it: it is on the last list their
// key was given, or the permission of the cleanup it is doing covers it. It only reads, so no session is asked.
export async function mayReview(
  ctx: Ctx,
  brain: Brain,
  id: string,
): Promise<{ may: boolean; decide: boolean }> {
  const { db, who } = ctx
  if (who.kind !== 'person' || who.credential.kind === 'web' || !(await mayNow(ctx, brain, false)))
    return { may: false, decide: false }
  const args = [brain.id, sleeperOf(who.credential), who.accountId, id, ctx.clock()]
  const decide = Boolean(
    await db.one(
      `SELECT 1 FROM cleanup_permits p JOIN sleeps s ON s.id = p.sleep_id JOIN cleanup_permit_items i ON i.permit_id = p.id
        WHERE p.brain_id = $1 AND p.key_id = $2 AND p.account_id = $3 AND i.kind = 'proposal' AND i.target_id = $4
          AND s.state = 'open' AND s.ends_at > $5 LIMIT 1`,
      args,
    ),
  )
  const listed = await db.one(
    `SELECT 1 FROM cleanup_lists WHERE brain_id = $1 AND key_id = $2 AND account_id = $3 AND made_at > $5::timestamptz - $6 * interval '1 ms'
        AND items @> jsonb_build_array(jsonb_build_object('kind', 'proposal', 'id', $4::text))`,
    [...args, LIST.ms],
  )
  return { may: decide || Boolean(listed), decide }
}
