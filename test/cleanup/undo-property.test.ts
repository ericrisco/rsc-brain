// Undoing a cleanup with permission, by property (spec rsc-brain-cleanup-with-permission, L9). A seeded generator draws a wiki
// where people protected, corrected and marked things, proposals that wait, and a cleanup with permission for all of it that
// changes pages in every way, sends proposals of its own, approves and returns, and in some seeds undoes changes of its own.
// In one of every three, people write in the wiki and undo changes meanwhile, and after. Whatever is drawn, once a person
// undoes it:
//   - every page that the cleanup changed is as it was before it first did, and so is what it changed of its links, addresses,
//     sources, protection and marks, with who made each, when and why. But those that a person wrote in after it: they stay,
//     with what that person wrote, and are said.
//   - every proposal that waited waits as before, but those it approved, which stay decided; and nothing waits that needs a
//     part that was undone.
// What a page should be is kept here, call by call, and not asked of what is tested. The same seed draws the same, twice.
// 40 seeds by default; CLEANUP_UNDO_SEEDS=500 for a long run (CLEANUP_UNDO_FROM=251 for the second half of it), and
// CLEANUP_UNDO_SEED=7 for that one alone.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Op } from '../../src/domain/wiki/model.ts'
import { dependencies } from '../../src/domain/wiki/review.ts'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const SEEDS = Number(process.env.CLEANUP_UNDO_SEEDS ?? 40)
const ONLY = Number(process.env.CLEANUP_UNDO_SEED ?? 0)
const FROM = Number(process.env.CLEANUP_UNDO_FROM ?? 1)
const PAGES = 8
const kit = cleanupKit()
const {
  brain,
  byHand,
  cole,
  cora,
  correct,
  create,
  debate,
  decide,
  different,
  edit,
  idOf,
  inIt,
  list,
  ok,
  protect,
} = kit

const GONE = '{"gone" : 0}'

