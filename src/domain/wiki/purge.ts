// Purging wiki text that cannot stay (spec B2 «Historia», CA25): a page revision or a whole proposal,
// by the administration, in the web, joined to the brain (pack rule 3). The text goes from every copy
// (the revision, the page and its search index if it was current, the operation that wrote it, the log
// and activity labels); the mark of who, when and why stays. Backups keep it until they rotate.
import { AppError, conflict, invalid, notFound } from '../../core/errors.ts'
import { newId } from '../../core/ids.ts'
import type { Db, Row } from '../../db/db.ts'
import { redact } from '../../privacy/redact.ts'
import { audit } from '../audit.ts'
import { allow, type Ctx } from '../context.ts'
import { emptyNotes, joinAsAdmin, scrubEntry, scrubUse } from '../curation.ts'
import { emit } from '../events.ts'
import { lockMeaning } from '../meaning.ts'
import type { Text } from '../quotes.ts'
import { changesOfProposal, logOfProposal } from './chain.ts'
import { taughtBy } from './changes.ts'
import { Cuts, type Span } from './cuts.ts'
import { mentionsOf, type Source, WIKI_LIMITS } from './model.ts'
import { pageNotFound } from './pages.ts'
import { webOnly } from './review.ts'
import { purgeTurn } from './turn.ts'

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
// `cut`: how long a text of a column is when something cut it to fit (a label, a line of the log, an import, a purge of
// an older version). `owner`: the columns that say which page or proposal the row is of or about.
// What is copied comes before its copies.
type Target = {
  table: string
  scope: string
  text: Record<string, number | null>
  cut?: Record<string, number[]>
  names?: string[] // the columns that say what was done and then, after «: », the name of a proposal
  owner?: string[]
  arrays: string[]
  json: string[]
}
// What the name of a proposal holds: whoever sends one cuts it to that.
const NAME = WIKI_LIMITS.proposal
// Where the name of a proposal, or the title, the summary or the reason of a page, was cut to fit.
const FILLED = [NAME, 260, 400, 500, 900, 2600, 5200]
const TARGETS: Target[] = [
  {
    table: 'pages',
    scope: 'brain_id = $1',
    text: { title: 900, summary: 400, body: 120_000, agent_reviewed_reason: 2600 },
    cut: { title: [260, 900], summary: [400], body: [120_000], agent_reviewed_reason: [2000, 2600] },
    owner: ['id'],
    arrays: ['tags'],
    json: [],
  },
  {
    table: 'page_revisions',
    scope: 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)',
    text: { title: null, summary: null, body: null, note: null, purged_reason: null, reason: 5200 },
    cut: { reason: [500, 5200] },
    owner: ['page_id'],
    arrays: ['tags'],
    json: ['sources'],
  },
  {
    table: 'page_sources',
    scope: 'page_id IN (SELECT id FROM pages WHERE brain_id = $1)',
    text: { url: 2000, title: 300 },
    cut: { url: [2000], title: [300] },
    owner: ['page_id'],
    arrays: [],
    json: [],
  },
  {
    table: 'proposal_ops',
    scope: 'proposal_id IN (SELECT id FROM proposals WHERE brain_id = $1)',
    text: {},
    owner: ['proposal_id'],
    arrays: [],
    json: ['op'],
  },
  {
    table: 'proposals',
    scope: 'brain_id = $1',
    text: { title: 260, reason: 2600, comment: null, agent: null, last_error: null, purged_reason: null },
    cut: { title: [NAME, 260], reason: [2600], agent: [80] },
    owner: ['id'],
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_log',
    scope: 'brain_id = $1',
    text: { summary: 500, reason: 5200 },
    cut: { summary: [500], reason: [5200] },
    names: ['summary'],
    owner: ['proposal_id', 'pages'],
    arrays: [],
    json: [],
  },
  // The comment of an undo (spec learning-memory A2; plan §8.3 H4), and why an agent kept the change.
  {
    table: 'wiki_changes',
    scope: 'brain_id = $1',
    text: { comment: 5200, agent_reviewed_reason: 2600 },
    cut: { comment: [5200], agent_reviewed_reason: [2600] },
    owner: ['proposal_id'],
    arrays: [],
    json: [],
  },
  {
    table: 'wiki_settings',
    scope: 'brain_id = $1',
    text: { guide: 20_000, map_intro: 4000, usage_note: 2000 },
    cut: { guide: [20_000], map_intro: [4000], usage_note: [2000] },
    arrays: [],
    json: [],
  },
  {
    table: 'events',
    scope: 'brain_id = $1',
    text: { label: null, query: null },
    cut: { label: [200], query: [1000] },
    names: ['label'],
    owner: ['target_id'],
    arrays: [],
    json: [],
  },
  { table: 'trail', scope: 'brain_id = $1', text: { query: null }, arrays: [], json: [] },
]
const NOTE_CUT = [500]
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
const same = (t: string) => t.normalize('NFC').toLowerCase()

