// What is blocked, as it is now, to tell later whether it is as a person was shown it (spec
// rsc-brain-cleanup-with-permission, «What it must respect»; plan §2.1): their yes does not fall on a text they did not see.
//   - A page is its revision, and what blocks it: that somebody protected it, the corrections about it, and what people
//     marked of it as fine. A correction written since is a thing they were not shown, though the page says the same.
//   - A proposal is what it says and how its parts are (its fingerprint), and each page that it would write, or whose
//     correction it goes against, as that page is. A merge writes in every page that links to the one it takes in. Of what
//     may take off the mark that a person made of two pages, both.
//   - And of an address that it would give to a page, the corrections that name it, with a page there or not.
// Each is kept as digests and numbers, with no words of anybody.
import { createHash } from 'node:crypto'
import type { Db, Row } from '../../db/db.ts'
import type { Ctx } from '../context.ts'
import { nowAt } from './apply.ts'
import { citedCorrections, correctionsOf } from './corrected.ts'
import type { Op, Source } from './model.ts'
import { declaresAgainst, givesAddress, writesTo } from './parts.ts'
import { knownAddresses, type ProposalOp, proposalOpOf } from './proposals.ts'
import { fingerprint } from './review.ts'

const digest = (...x: unknown[]) =>
  x.length === 0 ? '' : createHash('sha256').update(JSON.stringify(x)).digest('base64url').slice(0, 16)

// `r`: its revision (0: an address). `c`: whether it is protected and the corrections about it. `m`: what people marked. The two
// are apart because the cleanup itself may take a mark off, and never a correction nor the protection.
export type State = { r: number; c: string; m: string }
export type Thing = {
  kind: 'proposal' | 'page'
  id: string
  version: string | null
  // By the id of the page; an address by `atAddress`.
  pages: Record<string, State>
  // Of a proposal, its parts that wait and were written on an older revision than their page has.
  older?: number[]
}
export const atAddress = (address: string) => `@${digest(address)}`

export const sameState = (a: State | undefined, b: State | undefined): boolean =>
  a !== undefined && b !== undefined && a.r === b.r && a.c === b.c && a.m === b.m
export const sameThing = (a: Thing, b: Thing): boolean => {
  const [x, y] = [Object.keys(a.pages), Object.keys(b.pages)]
  return (
    a.kind === b.kind &&
    a.id === b.id &&
    a.version === b.version &&
    x.length === y.length &&
    x.every((k) => sameState(a.pages[k], b.pages[k]))
  )
}

export type PageNow = {
  id: string
  address: string
  title: string
  revision: number
  state: State
  // Why a change to it waits.
  why: ('protected' | 'corrected' | 'marked')[]
  corrections: string[]
  // What `c` of its state is made of: whether it is protected, and the corrections, each with its revision.
  guard: Guarded
}
// `protected`: by whom and since when, or null. Of one that a person opened and protected again, it is another.
export type Guarded = { protected: string | null; said: string[] }
export const protectedAs = (by: string | null, at: string | null) => `${by} ${at}`
export const guardDigest = (g: Guarded) => digest(g.protected, [...new Set(g.said)].sort())

