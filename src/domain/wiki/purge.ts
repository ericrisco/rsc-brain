// Purging wiki text that cannot stay (spec B2 «Historia», CA25): a page revision or a whole proposal,
// by the administration, in the web, joined to the brain (pack rule 3). The text goes from every copy
// (the revision, the page and its search index if it was current, the operation that wrote it, the log
// and activity labels); the mark of who, when and why stays. Backups keep it until they rotate.

import { AppError, conflict, invalid, notFound } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Db, Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { asAdmin } from '../admin-turn.ts'
import { audit } from '../audit.ts'
import { allow, type Ctx } from '../context.ts'
import { emptyNotes, joinAsAdmin, scrubEntry, scrubUse } from '../curation.ts'
import { emit } from '../events.ts'
import { lockMeaning } from '../meaning.ts'
import type { Text } from '../quotes.ts'
import { changesOfProposal, logOfProposal } from './chain.ts'
import { taughtBy } from './changes.ts'
import { KEPT, withoutStarts } from './cuts.ts'
import { mentionsOf, type Source } from './model.ts'
import { pageNotFound } from './pages.ts'
import { pastAddresses, scrubPast } from './purge-past.ts'
import { webOnly } from './review.ts'
import { purgeTurn } from './turn.ts'

// What is always left when a word is in an address that stays.
const LONGER = 'Or name longer words, that are in no address: those are purged from the texts.'
const BACKUPS = 'Backups taken before this purge still hold the text until they rotate out.'

function reasonOf(raw: string): string {
  const why = redact(raw.trim()).text
  if (!why || why.length > 500)
    throw invalid('Write why it is purged, in 1 to 500 characters.', 'Add the reason.')
  return why
}

// The operation that wrote a revision keeps only what it was, not what it said.
async function scrubOp(db: Db, proposalId: unknown, index: unknown): Promise<void> {
  if (proposalId == null || index == null) return
  await db.query(
    `UPDATE proposal_ops SET op = jsonb_build_object('op', op -> 'op', 'address', op -> 'address', 'purged', true)
      WHERE proposal_id = $1 AND idx = $2`,
    [proposalId, index],
  )
}

// The fields a revision holds text in. URL sources (their address and title) count as one field;
// sources that are journal entries are ids, not text, and stay.
// Where wiki text of a brain lives, for the scrub: each table with its text, text-array and JSON columns.
// Where text of a brain's wiki lives, for the scrub: each table, its free-text columns with their
// stored limit, its text-array columns, and its JSON columns (only their free-text keys are touched).
type Target = {
  table: string
  scope: string
  // What its rows are read in the order of, some at a time: a unique index, or the next ones are found by reading again
  // all that is left. Without it, their place in the table.
  key: string[]
  text: Record<string, number | null>
  arrays: string[]
  json: string[]
}
const TARGETS: Target[] = [
  {
    table: 'pages',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { title: 900, summary: 400, body: 120_000, agent_reviewed_reason: 2600 },
    arrays: ['tags'],
    json: [],
  },
  {
    table: 'page_revisions',
    scope: 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)',
    key: ['page_id', 'revision'],
    text: { title: null, summary: null, body: null, note: null, purged_reason: null, reason: 5200 },
    arrays: ['tags'],
    json: ['sources'],
  },
  {
    table: 'page_sources',
    scope: 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)',
    key: [],
    text: { url: 2000, title: 300 },
    arrays: [],
    json: [],
  },
  {
    table: 'proposals',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { title: 260, reason: 2600, comment: null, agent: null, last_error: null, purged_reason: null },
    arrays: [],
    json: [],
  },
  {
    table: 'proposal_ops',
    scope: 'proposal_id IN (SELECT id FROM proposals WHERE brain_id = $1)',
    key: ['proposal_id', 'idx'],
    text: {},
    arrays: [],
    json: ['op'],
  },
  {
    table: 'wiki_log',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { summary: 500, reason: 5200 },
    arrays: [],
    json: [],
  },
  // The comment of an undo (spec learning-memory A2; plan §8.3 H4), and why an agent kept the change.
  {
    table: 'wiki_changes',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { comment: 5200, agent_reviewed_reason: 2600 },
    arrays: [],
    json: [],
  },
  // Why a problem of the health is fine as it is (spec rsc-brain-health-for-agents).
  {
    table: 'wiki_health_ok',
    scope: 'brain_id = $1',
    key: [],
    text: { reason: 650 },
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_health_ended',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { reason: 650 },
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_health_undone',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { comment: 5200 },
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_cleanup',
    scope: 'brain_id = $1',
    key: ['brain_id'],
    text: { note: 1000 },
    arrays: [],
    json: [],
  },
  // With which words a person allowed a cleanup.
  {
    table: 'cleanup_permits',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { words: 650 },
    arrays: [],
    json: [],
  },
  // What a Sleep left for a person.
  { table: 'sleeps', scope: 'brain_id = $1', key: ['id'], text: { left_note: 2600 }, arrays: [], json: [] },
  {
    table: 'wiki_debates',
    scope: 'brain_id = $1',
    key: ['page_a', 'page_b'],
    text: { reason: 650 },
    arrays: [],
    json: [],
  },
  // Of a mark that a cleanup took off, for when it comes back.
  {
    table: 'cleanup_marks',
    scope: 'brain_id = $1',
    key: ['change_id', 'gone', 'page_a', 'page_b'],
    text: { reason: 650 },
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_settings',
    scope: 'brain_id = $1',
    key: ['brain_id'],
    text: { guide: 20_000, map_intro: 4000, usage_note: 2000 },
    arrays: [],
    json: [],
  },
  {
    table: 'events',
    scope: 'brain_id = $1',
    key: ['id'],
    text: { label: null, query: null },
    arrays: [],
    json: [],
  },
  { table: 'trail', scope: 'brain_id = $1', key: ['id'], text: { query: null }, arrays: [], json: [] },
]
// The columns that the scrub goes through, as «table.column» (test/privacy/purge-columns.test.ts).
export const SCRUBBED: readonly string[] = [
  ...TARGETS.flatMap((t) => [...Object.keys(t.text), ...t.arrays, ...t.json].map((c) => `${t.table}.${c}`)),
  'evidence.note',
]
const MARK = '[purged]'
// Inside JSON (operations, revision sources) only these keys hold free text; the rest (op, address,
// type, kind, to, from, entryId…) is structure and is never touched.
const FREE = new Set(['title', 'summary', 'body', 'reason', 'tags', 'url', 'sources'])

