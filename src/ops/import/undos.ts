// What an export of before v0.10 does not say of its undos and purges, told from what it does (spec rsc-brain-agent-review;
// migrations 0039 and 0040 do it for the rows of this installation, with the changes of «Review later», which no export
// carries):
//   - Which proposal the undo of an undo comes from, so purging that proposal reaches it. Two things say which undo it
//     undid, and both are read: the words it put back, which are those of just before the other; and its line of the
//     log, which names the other's («Undone: Undone: About X»). One of them must say yes and neither no, and every undo
//     that fits must come from the same proposal. If not, the undo is left as it came.
//   - Which revision a revert put back, and which one a purge left on the page.
// Nothing of the file is trusted to have the right shape: a row that has not is left for the import to refuse.
import { createHash } from 'node:crypto'

type Raw = Record<string, unknown>
type Rows = Record<string, Raw[]>

const UNDID = /^(?:Undone|Partly undone): /
const WAITING = /^ \(\d+ waiting parts? discarded\)$/
const PURGED = '[purged proposal]'
// A log line keeps this much of what it says.
const SAID_MAX = 500

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const isUndo = (r: Raw) => r.kind === 'undo'
const comes = (r: Raw | undefined) => (typeof r?.proposal_id === 'string' ? r.proposal_id : null)

// What a revision says, short enough to compare it with many.
const words = new WeakMap<Raw, string>()
function wordsOf(r: Raw): string {
  let w = words.get(r)
  if (w === undefined) {
    w = createHash('sha256')
      .update(JSON.stringify([r.type, r.title, r.summary, r.body, r.tags]))
      .digest('base64')
    words.set(r, w)
  }
  return w
}
// Whether two revisions say the same; null when a purge took what one of them said.
const sameWords = (a: Raw, b: Raw): boolean | null =>
  a.purged_at != null || b.purged_at != null ? null : wordsOf(a) === wordsOf(b)

const add = <K>(m: Map<K, Raw[]>, k: K, r: Raw) => {
  const all = m.get(k)
  if (all) all.push(r)
  else m.set(k, [r])
}

// Whether a line of an undo names another as what it undid; null when a purge took what one of them said.
function names(line: Raw, other: Raw | undefined): boolean | null {
  const said = text(line.summary)
  const its = text(other?.summary)
  if (!said || !its || said === PURGED || its === PURGED) return null
  const rest = said.replace(UNDID, '')
  if (rest === said) return false
  if (rest.startsWith(its)) return rest === its || WAITING.test(rest.slice(its.length))
  return said.length >= SAID_MAX && its.startsWith(rest)
}

export function undosWithTheirProposal(rows: Rows): Rows {
  if (!rows.page_revisions || !rows.wiki_log) return rows
  const revisions = rows.page_revisions.map((r) => ({ ...r }))
  const log = rows.wiki_log.map((r) => ({ ...r }))
  const pages = new Map<unknown, Map<number, Raw>>()
  for (const r of revisions) {
    if (!Number.isSafeInteger(r.revision)) continue
    const page = pages.get(r.page_id) ?? new Map<number, Raw>()
    pages.set(r.page_id, page.set(r.revision as number, r))
  }
  // An undo writes its line and its revisions at the same instant, by the same account.
  const act = (at: unknown, by: unknown) => `${text(at)} ${text(by)}`
  const lines = new Map<string, Raw[]>()
  for (const l of log) if (isUndo(l) && text(l.at)) add(lines, act(l.at, l.actor), l)
  const lineOf = (r: Raw): Raw | undefined => {
    const at = (lines.get(act(r.created_at, r.author)) ?? []).filter(
      (l) => Array.isArray(l.pages) && l.pages.includes(r.address),
    )
    return at.length === 1 ? at[0] : undefined
  }
  const made = new Map<Raw, Raw[]>()
  for (const r of revisions) {
    const l = isUndo(r) ? lineOf(r) : undefined
    if (l) add(made, l, r)
  }
  // The oldest first, so an undo of an undo of an undo finds the one before it done.
  const waiting = log
    .filter((l) => isUndo(l) && comes(l) === null && made.has(l))
    .sort((a, b) => Date.parse(text(a.at)) - Date.parse(text(b.at)))
  for (const l of waiting) {
    const from = new Set<string>()
    for (const r of made.get(l) as Raw[])
      for (const [n, other] of pages.get(r.page_id) as Map<number, Raw>) {
        const id = comes(other)
        const was = pages.get(r.page_id)?.get(n - 1)
        if (n >= (r.revision as number) || !isUndo(other) || id === null || !was) continue
        const same = sameWords(r, was)
        const named = same === false ? false : names(l, lineOf(other))
        if (named !== false && (same || named)) from.add(id)
      }
    if (from.size !== 1) continue
    for (const x of [l, ...(made.get(l) as Raw[])]) x.proposal_id = [...from][0]
  }
  for (const page of pages.values()) putBack([...page.values()])
  return { ...rows, page_revisions: revisions, wiki_log: log }
}

// `restores`, for the revisions of a page that come without it.
function putBack(page: Raw[]): void {
  for (const r of page) {
    if ('restores' in r) continue
    const n = r.revision as number
    const said = Number(/^back to revision (\d{1,9})$/.exec(text(r.note))?.[1] ?? 0)
    if (said > 0 && said < n) r.restores = said
    if (r.purged_at == null) continue
    // Purged when it was the last one: the page took the last that was not purged, nor was in the same purge.
    const at = Date.parse(text(r.purged_at))
    const last = !page.some((x) => (x.revision as number) > n && Date.parse(text(x.created_at)) <= at)
    const left = page
      .filter(
        (x) => (x.purged_at == null || Date.parse(text(x.purged_at)) > at) && (x.revision as number) < n,
      )
      .map((x) => x.revision as number)
      .filter((x) => x > 0)
    if (last && left.length) r.restores = Math.max(...left)
  }
}