// These pages as they are now, by their id, and these addresses. Of a page that is not of the brain, nothing.
export async function pagesNow(
  ctx: Pick<Ctx, 'db' | 'clock'>,
  brainId: string,
  ids: string[],
  addresses: string[] = [],
): Promise<{ pages: Map<string, PageNow>; addresses: Map<string, State>; corrected: Set<string> }> {
  const { db } = ctx
  const rows = ids.length
    ? await db.query(
        'SELECT id, address, title, revision, protected, protected_by, protected_at::text AS since FROM pages WHERE brain_id = $1 AND id = ANY($2)',
        [brainId, ids],
      )
    : []
  const said = await correctionsOf(db, brainId, ctx.clock(), ids, addresses)
  const marks = await marksOf(db, brainId, ids)
  return {
    pages: new Map(
      rows.map((r) => {
        const id = String(r.id)
        const corrections = said.pages.get(id) ?? []
        const guard = {
          protected: r.protected
            ? protectedAs(r.protected_by as string | null, r.since as string | null)
            : null,
          said: corrections,
        }
        const mine = marks.get(id) ?? []
        return [
          id,
          {
            id,
            address: String(r.address),
            title: String(r.title),
            revision: Number(r.revision),
            state: {
              r: Number(r.revision),
              c: guardDigest(guard),
              m: mine.length ? digest(mine) : '',
            },
            why: [
              ...(r.protected ? (['protected'] as const) : []),
              ...(corrections.length ? (['corrected'] as const) : []),
              ...(mine.length ? (['marked'] as const) : []),
            ],
            corrections: corrections.map((c) => c.split(':')[0] as string),
            guard,
          },
        ]
      }),
    ),
    addresses: new Map(addresses.map((a) => [a, { r: 0, c: digest(said.addresses.get(a) ?? []), m: '' }])),
    corrected: new Set(said.addresses.keys()),
  }
}

// The two pages that a person said are different, or are fine as they are, in a mark `m`: while it stands (apply.ts,
// settledPairs), those that each was merged into since, if it was.
const pairNow = () => `wiki_health_ok m JOIN pages p ON p.id = m.page_id JOIN pages q ON q.id = m.other_page
      CROSS JOIN LATERAL (SELECT ${nowAt('p')} AS a, ${nowAt('q')} AS b) at
     WHERE m.brain_id = $1 AND m.key_name IS NULL AND at.a <> at.b AND (at.a = ANY($2) OR at.b = ANY($2))`

// What people marked as fine of each of these pages: a problem of the health, or a known debate with another.
async function marksOf(db: Db, brainId: string, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (ids.length === 0) return out
  const rows = await db.query<{ a: string; b: string | null; what: string }>(
    `SELECT page_id AS a, NULL AS b, json_build_array(kind, page_id, other_page, to_address, entry_id, marked_at)::text AS what
       FROM wiki_health_ok WHERE brain_id = $1 AND key_name IS NULL AND other_page IS NULL AND page_id = ANY($2)
     UNION ALL
     SELECT at.a, at.b, json_build_array(m.kind, m.page_id, m.other_page, m.to_address, m.entry_id, m.marked_at)::text FROM ${pairNow()}
     UNION ALL
     SELECT page_a, page_b, json_build_array('conflicts', page_a, page_b, acknowledged_at)::text
       FROM wiki_debates WHERE brain_id = $1 AND key_name IS NULL AND (page_a = ANY($2) OR page_b = ANY($2))
      ORDER BY 3`,
    [brainId, ids],
  )
  for (const r of rows)
    for (const id of new Set([r.a, r.b])) if (id) out.set(id, [...(out.get(id) ?? []), r.what])
  return out
}

export type Why = PageNow['why'][number]
// A page that a part of a proposal would write in, or whose correction or mark it goes against, and what blocks it now. Also
// an address that a correction names, when the part would give it to a page.
export type Blocked = { address: string; why: Why[] }
export type ProposalNow = {
  row: Row
  ops: ProposalOp[]
  thing: Thing
  // What blocks each of the parts that wait, by its index. None: nothing does by now.
  blocked: Map<number, Blocked[]>
  // Those that would take the correction of a person out of the sources of a page.
  drops: Set<number>
  // Those written on an older revision of their page: on which one, and which it has now.
  older: Map<number, { base: number; current: number }>
  // How many pages what waits of it writes in, and how many times, at least.
  writes: { pages: number; times: number }
}

