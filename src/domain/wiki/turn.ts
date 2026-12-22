// The turn of a brain's wiki: one writer at a time, held until its transaction ends.
//
// THE ORDER of locks, for everyone (review of v0.10.0, F1). Two that lock the same things in different orders wait for
// each other for ever, and PostgreSQL ends one of them with an error:
//   1. The turn, before any row. Everything that writes the wiki takes it first: keeping, undoing, proposing, deciding,
//      withdrawing, writing with a key or by hand, protecting, debates, both purges.
//   2. Then the change or the proposal, the brain, the permission of the key, the request key and the pages.
// What takes no turn (the settings of the wiki, the journal, the members) locks the brain before what is under it. The
// purges write the row of the brain itself, so they do it right after the turn, while they hold nothing else (purgeTurn):
// whoever has the brain ends first, and whoever comes later waits.
import { roleIn } from '../../auth/principal.ts'
import type { Db } from '../../db/db.ts'
import type { Ctx } from '../context.ts'

export const wikiTurn = (db: Db, brainId: string) =>
  db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`wiki:${brainId}`])

const BRAIN_OF = {
  slug: 'SELECT id FROM brains WHERE slug = $1',
  change: 'SELECT brain_id AS id FROM wiki_changes WHERE id = $1',
  proposal: 'SELECT brain_id AS id FROM proposals WHERE id = $1',
}

// The turn of the brain that has this address, this change or this proposal. Someone outside it takes none, so they
// never wait for it nor learn from the wait that it exists; what they asked for refuses them right after, as always.
// It says whether something was purged from this wiki while it waited: what they send was written before that, and may
// quote what is gone.
export async function takeWikiTurn(
  ctx: Ctx,
  by: keyof typeof BRAIN_OF,
  value: string,
): Promise<{ purged: boolean }> {
  const { db } = ctx
  const brain = await db.one<{ id: string }>(BRAIN_OF[by], [value])
  if (!brain || !(await roleIn(db, ctx.who, brain.id))) return { purged: false }
  const before = await wikiPurges(db, brain.id)
  await wikiTurn(db, brain.id)
  return { purged: (await wikiPurges(db, brain.id)) !== before }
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
