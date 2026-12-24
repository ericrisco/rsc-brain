// Bounded answers (spec B5 «Respuestas acotadas»): no answer of the API or the MCP endpoint passes
// 256 000 characters. Lists already go by pages; an answer that would still pass the limit is cut, and
// the cut says so and how to ask for the rest.
export const MAX_REPLY_CHARS = 256_000

export const CUT_HOW =
  'Ask for less: a smaller "limit" or "max", a filter, or the next page ("cursor", "offset" or "after").'

// The first `max` characters of a text, never half a character (a high surrogate at the cut goes too).
export function head(text: string, max: number): string {
  const cut = text.slice(0, max)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}

// A page's title may be long, and an answer may name many pages: one over the limit has the titles of its lists
// shortened before anything is cut. What comes with its text, or is a change, may be written back: it stays whole.
const LISTED_TITLE = 200
export function shortTitles(value: unknown, listed = false): unknown {
  if (Array.isArray(value)) return value.map((v) => shortTitles(v, true))
  if (value === null || typeof value !== 'object' || 'op' in value) return value
  const whole = 'body' in value || 'content' in value
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      typeof v !== 'string'
        ? whole && k === 'sources'
          ? v
          : shortTitles(v, listed && !whole)
        : listed && !whole && /title$/i.test(k) && v.length > LISTED_TITLE
          ? `${head(v, LISTED_TITLE - 1).trimEnd()}…`
          : v,
    ]),
  )
}

// A page thousands link to: with its short titles still over the limit, the links that come to it are cut to the first
// ones and `inLeft` says how many are not there. The page itself, and an answer about a change to it, arrive whole. A
// page that replaces it or contradicts it is never among those left out: they say how far to trust it.
const LINKS_IN = 100
const weighty = (l: unknown) =>
  ['supersedes', 'contradicts'].includes(String((l as { kind?: unknown })?.kind))
export function shortLinks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shortLinks)
  if (value === null || typeof value !== 'object') return value
  const links = value as { in?: unknown; out?: unknown }
  if (Array.isArray(links.in) && Array.isArray(links.out) && links.in.length > LINKS_IN) {
    let room = LINKS_IN - links.in.filter(weighty).length
    const kept = links.in.filter((l) => {
      if (weighty(l)) return true
      room -= 1
      return room >= 0
    })
    return { ...value, in: kept, inLeft: links.in.length - kept.length }
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shortLinks(v)]))
}

// A JSON answer over the limit becomes a JSON answer within it: the notice, and as much of the
// original text as fits (the escaping of that text as a JSON string is counted too).
export function boundJson(value: unknown): { text: string; cut: boolean } {
  const whole = JSON.stringify(value)
  if (whole === undefined || whole.length <= MAX_REPLY_CHARS) return { text: whole, cut: false }
  const short = shortTitles(JSON.parse(whole))
  let text = JSON.stringify(short)
  if (text.length > MAX_REPLY_CHARS) text = JSON.stringify(shortLinks(short))
  if (text.length <= MAX_REPLY_CHARS) return { text, cut: false }
  const cut = {
    at: MAX_REPLY_CHARS,
    chars: text.length,
    message: `This answer was cut at ${MAX_REPLY_CHARS} characters; it had ${text.length}.`,
    howToProceed: CUT_HOW,
  }
  let keep = MAX_REPLY_CHARS - JSON.stringify({ cut, partial: '' }).length
  for (;;) {
    const out = JSON.stringify({ cut, partial: head(text, keep) })
    if (out.length <= MAX_REPLY_CHARS) return { text: out, cut: true }
    keep -= out.length - MAX_REPLY_CHARS
  }
}
