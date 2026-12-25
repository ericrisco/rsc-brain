// Going back returns to where one was (review of 2026-12-23): the screen scrolls in the sheet and not in the window, and
// its rows come from the network, so the browser cannot do it by itself. How far each address was scrolled, and how many
// rows its list showed, is remembered while the page is open; Back puts them again, and any move of the person's stops it.
const LONGEST = 5000
const scrolled = new Map<string, number>()
const rows = new Map<string, number>()
let returned: string | null = null
let stop: (() => void) | null = null

const here = () => location.pathname + location.search
const sheet = () => document.getElementById('main')
// On a phone the window scrolls; elsewhere, the sheet.
const top = () => Math.max(sheet()?.scrollTop ?? 0, document.scrollingElement?.scrollTop ?? 0)
const goTo = (y: number) => {
  sheet()?.scrollTo(0, y)
  window.scrollTo(0, y)
}

// Whether this address was reached with Back or Forward.
export const cameBack = (): boolean => returned !== null && returned === here()

// How many rows the list of this address showed when the person left it.
export const rowsBefore = (): number => (cameBack() ? (rows.get(here()) ?? 0) : 0)
export const rememberRows = (n: number): void => {
  rows.set(here(), n)
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]'

// The row of a list that has the focus, before the list is drawn again. Afterwards: if that row went, the focus is on the
// one that took its place, or else on the one before, on the same thing of it; it never falls out of the list.
export function holdRow(): () => void {
  const on = document.activeElement
  const row = on?.closest('main li')
  if (!on || !row?.parentElement) return () => {}
  const all = [...row.parentElement.children]
  const at = all.indexOf(row)
  const nth = [...row.querySelectorAll(FOCUSABLE)].indexOf(on)
  return () => {
    if (row.isConnected || (document.activeElement && document.activeElement !== document.body)) return
    const near = [...all.slice(at + 1), ...all.slice(0, at).reverse()].find((x) => x.isConnected)
    const things = near?.querySelectorAll<HTMLElement>(FOCUSABLE)
    ;(things?.[nth] ?? things?.[0])?.focus({ preventScroll: true })
  }
}

function restore(want: number) {
  stop?.()
  const until = performance.now() + LONGEST
  let steady = 0
  let alive = true
  const end = () => {
    alive = false
    for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) removeEventListener(e, end, true)
    stop = null
  }
  for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(e, end, true)
  stop = end
  const step = () => {
    if (!alive) return
    if (Math.abs(top() - want) > 1) {
      goTo(want)
      steady = 0
    } else steady += 1
    // The heading takes the keyboard when it arrives, which scrolls: it holds for a moment before it is left alone.
    if (steady > 20 || performance.now() > until) end()
    else requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// Before the router hears of it, so a screen already knows how it was reached when it is drawn.
export function watchPlace(): void {
  history.scrollRestoration = 'manual'
  addEventListener('popstate', () => {
    returned = here()
    const want = scrolled.get(returned) ?? 0
    stop?.()
    if (want) restore(want)
  })
  document.addEventListener(
    'scroll',
    (e) => {
      if (!stop && (e.target === document || e.target === sheet())) scrolled.set(here(), top())
    },
    { capture: true, passive: true },
  )
}

// A move to another screen starts at its top; one that only changes the question asked stays.
let last: string | null = null
export function arrived(path: string): void {
  if (returned !== null && returned !== here()) returned = null
  if (last !== null && last !== path && !cameBack()) {
    stop?.()
    goTo(0)
  }
  last = path
}
