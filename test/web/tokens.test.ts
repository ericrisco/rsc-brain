// The shared tokens (the same file in rsc-brain and rsc-factory, byte for byte) and Brain's own over them
// (spec web redesign, «Los valores», «Los tres modos»; CA26, CA27, CA33). The light mode holds the values of
// the table; dark and high contrast hold their own; every ink meant to be read passes 4.5:1 in light and dark
// and 7:1 in high contrast, every edge that is all a control shows reaches 3:1 (4.5:1 in high contrast). The
// faces are self-hosted with their licence. With no choice the sheet follows the system.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { PALEST } from '../../web/src/graph/camera.ts'
import { COLOURS } from '../../web/src/graph/communities.ts'
import { mix, type Rgb, css as rgba, strength } from '../../web/src/graph/spheres.ts'
import { TONES } from '../../web/src/lib/people.ts'
import { palette } from '../../web/src/scene/colours.ts'

const STYLES = new URL('../../web/src/styles/', import.meta.url)
const shared = readFileSync(new URL('shared.css', STYLES), 'utf8')
const tokens = readFileSync(new URL('tokens.css', STYLES), 'utf8')

type Block = { selector: string; media: string | null; vars: Map<string, string> }

function blocks(css: string): Block[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Block[] = []
  const read = (body: string, media: string | null) => {
    const re = /([^{}]+)\{([^{}]*)\}/g
    for (let m = re.exec(body); m; m = re.exec(body)) {
      const vars = new Map<string, string>()
      for (const d of (m[2] ?? '').split(';')) {
        const i = d.indexOf(':')
        const name = d.slice(0, i).trim()
        if (name.startsWith('--')) vars.set(name, d.slice(i + 1).trim())
      }
      out.push({ selector: (m[1] ?? '').trim().replace(/\s+/g, ' '), media, vars })
    }
  }
  let rest = text
  const media = /@media([^{]+)\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g
  for (let m = media.exec(text); m; m = media.exec(text)) {
    read(m[2] ?? '', (m[1] ?? '').trim())
    rest = rest.replace(m[0], '')
  }
  read(rest, null)
  return out
}

type Mode = 'light' | 'dark' | 'contrast' | 'contrast-dark'
const HIGH: Mode[] = ['contrast', 'contrast-dark']
// What a mode chosen by the person sees: :root, then its own block.
function chosen(sheet: Block[], mode: Mode) {
  const vars = new Map<string, string>()
  const take = (b: Block) => {
    for (const [k, v] of b.vars) vars.set(k, v)
  }
  const sel = (b: Block) => b.selector.split(',').map((s) => s.trim())
  for (const b of sheet) if (!b.media && sel(b).includes(':root')) take(b)
  for (const b of sheet) if (!b.media && sel(b).includes(`:root[data-theme="${mode}"]`)) take(b)
  return vars
}
// What the system's preference gives with no choice (no data-theme): :root, then its media block.
// `query`: what it asks for; two things at once are a block of their own, over those of each.
function system(sheet: Block[], query: string) {
  const vars = new Map<string, string>()
  for (const b of sheet) if (!b.media && b.selector === ':root') for (const [k, v] of b.vars) vars.set(k, v)
  for (const b of sheet)
    if (b.media === `(${query})` && b.selector === ':root:not([data-theme])')
      for (const [k, v] of b.vars) vars.set(k, v)
  return vars
}

const hex = (v: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(v.trim())
  assert.ok(m, `${v} is a #rrggbb colour`)
  const n = Number.parseInt(m[1] as string, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}
const lum = (v: string) => {
  const [r, g, b] = hex(v).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
// How far apart two colours look (ΔE in OKLab, ×100): to somebody who sees them all, and to somebody who does not see
// red (protanopia) or green (deuteranopia), by the matrices of Machado, Oliveira and Fernandes (2009).
type Eyes = 'all' | 'no red' | 'no green'
const EYES: Record<Exclude<Eyes, 'all'>, number[][]> = {
  'no red': [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  'no green': [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
}
const seenAs = (v: string, eyes: Eyes) => {
  const c = hex(v).map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4))
  const by = (m: number[]) => m.reduce((sum, k, i) => sum + k * (c[i] as number), 0)
  const [r, g, b] = (eyes === 'all' ? c : EYES[eyes].map((m) => Math.min(1, Math.max(0, by(m))))) as [
    number,
    number,
    number,
  ]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as const
}
const apart = (a: string, b: string, eyes: Eyes) => {
  const [p, q] = [seenAs(a, eyes), seenAs(b, eyes)]
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}
function resolve(vars: Map<string, string>, value: string, depth = 0): string {
  const m = /^var\((--[\w-]+)\)$/.exec(value)
  if (!m || depth > 8) return value
  const next = vars.get(m[1] as string)
  assert.ok(next, `${m[1]} is defined`)
  return resolve(vars, next, depth + 1)
}
const contrast = (vars: Map<string, string>, a: string, b: string) => {
  const x = lum(resolve(vars, vars.get(a) ?? `missing ${a}`))
  const y = lum(resolve(vars, vars.get(b) ?? `missing ${b}`))
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// The table of «Los valores» of the spec: the light mode.
export const VALUES: Record<string, string> = {
  '--ground': '#f9fbfc',
  '--surface': '#ffffff',
  '--raised': '#f4f6f8',
  '--active': '#ebedee',
  '--border': '#e8eaec',
  '--rule': '#f0f1f2',
  '--control': '#cdced1',
  '--text': '#131416',
  '--muted': '#5d5f60',
  '--accent': '#1b6c80',
  '--positive': '#1e7b4f',
  '--negative': '#c4242a',
  '--warning': '#92400e',
  '--pill-positive-bg': '#dcfae5',
  '--pill-positive-ink': '#04250e',
  '--pill-negative-bg': '#ffedea',
  '--pill-negative-ink': '#831c1e',
  '--pill-warning-bg': '#fffbeb',
  '--pill-warning-ink': '#92400e',
  '--pill-neutral-bg': '#ebedee',
  '--pill-neutral-ink': '#353736',
  '--radius-card': '8px',
  '--radius-control': '6px',
  '--radius-sheet': '16px',
  '--row-height': '48px',
  '--control-height': '36px',
  '--gap': '24px',
  '--pad': '24px',
  '--sidebar-width': '228px',
  '--topbar-height': '48px',
  '--sheet-inset': '8px',
  '--fs-title': '24px',
  '--fs-section': '18px',
  '--fs-kpi': '28px',
  '--fs-body': '16px',
  '--fs-small': '14px',
}
// The dark mode's values of shared.css v4 (raised by the review of the redesign, for both repositories).
export const DARK: Record<string, string> = {
  '--ground': '#0a0b0c',
  '--surface': '#1a1b1d',
  '--raised': '#222427',
  '--active': '#2c2e32',
  '--border': '#45474b',
  '--rule': '#303236',
  '--control': '#7a7e84',
  '--control-strong': '#868a90',
  '--text': '#f2f3f4',
  '--muted': '#a4a7ab',
  '--accent': '#5fb3c7',
  '--positive': '#4cc38a',
  '--negative': '#f0787c',
  '--warning': '#e0a85a',
}

const sharedBlocks = blocks(shared)
const brain = [...sharedBlocks, ...blocks(tokens)]
const MODES: Mode[] = ['light', 'dark', 'contrast', 'contrast-dark']
const BOTH = 'prefers-contrast: more) and (prefers-color-scheme: dark'

describe('shared tokens (shared.css)', () => {
  it('says which version it is, so the copies in both repos can be compared', () => {
    assert.match(shared, /^\/\* shared\.css v\d+ /)
  })

  // The digests both repos carry: change shared.css or a face in either and this fails in every run, with no
  // need to have the other repo at hand. When the shared files change on purpose, both repos take the new ones.
  const PINNED: Record<string, string> = {
    'shared.css': '786f3b45272389f0dc30f8de6cf5442c3a030fb2c15d67f5248bbaf9f9d1fc22',
    'fonts/OFL.txt': '7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da',
    'fonts/ibm-plex-mono-latin1-400.woff2':
      'e8993d946649b9d01abb1ed06d574b19d8ea3e66b5c3948602db335c44c18e56',
    'fonts/ibm-plex-mono-latin1-500.woff2':
      '41201b658a328b9d00368215c2f1102770f80b15952ab82631e4006255e6365d',
    'fonts/ibm-plex-sans-latin1-400.woff2':
      'bdb53f2af84b15e0a742428f5e199dacc3e6fd60776f0aebd9f700e2c97c960f',
    'fonts/ibm-plex-sans-latin1-500.woff2':
      '668a0d9eabbfac0925f431988f56222b8b989ad66a0a78e91bc5889f73fe274a',
    'fonts/ibm-plex-sans-latin1-600.woff2':
      '8251b7fc61b580c2f52550fa69b3c49fb94fc333815ad301ca6b1f6d15420f85',
  }
  it('carries the pinned shared.css and faces of both repos, byte for byte (CA26)', () => {
    const have = ['shared.css', ...readdirSync(new URL('fonts/', STYLES)).map((f) => `fonts/${f}`)].sort()
    assert.deepEqual(have, Object.keys(PINNED).sort())
    for (const [f, sha] of Object.entries(PINNED))
      assert.equal(
        createHash('sha256')
          .update(readFileSync(new URL(f, STYLES)))
          .digest('hex'),
        sha,
        f,
      )
  })

  it('is the same file as rsc-factory’s, byte for byte, with the same faces (CA26)', {
    skip: process.env.FACTORY_SHARED_DIR
      ? false
      : 'set FACTORY_SHARED_DIR to the folder holding rsc-factory’s shared.css and fonts/ to compare',
  }, () => {
    const dir = process.env.FACTORY_SHARED_DIR as string
    assert.equal(readFileSync(`${dir}/shared.css`, 'utf8'), shared)
    const theirs = readdirSync(`${dir}/fonts`).sort()
    const ours = readdirSync(new URL('fonts/', STYLES)).sort()
    assert.deepEqual(ours, theirs)
    for (const f of ours)
      assert.ok(readFileSync(`${dir}/fonts/${f}`).equals(readFileSync(new URL(`fonts/${f}`, STYLES))), f)
  })

  it('holds the values of the spec in light (CA27, CA33)', () => {
    const vars = chosen(sharedBlocks, 'light')
    for (const [k, v] of Object.entries(VALUES)) assert.equal(vars.get(k)?.toLowerCase(), v, k)
    // With no choice and nothing asked, it is the same.
    const first = system(sharedBlocks, 'nothing')
    for (const [k, v] of Object.entries(VALUES)) assert.equal(first.get(k)?.toLowerCase(), v, k)
  })

  it('holds the starting values of dark, chosen or asked by the system', () => {
    for (const vars of [chosen(sharedBlocks, 'dark'), system(sharedBlocks, 'prefers-color-scheme: dark')])
      for (const [k, v] of Object.entries(DARK)) assert.equal(vars.get(k)?.toLowerCase(), v, k)
  })

  it('high contrast: chosen or asked by the system, white ground and black text, a 3px focus', () => {
    for (const vars of [chosen(sharedBlocks, 'contrast'), system(sharedBlocks, 'prefers-contrast: more')]) {
      assert.equal(vars.get('--surface'), '#ffffff')
      assert.equal(vars.get('--text'), '#000000')
      assert.equal(vars.get('--focus-w'), '3px')
    }
  })

  it('the layout, sizes and type are the same in the three modes (CA10b)', () => {
    const SIZES = Object.keys(VALUES).filter((k) =>
      /^--(radius|row|control-height|gap|pad|sidebar|topbar|sheet|fs-)/.test(k),
    )
    const light = chosen(sharedBlocks, 'light')
    for (const mode of ['dark', 'contrast'] as const) {
      const vars = chosen(sharedBlocks, mode)
      for (const k of [...SIZES, '--font-sans', '--font-mono'])
        assert.equal(vars.get(k), light.get(k), `${k} in ${mode}`)
    }
  })

  it('the faces are IBM Plex, self-hosted, with their licence', () => {
    const faces = [...shared.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1] ?? '')
    assert.ok(faces.length >= 4)
    for (const f of faces) {
      assert.match(f, /font-family:\s*"IBM Plex (Sans|Mono)"/)
      assert.match(f, /font-display:\s*swap/)
      assert.match(f, /src:\s*url\("\.\/fonts\/[\w.-]+\.woff2"\)\s*format\("woff2"\)/)
      const file = /url\("\.\/fonts\/([\w.-]+)"\)/.exec(f)?.[1] as string
      assert.ok(existsSync(new URL(`fonts/${file}`, STYLES)), `${file} is there`)
    }
    assert.match(readFileSync(new URL('fonts/OFL.txt', STYLES), 'utf8'), /SIL OPEN FONT LICENSE/i)
    assert.match(chosen(sharedBlocks, 'light').get('--font-sans') ?? '', /^"IBM Plex Sans"/)
    assert.match(chosen(sharedBlocks, 'light').get('--font-mono') ?? '', /^"IBM Plex Mono"/)
  })

  it('reduced motion turns the durations to zero', () => {
    const reduced = sharedBlocks.filter((b) => b.media?.includes('prefers-reduced-motion: reduce'))
    const vars = new Map(reduced.flatMap((b) => [...b.vars]))
    assert.equal(vars.get('--t-fast'), '0ms')
    assert.equal(vars.get('--t'), '0ms')
  })
})

describe("Brain's tokens over the shared ones (tokens.css)", () => {
  it('more contrast on dark: chosen or asked by the system, black ground and white text, a 3px focus (C7)', () => {
    const asked = new Map([
      ...system(brain, 'prefers-color-scheme: dark'),
      ...system(brain, 'prefers-contrast: more'),
      ...system(brain, BOTH),
    ])
    for (const vars of [chosen(brain, 'contrast-dark'), asked]) {
      assert.equal(vars.get('--surface'), '#000000')
      assert.equal(vars.get('--text'), '#ffffff')
      assert.equal(vars.get('--focus-w'), '3px')
    }
    // Every value one of the others sets, it sets too: nothing of the light one is left under it.
    const own = brain.find((b) => b.selector === ':root[data-theme="contrast-dark"]')?.vars
    for (const mode of ['dark', 'contrast'] as const)
      for (const b of brain)
        if (b.selector === `:root[data-theme="${mode}"]`)
          for (const k of b.vars.keys()) assert.ok(own?.has(k), `${k}, which ${mode} sets`)
    // In both ways to get there, the same.
    for (const [k, v] of own ?? []) assert.equal(asked.get(k), v, k)
  })

  it('hold every colour the brain of the sign-in asks for: an amber and a blue, in each mode', () => {
    for (const mode of MODES) {
      const vars = new Map([...chosen(sharedBlocks, mode), ...chosen(brain, mode)])
      const p = palette(mode, (name) => {
        assert.match(vars.get(name) ?? '', /^#[0-9a-f]{6}$/i, `${mode}: ${name}`)
        return vars.get(name) as string
      })
      assert.ok(p.hot[0] > p.hot[1] && p.hot[1] > p.hot[2], `${mode}: the warm one is an amber`)
      assert.ok(p.cool[2] > p.cool[1] && p.cool[1] > p.cool[0], `${mode}: the cool one is a blue`)
    }
  })

  it('give the screens their names as aliases of the shared ones', () => {
    const vars = chosen(brain, 'light')
    assert.equal(vars.get('--sans'), 'var(--font-sans)')
    assert.equal(vars.get('--mono'), 'var(--font-mono)')
    assert.equal(vars.get('--danger'), 'var(--negative)')
    assert.equal(vars.get('--primary-bg'), 'var(--primary)')
    assert.equal(vars.get('--rail-w-open'), 'var(--sidebar-width)')
    assert.equal(vars.get('--field-line'), 'var(--control-strong)')
  })

  for (const mode of MODES) {
    const high = HIGH.includes(mode)
    const floor = high ? 7 : 4.5
    it(`the words read at ${floor}:1 on their grounds, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      for (const [ink, ground] of [
        ['--text', '--ground'],
        ['--text', '--surface'],
        ['--text', '--raised'],
        ['--text', '--active'],
        ['--muted', '--ground'],
        ['--muted', '--surface'],
        ['--muted', '--raised'],
        ['--accent', '--surface'],
        ['--negative', '--surface'],
        ['--warning', '--surface'],
        ['--positive', '--surface'],
        ['--primary-ink', '--primary'],
        ['--pill-positive-ink', '--pill-positive-bg'],
        ['--pill-negative-ink', '--pill-negative-bg'],
        ['--pill-warning-ink', '--pill-warning-bg'],
        ['--pill-neutral-ink', '--pill-neutral-bg'],
      ] as const) {
        const c = contrast(vars, ink, ground)
        assert.ok(c >= floor, `${ink} on ${ground} in ${mode}: ${c.toFixed(2)}:1`)
      }
    })

    it(`an edge that is all a control shows reaches ${high ? '4.5' : '3'}:1, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const c = contrast(vars, '--control-strong', '--surface')
      assert.ok(c >= (high ? 4.5 : 3), `--control-strong on --surface in ${mode}: ${c.toFixed(2)}:1`)
    })

    it(`the six community hues stand out from the graph's well and from each other, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const seen = new Set<string>()
      for (let k = 0; k < COLOURS; k++) {
        const name = `--graph-c${k}`
        assert.ok(contrast(vars, name, '--raised') >= 3, `${name} on --raised in ${mode}`)
        assert.ok(contrast(vars, name, '--graph-space') >= 3, `${name} on --graph-space in ${mode}`)
        const v = (vars.get(name) as string).toLowerCase()
        assert.ok(!seen.has(v), `${name} repeats a hue`)
        seen.add(v)
      }
    })

    it(`every two of the six hues, and each and the quiet colour, are told apart by any eyes, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const names = [...Array.from({ length: COLOURS }, (_, k) => `--graph-c${k}`), '--graph-quiet']
      const close: string[] = []
      for (const [i, a] of names.entries())
        for (const b of names.slice(0, i))
          for (const eyes of ['all', 'no red', 'no green'] as const) {
            const d = apart(vars.get(a) as string, vars.get(b) as string, eyes)
            // The quiet colour is told by its greyness too: a little less for those who see every hue.
            const least = eyes !== 'all' ? 8 : a === '--graph-quiet' ? 10 : 15
            if (d < least) close.push(`${a} and ${b}, ${eyes}: ${d.toFixed(1)} < ${least}`)
          }
      assert.deepEqual(close, [])
    })

    it(`the quiet colour is quieter than every hue, and no hue is violet or outweighs the rest, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const spread = (v: string) => Math.max(...hex(v)) - Math.min(...hex(v))
      const hues = Array.from({ length: COLOURS }, (_, k) => vars.get(`--graph-c${k}`) as string)
      for (const v of hues) {
        assert.ok(spread(v) > 2 * spread(vars.get('--graph-quiet') as string), v)
        // The band the look forbids on the page (test/browser/look.ts): 250° to 300°.
        const [r, g, b] = hex(v)
        const [max, d] = [Math.max(r, g, b), spread(v)]
        const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
        const deg = (h * 60 + 360) % 360
        assert.ok(deg < 250 || deg > 300, `${v} is violet (${Math.round(deg)}°)`)
      }
      if (mode === 'light')
        for (const [k, v] of hues.entries()) {
          const c = contrast(vars, `--graph-c${k}`, '--graph-space')
          assert.ok(c <= 7, `${v} is heavier than the rest: ${c.toFixed(2)}:1`)
        }
    })

    it(`dark and high contrast hold the same graph, chosen or asked by the system: ${mode}`, () => {
      if (mode === 'light') return
      const ask =
        mode === 'dark' ? 'prefers-color-scheme: dark' : mode === 'contrast' ? 'prefers-contrast: more' : BOTH
      const [a, b] = [chosen(brain, mode), system(blocks(tokens), ask)]
      for (const [k, v] of a) if (k.startsWith('--graph-')) assert.equal(b.get(k), v, k)
    })

    it(`in the cloud, names read at 4.5:1 or more at their palest and the small communities at 3:1, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const [t, g] = [hex(vars.get('--text') as string), hex(vars.get('--graph-space') as string)]
      const pale = t.map((v, k) => Math.round(v * PALEST + (g[k] as number) * (1 - PALEST)))
      vars.set('--pale', `#${pale.map((v) => v.toString(16).padStart(2, '0')).join('')}`)
      assert.ok(contrast(vars, '--pale', '--graph-space') >= 4.5)
      assert.ok(contrast(vars, '--graph-quiet', '--graph-space') >= 3)
    })

    it(`the graph's pages and what is picked stand out from its well, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      for (const n of ['--graph-node', '--accent']) {
        const c = contrast(vars, n, '--raised')
        assert.ok(c >= 3, `${n} on --raised in ${mode}: ${c.toFixed(2)}:1`)
      }
    })
  }

  it('dark: the sheet is a step lighter than the frame, and no ground is tinted blue (CA10c)', () => {
    const vars = chosen(brain, 'dark')
    assert.ok(lum(vars.get('--surface') as string) > lum(vars.get('--ground') as string))
    for (const k of ['--ground', '--surface', '--raised', '--active', '--border']) {
      const [r, , b] = hex(vars.get(k) as string)
      assert.ok(b - r <= 6, `${k} has a blue tint`)
    }
  })

  // Dark's values of shared.css were provisional; tokens.css raises them (review of the redesign, finding 13).
  // Chosen or asked by the system, they are the same, and every one is held to its floor.
  it('dark: edges, muted words, pills and the quiet graph are raised, chosen or asked by the system', () => {
    const asked = new Map(chosen(sharedBlocks, 'dark'))
    for (const b of blocks(tokens))
      if (b.media === '(prefers-color-scheme: dark)' && b.selector === ':root:not([data-theme])')
        for (const [k, v] of b.vars) asked.set(k, v)
    const picked = chosen(brain, 'dark')
    for (const vars of [picked, asked]) {
      // A control's edge (shared.css v4), on the sheet and on the graph's well: 3:1.
      for (const ground of ['--surface', '--raised'])
        assert.ok(contrast(vars, '--control-strong', ground) >= 3, `--control-strong on ${ground}`)
      assert.ok(contrast(vars, '--control', '--surface') >= 3, '--control on --surface')
      // Muted words, on every ground they sit on: 4.5:1.
      for (const ground of ['--surface', '--raised', '--active', '--pill-neutral-bg'])
        assert.ok(contrast(vars, '--muted', ground) >= 4.5, `--muted on ${ground}`)
      // The edge of the sheet and the cards reads against the frame and the sheet; the neutral pill against the sheet.
      assert.ok(contrast(vars, '--border', '--surface') >= 1.6, '--border on --surface')
      assert.ok(contrast(vars, '--border', '--ground') >= 1.6, '--border on --ground')
      assert.ok(contrast(vars, '--pill-neutral-bg', '--surface') >= 1.4, 'neutral pill on the sheet')
      assert.ok(contrast(vars, '--pill-positive-bg', '--surface') >= 1.9, 'a diff addition on the sheet')
      // The graph's quiet pages and links on its well.
      for (const k of ['--graph-node', '--graph-lone', '--edge'])
        assert.ok(contrast(vars, k, '--raised') >= 4.5, `${k} on --raised`)
    }
  })

  it('light and high contrast keep the values of before (the review raises dark only)', () => {
    const light = chosen(brain, 'light')
    for (const [k, v] of Object.entries({
      '--border': '#e8eaec',
      '--rule': '#f0f1f2',
      '--control-strong': '#878a8e',
      '--muted': '#5d5f60',
      '--pill-neutral-bg': '#ebedee',
      '--pill-positive-bg': '#dcfae5',
      '--edge': '#9a9da1',
      '--graph-node': '#6b6e72',
      '--graph-lone': '#b4b7ba',
    }))
      assert.equal(light.get(k), v, k)
    const high = chosen(brain, 'contrast')
    for (const [k, v] of Object.entries({
      '--border': '#595959',
      '--control-strong': '#595959',
      '--muted': '#3d3d3d',
      '--edge': '#595959',
      '--graph-node': '#3d3d3d',
      '--graph-lone': '#767676',
    }))
      assert.equal(high.get(k), v, k)
  })

  for (const mode of HIGH)
    it(`the node furthest away still reads at 3:1 on the ground, in ${mode}`, () => {
      const vars = chosen(brain, mode)
      const rgb = (name: string) => [...hex(vars.get(name) as string)] as Rgb
      for (const name of [...Array.from({ length: COLOURS }, (_, k) => `--graph-c${k}`), '--graph-quiet']) {
        const far = mix(rgb('--graph-space'), rgb(name), strength(0, 1, true))
        const [r, g, b] = (rgba(far).match(/\d+/g) ?? []).map(Number) as [number, number, number]
        vars.set('--far', `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
        const c = contrast(vars, '--far', '--graph-space')
        assert.ok(c >= 3, `${name}: ${c.toFixed(2)}:1`)
      }
    })

  it('the pick in the graph has a thicker ring in high contrast', () => {
    assert.equal(chosen(brain, 'light').get('--graph-ring'), '2.5')
    for (const mode of HIGH) assert.equal(chosen(brain, mode).get('--graph-ring'), '4', mode)
  })
})

