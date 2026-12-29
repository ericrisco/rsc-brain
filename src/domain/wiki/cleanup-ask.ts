// The question that the program of an agent shows the person before a cleanup of what is blocked (spec
// rsc-brain-cleanup-with-permission, L7; plan §1): where it can be asked, only their yes opens it. It is made of what the server
// knows and of nothing the agent says. Its answer comes back with a secret of one use, kept as a digest beside the list that it is
// about: for that key, that list and those things, for 10 minutes.
//
// Once a person said no in a brain, what any agent of theirs says of them does not count there for 24 hours, with whatever key
// and by any way in: else it would go round their no. Only their yes to the question opens, with any of their keys, and ends it.
// When there was no answer (it was closed, or nothing came back), the same for that key alone.

import { hashSecret, newSecret } from '../../auth/secrets.ts'
import { AppError, conflict } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { type Brain, type Ctx, inBrain } from '../context.ts'
import { sleeperOf } from '../sessions.ts'
import type { Sleep } from '../sleep.ts'
import type { Thing } from './blocked.ts'
import { keyName } from './writers.ts'

export const ASK = { ms: 10 * 60_000, wordless: 24 * 3_600_000, titles: 5, title: 80 }
export const ANSWERS = ['accept', 'decline', 'cancel'] as const
export type Answer = (typeof ANSWERS)[number]
// The caller can show a question: with nothing, to ask it; else what came back. Only the MCP server says it (mcp/server.ts),
// from what the client declares and never from the body of a call.
export type Ask = { state: string; answer: Answer } | { state?: undefined }
export type Question = { message: string; state: string }
type Asked = { list: string; items: 'all' | string[] }

const askedFor = ({ items }: Asked) =>
  JSON.stringify(items === 'all' ? 'all' : [...new Set(items)].sort((a, b) => (a < b ? -1 : 1)))

// `can`: the program can show the question, so the person who thinks better of it can say yes there. The way back is said plainly:
// told that a no counts for 24 hours, an agent refused the person all that time.
const refused = (why: string, can: boolean) =>
  new AppError(
    403,
    'permission_refused',
    `${why} Nothing was opened.`,
    `Do not try another way, nor ask again by yourself: tell the person that they decide what waits in To review, in the web. ${
      can
        ? 'If they ask you for it again, also today, do it: list what is blocked again (brain_cleanup_list) and call brain_cleanup. They are asked again, and their yes opens it.'
        : 'This program cannot show them the question. If they want the cleanup, they ask for it in one that can, such as Claude Code: they are asked again there, and their yes opens it.'
    }`,
  )
export const questionOver = () =>
  conflict(
    'question_over',
    'That answer is to no question that is still good: it is of another list, or of other things of it; or it was answered already, or more than 10 minutes ago. Nothing was opened.',
    'If the person still wants the cleanup, list what is blocked again and open it: they are asked again.',
  )

// What a person says of the question, and what is opened on the word of an agent of theirs, one after the other: nothing is being
// opened with another key when they are told that their no counts. Taken before the row of the list.
const oneByOne = (db: Db, brainId: string, accountId: string) =>
  db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`cleanup-no:${brainId}:${accountId}`])

// What the agent says of the person counts, unless they were asked and there was no yes.
export async function wordCounts(c: Ctx, brainId: string): Promise<void> {
  await oneByOne(c.db, brainId, c.who.accountId)
  const since = new Date(c.clock().getTime() - ASK.wordless)
  const no = await c.db.one(
    'SELECT 1 FROM cleanup_refusals WHERE brain_id = $1 AND account_id = $2 AND at > $3',
    [brainId, c.who.accountId, since],
  )
  if (no)
    throw refused(
      `The person said no to the question of rsc-brain, asked with this or any of their keys, in the last 24 hours: until then only their yes to that question opens a cleanup, with whatever key, and not what you say of them.`,
      false,
    )
  // No answer. A no is above.
  const silent = await c.db.one(
    `SELECT 1 FROM cleanup_lists WHERE brain_id = $1 AND key_id = $2 AND coalesce(answered_at, asked_at) > $3
        AND (answer IS NULL OR answer = 'cancel')`,
    [brainId, sleeperOf(c.who.credential), since],
  )
  if (silent)
    throw refused(
      'rsc-brain asked the person in the last 24 hours, and they did not answer: until then only their yes to that question opens a cleanup with this key, and not what you say of them.',
      false,
    )
}

// Keeps the question and gives what is shown. It takes the place of the one before of the same key, answered or not.
export async function askFor(
  c: Ctx,
  brain: Brain,
  asked: Asked,
  things: Thing[],
  sleep: { it: Sleep; resumed: boolean },
): Promise<Question> {
  const state = newSecret()
  await c.db.query(
    `UPDATE cleanup_lists SET state_hash = $3, asked_at = $4, asked_for = $5, answer = NULL, answered_at = NULL
      WHERE brain_id = $1 AND key_id = $2`,
    [brain.id, sleeperOf(c.who.credential), hashSecret(state), c.clock(), JSON.stringify(askedFor(asked))],
  )
  return { message: await messageOf(c, brain, things, sleep), state }
}

