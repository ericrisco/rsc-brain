// The wiki checks itself, without AI (spec B2 «Salud de la wiki»): orphan pages, broken links, open
// contradictions, stale pages the journal keeps mentioning, sources no longer available, pages that grew
// too long and titles that are almost the same. Retired and superseded pages are history, not health.
// What somebody marked as fine as it is (health-ok.ts) is no problem: it leaves the lists, the counts and the cleanup.
// And the daily cleanup (spec v0.6 «Limpieza diaria», replacing the nudge every so many approvals): when no
// maintenance pass was approved or written in the last 24 hours and the health has problems an agent may fix (what a
// change that waits is about is not one), a cleanup is suggested — to an agent at the start of its session, and on the
// health screen.
import { createHash } from 'node:crypto'
import { atLeast, can, type Role } from '../../auth/can.ts'
import { actorOf } from '../../auth/principal.ts'
import { invalid } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Brain, type Ctx, inBrain } from '../context.ts'
import { purgedMeanwhile } from '../evidence.ts'
import { sqlLiteral } from '../lapse.ts'
import { correctedPages } from './corrected.ts'
import { debateHolds } from './debate-holds.ts'
import {
  type Counts,
  DATA_NOTE,
  HEALTH_KINDS,
  type HealthKind,
  isSafe,
  TODO_NOTE,
  type Todo,
  todoOf,
} from './health-todo.ts'
import { mentionsOf, shareWords, titleWords } from './model.ts'
import { settingsOf, type WikiSettings } from './pages.ts'
import { inTurn } from './turn.ts'
import { hasPermission, keyName } from './writers.ts'

// `area`: the title of the page the address hangs from (the law an article is of); null when there is none.
type Ref = { address: string; title: string; area: string | null }
// Only when true, and only for who may change the wiki: it is for a person (a page a person protected or corrected, or a
// change to it waits). `undone`: a person undid what had repaired it, who, when and what they said.
type Waits = { waits?: true; undone?: { by: string; at: string; comment: string } }
type Pair = {
  a: string
  aTitle: string
  aArea: string | null
  b: string
  bTitle: string
  bArea: string | null
}

export type Mark = {
  kind: HealthKind
  address: string
  title: string
  area: string | null
  // The rest of what the problem is about: the other page of a pair, the address of a broken link, or the entry.
  other: string | null
  otherTitle: string | null
  otherArea: string | null
  by: string
  // The key it was marked with; null for a person in the web.
  keyName: string | null
  at: string
  reason: string
}

// A mark that went: what it was, and who took it off, when and why ('unmarked', 'changed', 'again', 'link', 'merged').
export type Ended = Mark & { why: string; endedBy: string | null; endedKey: string | null; endedAt: string }

export type Marked = { count: number; counts: Counts; items: Mark[] }

// An agent that went through it all and left the rest for a person.
export type Looked = { at: string; by: string; keyName: string | null; note: string; left: number }

export type LastCleanup = {
  at: string
  by: string
  keyName: string | null
  summary: string
  // The first pages it changed, and how many there were.
  pages: string[]
  pageCount: number
}

export type Health = {
  // When this report was made: it goes back with a mark or a goodbye, which cover what was there then and nothing newer.
  checkedAt: string
  orphans: (Ref & Waits)[]
  broken: ({ from: string; fromTitle: string; area: string | null; to: string } & Waits)[]
  conflicts: (Pair & Waits)[]
  // Contradictions a curator marked as a known debate: not problems, listed so they can be seen and unmarked.
  debates: Pair[]
  // `lastEntryAt`: when the last of them was written.
  stale: (Ref & { updatedAt: string; newEntries: number; lastEntryAt: string } & Waits)[]
  unavailableSources: (Ref & {
    entryId: string
    state: 'forgotten' | 'purged'
  } & Waits)[]
  long: (Ref & { chars: number } & Waits)[]
  similarTitles: (Pair & Waits)[]
  // How many problems of each kind there are, and how many of them come after those listed.
  counts: Counts
  left: Counts
  // The length past which a page is long, in this brain.
  longChars: number
  // For who may change the wiki: what to do about each kind an agent can fix now, and how many wait for a person.
  todo?: Todo[]
  todoNote?: string
  waiting?: Partial<Counts>
  // What was marked as fine as it is, the last first: for who writes in the brain (a reader is not told).
  marked?: Marked
  // The last marks that went, the latest first; for them too.
  ended?: Ended[]
  // `suggested`: a cleanup is due (v0.6). `lastAt`: the last one approved or written, and `last` who did it and what it
  // changed; `pending`: one waits for approval. `approvalsSince` and `every` are kept for API v1 and decide nothing.
  maintenance: {
    suggested: boolean
    lastAt: string | null
    last: LastCleanup | null
    pending: boolean
    // For who writes in the brain; null when nobody has said so.
    looked?: Looked | null
    approvalsSince: number
    every: number
  }
}

export const CLEANUP_AFTER_MS = 24 * 3_600_000
const sum = (c: Partial<Counts>) => Object.values(c).reduce((a, b) => a + b, 0)
const none = (): Counts => Object.fromEntries(HEALTH_KINDS.map((k) => [k, 0])) as Counts

// The last cleanup of a brain (an approved maintenance proposal or a maintenance write), and whether one waits.
// An import is a baseline: a brain just filled from a folder or an export has not been neglected, so the 24 hours
// of a cleanup count from the import when no cleanup came after it. `last` stays the last cleanup itself.
type Cleanups = { last: LastCleanup | null; lastAt: Date | null; baseline: Date | null; pending: boolean }
const PAGES_SHOWN = 5
async function cleanups(db: Db, brainId: string): Promise<Cleanups> {
  const r = await db.one<{ imported: Date | null; pending: boolean }>(
    `SELECT (SELECT imported_at FROM brains WHERE id = $1) AS imported,
            EXISTS (SELECT 1 FROM proposals WHERE brain_id = $1 AND maintenance AND status = 'pending') AS pending`,
    [brainId],
  )
  const l = await db.one(
    `SELECT l.at, l.summary, l.pages, l.key_name, a.name FROM wiki_log l LEFT JOIN accounts a ON a.id = l.actor_id
      WHERE l.brain_id = $1 AND l.maintenance ORDER BY l.at DESC, l.id DESC LIMIT 1`,
    [brainId],
  )
  const pages = (l?.pages as string[] | undefined) ?? []
  return {
    lastAt: (l?.at as Date | undefined) ?? null,
    last: l
      ? {
          at: (l.at as Date).toISOString(),
          by: String(l.name ?? ''),
          keyName: l.key_name == null ? null : String(l.key_name),
          summary: String(l.summary),
          pages: pages.slice(0, PAGES_SHOWN),
          pageCount: pages.length,
        }
      : null,
    baseline: r?.imported ?? null,
    pending: Boolean(r?.pending),
  }
}

const dueAt = (c: Cleanups, now: Date) => {
  const last = [c.lastAt, c.baseline]
    .filter((d): d is Date => d !== null)
    .sort((x, y) => y.getTime() - x.getTime())[0]
  return last === undefined || now.getTime() - last.getTime() > CLEANUP_AFTER_MS
}

export const LIVE = "p.status IN ('current', 'stale')"

