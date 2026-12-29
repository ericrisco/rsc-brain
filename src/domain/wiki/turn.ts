// The turn of a brain's wiki: one writer at a time, held until its transaction ends.
//
// THE ORDER of locks, for everyone (review of v0.10.0, F1). Two that lock the same things in different orders wait for
// each other for ever, and PostgreSQL ends one of them with an error:
//   1. The turn, before any row. Everything that writes the wiki takes it first: keeping, undoing, proposing, deciding,
//      withdrawing, writing with a key or by hand, protecting, debates, the purges (an entry's too: it writes in the
//      proposals that cite it), opening, ending and undoing a Sleep (sleep.ts, undo-sleep.ts), and deleting the brain.
//   2. Then the brain, and after it whatever is of it: the change or the proposal, the permission of the key, the
//      request key, the pages, the entries, the sessions (and then the Sleep of one), the trail. A change or a proposal
//      may be locked just before the brain, but only with the turn, which nobody else has. Undoing a Sleep that is open ends
//      it first (its session, and then the Sleep), and takes every page and every entry of all its changes at once, in the
//      order of their ids, before it writes in the first.
// Whoever says what a session used or misled it (spec learning-memory C2) moves the counts of several pages and entries
// and writes nothing in the wiki: it shares the turn (sharedTurn). They go on side by side, the pages first and then the
// entries, each in the order of their ids (lockItems, in evidence.ts); who writes the wiki waits for them, and they for
// it, because it takes its pages and what they cite as it goes, in no order.
// What takes no turn (the settings of the wiki, the journal, the members, the sessions, the sweeps) locks the brain
// before what is under it: whoever compares the entries (suspects.ts), the entries in the order of their ids, and then what
// it writes of them; whoever looks at whether a Sleep is due (sleep-due.ts), the state of the Sleeps of the brain and nothing
// else. A purge writes the row of the brain itself, right after the turn, while it holds nothing else
// (purgeTurn): whoever has the brain ends first, and whoever comes later waits. It takes it the way that lets others
// go on adding rows of the brain — the trail of a read, a vector of meaning — so a purge never stops the reads.
//
// Nobody waits for the turn to be told no: who may do it is asked before, and asked again inside, because it may have
// been taken back meanwhile. And nobody waits for ever: past TURN.waitMs the answer is «busy» (db.ts).
import type { Db } from '../../db/db.ts'
import type { Brain, Ctx } from '../context.ts'

// Tests make it shorter.
export const TURN = { waitMs: 15_000 }

const limit = (db: Db, ms: number) => db.query("SELECT set_config('lock_timeout', $1, true)", [String(ms)])
const take = (db: Db, brainId: string) =>
  db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`wiki:${brainId}`])

export async function wikiTurn(db: Db, brainId: string): Promise<void> {
  // For the rest of the transaction: with the turn, no other lock is waited for longer either.
  await limit(db, TURN.waitMs)
  await take(db, brainId)
}

// For whoever waits for others before the turn too, and may have somebody waiting behind (deleting a brain): TURN.waitMs is
// for all its waits together, each asked with what the ones before left. What it does between them is not counted. From
// then on no other lock is waited for longer than what is left.
export type Wait = <T>(lock: () => Promise<T>) => Promise<T>
export async function oneLimit(db: Db): Promise<{ wait: Wait; turn: (brainId: string) => Promise<unknown> }> {
  let left = TURN.waitMs
  await limit(db, left)
  const wait: Wait = async (lock) => {
    const from = performance.now()
    const out = await lock()
    // Never 0, which is no limit at all.
    left = Math.max(1, Math.floor(left - (performance.now() - from)))
    await limit(db, left)
    return out
  }
  return { wait, turn: (brainId) => wait(() => take(db, brainId)) }
}

// Whether the caller may do it, and what they do it on: asked first with no lock, so a refusal takes no turn and an
// outsider learns nothing from the wait; then the turn; then again, locking what it reads. It says too whether something
// was purged from this wiki while it waited: what they send was written before that, and may quote what is gone.
export async function inTurn<T extends { brain: Brain }>(
  ctx: Ctx,
  may: (lock: boolean) => Promise<T>,
  // `notes`: what they send holds words of theirs, which may quote an entry too.
  o: { notes?: boolean } = {},
): Promise<T & { purged: boolean }> {
  const { brain } = await may(false)
  const purges = () => (o.notes ? allPurges(ctx.db, brain.id) : wikiPurges(ctx.db, brain.id))
  const before = await purges()
  await wikiTurn(ctx.db, brain.id)
  const at = await may(true)
  return { ...at, purged: (await purges()) !== before }
}

// The same for whoever shares the turn. `notes`: what they send holds words of theirs, which may quote what was purged
// while it waited, a page or an entry.
export async function sharedTurn<T extends { brain: Brain }>(
  ctx: Ctx,
  may: (lock: boolean) => Promise<T>,
  o: { notes: boolean },
): Promise<T & { purged: boolean }> {
  const { brain } = await may(false)
  const purges = async () => (o.notes ? allPurges(ctx.db, brain.id) : null)
  const before = await purges()
  await ctx.db.query("SELECT set_config('lock_timeout', $1, true)", [String(TURN.waitMs)])
  await ctx.db.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [`wiki:${brain.id}`])
  const at = await may(true)
  return { ...at, purged: (await purges()) !== before }
}

// The same with the entries purged from its journal.
export async function allPurges(db: Db, brainId: string): Promise<number> {
  const r = await db.one<{ n: string }>(
    `SELECT wiki_purges + (SELECT count(*) FROM entries WHERE brain_id = $1 AND state = 'purged') AS n
       FROM brains WHERE id = $1`,
    [brainId],
  )
  return Number(r?.n ?? 0)
}

// How many times text was purged from a brain's wiki, a page or a proposal: whoever wrote something before one of them
// writes it again after looking.
export async function wikiPurges(db: Db, brainId: string): Promise<number> {
  return Number((await db.one('SELECT wiki_purges FROM brains WHERE id = $1', [brainId]))?.wiki_purges ?? 0)
}

// Every purge of the wiki starts here: the turn, then the row of the brain, which it counts in.
export async function purgeTurn(db: Db, brainId: string): Promise<void> {
  await wikiTurn(db, brainId)
  await db.query('UPDATE brains SET wiki_purges = wiki_purges + 1 WHERE id = $1', [brainId])
}

// The entries a change cites, or that were collected for it, are compiled (B1 CA23). They are taken in the order of their
// ids, as whoever relates two of them does.
export async function markCompiled(db: Db, brainId: string, ids: Iterable<string>): Promise<void> {
  const all = [...ids]
  if (all.length === 0) return
  await db.query(
    `UPDATE entries SET compiled = true WHERE id IN (
       SELECT id FROM entries WHERE brain_id = $1 AND id = ANY($2) ORDER BY id FOR NO KEY UPDATE)`,
    [brainId, all],
  )
}