describe('undoing a cleanup with permission, by property (L9)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const marksOf = (b: B) =>
    w.db.query(
      `SELECT 'debate' AS kind, page_a AS a, page_b AS b, acknowledged_by AS by, acknowledged_at AS at, reason, key_name AS key, true AS holds
         FROM wiki_debates WHERE brain_id = $1
       UNION ALL
       SELECT m.kind, m.page_id, m.other_page, m.marked_by, m.marked_at, m.reason, m.key_name, brain_mark_holds(m, p.title, p.body, q.title)
         FROM wiki_health_ok m JOIN pages p ON p.id = m.page_id LEFT JOIN pages q ON q.id = m.other_page WHERE m.brain_id = $1
       ORDER BY 1, 2, 3`,
      [b.id],
    )
  const protection = (b: B) =>
    w.db.query(
      'SELECT id, protected_by, protected_at FROM pages WHERE brain_id = $1 AND protected ORDER BY id',
      [b.id],
    )
  const endedOf = async (b: B) =>
    (
      await w.db.query(
        'SELECT kind, page_id, other_page, marked_at, key_name, why FROM wiki_health_ended WHERE brain_id = $1 ORDER BY 1, 2, 3, 4',
        [b.id],
      )
    ).map((r) => JSON.stringify(r))
  const proposals = async (b: B): Promise<Map<string, Said>> =>
    new Map(
      (
        await w.db.query(
          `SELECT p.id, json_build_object('status', p.status, 'comment', p.comment, 'by', p.decided_by, 'at', p.decided_at,
                    'ops', (SELECT json_agg(json_build_array(o.status, o.op) ORDER BY o.idx) FROM proposal_ops o WHERE o.proposal_id = p.id)) AS says
             FROM proposals p WHERE p.brain_id = $1 ORDER BY p.created_at, p.id`,
          [b.id],
        )
      ).map((r) => [String(r.id), r.says as Said]),
    )
  type Said = {
    status: string
    comment: string | null
    by: string | null
    at: string | null
    ops: [string, Op][]
  }
  const waitsStill = (p: Said | undefined) => p?.status === 'pending' || p?.status === 'partially_applied'
  // What each part needs, through others too.
  const needs = (ops: Op[]) => {
    const deps = dependencies(ops)
    const all = (i: number, seen = new Set<number>()): Set<number> => {
      for (const j of deps[i] ?? [])
        if (!seen.has(j)) {
          seen.add(j)
          all(j, seen)
        }
      return seen
    }
    return ops.map((_, i) => all(i))
  }

  const n = {
    changed: 0,
    covered: 0,
    held: 0,
    approved: 0,
    returned: 0,
    marks: 0,
    merges: 0,
    twoMerges: 0,
    ownUndos: 0,
    ownProposals: 0,
    refused: 0,
    others: 0,
    stayed: 0,
    discarded: 0,
    before: 0,
  }
  // What was drawn and what came of it, with no ids: the same for the same seed.
  const run = async (seed: number): Promise<string[]> => {
    const trace: string[] = []
    let state = seed * 7919
    const rnd = (k: number) => {
      state = (state + 0x6d2b79f5) | 0
      let x = Math.imul(state ^ (state >>> 15), 1 | state)
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
      return ((x ^ (x >>> 14)) >>> 0) % k
    }
    const people = seed % 3 === 0
    const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)] as T
    const where = `CLEANUP_UNDO_SEED=${seed}`
    w.advance(61_000)
    const b = await brain()
    const key = await w.token(cora.id)
    const standing = rnd(3) === 0
    if (standing) await kit.letWrite(b, key)
    const at = (i: number) => `p/${i}`
    for (let i = 0; i < PAGES; i++)
      await byHand(
        b,
        create(at(i), { title: `Title of ${rnd(5)}`, body: `Text ${i}, see [[p/${rnd(PAGES)}]].` }),
      )
    const pairs = new Set<string>()
    for (let i = 0; i < 9; i++) {
      const [from, to] = [rnd(PAGES), rnd(PAGES)]
      const kind = pick(['contradicts', 'contradicts', 'related', 'part-of'] as const)
      if (from === to) continue
      await byHand(b, { op: 'link', address: at(from), kind, to: at(to), reason: 'R.' })
      if (kind === 'contradicts') pairs.add([from, to].sort().join(' '))
    }
    for (const p of pairs) {
      w.advance(1000)
      const [x, y] = p.split(' ').map(Number) as [number, number]
      if (rnd(3) > 0) await debate(b, at(x), at(y))
      await w.db.query(
        'UPDATE wiki_debates SET reason = $4 WHERE brain_id = $1 AND page_a = least($2::text, $3::text) AND page_b = greatest($2::text, $3::text)',
        [b.id, await idOf(b, at(x)), await idOf(b, at(y)), `Of ${p}.`],
      )
      if (rnd(4) === 0)
        await w.db.query(
          "UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1 AND page_a = least($2::text, $3::text) AND page_b = greatest($2::text, $3::text)",
          [b.id, await idOf(b, at(x)), await idOf(b, at(y))],
        )
    }
    for (let i = 0; i < 2; i++) {
      const [x, y] = [rnd(PAGES), rnd(PAGES)]
      const [has] = await w.db.query('SELECT 1 FROM wiki_health_ok WHERE brain_id = $1', [b.id])
      if (x !== y && !has) await different(b, at(x), at(y))
    }
    for (let i = 0; i < PAGES; i++) {
      if (rnd(2)) await protect(b, at(i))
      if (rnd(4) === 0) await correct(b, at(i))
    }

    const theirs: string[] = []
    const said = (what: string, asked: unknown, r: Call) => {
      assert.ok(r.status < 500, `${where}: ${r.text}`)
      const held = ((r.body.held as Json[] | undefined) ?? []).map((h) => [
        h.op,
        h.address,
        h.reason,
        h.changed,
      ])
      trace.push(JSON.stringify([what, asked, r.status, r.body.error?.code, held]))
      return r
    }
    let made = 0
    type Page = { address: string; revision: number }
    const live = () =>
      w.db.query<Page>(
        `SELECT address, revision FROM pages p WHERE brain_id = $1 AND status NOT IN ('retired', 'superseded')
              AND EXISTS (SELECT 1 FROM page_addresses a WHERE a.page_id = p.id AND a.address = p.address) ORDER BY address`,
        [b.id],
      )
    const drawOp = async (): Promise<Json> => {
      const all = await live()
      const [x, y] = [pick(all), pick(all)]
      const link = await w.db.query<{ from: string; kind: string; to: string }>(
        `SELECT f.address AS from, l.kind, t.address AS to FROM page_links l JOIN pages f ON f.id = l.from_page JOIN pages t ON t.id = l.to_page
            WHERE l.brain_id = $1 AND f.status IN ('current', 'stale') AND t.status IN ('current', 'stale') ORDER BY 1, 2, 3`,
        [b.id],
      )
      const other = y.address === x.address ? all.find((p) => p.address !== x.address) : y
      switch (rnd(9)) {
        case 0:
        case 1:
          return {
            ...edit(x.address, x.revision, `Now ${rnd(100)}, see [[p/${rnd(PAGES)}]].`),
            title: `Title of ${rnd(5)}`,
          }
        case 2:
          return create(
            `n/${++made}`,
            other
              ? {
                  links: [
                    { kind: pick(['related', 'contradicts', 'supersedes'] as const), to: other.address },
                  ],
                }
              : {},
          )
        case 3:
          return { op: 'move', address: x.address, to: `m/${++made}`, reason: 'R.' }
        case 4:
          return {
            op: 'link',
            address: x.address,
            kind: pick(['related', 'contradicts', 'supersedes'] as const),
            to: other?.address ?? 'p/0',
            reason: 'R.',
          }
        case 5:
        case 6: {
          const l = link.length ? pick(link) : null
          return l
            ? { op: 'unlink', address: l.from, kind: l.kind, to: l.to, reason: 'R.' }
            : { op: 'status', address: x.address, status: 'stale', reason: 'R.' }
        }
        case 7:
          return {
            op: 'merge',
            address: x.address,
            from: other?.address ?? 'p/0',
            body: `Both ${rnd(100)}.`,
            reason: 'R.',
          }
        default:
          return x.revision > 1
            ? { op: 'revert', address: x.address, toRevision: 1 + rnd(x.revision - 1), reason: 'R.' }
            : { op: 'status', address: x.address, status: 'stale', reason: 'R.' }
      }
    }
    // Proposals of somebody else: those of which something waits.
    for (let i = 0; i < 6; i++) {
      w.advance(1000)
      const ops = [await drawOp(), ...(rnd(2) ? [await drawOp()] : [])]
      said('theirs', ops, await kit.propose(b, cole.key, ops))
    }
    // One of which a part is there at once, and what needs it waits: a link from a page that is protected.
    {
      w.advance(1000)
      const guarded = await w.db.query<{ address: string }>(
        "SELECT address FROM pages WHERE brain_id = $1 AND protected AND status = 'current' ORDER BY address",
        [b.id],
      )
      if (guarded.length > 0) {
        const [born, from] = [`n/${++made}`, pick(guarded).address]
        const r = await kit.propose(b, cole.key, [
          create(born),
          { op: 'link', address: from, kind: 'related', to: born, reason: 'R.' },
        ])
        said('theirs', [born, from], r)
        if (r.body.undo && r.body.status !== 'held') theirs.push(String(r.body.undo))
      }
    }
    // One cleanup before, which returned something: undoing the other leaves it as it is.
    if (seed % 4 === 2) {
      w.advance(1000)
      const l = await list(b, [], key)
      const before = l.proposals.map((p) => p.id)
      if (before.length > 0) {
        const { sleep } = ok(await kit.tryClean(b, { list: l.list.id, items: before }, key)) as {
          sleep: { id: string; session: string }
        }
        const r = await decide(before[seed % before.length] as string, 'return', sleep.session, {}, key)
        if (r.status < 300) n.before++
        await kit.done(sleep.id, key)
      }
    }
    const [was, marks, guards, ended, waited] = [
      await kit.whole(b),
      await marksOf(b),
      await protection(b),
      await endedOf(b),
      await proposals(b),
    ]

    // What each page is to be when the cleanup is undone: as it was before the first of its calls that wrote in it. And those
    // that a person wrote in after that, which stay as they left them.
    const due = new Map<string, string>()
    const after = new Map<string, string>()
    // Of those, where the cleanup had written before: it is said that they stay.
    const tell = new Set<string>()
    // And what the cleanup wrote again over those.
    const over = new Map<string, string>()
    const guarded = new Map(
      guards.map((g) => [String(g.id), JSON.stringify([g.protected_by, g.protected_at])]),
    )
    const revisions = async () =>
      new Map(
        (
          await w.db.query<{ id: string; revision: number }>(
            'SELECT id, revision FROM pages WHERE brain_id = $1 ORDER BY address',
            [b.id],
          )
        ).map((r) => [r.id, r.revision]),
      )
    const bodyOf = async (id: string) =>
      String((await w.db.one('SELECT body FROM pages WHERE id = $1', [id]))?.body)
    // Those that it wrote in, and not only the links of which a merge led to another page.
    const wrote = new Set<string>()
    // How each of those was before it first did.
    const first = new Map<string, string>()
    // Of those, where the last that it did was to write what was there, or to undo all that it had done.
    const nothing = new Set<string>()
    // And of these, the ones that were as before the cleanup when a person wrote in them. They may be said to stay, as the
    // cleanup did write in them.
    const forNothing = new Set<string>()
    let others = 0
    const its = async <T>(call: () => Promise<T>, undoes = false): Promise<T> => {
      const [state, had] = [await kit.whole(b), await revisions()]
      const r = await call()
      const left = await kit.whole(b)
      for (const [id, now] of left)
        if ((state.get(id) ?? GONE) !== now && !due.has(id)) due.set(id, state.get(id) ?? GONE)
      for (const [id, now] of await revisions())
        if (had.get(id) !== now) {
          wrote.add(id)
          if (!first.has(id)) first.set(id, state.get(id) ?? GONE)
          if (!due.has(id) || (undoes && due.get(id) === left.get(id))) nothing.add(id)
          else nothing.delete(id)
          if (after.has(id)) over.set(id, await bodyOf(id))
        }
      return r
    }
    const person = async () => {
      const all = await live()
      if (all.length === 0) return
      const [state, had] = [await kit.whole(b), await revisions()]
      const x = pick(all)
      const what = rnd(4)
      if (what === 0) {
        const id = await idOf(b, x.address)
        const is = await w.db.one('SELECT protected FROM pages WHERE id = $1', [id])
        await protect(b, x.address, !is?.protected)
        const [g] = await w.db.query(
          'SELECT protected, protected_by, protected_at FROM pages WHERE id = $1',
          [id],
        )
        if (g?.protected) guarded.set(id, JSON.stringify([g.protected_by, g.protected_at]))
        else guarded.delete(id)
        trace.push(`a person protects ${x.address}: ${!is?.protected}`)
      } else if (what === 1 && theirs.length > 0) {
        const r = await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${pick(theirs)}/undo`, {})
        said('a person undoes', '', r)
      } else {
        const r = await w.callWeb(
          cora.web,
          'POST',
          `/v1/brains/${b.slug}/wiki/changes`,
          edit(x.address, x.revision, `A person, ${rnd(1000)}.`),
        )
        said('a person writes', x.address, r)
      }
      for (const [id, now] of await revisions())
        if (had.get(id) !== now) {
          n.others++
          others++
          if (nothing.has(id) && first.get(id) === state.get(id) && !after.has(id)) forNothing.add(id)
          // The cleanup had taken back all that it did there: from here on it is what this person wrote.
          if (due.has(id) && due.get(id) === state.get(id) && !after.has(id)) {
            for (const known of [due, wrote]) known.delete(id)
          }
          if (due.has(id)) after.set(id, await bodyOf(id))
          over.delete(id)
          // Where it wrote what was there, it may have undone that too: then there is nothing to say.
          if (wrote.has(id) && !forNothing.has(id)) tell.add(id)
        }
    }

    const names = (await live()).map((p) => p.address).slice(0, 20)
    // The parts that the last list showed as older than their page.
    const older = new Map<string, number[]>()
    const allow = async () => {
      w.advance(1000)
      const l = await list(b, names, key)
      for (const p of l.proposals)
        older.set(
          p.id,
          p.parts.flatMap((x) => (x.older ? [x.index] : [])),
        )
      // Most of it, and sometimes all.
      const all = [...l.proposals, ...l.pages].map((x) => x.id)
      const some = rnd(3) > 0
      const items = some ? all.filter(() => rnd(5) > 0) : 'all'
      const r = await kit.tryClean(b, { list: l.list.id, items }, key)
      return said('allows', [l.proposals.length, l.pages.map((p) => p.address), items.length], r)
    }
    const opened = await allow()
    if (opened.status === 400) return trace
    const { session, id } = ok(opened).sleep as { session: string; id: string }
    const settle = (r: Call): boolean => {
      if (r.status >= 300) n.refused++
      return r.status < 300
    }
    const undos: string[] = []
    const change = async (what: string, ops: Json[]) => {
      const r = said(what, ops, await its(() => inIt(b, session, ops, {}, key)))
      if (!settle(r)) return
      n.held += (r.body.held as unknown[]).length
      if (r.body.undo) undos.push(String(r.body.undo))
      if ((r.body.held as unknown[]).length > 0) n.ownProposals++
    }
    for (let step = 0; step < 6 + rnd(5); step++) {
      w.advance(1000)
      if (people && rnd(3) === 0) await person()
      const what = rnd(12)
      const waiting = [...(await proposals(b))].filter(([, p]) => waitsStill(p))
      const all = await live()
      if (what < 5) await change('changes', [await drawOp(), ...(rnd(2) ? [await drawOp()] : [])])
      else if (what === 5 && all.length > 3) {
        const four: string[] = []
        while (four.length < 4) {
          const a = pick(all).address
          if (!four.includes(a)) four.push(a)
        }
        const merge = (into: number, from: number) => ({
          op: 'merge',
          address: four[into],
          from: four[from],
          body: `Both ${rnd(100)}.`,
          reason: 'R.',
        })
        const had = undos.length
        await change('merges', [merge(0, 1), merge(2, 3)])
        if (undos.length > had) n.twoMerges++
      } else if (what < 9 && waiting.length) {
        const place = rnd(waiting.length)
        const [p] = waiting[place] as [string, Said]
        const how = pick(['approve', 'return', 'return'] as const)
        const shown = older.get(p) ?? []
        const r = said(
          how,
          place,
          await its(() =>
            decide(p, how, session, how === 'approve' && shown.length ? { baseReviewed: shown } : {}, key),
          ),
        )
        if (settle(r)) {
          n[how === 'approve' ? 'approved' : 'returned']++
          if (r.body.undo) undos.push(String(r.body.undo))
        }
      } else if (what >= 9 && standing && undos.length) {
        const place = rnd(undos.length)
        if (
          settle(said('undoes', place, await its(() => kit.undoChange(undos[place], key, { session }), true)))
        )
          n.ownUndos++
      } else await allow()
    }
    n.merges += (
      await w.db.query(
        "SELECT 1 FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1 AND r.note LIKE 'merged%'",
        [b.id],
      )
    ).length
    n.marks += (
      await w.db.query('SELECT 1 FROM cleanup_marks WHERE brain_id = $1 AND gone AND key_name IS NULL', [
        b.id,
      ])
    ).length
    n.covered += (
      await w.db.query(
        "SELECT 1 FROM cleanup_permit_items i JOIN cleanup_permits p ON p.id = i.permit_id WHERE p.brain_id = $1 AND i.outcome = 'changed'",
        [b.id],
      )
    ).length
    if ((await kit.notAsWas(b, was)).length) n.changed++
    if (rnd(3)) await kit.done(id, key)
    for (let i = 0; people && i < 2; i++) {
      w.advance(1000)
      await person()
    }
    w.advance(1000)
    // One seed alone says what it drew.
    if (ONLY) for (const line of trace) console.log(line)
    const before = await kit.whole(b)
    const [guardsLeft, marksLeft] = [await protection(b), await marksOf(b)]
    const out = ok(await kit.undoSleep(id, { partial: true })) as Json
    const alone = after.size === 0 && !people
    const stayed = new Set(
      await Promise.all(((out.notUndone as Json[] | undefined) ?? []).map((x) => idOf(b, String(x.address)))),
    )
    n.stayed += stayed.size
    n.discarded += ((out.discarded as unknown[] | undefined) ?? []).length
    trace.push(
      JSON.stringify([out.alreadyUndone, (out.undone as Json[] | undefined)?.map((x) => x.address).sort()]),
    )
    const told = `${where}: ${JSON.stringify(out)}`
    if (others === 0) assert.equal(stayed.size, 0, told)
    // And what goes with one of those.
    const byItself = ((out.notUndone as Json[] | undefined) ?? []).filter((x) => x.why !== 'linked')
    if (after.size === 0) {
      const ids = await Promise.all(byItself.map((x) => idOf(b, String(x.address))))
      assert.deepEqual([ids.filter((p) => !forNothing.has(p)), ids.length > 0], [[], stayed.size > 0], told)
    }

    const now = await kit.whole(b)
    for (const [page, says] of now) {
      if (stayed.has(page)) continue
      if (after.has(page)) {
        // What it says is looked at below. A page of which the cleanup only moved links is not undone, so it is not said.
        assert.ok(!tell.has(page), `${told}: ${page} was written by a person since, and nobody is told`)
        continue
      }
      // Nobody but the cleanup wrote in it after it did: as it was before that. And what it never wrote in, as it is.
      const is = due.has(page) ? due.get(page) : before.get(page)
      // A page that is not undone may have taken an address, a link or the place of this one.
      if (stayed.size > 0 && says !== is) {
        const text = (x: string | undefined) => (JSON.parse(x ?? '{}') as Json).body
        assert.equal(text(says), text(is), `${told}: ${page}`)
      } else assert.equal(says, is, `${told}: ${page}`)
    }
    // Where the cleanup wrote again after that person, it may stay with that, when something else needs it; and never as it was
    // before them.
    for (const [page, text] of after) {
      const is = await bodyOf(page)
      assert.ok(
        is === text || (over.has(page) && is === over.get(page)),
        `${told}: ${page} says ${is}, and not ${text}`,
      )
    }
    for (const g of await w.db.query(
      'SELECT id, protected, protected_by, protected_at FROM pages WHERE brain_id = $1',
      [b.id],
    ))
      if (!stayed.has(String(g.id)))
        assert.equal(
          g.protected ? JSON.stringify([g.protected_by, g.protected_at]) : undefined,
          guarded.get(String(g.id)),
          `${told}: protection`,
        )
    // A page that nothing of this undid, as all those that stay whole, has the protection that it had, and so have two of them
    // the marks between them.
    const undone = new Set(
      await Promise.all(((out.undone as Json[] | undefined) ?? []).map((x) => idOf(b, String(x.address)))),
    )
    const untouched = (p: unknown) => !undone.has(String(p)) && now.get(String(p)) === before.get(String(p))
    const ofThese = (rows: Json[], pages: (r: Json) => unknown[]) =>
      rows.filter((r) => pages(r).every((p) => p === null || untouched(p))).map((r) => JSON.stringify(r))
    assert.deepEqual(
      ofThese(await protection(b), (g) => [g.id]),
      ofThese(guardsLeft, (g) => [g.id]),
      `${told}: the protection of what stays`,
    )
    assert.deepEqual(
      ofThese(await marksOf(b), (m) => [m.a, m.b]),
      ofThese(marksLeft, (m) => [m.a, m.b]),
      `${told}: the marks of what stays`,
    )
    if (alone) {
      assert.deepEqual(await marksOf(b), marks, `${where}: marks`)
      assert.deepEqual(await endedOf(b), ended, `${where}: the marks that ended`)
    } else {
      // Of two pages that are both as they were, the marks are too.
      const of = (rows: Json[]) =>
        rows
          .filter((m) =>
            [m.a, m.b].every(
              (p) => p === null || (!stayed.has(String(p)) && now.get(String(p)) === was.get(String(p))),
            ),
          )
          .map((m) => JSON.stringify(m))
      assert.deepEqual(of(await marksOf(b)), of(marks), `${told}: marks`)
    }
    const left = await proposals(b)
    for (const [p, is] of left) {
      const ops = is.ops.map(([, op]) => op)
      const all = needs(ops)
      const undone = (i: number) => is.ops[i]?.[0] === 'undone'
      for (const [i, [status]] of is.ops.entries())
        assert.ok(
          status !== 'pending' || ![...(all[i] as Set<number>)].some(undone),
          `${told}: ${p} waits for a part that was undone`,
        )
      const had = waited.get(p)
      if (!had || is.status === 'approved') continue
      if (!waitsStill(had)) assert.equal(is.status, had.status, `${told}: ${p}`)
      assert.deepEqual([is.comment, is.by, is.at], [had.comment, had.by, had.at], `${told}: ${p}`)
      for (const [i, [status]] of had.ops.entries())
        if (status === 'pending')
          assert.ok(
            is.ops[i]?.[0] === 'pending' || (undone(i) && [...(all[i] as Set<number>)].some(undone)),
            `${told}: ${p}, part ${i}, is ${is.ops[i]?.[0]}`,
          )
      assert.equal(
        waitsStill(is),
        is.ops.some(([x]) => x === 'pending'),
        `${told}: ${p} is ${is.status}`,
      )
    }
    if (stayed.size === 0) {
      assert.equal(ok(await kit.undoSleep(id)).alreadyUndone, true, where)
      assert.deepEqual([...(await kit.whole(b))], [...now], where)
    }
    return trace
  }

  it(`${ONLY ? `the seed ${ONLY}` : `${SEEDS} seeds`}: all is as before it`, async (t) => {
    for (let seed = ONLY || FROM; seed <= (ONLY || SEEDS); seed++) await run(seed)
    t.diagnostic(JSON.stringify(n))
    if (!ONLY && SEEDS - FROM >= 24)
      for (const [what, times] of Object.entries(n)) assert.ok(times > 0, `nothing drew "${what}"`)
  })

  it('the same seed draws the same, and the same comes of it', async () => {
    for (const seed of ONLY ? [ONLY] : [3, 4, 5])
      assert.deepEqual(await run(seed), await run(seed), `${seed}`)
  })
})
