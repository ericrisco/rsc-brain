// The turn of a brain's wiki: one writer at a time, held until its transaction ends.
//
// THE ORDER of locks, for everyone (review of v0.10.0, F1). Two that lock the same things in different orders wait for
// each other for ever, and PostgreSQL ends one of them with an error:
//   1. The turn, before any row. Everything that writes the wiki takes it first: keeping, undoing, proposing, deciding,
//      withdrawing, writing with a key or by hand, protecting, debates, both purges.
//   2. Then the change or the proposal, the brain, the permission of the key, the request key and the pages.
// What takes no turn (the settings of the wiki, the journal, the members) locks the brain before what is under it. The
// purge of a page writes the row of the brain itself, so it locks it right after the turn, while it holds nothing else:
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
export async function takeWikiTurn(ctx: Ctx, by: keyof typeof BRAIN_OF, value: string): Promise<void> {
  const brain = await ctx.db.one<{ id: string }>(BRAIN_OF[by], [value])
  if (brain && (await roleIn(ctx.db, ctx.who, brain.id))) await wikiTurn(ctx.db, brain.id)
}
