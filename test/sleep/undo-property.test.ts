// Undoing a whole Sleep, by property (spec rsc-brain-sleep, S9), as test/wiki/undo-property.test.ts does with one change. A
// seeded generator draws a wiki and a journal, and a Sleep over them: changes of every kind, often of the same pages, undos
// of its own changes, whole or in part and sometimes over later ones, undos of those, and entries it joins. In half of the
// seeds others write during it and after it. What was undone is sometimes restored from the history of its page, by the agent
// in the Sleep, and by a person or another agent after it. Then a person, or a key, undoes it. Whatever is drawn:
//   - with nothing after it, every page, link, address, source and entry is as before the Sleep, and undoing it again does nothing;
//   - with something after it, a refusal leaves everything as it was, to the last revision; and asked for what can be
//     undone, or told to go over what changed, every page of the Sleep is as before it, or as somebody else left it, or the
//     answer names it. No page out of the Sleep says anything else than before the undo; and between the pages that nobody
//     else wrote and that do not stay, the links, what supersedes each and what each entry loses to are as before the Sleep.
// Some are undone still open: they end there if anything was taken back, and nothing of the undo is of them.
// 40 seeds by default; SLEEP_UNDO_SEEDS=1000 for a long run (SLEEP_UNDO_FROM=501 for the second half of it), and
// SLEEP_UNDO_SEED=7 for that one alone.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from './kit.ts'

const SEEDS = Number(process.env.SLEEP_UNDO_SEEDS ?? 40)
const ONLY = Number(process.env.SLEEP_UNDO_SEED ?? 0)
const FROM = Number(process.env.SLEEP_UNDO_FROM ?? 1)
const kit = sleepKit()
const { brain, open, done, ok, propose, edit, create, entry, relate, whole, notAsWas, cole, cora, fab } = kit

type Told = { changedPages: { address: string; undone: boolean }[]; undoable: boolean }
type Page = { id: string; address: string; revision: number }
type Restore = { op: 'revert'; address: string; toRevision: number; reason: string }