// A page `p` no link reaches and whose links reach no other page. A link counts if it reaches a page: typed links
// always do; mentions when their address resolves. Shared with the warnings of a change (coherence.ts).
export const ORPHAN = `NOT EXISTS (SELECT 1 FROM page_links l WHERE l.from_page = p.id
              AND (l.to_page IS NOT NULL OR EXISTS (SELECT 1 FROM page_addresses a
                   WHERE a.brain_id = l.brain_id AND a.address = l.to_address AND a.page_id <> p.id)))
        AND NOT EXISTS (SELECT 1 FROM page_links l WHERE l.to_page = p.id AND l.from_page <> p.id)
        AND NOT EXISTS (SELECT 1 FROM page_links l JOIN page_addresses a
                         ON a.brain_id = l.brain_id AND a.address = l.to_address
                        WHERE a.page_id = p.id AND l.from_page <> p.id)`

// An active entry `e` of the page's brain written after the page last changed and about it: by its topic, by
// [[address]] or by naming its address — the whole address as a word: "sales" is not in "presales", nor "h/old"
// in "h/older".
// Written when its text last changed: an entry with a topic is revised, not saved again.
const WRITTEN_AT = `coalesce((SELECT r.created_at FROM entry_revisions r WHERE r.entry_id = e.id AND r.revision = e.revision), e.created_at)`
// The summary of a session says what was done, often to those very pages: it is no news about them.
export const WRITTEN_ABOUT_SINCE = `e.brain_id = p.brain_id AND e.state = 'active' AND e.type <> 'summary'
        AND e.updated_at > p.updated_at AND ${WRITTEN_AT} > p.updated_at
        AND (e.topic = p.address OR brain_names_page(e.content, p.address))`

