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
  // Every value that carries words or draws a control, here and in the web (where some have another name). `warm` is
  // only of the drawing, and the light one is its own.
  const NAMES: [here: string, web: string][] = [
    ...['ground', 'surface', 'border', 'text', 'muted', 'accent', 'focus'].map((n): [string, string] => [
      n,
      n,
    ]),
    ['negative', 'negative'],
    ['primary', 'primary'],
    ['primary-ink', 'primary-ink'],
    ['control', 'control-strong'],
    ['warn-bg', 'pill-warning-bg'],
    ['warn-ink', 'pill-warning-ink'],
  ]
  const WARM = ['#d08a0f', '#f0a030', '#8c2f00', '#ffb84d']
  const themes = [
    ['light', /^:root \{([^}]*)\}/gm, 0],
    ['dark', /^:root\[data-theme="dark"\] \{([^}]*)\}/gm, 1],
    ['high contrast', /^:root\[data-theme="contrast"\] \{([^}]*)\}/gm, 2],
    ['high contrast, dark', /^:root\[data-theme="contrast-dark"\] \{([^}]*)\}/gm, 3],
  ] as const
  for (const [theme, block, at] of themes)
    it(`uses the values of the web: ${theme}`, () => {
      const roots = [...PAGE_STYLE.matchAll(/--ground:[^}]*/g)].map((m) => m[0])
      assert.equal(roots.length, 4)
      for (const [name, there] of NAMES) {
        const web = ofWeb(block, there)
        assert.ok(web, `${name} in the web's styles`)
        assert.ok(`${roots[at]};`.includes(`--${name}:${web};`), `${theme} ${name} ${web}`)
      }
      assert.ok(`${roots[at]};`.includes(`--warm:${WARM[at]};`), `${theme} warm ${WARM[at]}`)
    })

  // What each rule of the page really paints with, not what it should: the ink and the ground it names.
  const rule = (selector: string) => {
    const all = [...PAGE_STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
      (m[1] as string).split(',').some((s) => s.trim() === selector),
    )
    assert.ok(all.length, `a rule for ${selector}`)
    const said = (what: RegExp) => all.map((m) => what.exec(m[2] as string)?.[1]).findLast(Boolean)
    return {
      ink: said(/(?:^|;)color:var\(--([\w-]+)\)/),
      on: said(/(?:^|;)background:var\(--([\w-]+)\)/),
      edge: said(/(?:^|;)border(?:-color)?:(?:1px solid )?var\(--([\w-]+)\)/),
    }
  }
  const luminance = (v: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(v.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
  }
  for (const [theme, , at] of themes)
    it(`its words read on their ground, and its controls show: ${theme}`, () => {
      const root = [...PAGE_STYLE.matchAll(/--ground:[^}]*/g)].map((m) => m[0])[at] as string
      const value = (name: string | undefined, what: string) => {
        const v = new RegExp(`(?:^|;)--${name}:(#[0-9a-f]{6})(?:;|$)`).exec(root)?.[1]
        assert.ok(name && v, `${what} is a value of the page (${name})`)
        return v
      }
      const words = theme.startsWith('high contrast') ? 7 : 4.5
      const reads = (what: string, ink: string | undefined, on: string | undefined, least = words) => {
        const c = contrast(value(ink, `${what}: its ink`), value(on, `${what}: its ground`))
        assert.ok(c >= least, `${theme}, ${what}: ${ink} on ${on} is ${c.toFixed(2)}, less than ${least}`)
      }
      const body = rule('body')
      // The name and the sentence lie on the stage, whose ground is a tint of this one.
      reads('the words of the scene', body.ink, 'ground')
      reads('the words', body.ink, body.on)
      reads('the quiet words', rule('.muted').ink, body.on)
      reads('an error', rule('.error').ink, body.on)
      reads('the warning', rule('.warn').ink, rule('.warn').on)
      const [plain, main] = [rule('button'), rule('button.primary')]
      reads('Approve', main.ink, main.on)
      reads('Approve against the page', main.on, body.on, 3)
      // Deny takes the ink of the page.
      reads('Deny', body.ink, plain.on)
      reads('the edge of Deny', plain.edge, body.on, 3)
      reads('the edge of a field', rule('input[type=email]').edge, body.on, 3)
      reads('the edge of a box to tick', rule('input[type=checkbox]').edge, body.on, 3)
      reads('the ring of the keyboard', 'focus', body.on, 3)
    })

  it('follows the system: dark, or more contrast', () => {
    assert.match(PAGE_STYLE, /@media \(prefers-color-scheme:dark\)/)
    assert.match(PAGE_STYLE, /@media \(prefers-contrast:more\)\{/)
    // The two at once, after each: the last one that applies wins.
    assert.ok(
      PAGE_STYLE.indexOf('@media (prefers-contrast:more) and (prefers-color-scheme:dark){') >
        PAGE_STYLE.indexOf('@media (prefers-contrast:more){'),
    )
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