// These proposals that wait, as they are now, by their id; one that waits no more is not here.
export async function proposalsNow(
  ctx: Pick<Ctx, 'db' | 'clock'>,
  brainId: string,
  ids: string[],
  purges: number,
): Promise<Map<string, ProposalNow>> {
  const { db } = ctx
  if (ids.length === 0) return new Map()
  const rows = await db.query(
    `SELECT p.*, a.name AS author_name FROM proposals p JOIN accounts a ON a.id = p.author_id
      WHERE p.brain_id = $1 AND p.id = ANY($2) AND p.status IN ('pending', 'partially_applied')`,
    [brainId, ids],
  )
  const ops = new Map<string, ProposalOp[]>()
  for (const r of await db.query(
    'SELECT * FROM proposal_ops WHERE proposal_id = ANY($1) ORDER BY proposal_id, idx',
    [rows.map((r) => r.id)],
  )) {
    const id = String(r.proposal_id)
    ops.set(id, [...(ops.get(id) ?? []), proposalOpOf(r)])
  }
  // Only what waits is decided with it.
  const waits = (id: unknown) => (ops.get(String(id)) ?? []).filter((o) => o.status === 'pending')
  const all = rows.flatMap((r) => waits(r.id).map((o) => o.op))
  const known = await knownAddresses(db, brainId, all)
  const at = (a: string) => known.get(a)?.pageId ?? []
  const linked = await linkedInto(
    db,
    all.flatMap((o) => (o.op === 'merge' ? at(o.from) : [])),
  )
  const others = await markedWith(
    db,
    brainId,
    all.flatMap((o) => (o.op === 'merge' || o.op === 'revert' ? writesTo(o).flatMap(at) : [])),
  )
  // The pages of a part, and which of the things that block a page count for it.
  const touches = (o: Op): { pages: string[]; for: readonly Why[] }[] => {
    const writes = writesTo(o).flatMap(at)
    const other =
      o.op === 'merge' || o.op === 'revert'
        ? writes.flatMap((p) => others.get(p) ?? [])
        : o.op === 'unlink' && o.kind === 'contradicts'
          ? [at(o.to)].flat()
          : []
    return [
      {
        pages: [
          ...writes,
          ...(o.op === 'merge' ? [at(o.from)].flat().flatMap((y) => linked.get(y) ?? []) : []),
        ],
        for: ['protected', 'corrected', 'marked'],
      },
      { pages: declaresAgainst(o).flatMap(at), for: ['corrected'] },
      { pages: other, for: ['marked'] },
    ]
  }
  const dropsOne = await dropsCorrection(ctx, brainId, all, at)
  const writesOf = (ops: Op[]) => ({
    pages: new Set(
      ops.flatMap((o) => [...writesTo(o).flatMap(at), ...(o.op === 'create' ? [`+${o.address}`] : [])]),
    ).size,
    // Each page that takes the place of others writes in those too, each time (apply.ts).
    times: ops.reduce(
      (n, o) =>
        n +
        1 +
        (o.op === 'create' ? o.links.filter((l) => l.kind === 'supersedes').length : writesTo(o).length - 1),
      0,
    ),
  })
  const gives = (o: Op) => givesAddress(o) ?? []
  const now = await pagesNow(
    ctx,
    brainId,
    [...new Set(all.flatMap((o) => touches(o).flatMap((t) => t.pages)))],
    [...new Set(all.flatMap(gives))],
  )
  return new Map(
    rows.map((row) => {
      const [id, its] = [String(row.id), ops.get(String(row.id)) ?? []]
      const pages: Record<string, State> = {}
      const blocked = new Map<number, Blocked[]>()
      const drops = new Set<number>()
      const older = new Map<number, { base: number; current: number }>()
      for (const { index, op } of waits(id)) {
        if (dropsOne(op)) drops.add(index)
        const current = op.op === 'edit' ? known.get(op.address)?.revision : undefined
        if (
          op.op === 'edit' &&
          op.baseRevision !== undefined &&
          current !== undefined &&
          current !== op.baseRevision
        )
          older.set(index, { base: op.baseRevision, current })
        const why = new Map<string, Set<Why>>()
        for (const t of touches(op))
          for (const p of t.pages) {
            const is = now.pages.get(p) as PageNow
            pages[p] = is.state
            for (const y of is.why.filter((x) => t.for.includes(x)))
              why.set(is.address, (why.get(is.address) ?? new Set()).add(y))
          }
        for (const a of [gives(op)].flat()) {
          pages[atAddress(a)] = now.addresses.get(a) as State
          if (now.corrected.has(a)) why.set(a, (why.get(a) ?? new Set()).add('corrected'))
        }
        blocked.set(
          index,
          [...why].map(([address, y]) => ({ address, why: [...y] })),
        )
      }
      return [
        id,
        {
          row,
          ops: its,
          thing: {
            kind: 'proposal',
            id,
            version: fingerprint(row, its, purges),
            pages,
            older: [...older.keys()],
          },
          blocked,
          drops,
          older,
          writes: writesOf(waits(id).map((o) => o.op)),
        },
      ]
    }),
  )
}