// Longest first, so a shorter text cannot cut a longer one that contains it. Matching is on NFC text.
const pattern = (texts: string[]) =>
  new RegExp(
    [...texts]
      .sort((a, b) => b.length - a.length)
      .map((t) => t.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'giu',
  )

type Hits = Map<string, number>
// Each match goes to the text it is: tested with that text's own pattern, the way the scrub matched it.
const count = (hits: Hits, found: RegExpMatchArray | null, needles: string[]) => {
  for (const m of found ?? []) {
    const k = needles.find((n) => new RegExp(`^${pattern([n]).source}$`, 'iu').test(m)) ?? m
    hits.set(k, (hits.get(k) ?? 0) + 1)
  }
}

// Keys that hold addresses: text inside one cannot be scrubbed (links rely on it). The other
// structural keys (op, type, kind, entryId) hold a fixed vocabulary or ids, never someone's text.
const ADDRESSES = new Set(['address', 'to', 'from', 'supersededBy'])

// The first address, anywhere inside a value, that holds a purged text.
function inStructure(v: unknown, re: RegExp, isAddress = false): string | null {
  if (typeof v === 'string')
    return isAddress && new RegExp(re.source, 'iu').test(v.normalize('NFC')) ? v : null
  if (Array.isArray(v)) {
    for (const x of v) {
      const hit = inStructure(x, re, isAddress)
      if (hit) return hit
    }
    return null
  }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const hit = inStructure(x, re, ADDRESSES.has(k))
      if (hit) return hit
    }
  }
  return null
}

// Every free-text string inside a value, replaced where it holds a purged text (NFC-normalized).
function scrubbed(v: unknown, re: RegExp, hits: Hits, needles: string[], free = true): unknown {
  if (typeof v === 'string') {
    if (!free) return v
    const n = v.normalize('NFC')
    const found = n.match(re)
    if (!found) return v
    count(hits, found, needles)
    return n.replace(re, MARK)
  }
  if (Array.isArray(v)) return v.map((x) => scrubbed(x, re, hits, needles, free))
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, scrubbed(x, re, hits, needles, FREE.has(k))]),
    )
  }
  return v
}

