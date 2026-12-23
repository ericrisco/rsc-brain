// The body of a wiki page, from markdown to HTML (spec B6 «Wiki › Page»; plan §2 and risk 5). Bodies are
// written by agents, and the web session can approve proposals, so nothing in a body may run: raw HTML is
// off (it shows as text), links go only to http, https, mailto or an address inside the web, a link that
// leaves the web opens in a new tab without telling the other site where it came from, and an image is a
// link to it (never loaded into the page). A [[mention]] links to the page it names; one that names no
// page, or a retired or superseded one, looks different and says so in words, not only in colour.
import MarkdownIt from 'markdown-it'
import { localizeMessage } from '../text.ts'
import { short } from './clip.ts'
import { inSight } from './invisible.ts'

// The same rule as the server's (src/domain/wiki/model.ts): lowercase words, hyphens, levels split by "/".
export const ADDRESS = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/
export const isAddress = (a: string) => a.length <= 200 && ADDRESS.test(a)

export type MentionState = 'ok' | 'broken' | 'stale' | 'retired' | 'superseded'
export type LinkLike = { kind: string; address: string; state: MentionState; title?: string | null }

// Where a link may lead. Anything else (javascript:, data:, a protocol-relative "//host", a bare word)
// is dropped and its text stays.
export function safeHref(href: string): boolean {
  if (/^https?:\/\/[^\s/]/i.test(href)) return true
  if (/^mailto:[^\s]/i.test(href)) return true
  if (href.startsWith('#')) return true
  // Inside the web: a path, never "//host" or "/\host" (some browsers read either as another site).
  return /^\/(?![/\\]|%5c)/i.test(href)
}
const leaves = (href: string) => /^(https?:|mailto:)/i.test(href)

export const pageHref = (slug: string, address: string) =>
  `/b/${encodeURIComponent(slug)}/pages/${address.split('/').map(encodeURIComponent).join('/')}`

// A plain text (a line of a diff) with its [[mentions]] taken out as the pages they name, for the web to show
// as links instead of raw brackets. Anything that is not an address stays as written.
export type MentionPart = string | { address: string; text: string }
export function mentionParts(text: string): MentionPart[] {
  const out: MentionPart[] = []
  let rest = ''
  let at = 0
  for (const m of text.matchAll(/\[\[([^\]\n|]{1,200})(?:\|([^\]\n]{1,300}))?\]\]/g)) {
    const address = (m[1] ?? '').trim()
    if (!isAddress(address)) continue
    rest += text.slice(at, m.index)
    if (rest) out.push(rest)
    rest = ''
    out.push({ address, text: m[2]?.trim() || address })
    at = (m.index ?? 0) + m[0].length
  }
  rest += text.slice(at)
  if (rest) out.push(rest)
  return out
}

// A title up to its first ": " (the whole title when it has none, or when the head is under 3 characters, as in "Re: …").
export function headOfTitle(title: string): string {
  const at = title.indexOf(': ')
  const head = at > 0 ? title.slice(0, at).trim() : ''
  if (head.length < 3) return title
  return head || title
}

const NOTE: Record<Exclude<MentionState, 'ok'>, string> = {
  broken: 'no page yet',
  stale: 'stale',
  retired: 'retired',
  superseded: 'superseded',
}

type Env = { slug: string; states: Map<string, MentionState>; titles: Map<string, string>; review?: boolean }
type Parser = InstanceType<typeof MarkdownIt>

