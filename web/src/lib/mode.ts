// The mode of the web: light, dark or the system's; and, apart from it, more contrast, on or off (spec rsc-brain-one-queue,
// D2). With no choice both follow the system. The person picks them in the account menu, remembered in this browser only.
// What earlier versions kept reads as it did: they had one choice, under the same key, where high contrast was a mode of
// its own on white, and where light and dark meant without it. What is in use is on <html data-theme>, one of four, set
// before the first frame by boot/mode.js (which says the same as this one: test/web/mode.test.ts); this module keeps it
// current afterwards.
import { signal } from '@preact/signals'

export type Ground = 'system' | 'light' | 'dark'
// system: as the system asks. less: off, though it asks for more.
export type Contrast = 'system' | 'more' | 'less'
// null: never chosen by itself. With the system's ground it is the system's; light and dark were chosen before there was
// a contrast to choose, and meant without it.
export type Choice = { ground: Ground; contrast: Contrast | null }
// contrast: more contrast on light, by the name it had when it was the only one.
export type Mode = 'light' | 'dark' | 'contrast' | 'contrast-dark'
export const MODE_KEY = 'rscb.theme'
export const CONTRAST_KEY = 'rscb.contrast'
export const GROUNDS: Ground[] = ['system', 'light', 'dark']
const DARK = '(prefers-color-scheme: dark)'
const MORE = '(prefers-contrast: more)'

type Store = {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}
type Media = (q: string) => { matches: boolean }

const browserStore = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const browserMedia = (): Media | null => {
  const mm = (globalThis as { matchMedia?: Media }).matchMedia
  return typeof mm === 'function' ? mm.bind(globalThis) : null
}

// The stored choice; anything else (nothing, an unknown word, a blocked storage) is the system's.
export function readChoice(store: Store | null = browserStore()): Choice {
  try {
    const kept = store?.getItem(MODE_KEY)
    if (kept === 'contrast') return { ground: 'light', contrast: 'more' }
    const ground = kept === 'light' || kept === 'dark' ? kept : 'system'
    const c = store?.getItem(CONTRAST_KEY)
    return { ground, contrast: c === 'more' || c === 'less' || c === 'system' ? c : null }
  } catch {
    return { ground: 'system', contrast: null }
  }
}

const asked = (media: Media | null, q: string): boolean => media?.(q).matches === true
export const moreContrast = (c: Choice, media: Media | null = browserMedia()): boolean =>
  (c.contrast ?? (c.ground === 'system' ? 'system' : 'less')) === 'system'
    ? asked(media, MORE)
    : c.contrast === 'more'

export function modeOf(c: Choice, media: Media | null = browserMedia()): Mode {
  const dark = c.ground === 'system' ? asked(media, DARK) : c.ground === 'dark'
  if (moreContrast(c, media)) return dark ? 'contrast-dark' : 'contrast'
  return dark ? 'dark' : 'light'
}

// Another ground, with the contrast there was: the system's goes on being the system's.
export const withGround = (c: Choice, ground: Ground): Choice => ({
  ground,
  contrast: c.contrast ?? (c.ground === 'system' && ground !== 'system' ? 'system' : null),
})
// More contrast, or not. What the system asks for already is to follow it.
export const withContrast = (c: Choice, on: boolean, media: Media | null = browserMedia()): Choice => ({
  ...c,
  contrast: on === asked(media, MORE) ? 'system' : on ? 'more' : 'less',
})

export function write(c: Choice, store: Store | null = browserStore()): void {
  try {
    store?.setItem(MODE_KEY, c.ground)
    if (c.contrast) store?.setItem(CONTRAST_KEY, c.contrast)
    else store?.removeItem(CONTRAST_KEY)
  } catch {
    // A blocked storage only means the choice is not remembered.
  }
}

export const choice = signal<Choice>({ ground: 'system', contrast: null })
export const mode = signal<Mode>('light')

export const extraContrast = signal(false)
function show(c: Choice): void {
  choice.value = c
  mode.value = modeOf(c)
  document.documentElement.dataset.theme = mode.value
}

let listening = false
// The system changes its mind (a schedule, a setting): what follows it follows at once.
function follow(): void {
  if (listening || typeof matchMedia !== 'function') return
  listening = true
  for (const q of [DARK, MORE]) matchMedia(q).addEventListener('change', () => show(choice.value))
}

// At start: the stored choice (boot/mode.js already painted it).
export function startMode(): void {
  const stored = readChoice()
  try {
    extraContrast.value = stored === 'contrast' || browserStore()?.getItem('rscb.contrast') === 'more'
  } catch {
    extraContrast.value = stored === 'contrast'
  }
  show(stored === 'contrast' ? 'light' : stored)
  follow()
}

// The person's choice: shown at once, without a reload, and remembered.
export function choose(c: Choice): void {
  show(c)
  write(c)
}