// The addresses a text names, as brain_names_page tells one (migration 0051): one of a single word, only written as a page.
const NAMED =
  /\[\[ *([a-z0-9]+) *(?:\||\]\])|`([a-z0-9]+)`|(?:^|[^a-z0-9/-])page:([a-z0-9]+)(?![a-z0-9/-])|\/pages\/([a-z0-9]+)(?![a-z0-9/-])|\]\([.]?\/?([a-z0-9]+)(?:[.]md)?[)#]/g
function namedIn(content: string): string[] {
  return [
    ...content.split(/[^a-z0-9/-]+/).filter((x) => /[/-]/.test(x)),
    ...[...content.matchAll(NAMED)].map((m) => m.slice(1).find((x) => x !== undefined) as string),
  ]
}

const COMMENT_SHOWN = 500
// The pages a change that waits for a person is about, and those a person corrected (corrected.ts: a change to one waits
// too); and the problems a person's undo brought back (undone.ts), until a person changes a page of theirs. To undo
// something else is not to change it.
const aside = (corrected: string[]) => `held AS MATERIALIZED (
  SELECT DISTINCT a.page_id FROM proposals pr
    JOIN proposal_ops o ON o.proposal_id = pr.id AND o.status = 'pending'
    CROSS JOIN LATERAL (VALUES (o.op ->> 'address'), (o.op ->> 'to'), (o.op ->> 'from')) x(address)
    JOIN page_addresses a ON a.brain_id = pr.brain_id AND a.address = x.address
   WHERE pr.brain_id = $1 AND pr.status IN ('pending', 'partially_applied')),
  corrected AS MATERIALIZED (SELECT unnest(${sqlLiteral(corrected)}) AS page_id),
  undone AS MATERIALIZED (
    SELECT u.kind, u.page_id, coalesce(u.other_page, u.to_address, u.entry_id) AS other, a.name AS by, u.undone_at AS at,
           left(u.comment, ${COMMENT_SHOWN}) AS comment
      FROM wiki_health_undone u JOIN accounts a ON a.id = u.undone_by
     WHERE u.brain_id = $1 AND NOT EXISTS (
             SELECT 1 FROM page_revisions r JOIN credentials c ON c.id = r.credential_id
              WHERE r.page_id IN (u.page_id, u.other_page) AND r.created_at > u.undone_at AND c.kind = 'web' AND r.kind <> 'undo'))`
const isCorrected = (p: string) => `${p}.id IN (SELECT page_id FROM corrected)`
const held = (p: string) => `${p}.id IN (SELECT page_id FROM held)`
const locked = (p: string) => `(${p}.protected OR ${held(p)} OR ${isCorrected(p)})`

// What a person undid of one kind, joined as `u`: the page and the rest of what the problem is about.
const UNDONE = 'u.by AS undone_by, u.at AS undone_at, u.comment AS undone_comment'
const undone = (kind: HealthKind, page: string, other = 'NULL') =>
  `LEFT JOIN undone u ON u.kind = '${kind}' AND u.page_id = ${page} AND u.other IS NOT DISTINCT FROM ${other}`
const waits = (...pages: string[]) =>
  `(${[...pages.map(locked), 'u.page_id IS NOT NULL'].join(' OR ')}) AS waits, ${UNDONE}`

// The marks of one kind, as columns every list shares (`k`: null when the problem is not marked).
const MARK = `m.page_id AS k, m.marked_by AS by_id, m.marked_at AS at, m.reason, m.key_name`
// A person's goes before a key's. One counts while it holds: what it judged is what there is (migration 0051).
const marks = (kind: HealthKind, on: string) =>
  `LEFT JOIN LATERAL (SELECT * FROM wiki_health_ok m WHERE m.brain_id = $1 AND m.kind = '${kind}' AND ${on}
                         AND brain_mark_holds(m, p.title, p.body, NULL) ORDER BY m.key_name IS NOT NULL LIMIT 1) m ON true`

// The old pages the journal has written about since they changed, with how many entries and the last one: the same as
// WRITTEN_ABOUT_SINCE, read the other way round. An address is a run of its own letters between others, so the runs of
// each entry are looked up among the pages, once, instead of every page in every entry. The texts are cut here: a regular
// expression in the database takes a thousandth of a second an entry, and a brain has thousands.
// `person`: the last one a person wrote, in the web.
type Said = { id: string; n: number; last: string; person: string | null }
const ENTRIES_AT_ONCE = 1000
async function writtenAbout(db: Db, brainId: string, cutoff: Date): Promise<Said[]> {
  const out = new Map<string, Said & { us: number; personUs: number }>()
  let after = ''
  for (;;) {
    // Moments in millionths of a second, as the database keeps them.
    const entries = await db.query(
      `SELECT e.id, e.topic, e.content, w.at::text AS at, (extract(epoch FROM w.at) * 1000000)::bigint AS us,
              v.at::text AS person, (extract(epoch FROM v.at) * 1000000)::bigint AS person_us
         FROM entries e CROSS JOIN LATERAL (SELECT ${WRITTEN_AT} AS at) w
              -- The last time a person wrote it, in the web, though a key revised it after.
              CROSS JOIN LATERAL (
                SELECT coalesce(max(r.created_at) FILTER (WHERE c.kind = 'web'),
                                CASE WHEN count(r) = 0 THEN (SELECT e.created_at FROM credentials k
                                                              WHERE k.id = e.credential_id AND k.kind = 'web') END) AS at
                  FROM entry_revisions r LEFT JOIN credentials c ON c.id = r.credential_id WHERE r.entry_id = e.id) v
        WHERE e.brain_id = $1 AND e.state = 'active' AND e.type <> 'summary' AND e.id > $3
          AND e.updated_at > (SELECT min(updated_at) FROM pages p WHERE p.brain_id = $1 AND ${LIVE} AND updated_at < $2)
        ORDER BY e.id LIMIT ${ENTRIES_AT_ONCE}`,
      [brainId, cutoff, after],
    )
    const named = new Map<string, Row[]>()
    for (const e of entries)
      for (const word of new Set([e.topic as string, ...namedIn(String(e.content))])) {
        const list = named.get(word)
        if (list) list.push(e)
        else if (word) named.set(word, [e])
      }
    const pages = named.size
      ? await db.query(
          `SELECT p.id, p.address, (extract(epoch FROM p.updated_at) * 1000000)::bigint AS us FROM pages p
            WHERE p.brain_id = $1 AND ${LIVE} AND p.updated_at < $2 AND p.address = ANY($3)`,
          [brainId, cutoff, [...named.keys()]],
        )
      : []
    for (const p of pages)
      for (const e of named.get(String(p.address)) ?? []) {
        const us = Number(e.us)
        if (us <= Number(p.us)) continue
        const x = out.get(String(p.id)) ?? {
          id: String(p.id),
          n: 0,
          last: '',
          us: 0,
          person: null,
          personUs: 0,
        }
        out.set(x.id, {
          ...x,
          n: x.n + 1,
          ...(us > x.us ? { us, last: String(e.at) } : {}),
          ...(e.person != null && Number(e.person_us) > x.personUs
            ? { personUs: Number(e.person_us), person: String(e.person) }
            : {}),
        })
      }
    if (entries.length < ENTRIES_AT_ONCE) return [...out.values()]
    after = String(entries.at(-1)?.id)
  }
}

// Each kind of problem as a query: its rows, marked or not, with the page (address, title), the rest it is about (other,
// other_title), a number (n), whether it waits for a person, and its mark. $1 is the brain.
// What the checks go by in this brain, read once for all of them.
type Facts = { corrected: string[]; longChars: number; said: Said[] }
// `journal`: with what it has said since, for the stale pages.
async function factsFor(ctx: Ctx, brainId: string, s: WikiSettings, journal = true): Promise<Facts> {
  const cutoff = new Date(ctx.clock().getTime() - s.staleDays * 86_400_000)
  return {
    corrected: await correctedPages(ctx.db, brainId, ctx.clock()),
    longChars: s.longChars,
    said: journal ? await writtenAbout(ctx.db, brainId, cutoff) : [],
  }
}

type Found = { sql: string; with?: string; params: unknown[]; order: string }
const found: Record<Exclude<HealthKind, 'similarTitles'>, (o: Facts) => Found> = {
  broken: () => ({
    sql: `SELECT p.id, p.address, p.title, l.to_address AS other, NULL AS other_title, 0 AS n, ${waits('p')}, ${MARK}
            FROM page_links l JOIN pages p ON p.id = l.from_page ${undone('broken', 'p.id', 'l.to_address')}
            ${marks('broken', 'm.page_id = p.id AND m.to_address = l.to_address')}
           WHERE l.brain_id = $1 AND ${LIVE} AND l.to_address IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM page_addresses a WHERE a.brain_id = l.brain_id AND a.address = l.to_address)`,
    params: [],
    order: 'address, other',
  }),
  // One conflict per pair of pages, whichever way the links go. Its marks are the known debates that hold.
  conflicts: () => ({
    sql: `SELECT p.id, p.address, p.title, q.id AS other_id, q.address AS other, q.title AS other_title, 0 AS n,
                 ${waits('p', 'q')},
                 m.page_a AS k, m.acknowledged_by AS by_id, m.acknowledged_at AS at, m.reason, m.key_name
            FROM (SELECT DISTINCT least(from_page, to_page) AS x, greatest(from_page, to_page) AS y FROM page_links
                   WHERE brain_id = $1 AND kind = 'contradicts' AND to_page IS NOT NULL) z
            JOIN pages p ON p.id IN (z.x, z.y) JOIN pages q ON q.id IN (z.x, z.y) AND p.address < q.address
            ${undone('conflicts', 'z.x', 'z.y')}
            LEFT JOIN wiki_debates m ON m.brain_id = $1 AND m.page_a = z.x AND m.page_b = z.y
                 AND ${debateHolds('m', 'p', 'q', isCorrected)}
           WHERE ${LIVE} AND q.status IN ('current', 'stale')`,
    params: [],
    order: 'address, other',
  }),
  orphans: () => ({
    sql: `SELECT p.id, p.address, p.title, NULL AS other, NULL AS other_title, 0 AS n, ${waits('p')}, ${MARK}
            FROM pages p ${undone('orphans', 'p.id')} ${marks('orphans', 'm.page_id = p.id')}
           WHERE p.brain_id = $1 AND ${LIVE} AND ${ORPHAN}`,
    params: [],
    order: 'address',
  }),
  // Untouched for `staleDays`, and the journal has written about it since. A key's mark holds until it says
  // something more; a person's, until a person does.
  stale: ({ said }) => ({
    with: 'since AS (SELECT * FROM unnest($2::text[], $3::int[], $4::timestamptz[], $5::timestamptz[]) s(id, n, last, person))',
    sql: `SELECT p.id, p.address, p.title, NULL AS other, NULL AS other_title, s.n, ${locked('p')} AS waits, p.updated_at, s.last AS said_at, ${MARK}
            FROM since s JOIN pages p ON p.id = s.id
            ${marks(
              'stale',
              'm.page_id = p.id AND (m.covers >= s.last OR (m.key_name IS NULL AND (s.person IS NULL OR m.covers >= s.person)))',
            )}`,
    params: [said.map((x) => x.id), said.map((x) => x.n), said.map((x) => x.last), said.map((x) => x.person)],
    order: 'address',
  }),
  unavailableSources: () => ({
    sql: `SELECT p.id, p.address, p.title, e.id AS other, NULL AS other_title, 0 AS n, ${waits('p')}, e.state, ${MARK}
            FROM page_sources s JOIN pages p ON p.id = s.page_id JOIN entries e ON e.id = s.entry_id
            ${undone('unavailableSources', 'p.id', 'e.id')}
            ${marks('unavailableSources', 'm.page_id = p.id AND m.entry_id = e.id')}
           WHERE p.brain_id = $1 AND ${LIVE} AND e.state <> 'active'`,
    params: [],
    order: 'address, other',
  }),
  // The bytes are known without reading the text, and a text never has more characters than bytes.
  long: ({ longChars }) => ({
    sql: `SELECT p.id, p.address, p.title, NULL AS other, NULL AS other_title, length(p.body) AS n, ${waits('p')}, ${MARK}
            FROM pages p ${undone('long', 'p.id')} ${marks('long', 'm.page_id = p.id')}
           WHERE p.brain_id = $1 AND ${LIVE} AND octet_length(p.body) > $2 AND length(p.body) > $2`,
    params: [longChars],
    order: 'n DESC, address',
  }),
}

// The titles almost the same are compared here, by words: the first pages of the wiki, until there are enough pairs.
const SIMILAR_SCAN = 2000
const SIMILAR_MAX = 200
const SIMILAR_MARKED = `SELECT p.id, p.address, p.title, q.id AS other_id, q.address AS other, q.title AS other_title, 0 AS n,
       ${locked('p')} OR ${locked('q')} AS waits, ${MARK}
  FROM wiki_health_ok m JOIN pages x ON x.id = m.page_id JOIN pages y ON y.id = m.other_page
  JOIN pages p ON p.id IN (x.id, y.id) JOIN pages q ON q.id IN (x.id, y.id) AND p.address < q.address
 WHERE m.brain_id = $1 AND m.kind = 'similarTitles' AND ${LIVE} AND q.status IN ('current', 'stale')
   AND brain_mark_holds(m, x.title, NULL, y.title)
   AND (m.key_name IS NULL OR NOT EXISTS (
         SELECT 1 FROM wiki_health_ok o WHERE o.brain_id = m.brain_id AND o.kind = m.kind AND o.page_id = m.page_id
            AND o.other_page = m.other_page AND o.key_name IS NULL AND brain_mark_holds(o, x.title, NULL, y.title)))`

const pairKey = (x: string, y: string) => (x < y ? `${x} ${y}` : `${y} ${x}`)

// `only`: just among these pages, wherever they come in the wiki.
async function similarTitles(db: Db, brainId: string, corrected: string[], only?: string[]): Promise<Row[]> {
  const titles = await db.query(
    `WITH ${aside(corrected)} SELECT p.id, p.address, p.title, ${locked('p')} AS waits FROM pages p
      WHERE p.brain_id = $1 AND ${LIVE} AND ($2::text[] IS NULL OR p.id = ANY($2)) ORDER BY p.address LIMIT ${SIMILAR_SCAN}`,
    [brainId, only ?? null],
  )
  const fine = new Set(
    (
      await db.query(
        `SELECT m.page_id, m.other_page FROM wiki_health_ok m JOIN pages x ON x.id = m.page_id JOIN pages y ON y.id = m.other_page
          WHERE m.brain_id = $1 AND m.kind = 'similarTitles' AND brain_mark_holds(m, x.title, NULL, y.title)`,
        [brainId],
      )
    ).map((r) => pairKey(String(r.page_id), String(r.other_page))),
  )
  const back = new Map(
    (
      await db.query(
        `WITH ${aside(corrected)} SELECT u.page_id, u.other, ${UNDONE} FROM undone u WHERE u.kind = 'similarTitles'`,
        [brainId],
      )
    ).map((r) => [pairKey(String(r.page_id), String(r.other)), r]),
  )
  const words = titles.map((t) => titleWords(String(t.title)))
  const out: Row[] = []
  for (let i = 0; i < titles.length && out.length < SIMILAR_MAX; i += 1) {
    for (let j = i + 1; j < titles.length; j += 1) {
      if (!shareWords(words[i] as Set<string>, words[j] as Set<string>)) continue
      const x = titles[i] as Row
      const y = titles[j] as Row
      const key = pairKey(String(x.id), String(y.id))
      if (fine.has(key)) continue
      const undid = back.get(key)
      out.push({
        ...undid,
        id: x.id,
        address: x.address,
        title: x.title,
        other_id: y.id,
        other: y.address,
        other_title: y.title,
        waits: x.waits || y.waits || undid !== undefined,
      })
    }
  }
  return out
}

// Every problem of a kind that is not marked, or every one that is, of the whole wiki or of these pages: for marking them.
// `n`: how much of it there is, for the kinds that count it.
// `person`: a person marked it.
export type Case = {
  id: string
  other: string | null
  address: string
  waits?: boolean
  n?: number
  person?: boolean
  // When the journal last said something about it, and when it last changed (a stale page).
  saidAt?: Date
  updatedAt?: Date
}
export async function casesOf(
  ctx: Ctx,
  brainId: string,
  kind: HealthKind,
  // `facts`: read already, for who asks for one kind after another.
  o: { marked: boolean; pages?: string[]; facts?: Facts },
): Promise<Case[]> {
  const at = o.facts ?? (await factsFor(ctx, brainId, await settingsOf(ctx.db, brainId), kind === 'stale'))
  let rows: Row[]
  if (kind === 'similarTitles' && !o.marked)
    rows = await similarTitles(ctx.db, brainId, at.corrected, o.pages)
  else {
    const q: Found =
      kind === 'similarTitles'
        ? { sql: SIMILAR_MARKED, params: [], order: 'address, other' }
        : found[kind](at)
    rows = await ctx.db.query(
      `WITH ${[aside(at.corrected), q.with].filter(Boolean).join(', ')} SELECT * FROM (${q.sql}) x
        WHERE x.k IS ${o.marked ? 'NOT NULL' : 'NULL'} AND ($${q.params.length + 2}::text[] IS NULL OR x.id = ANY($${q.params.length + 2}))
        ORDER BY ${q.order}`,
      [brainId, ...q.params, o.pages ?? null],
    )
  }
  return rows.map((r) => ({
    id: String(r.id),
    address: String(r.address),
    waits: Boolean(r.waits),
    n: Number(r.n ?? 0),
    person: o.marked && r.key_name == null,
    ...(r.said_at == null ? {} : { saidAt: r.said_at as Date, updatedAt: r.updated_at as Date }),
    other: r.other_id != null ? String(r.other_id) : r.other == null ? null : String(r.other),
  }))
}

export const PAIRED = new Set<HealthKind>(['conflicts', 'similarTitles'])

type Slice = { rows: Row[]; count: number; waiting: number }
type Want = { limit: number; offset: number }

type Looking = Facts & { person: boolean }

// The problems of one kind: the rows wanted, how many there are and how many of those wait for a person. `person`: who
// asks may change the wiki; what waits then goes last, after what can be fixed now.
async function problems(db: Db, brainId: string, kind: HealthKind, o: Looking, want: Want): Promise<Slice> {
  if (kind === 'similarTitles') {
    const all = await similarTitles(db, brainId, o.corrected)
    if (o.person) all.sort((x, y) => Number(x.waits) - Number(y.waits))
    return {
      rows: all.slice(want.offset, want.offset + want.limit),
      count: all.length,
      waiting: all.filter((r) => r.waits).length,
    }
  }
  return look(db, brainId, o.corrected, found[kind](o), 'x.k IS NULL', o.person, want)
}

async function look(
  db: Db,
  brainId: string,
  corrected: string[],
  q: Found,
  only: string,
  person: boolean,
  want: Want,
): Promise<Slice> {
  // One look: the rows wanted carry the counts of all of them, and so does a row of its own when none is wanted.
  const r = await db.query(
    `WITH ${[aside(corrected), q.with].filter(Boolean).join(', ')},
          f AS MATERIALIZED (SELECT * FROM (${q.sql}) x WHERE ${only}),
          c AS (SELECT count(*)::int AS total, count(*) FILTER (WHERE waits)::int AS waiting FROM f)
     SELECT c.total, c.waiting, y.* FROM c LEFT JOIN LATERAL (
       SELECT f.*, row_number() OVER (ORDER BY ${person ? 'waits, ' : ''}${q.order}) AS nth FROM f
        ORDER BY nth LIMIT ${want.limit} OFFSET ${want.offset}) y ON true ORDER BY y.nth`,
    [brainId, ...q.params],
  )
  return {
    rows: r.filter((x) => x.id != null),
    count: Number(r[0]?.total ?? 0),
    waiting: Number(r[0]?.waiting ?? 0),
  }
}

const AREA_MAX = 160
// The title of the page each address hangs from: the one at its first part, as the map gathers them.
async function areasOf(db: Db, brainId: string, rows: Row[]): Promise<(address: unknown) => string | null> {
  const top = (a: unknown) => (String(a ?? '').includes('/') ? String(a).split('/')[0] : undefined)
  const tops = new Set(rows.flatMap((r) => [top(r.address), top(r.other)]).filter((x) => x !== undefined))
  const title = new Map(
    tops.size
      ? (
          await db.query('SELECT address, title FROM pages WHERE brain_id = $1 AND address = ANY($2)', [
            brainId,
            [...tops],
          ])
        ).map((r) => [String(r.address), String(r.title)])
      : [],
  )
  // Enough to know it by: the title of a law takes lines.
  return (a) => {
    const t = title.get(top(a) ?? '')
    return t === undefined ? null : t.length > AREA_MAX ? `${t.slice(0, AREA_MAX - 1).trimEnd()}…` : t
  }
}

// What is marked as fine and would be a problem otherwise, the last marked first.
async function marked(db: Db, brainId: string, o: Facts, want: Want): Promise<Marked> {
  const has = new Set(
    (
      await db.query(
        `SELECT DISTINCT kind FROM wiki_health_ok WHERE brain_id = $1
         UNION SELECT 'conflicts' FROM wiki_debates WHERE brain_id = $1`,
        [brainId],
      )
    ).map((r) => String(r.kind)),
  )
  const items: Omit<Mark, 'area' | 'otherArea'>[] = []
  const counts = none()
  for (const kind of HEALTH_KINDS) {
    if (!has.has(kind)) continue
    const q: Found =
      kind === 'similarTitles' ? { sql: SIMILAR_MARKED, params: [], order: '' } : found[kind](o)
    const rows = await db.query(
      `WITH ${[aside(o.corrected), q.with].filter(Boolean).join(', ')}
       SELECT x.*, a.name AS by, count(*) OVER ()::int AS total FROM (${q.sql}) x LEFT JOIN accounts a ON a.id = x.by_id
        WHERE x.k IS NOT NULL ORDER BY x.at DESC, x.address, x.other LIMIT ${want.offset + want.limit}`,
      [brainId, ...q.params],
    )
    counts[kind] = Number(rows[0]?.total ?? 0)
    for (const r of rows)
      items.push({
        kind,
        address: String(r.address),
        title: String(r.title),
        other: r.other == null ? null : String(r.other),
        otherTitle: r.other_title == null ? null : String(r.other_title),
        by: String(r.by ?? ''),
        keyName: r.key_name == null ? null : String(r.key_name),
        at: (r.at as Date).toISOString(),
        reason: String(r.reason ?? ''),
      })
  }
  items.sort((x, y) => y.at.localeCompare(x.at))
  const page = items.slice(want.offset, want.offset + want.limit)
  const area = await areasOf(db, brainId, page)
  return {
    count: sum(counts),
    counts,
    items: page.map((x) => ({
      ...x,
      area: area(x.address),
      otherArea: x.otherTitle === null ? null : area(x.other),
    })),
  }
}

// `limit`: the first of each list, with how many are left; without it all of them, or as many as fit (`maxChars`).
// `kind` with `offset`: the next ones of one list ("marked" is one too); the other lists come empty.
export type HealthAsk = { limit?: number; offset?: number; kind?: HealthKind | 'marked'; maxChars?: number }
export const HEALTH_LIMIT_MAX = 200
export const CLEANUP_LIST_MAX = 20
// More of one list than this never fit in an answer: whoever asks for all of them gets the first ones.
const ALL_MAX = 5000

export async function wikiHealth(ctx: Ctx, slug: string, ask: HealthAsk = {}): Promise<Health> {
  if (ask.offset !== undefined && ask.kind === undefined)
    throw invalid('"offset" goes with "kind": the list it goes on in.', 'Add "kind", or leave "offset" out.')
  const { brain, role } = await inBrain(ctx, { slug })
  return healthOf(ctx, brain, role, ask)
}

// How many problems of each kind there are, and nothing else (the overview of the brain).
export async function healthCounts(ctx: Ctx, brainId: string): Promise<Counts> {
  const s = await settingsOf(ctx.db, brainId)
  const o = { ...(await factsFor(ctx, brainId, s)), person: false }
  const counts = none()
  for (const k of HEALTH_KINDS)
    counts[k] = (await problems(ctx.db, brainId, k, o, { limit: 0, offset: 0 })).count
  return counts
}

async function healthOf(ctx: Ctx, brain: Brain, role: Role, ask: HealthAsk): Promise<Health> {
  const db = ctx.db
  // Before anything is read: what comes meanwhile is newer than the report.
  const checkedAt = ctx.clock().toISOString()
  const s = await settingsOf(db, brain.id)
  // Who may change the wiki is told what to do about it. A reader is told nothing they were not told before.
  const person = can(actorOf(ctx.who), 'wiki.propose', { role, brainStatus: brain.status }).ok
  const o = { ...(await factsFor(ctx, brain.id, s)), person }
  const want = (kind: HealthKind | 'marked'): Want =>
    ask.kind !== undefined && ask.kind !== kind
      ? { limit: 0, offset: 0 }
      : { limit: ask.limit ?? ALL_MAX, offset: ask.offset ?? 0 }
  const rows = {} as Record<HealthKind, Row[]>
  const counts = none()
  const left = none()
  const waiting: Partial<Counts> = {}
  for (const k of HEALTH_KINDS) {
    const w = want(k)
    const x = await problems(db, brain.id, k, o, w)
    rows[k] = x.rows
    counts[k] = x.count
    left[k] = Math.max(0, x.count - w.offset - x.rows.length)
    if (x.waiting > 0) waiting[k] = x.waiting
  }
  const debates = await look(
    db,
    brain.id,
    o.corrected,
    found.conflicts(o),
    'x.k IS NOT NULL',
    false,
    want('conflicts'),
  )
  const cleanup = await cleanups(db, brain.id)
  const waits = (r: Row): Waits =>
    person && r.waits
      ? {
          waits: true,
          ...(r.undone_at == null
            ? {}
            : {
                undone: {
                  by: String(r.undone_by),
                  at: (r.undone_at as Date).toISOString(),
                  comment: String(r.undone_comment),
                },
              }),
        }
      : {}
  const area = await areasOf(db, brain.id, [...Object.values(rows).flat(), ...debates.rows])
  const ref = (r: Row) => ({ address: String(r.address), title: String(r.title), area: area(r.address) })
  const pairOf = (r: Row): Pair => ({
    a: String(r.address),
    aTitle: String(r.title),
    aArea: area(r.address),
    b: String(r.other),
    bTitle: String(r.other_title),
    bArea: area(r.other),
  })
  const canDo = { ...counts }
  for (const [k, n] of Object.entries(waiting)) canDo[k as HealthKind] -= n
  const mayMark = person && (await hasPermission(db, brain.id, ctx.who.credential))
  const due = sum(canDo) > 0 && dueAt(cleanup, ctx.clock())
  const looked = person ? await lookedAt(db, brain.id) : null
  const h: Health = {
    // What to do goes first, apart from the words of the wiki.
    ...(person ? { todoNote: TODO_NOTE, todo: todoOf(canDo, mayMark), waiting } : {}),
    checkedAt,
    orphans: rows.orphans.map((r) => ({ ...ref(r), ...waits(r) })),
    broken: rows.broken.map((r) => ({
      from: String(r.address),
      fromTitle: String(r.title),
      area: area(r.address),
      to: String(r.other),
      ...waits(r),
    })),
    conflicts: rows.conflicts.map((r) => ({ ...pairOf(r), ...waits(r) })),
    debates: debates.rows.map(pairOf),
    stale: rows.stale.map((r) => ({
      ...ref(r),
      updatedAt: (r.updated_at as Date).toISOString(),
      newEntries: Number(r.n),
      lastEntryAt: (r.said_at as Date).toISOString(),
      ...waits(r),
    })),
    unavailableSources: rows.unavailableSources.map((r) => ({
      ...ref(r),
      entryId: String(r.other),
      state: r.state as 'forgotten' | 'purged',
      ...waits(r),
    })),
    long: rows.long.map((r) => ({ ...ref(r), chars: Number(r.n), ...waits(r) })),
    similarTitles: rows.similarTitles.map((r) => ({ ...pairOf(r), ...waits(r) })),
    counts,
    left,
    longChars: s.longChars,
    ...(atLeast(role, 'contributor')
      ? {
          marked: await marked(db, brain.id, o, want('marked')),
          ended: ask.kind === undefined ? await endedMarks(db, brain.id) : [],
        }
      : {}),
    maintenance: {
      suggested: due && !(await leftAsItIs(ctx, brain.id, mayMark)),
      lastAt: cleanup.lastAt?.toISOString() ?? null,
      last: cleanup.last,
      pending: cleanup.pending,
      ...(person ? { looked } : {}),
      approvalsSince: s.approvalsSince,
      every: s.maintenanceEvery,
    },
  }
  return ask.maxChars === undefined ? h : fitted(h, ask.maxChars)
}

// The same report with the first of each list: as many as fit in the answer, or none.
function fitted<H extends Omit<Health, 'maintenance'>>(h: H, maxChars: number): H {
  let out = h
  for (const max of [CLEANUP_LIST_MAX, 10, 5, 2, 0]) {
    if (JSON.stringify(out).length <= maxChars) break
    out = firstOf(h, max)
  }
  return out
}

function firstOf<H extends Omit<Health, 'maintenance'>>(h: H, max: number): H {
  const out = { ...h, left: { ...h.left } }
  for (const k of HEALTH_KINDS) {
    const list: unknown[] = h[k]
    Object.assign(out, { [k]: list.slice(0, max) })
    out.left[k] += Math.max(0, list.length - max)
  }
  out.debates = h.debates.slice(0, max)
  if (h.marked) out.marked = { ...h.marked, items: h.marked.items.slice(0, max) }
  if (h.ended) out.ended = h.ended.slice(0, max)
  return out
}

const ENDED_SHOWN = 20
async function endedMarks(db: Db, brainId: string): Promise<Ended[]> {
  const rows = await db.query(
    `SELECT t.kind, p.address, p.title, coalesce(q.address, t.to_address, t.entry_id) AS other, q.title AS other_title,
            t.reason, a.name AS by, t.key_name, t.marked_at, t.why, b.name AS ended_by, t.ended_key, t.ended_at
       FROM wiki_health_ended t JOIN pages p ON p.id = t.page_id LEFT JOIN pages q ON q.id = t.other_page
       JOIN accounts a ON a.id = t.marked_by LEFT JOIN accounts b ON b.id = t.ended_by
      WHERE t.brain_id = $1 ORDER BY t.ended_at DESC, t.id LIMIT ${ENDED_SHOWN}`,
    [brainId],
  )
  const area = await areasOf(db, brainId, rows)
  const text = (v: unknown) => (v == null ? null : String(v))
  return rows.map((r) => ({
    kind: r.kind as HealthKind,
    address: String(r.address),
    title: String(r.title),
    area: area(r.address),
    other: text(r.other),
    otherTitle: text(r.other_title),
    otherArea: r.other_title == null ? null : area(r.other),
    by: String(r.by),
    keyName: text(r.key_name),
    at: (r.marked_at as Date).toISOString(),
    reason: String(r.reason),
    why: String(r.why),
    endedBy: text(r.ended_by),
    endedKey: text(r.ended_key),
    endedAt: (r.ended_at as Date).toISOString(),
  }))
}

async function lookedAt(db: Db, brainId: string): Promise<Looked | null> {
  const r = await db.one(
    `SELECT c.looked_at, c.key_name, c.note, cardinality(c.left_keys) AS n, a.name
       FROM wiki_cleanup c JOIN accounts a ON a.id = c.looked_by WHERE c.brain_id = $1`,
    [brainId],
  )
  return r
    ? {
        at: (r.looked_at as Date).toISOString(),
        by: String(r.name),
        keyName: r.key_name == null ? null : String(r.key_name),
        note: String(r.note),
        left: Number(r.n),
      }
    : null
}

// Every problem an agent can act on now, each as a digest, and whether some is safe to fix. A stale page the journal says
// more about is another problem. `seenAt`: only those that were there then, and how many came after.
async function canActOn(
  ctx: Ctx,
  brainId: string,
  seenAt?: Date,
): Promise<{ keys: string[]; safe: boolean; newer: number }> {
  const keys: string[] = []
  let safe = false
  let newer = 0
  const facts = await factsFor(ctx, brainId, await settingsOf(ctx.db, brainId))
  const cameAfter = seenAt === undefined ? () => false : await cameSince(ctx.db, brainId, seenAt)
  for (const kind of HEALTH_KINDS)
    for (const x of await casesOf(ctx, brainId, kind, { marked: false, facts }))
      if (!x.waits) {
        if (cameAfter(kind, x)) {
          newer += 1
          continue
        }
        const what = [kind, ...[x.id, x.other ?? ''].sort(), kind === 'stale' ? x.n : ''].join(' ')
        keys.push(createHash('sha256').update(what).digest('base64url').slice(0, 16))
        safe ||= isSafe(kind)
      }
  return { keys, safe, newer }
}

// Whether a problem may have come after a moment. In doubt it did, and it is only asked about once more: the page was not
// old enough then, or the limits of the brain changed since (days, characters); a page of it changed since; the page that linked to a lone one did, or the address a link leads to stopped being a page's; the source
// went since; or the journal said more.
async function cameSince(
  db: Db,
  brainId: string,
  seenAt: Date,
): Promise<(kind: HealthKind, x: Case) => boolean> {
  const changed = await db.query(
    `SELECT p.id, p.address, r.links, r.body FROM pages p LEFT JOIN LATERAL (
              SELECT links, body FROM page_revisions r WHERE r.page_id = p.id AND r.created_at <= $2
               ORDER BY revision DESC LIMIT 1) r ON true
      WHERE p.brain_id = $1 AND p.updated_at > $2`,
    [brainId, seenAt],
  )
  const pages = new Set(changed.map((p) => String(p.id)))
  // What those pages linked to then, and every address a change touched since.
  const linked = changed.flatMap((p) => [
    ...((p.links as { to: string }[] | null) ?? []).map((l) => l.to),
    ...mentionsOf(String(p.body ?? '')),
  ])
  const touched = (
    await db.query('SELECT DISTINCT unnest(pages) AS address FROM wiki_log WHERE brain_id = $1 AND at > $2', [
      brainId,
      seenAt,
    ])
  ).map((r) => String(r.address))
  const addresses = new Set([...touched, ...changed.map((p) => String(p.address))])
  const lost = new Set(
    linked.length
      ? (
          await db.query('SELECT page_id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)', [
            brainId,
            [...new Set(linked)],
          ])
        ).map((r) => String(r.page_id))
      : [],
  )
  const gone = new Set(
    (
      await db.query(
        "SELECT id FROM entries WHERE brain_id = $1 AND state <> 'active' AND greatest(forgotten_at, purged_at) > $2",
        [brainId, seenAt],
      )
    ).map((r) => String(r.id)),
  )
  const limited = await db.one('SELECT 1 FROM wiki_settings WHERE brain_id = $1 AND limits_at > $2', [
    brainId,
    seenAt,
  ])
  const oldThen = seenAt.getTime() - (await settingsOf(db, brainId)).staleDays * 86_400_000
  // A mark taken off brings its problem back.
  const unmarked = new Set(
    (
      await db.query(
        'SELECT unnest(ARRAY[page_id, other_page]) AS id FROM wiki_health_ended WHERE brain_id = $1 AND ended_at > $2',
        [brainId, seenAt],
      )
    ).map((r) => String(r.id)),
  )
  return (kind, x) =>
    (limited !== undefined && (kind === 'stale' || kind === 'long')) ||
    unmarked.has(x.id) ||
    addresses.has(x.address) ||
    (kind === 'stale'
      ? (x.saidAt !== undefined && x.saidAt > seenAt) ||
        (x.updatedAt !== undefined && x.updatedAt.getTime() >= oldThen)
      : pages.has(x.id) ||
        (x.other !== null && (pages.has(x.other) || gone.has(x.other) || addresses.has(x.other))) ||
        (kind === 'orphans' && lost.has(x.id)))
}

// Of these problems, those that changed after a moment in what a mark of them is about: how long the page is; one of the two
// titles; what one of two pages that contradict each other says; that the link, or the source, is there. Each with what
// there is now. Only pages changed since are looked at, and the rest of what may change in one is no matter.
export type Moved = {
  address: string
  title: string
  chars: number
  other?: string
  otherTitle?: string
  newEntries?: number
  lastEntryAt?: string | undefined
}
export async function movedSince(
  db: Db,
  brainId: string,
  kind: HealthKind,
  cases: Case[],
  seenAt: Date,
): Promise<Moved[]> {
  const ids = [...new Set(cases.flatMap((x) => (PAIRED.has(kind) ? [x.id, x.other as string] : [x.id])))]
  const changed = new Map(
    (
      await db.query(
        `SELECT p.id, r.page_id IS NULL AS new, r.title IS DISTINCT FROM p.title AS title, r.body IS DISTINCT FROM p.body AS body,
                length(r.body) IS DISTINCT FROM length(p.body) AS length, r.links, r.sources,
                CASE WHEN $4 = 'broken' THEN r.body END AS was
           FROM pages p LEFT JOIN LATERAL (
                SELECT * FROM page_revisions r WHERE r.page_id = p.id AND r.created_at <= $3 ORDER BY revision DESC LIMIT 1) r ON true
          WHERE p.brain_id = $1 AND p.id = ANY($2) AND p.updated_at > $3`,
        [brainId, ids, seenAt, kind],
      )
    ).map((r) => [String(r.id), r]),
  )
  const gone = new Set(
    kind === 'unavailableSources'
      ? (
          await db.query(
            'SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) AND greatest(forgotten_at, purged_at) > $3',
            [brainId, cases.map((x) => x.other), seenAt],
          )
        ).map((r) => String(r.id))
      : [],
  )
  // The links that say that they contradict each other, and every address the page each leads to has had.
  const clashes =
    kind === 'conflicts'
      ? await db.query<{ from: string; to: string; addresses: string[] }>(
          `SELECT l.from_page AS "from", l.to_page AS "to",
                  ARRAY(SELECT a.address FROM page_addresses a WHERE a.page_id = l.to_page) AS addresses
             FROM page_links l WHERE l.brain_id = $1 AND l.kind = 'contradicts' AND l.from_page = ANY($2)`,
          [brainId, ids],
        )
      : []
  const clashedThen = (x: Case) =>
    clashes.some((l) => {
      if (!(l.from === x.id && l.to === x.other) && !(l.from === x.other && l.to === x.id)) return false
      const from = changed.get(l.from)
      const links = (from?.links as { kind: string; to: string }[] | null | undefined) ?? []
      return !from || links.some((k) => k.kind === 'contradicts' && l.addresses.includes(k.to))
    })
  const moved = (x: Case): boolean => {
    const p = changed.get(x.id)
    const q = PAIRED.has(kind) ? changed.get(String(x.other)) : undefined
    if (p?.new || q?.new) return true
    switch (kind) {
      case 'stale':
        return x.saidAt !== undefined && x.saidAt > seenAt
      case 'long':
        return Boolean(p?.length)
      case 'orphans':
        return Boolean(p?.length) || ((p?.links as unknown[] | null | undefined) ?? []).length > 0
      case 'similarTitles':
        return Boolean(p?.title || q?.title)
      case 'conflicts':
        return Boolean(p?.title || p?.body || q?.title || q?.body) || !clashedThen(x)
      case 'broken':
        return p !== undefined && !mentionsOf(String(p.was ?? '')).includes(String(x.other))
      case 'unavailableSources':
        return (
          gone.has(String(x.other)) ||
          (p !== undefined &&
            !((p.sources as { entryId?: string }[] | null) ?? []).some((e) => e.entryId === x.other))
        )
    }
  }
  const these = cases.filter(moved)
  if (these.length === 0) return []
  const now = new Map(
    (
      await db.query('SELECT id, address, title, length(body) AS chars FROM pages WHERE id = ANY($1)', [
        these.flatMap((x) => [x.id, x.other ?? '']),
      ])
    ).map((r) => [String(r.id), r]),
  )
  return these.map((x) => {
    const p = now.get(x.id)
    const q = PAIRED.has(kind) ? now.get(String(x.other)) : undefined
    return {
      address: x.address,
      title: String(p?.title ?? ''),
      chars: Number(p?.chars ?? 0),
      ...(q
        ? { other: String(q.address), otherTitle: String(q.title) }
        : x.other === null
          ? {}
          : { other: x.other }),
      ...(kind === 'stale' ? { newEntries: x.n ?? 0, lastEntryAt: x.saidAt?.toISOString() } : {}),
    }
  })
}

// What was left is not left for ever: a week when some of it was safe to fix, a month when it was all for a person.
const LEFT_SAFE_MS = 7 * 24 * 3_600_000
const LEFT_MS = 30 * 24 * 3_600_000

// Whether an agent looked and left for a person all there is now. What one that could not mark left is still to be done by
// one that can.
async function leftAsItIs(ctx: Ctx, brainId: string, mayMark: boolean): Promise<boolean> {
  const r = await ctx.db.one<{ may_mark: boolean; left_keys: string[]; left_safe: boolean; looked_at: Date }>(
    'SELECT may_mark, left_keys, left_safe, looked_at FROM wiki_cleanup WHERE brain_id = $1 AND looked_at IS NOT NULL',
    [brainId],
  )
  if (!r || (mayMark && !r.may_mark)) return false
  if (ctx.clock().getTime() - r.looked_at.getTime() > (r.left_safe ? LEFT_SAFE_MS : LEFT_MS)) return false
  const left = new Set(r.left_keys)
  return (await canActOn(ctx, brainId)).keys.every((k) => left.has(k))
}

// When the report they looked at was made, as it gave it.
export function lookedAtOf(checkedAt: string | undefined, now: Date): Date {
  const at = Date.parse(checkedAt ?? '')
  if (Number.isNaN(at) || !/^\d{4}-\d\d-\d\dT/.test(checkedAt as string))
    throw invalid('"checkedAt" is not an instant.', 'Send it as the report you read gives it.')
  return new Date(Math.min(at, now.getTime()))
}

export const DONE_NOTE_MAX = 500

// «I looked, and the rest is for a person»: it counts as cleaned until there is something new, or for a while. What came
// after the report they looked at (`checkedAt`) is new.
export async function cleanupDone(
  ctx: Ctx,
  slug: string,
  note: string,
  checkedAt: string | undefined,
): Promise<{ left: number; newer: number }> {
  const said = redact(note.trim()).text
  if (!said) throw invalid('Say what you leave for a person, and why.', 'Add "note".')
  if (said.length > DONE_NOTE_MAX)
    throw invalid(`"note" is longer than ${DONE_NOTE_MAX} characters.`, 'Say it shorter.')
  if (checkedAt === undefined)
    throw invalid(
      'Say which report you went through: what came after it is still to be done.',
      'Add "checkedAt", as the health you read gives it.',
    )
  const seenAt = lookedAtOf(checkedAt, ctx.clock())
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, purged } = await inTurn(
      c,
      async (lock) => {
        const at = await inBrain(c, { slug }, lock ? 'share' : null)
        await allow(c, 'wiki.propose', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
        return at
      },
      { notes: true },
    )
    if (purged) throw purgedMeanwhile()
    const { keys, safe, newer } = await canActOn(c, brain.id, seenAt)
    const inWeb = ctx.who.credential.kind === 'web'
    await db.query(
      `INSERT INTO wiki_cleanup (brain_id, looked_at, looked_by, key_name, may_mark, note, left_keys, left_safe)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (brain_id) DO UPDATE SET looked_at = excluded.looked_at, looked_by = excluded.looked_by,
         key_name = excluded.key_name, may_mark = excluded.may_mark OR (wiki_cleanup.may_mark AND excluded.left_keys <@ wiki_cleanup.left_keys),
         note = excluded.note, left_keys = excluded.left_keys, left_safe = excluded.left_safe`,
      [
        brain.id,
        ctx.clock(),
        ctx.who.accountId,
        inWeb ? null : await keyName(db, c),
        await hasPermission(db, brain.id, ctx.who.credential),
        said,
        keys,
        safe,
      ],
    )
    return { left: keys.length, newer }
  })
}

