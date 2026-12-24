// Spec web redesign (CA20, CA10e): the pages the server draws itself (connecting an agent, maintenance) use the
// web's values and faces, served by the installation, with no script; they follow the system — light, dark, or
// high contrast when it asks for more — and load nothing from elsewhere. Their CSP only gains the faces.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { PAGE_STYLE } from '../../src/http/routes/oauth.ts'

const SOURCE = readFileSync(new URL('../../src/http/routes/oauth.ts', import.meta.url), 'utf8')

describe('the style of the server-drawn pages', () => {
  // Read from the web's own styles, so a colour changed there cannot be left behind here.
  const css = ['shared', 'tokens'].map((f) =>
    readFileSync(new URL(`../../web/src/styles/${f}.css`, import.meta.url), 'utf8'),
  )
  const ofWeb = (block: RegExp, name: string) =>
    css
      .flatMap((c) => [...c.matchAll(block)].map((m) => m[1] as string))
      .flatMap((b) => [...b.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6});`, 'g'))].map((m) => m[1]))
      .at(-1)
  const NAMES = ['ground', 'surface', 'border', 'text', 'muted', 'accent', 'focus']
  const themes = [
    ['light', /^:root \{([^}]*)\}/gm, 0],
    ['dark', /^:root\[data-theme="dark"\] \{([^}]*)\}/gm, 1],
    ['high contrast', /^:root\[data-theme="contrast"\] \{([^}]*)\}/gm, 2],
  ] as const
  for (const [theme, block, at] of themes)
    it(`uses the values of the web: ${theme}`, () => {
      const roots = [...PAGE_STYLE.matchAll(/--ground:[^}]*/g)].map((m) => m[0])
      assert.equal(roots.length, 3)
      for (const name of NAMES) {
        const web = ofWeb(block, name)
        assert.ok(web, `${name} in the web's styles`)
        assert.ok(`${roots[at]};`.includes(`--${name}:${web};`), `${theme} ${name} ${web}`)
      }
    })

  it('follows the system: dark, or more contrast', () => {
    assert.match(PAGE_STYLE, /@media \(prefers-color-scheme:dark\)/)
    assert.match(PAGE_STYLE, /@media \(prefers-contrast:more\)/)
  })

  it('writes in IBM Plex, served by the installation; nothing from elsewhere', () => {
    assert.match(PAGE_STYLE, /body\{[^}]*font:[^;}]*"IBM Plex Sans"/)
    const faces = [...PAGE_STYLE.matchAll(/src:url\("([^"]+)"\)/g)].map((m) => m[1])
    assert.ok(faces.length >= 3)
    for (const f of faces) assert.match(f as string, /^\/fonts\/ibm-plex-[a-z]+-latin1-\d00\.woff2$/)
    assert.doesNotMatch(PAGE_STYLE, /@import|https?:/)
    assert.doesNotMatch(PAGE_STYLE, /oklch|ui-monospace,"SF Mono"/)
  })

  it('the CSP gains the faces of this installation only', () => {
    assert.match(
      SOURCE,
      /"default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'"/,
    )
  })

  it('the files the faces point at are built beside the web', () => {
    for (const f of [
      'ibm-plex-sans-latin1-400',
      'ibm-plex-sans-latin1-500',
      'ibm-plex-sans-latin1-600',
      'ibm-plex-mono-latin1-400',
    ])
      assert.ok(
        readFileSync(new URL(`../../web/src/styles/fonts/${f}.woff2`, import.meta.url)).length > 10_000,
        f,
      )
    const vite = readFileSync(new URL('../../web/vite.config.ts', import.meta.url), 'utf8')
    assert.match(vite, /fileName: `fonts\/\$\{f\}`/)
  })
})