describe('undoing a whole Sleep, by property (S9)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  // All there is of a wiki and of what its entries lose to, down to its revisions, its log and its evidence.
  const bytes = async (b: B) =>
    JSON.stringify(
      await Promise.all(
        [
          'SELECT to_jsonb(p) AS r FROM pages p WHERE brain_id = $1 ORDER BY id',
          'SELECT to_jsonb(l) AS r FROM page_links l WHERE brain_id = $1 ORDER BY to_jsonb(l)::text',
          'SELECT to_jsonb(a) AS r FROM page_addresses a WHERE brain_id = $1 ORDER BY address',
          'SELECT r.page_id, r.revision FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.brain_id = $1 ORDER BY 1, 2',
          'SELECT id FROM wiki_log WHERE brain_id = $1 ORDER BY id',
          'SELECT to_jsonb(c) AS r FROM wiki_changes c WHERE brain_id = $1 ORDER BY id',
          'SELECT to_jsonb(x) AS r FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id WHERE c.brain_id = $1 ORDER BY x.change_id, x.part',
          'SELECT to_jsonb(r) AS r FROM relations r WHERE brain_id = $1 ORDER BY id',
          'SELECT to_jsonb(e) AS r FROM entries e WHERE brain_id = $1 ORDER BY id',
          'SELECT to_jsonb(u) AS r FROM undone_sources u WHERE brain_id = $1 ORDER BY entry_id, change_id, part',
          'SELECT to_jsonb(s) AS r FROM sleeps s WHERE brain_id = $1',
        ].map((q) => w.db.query(q, [b.id])),
      ),
    )

  // Where others wrote too: what of all the rest is not as it was.
  const restAsItWas = async (o: {
    b: B
    sleep: { id: string; openedAt: string }
    was: Map<string, string>
    pre: Map<string, string>
    leftBefore: string[]
    linked: string[]
    stays: string[]
    out: { overwritten?: { address: string }[] }
    where: string
  }) => {
    const { b, sleep, was, pre, where } = o
    const ids = async (sql: string, ...params: unknown[]) =>
      new Set((await w.db.query(sql, params)).map((x) => String(x.id)))
    const its = await ids('SELECT unnest(page_ids) AS id FROM sleeps WHERE id = $1', sleep.id)
    const byOthers = await ids(
      `SELECT DISTINCT r.page_id AS id FROM page_revisions r JOIN pages p ON p.id = r.page_id
        WHERE p.brain_id = $1 AND r.author_id = ANY($2) AND r.kind <> 'undo' AND r.created_at > $3`,
      b.id,
      [cora.id, fab.id],
      sleep.openedAt,
    )
    const said = await ids(
      'SELECT to_id AS id FROM relations WHERE brain_id = $1 AND created_by = $2 AND created_at > $3',
      b.id,
      cora.id,
      sleep.openedAt,
    )
    const address = new Map(
      (await w.db.query('SELECT id, address FROM pages WHERE brain_id = $1', [b.id])).map((x) => [
        String(x.id),
        String(x.address),
      ]),
    )
    const told = [...o.stays, ...(o.out.overwritten ?? []).map((x) => x.address)]
    const theirs = new Set([
      ...byOthers,
      ...o.leftBefore,
      ...[...address].filter(([, a]) => told.includes(a)).map(([id]) => id),
    ])
    type Says = { links?: string[] | null; by?: string | null }
    const read = (s: string | undefined): Says => (s === undefined ? {} : (JSON.parse(s) as Says))
    const text = (s: string | undefined) => JSON.stringify({ ...read(s), links: null })
    const links = (all: Map<string, string>) =>
      [...all]
        .flatMap(([id, says]) => (read(says).links ?? []).map((l) => [id, ...l.split(' ')] as string[]))
        // Those into a page that was linked by the undo of somebody else are theirs; what it says and what it links to is not.
        .filter(
          ([from, , to]) =>
            !theirs.has(String(from)) && !theirs.has(String(to)) && !o.linked.includes(String(to)),
        )
        .map((l) => l.join(' '))
        .sort()
    const end = await whole(b)
    assert.deepEqual(links(end), links(was), `${where}\nlinks`)
    for (const [id, says] of end) {
      if (id.startsWith('ent_')) {
        // Nor when what it lost to loses to it since, through any other: that would be a circle.
        const back = read(was.get(id)).by
        // Only for what others said, and then it loses to nothing.
        let at = back
        let others = false
        const passed = new Set<string>()
        while (at && at !== id && !passed.has(at)) {
          passed.add(at)
          if (said.has(at)) others = true
          at = read(end.get(at)).by
        }
        assert.ok(!at || !passed.has(at), `${where}\na circle from ${id}`)
        if (said.has(id)) continue
        const alone = (s: string | undefined) => JSON.stringify({ ...read(s), by: null })
        if (back && at === id) {
          assert.ok(others, `${where}\nentry ${id}: a circle that nobody else made`)
          assert.deepEqual(
            [alone(says), read(says).by ?? null],
            [alone(was.get(id)), null],
            `${where}\nentry ${id}`,
          )
        } else assert.equal(says, was.get(id), `${where}\nentry ${id}`)
        continue
      }
      if (!its.has(id)) assert.equal(text(says), text(pre.get(id)), `${where}\n${address.get(id)}, not of it`)
      const before = read(was.get(id)).by ?? null
      if (its.has(id) && !theirs.has(id) && !theirs.has(String(before)))
        assert.equal(read(says).by ?? null, before, `${where}\nwhat supersedes ${address.get(id)}`)
    }
  }

  it(`${ONLY || SEEDS} seeds: as before it, or the answer says which are not`, async () => {
    const n = {
      clean: 0,
      refused: 0,
      partial: 0,
      over: 0,
      ownUndos: 0,
      joins: 0,
      changes: 0,
      stay: 0,
      restoredIn: 0,
      restoredAfter: 0,
      stillOpen: 0,
    }
    for (let seed = ONLY || FROM; seed <= (ONLY || SEEDS); seed++) {
      // mulberry32: every draw uses all the bits.
      let state = seed * 7919
      const rnd = (k: number) => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) % k
      }
      const pick = <T>(xs: T[]): T => xs[rnd(xs.length)] as T
      w.advance(61_000)
      const b = await brain()
      await kit.letWrite(b, cole.key)
      await kit.letWrite(b, fab.key)
      const entries: string[] = []
      for (let i = 0; i < 4; i++) entries.push(await entry(b, cora.key, `Note ${i} of ${b.slug}`))
      for (let i = 0; i < 6; i++)
        await kit.byHand(
          b,
          create(`p/${i}`, {
            body: `Text ${i}, see [[p/${rnd(6)}]].`,
            sources: rnd(2) ? [{ entryId: pick(entries) }] : [],
          }),
        )
      for (let i = 0; i < 4; i++) {
        const [from, to] = [rnd(6), rnd(6)]
        const kind = pick(['related', 'depends-on', 'part-of', 'contradicts'])
        if (from !== to)
          await kit.byHand(b, { op: 'link', address: `p/${from}`, kind, to: `p/${to}`, reason: 'R.' })
      }
      const live = () =>
        w.db.query<Page>(
          `SELECT id, address, revision FROM pages p WHERE brain_id = $1 AND status NOT IN ('retired', 'superseded')
              AND EXISTS (SELECT 1 FROM page_addresses a WHERE a.page_id = p.id AND a.address = p.address) ORDER BY address`,
          [b.id],
        )
      const linksOf = async (p: Page) =>
        w.db.query<{ kind: string; to: string }>(
          `SELECT l.kind, t.address AS to FROM page_links l JOIN pages t ON t.id = l.to_page WHERE l.from_page = $1 ORDER BY 2, 1`,
          [p.id],
        )
      const kinds = ['related', 'depends-on', 'part-of', 'contradicts', 'supersedes']
      let made = 0
      // An operation on one of these pages, which are not used again in the same change.
      const draw = async (free: Page[]): Promise<Json | null> => {
        const take = () => free.splice(rnd(free.length), 1)[0] as Page
        if (free.length < 2) return null
        const what = pick([
          'edit',
          'edit',
          'edit',
          'link',
          'link',
          'unlink',
          'merge',
          'move',
          'status',
          'create',
        ])
        const p = take()
        const reason = 'R.'
        made += 1
        switch (what) {
          case 'link':
            return { op: 'link', address: p.address, kind: pick(kinds), to: pick(free).address, reason }
          case 'unlink': {
            const out = (await linksOf(p)).filter((l) => l.kind !== 'mentions')
            return out.length ? { op: 'unlink', address: p.address, ...pick(out), reason } : null
          }
          case 'merge': {
            const from = take().address
            return {
              op: 'merge',
              address: p.address,
              from,
              baseRevision: p.revision,
              body: `Both ${made}.`,
              reason,
            }
          }
          case 'move': {
            // Sometimes to an address that another page had, and has no more.
            const free = await w.db.query<{ address: string }>(
              `SELECT address FROM pages p WHERE brain_id = $1
                  AND NOT EXISTS (SELECT 1 FROM page_addresses a WHERE a.brain_id = p.brain_id AND a.address = p.address) ORDER BY 1`,
              [b.id],
            )
            const to = free.length > 0 && rnd(3) > 0 ? pick(free).address : `m/${made}`
            return { op: 'move', address: p.address, to, reason }
          }
          case 'status':
            return { op: 'status', address: p.address, status: pick(['stale', 'current', 'retired']), reason }
          case 'create':
            return create(`n/${made}`, {
              body: `Made ${made} [[${pick(free).address}]].`,
              sources: [{ entryId: pick(entries) }],
              links: rnd(2) ? [{ kind: pick(kinds.slice(0, 3)), to: p.address }] : [],
            })
          default:
            return {
              ...edit(p.address, p.revision, `Words ${made} [[${pick(free).address}]].`),
              ...(rnd(2) ? { sources: [{ entryId: pick(entries) }] } : {}),
            }
        }
      }

      // A page of a change of the Sleep that was undone, restored as that change had left it.
      const restore = async (sleepId: string): Promise<Restore | null> => {
        const back = await w.db.query<{ address: string; n: number }>(
          `SELECT p.address, x.revision_after AS n FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id
             JOIN pages p ON p.id = x.page_id JOIN page_addresses a ON a.page_id = p.id AND a.address = p.address
            WHERE c.sleep_id = $1 AND x.state = 'undone' ORDER BY p.address, x.revision_after`,
          [sleepId],
        )
        if (back.length === 0) return null
        const { address, n } = pick(back)
        return { op: 'revert', address, toRevision: n, reason: 'R.' }
      }
      const others = rnd(2) === 0
      // What some of the entries lose to from before.
      for (let i = 0; i < 2; i++) {
        const [x, y] = [pick(entries), pick(entries)]
        if (x !== y) await relate(b, cora.key, x, y)
        w.advance(1000)
      }
      const was = await whole(b)
      const { sleep } = await open(b, cole.key)
      const steps: string[] = []
      for (let i = 0, many = 2 + rnd(8); i < many; i++) {
        w.advance(1000)
        if (others && rnd(6) === 0) {
          const op = await draw(await live())
          const path = `/v1/brains/${b.slug}/wiki/changes`
          if (op)
            steps.push(
              `meanwhile ${(await w.callWeb(cora.web, 'POST', path, op)).status} ${JSON.stringify(op)}`,
            )
        }
        const what = rnd(10)
        if (what < 6) {
          const free = await live()
          const ops: Json[] = []
          for (let k = 0, m = 1 + rnd(3); k < m; k++) {
            const op = await draw(free)
            if (op) ops.push(op)
          }
          if (ops.length === 0) continue
          const r = await propose(b, cole.key, ops)
          steps.push(`${r.status} ${JSON.stringify(ops)}`)
          if (r.status === 201) n.changes += 1
        } else if (what < 9) {
          const mine = await w.db.query<{ id: string; parts: number[] }>(
            `SELECT c.id, array_agg(x.part ORDER BY x.part) AS parts FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id
              WHERE c.sleep_id = $1 AND x.state = 'applied' GROUP BY c.id, c.sleep_order ORDER BY c.sleep_order DESC`,
            [sleep.id],
          )
          if (mine.length === 0) continue
          const c = rnd(2) ? (mine[0] as (typeof mine)[number]) : pick(mine)
          const o: Json = {
            ...(rnd(3) === 0 ? { parts: [pick(c.parts)] } : {}),
            ...(rnd(2) ? { overwrite: (await live()).map((p) => p.address) } : {}),
          }
          const r = await kit.undoChange(c.id, cole.key, o)
          steps.push(`${r.status} undo ${c.id} ${JSON.stringify(o)}`)
          if (r.status === 200) n.ownUndos += 1
          const op = rnd(3) === 0 ? await restore(sleep.id) : null
          if (op) {
            const back = await propose(b, cole.key, [op])
            steps.push(`${back.status} ${JSON.stringify(op)}`)
            if (back.status === 201) n.restoredIn += 1
          }
        } else {
          const [x, y] = [pick(entries), pick(entries)]
          if (x === y) continue
          const r = await relate(b, cole.key, x, y)
          steps.push(`${r.status} join`)
          if (r.status === 201) n.joins += 1
        }
      }
      const stillOpen = rnd(5) === 0
      if (stillOpen) n.stillOpen += 1
      else await done(sleep.id, cole.key)
      const howMany = async () =>
        (await w.db.query('SELECT 1 FROM wiki_changes WHERE sleep_id = $1', [sleep.id])).length
      const kept = await howMany()

      // What others do after it. `leftBefore`: the pages that a person who undid a change was told keep another's.
      const leftBefore: string[] = []
      // And those it went over: «overwrite» leaves the links into them as they are, and that is theirs.
      const linked: string[] = []
      if (others)
        for (let i = 0, many = 1 + rnd(3); i < many; i++) {
          w.advance(1000)
          if (rnd(5) === 0) {
            const [x, y] = [pick(entries), pick(entries)]
            if (x !== y) await relate(b, cora.key, x, y)
            continue
          }
          if (rnd(3) === 0) {
            const mine = await w.db.query(
              'SELECT id FROM wiki_changes WHERE sleep_id = $1 ORDER BY sleep_order',
              [sleep.id],
            )
            if (mine.length > 0) {
              const pages = await live()
              const { id } = pick(mine)
              const r = await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${id}/undo`, {
                overwrite: pages.map((p) => p.address),
              })
              steps.push(`later ${r.status} undo ${r.text}`)
              if (r.status === 200)
                for (const x of await w.db.query(
                  'SELECT page_id FROM wiki_change_parts WHERE change_id = $1',
                  [id],
                ))
                  linked.push(String(x.page_id))
              for (const x of (r.body.overwritten ?? []) as { address: string; leftAsIs: string[] }[])
                if (x.leftAsIs.includes('addresses'))
                  leftBefore.push(...pages.filter((p) => p.address === x.address).map((p) => p.id))
            }
            const op = rnd(5) ? await restore(sleep.id) : null
            if (op) {
              const back = await (rnd(2)
                ? w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/wiki/changes`, op)
                : kit.write(b, fab.key, [op]))
              steps.push(`later ${back.status} ${JSON.stringify(op)}`)
              if (back.status < 300) n.restoredAfter += 1
            }
            continue
          }
          // Sometimes a page goes to the address of another of the same change, that the Sleep made and took away.
          const next =
            rnd(2) === 0
              ? await w.db.query<{ address: string; to: string }>(
                  `SELECT DISTINCT p.address, g.address AS to FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id AND x.created
                     JOIN pages g ON g.id = x.page_id AND g.status = 'retired' JOIN wiki_change_parts y ON y.change_id = c.id
                     JOIN pages p ON p.id = y.page_id JOIN page_addresses a ON a.page_id = p.id AND a.address = p.address
                    WHERE c.sleep_id = $1 AND NOT EXISTS (SELECT 1 FROM page_addresses f WHERE f.brain_id = c.brain_id AND f.address = g.address)
                    ORDER BY 1, 2`,
                  [sleep.id],
                )
              : []
          const op = next.length > 0 ? { op: 'move', ...pick(next), reason: 'R.' } : await draw(await live())
          if (op)
            steps.push(
              `later ${(await w.callWeb(cora.web, 'POST', `/v1/brains/${b.slug}/wiki/changes`, op)).status} ${JSON.stringify(op)}`,
            )
        }
      w.advance(1000)
      const where = `seed ${seed}\n${steps.join('\n')}\n`

      const key = rnd(3) === 0 ? fab.key : null
      const undo = (o: Json = {}) =>
        key ? w.call(key, 'POST', `/v1/sleeps/${sleep.id}/undo`, o) : kit.undoSleep(sleep.id, o)
      // What a curator is told of it: which of its pages are as before it, and whether there is anything left to undo.
      const told = async () => {
        const log = await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/wiki/log?limit=200`)
        const t = (ok(log).sleeps as Record<string, Told>)[sleep.id]
        // One that is no more is named by the address it had: when another page has it now, nobody knows which of them it is.
        const shared = new Set(
          (
            await w.db.query(
              'SELECT address FROM pages WHERE brain_id = $1 GROUP BY address HAVING count(*) > 1',
              [b.id],
            )
          ).map((x) => String(x.address)),
        )
        const pages = (t?.changedPages ?? []).filter((p) => !shared.has(p.address))
        return t && { undone: new Map(pages.map((p) => [p.address, p.undone])), undoable: t.undoable }
      }
      // Who has each address, and what each page is at.
      const held = async () =>
        new Map(
          (
            await w.db.query<{ address: string; id: string; revision: number }>(
              'SELECT a.address, p.id, p.revision FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1',
              [b.id],
            )
          ).map((x) => [x.address, x]),
        )
      const heldBefore = await held()
      const now = await bytes(b)
      const pre = await whole(b)
      const first = await told()
      // One told as before it says what it said then: its links are of the pages at the other end too.
      const words = (says: string | undefined) => {
        const { title, summary, body, status } = JSON.parse(says ?? '{"gone":0}') as Json
        return [title, summary, body, status]
      }
      const idOf = async (address: string) =>
        String(
          (await w.db.one('SELECT id FROM pages WHERE brain_id = $1 AND address = $2', [b.id, address]))?.id,
        )
      const asWas = async (address: string, says: Map<string, string>) => {
        const id = await idOf(address)
        assert.deepEqual(words(says.get(id)), words(was.get(id)), `${where}${address}, told as before it`)
      }
      if (!others) for (const [a, undone] of first?.undone ?? []) if (undone) await asWas(a, pre)
      let r = await undo()
      if (!others) assert.equal(r.status, 200, `${where}${r.text}`)
      if (r.status !== 200) {
        assert.equal(r.status, 409, `${where}${r.text}`)
        assert.equal(r.body.error?.code, 'undo_conflict', `${where}${r.text}`)
        assert.equal(await bytes(b), now, `${where}a refusal changed something`)
        n.refused += 1
        const overwrite = ((r.body.error as unknown as Json).pages as { address: string }[]).map(
          (p) => p.address,
        )
        const over = rnd(2) === 0
        r = await undo({ partial: true, ...(over ? { overwrite } : {}) })
        assert.equal(r.status, 200, `${where}${r.text}`)
        n[over ? 'over' : 'partial'] += 1
      } else n.clean += 1
      const out = ok(r) as unknown as {
        alreadyUndone?: true
        notUndone?: { address: string }[]
        overwritten?: { address: string; leftAsIs: string[] }[]
        stillRelated?: Json[]
        undone?: Json[]
      }
      const stays = (out.notUndone ?? []).map((x) => x.address)
      // Nothing left to undo is what was told, page by page.
      if (out.alreadyUndone)
        assert.deepEqual(
          [first?.undoable ?? false, [...(first?.undone.values() ?? [])].every(Boolean)],
          [false, true],
          `${where}told as there, and nothing to undo`,
        )
      // No address goes from a page that was not written.
      const heldNow = await held()
      for (const [address, x] of heldBefore) {
        if (heldNow.get(address)?.id === x.id) continue
        const at = await w.db.one('SELECT revision FROM pages WHERE id = $1', [x.id])
        assert.notEqual(at?.revision, x.revision, `${where}${address} is taken from a page that stays`)
      }
      const unsaid = await w.db.query("SELECT 1 FROM relations WHERE sleep_id = $1 AND status = 'rejected'", [
        sleep.id,
      ])
      const any = Boolean(out.undone?.length || unsaid.length)
      const ended = (await kit.row(sleep.id)).state
      assert.deepEqual([ended, await howMany()], [!stillOpen ? 'closed' : any ? 'left' : 'open', kept], where)
      n.stay += stays.length
      const then = await whole(b)
      const its = await w.db.query<{ id: string; address: string }>(
        'SELECT id, address FROM pages WHERE id = ANY(SELECT unnest(page_ids) FROM sleeps WHERE id = $1)',
        [sleep.id],
      )
      // Those that say what others wrote since it began, now or put back.
      const theirs = new Set(
        (
          await w.db.query(
            `WITH RECURSIVE said AS (
               SELECT r.page_id, r.kind, r.restores, r.created_at FROM pages p JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision
                WHERE p.id = ANY($1)
               UNION ALL
               SELECT r.page_id, r.kind, r.restores, r.created_at FROM said s JOIN page_revisions r ON r.page_id = s.page_id AND r.revision = s.restores)
             SELECT page_id AS id FROM said WHERE restores IS NULL AND kind = 'direct' AND created_at > $2`,
            [its.map((p) => p.id), sleep.openedAt],
          )
        ).map((x) => String(x.id)),
      )
      // Those told as they were before it are those that the answer does not name. It may name one that is as it was, when a
      // change of it that the Sleep itself undid cannot be undone with the rest.
      const t = await told()
      for (const [a, undone] of t?.undone ?? []) {
        const mine = !theirs.has(await idOf(a))
        if (!undone) assert.ok(stays.includes(a), `${where}${a}, told as not undone: ${r.text}`)
        else if (stays.includes(a) && mine) await asWas(a, then)
      }
      if (!others) {
        assert.deepEqual(stays, [], where)
        assert.deepEqual(await notAsWas(b, was), [], where)
      } else {
        // Each page of the Sleep that the answer does not name says what it said, where it was. Its links may lead to those
        // that stay, and be written by others.
        const own = (says: string | undefined, loose: boolean) => {
          if (says === undefined) return 'none'
          const { links: _l, by: _b, ...rest } = JSON.parse(says) as Json
          // One that the Sleep made is retired: with an address of others, it is there to read.
          if (loose && rest.status === 'retired') return 'none'
          if (loose) delete rest.addresses
          return 'gone' in rest ? 'none' : JSON.stringify(rest)
        }
        // An address that others gave it stays, and is said: here, or to who undid that change before.
        const kept = new Set([
          ...(out.overwritten ?? []).flatMap((x) => (x.leftAsIs.includes('addresses') ? [x.address] : [])),
          ...its.filter((p) => leftBefore.includes(p.id)).map((p) => p.address),
        ])
        for (const p of its)
          if (!stays.includes(p.address) && !theirs.has(p.id))
            assert.equal(
              own(then.get(p.id), kept.has(p.address)),
              own(was.get(p.id), kept.has(p.address)),
              `${where}${p.address}, not named: ${r.text}`,
            )
        await restAsItWas({ b, sleep, was, pre, leftBefore, linked, stays, out, where: `${where}${r.text}` })
      }
      if (stays.length === 0 && !out.alreadyUndone) {
        const again = await undo()
        assert.equal(again.text, JSON.stringify({ alreadyUndone: true }), `${where}${r.text}`)
      }
      // A button that is offered does something, and what is not offered would do nothing.
      if (t) {
        const more = ok(await kit.undoSleep(sleep.id, { partial: true, overwrite: stays })) as {
          alreadyUndone?: true
          undone?: { address: string }[]
          separated?: Json[]
        }
        if (t.undoable) assert.ok(!more.alreadyUndone, `${where}${r.text}\noffered, and does nothing`)
        else
          assert.deepEqual(
            [more.undone?.filter((x) => t.undone.get(x.address) === false) ?? [], more.separated ?? []],
            [[], []],
            `${where}${r.text}\nnot offered`,
          )
      }
    }
    assert.deepEqual(await recount(w.db), [])
    process.stdout.write(`# undoing a Sleep: ${JSON.stringify(n)}\n`)
    if (!ONLY)
      for (const k of [
        'clean',
        'refused',
        'partial',
        'over',
        'ownUndos',
        'joins',
        'restoredIn',
        'restoredAfter',
        'stillOpen',
      ] as const)
        assert.ok(n[k] > 0, `no ${k}`)
  })
})
