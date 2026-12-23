// A page's title holds up to 700 characters (spec rsc-brain-search-at-scale, CA10): in a list it shows two lines, and the
// whole of it on hover and to whoever reads the page aloud. The page itself shows it whole.
const FITS = 80
export const LONG_TITLE = 160

export function clip(title: string, also = ''): { class?: string; title?: string } {
  if (title.length <= FITS) return also ? { class: also } : {}
  return { class: also ? `clip ${also}` : 'clip', title }
}

// For a sentence that names a page: enough of its title to know it by.
export const short = (title: string, max = FITS): string =>
  title.length <= max ? title : `${title.slice(0, max - 1).trimEnd()}…`
