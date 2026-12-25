// «Fine as it is» (spec rsc-brain-health-for-agents, D1–D3): a problem of the health that is not one — a law that is
// long because it is long — is marked, with who, when and why, and leaves the problems until the mark is taken off or
// lapses by itself (migration 0051; a stale page, when the journal says more). It holds again when the page is back to
// what was judged. A key's mark never replaces a person's: they are kept side by side, and a person's counts first. A
// curator does it in the web, or a key a curator let write to the wiki. A contradiction that is fine is a known debate,
// and lives with them (debates.ts).
import { AppError, conflict, invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { emit } from '../events.ts'
import { purgedMeanwhile } from '../evidence.ts'
import { type Case, casesOf, lookedAtOf, type Moved, movedSince, notShown, PAIRED } from './health.ts'
import { HEALTH_KINDS, type HealthKind, ITEMS } from './health-todo.ts'
import { factsOf } from './proposals.ts'
import { inTurn } from './turn.ts'
import { forgetUndone } from './undone.ts'
import { keyName, mayWriteWiki } from './writers.ts'

export const OK_ITEMS_MAX = 100
export const OK_REASON_MAX = 500
// A mark cannot be proposed.
const FOR_A_PERSON = 'Leave it as it is and tell the person: a curator marks it in Health, in the web'

export type OkInput = {
  kind: string
  ok: boolean
  items?: { address: string; other?: string | undefined }[] | undefined
  // The whole kind, for a person in the web: with how many they saw, so what came since is not marked unseen.
  all?: boolean | undefined
  count?: number | undefined
  reason?: string | undefined
  // The `checkedAt` of the report they looked at: the mark covers what it showed. Needed to mark a stale page; without it,
  // for the rest, what counts is what there is when it is marked.
  checkedAt?: string | undefined
}
export type OkDone = { kind: HealthKind; ok: boolean; changed: number }

// What the second half of a problem is, for the kinds that have one.
const OTHER: Partial<Record<HealthKind, 'page' | 'value'>> = {
  conflicts: 'page',
  similarTitles: 'page',
  broken: 'value',
  unavailableSources: 'value',
}

function read(input: OkInput, now: Date): { kind: HealthKind; reason: string; seenAt: Date } {
  const kind = HEALTH_KINDS.find((k) => k === input.kind)
  if (!kind) throw invalid(`"kind" is one of: ${HEALTH_KINDS.join(', ')}.`, 'Fix "kind".')
  if (input.all ? input.items !== undefined || input.count === undefined : !input.items?.length)
    throw invalid(
      'Name the problems in "items", or all of them with "all" and the "count" you saw.',
      `Each item is a problem of the report: ${ITEMS}.`,
    )
  if ((input.items?.length ?? 0) > OK_ITEMS_MAX)
    throw invalid(`At most ${OK_ITEMS_MAX} items at once.`, 'Send the rest in another call.')
  for (const x of input.items ?? [])
    if (Boolean(OTHER[kind]) !== (x.other !== undefined))
      throw invalid(
        OTHER[kind] ? `Each item of "${kind}" needs "other".` : `The items of "${kind}" have no "other".`,
        `Send each item as the report has it: ${ITEMS}.`,
      )
  const reason = redact((input.reason ?? '').trim()).text
  if (input.ok && !reason)
    throw invalid('Say why it is fine as it is.', 'Add "reason": what you read that shows it is no problem.')
  if (reason.length > OK_REASON_MAX)
    throw invalid(`"reason" is longer than ${OK_REASON_MAX} characters.`, 'Say it shorter.')
  if (kind === 'stale' && input.ok && input.checkedAt === undefined)
    throw invalid(
      'Say up to when you read the journal: a mark of a stale page covers what was written by then.',
      'Add "checkedAt", as the report you read gives it.',
    )
  return {
    kind,
    reason,
    seenAt: input.ok && input.checkedAt !== undefined ? lookedAtOf(input.checkedAt, now) : now,
  }
}

export async function setFine(ctx: Ctx, slug: string, input: OkInput): Promise<OkDone> {
  const { kind, reason, seenAt } = read(input, ctx.clock())
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const inWeb = ctx.who.credential.kind === 'web'
    const { brain, purged } = await inTurn(
      c,
      async (lock) => {
        const at = await inBrain(c, { slug }, lock ? 'share' : null)
        if (inWeb) await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
        else await mayWriteWiki(c, at.brain, at.role, lock, FOR_A_PERSON)
        return at
      },
      { notes: true },
    )
    // The reason was written before what was purged while it waited, and may quote it.
    if (purged && reason) throw purgedMeanwhile()
    if (input.all && !inWeb)
      throw new AppError(
        403,
        'web_only',
        'A whole kind of problem is marked by a person in the web.',
        'Send the ones you have read, in "items".',
      )
    let cases: Case[]
    if (input.all) {
      cases = await casesOf(c, brain.id, kind, { marked: !input.ok })
      if (cases.length !== input.count)
        throw conflict(
          'health_changed',
          `There are ${cases.length} of them now, not ${input.count}. Nothing was changed.`,
          'Look at the list again, then do it with the number there is now.',
        )
    } else cases = await named(c, brain.id, kind, input)
    if (input.ok) nothingSince(kind, await movedSince(db, brain.id, kind, cases, seenAt))
    const key = inWeb ? null : await keyName(db, c)
    if (key !== null)
      await (input.ok ? forAnAgent(c, brain.id, cases) : notAPersons(c, brain.id, kind, cases))
    // Nor did an agent read what the report it names did not have.
    if (key !== null && input.ok && input.checkedAt !== undefined)
      nothingSince(kind, await notShown(db, brain.id, kind, cases, seenAt))
    const pages = cases.map((x) => x.id)
    const others = cases.map((x) => x.other)
    const changed = input.ok
      ? await mark(c, brain.id, kind, pages, others, reason, key, seenAt)
      : await unmark(c, brain.id, kind, pages, others, 'unmarked', key)
    if (changed > 0) {
      const names = [...new Set(cases.map((x) => x.address))]
      const more = names.length > 3 ? `, +${names.length - 3}` : ''
      await emit(db, c, {
        brainId: brain.id,
        kind: 'wiki.changed',
        label: `${input.ok ? 'Marked' : 'Unmarked'} as fine: ${names.slice(0, 3).join(', ')}${more}`,
      })
    }
    return { kind, ok: input.ok, changed }
  })
}

