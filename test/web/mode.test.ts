// The mode of the web and its contrast, two choices (spec rsc-brain-one-queue, D2, C7 and C8): what earlier versions kept
// in the browser reads as it did, more contrast is there on light and on dark, and the script that paints the first frame
// (boot/mode.js) says the same as the module that keeps it afterwards, for everything that may be kept or asked for.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  type Choice,
  CONTRAST_KEY,
  MODE_KEY,
  modeOf,
  moreContrast,
  readChoice,
  withContrast,
  withGround,
  write,
} from '../../web/src/lib/mode.ts'

type Kept = Record<string, string>
const storeOf = (kept: Kept) => ({
  getItem: (k: string) => kept[k] ?? null,
  setItem: (k: string, v: string) => {
    kept[k] = v
  },
  removeItem: (k: string) => {
    delete kept[k]
  },
})
const asks = (dark: boolean, more: boolean) => (q: string) => ({
  matches: q === '(prefers-color-scheme: dark)' ? dark : q === '(prefers-contrast: more)' ? more : false,
})
const shown = (kept: Kept, dark = false, more = false) => modeOf(readChoice(storeOf(kept)), asks(dark, more))
const SYSTEMS = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const

// What the version before showed, word for word of its rule: one choice, and the system's contrast on white only.
const before = (kept: string | undefined, dark: boolean, more: boolean) =>
  kept === 'light' || kept === 'dark' || kept === 'contrast'
    ? kept
    : more
      ? 'contrast'
      : dark
        ? 'dark'
        : 'light'

describe('C8: what was chosen before the update', () => {
  it('light, dark and high contrast show as they did, whatever the system asks for', () => {
    for (const kept of ['light', 'dark', 'contrast'])
      for (const [dark, more] of SYSTEMS)
        assert.equal(
          shown({ [MODE_KEY]: kept }, dark, more),
          before(kept, dark, more),
          `${kept} ${dark} ${more}`,
        )
  })
  it('high contrast is light with more contrast, in both choices', () => {
    assert.deepEqual(readChoice(storeOf({ [MODE_KEY]: 'contrast' })), { ground: 'light', contrast: 'more' })
  })
  it('with the system’s, all is as it was, but dark with more contrast is dark now', () => {
    for (const kept of [undefined, 'system', 'nonsense'])
      for (const [dark, more] of SYSTEMS)
        assert.equal(
          shown(kept === undefined ? {} : { [MODE_KEY]: kept }, dark, more),
          dark && more ? 'contrast-dark' : before(kept, dark, more),
        )
  })
  it('a version of before in another tab, choosing high contrast, is the last word', () => {
    assert.equal(shown({ [MODE_KEY]: 'contrast', [CONTRAST_KEY]: 'less' }), 'contrast')
  })
})

describe('two choices', () => {
  // A person at the menu: each step is read from what the one before left in the browser.
  const menu = (kept: Kept, dark = false, more = false) => {
    const store = storeOf(kept)
    const media = asks(dark, more)
    return {
      ground: (g: Choice['ground']) => write(withGround(readChoice(store), g), store),
      contrast: (on: boolean) => write(withContrast(readChoice(store), on, media), store),
      shown: () => modeOf(readChoice(store), media),
      on: () => moreContrast(readChoice(store), media),
    }
  }
  it('more contrast stays when the mode changes, and the mode when the contrast does', () => {
    const m = menu({ [MODE_KEY]: 'contrast' })
    m.ground('dark')
    assert.equal(m.shown(), 'contrast-dark')
    m.contrast(false)
    assert.equal(m.shown(), 'dark')
    m.contrast(true)
    m.ground('light')
    assert.equal(m.shown(), 'contrast')
    m.ground('system')
    assert.equal(m.shown(), 'contrast')
  })
  it('the contrast the system asks for stays too, on choosing a mode', () => {
    const m = menu({}, false, true)
    assert.equal(m.shown(), 'contrast')
    m.ground('dark')
    assert.equal(m.shown(), 'contrast-dark')
    m.contrast(false)
    assert.equal(m.shown(), 'dark')
    assert.equal(m.on(), false)
    m.ground('system')
    assert.equal(m.shown(), 'light')
  })
  it('turned back to what the system asks for, it follows the system again', () => {
    const kept: Kept = {}
    const m = menu(kept)
    m.contrast(true)
    m.contrast(false)
    assert.equal(shown(kept, false, true), 'contrast')
  })
  it('whoever had chosen light or dark, and goes back to the system’s, follows its contrast', () => {
    const kept: Kept = { [MODE_KEY]: 'light' }
    menu(kept).ground('dark')
    assert.equal(shown(kept, false, true), 'dark')
    menu(kept).ground('system')
    assert.equal(shown(kept, true, true), 'contrast-dark')
  })
  it('a storage that is blocked is the system’s, and choosing does not fail', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {},
    }
    assert.deepEqual(readChoice(blocked), { ground: 'system', contrast: null })
    write({ ground: 'dark', contrast: 'more' }, blocked)
  })
})

describe('the first frame', () => {
  const boot = readFileSync(new URL('../../web/src/boot/mode.js', import.meta.url), 'utf8')
  const painted = (kept: Kept | null, dark: boolean, more: boolean): string => {
    const set: Record<string, string> = {}
    const localStorage = {
      getItem: (k: string) => {
        if (!kept) throw new Error('blocked')
        return kept[k] ?? null
      },
    }
    const documentElement = {
      setAttribute: (k: string, v: string) => {
        set[k] = v
      },
    }
    runInNewContext(boot, {
      localStorage,
      window: { matchMedia: asks(dark, more) },
      document: { documentElement },
    })
    return set['data-theme'] as string
  }
  it('C8: is painted in the mode that stays, for everything that may be kept and asked for', () => {
    let n = 0
    for (const ground of [undefined, 'system', 'light', 'dark', 'contrast', 'nonsense'])
      for (const contrast of [undefined, 'system', 'more', 'less', 'nonsense'])
        for (const [dark, more] of SYSTEMS) {
          const kept: Kept = {
            ...(ground ? { [MODE_KEY]: ground } : {}),
            ...(contrast ? { [CONTRAST_KEY]: contrast } : {}),
          }
          assert.equal(painted(kept, dark, more), shown(kept, dark, more), JSON.stringify([kept, dark, more]))
          n += 1
        }
    assert.equal(n, 120)
    assert.equal(painted(null, true, true), 'contrast-dark')
  })
})