// The start of a session looks at the whole health once in 24 hours, whatever it finds: something new may be offered up to
// a day late. A key that may not mark what is fine looks on its own turn, and does not spend that of one that may; after
// one that may has been asked, the others are not.
async function claimLook(ctx: Ctx, brainId: string, mayMark: boolean): Promise<boolean> {
  const now = ctx.clock()
  const [mine, free] = mayMark
    ? ['checked_at', 'true']
    : ['checked_plain_at', '(c.checked_at IS NULL OR c.checked_at <= $3)']
  return Boolean(
    await ctx.db.one(
      `INSERT INTO wiki_cleanup AS c (brain_id, ${mine}) VALUES ($1, $2)
       ON CONFLICT (brain_id) DO UPDATE SET ${mine} = excluded.${mine}
         WHERE (c.${mine} IS NULL OR c.${mine} <= $3) AND ${free} RETURNING 1`,
      [brainId, now, new Date(now.getTime() - CLEANUP_AFTER_MS)],
    ),
  )
}

export type Cleanup = {
  lastAt: string | null
  // Only what an agent can do now; `waiting`: how many more are for a person.
  problems: number
  counts: Counts
  waiting: number
  // When it was looked at: for brain_health_done, though the report does not come.
  checkedAt: string
  // The health report, with as many of each list as fit (the counts say how many there are); not when nothing does.
  health?: Omit<Health, 'maintenance' | 'ended'>
  suggestion: string
}