// What a purge knows while it goes through a brain.
class Scrub {
  readonly hits: Hits = new Map()
  // The texts found only by a start of them that a cut left.
  readonly cutHits: Hits = new Map()
  private readonly cuts: Cuts
  private readonly known: Map<string, number>
  // Pages and proposals where one of the texts stood whole: what is cut in what is said of them is of it.
  private readonly touched = new Set<string>()
  private readonly owned = new Map<string, number[]>()
  private addresses: Map<string, string[]> | null = null
  private readonly re: RegExp
  private readonly needles: string[]
  private readonly brainId: string

  constructor(re: RegExp, needles: string[], brainId: string) {
    this.re = re
    this.needles = needles
    this.brainId = brainId
    this.cuts = new Cuts(needles)
    this.known = new Map(needles.map((n, i) => [same(n), i]))
  }

  // Each match goes to the text it is: tested with that text's own pattern, the way the scrub matched it.
  private which(found: string): number {
    const key = same(found)
    let i = this.known.get(key)
    if (i === undefined) {
      i = this.needles.findIndex((n) => new RegExp(`^${pattern([n]).source}$`, 'iu').test(found))
      this.known.set(key, i)
    }
    return i
  }

  // Reads what the copies were made of, before anything is taken away.
  async learn(db: Db): Promise<void> {
    for (const t of TARGETS.slice(0, SOURCES))
      await eachRow(db, t, this.brainId, async (r) => {
        for (const v of strings(t, r)) {
          const n = v.normalize('NFC')
          for (const m of n.matchAll(this.re)) {
            this.cuts.learn(n, m.index, this.which(m[0]))
            for (const c of t.owner ?? []) this.touched.add(String(r[c]))
          }
        }
      })
  }

  // The pages and proposals a row is of or about, by id.
  private async ownersOf(db: Db, t: Target, r: Row): Promise<string[]> {
    const out: string[] = []
    for (const c of t.owner ?? []) {
      if (!Array.isArray(r[c])) {
        if (r[c] != null) out.push(String(r[c]))
        continue
      }
      if (!this.addresses) {
        this.addresses = new Map()
        for (const a of await db.query('SELECT address, page_id FROM page_addresses WHERE brain_id = $1', [
          this.brainId,
        ]))
          this.addresses.set(String(a.address), [
            ...(this.addresses.get(String(a.address)) ?? []),
            String(a.page_id),
          ])
      }
      for (const a of r[c] as string[]) out.push(...(this.addresses.get(a) ?? []))
    }
    return out
  }

