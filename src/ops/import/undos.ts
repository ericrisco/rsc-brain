// What an export of before v0.10 does not say of its undos and purges, told from what it does (spec rsc-brain-agent-review;
// migrations 0039 and 0040 do it for the rows of this installation, with the changes of «Review later», which no export
// carries):
//   - Which proposal the undo of an undo comes from, so purging that proposal reaches it. Two things say which undo it
//     undid, and both are read: the words it put back, which are those of just before the other; and its line of the
//     log, which names the other's («Undone: Undone: About X»). One of them must say yes and neither no, and every undo
//     that fits must come from the same proposal. If not, the undo is left as it came.
//   - Which revision a revert put back, and which one a purge left on the page.
// Nothing of the file is trusted to have the right shape: a row that has not is left for the import to refuse. Nor its
// size: all this runs in one go, so every look among many rows is by key and the work grows with the file, never with
// its square (test/ops/import-growth.test.ts).
import { createHash } from 'node:crypto'

type Raw = Record<string, unknown>
type Rows = Record<string, Raw[]>

const UNDID = /^(?:Undone|Partly undone): /
const WAITING = / \(\d+ waiting parts? discarded\)$/
const PURGED = '[purged proposal]'
// A log line keeps this much of what it says.
const SAID_MAX = 500

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const isUndo = (r: Raw) => r.kind === 'undo'
// A moment or an account of an export is short; anything longer is neither.
const short = (v: unknown) => (text(v).length <= 64 ? text(v) : '')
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
// The words of a log line that say what it is about; null when it has none, or a purge took them.
const about = (line: Raw | undefined): string | null => {
  const said = text(line?.summary)
  return said && said !== PURGED ? said : null
}
// A line cut at SAID_MAX names what begins with what is left of it: that long, without its «Undone: ».
const CUT = ['Undone: ', 'Partly undone: '].map((x) => SAID_MAX - x.length)

// How a line of an undo may name the one it undid: with the very words, with them and how many parts were discarded, or
// with their beginning when it was cut. [] when it names none.
function namesOf(said: string): Array<[how: string, words: string]> {
  const rest = said.replace(UNDID, '')
  if (rest === said) return []
  const out: Array<[string, string]> = [['is', rest]]
  const end = WAITING.exec(rest)
  if (end && end.index > 0) out.push(['is', rest.slice(0, end.index)])
  if (said.length === SAID_MAX) out.push(['begins', rest])
  return out
}
// The names an undo answers to.
const answersTo = (its: string): Array<[string, string]> => [
  ['is', its],
  ...CUT.filter((n) => its.length >= n).map((n): [string, string] => ['begins', its.slice(0, n)]),
]

