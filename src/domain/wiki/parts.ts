// Spec learning-memory A1 (plan §2.1, §2.2): which parts of a proposal apply at once, which wait for a person and
// which come back to be redone on the current page. Pure: the facts are read by the caller, under the wiki's lock.
//   - A part that writes a protected page waits, unless the key has the wiki write permission (CA-A4, A17).
//   - A part that writes a page a live correction points at, or declares a «contradicts» or «supersedes» link towards
//     one, waits, with the permission too: only people write corrections (pack rule 4; CA-A6). So does a new page at an
//     address a live correction names, or a page moved to it, though no page is there now: the one it was about may have
//     been taken away (spec rsc-brain-trust-valid-keys, A1).
//   - A part that would take off what a person marked as fine, whatever operation it is, waits, with the
//     permission too (spec rsc-brain-health-for-agents).
//   - In a cleanup with the permission of a person, none of the three stops a part whose pages, all of those that would, are
//     covered by it as they are now (wiki/permit.ts). Never an address that a correction names, which is no page.
//     And never one that would take the correction of a person out of the sources of a page: it would be about that page no more.
//   - An edit written on a revision that is no longer the page's comes back with the current one (CA-A20), before any
//     reason to wait: on a protected or corrected page too (review R3).
//   - A merge writes every page with a typed link into the page it takes in (review R4).
//   - Parts that depend on one another share their fate (CA-A24): what needs a part that comes back comes back; what
//     needs a part that waits waits. Needing both, it comes back: it must be redone anyway.
import type { Op } from './model.ts'
import { dependencies } from './review.ts'

export type Facts = {
  // The key has the wiki write permission in this brain (wiki_writers), or a person in the web writes.
  canWrite: boolean
  // Page ids.
  protectedPages: Set<string>
  correctedPages: Set<string>
  // Of the addresses the parts give to a page, those a live correction names, with a page there or not.
  correctedAddresses?: Set<string>
  // Address (any address a page answers to) → the page and its revision now.
  current: Map<string, { pageId: string; revision: number }>
  // Address → the pages with a typed link into the page at that address (a merge changes their links; review R4).
  linksInto?: Map<string, { pageId: string; address: string }[]>
  // The parts seen to take off what a person marked as fine (proposals.ts partsOf tries them).
  unmarks?: Set<number>
  // And those that would take a correction out of the sources of a page, with the permission of a cleanup.
  drops?: Set<number>
  // With the permission of a person for this cleanup: the pages it covers, and those it did cover and that changed since.
  granted?: ReadonlySet<string>
  changed?: ReadonlySet<string>
}

// 'ask_first': only parts sent before v0.16, to a brain that made every change wait. They still wait.
export type HoldReason = 'protected' | 'correction' | 'marked' | 'ask_first' | 'depends'
// `changed`: the permission of the cleanup covered it, and it changed since the person was shown it.
export type Held = {
  op: number
  address: string
  reason: HoldReason
  detail: string
  changed?: true
  // It would take a correction out of the sources of the page.
  dropsCorrection?: true
}
export type Returned = {
  op: number
  address: string
  reason: 'stale' | 'depends'
  currentRevision: number | null
}
export type Classified = { apply: number[]; held: Held[]; returned: Returned[] }

// The addresses a part writes: its own; the other page of a «supersedes» link (it changes that page's state); the page
// a merge takes in. Never one it only reads (the target of another link, the page that supersedes in a status).
export function writesTo(op: Op): string[] {
  const out = [op.address]
  if ((op.op === 'link' || op.op === 'unlink') && op.kind === 'supersedes') out.push(op.to)
  if (op.op === 'create') for (const l of op.links) if (l.kind === 'supersedes') out.push(l.to)
  if (op.op === 'merge') out.push(op.from)
  return [...new Set(out)]
}

// The pages a part declares a «contradicts» or «supersedes» link towards (a «status superseded» writes its own page).
export function declaresAgainst(op: Op): string[] {
  if (op.op === 'link' && (op.kind === 'contradicts' || op.kind === 'supersedes')) return [op.to]
  if (op.op === 'create')
    return op.links.filter((l) => l.kind === 'contradicts' || l.kind === 'supersedes').map((l) => l.to)
  return []
}

// The address a part gives to a page.
export const givesAddress = (op: Op): string | null =>
  op.op === 'create' ? op.address : op.op === 'move' ? op.to : null

type Own =
  | {
      kind: 'held'
      address: string
      reason: HoldReason
      detail: string
      changed?: true
      dropsCorrection?: true
    }
  | { kind: 'returned'; held: Returned }