  // How much of the start of each text is said, and goes on after, by what none of them stood whole in: the copy that was
  // cut there may be of that, so it is left as it is. Null: it is not of somebody else.
  private async ofOthers(db: Db, t: Target, r: Row): Promise<number[] | null> {
    const owners = await this.ownersOf(db, t, r)
    if (owners.some((o) => this.touched.has(o))) return null
    const most = this.needles.map(() => 0)
    for (const o of owners) {
      let own = this.owned.get(o)
      if (!own) {
        const rows = o.startsWith('prp_')
          ? await db.query(
              `SELECT jsonb_build_array(title, reason) AS v FROM proposals WHERE id = $1
               UNION ALL SELECT op FROM proposal_ops WHERE proposal_id = $1`,
              [o],
            )
          : await db.query(
              `SELECT jsonb_build_array(title, summary) AS v FROM pages WHERE id = $1
               UNION SELECT jsonb_build_array(title, summary, reason) FROM page_revisions WHERE page_id = $1`,
              [o],
            )
        own = this.cuts.own(
          rows.flatMap((x) => freeStrings(x.v, Array.isArray(x.v))),
          FILLED,
        )
        this.owned.set(o, own)
      }
      for (const [i, n] of own.entries()) most[i] = Math.max(most[i] as number, n)
    }
    return most
  }

  // A text without what must go: whole, or a start of it a cut left. `cut`: the lengths that say it was cut to fit;
  // `limit`: the most its column holds.
  private one(
    v: string,
    others: number[] | null,
    cut: number[] = [],
    limit: number | null = null,
    names = false,
  ): string {
    const fills = (t: string) =>
      cut.includes(t.length) || (names && t.length > NAME + 2 && t.slice(-NAME - 2, -NAME) === ': ')
    let text = v
    // What is left is looked at again: what was put in may have made it be cut somewhere else.
    for (let again = true; again; ) {
      const n = text.normalize('NFC')
      const full = fills(text)
      const spans: Span[] = [...n.matchAll(this.re)].map((m) => ({
        from: m.index,
        to: m.index + m[0].length,
        needle: this.which(m[0]),
        letters: 0,
      }))
      const starts = this.cuts
        .find(n, full, spans)
        .filter((s) => !others || (others[s.needle] as number) < s.letters)
      if (spans.length + starts.length === 0) return text
      for (const [found, hits] of [
        [spans, this.hits],
        [starts, this.cutHits],
      ] as const)
        for (const s of found) {
          const k = this.needles[s.needle] as string
          hits.set(k, (hits.get(k) ?? 0) + 1)
        }
      let out = ''
      let at = 0
      for (const s of [...spans, ...starts].sort((a, b) => a.from - b.from)) {
        out += n.slice(at, s.from) + MARK
        at = s.to
      }
      out += n.slice(at)
      again = limit !== null && out.length > limit
      if (again) out = out.slice(0, limit as number)
      // It no longer fills its column, and it is still cut there: a later purge has to know.
      else if (full && at < n.length && !fills(out) && !out.endsWith('…')) out += '…'
      again ||= fills(out)
      text = out
    }
    return text
  }

  private value(v: unknown, free: boolean, others: number[] | null): unknown {
    if (typeof v === 'string') return free ? this.one(v, others) : v
    if (Array.isArray(v)) return v.map((x) => this.value(x, free, others))
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.value(x, FREE.has(k), others)]))
    return v
  }

  // The columns of a row that change, as they are left.
  async row(db: Db, t: Target, r: Row): Promise<Map<string, unknown>> {
    const count = () => [...this.hits.values(), ...this.cutHits.values()].reduce((a, b) => a + b, 0)
    const read = (others: number[] | null) => {
      const out = new Map<string, unknown>()
      for (const c of columnsOf(t)) {
        const was = count()
        const v =
          typeof r[c] === 'string' && c in t.text
            ? this.one(r[c] as string, others, t.cut?.[c], t.text[c], t.names?.includes(c))
            : this.value(r[c], !t.json.includes(c), others)
        if (count() > was) out.set(c, v)
      }
      return out
    }
    const kept = [new Map(this.hits), new Map(this.cutHits)] as const
    const starts = () => [...this.cutHits.values()].reduce((a, b) => a + b, 0)
    const before = starts()
    const out = read(null)
    if (starts() === before) return out
    // Some start of a text was found: is it of what this row is about, or of what somebody else wrote?
    const others = await this.ofOthers(db, t, r)
    if (!others) return out
    for (const [i, to] of [this.hits, this.cutHits].entries()) {
      to.clear()
      for (const [k, n] of kept[i as 0 | 1]) to.set(k, n)
    }
    return read(others)
  }

  // Whether a note holds any of it.
  async note(db: Db, r: Row): Promise<boolean> {
    const t: Target = {
      table: 'evidence',
      scope: '',
      text: { note: null },
      cut: { note: NOTE_CUT },
      owner: ['item_id'],
      arrays: [],
      json: [],
    }
    return (await this.row(db, t, r)).size > 0
  }
}