// The answer, taken once. A no is a no, also when it is late or to another question; whether a yes is good is said back.
export async function answered(
  ctx: Ctx,
  slug: string,
  asked: Asked,
  { state, answer }: { state: string; answer: Answer },
): Promise<boolean> {
  const { brain } = await inBrain(ctx, { slug })
  const good = await ctx.db.tx(async (db) => {
    const now = ctx.clock()
    await oneByOne(db, brain.id, ctx.who.accountId)
    const rows = await db.query<Row>(
      `UPDATE cleanup_lists SET answer = $3, answered_at = $4, state_hash = NULL
        WHERE brain_id = $1 AND key_id = $2 AND account_id = $5 AND id = $6 AND state_hash = $7 AND asked_for = to_jsonb($8::text)
          AND asked_at > $4::timestamptz - $9 * interval '1 ms' RETURNING id`,
      [
        brain.id,
        sleeperOf(ctx.who.credential),
        answer,
        now,
        ctx.who.accountId,
        asked.list,
        hashSecret(state),
        askedFor(asked),
        ASK.ms,
      ],
    )
    const taken = rows.length > 0
    if (answer === 'accept' && taken)
      await db.query('DELETE FROM cleanup_refusals WHERE brain_id = $1 AND account_id = $2', [
        brain.id,
        ctx.who.accountId,
      ])
    if (answer === 'decline')
      await db.query(
        `INSERT INTO cleanup_refusals (brain_id, account_id, at) VALUES ($1, $2, $3)
         ON CONFLICT (brain_id, account_id) DO UPDATE SET at = excluded.at`,
        [brain.id, ctx.who.accountId, now],
      )
    return taken
  })
  if (answer === 'accept') return good
  throw refused(
    answer === 'decline'
      ? 'The person said no to the question. Until they say yes to it, for 24 hours, what you say of them opens nothing in this brain, with any of their keys.'
      : 'The person did not answer the question: it was closed, or nobody saw it.',
    true,
  )
}

// In one paragraph of plain text, and short: the programs cut what is long.
async function messageOf(
  c: Ctx,
  brain: Brain,
  things: Thing[],
  { it, resumed }: { it: Sleep; resumed: boolean },
): Promise<string> {
  const ids = (kind: Thing['kind']) => things.filter((t) => t.kind === kind).map((t) => t.id)
  const titles = async (table: 'proposals' | 'pages', of: string[]) => {
    const rows = await c.db.query<{ id: string; title: string }>(
      `SELECT id, title FROM ${table} WHERE id = ANY($1)`,
      [of],
    )
    return of.flatMap((id) => rows.find((r) => r.id === id)?.title ?? [])
  }
  const [proposals, pages] = [ids('proposal'), ids('page')]
  const first = (await titles('proposals', proposals.slice(0, ASK.titles))).map(quoted)
  const then = (
    await titles('pages', pages.slice(0, ASK.titles - Math.min(first.length, ASK.titles - 1)))
  ).map(quoted)
  const some = (of: string[], shown: string[]) =>
    shown.length === 0
      ? ''
      : of.length > shown.length
        ? `, such as ${shown.join(', ')}`
        : `: ${shown.join(', ')}`
  const does = [
    ...(proposals.length
      ? [
          `approve or return ${many(proposals.length, 'proposal')} that wait${proposals.length === 1 ? 's' : ''}${some(proposals, first.slice(0, pages.length ? ASK.titles - then.length : ASK.titles))}`,
        ]
      : []),
    ...(pages.length
      ? [
          `change ${many(pages.length, 'page')} that a person protected, corrected or marked as fine${some(pages, then)}`,
        ]
      : []),
  ]
  const minutes = Math.max(1, Math.round((Date.parse(it.until) - c.clock().getTime()) / 60_000))
  const time = resumed ? `for the ${many(minutes, 'minute')} it has left` : 'for 2 hours at most'
  const old = things.filter((t) => t.older?.length).length
  return [
    `rsc-brain: may your agent, with the key ${quoted(await keyName(c.db, c))}, clean what is blocked in ${quoted(brain.slug)}, ${time}?`,
    `It may ${does.join('; and ')}.`,
    ...(old > 0
      ? [
          `${old} of those ${old === 1 ? 'was written before its page' : 'were written before their page'} changed, and approving ${old === 1 ? 'it' : 'them'} would replace the newer text.`,
        ]
      : []),
    'A curator can undo all of it at once in the web.',
  ].join(' ')
}
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`
// The marks that quote in any script, and those that look like them, for which Unicode has no class of its own.
const QUOTES =
  /[\p{QMark}\p{Pi}\p{Pf}\u02ba\u02dd\u02ee\u05f4\u2033\u2034\u2036\u2037\u2057\u275b-\u2760\u276e\u276f\u3003\u{1f676}-\u{1f678}]/gu
// What a program may turn into a link.
const LINKS = /(?:[a-z][a-z0-9+.-]*:\/\/|www\d*\.|(?:mailto|tel|sms|javascript|data):(?=\S))\S*/gi
// Text that somebody wrote, inside a question of ours: in one line, cut, with no quotes to close these nor links to follow.
const quoted = (text: string): string => {
  const plain = text
    // Letters and signs that are others in another width, as those.
    .normalize('NFKC')
    .replace(/[\p{C}\p{Z}\s]+/gu, ' ')
    .replace(LINKS, '(link)')
    .replace(QUOTES, "'")
    .trim()
  return `“${plain.length > ASK.title ? `${plain.slice(0, ASK.title - 1).trimEnd()}…` : plain}”`
}
