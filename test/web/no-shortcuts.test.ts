// Spec own-email-and-address, D17: no screen and no document names a keyboard shortcut, and the source offers none.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const web = readdirSync(new URL('../../web/src', import.meta.url), { recursive: true })
  .map(String)
  .filter((f) => /\.(tsx?|css|json)$/.test(f))
const NAMES =
  /keyboard shortcut|\bshortcuts?\b|atajos?\b|⌘|Ctrl ?\+|<kbd|aria-keyshortcuts|data-shortcut|\bj (and|y) k\b/i
// `g w`, `/`, `n`…: a key in a guide.
const KEY = /(?<!\w)`(?:[a-z]|g [a-z]|[?/])`(?!\w)/

describe('D17: the keyboard shortcuts are gone', () => {
  it('from the source of the web', () => {
    assert.ok(web.length > 100)
    for (const f of web) {
      const line = read(`web/src/${f}`)
        .split('\n')
        // Ctrl+Enter still saves while writing: the code may say so to whoever reads it, never the screen.
        .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l))
        .find((l) => NAMES.test(l))
      assert.equal(line, undefined, f)
    }
  })
  it('from the guides', () => {
    for (const [f, a, b] of [
      ['DOCS.md', '## Using the web', '\n## Searching'],
      ['docs/es/usar-la-web.md', '# Usar', '\n## Conectar'],
    ] as const) {
      const text = read(f)
      assert.doesNotMatch(text, /keyboard shortcut|atajos? de teclado|⌘/i, f)
      const guide = text.slice(text.indexOf(a), text.indexOf(b))
      assert.ok(guide.length > 1000, f)
      assert.doesNotMatch(guide, KEY, f)
    }
    assert.match('press `n`, or `g w`', KEY)
  })
})