const columnsOf = (t: Target) => [...Object.keys(t.text), ...t.arrays, ...t.json]
// The tables whose texts are copied into the others: the first of TARGETS.
const SOURCES = 5

// Every free-text string inside a value.
function freeStrings(v: unknown, free: boolean): string[] {
  if (typeof v === 'string') return free ? [v] : []
  if (Array.isArray(v)) return v.flatMap((x) => freeStrings(x, free))
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => freeStrings(x, FREE.has(k)))
  return []
}
const strings = (t: Target, r: Row) => columnsOf(t).flatMap((c) => freeStrings(r[c], !t.json.includes(c)))

// Every row of a table in this brain, in batches.
async function eachRow(db: Db, t: Target, brainId: string, run: (r: Row) => Promise<void>): Promise<void> {
  const cols = [
    ...new Set([...columnsOf(t), ...(t.owner ?? []), ...(t.table === 'page_sources' ? ['page_id'] : [])]),
  ]
  let after = '(0,0)'
  for (;;) {
    const rows = await db.query(
      `SELECT ctid::text AS _at, ${cols.join(', ')} FROM ${t.table}
        WHERE ${t.scope} AND ctid > $2::tid ORDER BY ctid LIMIT 500`,
      [brainId, after],
    )
    if (rows.length === 0) break
    after = String(rows.at(-1)?._at)
    for (const r of rows) await run(r)
    if (rows.length < 500) break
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

// Scrubs (or only counts, when `dry`) every copy of the purged texts in a brain's wiki, in batches.
async function scrubWiki(db: Db, brainId: string, scrub: Scrub, dry: boolean): Promise<void> {
  scrub.hits.clear()
  scrub.cutHits.clear()
  // A vector of meaning is computed from the text: the brain's vectors go and are computed again from
  // what is left (spec B3).
  if (!dry) {
    await lockMeaning(db, brainId)
    await db.query('DELETE FROM meaning_vectors WHERE brain_id = $1', [brainId])
  }
  for (const t of TARGETS)
    await eachRow(db, t, brainId, async (r) => {
      const changed = await scrub.row(db, t, r)
      if (dry || changed.size === 0) return
      const url = changed.get('url')
      // Two sources that become the same address are one source.
      if (
        t.table === 'page_sources' &&
        url !== undefined &&
        (await db.one('SELECT 1 FROM page_sources WHERE page_id = $1 AND url = $2', [r.page_id, url]))
      ) {
        await db.query('DELETE FROM page_sources WHERE ctid = $1::tid', [r._at])
        return
      }
      const sets = [...changed.keys()].map((c, i) => `${c} = $${i + 2}`)
      const values = [...changed].map(([c, v]) => (t.json.includes(c) ? JSON.stringify(v) : v))
      await db.query(`UPDATE ${t.table} SET ${sets.join(', ')} WHERE ctid = $1::tid`, [r._at, ...values])
    })
  // A misleading note can quote the page it is about (spec learning-memory C2): one that holds the text is emptied,
  // not edited, with the register opened for that statement only.
  const emptied: unknown[] = []
  for (const r of await db.query(
    "SELECT id, note, item_id FROM evidence WHERE brain_id = $1 AND note IS NOT NULL AND note <> ''",
    [brainId],
  ))
    if (await scrub.note(db, r)) emptied.push(r.id)
  if (!dry && emptied.length > 0) {
    await db.query("SET LOCAL rsc.purge = 'on'")
    await db.query("UPDATE evidence SET note = '' WHERE id = ANY($1::bigint[])", [emptied])
    await db.query("SET LOCAL rsc.purge = 'off'")
  }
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
        'Move that page to another address first, then purge.',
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
        throw conflict(
          'text_in_address',
          `The text is part of the address "${where}" in ${String(r.id).startsWith('prp_') ? `proposal ${r.id}` : 'a page history'}. Nothing was purged.`,
          'Purge or withdraw that proposal, or move the page, first.',
        )
      }
    }
    const joined = await joinAsAdmin(c, brainId, 'joined to purge a wiki revision')
    const scrub = new Scrub(re, needles, brainId)
    await scrub.learn(db)
    await scrubWiki(db, brainId, scrub, false)
    // Only a start of it left by a cut is enough when the revisions were purged before: it finishes what an older version left.
    const finishing = wanted.every((n) => rows.get(n)?.purged_at)
    const found: Hits = new Map(scrub.hits)
    for (const [k, n] of scrub.cutHits) if (finishing || found.has(k)) found.set(k, (found.get(k) ?? 0) + n)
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
    const gone = goneWith(rows, wanted, re)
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
    // Mentions follow the body as it now stands.
    const body = String(
      (await db.one('SELECT body, address FROM pages WHERE id = $1', [page.id]))?.body ?? '',
    )
    await db.query("DELETE FROM page_links WHERE from_page = $1 AND kind = 'mentions'", [page.id])
    for (const a of mentionsOf(body)) {
      if (a === page.address) continue
      await db.query(
        `INSERT INTO page_links (brain_id, from_page, kind, to_address) VALUES ($1, $2, 'mentions', $3)
         ON CONFLICT (from_page, to_address) WHERE to_address IS NOT NULL DO NOTHING`,
        [brainId, page.id, a],
      )
    }
    await scrubWiki(db, brainId, scrub, true)
    if (scrub.hits.size + scrub.cutHits.size > 0) {
      throw conflict(
        'purge_incomplete',
        'Some copy of the text could not be removed; nothing was purged.',
        'Tell the administration of this installation; this should not happen.',
      )
    }
    // Open reviews hear it (B5 events).
    await emit(db, c, { brainId, kind: 'wiki.changed', targetId: String(page.id), label: 'purge' })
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
        `Purged revision ${purged.join(', ')} of ${page.address}`.slice(0, 500),
        [String(page.address)],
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
    const c = { ...ctx, db }
    const at = await db.one<{ brain_id: string }>('SELECT brain_id FROM proposals WHERE id = $1', [id])
    if (!at) throw notFound('proposal')
    // Whoever keeps or undoes one of its changes ends before this reads, or finds it purged.
    const brainId = at.brain_id
    await purgeTurn(db, brainId)
    const row = (await db.one('SELECT purged_at FROM proposals WHERE id = $1 FOR UPDATE', [id])) as Row
    const joined = await joinAsAdmin(c, brainId, 'joined to purge a wiki proposal')
    const now = ctx.clock()
    if (!row.purged_at) {
      await db.query(
        `UPDATE proposals SET title = '[purged]', reason = '', comment = NULL, agent = NULL, last_error = NULL,
                status = CASE WHEN status = 'pending' THEN 'withdrawn' ELSE status END,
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
    // The revisions an undo of it made keep the comment as their reason. They are listed first, and then found by their
    // number: a page can have many of them, and many changes.
    await db.query(
      `UPDATE page_revisions r SET reason = NULL FROM (
           SELECT page_id, revision FROM page_revisions WHERE proposal_id = $1 AND kind = 'undo'
           UNION SELECT page_id, undo_revision FROM wiki_change_parts WHERE change_id = ANY($2)
           UNION SELECT x.page_id, n FROM wiki_change_parts x
             CROSS JOIN LATERAL generate_series(coalesce(x.revision_before, 0) + 1, x.revision_after) n
            WHERE x.change_id = ANY($2)) its
        WHERE r.page_id = its.page_id AND r.revision = its.revision AND r.kind = 'undo'`,
      [id, changes],
    )
    // The corrections its returns and its undos left in the journal quote it: they go too.
    // And the notes that quote them, about anything else.
    const words: Text[] = []
    for (const e of await taughtBy(db, brainId, id, changes)) words.push(...(await scrubEntry(c, e, why)))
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
