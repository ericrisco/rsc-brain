// Spec own-email-and-address, D17: no screen and no document names a keyboard shortcut, and the source offers none.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const web = readdirSync(new URL('../../web/src', import.meta.url), { recursive: true })
  .map(String)
  .filter((f) => /\.(tsx?|css|json)$/.test(f))
// By their name, or a key with another held. Ctrl-C, written so, is of a terminal: it ends a program.
const NAMES =
  /keyboard shortcut|\bshortcuts?\b|atajos?\b|⌘|\b(?:Ctrl|Cmd|Control|Command)(?: ?\+ ?| )\w\b|<kbd|aria-keyshortcuts|data-shortcut|\bj (?:and|y) k\b/i
// One key in a guide: `g w`, `/`, `n`…
const KEY = /(?<!\w)`(?:[a-z]|g [a-z]|[?/+-])`(?!\w)/
// One after the name of what it does: «Zoom in (+)», «Search (g s)».
const AFTER = /\p{L} \((?:[a-z?/+\u2212-]|g [a-z])\)/u

// What a line of the source says: what is between quotes, and the text of an element.
const said = (line: string) =>
  [...line.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`|>([^<>{}]+)</g)].map((m) => m.slice(1).join(''))
const names = (line: string) => NAMES.test(line) || said(line).some((t) => AFTER.test(t))

// Or told to press it, also in capitals: «Press K».
const PRESS =
  /\b(?:[Pp]ress|[Pp]ulsar?)(?: the)?(?: key| la tecla)? (?:["`“«][A-Za-z?/+]["`”»]|[A-Z?/+](?![\w'’]))/

describe('D17: the keyboard shortcuts are gone', () => {
  it('from the source of the web', () => {
    assert.ok(web.length > 100)
    for (const f of web) {
      const line = read(`web/src/${f}`)
        .split('\n')
        // Ctrl+Enter still saves while writing: the code may say so to whoever reads it, never the screen.
        .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l))
        .find(names)
      assert.equal(line, undefined, f)
    }
  })

  it('from every guide, whatever the section', () => {
    // A letter that is no key: the filter of an address, and the standard input.
    const none = ['the filters (`q`, a part', 'every word of `q` is', 'on the standard input with `-`']
    for (const f of ['README.md', 'web/README.md', 'DOCS.md', 'docs/es/usar-la-web.md']) {
      let text = read(f).replace(/\s+/g, ' ')
      assert.ok(text.length > 1000, f)
      for (const x of none) text = text.replace(x, '')
      for (const what of [NAMES, KEY, AFTER, PRESS]) assert.doesNotMatch(text, what, f)
    }
  })

  it('and this would see one', () => {
    for (const t of ['press Ctrl+K', 'Ctrl K', 'Cmd + k', '⌘K', 'Atajos', 'j and k'])
      assert.match(t, NAMES, t)
    for (const t of ['press `n`', 'or `g w`', 'type `?` or', '`/` searches']) assert.match(t, KEY, t)
    for (const t of ["zoomIn: 'Zoom in (+)',", '<b>Search (g s)</b>', '"Buscar (/)"']) assert.ok(names(t), t)
    for (const t of ['Press K to search', 'press `n`', 'press the key “?”', 'Pulsa la tecla K'])
      assert.match(t, PRESS, t)
    for (const t of ['press Enter', 'press a button', 'Press Escape']) assert.doesNotMatch(t, PRESS, t)
    for (const t of ['a Ctrl-C ends it', 'controls a page', 'Command: rsc-brain'])
      assert.doesNotMatch(t, NAMES, t)
  })
})