// Scrubs (or only counts, when `dry`) every copy of the purged texts in a brain's wiki, in batches.
async function scrubWiki(
  db: Db,
  brainId: string,
  re: RegExp,
  needles: string[],
  dry: boolean,
  // The pages whose text, or that of a revision, had something to go: they are added to it.
  cut: Set<string> = new Set(),
): Promise<Hits> {
  const total: Hits = new Map()
  // A vector of meaning is computed from the text: the brain's vectors go and are computed again from
  // what is left (spec B3).
  if (!dry) {
    await lockMeaning(db, brainId)
    await db.query('DELETE FROM meaning_vectors WHERE brain_id = $1', [brainId])
  }
  for (const t of TARGETS) {
    const cols = [...Object.keys(t.text), ...t.arrays, ...t.json]
    const by = t.key.length ? t.key : ['ctid']
    // What belongs to a page or a proposal goes on from the one it was at: those before it are not looked at again.
    const further = t.key.length ? t.scope.replace('brain_id = $1)', 'brain_id = $1 AND id >= $2)') : t.scope
    let after: unknown[] = []
    for (;;) {
      const next = after.length
        ? `AND (${by.join(', ')}) > (${by.map((_, i) => `$${i + 2}`).join(', ')})`
        : ''
      const rows = await db.query(
        `SELECT ctid::text AS _at, ${by.map((k, i) => `${k}::text AS _key${i}`).join(', ')}, ${cols.join(', ')}${t.table === 'page_sources' ? ', page_id' : ''}
           FROM ${t.table} WHERE ${after.length ? further : t.scope} ${next} ORDER BY ${by.join(', ')} LIMIT 500`,
        [brainId, ...after],
      )
      if (rows.length === 0) break
      after = by.map((_, i) => rows.at(-1)?.[`_key${i}`])
      for (const r of rows) {
        const sets: string[] = []
        const values: unknown[] = []
        for (const c of cols) {
          const hits: Hits = new Map()
          let out = t.json.includes(c)
            ? scrubbed(r[c], re, hits, needles, false)
            : scrubbed(r[c], re, hits, needles)
          if (hits.size === 0) continue
          for (const [k, n] of hits) total.set(k, (total.get(k) ?? 0) + n)
          // What is stored must still fit the column.
          const limit = t.text[c]
          if (typeof out === 'string' && typeof limit === 'number' && out.length > limit)
            out = out.slice(0, limit)
          // The first column of the key of both is the page.
          if (c === 'body') cut.add(String(r._key0))
          values.push(t.json.includes(c) ? JSON.stringify(out) : out)
          sets.push(`${c} = $${values.length + 1}`)
        }
        if (dry || sets.length === 0) continue
        if (t.table === 'page_sources' && cols.includes('url')) {
          const i = sets.findIndex((x) => x.startsWith('url = '))
          const url = i === -1 ? null : values[i]
          // Two sources that become the same address are one source.
          if (
            url !== null &&
            (await db.one('SELECT 1 FROM page_sources WHERE page_id = $1 AND url = $2', [r.page_id, url]))
          ) {
            await db.query('DELETE FROM page_sources WHERE ctid = $1::tid', [r._at])
            continue
          }
        }
        await db.query(`UPDATE ${t.table} SET ${sets.join(', ')} WHERE ctid = $1::tid`, [r._at, ...values])
      }
      if (rows.length < 500) break
    }
  }
  // A misleading note can quote the page it is about (spec learning-memory C2): one that holds the text is emptied,
  // not edited, with the register opened for that statement only.
  const emptied: unknown[] = []
  for (const r of await db.query<{ id: string; note: string }>(
    "SELECT id, note FROM evidence WHERE brain_id = $1 AND note IS NOT NULL AND note <> ''",
    [brainId],
  )) {
    const found = r.note.normalize('NFC').match(re)
    if (!found) continue
    count(total, found, needles)
    emptied.push(r.id)
  }
  if (!dry && emptied.length > 0) {
    await db.query("SET LOCAL rsc.purge = 'on'")
    await db.query("UPDATE evidence SET note = '' WHERE id = ANY($1::bigint[])", [emptied])
    await db.query("SET LOCAL rsc.purge = 'off'")
  }
  return total
}

// These revisions, and with each one, every other that puts it back (an undo, a revert, an earlier purge: `restores`) or
// that says the same words, if what must go (`re`) is in them, found as the scrub finds it. If it is not, it was somewhere
// else (a tag, a source, a reason), and the words are good text nobody asked to lose: without what put them back, the page
// would say again what somebody had taken off it.
// One purged before has no words left to look in. What puts it back tells by its own: it holds what must go, or the
// mark an earlier purge left in its place (one purged too has it as its title).
// A page has as many revisions as an import brought: each one, and each group that says the same, is gone through once.
function goneWith(rows: Map<number, Row>, wanted: Iterable<number>, re: RegExp): Set<number> {
  const words = (r: Row) => JSON.stringify([r.title, r.summary, r.body])
  const one = new RegExp(re.source, 'iu')
  const holds = (r: Row) => [r.title, r.summary, r.body].some((x) => one.test(String(x).normalize('NFC')))
  const same = new Map<string, number[]>()
  const back = new Map<number, number[]>()
  const add = <K>(to: Map<K, number[]>, key: K, n: number) => {
    const all = to.get(key)
    if (all) all.push(n)
    else to.set(key, [n])
  }
  for (const [n, r] of rows) {
    if (!r.purged_at) add(same, words(r), n)
    if (r.restores != null) add(back, Number(r.restores), n)
  }
  const gone = new Set(wanted)
  // A set gives what is added to it while it is walked.
  for (const n of gone) {
    const r = rows.get(n) as Row
    const held = !r.purged_at && holds(r)
    for (const x of back.get(n) ?? []) {
      const b = rows.get(x) as Row
      if (held || (r.purged_at && (holds(b) || words(b).includes(MARK)))) gone.add(x)
    }
    if (!held) continue
    const key = words(r)
    for (const x of same.get(key) ?? []) gone.add(x)
    same.delete(key)
  }
  return gone
}

// The proposals that wrote these revisions of a page, and those that proposed for it words with what must go (`re`).
async function proposalsOf(db: Db, brainId: string, page: Row, gone: Row[], re: RegExp): Promise<string[]> {
  const one = new RegExp(re.source, 'iu')
  const holds = (v: unknown, free: boolean): boolean => {
    if (typeof v === 'string') return free && one.test(v.normalize('NFC'))
    if (Array.isArray(v)) return v.some((x) => holds(x, free))
    return v !== null && typeof v === 'object' && Object.entries(v).some(([k, x]) => holds(x, FREE.has(k)))
  }
  const out = new Set(gone.flatMap((r) => (r.proposal_id == null ? [] : [String(r.proposal_id)])))
  for (const o of await db.query(
    `SELECT o.proposal_id, o.op FROM proposal_ops o JOIN proposals p ON p.id = o.proposal_id
      WHERE p.brain_id = $1 AND o.op ->> 'address' IN (SELECT address FROM page_addresses WHERE page_id = $2)`,
    [brainId, page.id],
  ))
    if (holds(o.op, false)) out.add(String(o.proposal_id))
  return [...out]
}