// What was written after they looked, they did not read.
function nothingSince(kind: HealthKind, moved: Moved[]): void {
  if (moved.length === 0) return
  const names = moved.slice(0, 5).map((x) => `"${x.address}"`)
  const err = conflict(
    'health_changed',
    `${kind === 'stale' ? 'The journal has said more since you looked about' : 'What you looked at has changed since in'} ${names.join(', ')}${
      moved.length > 5 ? ` and ${moved.length - 5} more` : ''
    }. Nothing was marked.`,
    'Read what is new about each, look at the health again, and mark it with the "checkedAt" it gives.',
  )
  err.current = { items: moved.slice(0, OK_ITEMS_MAX) }
  throw err
}

// The problems named, by any address their pages have had. To mark them, each has to be a problem now, all or none; one
// that is marked already is left as it is, but what an agent marked a person makes theirs by saying the same.
async function named(c: Ctx, brainId: string, kind: HealthKind, input: OkInput): Promise<Case[]> {
  const items = input.items ?? []
  const paged = OTHER[kind] === 'page'
  const asked = [...items.map((x) => x.address), ...(paged ? items.map((x) => x.other as string) : [])]
  const ids = new Map(
    (
      await c.db.query(
        'SELECT address, page_id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)',
        [brainId, asked],
      )
    ).map((r: Row) => [String(r.address), String(r.page_id)]),
  )
  const keyOf = (page: string | undefined, other: string | null | undefined) =>
    (paged ? [page, other].sort() : [page, other ?? '']).join(' ')
  const wanted = new Map(
    items.map((x) => {
      const id = ids.get(x.address)
      const other = paged ? ids.get(x.other as string) : x.other
      return [keyOf(id, other), { id, other: other ?? null, address: x.address }] as const
    }),
  )
  if (!input.ok) return [...wanted.values()].filter((x): x is Case => x.id !== undefined)
  const pages = [...new Set(ids.values())]
  const now = new Map(
    (await casesOf(c, brainId, kind, { marked: false, pages })).map((x) => [keyOf(x.id, x.other), x]),
  )
  const marked = await casesOf(c, brainId, kind, { marked: true, pages })
  const done = new Set(marked.map((x) => keyOf(x.id, x.other)))
  if (c.who.credential.kind === 'web') for (const x of marked) if (!x.person) now.set(keyOf(x.id, x.other), x)
  const wrong = [...wanted].filter(([k]) => !now.has(k) && !done.has(k)).map(([, x]) => x.address)
  if (wrong.length)
    throw new AppError(
      400,
      'not_a_problem',
      `${wrong.map((a) => `"${a}"`).join(', ')}: not a problem of "${kind}" now. Nothing was marked.`,
      `Read the report again (brain_health, or GET the health) and send its items: ${ITEMS}.`,
    )
  return [...wanted.keys()].map((k) => now.get(k)).filter((x): x is Case => x !== undefined)
}