function ownFate(op: Op, i: number, f: Facts): Own | null {
  // An edit written on a revision that is no longer the page's comes back first, whatever page it is on: it must be
  // redone anyway, and a person deciding an old edit would decide on what is no longer there (review R3).
  if (op.op === 'edit' && op.baseRevision !== undefined) {
    const now = f.current.get(op.address)
    if (now && now.revision !== op.baseRevision)
      return {
        kind: 'returned',
        held: { op: i, address: op.address, reason: 'stale', currentRevision: now.revision },
      }
  }
  // The pages it writes: by its addresses, and for a merge, every page whose typed links into the page merged in
  // change (re-pointed, or a «supersedes» link deleted; review R4).
  const written: { pageId: string; address: string }[] = []
  for (const a of writesTo(op)) {
    const id = f.current.get(a)?.pageId
    if (id !== undefined) written.push({ pageId: id, address: a })
  }
  if (op.op === 'merge') written.push(...(f.linksInto?.get(op.from) ?? []))
  const free = (w: { pageId: string }) => f.granted?.has(w.pageId) ?? false
  const held = (reason: HoldReason, address: string, changed: boolean): Own => ({
    kind: 'held',
    address,
    reason,
    detail: holdDetail(reason, address, [], changed),
    ...(changed ? { changed: true } : {}),
  })
  const moved = (w: { pageId: string } | undefined) => w !== undefined && (f.changed?.has(w.pageId) ?? false)
  if (!f.canWrite) {
    const p = written.find((w) => f.protectedPages.has(w.pageId) && !free(w))
    if (p !== undefined) return held('protected', p.address, moved(p))
  }
  const declared = declaresAgainst(op).flatMap((a) => {
    const id = f.current.get(a)?.pageId
    return id === undefined ? [] : [{ pageId: id, address: a }]
  })
  const given = givesAddress(op)
  const c = [...written, ...declared].find((w) => f.correctedPages.has(w.pageId) && !free(w))
  if (c !== undefined) return held('correction', c.address, moved(c))
  if (given !== null && f.correctedAddresses?.has(given)) return held('correction', given, false)
  if (f.drops?.has(i)) {
    const address = op.op === 'merge' ? op.from : op.address
    return {
      kind: 'held',
      address,
      reason: 'correction',
      detail: droppedDetail(address),
      dropsCorrection: true,
    }
  }
  if (f.unmarks?.has(i)) {
    const other = op.op === 'unlink' ? f.current.get(op.to) : undefined
    return held('marked', op.address, [...written, other].some(moved))
  }
  return null
}

export const droppedDetail = (address: string) =>
  `A person's correction is a source of "${address}", and this would take it out: a person decides this part, also in a cleanup.`

// Why a part waits, in words for the agent and the curator (also rebuilt for a retry's receipt, which keeps codes only).
export function holdDetail(
  reason: HoldReason,
  address: string,
  waiting: number[] = [],
  changed = false,
): string {
  const why = whyHeld(reason, address, waiting)
  return changed
    ? `${why} The permission of this cleanup covered it, and it changed since the person was shown it: list what is blocked again, show it to them and ask.`
    : why
}
function whyHeld(reason: HoldReason, address: string, waiting: number[]): string {
  switch (reason) {
    case 'protected':
      return `The page "${address}" is protected: only a person or a key with the wiki write permission writes there. A curator decides this part.`
    case 'correction':
      return `A person's correction points at the page "${address}": a person decides this part.`
    case 'marked':
      return `A person marked something of "${address}" as fine as it is, and this would take the mark off: a person decides this part.`
    case 'ask_first':
      return 'When it was sent, every change to this wiki waited: a curator decides this part.'
    case 'depends':
      return waiting.length
        ? `It needs ${waiting.map((j) => `part ${j}`).join(', ')}, which waits for a person; it goes with it.`
        : 'It needs a part that waits for a person; it goes with it.'
  }
}

export function classify(ops: Op[], f: Facts): Classified {
  const own = ops.map((o, i) => ownFate(o, i, f))
  const deps = dependencies(ops)
  // Every part a part needs, directly or through others.
  const needs = (i: number): number[] => {
    const seen = new Set<number>()
    const stack = [...(deps[i] ?? [])]
    while (stack.length) {
      const j = stack.pop() as number
      if (seen.has(j) || j === i) continue
      seen.add(j)
      stack.push(...(deps[j] ?? []))
    }
    return [...seen].sort((a, b) => a - b)
  }
  const out: Classified = { apply: [], held: [], returned: [] }
  ops.forEach((o, i) => {
    const mine = own[i]
    if (mine?.kind === 'returned') {
      out.returned.push(mine.held)
      return
    }
    const needed = needs(i)
    const back = needed.filter((j) => own[j]?.kind === 'returned')
    if (back.length) {
      out.returned.push({
        op: i,
        address: o.address,
        reason: 'depends',
        currentRevision: f.current.get(o.address)?.revision ?? null,
      })
      return
    }
    if (mine?.kind === 'held') {
      const { kind: _, ...why } = mine
      out.held.push({ op: i, ...why })
      return
    }
    const waiting = needed.filter((j) => own[j]?.kind === 'held')
    if (waiting.length) {
      out.held.push({
        op: i,
        address: o.address,
        reason: 'depends',
        detail: holdDetail('depends', o.address, waiting),
      })
      return
    }
    out.apply.push(i)
  })
  return out
}