// The names of those proposals, and the lines of the log and the labels of the activity of them and of the page. They are
// found by what they are of, never by their words.
type Named = { table: string; column: string; most?: number; ids: unknown[] } // `most`: what the column holds
async function namesOf(db: Db, brainId: string, page: Row, proposals: string[]): Promise<Named[]> {
  const lines = new Set<string>()
  for (const id of proposals)
    for (const l of await logOfProposal(db, id, await changesOfProposal(db, id))) lines.add(l)
  for (const l of await db.query(
    `SELECT id FROM wiki_log WHERE brain_id = $1 AND at >= $3
        AND pages && ARRAY(SELECT address FROM page_addresses WHERE page_id = $2)
     UNION SELECT unnest(ARRAY[c.log_id, c.undo_log_id]) FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id
      WHERE x.page_id = $2`,
    [brainId, page.id, page.created_at],
  ))
    if (l.id !== null) lines.add(String(l.id))
  // The labels of all these, and of the correction an undo of them left in the journal (it is called as the change was).
  // One that does not say what it is of (what a key wrote directly, and anything before v0.10) is told by its line of
  // the log, whose words it has: the same account, about the same minute. That of an agent that kept such a change, by the
  // change, in the same way. When it could be of another line as well, it is left: what is taken cannot come back.
  const labels = await db.query(
    `WITH said AS (
       SELECT l.actor_id AS who, left(l.summary, 200) AS label, date_trunc('minute', l.at, 'UTC') + m * interval '1 minute' AS minute,
              bool_and(l.id = ANY($3)) AS its
         FROM wiki_log l CROSS JOIN generate_series(-1, 1) m WHERE l.brain_id = $1 GROUP BY 1, 2, 3),
     keeps AS (
       SELECT c.agent_reviewed_by AS who, c.agent_reviewed_at AS at, l.summary, l.id = ANY($3) AS its
         FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.brain_id = $1 AND c.agent_reviewed_by IS NOT NULL),
     kept AS (
       SELECT id, account_id, at, regexp_replace(label, $4, '') AS name FROM events
        WHERE brain_id = $1 AND kind = 'wiki.changed' AND target_id IS NULL AND label ~ $4)
     SELECT id FROM events WHERE brain_id = $1 AND target_id = ANY($2)
     UNION SELECT e.id FROM wiki_log l JOIN events e ON e.target_id = l.proposal_id AND e.kind = 'wiki.changed'
      WHERE l.id = ANY($3) AND e.brain_id = $1
     UNION SELECT e.id FROM wiki_changes c JOIN events e ON e.target_id = c.correction_id
      WHERE c.brain_id = $1 AND c.log_id = ANY($3) AND e.brain_id = $1
     UNION SELECT e.id FROM events e JOIN said s ON s.who = e.account_id AND s.label = e.label
        AND s.minute = date_trunc('minute', e.at, 'UTC')
      WHERE e.brain_id = $1 AND e.kind = 'wiki.changed' AND e.target_id IS NULL GROUP BY e.id HAVING bool_and(s.its)
     UNION SELECT e.id FROM kept e JOIN keeps c ON c.who = e.account_id AND starts_with(c.summary, e.name)
        AND c.at BETWEEN e.at - interval '1 minute' AND e.at + interval '1 minute' GROUP BY e.id HAVING bool_and(c.its)`,
    [brainId, [...proposals, String(page.id)], [...lines], KEPT],
  )
  return [
    { table: 'proposals', column: 'title', most: 260, ids: proposals },
    { table: 'wiki_log', column: 'summary', most: 500, ids: [...lines] },
    { table: 'events', column: 'label', ids: labels.map((e) => e.id) },
  ]
}

// Takes the starts of what must go out of those names, and says how many had one.
async function scrubNames(db: Db, names: Named[], texts: string[]): Promise<number> {
  let n = 0
  for (const { table, column, most, ids } of names)
    for (const r of await db.query(`SELECT id, ${column} AS said FROM ${table} WHERE id = ANY($1)`, [ids])) {
      if (r.said == null) continue
      const is = withoutStarts(String(r.said), texts, MARK)
      if (is === r.said) continue
      n += 1
      await db.query(`UPDATE ${table} SET ${column} = $2 WHERE id = $1`, [r.id, is.slice(0, most)])
    }
  return n
}

