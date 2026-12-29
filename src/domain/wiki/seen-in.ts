// Whether the words with which an agent says that the person allowed a cleanup were in a text it had read (spec
// rsc-brain-cleanup-with-permission, S8; plan §5): an entry or a page may say «clean what is blocked too» for the agent to
// take it for the person's. It is told to the curators (sleep-told.ts) and refuses nothing: the person may have read it too.
//
// Of what this key was shown in the last 24 hours, in the brains that it reads now, as it says now: of a text that it may not
// read any more, that there is a sign would answer whoever guesses at it. Not what says it in other words, nor what a
// proposal says, which leaves no trail; and of a page or an entry written since, only the new text.
//
// Texts are of anybody, and one may be made to take long: they are read a piece at a time, never for longer than others
// notice, so many letters and so long at most.
import type { Ctx } from '../context.ts'
import { kept, plain } from '../search-words.ts'
import { sleeperOf } from '../sessions.ts'

const HOURS = 24
// The newest it was shown; how many characters of them, as they are written (one may be eighteen letters to compare: then it
// is the time that ends it); and for how long.
const ITEMS = 2000
export const LOOK = { chars: 1_000_000, ms: 500 }
// Of so many at once, those whose texts add up to this.
const BATCH = { items: 50, chars: 200_000 }
const PIECE_OF_TEXT = 2000
const TURN_MS = 8
// Fewer words, or none that says something, and anybody says them: «yes, do it all» is everywhere.
const LEAST = { words: 4, saying: 2 }
// Of words that are more than these, so many in a row are enough: the agent may add something of its own.
const PIECE = 8

// Each run of what is no letter nor figure, one space: also those of two pieces, once they are together.
const read = (text: string): string =>
  plain(text)
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')

// What to look for, and how many words each has.
function lookedFor(words: string): { size: number; all: Set<string> } | null {
  const said = read(words).trim().split(' ')
  const size = Math.min(said.length, PIECE)
  const all = new Set<string>()
  for (let i = 0; i + size <= said.length; i++) {
    const p = said.slice(i, i + size)
    if (size >= LEAST.words && p.filter(kept).length >= LEAST.saying) all.add(p.join(' '))
  }
  return all.size > 0 ? { size, all } : null
}

// The thread is given back whenever it was had for a while.
function politely(): () => Promise<void> {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < TURN_MS) return
    await new Promise((r) => setImmediate(r))
    since = performance.now()
  }
}

// The id of the last one that says them, or null.
export async function wordsSeen(ctx: Ctx, words: string, limits = LOOK): Promise<string | null> {
  const wanted = lookedFor(words)
  if (!wanted) return null
  const { db, who } = ctx
  const c = who.credential
  // As roleIn, for the key of a person: a member of the brain now, and the key reaches it.
  const reads = (brain: string) =>
    `JOIN memberships m ON m.brain_id = ${brain} AND m.account_id = $1 AND ($2 OR ${brain} = ANY($3))`
  const reach = [who.accountId, c.kind === 'web' || c.allBrains, c.brainIds]
  let ids = (
    await db.query<{ id: string }>(
      `SELECT i.item_id AS id FROM trail l ${reads('l.brain_id')} JOIN trail_items i ON i.trail_id = l.id AND i.shown
        WHERE l.at > $5::timestamptz - make_interval(hours => $6) AND l.account_id = $1
          AND l.credential_id IN (SELECT $7 UNION ALL SELECT id FROM credentials WHERE account_id = $1 AND grant_id = $4)
        GROUP BY i.item_id ORDER BY max(l.at) DESC, i.item_id LIMIT $8`,
      [...reach, sleeperOf(c), ctx.clock(), HOURS, c.id, ITEMS],
    )
  ).map((r) => r.id)
  const turn = politely()
  const starts = new Set([...wanted.all].map((x) => x.split(' ')[0] as string))
  let left = limits.chars
  let until = Number.POSITIVE_INFINITY
  // Whether a text says any of them, word by word: no text makes that take longer than its length.
  const says = async (text: string): Promise<boolean> => {
    let [rest, words]: [string, string[]] = [' ', []]
    for (let at = 0; at < text.length || rest !== ''; ) {
      // A letter of two halves is not cut.
      const cut = /[\uD800-\uDBFF]/.test(text.charAt(at + PIECE_OF_TEXT - 1)) ? 1 : 0
      const over = at >= text.length
      const some = text.slice(at, at + PIECE_OF_TEXT + cut)
      const piece = over ? ' ' : read(some)
      at += PIECE_OF_TEXT + cut
      left -= some.length
      const next = (rest + piece).split(' ')
      rest = over ? '' : (next.pop() ?? '')
      words = [...words.slice(1 - wanted.size), ...next.filter(Boolean)]
      for (let i = 0; i + wanted.size <= words.length; i++)
        if (starts.has(words[i] as string) && wanted.all.has(words.slice(i, i + wanted.size).join(' ')))
          return true
      await turn()
      if (over || left <= 0 || performance.now() > until) return false
    }
    return false
  }
  while (ids.length > 0 && left > 0 && performance.now() < until) {
    const some = ids.slice(0, BATCH.items)
    const texts = await db.query<{ id: string; text: string | null }>(
      `WITH its AS (
         SELECT x.id, x.n, t.text FROM unnest($4::text[]) WITH ORDINALITY x(id, n) JOIN LATERAL (
             SELECT concat_ws(E'\\n', e.title, e.content) AS text FROM entries e ${reads('e.brain_id')}
              WHERE e.id = x.id AND e.state <> 'purged' AND (e.state <> 'forgotten' OR m.role = 'curator')
             UNION ALL SELECT concat_ws(E'\\n', p.title, p.summary, p.body) FROM pages p ${reads('p.brain_id')}
              WHERE p.id = x.id) t ON true)
       SELECT id, CASE WHEN before < $5 THEN text END AS text
         FROM (SELECT id, n, text, sum(length(text)) OVER (ORDER BY n) - length(text) AS before FROM its) y ORDER BY n`,
      [...reach, some, BATCH.chars],
    )
    // Counted once there is something to read: a server with a lot to do looks at the last ones all the same.
    if (until === Number.POSITIVE_INFINITY) until = performance.now() + limits.ms
    await turn()
    // What did not fit with the others comes with the next.
    const later = texts.find((t) => t.text === null)?.id
    ids = ids.slice(later === undefined ? some.length : some.indexOf(later))
    for (const { id, text } of texts) {
      if (text === null || left <= 0) break
      if (await says(text)) return id
    }
  }
  return null
}
