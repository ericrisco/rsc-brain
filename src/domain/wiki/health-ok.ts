// «Fine as it is» (spec rsc-brain-health-for-agents, D1–D3): a problem of the health that is not one — a law that is
// long because it is long — is marked, with who, when and why, and leaves the problems until the mark is taken off or
// falls by itself (migration 0051; a stale page, when the journal says more). A curator does it in the web, or a key a
// curator let write to the wiki. A contradiction that is fine is a known debate, and lives with them (debates.ts).
import { AppError, conflict, invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { emit } from '../events.ts'
import { purgedMeanwhile } from '../evidence.ts'
import { type Case, casesOf } from './health.ts'
import { HEALTH_KINDS, type HealthKind, ITEMS } from './health-todo.ts'
import { factsOf } from './proposals.ts'
import { inTurn } from './turn.ts'
import { keyName, mayWriteWiki } from './writers.ts'

export const OK_ITEMS_MAX = 100
export const OK_REASON_MAX = 500

export type OkInput = {
  kind: string
  ok: boolean
  items?: { address: string; other?: string | undefined }[] | undefined
  // The whole kind, for a person in the web: with how many they saw, so what came since is not marked unseen.
  all?: boolean | undefined
  count?: number | undefined
  reason?: string | undefined
}
export type OkDone = { kind: HealthKind; ok: boolean; changed: number }

// What the second half of a problem is, for the kinds that have one.
const OTHER: Partial<Record<HealthKind, 'page' | 'value'>> = {
  conflicts: 'page',
  similarTitles: 'page',
  broken: 'value',
  unavailableSources: 'value',
}

function read(input: OkInput): { kind: HealthKind; reason: string } {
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
  return { kind, reason }
}

export async function setFine(ctx: Ctx, slug: string, input: OkInput): Promise<OkDone> {
  const { kind, reason } = read(input)
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const inWeb = ctx.who.credential.kind === 'web'
    const { brain, purged } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      if (inWeb) await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      else await mayWriteWiki(c, at.brain, at.role, lock)
      return at
    })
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
    if (input.ok && kind === 'conflicts' && !inWeb) await notAgainstAPerson(c, brain.id, cases)
    const pages = cases.map((x) => x.id)
    const others = cases.map((x) => x.other)
    const changed = input.ok
      ? await mark(c, brain.id, kind, pages, others, reason, inWeb ? null : await keyName(db, c))
      : await unmark(c, brain.id, kind, pages, others)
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

// The problems named, by any address their pages have had. To mark them, each has to be a problem now, all or none; one
// that is marked already is left as it is.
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
  const done = new Set(
    (await casesOf(c, brainId, kind, { marked: true, pages })).map((x) => keyOf(x.id, x.other)),
  )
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

// «Never alone»: a contradiction with what a person said, or with a page a curator protected, is a person's to judge.
async function notAgainstAPerson(c: Ctx, brainId: string, cases: Case[]): Promise<void> {
  if (cases.length === 0) return
  const rows = await c.db.query('SELECT id, address FROM pages WHERE id = ANY($1)', [
    cases.flatMap((x) => [x.id, String(x.other)]),
  ])
  const address = new Map(rows.map((r) => [String(r.id), String(r.address)]))
  const f = await factsOf(
    c,
    brainId,
    [...address.values()].map((a) => ({ op: 'edit', address: a, reason: '' }) as const),
  )
  const theirs = [...address].filter(([id]) => f.protectedPages.has(id) || f.correctedPages.has(id))
  if (theirs.length)
    throw new AppError(
      403,
      'waits_for_person',
      `A person protected or corrected ${theirs.map(([, a]) => `"${a}"`).join(', ')}, so a person says whether the contradiction is fine. Nothing was marked.`,
      'Leave it, and tell the person: a curator marks it in Health, in the web.',
    )
}

const PAIRED = "ARRAY['conflicts', 'similarTitles']"

async function mark(
  c: Ctx,
  brainId: string,
  kind: HealthKind,
  pages: string[],
  others: (string | null)[],
  reason: string,
  key: string | null,
): Promise<number> {
  const by = [reason, c.who.accountId, c.clock(), key]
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
          // A mark that no longer held (the journal said more) is made anew.
          `INSERT INTO wiki_health_ok (brain_id, kind, page_id, other_page, to_address, entry_id, chars, reason, marked_by,
                                       marked_at, key_name)
           SELECT $1, $8, CASE WHEN $8 = 'similarTitles' THEN least(x.p, x.o) ELSE x.p END,
                  CASE WHEN $8 = 'similarTitles' THEN greatest(x.p, x.o) END,
                  CASE WHEN $8 = 'broken' THEN x.o END, CASE WHEN $8 = 'unavailableSources' THEN x.o END,
                  length(p.body), $4, $5, $6, $7
             FROM unnest($2::text[], $3::text[]) x(p, o) JOIN pages p ON p.id = x.p
           ON CONFLICT (brain_id, kind, page_id, other_page, to_address, entry_id) DO UPDATE
             SET chars = excluded.chars, reason = excluded.reason, marked_by = excluded.marked_by,
                 marked_at = excluded.marked_at, key_name = excluded.key_name
           RETURNING 1`,
          [brainId, pages, others, ...by, kind],
        )
  return rows.length
}

async function unmark(
  c: Ctx,
  brainId: string,
  kind: HealthKind,
  pages: string[],
  others: (string | null)[],
): Promise<number> {
  const table =
    kind === 'conflicts'
      ? "(SELECT ctid, brain_id, 'conflicts' AS kind, page_a AS p, page_b AS o FROM wiki_debates)"
      : '(SELECT ctid, brain_id, kind, page_id AS p, coalesce(other_page, to_address, entry_id) AS o FROM wiki_health_ok)'
  const rows = await c.db.query(
    `DELETE FROM ${kind === 'conflicts' ? 'wiki_debates' : 'wiki_health_ok'} WHERE ctid IN (
       SELECT m.ctid FROM ${table} m JOIN unnest($3::text[], $4::text[]) x(p, o)
           ON (m.p = x.p AND m.o IS NOT DISTINCT FROM x.o) OR ($2 = ANY(${PAIRED}) AND m.p = x.o AND m.o = x.p)
        WHERE m.brain_id = $1 AND m.kind = $2) RETURNING 1`,
    [brainId, kind, pages, others],
  )
  return rows.length
}