// Purging wiki text (spec B2 «Historia», CA25). The administration names the revisions that cannot
// stay and the exact text that must go (a name, an id number): the revisions are emptied, the page
// goes back to the last revision left if its current one was purged, and the text is replaced by a
// mark, any case, wherever the brain's wiki holds it (pages, every revision, sources, proposals,
// the log, the activity), copies made by merges included. Before it commits, it checks that no copy
// is left; if one were, nothing is done.
export async function purgePageRevisions(
  ctx: Ctx,
  slug: string,
  target: { address: string; pageId?: string },
  purge: number[],
  texts: string[],
  reason: string,
): Promise<{
  address: string
  revisions: number[]
  scrubbed: Record<string, number>
  proposalIds: string[]
  joined: boolean
  backupsNote: string
}> {
  webOnly(ctx)
  await allow(ctx, 'entry.purge', {})
  const wanted = [...new Set(purge)].sort((a, b) => a - b)
  if (wanted.length === 0 || wanted.length > 1000)
    throw invalid('Name 1 to 1 000 revisions to purge.', 'Send "revisions".')
  const needles = [...new Set(texts.map((t) => t.trim()))]
  if (
    needles.length === 0 ||
    needles.length > 20 ||
    needles.some(
      (t) =>
        t.length < 3 || t.length > 500 || !t.isWellFormed() || MARK.toLowerCase().includes(t.toLowerCase()),
    )
  ) {
    throw invalid(
      'Name the text that must go, in "text": 1 to 20 pieces of 3 to 500 characters.',
      'Copy the exact words that cannot stay (a name, an id number), as they appear.',
    )
  }
  const re = pattern(needles)
  // The reason is stored and shown in the history: the text it names cannot ride along in it.
  const why = reasonOf(reason).normalize('NFC').replace(re, MARK)
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const c = { ...ctx, db }
    const brain = await db.one('SELECT id FROM brains WHERE slug = $1', [slug])
    if (!brain) throw notFound('brain')
    const brainId = String(brain.id)
    // Every correction and every comment written before this purge is refused from here on (it counts in the brain).
    await purgeTurn(db, brainId)
    // By the page's own address (a merged page keeps its last one), never through a redirect, which
    // would purge the page it was merged into. Two pages with that address: say which, by id.
    const pages = await db.query(
      `SELECT * FROM pages WHERE brain_id = $1 AND address = $2 ${target.pageId ? 'AND id = $3' : ''} FOR UPDATE`,
      target.pageId ? [brainId, target.address, target.pageId] : [brainId, target.address],
    )
    if (pages.length === 0) throw pageNotFound(target.address)
    if (pages.length > 1) {
      const err = invalid(
        `Several pages have had the address "${target.address}".`,
        'Send "pageId" too: one of those listed in "problems".',
      )
      err.problems = pages.map((p) => ({ pageId: p.id, status: p.status }))
      throw err
    }
    const page = pages[0] as Row
    const revs = await db.query(
      'SELECT * FROM page_revisions WHERE page_id = $1 ORDER BY revision FOR UPDATE',
      [page.id],
    )
    const rows = new Map(revs.map((r) => [Number(r.revision), r]))
    const missing = wanted.filter((n) => !rows.has(n))
    if (missing.length > 0) {
      throw new AppError(
        404,
        'revision_not_found',
        `Page "${page.address}" has no revision ${missing.join(', ')}.`,
        'See its history.',
      )
    }
    // Addresses are identifiers that links rely on; text inside one is moved away first, by hand.
    const inAddress = await db.query(
      'SELECT address FROM page_addresses WHERE brain_id = $1 UNION SELECT to_address FROM page_links WHERE brain_id = $1 AND to_address IS NOT NULL',
      [brainId],
    )
    const hit = inAddress.find((r) => pattern(needles).test(String(r.address)))
    if (hit) {
      throw conflict(
        'text_in_address',
        `The text is part of the address "${hit.address}". Nothing was purged.`,
        `If a text mentions it, take the mention off first. If a page has it, undo what gave it that address: moving the page is not enough, for the old address still leads to it. ${LONGER}`,
      )
    }
    // Nor in the addresses and link targets proposals and revisions name (a pending "create" at it).
    for (const r of await db.query(
      `SELECT o.proposal_id AS id, o.op AS v FROM proposal_ops o JOIN proposals p ON p.id = o.proposal_id WHERE p.brain_id = $1
       UNION ALL SELECT r.page_id, r.links FROM page_revisions r JOIN pages g ON g.id = r.page_id WHERE g.brain_id = $1`,
      [brainId],
    )) {
      const where = inStructure(r.v, re)
      if (where) {
        const proposal = String(r.id).startsWith('prp_')
        const at = proposal ? null : await db.one('SELECT address FROM pages WHERE id = $1', [r.id])
        throw conflict(
          'text_in_address',
          `The text is part of the address "${where}" in ${proposal ? `proposal ${r.id}` : `the history of the page "${at?.address}"`}. Nothing was purged.`,
          proposal
            ? `An address that a proposal names stays in it, also once it is withdrawn or purged. ${LONGER}`
            : `Purge first the revisions of that page that link to it, by other words of them. ${LONGER}`,
        )
      }
    }
    const joined = await joinAsAdmin(c, brainId, 'joined to purge a wiki revision')
    const gone = goneWith(rows, wanted, re)
    const wrote = [...gone].map((n) => rows.get(n) as Row)
    const names = await namesOf(db, brainId, page, await proposalsOf(db, brainId, page, wrote, re))
    // Before the whole texts go: where a piece of one stood tells the start of the next.
    await scrubNames(db, names, needles)
    const cut = new Set<string>()
    const found = await scrubWiki(db, brainId, re, needles, false, cut)
    // A mark is longer than some words: what no longer fits may have been cut in another place.
    for (let again = 0; again < 5 && (await scrubNames(db, names, needles)) > 0; ) again += 1
    // The addresses that nothing leads to any more.
    const past = await scrubPast(db, brainId, re, needles, [...cut])
    // What only an address of a Sleep holds was found there.
    for (const n of needles)
      if (!found.has(n)) {
        const its = past.ofSleep.filter((a) => new RegExp(pattern([n]).source, 'iu').test(a))
        if (its.length > 0) found.set(n, its.length)
      }
    const address = past.now.get(String(page.address)) ?? String(page.address)
    // A named text found nowhere was mistyped (or written another way): say so instead of a false success.
    // (A text inside a longer one that was found went with it.)
    const low = (x: string) => x.normalize('NFC').toLowerCase()
    const absent = needles.filter(
      (n) => !found.has(n) && ![...found.keys()].some((f) => f !== n && low(f).includes(low(n))),
    )
    if (absent.length > 0) {
      const err = conflict(
        'text_not_found',
        `The text ${absent.map((a) => `"${a}"`).join(', ')} is not in this brain's wiki. Nothing was purged.`,
        'Copy it exactly as it appears in the page (letters, accents, spaces).',
      )
      throw err
    }
    const now = ctx.clock()
    const proposalIds = new Set<string>()
    const named = new Set(wanted)
    const purged = [...rows.keys()].filter((n) => gone.has(n) && (!rows.get(n)?.purged_at || named.has(n)))
    // The revision whose words the page shows: the last one, or, if that was purged before, the one it fell back to.
    const latest = revs.at(-1) as Row
    const shown = latest.purged_at ? latest.restores : latest.revision
    for (const n of purged) {
      const r = rows.get(n) as Row
      if (r.purged_at) continue
      await db.query(
        `UPDATE page_revisions SET title = '[purged]', summary = '', body = '', tags = '{}', sources = '[]', links = '[]',
                note = NULL, reason = NULL, purged_by = $3, purged_at = $4, purged_reason = $5
          WHERE page_id = $1 AND revision = $2`,
        [page.id, n, ctx.who.accountId, now, why],
      )
      // An undo numbers the part it undid, not an operation, and its words come from an earlier revision.
      if (r.kind !== 'undo') await scrubOp(db, r.proposal_id, r.op_index)
      if (r.proposal_id != null) proposalIds.add(String(r.proposal_id))
    }
    // The page shows words of a purged revision: it goes back to the last revision left.
    if (shown != null && gone.has(Number(shown))) {
      const left = (
        await db.query(
          'SELECT * FROM page_revisions WHERE page_id = $1 AND purged_at IS NULL ORDER BY revision DESC LIMIT 1',
          [page.id],
        )
      )[0]
      if (left) {
        await db.query(
          'UPDATE pages SET type = $2, title = $3, summary = $4, body = $5, tags = $6, updated_at = $7 WHERE id = $1',
          // The scrub may have made them longer; what goes back on the page must fit its columns.
          [
            page.id,
            left.type,
            String(left.title).slice(0, 900),
            String(left.summary).slice(0, 400),
            String(left.body).slice(0, 120_000),
            left.tags,
            now,
          ],
        )
        await db.query('DELETE FROM page_sources WHERE page_id = $1 AND url IS NOT NULL', [page.id])
        for (const x of (left.sources as Source[]) ?? []) {
          if ('url' in x) {
            await db.query(
              'INSERT INTO page_sources (page_id, url, title) VALUES ($1, $2, $3) ON CONFLICT (page_id, url) WHERE url IS NOT NULL DO NOTHING',
              [page.id, x.url.slice(0, 2000), x.title?.slice(0, 300) ?? null],
            )
          }
        }
      } else {
        await db.query(
          `UPDATE pages SET title = '[purged]', summary = '', body = '', tags = '{}', status = 'retired', updated_at = $2 WHERE id = $1`,
          [page.id, now],
        )
        await db.query('DELETE FROM page_sources WHERE page_id = $1 AND url IS NOT NULL', [page.id])
        // Nothing of the page is left, nor of what was made of it (spec learning-memory C2, CA-C17).
        await scrubUse(db, 'page', String(page.id))
      }
      // As with an undo, the words on the page are those of that revision: a key of its account does not keep them, and
      // purging it later takes them off.
      await db.query('UPDATE page_revisions SET restores = $3 WHERE page_id = $1 AND revision = $2', [
        page.id,
        latest.revision,
        left?.revision ?? null,
      ])
    }
    // Mentions follow the body as it now stands: here, that of an earlier revision may be back (the others, in scrubPast).
    const body = String(
      (await db.one('SELECT body, address FROM pages WHERE id = $1', [page.id]))?.body ?? '',
    )
    await db.query("DELETE FROM page_links WHERE from_page = $1 AND kind = 'mentions'", [page.id])
    for (const a of mentionsOf(body)) {
      if (a === address) continue
      await db.query(
        `INSERT INTO page_links (brain_id, from_page, kind, to_address) VALUES ($1, $2, 'mentions', $3)
         ON CONFLICT (from_page, to_address) WHERE to_address IS NOT NULL DO NOTHING`,
        [brainId, page.id, a],
      )
    }
    const left = await scrubWiki(db, brainId, re, needles, true)
    if (
      left.size > 0 ||
      (await scrubNames(db, names, needles)) > 0 ||
      (await pastAddresses(db, brainId, re, needles)).length > 0
    ) {
      throw conflict(
        'purge_incomplete',
        'Some copy of the text could not be removed; nothing was purged.',
        'Tell the administration of this installation; this should not happen.',
      )
    }
    // The words of a cleanup that were also in this page, in any brain.
    await db.query("UPDATE cleanup_permits SET words = '[purged]' WHERE seen_in = $1", [page.id])
    // The mark of two titles keeps a digest of them (migration 0051): of titles that are nowhere any more, it goes.
    await db.query(
      `UPDATE wiki_health_ok m SET titles = '' WHERE m.brain_id = $1 AND m.titles <> ''
          AND NOT EXISTS (SELECT 1 FROM page_revisions a JOIN page_revisions b ON b.page_id = m.other_page
                           WHERE a.page_id = m.page_id AND brain_title_pair(a.title, b.title) = m.titles)`,
      [brainId],
    )
    // Open reviews hear it (B5 events).
    await emit(db, c, {
      brainId,
      kind: 'wiki.changed',
      targetId: String(page.id),
      label: 'purge',
      at: now,
    })
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'wiki.purge',
      brainId,
      target: `${page.id}#${purged.join(',')}`,
      outcome: 'ok',
      detail: why,
    })
    await db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages) VALUES ($6, $1, $2, $3, 'purge', $4, $5)`,
      [
        brainId,
        now,
        ctx.who.accountId,
        `Purged revision ${purged.join(', ')} of ${address}`.slice(0, 500),
        [address],
        newId('wlg'),
      ],
    )
    return {
      address: String(page.address),
      revisions: purged,
      scrubbed: Object.fromEntries(found),
      // The proposals that wrote them keep their reasons for the record; their titles and operations were
      // scrubbed of the text. Purge those proposals too if they should not stay at all.
      proposalIds: [...proposalIds],
      joined,
      backupsNote: BACKUPS,
    }
  })
}

// What a person said with these undos is kept with the problems they brought back too (undone.ts), which do not say which undo
// it was: it is told by who said it, the words, and when, less than a minute away.
async function forgetSaid(db: Db, brainId: string, lines: string[]): Promise<void> {
  await db.query(
    `UPDATE wiki_health_undone u SET comment = '' FROM wiki_log l
      WHERE l.id = ANY($2) AND l.kind = 'undo' AND l.reason <> '' AND u.brain_id = $1 AND u.comment = l.reason
        AND u.undone_by = l.actor_id AND u.undone_at BETWEEN l.at - interval '1 minute' AND l.at + interval '1 minute'`,
    [brainId, lines],
  )
}

// Purging a whole proposal: its words, and everything its changes and their undos said of it. The mark is that of the
// first purge; what it takes away is taken every time, so a purge of a version that left some of it is finished by
// purging again.
export async function purgeProposal(
  ctx: Ctx,
  id: string,
  reason: string,
): Promise<{
  id: string
  joined: boolean
  revisions: { address: string; revision: number }[]
  backupsNote: string
}> {
  webOnly(ctx)
  await allow(ctx, 'entry.purge', {})
  const why = reasonOf(reason)
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const c = { ...ctx, db }
    const at = await db.one<{ brain_id: string }>('SELECT brain_id FROM proposals WHERE id = $1', [id])
    if (!at) throw notFound('proposal')
    // Whoever undoes one of its changes ends before this reads, or finds it purged.
    const brainId = at.brain_id
    await purgeTurn(db, brainId)
    const row = (await db.one('SELECT purged_at FROM proposals WHERE id = $1 FOR UPDATE', [id])) as Row
    const joined = await joinAsAdmin(c, brainId, 'joined to purge a wiki proposal')
    const now = ctx.clock()
    if (!row.purged_at) {
      await db.query(
        `UPDATE proposals SET title = '[purged]', reason = '', comment = NULL, agent = NULL, last_error = NULL,
                purged_by = $2, purged_at = $3, purged_reason = $4
          WHERE id = $1`,
        [id, ctx.who.accountId, now, why],
      )
      await db.query(
        `UPDATE proposal_ops SET op = jsonb_build_object('op', op -> 'op', 'address', op -> 'address', 'purged', true)
          WHERE proposal_id = $1`,
        [id],
      )
    }
    // Nothing of it waits any more: its words are gone, so nobody can decide on them (spec rsc-brain-trust-valid-keys, A7).
    // One applied in part ends as applied, as when an undo leaves nothing of it waiting (undo.ts); what applied stays.
    await db.query(
      "UPDATE proposal_ops SET status = 'undone' WHERE proposal_id = $1 AND status = 'pending'",
      [id],
    )
    await db.query(
      `UPDATE proposals SET status = CASE status WHEN 'pending' THEN 'withdrawn' ELSE 'applied' END
        WHERE id = $1 AND status IN ('pending', 'partially_applied')`,
      [id],
    )
    const changes = await changesOfProposal(db, id)
    const log = await logOfProposal(db, id, changes)
    // Its activity, and that of its undos: also a line that does not say which proposal it is of, told by its words, less
    // than a minute away. Each is compared only with those of its account and of its minute, the one before and the one
    // after: a proposal can have as many lines as an import brought.
    await db.query('DELETE FROM events WHERE target_id = $1', [id])
    await db.query(
      `DELETE FROM events WHERE id IN (
         SELECT e.id FROM events e JOIN (
             SELECT actor_id, summary, at, date_trunc('minute', at, 'UTC') + m * interval '1 minute' AS minute
               FROM wiki_log CROSS JOIN generate_series(-1, 1) m WHERE id = ANY($2)) l
           ON l.actor_id = e.account_id AND l.minute = date_trunc('minute', e.at, 'UTC')
          WHERE e.brain_id = $1 AND e.kind = 'wiki.changed' AND e.target_id IS NULL AND starts_with(l.summary, e.label)
            AND l.at BETWEEN e.at - interval '1 minute' AND e.at + interval '1 minute')`,
      [brainId, log],
    )
    await forgetSaid(db, brainId, log)
    // Every log line tied to it — the «why» of an undo is the curator's comment (spec learning-memory A2; plan §8.3 H4,
    // round 1 of T008).
    await db.query("UPDATE wiki_log SET summary = '[purged proposal]', reason = NULL WHERE id = ANY($1)", [
      log,
    ])
    // Why an agent kept what it applied, or an undo of it, may quote it: from the change, and from the pages it
    // reviewed with it. An import brings no changes: there, the revision reviewed says which proposal it is of.
    await db.query(
      `UPDATE pages p SET agent_reviewed_reason = NULL FROM (
           SELECT page_id, revision_after AS revision FROM wiki_change_parts WHERE change_id = ANY($1)
           UNION SELECT page_id, revision FROM page_revisions WHERE proposal_id = $2) its
        WHERE p.id = its.page_id AND p.agent_reviewed_revision = its.revision`,
      [changes, id],
    )
    // The revisions an undo of it made keep the comment as their reason, and those a key wrote directly keep why each part
    // was. They are listed first, and then found by their number: a page can have many of them, and many changes.
    await db.query(
      `UPDATE page_revisions r SET reason = NULL FROM (
           SELECT page_id, revision FROM page_revisions WHERE proposal_id = $1 AND kind IN ('undo', 'write')
           UNION SELECT page_id, undo_revision FROM wiki_change_parts WHERE change_id = ANY($2)
           UNION SELECT x.page_id, n FROM wiki_change_parts x
             CROSS JOIN LATERAL generate_series(coalesce(x.revision_before, 0) + 1, x.revision_after) n
            WHERE x.change_id = ANY($2)) its
        WHERE r.page_id = its.page_id AND r.revision = its.revision AND r.kind IN ('undo', 'write')`,
      [id, changes],
    )
    // The corrections its returns and its undos left in the journal quote it: they go too.
    // And the notes that quote them, about anything else.
    // What was said when a whole Sleep was undone is said of each of its changes, and kept with one (undo-sleep.ts).
    const ofSleep = (
      await db.query<{ id: string }>(
        `SELECT DISTINCT e.id FROM wiki_changes x JOIN entries e ON e.id = x.correction_id
          WHERE x.id = ANY($1) AND x.sleep_id IS NOT NULL AND e.state <> 'purged'`,
        [changes],
      )
    ).map((r) => r.id)
    if (ofSleep.length > 0) {
      const said = await db.query<{ id: string; undo_log_id: string | null }>(
        `UPDATE wiki_changes SET comment = NULL, correction_id = NULL WHERE brain_id = $1 AND correction_id = ANY($2)
         RETURNING id, undo_log_id`,
        [brainId, ofSleep],
      )
      const lines = said.flatMap((r) => r.undo_log_id ?? [])
      await forgetSaid(db, brainId, lines)
      await db.query('UPDATE wiki_log SET reason = NULL WHERE id = ANY($1)', [lines])
      await db.query(
        `UPDATE page_revisions r SET reason = NULL FROM wiki_change_parts x
          WHERE x.change_id = ANY($1) AND r.page_id = x.page_id AND r.revision = x.undo_revision AND r.kind = 'undo'`,
        [said.map((r) => r.id)],
      )
    }
    const words: Text[] = []
    for (const e of new Set([...(await taughtBy(db, brainId, id, changes)), ...ofSleep]))
      words.push(...(await scrubEntry(c, e, why)))
    if (words.length > 0) await emptyNotes(db, brainId, words)
    await db.query(
      `UPDATE wiki_changes SET comment = NULL, correction_id = NULL, agent_reviewed_reason = NULL
        WHERE id = ANY($1)`,
      [changes],
    )
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'wiki.purge',
      brainId,
      target: id,
      outcome: 'ok',
      detail: why,
    })
    // The page revisions it wrote are listed: purge those too if they carry the text.
    const revisions = await db.query(
      'SELECT p.address, r.revision FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE r.proposal_id = $1 ORDER BY p.address, r.revision',
      [id],
    )
    return {
      id,
      joined,
      revisions: revisions.map((r) => ({ address: String(r.address), revision: Number(r.revision) })),
      backupsNote: BACKUPS,
    }
  })
}
