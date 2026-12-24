// The colours of the scene are the product's: read from the tokens of the sheet in the mode in use (page.ts does
// the reading). Pure.
export type Rgb = [number, number, number]
export type Look = 'dark' | 'light' | 'contrast'
export type Palette = { look: Look; ground: Rgb; accent: Rgb; ink: Rgb; hot: Rgb; cool: Rgb }

export function rgb(value: string): Rgb {
  // The built sheet writes #ffffff as #fff.
  const m = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(value.trim())
  if (!m) return [0.5, 0.5, 0.5]
  const digits = m[1] as string
  const n = Number.parseInt(digits.length === 3 ? digits.replace(/./g, '$&$&') : digits, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

// The same hue, as bright as it goes.
export function bright(c: Rgb): Rgb {
  const k = 1 / Math.max(...c, 0.001)
  return [c[0] * k, c[1] * k, c[2] * k]
}

export function palette(theme: string | undefined, token: (name: string) => string): Palette {
  const look: Look = theme === 'dark' || theme === 'contrast' ? theme : 'light'
  return {
    look,
    ground: rgb(token('--ground')),
    accent: rgb(token('--accent')),
    ink: rgb(token('--text')),
    // The two colours of a wave: an amber and a blue. The light sheet's amber is an ink, dark enough to read; as
    // light on a pale brain it goes up to its brightest, the same hue.
    hot: look === 'light' ? bright(rgb(token('--chart-3'))) : rgb(token('--graph-c1')),
    cool: rgb(token(look === 'dark' ? '--graph-c6' : '--graph-c0')),
  }
}