describe('what the sheets of the web use', () => {
  const files = readdirSync(STYLES).filter((f) => f.endsWith('.css'))
  const sheets = files.map((f) => ({
    f,
    css: readFileSync(new URL(f, STYLES), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }))
  // The tokens: what any sheet sets for the whole page (charts.css has its own).
  const all = [...brain, ...sheets.flatMap((x) => (x.f === 'charts.css' ? blocks(x.css) : []))]
  const seen = [
    ...MODES.map((m) => [m, chosen(all, m)] as const),
    ['the system in dark', system(all, 'prefers-color-scheme: dark')] as const,
    ['the system in contrast', system(all, 'prefers-contrast: more')] as const,
    ['the system in contrast and dark', system(all, BOTH)] as const,
  ]
  it('every var() with no fallback is a token of each mode, or set by the sheet that uses it', () => {
    let used = 0
    const missing: string[] = []
    for (const { f, css } of sheets) {
      const own = new Set([...css.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)].map((m) => m[1]))
      const tokenSheet = f === 'shared.css' || f === 'tokens.css'
      for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
        used += 1
        for (const [mode, vars] of seen)
          if (!vars.has(name as string) && (tokenSheet || !own.has(name)))
            missing.push(`${f}: ${name} in ${mode}`)
      }
    }
    assert.ok(used > 500, `${used} read: the search still finds them`)
    assert.deepEqual([...new Set(missing)], [])
  })
  // The words over a colour of the charts (a tile of the map of a wiki, a name on a bar): C7.
  for (const mode of HIGH)
    it(`the words of the charts read at 7:1 on every colour they lie on, in ${mode}`, () => {
      const vars = chosen(
        [...brain, ...sheets.filter((x) => /charts|activity/.test(x.f)).flatMap((x) => blocks(x.css))],
        mode,
      )
      for (const k of ['0', '1', '2', '3', '4']) {
        const c = contrast(vars, '--shade-ink', `--shade-${k}`)
        assert.ok(c >= 7, `--shade-ink on --shade-${k} in ${mode}: ${c.toFixed(2)}:1`)
      }
      for (const k of ['1', '2', '3', '4']) {
        const c = contrast(vars, `--viz-${k}`, '--surface')
        assert.ok(c >= 4.5, `--viz-${k} on --surface in ${mode}: ${c.toFixed(2)}:1`)
      }
    })
  it('each tone of a person is a hue of its own, whole on the edge of their mark', () => {
    const css = sheets.find((x) => x.f === 'people.css')?.css ?? ''
    const base = /\.avatar \{[^}]*--tone: var\((--[\w-]+)\)/.exec(css)?.[1]
    const more = [...css.matchAll(/\.avatar\.tone-(\d+) \{\s*--tone: var\((--[\w-]+)\)/g)]
    assert.deepEqual(
      more.map((m) => Number(m[1])),
      Array.from({ length: TONES - 1 }, (_, i) => i + 1),
    )
    const hues = [base, ...more.map((m) => m[2])] as string[]
    assert.match(css, /\.avatar \{[^}]*border: var\(--line\) solid var\(--tone\)/)
    for (const mode of MODES) {
      const vars = chosen(brain, mode)
      assert.equal(new Set(hues.map((h) => vars.get(h))).size, TONES, mode)
      for (const h of hues)
        for (const ground of ['--ground', '--surface', '--raised'])
          assert.ok(
            contrast(vars, h, ground) >= 3,
            `${h} on ${ground} in ${mode}: ${contrast(vars, h, ground)}`,
          )
    }
  })
})
