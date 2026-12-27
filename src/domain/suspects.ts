// The pairs of entries of a journal that may say the same (spec rsc-brain-sleep, S5), for whoever does a Sleep to read and
// join. The server decides nothing: it points at them (P2, no models).
//
// By their words: each entry of a type that is compiled gets a sketch of the words it says, 12 bands of 3 min-hashes. Two
// that share a band, of the same type, are read, and are a pair when half of the words of both or more are in the two. By
// arithmetic, a pair with 0.6 in common is found 95 times in 100, and one with 0.5, 80. Only a–z and digits make words (as
// in entries.ts), so notes in another alphabet give no pairs. With search by meaning on, those that it finds close to a new
// entry are pairs too (NEAR_SIMILARITY).
//
// Nothing is compared while somebody saves: the entry waits in entry_sketches (migration 0061), for the sweep of the server
// or for whoever opens a Sleep.
import { createHash } from 'node:crypto'
import type { Clock } from '../core/clock.ts'
import type { Db } from '../db/db.ts'
import { isCompiled } from './candidates.ts'
import { significantWords } from './entries.ts'
import { vigentEntry } from './lapse.ts'

// Fixed before measuring (P7). `inBand`: how many of a band are looked at; `read`: how many texts are read for one entry;
// `words`: the fewest an entry needs; `alike`: the words in common, of those that either says; `pairs`: for each entry.
export const SUSPECTS = { bands: 12, rows: 3, inBand: 20, read: 60, words: 5, alike: 0.5, pairs: 5 }
const AT_ONCE = 10

const wordsOf = (e: { title: string; content: string }) => significantWords(`${e.title} ${e.content}`)