const waitsForPerson = (what: string, how: string) => new AppError(403, 'waits_for_person', what, how)

// «Never alone»: any problem of a page a person protected or corrected, or that a change waits on, is a person's to judge.
async function forAnAgent(c: Ctx, brainId: string, cases: Case[]): Promise<void> {
  if (cases.length === 0) return
  const rows = await c.db.query(
    'SELECT p.id, p.address FROM pages p JOIN unnest($2::text[]) x(id) ON x.id = p.id WHERE p.brain_id = $1',
    [brainId, cases.flatMap((x) => [x.id, x.other ?? ''])],
  )
  const address = new Map(rows.map((r) => [String(r.id), String(r.address)]))
  const f = await factsOf(
    c,
    brainId,
    [...address.values()].map((a) => ({ op: 'edit', address: a, reason: '' }) as const),
  )
  const theirs = new Set([
    ...[...address].filter(([id]) => f.protectedPages.has(id) || f.correctedPages.has(id)).map(([, a]) => a),
    ...cases.filter((x) => x.waits).map((x) => x.address),
  ])
  if (theirs.size)
    throw waitsForPerson(
      `A person protected or corrected ${[...theirs].map((a) => `"${a}"`).join(', ')}, or undid what had repaired it, or a change to it waits, so a person says whether it is fine. Nothing was marked.`,
      'Leave it, and tell the person: a curator marks it in Health, in the web.',
    )
}

// The marks of both tables, the same way: `p` the page, `o` the rest.
const MARKS = {
  conflicts:
    "(SELECT ctid, brain_id, 'conflicts' AS kind, page_a AS p, page_b AS o, key_name FROM wiki_debates)",
  others:
    '(SELECT ctid, brain_id, kind, page_id AS p, coalesce(other_page, to_address, entry_id) AS o, key_name FROM wiki_health_ok)',
}
// $1 the brain, $2 the kind, $3 the pages, $4 the rest.
const marksOf = (kind: HealthKind) =>
  `${kind === 'conflicts' ? MARKS.conflicts : MARKS.others} m JOIN unnest($3::text[], $4::text[]) x(p, o)
      ON (m.p = x.p AND m.o IS NOT DISTINCT FROM x.o) OR ($2 IN ('conflicts', 'similarTitles') AND m.p = x.o AND m.o = x.p)
   WHERE m.brain_id = $1 AND m.kind = $2`

// A key takes off what a key marked. What a person decided, a person takes back: while it holds, the key is told.
async function notAPersons(c: Ctx, brainId: string, kind: HealthKind, cases: Case[]): Promise<void> {
  const pages = [...new Set(cases.flatMap((x) => (PAIRED.has(kind) ? [x.id, x.other ?? ''] : [x.id])))]
  const key = (x: Case) => (PAIRED.has(kind) ? [x.id, x.other].sort() : [x.id, x.other ?? '']).join(' ')
  const wanted = new Set(cases.map(key))
  const theirs = (await casesOf(c, brainId, kind, { marked: true, pages })).filter(
    (x) => x.person && wanted.has(key(x)),
  )
  if (theirs.length)
    throw waitsForPerson(
      `A person marked ${[...new Set(theirs.map((x) => `"${x.address}"`))].join(', ')} as fine, so a person takes the mark off. Nothing was changed.`,
      'Leave it, and tell the person why you think it is a problem: a curator takes the mark off in Health, in the web.',
    )
}

