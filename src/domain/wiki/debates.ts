// A known debate (e2e finding, health): two pages that contradict each other on purpose, such as two papers that
// disagree, are not a problem to settle. A curator, as a person in the web, marks the pair as known; it then
// leaves the health problems and the cleanup an agent is asked for, and shows in a list of its own. Unmarking it
// brings it back as a contradiction.
import { invalid } from '../../core/errors.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { emit } from '../events.ts'
import { unmark } from './health-ok.ts'
import { webOnly } from './review.ts'
import { inTurn } from './turn.ts'
import { forgetUndone } from './undone.ts'

export async function setDebate(
  ctx: Ctx,
  slug: string,
  o: { a: string; b: string; known: boolean },
): Promise<{ a: string; b: string; known: boolean }> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      webOnly(c)
      await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    })
    // An address may be an old one: the page is what it resolves to.
    const resolve = async (address: string) =>
      db.one<{ id: string }>(
        'SELECT page_id AS id FROM page_addresses WHERE brain_id = $1 AND address = $2',
        [brain.id, address],
      )
    const first = await resolve(o.a)
    const second = await resolve(o.b)
    if (!first || !second || first.id === second.id)
      throw invalid(
        'Name two different pages of this brain.',
        'Send the addresses of the two pages as "a" and "b".',
      )
    const linked = await db.one(
      `SELECT 1 FROM page_links WHERE brain_id = $1 AND kind = 'contradicts'
          AND ((from_page = $2 AND to_page = $3) OR (from_page = $3 AND to_page = $2))`,
      [brain.id, first.id, second.id],
    )
    if (!linked)
      throw invalid(
        'These two pages are not linked as contradicting each other.',
        'Mark a debate only between pages with a "contradicts" link.',
      )
    // The pair is kept smaller id first, as the database orders them (its collation, not the program's).
    const pair = [brain.id, first.id, second.id]
    // What an agent had said gives way to a person.
    const agents = await db.one(
      `SELECT 1 FROM wiki_debates WHERE brain_id = $1 AND page_a = least($2::text, $3::text)
          AND page_b = greatest($2::text, $3::text) AND key_name IS NOT NULL`,
      pair,
    )
    if (o.known && agents) await unmark(c, brain.id, 'conflicts', [first.id], [second.id], 'again', null)
    if (o.known) await forgetUndone(c, brain.id, 'conflicts', [first.id], [second.id])
    const changed = o.known
      ? await db.one(
          `INSERT INTO wiki_debates (brain_id, page_a, page_b, acknowledged_by, acknowledged_at)
           VALUES ($1, least($2::text, $3::text), greatest($2::text, $3::text), $4, $5)
           ON CONFLICT DO NOTHING RETURNING page_a`,
          [...pair, ctx.who.accountId, ctx.clock()],
        )
      : await unmark(c, brain.id, 'conflicts', [first.id], [second.id], 'unmarked', null)
    if (changed)
      await emit(db, c, {
        brainId: brain.id,
        kind: 'wiki.changed',
        label: `${o.known ? 'Marked' : 'Unmarked'} debate: ${o.a}, ${o.b}`,
      })
    return { a: o.a, b: o.b, known: o.known }
  })
}