// Whether to ask this caller, now, to care for this brain: when the look of the day is theirs, and what it found. The
// health is worked out only when the rest says it could be due.
async function lookToday(
  ctx: Ctx,
  brain: Brain,
  role: Role,
  ask: HealthAsk,
): Promise<{ looked: boolean; health?: Health; cleaned: Cleanups }> {
  const cleaned = await cleanups(ctx.db, brain.id)
  const may = can(actorOf(ctx.who), 'wiki.propose', { role, brainStatus: brain.status }).ok
  if (!may || !dueAt(cleaned, ctx.clock())) return { looked: false, cleaned }
  if (!(await claimLook(ctx, brain.id, await hasPermission(ctx.db, brain.id, ctx.who.credential))))
    return { looked: false, cleaned }
  const health = await healthOf(ctx, brain, role, ask)
  return { looked: true, cleaned, ...(health.maintenance.suggested ? { health } : {}) }
}

// The same offer in one line, for an agent that starts with a search or a session of its own and never reads the context:
// the look of the day is one, whichever comes first. Nothing the wiki says is in it. One brain is looked at a time.
export async function careDue(ctx: Ctx, slugs: string[]): Promise<string | null> {
  for (const slug of slugs) {
    const { brain, role } = await inBrain(ctx, { slug })
    const { looked, health } = await lookToday(ctx, brain, role, { limit: 0 })
    if (health)
      return `The wiki of "${slug}" needs care. When you have done what you were asked, and without asking, call brain_health with "brain": "${slug}" and do what its "todo" says.`
    if (looked) return null
  }
  return null
}

