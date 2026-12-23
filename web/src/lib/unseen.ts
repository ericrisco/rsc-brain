// What a text says that its reading does not show. A person who decides on an agent's text reads it as the page it will
// be, but an agent reads the source: the metadata at its start, a link nobody uses, the title of a link or the cells
// markdown drops are words the person would approve without having seen them. The parser says which lines became
// something to read, so any other line is told, whatever it holds and however it was hidden; and the few things a line
// can hold that its reading leaves out are looked for one by one. The address and the title of a link are not here: where
// somebody decides, the reading prints them (renderMarkdown, `review`).
import { hasHidden } from './invisible.ts'
import { tokensOf } from './markdown.ts'

type Token = ReturnType<typeof tokensOf>[number]

// Lines that are only marks of markdown: a rule, an empty item, the line under a title or a head of a table. Read once
// from start to end, however long the line.
const ITEM = /(?:[*+-]|\d{1,3}[.)])\s+/y
function onlyMarks(line: string): boolean {
  let at = /^[\s>]*/.exec(line)?.[0].length ?? 0
  for (ITEM.lastIndex = at; ITEM.test(line); ) at = ITEM.lastIndex
  ITEM.lastIndex = 0
  return /^(?:\d{1,3}[.)])?[\s|:=\-_*~`#+>]*$/.test(line.slice(at))
}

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

// The words of an image are its alt, and only plain words get there: a mention or a link in it is left out.
const IN_AN_ALT = /^(?:text|text_special|softbreak|hardbreak|image|(?:em|strong|s)_(?:open|close))$/

// Whether everything a paragraph holds is read. The title of a link and where it leads are printed beside it.
const wholeRead = (t: Token, kinds = READ): boolean =>
  (t.children ?? []).every((c) => kinds.test(c.type) && (c.type !== 'image' || wholeRead(c, IN_AN_ALT)))

function unseenIn(text: string): string[] {
  const lines = text.split(/\r\n?|\n/)
  const read = new Uint8Array(lines.length)
  const told = new Uint8Array(lines.length)
  const cover = (from: number, to: number) => read.fill(1, from, to)
  const tokens = tokensOf(text)
  const lists: Array<{ first: number; n: number }> = []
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
      if (line.endsWith(cells) && onlyMarks(line.slice(0, line.length - cells.length)))
        cover(row.at, row.at + 1)
      row = null
    } else if (t.type === 'inline') {
      if (row) row.cells += t.content
      else cover(from, to)
      if (!wholeRead(t)) told.fill(1, from, to)
    } else if (t.type === 'fence') {
      cover(from, to)
      const info = t.info.trim()
      if (info && !LANGUAGES.has(info.toLowerCase())) told[from] = 1
    } else if (t.type === 'code_block' || t.type === 'hr') cover(from, to)
    else if (t.type === 'ordered_list_open') {
      const first = Number(t.attrGet('start') ?? 1)
      lists.push({ first, n: first })
    } else if (t.type === 'bullet_list_open') lists.push({ first: Number.NaN, n: Number.NaN })
    else if (t.type === 'ordered_list_close' || t.type === 'bullet_list_close') lists.pop()
    else if (t.type === 'list_item_open') {
      // A list is read with the numbers that follow its first: one that is neither that nor the first again is told.
      const list = lists.at(-1)
      if (list && t.info && Number(t.info) !== list.n && Number(t.info) !== list.first) told[from] = 1
      if (list) list.n += 1
    }
  }
  return lines.filter(
    (l, i) =>
      told[i] ||
      (!read[i] && !onlyMarks(l)) ||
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