async function mark(
  c: Ctx,
  brainId: string,
  kind: HealthKind,
  pages: string[],
  others: (string | null)[],
  reason: string,
  key: string | null,
  covers: Date,
): Promise<number> {
  const by = [reason, c.who.accountId, c.clock(), key]
  if (key === null) await forgetUndone(c, brainId, kind, pages, others)
  // One that no longer held (the journal said more, or an agent's on a page that is a person's now) is made anew. A key
  // leaves a person's where it is.
  await unmark(c, brainId, kind, pages, others, 'again', key)
  // The pair is kept smaller id first, as the database orders them (its collation, not the program's).
  const rows =
    kind === 'conflicts'
      ? await c.db.query(
          `INSERT INTO wiki_debates (brain_id, page_a, page_b, reason, acknowledged_by, acknowledged_at, key_name)
           SELECT $1, least(x.p, x.o), greatest(x.p, x.o), $4, $5, $6, $7 FROM unnest($2::text[], $3::text[]) x(p, o)
           ON CONFLICT DO NOTHING RETURNING 1`,
          [brainId, pages, others, ...by],
        )
      : await c.db.query(
          `INSERT INTO wiki_health_ok (brain_id, kind, page_id, other_page, to_address, entry_id, chars, titles, reason, marked_by,
                                       marked_at, key_name, covers)
           SELECT $1, $8, CASE WHEN $8 = 'similarTitles' THEN least(x.p, x.o) ELSE x.p END,
                  CASE WHEN $8 = 'similarTitles' THEN greatest(x.p, x.o) END,
                  CASE WHEN $8 = 'broken' THEN x.o END, CASE WHEN $8 = 'unavailableSources' THEN x.o END,
                  length(p.body), CASE WHEN $8 = 'similarTitles' THEN brain_title_pair(p.title, q.title) ELSE '' END,
                  $4, $5, $6, $7, $9
             FROM unnest($2::text[], $3::text[]) x(p, o) JOIN pages p ON p.id = x.p LEFT JOIN pages q ON q.id = x.o
           ON CONFLICT DO NOTHING RETURNING 1`,
          [brainId, pages, others, ...by, kind, covers],
        )
  return rows.length
}

// Takes marks off, and keeps what they were and who did it (wiki_health_ended). A key takes only those of keys.
export async function unmark(
  c: Ctx,
  brainId: string,
  kind: HealthKind,
  pages: string[],
  others: (string | null)[],
  why: 'unmarked' | 'again',
  key: string | null,
): Promise<number> {
  const [table, was] =
    kind === 'conflicts'
      ? [
          'wiki_debates',
          "'conflicts', page_a, page_b, NULL, NULL, reason, acknowledged_by, acknowledged_at, key_name",
        ]
      : [
          'wiki_health_ok',
          'kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name',
        ]
  // One that had lapsed when the page changed is written down already.
  const rows = await c.db.query(
    `WITH gone AS (DELETE FROM ${table} WHERE ctid IN (SELECT m.ctid FROM ${marksOf(kind)})
                      AND ($7::text IS NULL OR key_name IS NOT NULL) RETURNING *),
          said(brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name) AS (
            SELECT brain_id, ${was} FROM gone),
          kept AS (
            INSERT INTO wiki_health_ended (brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by,
                                           marked_at, key_name, why, ended_by, ended_key, ended_at)
            SELECT s.*, $5, $6, $7, $8 FROM said s
             WHERE NOT EXISTS (SELECT 1 FROM wiki_health_ended e
                                WHERE e.brain_id = s.brain_id AND e.kind = s.kind AND e.page_id = s.page_id AND e.why = 'changed'
                                  AND e.other_page IS NOT DISTINCT FROM s.other_page AND e.marked_by = s.marked_by
                                  AND e.marked_at = s.marked_at AND e.key_name IS NOT DISTINCT FROM s.key_name))
     SELECT DISTINCT page_id, other_page, to_address, entry_id FROM said`,
    [brainId, kind, pages, others, why, c.who.accountId, key, c.clock()],
  )
  // How many problems, not marks: a person's and a key's may be side by side.
  return rows.length
}
