// e2e Alex round 2 (B07): the guides the web links to exist in each language, at the heading the link names.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setLocale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

const ROOT = new URL('../../', import.meta.url).pathname
const PREFIX = 'https://github.com/ericrisco/rsc-brain/blob/main/'

afterEach(() => setLocale('en'))

// GitHub's anchor for a heading: lower case, spaces to hyphens, punctuation out, accented letters kept.
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-')

function check(url: string): void {
  assert.ok(url.startsWith(PREFIX), url)
  const [file, hash] = url.slice(PREFIX.length).split('#') as [string, string | undefined]
  const text = readFileSync(join(ROOT, file), 'utf8')
  if (!hash) return
  const anchors = text
    .split('\n')
    .filter((l) => /^#{1,6} /.test(l))
    .map((l) => anchor(l.replace(/^#+ /, '')))
  assert.ok(anchors.includes(hash), `${file} has no heading for #${hash}`)
}

test('every guide link of the web leads to a heading that exists, in English and in Spanish', () => {
  for (const locale of ['en', 'es'] as const) {
    setLocale(locale)
    check(T.guides.web)
    check(T.guides.server)
  }
  setLocale('es')
  assert.match(T.guides.web, /docs\/es\/usar-la-web\.md$/)
  assert.match(T.guides.server, /docs\/es\/usar-la-web\.md#/)
})
