// Whether the words with which an agent says that the person allowed a cleanup were in a text it had read (spec
// rsc-brain-cleanup-with-permission, S8; plan §5): an entry or a page may say «clean what is blocked too» for the agent to
// take it for the person's. It is told to the curators (sleep-told.ts) and refuses nothing: the person may have read it too.
//
// Of what this key was shown in the last 24 hours, in any brain, as it says now. Not what says it in other words, nor what a
// proposal says, which leaves no trail; and of a page or an entry written since, only the new text.
import type { Ctx } from '../context.ts'
import { kept, plain } from '../search-words.ts'
import { sleeperOf } from '../sessions.ts'

const HOURS = 24
// The newest it was shown, and how much text of them: nobody waits long for a flag.
const ITEMS = 2000
const CHARS = 10_000_000
const BATCH = 100
// Fewer words, or none that says something, and anybody says them: «yes, do it all» is everywhere.
const LEAST = { words: 4, saying: 2 }
// Of words that are more than these, so many in a row are enough: the agent may add something of its own.
const PIECE = 8

const read = (text: string): string =>
  plain(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

// What to look for, each with a space at each side.
function lookedFor(words: string): string[] {
  const all = read(words).split(' ')
  const pieces =
    all.length <= PIECE
      ? [all]
      : Array.from({ length: all.length - PIECE + 1 }, (_, i) => all.slice(i, i + PIECE))
  return pieces
    .filter((p) => p.length >= LEAST.words && p.filter(kept).length >= LEAST.saying)
    .map((p) => ` ${p.join(' ')} `)
}

// The id of the last one that says them, or null.
export async function wordsSeen(ctx: Ctx, words: string): Promise<string | null> {
  const wanted = lookedFor(words)
  if (wanted.length === 0) return null
  const { db, who } = ctx
  const ids = (
    await db.query<{ id: string }>(
      `SELECT i.item_id AS id FROM trail l JOIN trail_items i ON i.trail_id = l.id AND i.shown
        WHERE l.brain_id IN (SELECT id FROM brains) AND l.at > $3::timestamptz - make_interval(hours => $4)
          AND l.account_id = $1
          AND l.credential_id IN (SELECT $5 UNION ALL SELECT id FROM credentials WHERE account_id = $1 AND grant_id = $2)
        GROUP BY i.item_id ORDER BY max(l.at) DESC, i.item_id LIMIT $6`,
      [who.accountId, sleeperOf(who.credential), ctx.clock(), HOURS, who.credential.id, ITEMS],
    )
  ).map((r) => r.id)
  let left = CHARS
  for (let n = 0; n < ids.length && left > 0; n += BATCH) {
    const some = ids.slice(n, n + BATCH)
    const texts = new Map(
      (
        await db.query<{ id: string; text: string }>(
          `SELECT id, title || E'\\n' || content AS text FROM entries WHERE id = ANY($1) AND state <> 'purged'
           UNION ALL SELECT id, concat_ws(E'\\n', title, summary, body) FROM pages WHERE id = ANY($1)`,
          [some],
        )
      ).map((r) => [r.id, r.text]),
    )
    for (const id of some) {
      const text = texts.get(id)
      if (text === undefined || left <= 0) continue
      left -= text.length
      const said = ` ${read(text)} `
      if (wanted.some((w) => said.includes(w))) return id
    }
  }
  return null
}