// Whether a part would take a live correction out of the sources of a page, each by itself. What decides is what they do when they
// are applied (apply.ts): this is to say so before.
async function dropsCorrection(
  { db, clock }: Pick<Ctx, 'db' | 'clock'>,
  brainId: string,
  ops: Op[],
  at: (address: string) => string | never[],
): Promise<(o: Op) => boolean> {
  const cites = await citedCorrections(db, brainId, clock())
  if (cites.size === 0) return () => false
  const of = (address: string) => cites.get([at(address)].flat()[0] ?? '') ?? new Set<string>()
  const back = ops.flatMap((o) => (o.op === 'revert' && of(o.address).size > 0 ? [o] : []))
  const then = new Map(
    (
      await db.query<{ page_id: string; revision: number; sources: Source[] }>(
        `SELECT r.page_id, r.revision, r.sources FROM unnest($1::text[], $2::int[]) x(page, revision)
           JOIN page_revisions r ON r.page_id = x.page AND r.revision = x.revision`,
        [back.map((o) => at(o.address)), back.map((o) => o.toRevision)],
      )
    ).map((r) => [`${r.page_id} ${r.revision}`, r.sources]),
  )
  const without = (address: string, sources: Source[]) => {
    const left = new Set(sources.flatMap((s) => ('entryId' in s ? [s.entryId] : [])))
    return [...of(address)].some((c) => !left.has(c))
  }
  return (o) => {
    if (o.op === 'edit') return o.sources !== undefined && without(o.address, o.sources)
    if (o.op === 'revert') return without(o.address, then.get(`${at(o.address)} ${o.toRevision}`) ?? [])
    if (o.op !== 'merge') return false
    const [mine, theirs] = [of(o.address), of(o.from)]
    return o.dropSources.some((s) => 'entryId' in s && theirs.has(s.entryId) && !mine.has(s.entryId))
  }
}

// The other page of each mark that a person made of two of them, for each of these.
async function markedWith(db: Db, brainId: string, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (ids.length === 0) return out
  for (const r of await db.query<{ a: string; b: string }>(
    `SELECT page_a AS a, page_b AS b FROM wiki_debates
      WHERE brain_id = $1 AND key_name IS NULL AND (page_a = ANY($2) OR page_b = ANY($2))
     UNION SELECT at.a, at.b FROM ${pairNow()}`,
    [brainId, ids],
  ))
    for (const [x, y] of [
      [r.a, r.b],
      [r.b, r.a],
    ] as const)
      out.set(x, [...(out.get(x) ?? []), y])
  return out
}

// The pages with a typed link into each of these.
async function linkedInto(db: Db, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (ids.length === 0) return out
  for (const r of await db.query<{ to: string; from: string }>(
    'SELECT DISTINCT to_page AS to, from_page AS from FROM page_links WHERE to_page = ANY($1) ORDER BY 1, 2',
    [ids],
  ))
    out.set(r.to, [...(out.get(r.to) ?? []), r.from])
  return out
}