function build(): Parser {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false })
  md.validateLink = safeHref
  const esc = md.utils.escapeHtml

  // [[address]] and [[address|text]], as the server reads mentions.
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const { src, pos } = state
    if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false
    const end = src.indexOf(']]', pos + 2)
    if (end < 0) return false
    const inner = src.slice(pos + 2, end)
    if (inner.length > 501 || /[\n\]]/.test(inner)) return false
    const bar = inner.indexOf('|')
    const address = (bar < 0 ? inner : inner.slice(0, bar)).trim()
    if (!isAddress(address)) return false
    if (!silent) {
      const t = state.push('wikilink', 'a', 0)
      t.meta = { address, text: bar < 0 ? '' : inner.slice(bar + 1).trim() }
    }
    state.pos = end + 2
    return true
  })
  md.renderer.rules.wikilink = (tokens, idx, _o, e) => {
    const env = e as Env
    const meta = (tokens[idx]?.meta ?? {}) as { address: string; text: string }
    const { address, text } = meta
    // An address the page does not list resolved to a page under its current address: it works.
    const state = env.states.get(address) ?? 'ok'
    const cls = state === 'ok' ? 'wikilink' : `wikilink ${state}`
    const note = state === 'ok' ? '' : `<span class="link-note"> (${localizeMessage(NOTE[state])})</span>`
    // The page's title reads better than its address, but only its head: a paper's title runs on after a colon
    // ("AWQ: Activation-aware Weight Quantization …") and would swallow the sentence, as a long one would. The full title (or else
    // the address) shows on hover. An alias the author wrote always wins.
    const full = env.titles.get(address)
    const shown = text || (full ? short(headOfTitle(full)) : address)
    const hover = !text && full && shown !== full ? full : address
    return `<a href="${esc(pageHref(env.slug, address))}" class="${cls}" title="${esc(hover)}">${esc(shown)}${note}</a>${env.review && shown !== address ? leadsTo(address) : ''}`
  }

  // Where somebody decides on the text, a link says where it leads: an address can hold words too, and an agent reads
  // them. One whose words are its address says it once.
  const legible = (href: string) => {
    try {
      return decodeURI(href)
    } catch {
      return href
    }
  }
  const leadsTo = (href: string, title = '') =>
    `<span class="leads-to"> (${esc(title ? `${href} «${title}»` : href)})</span>`
  md.renderer.rules.link_close = (tokens, idx, options, e, self) => {
    const end = self.renderToken(tokens, idx, options)
    if (!(e as Env).review) return end
    let from = idx - 1
    while (from >= 0 && tokens[from]?.type !== 'link_open') from--
    const href = String(tokens[from]?.attrGet('href') ?? '')
    const title = String(tokens[from]?.attrGet('title') ?? '')
    const words = self.renderInlineAsText(tokens.slice(from + 1, idx), options, e)
    return !title && (words === href || words === legible(href)) ? end : end + leadsTo(href, title)
  }

  // A link whose address was refused keeps its words and loses its link.
  md.core.ruler.push('drop_unsafe_links', (state) => {
    for (const block of state.tokens) {
      if (!block.children) continue
      const out: typeof block.children = []
      const dropped: boolean[] = []
      for (const t of block.children) {
        if (t.type === 'link_open') {
          const bad = !safeHref(String(t.attrGet('href') ?? ''))
          dropped.push(bad)
          if (bad) continue
        } else if (t.type === 'link_close') {
          if (dropped.pop()) continue
        }
        out.push(t)
      }
      block.children = out
    }
  })
  md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
    const t = tokens[idx]
    if (t && leaves(String(t.attrGet('href') ?? ''))) {
      t.attrSet('target', '_blank')
      t.attrSet('rel', 'noopener noreferrer')
    }
    return self.renderToken(tokens, idx, options)
  }
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const t = tokens[idx]
    const src = String(t?.attrGet('src') ?? '')
    const said = (e: Env) => (e.review ? leadsTo(src, String(t?.attrGet('title') ?? '')) : '')
    const alt = esc(self.renderInlineAsText(t?.children ?? [], options, env))
    if (!safeHref(src)) return `${alt}${said(env as Env)}`
    const out = leaves(src) ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a href="${esc(src)}"${out}>Image: ${alt}</a>${said(env as Env)}`
  }
  return md
}

let parser: Parser | null = null

// The text as the parser reads it, with the lines each piece comes from (what a reading does not show, unseen.ts).
export function tokensOf(body: string) {
  parser ??= build()
  return parser.parse(body, { slug: '', states: new Map(), titles: new Map() } satisfies Env)
}

// `review`: somebody decides on this text, so nothing in it goes unsaid: links say where they lead and characters nobody
// sees are written out. Nothing is added to the HTML the parser made.
export function renderMarkdown(
  body: string,
  o: { slug: string; links: readonly LinkLike[]; review?: boolean },
): string {
  parser ??= build()
  const states = new Map<string, MentionState>()
  const titles = new Map<string, string>()
  for (const l of o.links) {
    if (l.kind !== 'mentions') continue
    states.set(l.address, l.state)
    if (l.title) titles.set(l.address, l.title)
  }
  // Written out before it is read: what those characters say goes the way of any other text, and is escaped like it.
  const text = o.review ? inSight(body) : body
  return parser.render(text, { slug: o.slug, states, titles, review: o.review === true } satisfies Env)
}

// Markdown as plain words (a search snippet): no marks, links as their text, one line. An underscore is
// a mark only at the edge of a word, as markdown reads it: past_due and stripe_invoice_id keep theirs. The
// text of a code span is kept as written (`_id`, `__init__`), without its backticks.
export function plainText(md: string): string {
  const code: string[] = []
  // Code spans are set aside first (a run of backticks closed by the same run), then put back verbatim.
  const marked = md.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _ticks, inner: string) => {
    code.push(inner.replace(/\n/g, ' ').replace(/^ (.*[^ ].*) $/, '$1'))
    return `\uE000${code.length - 1}\uE000`
  })
  return marked
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|\n]+)\|([^\]\n]*)\]\]/g, '$2')
    .replace(/\[\[([^\]\n]+)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/gm, '')
    .replace(/(\*\*|\*|`+|~~)/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_{1,2}|_{1,2}(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\uE000(\d+)\uE000/g, (_m, n: string) => code[Number(n)] ?? '')
}