const mixed = (x: number): number => {
  let h = Math.imul(x ^ (x >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

// The bands of a text of this type: the numbers under which those that are like it are looked for. None for a few words.
export function bandsOf(type: string, words: Set<string>): string[] {
  if (words.size < SUSPECTS.words) return []
  const least = new Array<number>(SUSPECTS.bands * SUSPECTS.rows).fill(0xffffffff)
  for (const w of words) {
    let h = 0x811c9dc5
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 0x01000193)
    for (let i = 0; i < least.length; i++) {
      const x = mixed(h ^ Math.imul(i + 1, 0x9e3779b1))
      if (x < (least[i] as number)) least[i] = x
    }
  }
  return Array.from({ length: SUSPECTS.bands }, (_, b) =>
    createHash('sha256')
      .update([type, b, ...least.slice(b * SUSPECTS.rows, (b + 1) * SUSPECTS.rows)].join(' '))
      .digest()
      .readBigInt64BE()
      .toString(),
  )
}

const alike = (a: Set<string>, b: Set<string>): number => {
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return both / (a.size + b.size - both)
}

type Text = { id: string; type: string; revision: number; title: string; content: string }
type Pair = { a: string; b: string; revA: number; revB: number; score: number }

// So that no index of the brain serves it (as in rarity.ts): the ids do.
const inBrain = '(e.brain_id = $1) IS TRUE'
const inForce = () => `e.state = 'active' AND e.superseded_by IS NULL AND ${isCompiled('e')}`
// They are asked for by their ids, never joined: with a band, or an entry, that most of another brain has, PostgreSQL would
// go through all the entries of the installation.
const textsOf = async (db: Db, brainId: string, ids: string[]): Promise<Text[]> =>
  ids.length === 0
    ? []
    : db.query<Text>(
        `SELECT e.id, e.type, e.revision, e.title, e.content FROM entries e
          WHERE e.id = ANY($2) AND ${inBrain} AND ${inForce()}`,
        [brainId, ids],
      )

// Keeps these pairs, if both are still as they were read. The entries are locked together, in the order of their ids, as
// whoever relates two does, and so that a purge goes before or after. Answers those that are as they were, and of the others
// asked for (`besides`), those that are still not in force.
async function keep(
  db: Db,
  brainId: string,
  read: Map<string, number>,
  pairs: Pair[],
  why: 'words' | 'meaning',
  besides: string[] = [],
): Promise<{ there: Set<string>; out: string[] }> {
  const now = await db.query<{ id: string; revision: number; now: boolean }>(
    `SELECT e.id, e.revision, (${inForce()}) AS now FROM entries e WHERE e.id = ANY($2) AND ${inBrain}
      ORDER BY e.id FOR SHARE`,
    [brainId, [...read.keys(), ...besides]],
  )
  const there = new Set(now.filter((r) => r.now && read.get(r.id) === r.revision).map((r) => r.id))
  const still = pairs
    .filter((p) => there.has(p.a) && there.has(p.b))
    .sort((x, y) => (x.a < y.a || (x.a === y.a && x.b < y.b) ? -1 : 1))
  if (still.length > 0)
    // What a Sleep left stays left while both say what they said.
    await db.query(
      `INSERT INTO entry_suspects AS s (brain_id, a, b, rev_a, rev_b, score, why)
       SELECT $1, x.a, x.b, x.rev_a, x.rev_b, x.score, $7
         FROM unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::real[]) x(a, b, rev_a, rev_b, score)
       ON CONFLICT (a, b) DO UPDATE SET rev_a = EXCLUDED.rev_a, rev_b = EXCLUDED.rev_b, score = EXCLUDED.score, why = EXCLUDED.why,
         left_at = CASE WHEN s.rev_a = EXCLUDED.rev_a AND s.rev_b = EXCLUDED.rev_b THEN s.left_at END`,
      [
        brainId,
        still.map((p) => p.a),
        still.map((p) => p.b),
        still.map((p) => p.revA),
        still.map((p) => p.revB),
        still.map((p) => p.score),
        why,
      ],
    )
  return { there, out: now.filter((r) => !r.now && !read.has(r.id)).map((r) => r.id) }
}

const inOrder = (x: Text, y: Text, score: number): Pair => {
  const [a, b] = x.id < y.id ? [x, y] : [y, x]
  return { a: a.id, b: b.id, revA: a.revision, revB: b.revision, score }
}

// Compares some of those that wait, the newest first. Null: somebody else is comparing in this brain, or it is gone.
async function compareFew(db: Db, clock: Clock, brainId: string, many: number): Promise<number | null> {
  return db.tx(async (tx) => {
    // One at a time in each brain: two at once would not see each other's bands, nor a pair between them.
    const mine = await tx.one<{ ok: boolean }>(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok',
      [`suspects:${brainId}`],
    )
    if (!mine?.ok || !(await tx.one('SELECT 1 FROM brains WHERE id = $1 FOR KEY SHARE', [brainId])))
      return null
    // Everything here is looked for by its index, and in its order. Without numbers of a table, PostgreSQL would read all of a
    // band to sort it.
    await tx.query(
      "SELECT set_config(x, 'off', true) FROM unnest(ARRAY['enable_sort', 'enable_bitmapscan', 'enable_seqscan']) x",
    )
    const waiting = (
      await tx.query<{ id: string }>(
        `SELECT entry_id AS id FROM entry_sketches WHERE brain_id = $1 AND compared_at IS NULL
          ORDER BY said_at DESC, entry_id LIMIT $2`,
        [brainId, many],
      )
    ).map((r) => r.id)
    if (waiting.length === 0) return 0
    const texts = await textsOf(tx, brainId, waiting)
    const all = new Map<string, { text: Text; words: Set<string> }>()
    const add = (t: Text) => all.set(t.id, { text: t, words: wordsOf(t) })
    texts.forEach(add)
    const bands = texts.map((t) => bandsOf(t.type, all.get(t.id)?.words as Set<string>))
    // Those that share a band with each: of this lot, and of what was compared before. The bands that one of this lot has are
    // of what it said before: they go once its entry is locked, as whoever forgets it takes the entry first.
    const with_ = texts.map(() => new Map<string, number>())
    const shares = (n: number, id: string) => {
      const m = with_[n] as Map<string, number>
      if (id !== texts[n]?.id) m.set(id, (m.get(id) ?? 0) + 1)
    }
    const here = new Map<string, string[]>()
    texts.forEach((t, n) => {
      for (const b of bands[n] as string[]) here.set(b, [...(here.get(b) ?? []), t.id])
    })
    bands.forEach((of, n) => {
      for (const b of of) for (const id of here.get(b) ?? []) shares(n, id)
    })
    for (const r of await tx.query<{ n: number; id: string }>(
      `SELECT q.n, x.entry_id AS id FROM unnest($2::int[], $3::bigint[]) q(n, band)
         CROSS JOIN LATERAL (SELECT entry_id FROM entry_bands WHERE brain_id = $1 AND band = q.band AND entry_id <> ALL($4)
                              ORDER BY entry_id LIMIT ${SUSPECTS.inBand}) x`,
      [brainId, bands.flatMap((of, n) => of.map(() => n)), bands.flat(), waiting],
    ))
      shares(r.n, r.id)
    const near = with_.map((m) =>
      [...m]
        .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
        .slice(0, SUSPECTS.read)
        .map(([id]) => id),
    )
    for (const t of await textsOf(
      tx,
      brainId,
      [...new Set(near.flat())].filter((id) => !all.has(id)),
    ))
      add(t)
    const pairs = texts.flatMap((t, n) => {
      const own = all.get(t.id)?.words as Set<string>
      return (near[n] as string[])
        .flatMap((id) => {
          const o = all.get(id)
          if (!o || o.text.type !== t.type || o.words.size < SUSPECTS.words) return []
          const score = alike(own, o.words)
          return score >= SUSPECTS.alike ? [inOrder(t, o.text, score)] : []
        })
        .sort((x, y) => y.score - x.score)
        .slice(0, SUSPECTS.pairs)
    })
    const once = [...new Map(pairs.map((p) => [`${p.a} ${p.b}`, p])).values()]
    const read = new Map(
      [...texts.map((t) => t.id), ...once.flatMap((p) => [p.a, p.b])].map((id) => [
        id,
        all.get(id)?.text.revision as number,
      ]),
    )
    const unread = waiting.filter((id) => !texts.some((t) => t.id === id))
    const { there, out } = await keep(tx, brainId, read, once, 'words', unread)
    const done = texts.flatMap((t, n) => (there.has(t.id) ? [{ ...t, bands: bands[n] as string[] }] : []))
    const ids = done.map((t) => t.id)
    const revisions = done.map((t) => t.revision)
    // The pairs of what they said before.
    for (const [side, rev] of [
      ['a', 'rev_a'],
      ['b', 'rev_b'],
    ])
      await tx.query(
        `DELETE FROM entry_suspects s WHERE s.${side} = ANY($1)
            AND s.${rev} <> (SELECT m.revision FROM unnest($1::text[], $2::int[]) m(id, revision) WHERE m.id = s.${side})`,
        [ids, revisions],
      )
    await tx.query('DELETE FROM entry_bands WHERE entry_id = ANY($1)', [waiting])
    await tx.query(
      `INSERT INTO entry_bands (brain_id, band, entry_id)
       SELECT $1, x.band, x.id FROM unnest($2::bigint[], $3::text[]) x(band, id) ON CONFLICT DO NOTHING`,
      [brainId, done.flatMap((t) => t.bands), done.flatMap((t) => t.bands.map(() => t.id))],
    )
    // What is not in force has nothing to compare: when it is again, it waits again. One that changed meanwhile waits, and one
    // that was not in force when it was to be read and is now.
    await tx.query(
      'UPDATE entry_sketches SET compared_at = $2 WHERE entry_id = ANY($1) AND compared_at IS NULL',
      [[...ids, ...out], clock()],
    )
    return waiting.length
  })
}

// Compares those that wait in a brain, up to so many or for so long, the newest first.
export async function compareSome(
  db: Db,
  clock: Clock,
  brainId: string,
  o: { entries: number; ms: number },
): Promise<void> {
  const until = performance.now() + o.ms
  for (let left = o.entries; left > 0 && performance.now() < until; ) {
    const n = await compareFew(db, clock, brainId, Math.min(AT_ONCE, left))
    if (n === null || n === 0) return
    left -= n
  }
}

// A round of the sweep: a few of each brain in turn, for so long. One that fails is left for the next round, and the others
// go on.
export async function compareRound(
  db: Db,
  clock: Clock,
  ms: number,
  failed: (err: unknown) => void = () => {},
): Promise<void> {
  const until = performance.now() + ms
  let brains = (
    await db.query<{ id: string }>(
      `SELECT b.id FROM brains b WHERE b.status = 'active'
          AND EXISTS (SELECT 1 FROM entry_sketches s WHERE s.brain_id = b.id AND s.compared_at IS NULL) ORDER BY random()`,
    )
  ).map((r) => r.id)
  while (brains.length > 0) {
    const more: string[] = []
    for (const id of brains) {
      if (performance.now() >= until) return
      try {
        if (await compareFew(db, clock, id, AT_ONCE)) more.push(id)
      } catch (err) {
        failed(err)
      }
    }
    brains = more
  }
}

// Those close in meaning to an entry just saved, that search by meaning had found already. Once the save is over: if they
// cannot be kept, it stands (db.ts).
export const keepClose = (
  db: Db,
  brainId: string,
  entryId: string,
  close: { id: string; sim: number }[],
): Promise<void> =>
  db.after((out) =>
    out.tx(async (tx) => {
      if (!(await tx.one('SELECT 1 FROM brains WHERE id = $1 FOR KEY SHARE', [brainId]))) return
      const texts = await textsOf(tx, brainId, [entryId, ...close.map((c) => c.id)])
      const own = texts.find((t) => t.id === entryId)
      if (!own) return
      const sim = new Map(close.map((c) => [c.id, c.sim]))
      const pairs = texts
        .filter((t) => t !== own)
        .map((t) => inOrder(own, t, sim.get(t.id) as number))
        .sort((x, y) => y.score - x.score)
        .slice(0, SUSPECTS.pairs)
      if (pairs.length > 0)
        await keep(tx, brainId, new Map(texts.map((t) => [t.id, t.revision])), pairs, 'meaning')
    }),
  )

// A pair to go through. `key`: the pair as both are now, which is what a Sleep leaves.
export type Suspects = { a: string; b: string; key: string; score: number; why: 'words' | 'meaning' }

// The pairs that wait in a brain, the most alike first: both in force and as they were compared, nobody having said
// anything of the two (a relation), and that no Sleep left.
export async function openPairs(db: Db, brainId: string, now: Date): Promise<Suspects[]> {
  const pairs = await db.query<{
    a: string
    b: string
    rev_a: number
    rev_b: number
    score: number
    why: Suspects['why']
  }>(
    `SELECT a, b, rev_a, rev_b, score, why FROM entry_suspects WHERE brain_id = $1 AND left_at IS NULL
      ORDER BY score DESC, a, b`,
    [brainId],
  )
  if (pairs.length === 0) return []
  const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))]
  const revision = new Map(
    (
      await db.query<{ id: string; revision: number }>(
        `SELECT e.id, e.revision FROM entries e
          WHERE e.id = ANY($2) AND ${inBrain} AND ${vigentEntry('e', '$3::timestamptz')}`,
        [brainId, ids, now],
      )
    ).map((r) => [r.id, r.revision]),
  )
  const related = new Set(
    (
      await db.query<{ a: string; b: string }>(
        `SELECT least(from_id, to_id) AS a, greatest(from_id, to_id) AS b FROM relations
          WHERE brain_id = $1 AND from_id = ANY($2)`,
        [brainId, ids],
      )
    ).map((r) => `${r.a} ${r.b}`),
  )
  return pairs
    .filter(
      (p) => revision.get(p.a) === p.rev_a && revision.get(p.b) === p.rev_b && !related.has(`${p.a} ${p.b}`),
    )
    .map((p) => ({ a: p.a, b: p.b, key: `${p.a}:${p.rev_a} ${p.b}:${p.rev_b}`, score: p.score, why: p.why }))
}

// A Sleep saw these and left them as they are (their keys): they are not given again until one of the two says something
// else. One that did meanwhile is not what it saw.
export async function leavePairs(db: Db, brainId: string, keys: string[], now: Date): Promise<void> {
  if (keys.length === 0) return
  await db.query(
    `UPDATE entry_suspects s SET left_at = $3 WHERE s.brain_id = $1 AND s.left_at IS NULL
        AND s.a || ':' || s.rev_a || ' ' || s.b || ':' || s.rev_b = ANY($2)`,
    [brainId, keys, now],
  )
}
