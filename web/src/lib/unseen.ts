// What a text says that its reading does not show. A person who decides on an agent's text reads it as the page it will
// be, but an agent reads the source: the metadata at its start, a link nobody uses, the title of a link or the cells
// markdown drops are words the person would approve without having seen them. The parser says which lines became
// something to read, so any other line is told, whatever it holds and however it was hidden; and the few things a line
// can hold that its reading leaves out are looked for one by one. The address of a link is not here: where somebody
// decides, the reading prints it (renderMarkdown, `review`).
import { hasHidden } from './invisible.ts'
import { tokensOf } from './markdown.ts'

type Token = ReturnType<typeof tokensOf>[number]

// Lines that are only marks of markdown: a rule, an empty item, the line under a title or a head of a table.
const ONLY_MARKS = /^[\s>]*(?:(?:[*+-]|\d{1,3}[.)])\s+)*(?:[*+-]|\d{1,3}[.)])?[\s|:=\-_*~`#+>]*$/

// The language of a block of code is not printed: one of these says nothing, anything else is told.
const LANGUAGES = new Set(
  `bash bat c c# c++ cc clojure cmake conf console cpp cs csharp css csv dart diff docker dockerfile elixir env erlang
  go graphql groovy h haskell hcl html http ini java javascript js json json5 jsonc jsonl jsx julia kotlin kt latex less
  lua make makefile markdown md mdx mermaid nginx objc ocaml perl php plain plaintext powershell properties proto ps1 py
  python r rb regex rs ruby rust sass scala scss sh shell sql svelte svg swift tex text toml ts tsx txt typescript vb vim
  vue wasm xml yaml yml zig zsh`.split(/\s+/),
)

// Every kind of thing a paragraph can hold whose words are read. One that is not here is told.
const READ =
  /^(?:text|text_special|code_inline|softbreak|hardbreak|image|wikilink|link_open|link_close|(?:em|strong|s)_(?:open|close))$/

const bare = (s: string) => s.replace(/[\s|\\]/g, '')

// The titles of the links and images of a paragraph, which show only under the pointer; null when it holds a thing this
// does not know.
function titlesIn(t: Token): string[] | null {
  const out: string[] = []
  for (const c of t.children ?? []) {
    if (!READ.test(c.type)) return null
    const title = c.type === 'link_open' || c.type === 'image' ? c.attrGet('title') : null
    if (title) out.push(String(title))
    if (c.type === 'image') {
      const inside = titlesIn(c)
      if (!inside) return null
      out.push(...inside)
    }
  }
  return out
}

function unseenIn(text: string): string[] {
  const lines = text.split(/\r\n?|\n/)
  const read = new Uint8Array(lines.length)
  const told = new Uint8Array(lines.length)
  const cover = (from: number, to: number) => read.fill(1, from, to)
  // The lines of from–to that hold a title; all of them, if none is seen to.
  const tell = (from: number, to: number, title: string | null) => {
    const word = title?.trim().split(/\s+/)[0]
    let found = false
    if (word)
      for (let i = from; i < to; i++)
        if (lines[i]?.includes(word)) {
          told[i] = 1
          found = true
        }
    if (!found) told.fill(1, from, to)
  }
  const tokens = tokensOf(text)
  const lists: number[] = []
  type Row = { at: number; cells: string }
  let row: Row | null = null
  for (const t of tokens) {
    const now = row as Row | null
    const from: number = t.map?.[0] ?? now?.at ?? 0
    const to: number = t.map?.[1] ?? (now ? now.at + 1 : lines.length)
    if (t.type === 'tr_open') row = { at: from, cells: '' }
    else if (t.type === 'tr_close' && row) {
      // A row says its cells and nothing else, but for the marks of what it is in.
      const line = bare(lines[row.at] ?? '')
      const cells = bare(row.cells)
      if (line.endsWith(cells) && ONLY_MARKS.test(line.slice(0, line.length - cells.length)))
        cover(row.at, row.at + 1)
      row = null
    } else if (t.type === 'inline') {
      if (row) row.cells += t.content
      else cover(from, to)
      const titles = titlesIn(t)
      if (!titles) tell(from, to, null)
      else for (const x of titles) tell(from, to, x)
    } else if (t.type === 'fence') {
      cover(from, to)
      const info = t.info.trim()
      if (info && !LANGUAGES.has(info.toLowerCase())) told[from] = 1
    } else if (t.type === 'code_block' || t.type === 'hr') cover(from, to)
    else if (t.type === 'ordered_list_open') lists.push(Number(t.attrGet('start') ?? 1))
    else if (t.type === 'bullet_list_open') lists.push(Number.NaN)
    else if (t.type === 'ordered_list_close' || t.type === 'bullet_list_close') lists.pop()
    else if (t.type === 'list_item_open' && lists.length) {
      // A list is read with the numbers that follow its first: a long one that is not the one read is told.
      const n = lists[lists.length - 1] as number
      if (t.info.length > 3 && Number(t.info) !== n) told[from] = 1
      lists[lists.length - 1] = n + 1
    }
  }
  return lines.filter(
    (l, i) =>
      told[i] ||
      (!read[i] && !ONLY_MARKS.test(l)) ||
      (hasHidden(l) && !(i === 0 && /^\uFEFF[^\uFEFF]*$/.test(l) && !hasHidden(l.slice(1)))),
  )
}

// The lines of `text` that its reading does not show, in order. `shown` is what is read of it, when the metadata at its
// start is left out (`front`); `inside`, the ones the reading itself hides.
export function unseenLines(text: string, shown: string): { front: string[]; inside: string[] } {
  const start = shown !== text && text.endsWith(shown) ? text.slice(0, text.length - shown.length) : ''
  const front = start.split(/\r\n?|\n/).filter((l) => l.trim() && !/^\uFEFF?\s*(?:---|\.\.\.)\s*$/.test(l))
  return { front, inside: unseenIn(shown) }
}