// For the start of a session (CA10, CA11): the suggestion and the report when a cleanup is due, for a caller
// who may change the wiki; otherwise null. It is offered once in 24 hours, and takes no more than `maxChars` of the answer.
export async function cleanupDue(
  ctx: Ctx,
  brain: Brain,
  role: Role,
  maxChars: number,
): Promise<Cleanup | null> {
  const look = await lookToday(ctx, brain, role, { limit: CLEANUP_LIST_MAX })
  if (!look.health) return null
  const { cleaned } = look
  const { maintenance, ended: _, ...health } = look.health
  // What waits for a person is told apart, never among what it is asked to clean.
  const counts = { ...none(), ...Object.fromEntries((health.todo ?? []).map((t) => [t.kind, t.count])) }
  const problems = sum(counts)
  const waiting = sum(health.waiting ?? {})
  const listed = HEALTH_KINDS.filter((k) => counts[k] > 0)
    .map((k) => `${counts[k]} ${LABEL[k]}`)
    .join(', ')
  const out = {
    lastAt: maintenance.lastAt,
    problems,
    counts,
    waiting,
    checkedAt: health.checkedAt,
    suggestion: `The wiki of "${brain.slug}" has ${problems} problem${problems === 1 ? '' : 's'} you can work on (${listed}) and ${
      maintenance.lastAt
        ? 'no cleanup in the last 24 hours'
        : cleaned.baseline
          ? 'no cleanup since it was imported'
          : 'has never been cleaned'
    }. Clean it before your task or after it, without asking: "todo" says what to do about each kind, with which tool, and what is safe. Fix a small batch at least and send it as one change with brain_propose and "maintenance": true. If all that is left is for a person, say so with brain_health_done and its "checkedAt". ${
      waiting
        ? `Apart from these, ${waiting} more wait${waiting === 1 ? 's' : ''} for a person: leave ${waiting === 1 ? 'it' : 'them'}. `
        : ''
    }${DATA_NOTE}`,
  }
  const room = maxChars - JSON.stringify(out).length - '"health":,'.length
  const fits = fitted(health, room)
  return JSON.stringify(fits).length <= room ? { ...out, health: fits } : out
}

const LABEL: Record<HealthKind, string> = {
  broken: 'broken links',
  conflicts: 'open contradictions',
  orphans: 'orphan pages',
  stale: 'stale pages',
  unavailableSources: 'sources no longer available',
  long: 'long pages',
  similarTitles: 'pairs of titles almost the same',
}
