// Undoing a cleanup with permission, by property (spec rsc-brain-cleanup-with-permission, L9). A seeded generator draws a wiki
// where people protected, corrected and marked things, proposals that wait, and a cleanup with permission for all of it that
// changes pages in every way, approves and returns, and in some seeds undoes changes of its own. Whatever is drawn, once a
// person undoes it: every page, link, address, source and protection, and every mark, with who made it, when and why, is as
// before; and every proposal that waited waits as before, but those it approved, which stay decided. Undoing it again does
// nothing.
// 25 seeds by default; CLEANUP_UNDO_SEEDS=500 for a long run (CLEANUP_UNDO_FROM=251 for the second half of it), and
// CLEANUP_UNDO_SEED=7 for that one alone.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const SEEDS = Number(process.env.CLEANUP_UNDO_SEEDS ?? 25)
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
      'SELECT id, protected, protected_by FROM pages WHERE brain_id = $1 AND protected ORDER BY id',
      [b.id],
    )
  const endedOf = async (b: B) =>
    (
      await w.db.query(
        'SELECT kind, page_id, other_page, marked_at, key_name, why FROM wiki_health_ended WHERE brain_id = $1 ORDER BY 1, 2, 3, 4',
        [b.id],
      )
    ).map((r) => JSON.stringify(r))
  const proposals = async (b: B): Promise<Map<string, string>> =>
    new Map(
      (
        await w.db.query(
          `SELECT p.id, json_build_object('status', p.status, 'comment', p.comment, 'by', p.decided_by, 'at', p.decided_at,
                    'ops', (SELECT json_agg(json_build_array(o.status, o.op) ORDER BY o.idx) FROM proposal_ops o WHERE o.proposal_id = p.id))::text AS says
             FROM proposals p WHERE p.brain_id = $1`,
          [b.id],
        )
      ).map((r) => [String(r.id), String(r.says)]),
    )

  it(`${ONLY || SEEDS} seeds: all is as before it`, async (t) => {
    const n = {
      changed: 0,
      blocked: 0,
      held: 0,
      approved: 0,
      returned: 0,
      marks: 0,
      merges: 0,
      ownUndos: 0,
      refused: 0,
    }
    for (let seed = ONLY || FROM; seed <= (ONLY || SEEDS); seed++) {
      let state = seed * 7919
      const rnd = (k: number) => {
        state = (state + 0x6d2b79f5) | 0
        let x = Math.imul(state ^ (state >>> 15), 1 | state)
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
        return ((x ^ (x >>> 14)) >>> 0) % k
      }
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
        await kit.propose(b, cole.key, await Promise.all(Array.from({ length: 1 + rnd(2) }, drawOp)))
      }
      const [was, marks, guards, ended, waited] = [
        await kit.whole(b),
        await marksOf(b),
        await protection(b),
        await endedOf(b),
        await proposals(b),
      ]

      const names = (await live()).map((p) => p.address).slice(0, 20)
      const allow = async () => {
        w.advance(1000)
        const l = await list(b, names, key)
        // Most of it, and sometimes all.
        const all = [...l.proposals, ...l.pages].map((x) => x.id)
        const items = rnd(3) ? all.filter(() => rnd(5) > 0) : 'all'
        return kit.tryClean(b, { list: l.list.id, items }, key)
      }
      const opened = await allow()
      if (opened.status === 400) continue
      const { session, id } = ok(opened).sleep as { session: string; id: string }
      const settle = (r: Call): boolean => {
        assert.ok(r.status < 500, `${where}: ${r.text}`)
        if (r.status >= 300) n.refused++
        return r.status < 300
      }
      const undos: string[] = []
      for (let step = 0; step < 6 + rnd(5); step++) {
        w.advance(1000)
        const what = rnd(10)
        const waiting = [...(await proposals(b))].filter(
          ([p, says]) => waited.has(p) && /"status" : "(pending|partially_applied)"/.test(says),
        )
        if (what < 5) {
          const r = await inIt(
            b,
            session,
            await Promise.all(Array.from({ length: 1 + rnd(2) }, drawOp)),
            {},
            key,
          )
          if (settle(r)) {
            n.held += (r.body.held as unknown[]).length
            if (r.body.undo) undos.push(String(r.body.undo))
          }
        } else if (what < 8 && waiting.length) {
          const [p] = pick(waiting)
          const how = pick(['approve', 'approve', 'return'] as const)
          const old = (waited.get(p)?.match(/"op": "edit"/) ?? []).length > 0
          const ops = (JSON.parse(waited.get(p) as string) as { ops: [string, Json][] }).ops
          const reviewed = ops.flatMap(([s, o], i) => (s === 'pending' && o.op === 'edit' ? [i] : []))
          const r = await decide(
            p,
            how,
            session,
            how === 'approve' && old ? { baseReviewed: reviewed } : {},
            key,
          )
          if (settle(r)) {
            n[how === 'approve' ? 'approved' : 'returned']++
            if (r.body.undo) undos.push(String(r.body.undo))
          }
        } else if (what >= 8 && standing && undos.length) {
          if (settle(await kit.undoChange(pick(undos), key, { session }))) n.ownUndos++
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
      n.blocked += (
        await w.db.query(
          "SELECT 1 FROM cleanup_permit_items i JOIN cleanup_permits p ON p.id = i.permit_id WHERE p.brain_id = $1 AND i.outcome = 'changed'",
          [b.id],
        )
      ).length
      if ((await kit.notAsWas(b, was)).length) n.changed++
      if (rnd(3)) await kit.done(id, key)
      w.advance(1000)
      const out = ok(await kit.undoSleep(id))

      assert.deepEqual(await kit.notAsWas(b, was), [], `${where}: ${JSON.stringify(out)}`)
      assert.deepEqual(await marksOf(b), marks, `${where}: marks`)
      assert.deepEqual(await protection(b), guards, `${where}: protection`)
      assert.deepEqual(await endedOf(b), ended, `${where}: the marks that ended`)
      const now = await proposals(b)
      for (const [p, says] of waited) {
        const is = String(now.get(p))
        if (/"status" : "approved"/.test(is)) continue
        assert.equal(is, says, `${where}: ${p}`)
      }
      assert.equal(ok(await kit.undoSleep(id)).alreadyUndone, true, where)
      assert.deepEqual(await kit.notAsWas(b, was), [], where)
    }
    t.diagnostic(JSON.stringify(n))
    if (!ONLY && SEEDS - FROM >= 24)
      for (const [what, times] of Object.entries(n)) assert.ok(times > 0, `nothing drew "${what}"`)
  })
})
