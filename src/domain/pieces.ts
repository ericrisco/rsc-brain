// A long text in pieces (spec learning-memory D4). The meaning of 30 000 characters in one vector is the meaning of
// nothing in particular, and what is said at the end was not even sent. So each piece has its own, and the text is still one
// result: as close as its closest piece (meaning.ts).
//
// A piece ends where a heading begins when it can, then where a paragraph does, then a line, a sentence or a word. It knows
// under which headings it is, because «within ten days» alone says nothing of what.

import { head } from '../http/bounds.ts'

// A text of up to so many characters is one piece, whole: the same that was sent before there were pieces.
export const WHOLE = 2400
// How long a piece is at most, and from how long it may end at the next heading.
const MOST = 2000
const LEAST = 700
const LABEL = 200

export type Piece = { from: number; text: string } // where it begins in the body, and what of the body it has

// A heading, in time that grows with the line and no more: this is read in each search that shows a long text. So what
// closes it («## Pay ##») is taken off by hand, for a pattern would go back over the blanks again and again.
const HEADING = /^(#{1,6})[ \t]+([^\r\n]*)/
function headingOf(line: string): Block['heading'] {
  const h = HEADING.exec(line)
  if (!h) return null
  const text = (h[2] as string).trim()
  let end = text.length
  while (end > 0 && text[end - 1] === '#') end--
  return { level: (h[1] as string).length, text: text.slice(0, end).trimEnd() }
}

type Block = { from: number; to: number; heading: { level: number; text: string } | null }

// The paragraphs and the headings of a text, in order. A line that looks like a heading inside a block of code is code.
function blocksOf(body: string): Block[] {
  const out: Block[] = []
  let open: Block | null = null
  let fence = false
  for (let at = 0; at < body.length; ) {
    const end = body.indexOf('\n', at)
    const next = end === -1 ? body.length : end + 1
    const line = body.slice(at, end === -1 ? body.length : end)
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const heading = fence ? null : headingOf(line)
    if (heading) {
      out.push({ from: at, to: next, heading })
      open = null
    } else if (line.trim() === '' && !fence) {
      if (open) open.to = next
      open = null
    } else if (open) open.to = next
    else {
      open = { from: at, to: next, heading: null }
      out.push(open)
    }
    at = next
  }
  return out
}

// Where to cut a stretch that is too long: after the last line, sentence or word that fits.
function cutOf(text: string): number {
  if (text.length <= MOST) return text.length
  const first = text.slice(0, MOST)
  for (const mark of ['\n', '. ', '; ', ', ', ' ']) {
    const i = first.lastIndexOf(mark)
    if (i >= LEAST) return i + mark.length
  }
  // Never between the two halves of a character.
  return head(text, MOST).length
}

export function piecesOf(body: string): (Piece & { under: string[] })[] {
  const out: (Piece & { under: string[] })[] = []
  let path: { level: number; text: string }[] = []
  let from = 0
  let under: string[] = []
  const close = (to: number) => {
    while (from < to) {
      const text = body.slice(from, to)
      const n = cutOf(text)
      if (text.slice(0, n).trim() !== '') out.push({ from, text: text.slice(0, n), under })
      from += n
    }
  }
  let bare = true // so far, only headings
  for (const b of blocksOf(body)) {
    const long = b.from - from
    // The text under a heading stays with it: a piece never ends in a heading.
    if (!bare && ((b.heading && long >= LEAST) || (long >= LEAST && b.to - from > MOST))) {
      close(b.from)
      bare = true
    }
    if (b.heading) {
      const h = b.heading
      path = [...path.filter((x) => x.level < h.level), h]
    }
    if (bare) under = path.map((x) => x.text)
    if (!b.heading) bare = false
  }
  // Headings and nothing under them: they are what it says, and not what it is about.
  if (bare) under = []
  close(body.length)
  return out
}

const cut = (s: string) => head(s, LABEL)

// What is sent of an entry or a page, piece by piece. `summary`: only pages have one.
export function sentOf(t: { title: string; summary?: string | null; body: string }): string[] {
  const whole = [t.title, ...(t.summary == null ? [] : [t.summary]), t.body].join('\n')
  if (whole.length <= WHOLE) return [whole]
  const pieces = piecesOf(t.body)
  const summary = t.summary ? [head(t.summary, MOST)] : []
  // With no body to speak of, what is long is the rest.
  if (pieces.length === 0) return [head(whole, WHOLE)]
  return pieces.map((p, i) =>
    [
      // Whole with the first: what the end of a long title says is said once.
      i === 0 ? t.title : cut(t.title),
      ...(i === 0 ? summary : p.under.length > 0 ? [cut(p.under.join(' › '))] : []),
      p.text,
    ].join('\n'),
  )
}
