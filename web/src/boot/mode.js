// Runs in <head>, before the styles are applied and before the first frame: the mode the person chose (or the
// system's), with more contrast or not, is on <html> from the start, so the web never shows a frame in the wrong mode. A
// plain script of its own file (the CSP allows no inline script); lib/mode.ts keeps the mode current afterwards, reads
// what is kept by the same rules, and says why they are so.
;(() => {
  let ground = null
  let contrast = null
  try {
    ground = localStorage.getItem('rscb.theme')
    contrast = localStorage.getItem('rscb.contrast')
  } catch {
    // A blocked storage: the system's mode.
  }
  const asks = (q) => window.matchMedia?.(q)?.matches === true
  const old = ground === 'contrast'
  const chosen = old || ground === 'light' || ground === 'dark'
  const dark = chosen ? ground === 'dark' : asks('(prefers-color-scheme: dark)')
  const kept = contrast === 'more' || contrast === 'less' || contrast === 'system'
  const what = old ? 'more' : kept ? contrast : chosen ? 'less' : 'system'
  const more = what === 'system' ? asks('(prefers-contrast: more)') : what === 'more'
  const mode = more ? (dark ? 'contrast-dark' : 'contrast') : dark ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', mode)
})()