// The undos of one kind that are known to come from a proposal: of each proposal its first revision, and only of the two
// that come first. That is enough to say whether those before a revision are all of one.
type First = Array<{ id: string; revision: number }>
class Known {
  private readonly of = new Map<string, First>()
  add(key: string, id: string, revision: number): void {
    const all = (this.of.get(key) ?? []).filter((x) => x.id !== id || x.revision <= revision)
    if (!all.some((x) => x.id === id)) all.push({ id, revision })
    this.of.set(key, all.sort((a, b) => a.revision - b.revision).slice(0, 2))
  }
  before(key: string, revision: number): string[] {
    return (this.of.get(key) ?? []).filter((x) => x.revision < revision).map((x) => x.id)
  }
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
  // An undo writes its line and its revisions at the same instant, by the same account. Two lines that could be the one
  // of a revision are none (null).
  const act = (at: unknown, by: unknown, address: string) => `${short(at)} ${short(by)} ${address}`
  const lines = new Map<string, Raw | null>()
  for (const l of log)
    if (isUndo(l) && short(l.at) && Array.isArray(l.pages))
      for (const address of new Set(l.pages.map(text))) {
        const key = act(l.at, l.actor, address)
        lines.set(key, lines.has(key) ? null : l)
      }
  const lineOf = (r: Raw) => lines.get(act(r.created_at, r.author, text(r.address))) ?? undefined
  const made = new Map<Raw, Raw[]>()
  for (const r of revisions) {
    const l = isUndo(r) ? lineOf(r) : undefined
    if (!l) continue
    const all = made.get(l)
    if (all) all.push(r)
    else made.set(l, [r])
  }
  // The oldest first, so an undo of an undo of an undo finds the one before it done.
  const waiting = log
    .filter((l) => isUndo(l) && comes(l) === null && made.has(l))
    .sort((a, b) => Date.parse(text(a.at)) - Date.parse(text(b.at)))
  // The undos known to come from a proposal, by page, by the words of the revision before each (the ones an undo of it puts
  // back) and by what their line of the log says.
  const number = new Map([...pages.keys()].map((id, i) => [id, i]))
  const known = new Known()
  // What each line says, once however many revisions are its own: whether it says anything, the names it gives the undo it
  // undid, and those it answers to, each by a number.
  const numbers = new Map<string, number>()
  const numbered = (names: Array<[string, string]>) =>
    names.map(([how, x]) => {
      const key = `${how} ${x}`
      const n = numbers.get(key) ?? numbers.size
      numbers.set(key, n)
      return n
    })
  const says = new Map<Raw | undefined, { silent: boolean; names: number[]; answers: number[] }>()
  const saysOf = (l: Raw | undefined) => {
    let x = says.get(l)
    if (!x) {
      const said = about(l)
      x =
        said === null
          ? { silent: true, names: [], answers: [] }
          : { silent: false, names: numbered(namesOf(said)), answers: numbered(answersTo(said)) }
      says.set(l, x)
    }
    return x
  }
  const knows = (r: Raw) => {
    const id = comes(r)
    const was = pages.get(r.page_id)?.get((r.revision as number) - 1)
    if (!isUndo(r) || id === null || !was || pages.get(r.page_id)?.get(r.revision as number) !== r) return
    const page = number.get(r.page_id)
    const { silent, answers } = saysOf(lineOf(r))
    const purged = was.purged_at != null
    const keep = (key: string) => known.add(key, id, r.revision as number)
    if (!purged) {
      keep(`${page} ${wordsOf(was)} any`)
      if (silent) keep(`${page} ${wordsOf(was)} silent`)
    }
    for (const x of answers) {
      keep(`${page} all ${x}`)
      keep(`${page} ${purged ? 'purged' : wordsOf(was)} ${x}`)
    }
  }
  for (const r of revisions) knows(r)
  // Which proposals the undos this revision may have undone come from.
  const from = (r: Raw, line: Raw): string[] => {
    const page = number.get(r.page_id)
    const { silent, names } = saysOf(line)
    const keys: string[] = []
    if (r.purged_at != null) {
      // Its words are gone: only the line says it.
      for (const x of names) keys.push(`${page} all ${x}`)
    } else {
      const same = `${page} ${wordsOf(r)}`
      keys.push(silent ? `${same} any` : `${same} silent`)
      for (const x of names) keys.push(`${same} ${x}`, `${page} purged ${x}`)
    }
    return keys.flatMap((k) => known.before(k, r.revision as number))
  }
  for (const l of waiting) {
    const its = made.get(l) as Raw[]
    const ids = new Set(its.filter((r) => Number.isSafeInteger(r.revision)).flatMap((r) => from(r, l)))
    if (ids.size !== 1) continue
    l.proposal_id = [...ids][0]
    for (const r of its)
      if (comes(r) === null) {
        r.proposal_id = l.proposal_id
        knows(r)
      }
  }
  for (const page of pages.values()) putBack([...page.values()])
  return { ...rows, page_revisions: revisions, wiki_log: log }
}

// `restores`, for the revisions of a page that come without it.
function putBack(page: Raw[]): void {
  const n = (r: Raw) => r.revision as number
  const time = (v: unknown) => Date.parse(text(v))
  page.sort((a, b) => n(a) - n(b))
  // A purged revision was the last one if none after it was written before the purge: the earliest written after each.
  const next: number[] = []
  let earliest = Number.POSITIVE_INFINITY
  for (let i = page.length - 1; i >= 0; i--) {
    next[i] = earliest
    const at = time(page[i]?.created_at)
    if (at < earliest) earliest = at
  }
  // The page took then the last one that was not purged, nor was in the same purge: the nearest before it that was
  // purged later, or never. `later` holds those that can still be it, each purged before the one under it.
  const later: Array<{ revision: number; purged: number }> = []
  const never = (x?: { revision: number; purged: number }) =>
    x?.purged === Number.POSITIVE_INFINITY ? x : undefined
  // An undo puts back the last revision before the one it follows that says the same with the same status. One that only
  // retires a page created then finds none, as in the update.
  const same = new Map<string, number>()
  const state = (r: Raw) => `${text(r.status)} ${wordsOf(r)}`
  for (const [i, r] of page.entries()) {
    const before = page[i - 2]
    if (before && before.purged_at == null && n(before) > 0) same.set(state(before), n(before))
    const at = r.purged_at == null ? Number.POSITIVE_INFINITY : time(r.purged_at)
    while (later.length && at >= (later.at(-1)?.purged as number)) later.pop()
    if (!('restores' in r)) {
      const said = Number(/^back to revision (\d{1,9})$/.exec(text(r.note))?.[1] ?? 0)
      if (said > 0 && said < n(r)) r.restores = said
      const back = isUndo(r) && r.purged_at == null ? same.get(state(r)) : undefined
      if (back !== undefined) r.restores = back
      // A date that is none is after nothing and before nothing.
      const left = Number.isNaN(at) ? never(later[0]) : later.at(-1)
      if (r.purged_at != null && left && !((next[i] as number) <= at)) r.restores = left.revision
    }
    if (n(r) > 0 && !Number.isNaN(at)) later.push({ revision: n(r), purged: at })
  }
}
